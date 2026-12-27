// All service-day arithmetic lives here. GTFS times count from "noon minus 12 h" in
// the agency's zone and run past 24:00:00 for trips that finish after midnight.
export const ZONE = 'America/Toronto';

const parts = new Intl.DateTimeFormat('en-CA', {
  timeZone: ZONE, hourCycle: 'h23', weekday: 'short',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

export function localParts(epoch) {
  const p = Object.fromEntries(parts.formatToParts(new Date(epoch * 1000)).map((x) => [x.type, x.value]));
  return { date: `${p.year}${p.month}${p.day}`, hour: Number(p.hour), minute: Number(p.minute), weekday: p.weekday };
}

/** "25:10:00" -> 90600; null when malformed. */
export function clockSeconds(text) {
  const m = /^\s*(\d{1,2}):([0-5]\d):([0-5]\d)\s*$/.exec(text ?? '');
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
}

const midnights = new Map();

/** Epoch second that GTFS time 00:00:00 refers to on a YYYYMMDD service date. */
export function serviceMidnight(date) {
  if (!/^\d{8}$/.test(date)) throw new Error(`bad service date: ${date}`);
  if (!midnights.has(date)) {
    const noonUtc = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(4, 6)) - 1, Number(date.slice(6, 8)), 12) / 1000;
    const { hour } = localParts(noonUtc); // 7 in winter, 8 in summer
    midnights.set(date, noonUtc + (12 - hour) * 3600 - 12 * 3600);
  }
  return midnights.get(date);
}

/**
 * The feed dates a trip that starts after midnight by the calendar ("24:30" on the 23rd arrives as the 24th).
 * If that puts its start more than half a day ahead of t, it belongs to the day before.
 */
export function serviceDate(date, firstTime, t) {
  const midnight = serviceMidnight(date);
  return midnight + firstTime - t > 12 * 3600 ? localParts(midnight - 12 * 3600).date : date;
}
