import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { feedState, parseAlerts, parseTripUpdates, parseVehicles } from '../lib/feed.js';
import { arrivals, outlook, track } from '../lib/lateness.js';
import { clockSeconds, localParts, serviceDate, serviceMidnight } from '../lib/time.js';
import { cumulative } from '../lib/geo.js';
import { openStore } from '../lib/store.js';
import { reliability } from '../lib/stats.js';
import { eachRow, serviceDays } from '../lib/gtfs.js';
import { board, indexCity } from '../lib/board.js';
import { judge } from '../lib/noshow.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const NOW = 1798073475; // when the fixtures were saved
const DATE = '20261223';

test('a cancelled trip counts even when the feed lists no stops', () => {
  const trip = { trip_id: 't1', start_date: DATE, route_id: '02', schedule_relationship: 3 };
  const feed = { header: { timestamp: NOW }, entity: [{ id: '1', trip_update: { trip } }] };
  assert.equal(parseTripUpdates(feed).trips.get('t1').canceled, true);
});

// A straight 2 km street with stops every 500 m, timetabled two minutes apart from 20:00.
const points = [[43.0, -81.27], [43.0 + 2000 / 111320, -81.27]];
const shape = { points, cum: cumulative(points) };
const pattern = { shape: 's', stops: [1, 2, 3, 4, 5].map((n) => [n, `S${n}`, Number(n % 2)]), dist: [0, 500, 1000, 1500, 2000] };
const EIGHT = 20 * 3600;
const trip = { pattern: 'p', times: [0, 120, 240, 360, 480].map((s) => EIGHT + s) };
const start = serviceMidnight(DATE) + EIGHT;
const fixAt = (metres, ts, more = {}) => ({ trip: 'T', date: DATE, ts, lat: 43 + metres / 111320, lon: -81.27, ...more });
const drive = (fixes, update) => fixes.reduce(({ state, all }, fix) => {
  const step = track({ state, fix, trip, pattern, shape, update });
  return { state: step.state, all: [...all, ...step.found] };
}, { state: null, all: [] }).all;
const update = (times, extra = {}) => ({ stops: new Map(Object.entries(times).map(([seq, time]) => [Number(seq), { stop: `S${seq}`, time, skipped: false, ...extra[seq] }])) });

test('real vehicle and alert feeds parse; bad entities are counted, not trusted', () => {
  const raw = fixture('vehicles');
  const ok = parseVehicles(raw, NOW);
  assert.equal(ok.vehicles.length, 2);
  assert.equal(ok.rejected, 0);
  const [first] = raw.entity;
  const broken = [
    { ...first, vehicle: { ...first.vehicle, position: { latitude: 0, longitude: 0 } } },
    { ...first, vehicle: { ...first.vehicle, timestamp: NOW + 4000 } },
    { ...first, vehicle: { ...first.vehicle, trip: null } },
    { ...first, vehicle: null },
  ];
  const bad = parseVehicles({ ...raw, entity: broken }, NOW);
  assert.deepEqual([bad.vehicles.length, bad.rejected], [0, 4]);
  assert.throws(() => parseVehicles({ error: 'maintenance' }, NOW), /unexpected feed shape/);
  assert.ok(parseAlerts(fixture('alerts'), NOW).every((a) => a.routes.length && a.title));
});

test('a stop with no arrival block is no data, never on time', () => {
  const { trips } = parseTripUpdates(fixture('trips'));
  const skipped = [...trips.values()].flatMap((t) => [...t.stops.values()]).filter((s) => s.skipped);
  assert.ok(skipped.length > 0);
  assert.ok(skipped.every((s) => s.time === null));
  const view = outlook({ trip, pattern, date: DATE, update: undefined, now: start });
  assert.deepEqual([view.status, view.delay], ['nodata', null]);
});

test('delay 0 before departure is an assumption, delay 0 under way is a measurement', () => {
  const times = Object.fromEntries(trip.times.map((s, i) => [i + 1, serviceMidnight(DATE) + s]));
  assert.deepEqual(outlook({ trip, pattern, date: DATE, update: update(times), now: start - 300 }).status, 'waiting');
  const running = outlook({ trip, pattern, date: DATE, update: update(times), now: start + 60 });
  assert.deepEqual([running.status, running.delay, running.next[0].stop], ['running', 0, 'S2']);
});

