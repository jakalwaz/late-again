// Which timetabled trips never had a bus. Silent about any trip we were not watching from start to finish.
import { serviceMidnight } from './time.js';

export const WATCH = {
  graceS: 3600, //  a bus this far past its trip's scheduled end is not coming
  maxGapS: 300, //  a longer hole in our own recording and the trip is not judged
};

/** True when recordings (sorted epoch seconds) cover from..to without a hole. */
export function covered(minutes, from, to) {
  const inside = minutes.filter((m) => m >= from - WATCH.maxGapS && m <= to + WATCH.maxGapS);
  const marks = [from - WATCH.maxGapS, ...inside, to + WATCH.maxGapS];
  return marks.every((m, i) => i === 0 || m - marks[i - 1] <= WATCH.maxGapS);
}

/** Trips of one service date that are over and were watched throughout: [{ date, trip, route, start, came }]. */
export function judge({ city, date, now, minutes, seen, settled }) {
  const running = new Set(city.calendar?.[date] ?? []);
  const midnight = serviceMidnight(date);
  return Object.entries(city.trips).flatMap(([id, trip]) => {
    if (!running.has(trip.service) || settled.has(id)) return [];
    const start = midnight + trip.times[0];
    const end = midnight + trip.times.at(-1);
    if (end + WATCH.graceS > now || start < (city.since ?? 0)) return [];
    // Judging only the trips that came would flatter the city, so both kinds need the same coverage.
    return covered(minutes, start, end) ? [{ date, trip: id, route: trip.route, start, came: seen.has(id) }] : [];
  });
}
