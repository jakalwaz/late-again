// What "late" means. Pure functions only; the README explains the reasoning.
import { projections, snap } from './geo.js';
import { serviceMidnight } from './time.js';

export const RULE = {
  offRouteM: 60, //      further than this from the shape: detour or bad GPS, not measured
  arriveM: 20, //        "at the stop" starts this many metres before it
  maxGapS: 90, //        GPS fixes closer than this are interpolated
  maxFallbackGapS: 600, // longer gaps may use the feed's last prediction
  maxMps: 30, //         faster than 108 km/h is a GPS jump
};

/** Where the feed expects a trip to be at time t, in metres along its route. */
export function expectedDistance(pattern, update, t) {
  let before = null;
  for (let i = 0; i < pattern.stops.length; i++) {
    const time = update?.stops.get(pattern.stops[i][0])?.time;
    if (!time) continue;
    if (time >= t) {
      if (!before) return pattern.dist[i];
      const f = (t - before.time) / Math.max(1, time - before.time);
      return before.d + f * (pattern.dist[i] - before.d);
    }
    before = { time, d: pattern.dist[i] };
  }
  return before?.d ?? null;
}

/** Metres along the route for a new fix, or null when it cannot be this trip's next position. */
export function locate(shape, prev, fix, expected) {
  if (!prev) {
    const p = snap(shape.points, shape.cum, fix.lat, fix.lon, expected);
    return p && p.off <= RULE.offRouteM ? p.d : null;
  }
  const reach = prev.d + (fix.ts - prev.ts) * RULE.maxMps + 150;
  const options = projections(shape.points, shape.cum, fix.lat, fix.lon, Math.max(0, prev.d - 60))
    .filter((p) => p.d <= reach && p.off <= RULE.offRouteM);
  if (!options.length) return null;
  const best = Math.min(...options.map((p) => p.off));
  // Nearly tied: take the earliest, so a loop is driven around rather than skipped.
  return options.find((p) => p.off <= best + 10).d;
}

/**
 * Arrivals implied by a bus moving from one accepted fix to the next.
 * prev/cur: { d, ts }. The origin (index 0) is never measured: buses lay over there.
 */
export function arrivals({ trip, pattern, date, update, prev, cur }) {
  const gap = cur.ts - prev.ts;
  if (gap <= 0 || cur.d <= prev.d) return [];
  const midnight = serviceMidnight(date);
  return pattern.stops.flatMap(([seq, stop], i) => {
    const line = pattern.dist[i] - RULE.arriveM;
    if (i === 0 || !(prev.d < line && line <= cur.d)) return [];
    const predicted = update?.stops.get(seq);
    if (predicted?.skipped) return [];
    const scheduled = midnight + trip.times[i];
    const row = (observed, source) => [{ date, seq, stop, scheduled, observed, delay: observed - scheduled, source }];
    if (gap <= RULE.maxGapS) return row(Math.round(prev.ts + (gap * (line - prev.d)) / (cur.d - prev.d)), 'gps');
    const t = predicted?.time;
    // The bus did pass the stop inside this gap; believe the prediction only if it agrees.
    return gap <= RULE.maxFallbackGapS && t >= prev.ts && t <= cur.ts ? row(t, 'feed') : [];
  });
}

/** One bus, one new fix: the next tracking state plus any arrivals it proves. */
export function track({ state, fix, trip, pattern, shape, update }) {
  const same = state?.trip === fix.trip && state.date === fix.date ? state : null;
  if (same && fix.ts <= same.ts) return { state: same, found: [] };
  const d = locate(shape, same, fix, expectedDistance(pattern, update, fix.ts));
  if (d == null) {
    const misses = (same?.misses ?? 0) + 1;
    return { state: same && misses < 4 ? { ...same, misses } : null, found: [], d: null };
  }
  const cur = { trip: fix.trip, date: fix.date, d: Math.max(d, same?.d ?? 0), ts: fix.ts, misses: 0 };
  return { state: cur, found: same ? arrivals({ trip, pattern, date: fix.date, update, prev: same, cur }) : [], d };
}

/** The upcoming stops of a trip and how the bus is doing now. */
export function outlook({ trip, pattern, date, update, now, limit = 6 }) {
  const midnight = serviceMidnight(date);
  const next = [];
  for (let i = 0; i < pattern.stops.length && next.length < limit; i++) {
    const [seq, stop, timepoint] = pattern.stops[i];
    const u = update?.stops.get(seq);
    if (!u || u.skipped || !u.time || u.time < now) continue;
    const scheduled = midnight + trip.times[i];
    next.push({ i, stop, time: u.time, scheduled, delay: u.time - scheduled, timepoint: Boolean(timepoint) });
  }
  const first = next[0];
  if (!first) return { status: 'nodata', delay: null, next };
  // Not yet departed: a zero here only means "assumed to leave on time".
  if (first.i === 0 && first.scheduled >= now) return { status: 'waiting', delay: null, next };
  return { status: 'running', delay: first.delay, next };
}
