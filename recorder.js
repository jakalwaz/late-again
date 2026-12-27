// The only process that talks to the transit feeds. Writes arrivals and a live snapshot to SQLite.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildStatic } from './lib/gtfs.js';
import { feedState, parseAlerts, parseTripUpdates, parseVehicles } from './lib/feed.js';
import { outlook, track } from './lib/lateness.js';
import { openStore } from './lib/store.js';
import { judge } from './lib/noshow.js';
import { localParts, serviceDate, serviceMidnight } from './lib/time.js';

const DATA = new URL('./data/', import.meta.url);
const FEED = 'http://gtfs.ltconline.ca/';
const ZIP = 'https://www.londontransit.ca/gtfsfeed/google_transit.zip';
const AGENT = 'late-again/0.1 (hobby transit reliability recorder)';
const EVERY = { positions: 20, trips: 60, alerts: 300, schedule: 24 * 3600, outcomes: 600 }; // seconds
const TRAIL = 8;

const now = () => Math.floor(Date.now() / 1000);
const log = (...args) => console.log(new Date().toISOString(), ...args);

async function get(url, timeoutMs = 25_000) {
  const res = await fetch(url, { headers: { 'user-agent': AGENT }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  return res;
}

mkdirSync(DATA, { recursive: true });
const store = openStore(fileURLToPath(new URL('late.db', DATA)));

const beat = store.get('heartbeat');
if (beat && now() - beat.at < 60 && isRunning(beat.pid)) {
  console.error(`A recorder is already running (pid ${beat.pid}). Stop it first; the feed should have one poller.`);
  process.exit(1);
}
function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return pid !== process.pid;
  } catch {
    return false;
  }
}

let city = null; //                     static schedule
let updates = { timestamp: 0, trips: new Map() };
let alerts = [];
let tracks = new Map(); //              bus -> tracking state
let trails = new Map(); //              bus -> recent fixes for the map to glide along
let errors = {};

async function loadSchedule() {
  const file = new URL('static.json', DATA);
  try {
    if (!city) city = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    log('no saved schedule yet');
  }
  if (city?.calendar && now() - city.fetched < EVERY.schedule) return;
  const built = buildStatic(Buffer.from(await (await get(ZIP, 90_000)).arrayBuffer()));
  // Agencies post the next timetable early. Swapping it in before its first day would break every match.
  if (!Object.keys(built.trips).length || (city && built.info.start > localParts(now()).date)) {
    log(`schedule ${built.info.version} not in effect or empty; keeping the current one`);
    return;
  }
  // Renumbered trips would look like no-shows for the rest of the day, so only judge trips that start from here on.
  const renumbered = city && !Object.keys(built.trips).every((id) => city.trips[id]);
  city = { ...built, fetched: now(), since: renumbered ? now() : city?.since ?? 0 };
  writeFileSync(new URL('static.tmp', DATA), JSON.stringify(city));
  renameSync(new URL('static.tmp', DATA), file);
  log(`schedule ${city.info.version}: ${Object.keys(city.trips).length} trips`);
}

async function pollTrips() {
  updates = parseTripUpdates(await (await get(`${FEED}TripUpdate/TripUpdates.json`, 45_000)).json());
  for (const u of updates.trips.values()) {
    if (!u.canceled || !u.route) continue;
    const start = city?.trips[u.trip]?.times[0] ?? 0;
    store.addCancellation(serviceDate(u.date, start, now()), u.trip, u.route);
  }
}

/** Predictions for trips that have a bus; the rest of the feed only repeats the timetable. */
function savePredictions() {
  const out = new Set([...tracks.values()].map((s) => s.trip));
  const trips = [...updates.trips].filter(([id]) => out.has(id))
    .map(([id, u]) => [id, Object.fromEntries([...u.stops].filter(([, s]) => s.time && !s.skipped).map(([seq, s]) => [seq, s.time]))]);
  const canceled = [...updates.trips].filter(([, u]) => u.canceled).map(([id]) => id);
  store.put('predictions', { at: updates.timestamp, trips: Object.fromEntries(trips), canceled });
}

async function pollAlerts() {
  alerts = parseAlerts(await (await get(`${FEED}Alert/Alerts.json`)).json(), now());
}

