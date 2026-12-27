// Static GTFS: a tiny zip reader, a CSV reader, and the compact schedule the app needs.
import { inflateRawSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { cumulative, projections } from './geo.js';
import { clockSeconds } from './time.js';

const MAX_ENTRY = 200 * 1024 * 1024;

/** Read named files out of a zip buffer (stored or deflated entries, no zip64). */
export function unzip(buf, wanted) {
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error('not a zip file');
  const files = {};
  let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < buf.readUInt16LE(eocd + 10); i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('corrupt zip directory');
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const local = buf.readUInt32LE(p + 42);
    if (wanted.includes(name)) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const raw = buf.subarray(start, start + size);
      if (method !== 0 && method !== 8) throw new Error(`unsupported zip method ${method}`);
      files[name] = (method ? inflateRawSync(raw, { maxOutputLength: MAX_ENTRY }) : raw).toString('utf8');
    }
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  for (const name of wanted) if (!(name in files)) throw new Error(`${name} missing from GTFS zip`);
  return files;
}

const splitLine = (line) => {
  if (!line.includes('"')) return line.split(',');
  return [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map((m) => (m[1] ?? m[2] ?? '').replaceAll('""', '"'));
};

/** Calls row(get) per line; get('column') returns a trimmed string. */
export function eachRow(text, row) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const index = Object.fromEntries(splitLine(lines[0]).map((h, i) => [h.trim(), i]));
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) continue;
    const cells = splitLine(lines[i]);
    row((col) => (cells[index[col]] ?? '').trim());
  }
}

/** Drop points that sit within `tol` metres of the line between their neighbours (Douglas-Peucker). */
function simplify(points, tol = 3) {
  const keep = new Set([0, points.length - 1]);
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const line = [points[a], points[b]];
    const cum = cumulative(line);
    let worst = tol;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const off = projections(line, cum, points[i][0], points[i][1])[0]?.off ?? 0;
      if (off > worst) [worst, at] = [off, i];
    }
    if (at > 0) {
      keep.add(at);
      stack.push([a, at], [at, b]);
    }
  }
  return points.filter((_, i) => keep.has(i));
}

/** Place stops along a shape in visiting order, so loops do not fold back. */
function placeStops(points, cum, stopList, stops) {
  let from = 0;
  return stopList.map(([, id]) => {
    const s = stops[id];
    const all = projections(points, cum, s.lat, s.lon, from);
    if (!all.length) return Math.round(from);
    const best = Math.min(...all.map((p) => p.off));
    from = all.find((p) => p.off <= best + 12).d;
    return Math.round(from);
  });
}

const WEEK = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/** { YYYYMMDD: [service ids running that day] } from the weekly pattern plus its dated exceptions. */
export function serviceDays(calendarText, datesText) {
  const days = {};
  eachRow(calendarText, (g) => {
    const [from, to] = [g('start_date'), g('end_date')].map((d) => Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8)));
    for (let t = from; t <= to; t += 86_400_000) {
      const day = new Date(t);
      if (g(WEEK[day.getUTCDay()]) === '1') (days[day.toISOString().slice(0, 10).replaceAll('-', '')] ??= new Set()).add(g('service_id'));
    }
  });
  eachRow(datesText, (g) => {
    const day = (days[g('date')] ??= new Set());
    if (g('exception_type') === '1') day.add(g('service_id'));
    else day.delete(g('service_id'));
  });
  return Object.fromEntries(Object.entries(days).map(([date, ids]) => [date, [...ids]]));
}

const FILES = ['agency.txt', 'calendar.txt', 'calendar_dates.txt', 'routes.txt', 'stops.txt', 'trips.txt', 'stop_times.txt', 'shapes.txt', 'feed_info.txt'];

export function buildStatic(zipBuffer) {
  const f = unzip(zipBuffer, FILES);

  const routes = {};
  eachRow(f['routes.txt'], (g) => {
    routes[g('route_id')] = { short: g('route_short_name').replace(/^0+/, '') || g('route_id') };
  });

  const stops = {};
  eachRow(f['stops.txt'], (g) => {
    const lat = Number(g('stop_lat'));
    const lon = Number(g('stop_lon'));
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    const name = g('stop_name').replace(/\s+-\s+#\d+$/, '').replace(/\s+/g, ' ');
    stops[g('stop_id')] = { name, code: g('stop_code'), lat, lon };
  });

  const rawShapes = {};
  eachRow(f['shapes.txt'], (g) => {
    (rawShapes[g('shape_id')] ??= []).push([Number(g('shape_pt_sequence')), Number(g('shape_pt_lat')), Number(g('shape_pt_lon'))]);
  });
  const shapes = {};
  for (const [id, pts] of Object.entries(rawShapes)) {
    const points = simplify(pts.toSorted((a, b) => a[0] - b[0]).map(([, lat, lon]) => [lat, lon]));
    shapes[id] = { points, cum: cumulative(points) };
  }

  const tripStops = {};
  eachRow(f['stop_times.txt'], (g) => {
    (tripStops[g('trip_id')] ??= []).push([Number(g('stop_sequence')), g('stop_id'), Number(g('timepoint') === '1'), clockSeconds(g('arrival_time'))]);
  });

  const patterns = {};
  const trips = {};
  eachRow(f['trips.txt'], (g) => {
    const id = g('trip_id');
    const shape = g('shape_id');
    const rows = (tripStops[id] ?? []).toSorted((a, b) => a[0] - b[0]).filter(([, stop, , time]) => stops[stop] && time != null);
    if (!shapes[shape] || rows.length < 2) return;
    const list = rows.map(([seq, stop, timepoint]) => [seq, stop, timepoint]);
    const key = createHash('sha1').update(shape + JSON.stringify(list)).digest('hex').slice(0, 10);
    patterns[key] ??= { shape, route: g('route_id'), stops: list, dist: placeStops(shapes[shape].points, shapes[shape].cum, list, stops) };
    trips[id] = { route: g('route_id'), service: g('service_id'), headsign: g('trip_headsign'), pattern: key, times: rows.map((r) => r[3]) };
  });

  let info = {};
  eachRow(f['feed_info.txt'], (g) => {
    info = { version: g('feed_version'), start: g('feed_start_date'), end: g('feed_end_date') };
  });
  return { info, calendar: serviceDays(f['calendar.txt'], f['calendar_dates.txt']), routes, stops, shapes, patterns, trips };
}