test('arrival is where the GPS track crosses the stop, interpolated between fixes', () => {
  // 10 m/s, passing S2 (line at 480 m) at start + 168 s: 48 s late.
  const found = drive([fixAt(400, start + 160), fixAt(600, start + 180)]);
  assert.equal(found.length, 1);
  assert.deepEqual([found[0].seq, found[0].source], [2, 'gps']);
  assert.ok(Math.abs(found[0].delay - 48) <= 1, `delay ${found[0].delay}`);
});

test('origin layover, skipped stops, repeated fixes and GPS jumps produce no arrivals', () => {
  assert.deepEqual(drive([fixAt(0, start - 200), fixAt(100, start + 20)]), []);
  assert.deepEqual(drive([fixAt(400, start), fixAt(600, start + 20)], update({ 2: null }, { 2: { skipped: true } })), []);
  assert.deepEqual(drive([fixAt(400, start), fixAt(400, start), fixAt(420, start - 5)]), []);
  assert.deepEqual(drive([fixAt(400, start), fixAt(1900, start + 20)]), []);
  assert.deepEqual(drive([fixAt(400, start), fixAt(600, start + 20, { lon: -81.26 })]), []); // off route
});

test('a long GPS gap uses the last prediction only when it falls inside the gap', () => {
  const fixes = [fixAt(400, start + 100), fixAt(600, start + 400)];
  assert.deepEqual(drive(fixes, update({ 2: start + 200 })).map((a) => [a.delay, a.source]), [[80, 'feed']]);
  assert.deepEqual(drive(fixes, update({ 2: start + 900 })), []);
  assert.deepEqual(drive(fixes), []);
});

test('after-midnight service times belong to the previous service date', () => {
  assert.equal(clockSeconds(' 25:10:00'), 90600);
  assert.equal(clockSeconds('25:61:00'), null);
  const t = serviceMidnight(DATE) + clockSeconds('25:10:00');
  assert.equal(new Date(t * 1000).toISOString(), '2026-12-24T06:10:00.000Z');
  assert.deepEqual([localParts(t).date, localParts(t).hour], ['20261224', 1]);
  const late = { ...trip, times: [90000, 90600, 91200, 91800, 92400] };
  const found = arrivals({ trip: late, pattern, date: DATE, prev: { d: 400, ts: t + 50 }, cur: { d: 600, ts: t + 90 } });
  assert.deepEqual([found[0].date, found[0].delay], [DATE, 66]);
});

test('a trip that starts after midnight is moved back from the calendar date the feed gives it', () => {
  const at = serviceMidnight('20261224') + 1800; // 00:30 on the 24th
  assert.equal(serviceDate('20261224', 88200, at), '20261223'); // timetabled 24:30, dated by calendar
  assert.equal(serviceDate('20261223', 88200, at), '20261223'); // already right
  assert.equal(serviceDate('20261223', 84600, at), '20261223'); // left 23:30, still out
  assert.equal(serviceDate('20261224', 21600, at + 4 * 3600), '20261224'); // waiting for a 06:00 start
  assert.equal(serviceDate('20270101', 88200, serviceMidnight('20270101') + 1800), '20261231');
});

test('service days that change the clocks still start at noon minus twelve hours', () => {
  assert.equal(new Date(serviceMidnight('20260308') * 1000).toISOString(), '2026-03-08T04:00:00.000Z');
  assert.equal(new Date(serviceMidnight('20261101') * 1000).toISOString(), '2026-11-01T05:00:00.000Z');
});

test('feed schedule times agree with ours for a real trip', () => {
  const { trips } = parseTripUpdates(fixture('trips'));
  assert.equal(trips.get('2317765').stops.get(1).scheduled, serviceMidnight(DATE) + clockSeconds('19:52:00'));
});

test('staleness is judged by the age of the data', () => {
  assert.equal(feedState(NOW, NOW - 30), 'live');
  assert.equal(feedState(NOW, NOW - 200), 'stale');
  assert.equal(feedState(NOW, NOW - 5000), 'down');
  assert.equal(feedState(NOW, null), 'down');
});

test('trip + stop visit + service date is stored once, and small samples show no number', () => {
  const store = openStore(':memory:');
  const row = (n, seq, delay) => ({ date: DATE, trip: `T${n}`, seq, stop: 'NATSCI', route: '02', scheduled: start, delay, source: 'gps' });
  assert.equal(store.addArrivals([row(1, 2, 60), row(1, 2, 600)]), 1);
  assert.equal(store.addArrivals([row(1, 2, 60)]), 0);
  assert.equal(store.addArrivals([{ ...row(1, 2, 60), date: '20261224' }]), 1);
  // 30 arrivals, but only from two trips: still suppressed.
  store.addArrivals(Array.from({ length: 30 }, (_, i) => row(1, 10 + i, 60)));
  assert.deepEqual([reliability(store.db).routes[0].n, reliability(store.db).routes[0].avg], [32, null]);
  store.addArrivals([2, 3, 4].map((n) => row(n, 2, 60)));
  assert.deepEqual([reliability(store.db).routes[0].trips, reliability(store.db).routes[0].avg], [5, 60]);
  store.close();
});