async function pollPositions() {
  const t = now();
  const feed = parseVehicles(await (await get(`${FEED}Vehicle/VehiclePositions.json`)).json(), t);
  if (!city) return;
  const nextTracks = new Map();
  const nextTrails = new Map();
  const found = [];
  const sighted = [];
  let unknown = 0;
  const vehicles = feed.vehicles.filter((v) => !v.canceled).flatMap((raw) => {
    const trip = city.trips[raw.trip];
    if (!trip) {
      unknown++; // trip not in the schedule: nothing to be late against
      return [];
    }
    const fix = { ...raw, date: serviceDate(raw.date, trip.times[0], t) };
    sighted.push(fix);
    const pattern = city.patterns[trip.pattern];
    const update = updates.trips.get(fix.trip);
    const step = track({ state: tracks.get(fix.bus), fix, trip, pattern, shape: city.shapes[pattern.shape], update });
    if (step.state) nextTracks.set(fix.bus, step.state);
    found.push(...step.found.map((a) => ({ ...a, trip: fix.trip, route: trip.route })));

    const trail = trails.get(fix.bus) ?? [];
    const grown = trail.at(-1)?.ts === fix.ts ? trail
      : [...trail, { ts: fix.ts, lat: fix.lat, lon: fix.lon, shape: pattern.shape, d: step.d == null ? null : Math.round(step.d) }].slice(-TRAIL);
    nextTrails.set(fix.bus, grown);

    const view = outlook({ trip, pattern, date: fix.date, update, now: t });
    return [{
      bus: fix.bus, trip: fix.trip, route: trip.route, headsign: trip.headsign, bearing: fix.bearing, ts: fix.ts, trail: grown,
      status: view.status, delay: view.delay,
      next: view.next.map(({ stop, time, scheduled, delay, timepoint }) => ({ stop, time, scheduled, delay, timepoint })),
    }];
  });
  tracks = nextTracks;
  trails = nextTrails;
  savePredictions();
  // A frozen feed, an empty one, or one on another timetable is not a look at the city.
  if (feedState(t, feed.timestamp) === 'live' && sighted.length > unknown * 10) store.addSighting(t, sighted);
  const added = found.length ? store.addArrivals(found) : 0;
  store.put('live', { at: t, feed: feed.timestamp, tripsFeed: updates.timestamp, rejected: feed.rejected, unknown, vehicles, alerts });
  if (added) log(`+${added} arrivals, ${vehicles.length} buses, positions ${feedState(t, feed.timestamp)}`);
}

async function settleTrips() {
  if (!city?.calendar) return;
  const t = now();
  const today = localParts(t).date;
  const yesterday = localParts(serviceMidnight(today) - 12 * 3600).date;
  for (const date of [yesterday, today]) {
    const rows = judge({ city, date, now: t, ...store.evidence(date, serviceMidnight(date)) });
    store.addOutcomes(rows);
    if (rows.length) log(`${date}: ${rows.length} trips over, ${rows.filter((r) => !r.came).length} never showed`);
  }
}

/** Run a job forever; failures are logged, shown to users, and retried more slowly. */
async function every(name, seconds, job) {
  let failures = 0;
  for (;;) {
    const started = Date.now();
    try {
      await job();
      failures = 0;
      errors = { ...errors, [name]: null };
    } catch (error) {
      failures++;
      errors = { ...errors, [name]: `${error.message}`.slice(0, 200) };
      log(`${name} failed (${failures}):`, error.message);
    }
    try {
      store.put('heartbeat', { at: now(), pid: process.pid, errors });
    } catch (error) {
      log('heartbeat failed:', error.message);
    }
    const wait = Math.min(seconds * 2 ** Math.min(failures, 4), Math.max(seconds, 600));
    await new Promise((r) => setTimeout(r, Math.max(1000, wait * 1000 - (Date.now() - started))));
  }
}

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  store.close();
  process.exit(0);
});

log(`recorder pid ${process.pid}`);
every('schedule', 3600, loadSchedule);
every('trips', EVERY.trips, pollTrips);
every('alerts', EVERY.alerts, pollAlerts);
every('positions', EVERY.positions, pollPositions);
every('outcomes', EVERY.outcomes, settleTrips);
