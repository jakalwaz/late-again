// What is coming to one stop: live predictions where a bus is really out there, the timetable where it is not.
import { localParts, serviceMidnight } from './time.js';

const WINDOW_S = 90 * 60;
const LOOKBACK_S = 90 * 60; // a bus can be this late and still be on its way
const MISSING_S = 300; //      a trip that should have started this long ago with no bus is suspicious
const LIMIT = 12;

/** Lookup tables that stay the same for as long as the timetable does. */
export function indexCity(city) {
  const visits = Map.groupBy(
    Object.entries(city.patterns).flatMap(([pattern, p]) => p.stops.flatMap(([seq, stop], i) => (i < p.stops.length - 1 ? [{ stop, pattern, seq, i }] : []))),
    (v) => v.stop,
  ); // the last stop of a trip is left out: nobody boards there
  const trips = Map.groupBy(Object.entries(city.trips), ([, t]) => t.pattern);
  return { visits, trips };
}

/**
 * vehicles: the live snapshot. predictions: { trips: { id: { seq: time } }, canceled: [id] }.
 * wasSeen(date, trip) says whether the tracker ever showed a bus on that trip.
 * Rows come back soonest first: { trip, route, headsign, time, scheduled, state, bus }, where state is
 * live | scheduled | missing | canceled.
 */
export function board({ city, index, stop, now, vehicles, predictions, wasSeen }) {
  const running = new Map(vehicles.filter((v) => v.status === 'running').map((v) => [v.trip, v]));
  const canceled = new Set(predictions?.canceled ?? []);
  const today = localParts(now).date;
  const yesterday = localParts(serviceMidnight(today) - 12 * 3600).date;

  const judge = ({ id, trip, date, seq, scheduled, start }) => {
    if (canceled.has(id)) return scheduled >= now ? { state: 'canceled', time: scheduled } : null;
    const bus = running.get(id);
    if (bus) {
      const time = predictions?.trips[id]?.[seq];
      return time >= now ? { state: 'live', time, bus: bus.bus } : null; // no prediction left: it has gone by
    }
    if (scheduled < now) return null;
    const missing = start < now - MISSING_S && !wasSeen(date, id);
    return { state: missing ? 'missing' : 'scheduled', time: scheduled };
  };

  return [yesterday, today].flatMap((date) => {
    const services = new Set(city.calendar?.[date] ?? []);
    const midnight = serviceMidnight(date);
    return (index.visits.get(stop) ?? []).flatMap(({ pattern, seq, i }) => (index.trips.get(pattern) ?? []).flatMap(([id, trip]) => {
      const scheduled = midnight + trip.times[i];
      if (!services.has(trip.service) || scheduled < now - LOOKBACK_S || scheduled > now + WINDOW_S) return [];
      const verdict = judge({ id, trip, date, seq, scheduled, start: midnight + trip.times[0] });
      return verdict ? [{ trip: id, route: trip.route, headsign: trip.headsign, scheduled, bus: null, ...verdict }] : [];
    }));
  }).toSorted((a, b) => a.time - b.time).slice(0, LIMIT);
}