test('holidays swap the weekday service for another one', () => {
  const week = 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n2,1,1,1,1,1,0,0,20261221,20270103\n6,0,0,0,0,0,0,0,20261221,20270103';
  const days = serviceDays(week, 'service_id,date,exception_type\n2,20261225,2\n6,20261225,1');
  assert.deepEqual([days[20261224], days[20261225], days[20261226]], [['2'], ['6'], undefined]);
});

test('a trip is a no-show only if we watched the whole of it and no bus came', () => {
  const city = { calendar: { [DATE]: ['2'] }, trips: {
    came: { ...trip, service: '2', route: '02' }, ghost: { ...trip, service: '2', route: '02' }, sunday: { ...trip, service: '4', route: '02' },
  } };
  const end = start + 480;
  const minutes = Array.from({ length: 12 }, (_, i) => start - 60 + i * 60);
  const ask = (more) => judge({ city, date: DATE, now: end + 3600, minutes, seen: new Set(['came']), settled: new Set(), ...more }).map((r) => [r.trip, r.came]);
  assert.deepEqual(ask(), [['came', true], ['ghost', false]]);
  assert.deepEqual(ask({ now: end + 3500 }), []); // it might still turn up
  assert.deepEqual(ask({ minutes: minutes.filter((m) => m < start + 120) }), []); // we stopped watching
  assert.deepEqual(ask({ minutes: [] }), []);
  assert.deepEqual(ask({ settled: new Set(['ghost']) }), [['came', true]]);
  assert.deepEqual(judge({ city: { ...city, since: start + 1 }, date: DATE, now: end + 3600, minutes, seen: new Set(), settled: new Set() }), []);

  const store = openStore(':memory:');
  store.addSighting(start, [{ date: DATE, trip: 'came' }]);
  assert.deepEqual([...store.evidence(DATE, start - 60).seen], ['came']);
  store.addOutcomes([{ date: DATE, trip: 'came', route: '02', start, came: true }, { date: DATE, trip: 'ghost', route: '02', start, came: false }]);
  store.addCancellation(DATE, 'ghost', '02');
  assert.deepEqual({ ...reliability(store.db).noShows[0] }, { route: '02', due: 2, missing: 1, canceled: 1 });
  assert.equal(reliability(store.db, { days: 'weekend' }).noShows.length, 0);
  store.close();
});

test('a stop board trusts live buses, falls back to the timetable, and flags trips with no bus', () => {
  const run = (shift) => ({ ...trip, service: '2', route: '02', headsign: 'Town', times: trip.times.map((s) => s + shift) });
  const city = { calendar: { [DATE]: ['2'] }, patterns: { p: pattern }, trips: { live: run(0), ghost: run(60), later: run(3600), gone: run(120), axed: run(1800), sunday: { ...run(0), service: '4' } } };
  const now = start + 440;
  const ask = (more) => board({
    city, index: indexCity(city), stop: 'S4', now, wasSeen: () => false,
    vehicles: [{ bus: '7', trip: 'live', status: 'running' }, { bus: '8', trip: 'gone', status: 'running' }],
    predictions: { trips: { live: { 4: now + 90 }, gone: { 5: now + 60 } }, canceled: ['axed'] }, ...more,
  }).map((r) => [r.trip, r.state, r.time - now]);
  assert.deepEqual(ask(), [['live', 'live', 90], ['axed', 'canceled', 1720], ['later', 'scheduled', 3520]]);
  assert.deepEqual(ask({ now: start + 400 })[0], ['ghost', 'missing', -20]);
  assert.deepEqual(ask({ now: start + 400, wasSeen: () => true })[0], ['ghost', 'scheduled', -20]);
  assert.deepEqual(ask({ stop: 'S5' }), []); // the end of the line
});

test('csv rows with quotes, blank cells and a byte-order mark', () => {
  const rows = [];
  eachRow('\uFEFFa,b,c\r\n"x, ""y""",,3\r\n', (g) => rows.push([g('a'), g('b'), g('c')]));
  assert.deepEqual(rows, [['x, "y"', '', '3']]);
});
