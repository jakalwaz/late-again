// Serves the page and three small JSON endpoints. Never contacts the transit feeds itself.
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { board, indexCity } from './lib/board.js';
import { feedState } from './lib/feed.js';
import { CAMPUS } from './lib/stats.js';

const PORT = Number(process.env.PORT ?? 4173);
const HOST = process.env.HOST ?? '127.0.0.1';
const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const now = () => Math.floor(Date.now() / 1000);

const FILES = {
  '/': ['public/index.html', 'text/html'],
  '/style.css': ['public/style.css', 'text/css'],
  '/app.js': ['public/app.js', 'text/javascript'],
  '/bus.js': ['public/bus.js', 'text/javascript'],
  '/ground.js': ['public/ground.js', 'text/javascript'],
  '/map.js': ['public/map.js', 'text/javascript'],
  '/panels.js': ['public/panels.js', 'text/javascript'],
  '/geo.js': ['lib/geo.js', 'text/javascript'],
};
const HEADERS = {
  'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

let db = null;
function database() {
  if (!db && existsSync(at('data/late.db'))) db = new DatabaseSync(at('data/late.db'), { readOnly: true, timeout: 3000 });
  if (!db) throw Object.assign(new Error('Nothing has been recorded yet. Start the recorder: npm run record'), { status: 503 });
  return db;
}
const state = (key) => JSON.parse(database().prepare('SELECT value FROM state WHERE key = ?').get(key)?.value ?? 'null');

/** Remember a computed body for `ttl` ms so many visitors cost one computation. */
const cache = new Map();
function cached(key, ttl, make, version = null) {
  const hit = cache.get(key);
  if (hit && hit.version === version && Date.now() - hit.at < ttl) return hit;
  const entry = { ...pack(make()), at: Date.now(), version };
  cache.set(key, entry);
  return entry;
}
function pack(value) {
  const raw = Buffer.from(JSON.stringify(value));
  return { raw, zip: gzipSync(raw), etag: `"${createHash('sha1').update(raw).digest('base64url')}"` };
}

/** Filled by the worker every few minutes; requests only ever read it. */
const stats = new Map();
new Worker(new URL('./lib/stats-worker.js', import.meta.url), { workerData: { path: at('data/late.db') } })
  .on('message', ({ key, stats: value }) => stats.set(key, pack(value)))
  .on('error', (error) => console.error('stats worker stopped:', error));

/** Only what the browser draws; the full timetable stays here. */
function cityForClient() {
  if (!existsSync(at('data/static.json'))) throw Object.assign(new Error('The schedule has not been downloaded yet.'), { status: 503 });
  const city = JSON.parse(readFileSync(at('data/static.json'), 'utf8'));
  const stopsOf = {};
  for (const p of Object.values(city.patterns)) (stopsOf[p.shape] ??= new Set(), p.stops.forEach(([, id]) => stopsOf[p.shape].add(id)));
  const routeOf = Object.fromEntries(Object.values(city.patterns).map((p) => [p.shape, p.route]));
  return {
    info: city.info,
    routes: Object.fromEntries(Object.entries(city.routes).map(([id, r]) => [id, r.short])),
    stops: Object.fromEntries(Object.entries(city.stops).map(([id, s]) => [id, [s.name, s.lat, s.lon]])),
    shapes: Object.fromEntries(Object.entries(city.shapes).filter(([id]) => routeOf[id]).map(([id, s]) => [id, { route: routeOf[id], points: s.points, stops: [...stopsOf[id]] }])),
    campus: CAMPUS,
  };
}

/** The full timetable, reread only when the recorder replaces it. */
let timetable = null;
function schedule() {
  const file = at('data/static.json');
  if (!existsSync(file)) throw Object.assign(new Error('The schedule has not been downloaded yet.'), { status: 503 });
  const version = statSync(file).mtimeMs;
  if (timetable?.version !== version) {
    const city = JSON.parse(readFileSync(file, 'utf8'));
    timetable = { version, city, index: indexCity(city) };
  }
  return timetable;
}

function stopBoard(stop) {
  const { city, index } = schedule();
  if (!Object.hasOwn(city.stops, stop)) throw Object.assign(new Error('No such stop.'), { status: 404 });
  const { vehicles, state: feed, recorderAge } = live();
  const t = now();
  const fresh = feed === 'live' && recorderAge < 120; // with no live data everything is just the timetable
  const seen = database().prepare('SELECT 1 FROM seen WHERE service_date = ? AND trip_id = ?');
  const rows = board({
    city, index, stop, now: t, vehicles: fresh ? vehicles : [], predictions: fresh ? state('predictions') : null,
    wasSeen: (date, trip) => !fresh || Boolean(seen.get(Number(date), trip)),
  });
  return { stop, now: t, fresh, rows };
}

function live() {
  const snapshot = state('live');
  const heartbeat = state('heartbeat');
  if (!snapshot) throw Object.assign(new Error('Waiting for the first bus positions.'), { status: 503 });
  const t = now();
  return { ...snapshot, now: t, state: feedState(t, snapshot.feed), recorderAge: t - (heartbeat?.at ?? 0), errors: heartbeat?.errors ?? {} };
}

/** One piece of scenery. The name is matched whole, so nothing outside public/map can be asked for. */
function mapPiece(name) {
  const file = at(`public/map/${name}.json`);
  if (!existsSync(file)) return null;
  return cached(`map/${name}`, Infinity, () => JSON.parse(readFileSync(file, 'utf8')), statSync(file).mtimeMs);
}

const API = {
  '/api/city': () => cached('city', Infinity, cityForClient, existsSync(at('data/static.json')) && statSync(at('data/static.json')).mtimeMs),
  '/api/live': () => cached('live', 3000, live),
  // ponytail: worked out per request; about 5 ms a stop. Put a short cache in front if it ever gets real traffic.
  '/api/stop': (query) => pack(stopBoard(query.get('id') ?? '')),
  '/api/stats': (query) => {
    const place = query.get('place') ?? 'campus';
    const days = query.get('days') ?? 'all';
    if (!['campus', 'city'].includes(place) || !['all', 'weekday', 'weekend'].includes(days)) {
      throw Object.assign(new Error('place must be campus or city; days must be all, weekday or weekend'), { status: 400 });
    }
    const ready = stats.get(`${place}:${days}`);
    if (!ready) throw Object.assign(new Error('Still adding up the receipts. Try again in a minute.'), { status: 503 });
    return ready;
  },
};

createServer((req, res) => {
  const send = (status, headers, body) => res.writeHead(status, { ...HEADERS, ...headers }).end(req.method === 'HEAD' ? undefined : body);
  try {
    if (!['GET', 'HEAD'].includes(req.method)) return send(405, { allow: 'GET, HEAD' });
    const url = new URL(req.url, 'http://localhost');
    if (Object.hasOwn(FILES, url.pathname)) {
      const [file, type] = FILES[url.pathname];
      return send(200, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-cache' }, readFileSync(at(file)));
    }
    const piece = /^\/map\/(base|\d{1,3}_\d{1,3})\.json$/.exec(url.pathname);
    const found = piece ? mapPiece(piece[1]) : Object.hasOwn(API, url.pathname) ? API[url.pathname](url.searchParams) : null;
    if (!found) return send(404, { 'content-type': 'text/plain' }, 'Not found');
    const { raw, zip, etag } = found;
    const headers = { 'content-type': 'application/json', 'cache-control': 'no-cache', etag, vary: 'accept-encoding', 'x-server-ms': String(Date.now()) };
    if (req.headers['if-none-match'] === etag) return send(304, headers);
    const gzip = /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
    return send(200, gzip ? { ...headers, 'content-encoding': 'gzip' } : headers, gzip ? zip : raw);
  } catch (error) {
    if (!error.status) console.error(req.url, error);
    return send(error.status ?? 500, { 'content-type': 'application/json' }, JSON.stringify({ error: error.status ? error.message : 'Something broke on the server.' }));
  }
}).listen(PORT, HOST, () => console.log(`Late Again: http://${HOST}:${PORT}`));
