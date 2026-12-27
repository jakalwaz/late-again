// Validation of the three GTFS-realtime JSON feeds. Nothing past this file sees raw feed data.
const BOX = { lat: [42.8, 43.15], lon: [-81.5, -81.0] }; // greater London, Ontario
const SKIPPED = 1;
const CANCELED = 3;

const inside = (v, [lo, hi]) => typeof v === 'number' && v >= lo && v <= hi;
const id = (v) => (typeof v === 'string' || typeof v === 'number') && /^[\w.-]{1,40}$/.test(String(v)) ? String(v) : null;
const epoch = (v) => (Number.isInteger(v) && v > 1.5e9 && v < 4e9 ? v : null);

function entities(json) {
  const timestamp = epoch(json?.header?.timestamp);
  if (!timestamp || !Array.isArray(json.entity)) throw new Error('unexpected feed shape');
  return { timestamp, list: json.entity.filter((e) => e && !e.is_deleted) };
}

const tripRef = (t) => {
  const trip = id(t?.trip_id);
  const date = /^\d{8}$/.test(t?.start_date ?? '') ? t.start_date : null;
  return trip && date ? { trip, date, route: id(t.route_id), direction: t.direction_id === 1 ? 1 : 0, canceled: t.schedule_relationship === CANCELED } : null;
};

export function parseVehicles(json, now) {
  const { timestamp, list } = entities(json);
  const vehicles = list.flatMap(({ vehicle: v }) => {
    const ref = tripRef(v?.trip);
    const bus = id(v?.vehicle?.label) ?? id(v?.vehicle?.id);
    const ts = epoch(v?.timestamp);
    const { latitude: lat, longitude: lon, bearing } = v?.position ?? {};
    // A fix from the future or with no trip cannot be measured against a schedule.
    if (!ref || !bus || !ts || ts > now + 60 || !inside(lat, BOX.lat) || !inside(lon, BOX.lon)) return [];
    return [{ ...ref, bus, ts, lat, lon, bearing: inside(bearing, [0, 360]) ? bearing : null }];
  });
  return { timestamp, vehicles, rejected: list.length - vehicles.length };
}

/** trips: Map(trip id -> { stops: Map(sequence -> { stop, time, scheduled, skipped }) }) */
export function parseTripUpdates(json) {
  const { timestamp, list } = entities(json);
  const trips = new Map();
  let rejected = 0;
  for (const { trip_update: u } of list) {
    const ref = tripRef(u?.trip);
    // A cancelled trip may arrive with no stops at all.
    if (!ref || !(ref.canceled || Array.isArray(u.stop_time_update))) {
      rejected++;
      continue;
    }
    const stops = new Map();
    for (const s of u.stop_time_update ?? []) {
      if (!Number.isInteger(s?.stop_sequence) || !id(s.stop_id)) continue;
      const skipped = s.schedule_relationship === SKIPPED;
      const time = epoch(s.arrival?.time);
      const scheduled = epoch(s.arrival?.schedule_time);
      if (!skipped && !time) continue; // no arrival block means no data, never "on time"
      stops.set(s.stop_sequence, { stop: s.stop_id, time, scheduled, skipped });
    }
    trips.set(ref.trip, { ...ref, stops });
  }
  return { timestamp, trips, rejected };
}

const text = (t) => String(t?.translation?.[0]?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 600);

export function parseAlerts(json, now) {
  const { list } = entities(json);
  return list.flatMap(({ alert: a }) => {
    if (!a) return [];
    const active = !a.active_period?.length || a.active_period.some((p) => (p.start || 0) <= now && now <= (p.end || Infinity));
    const routes = [...new Set((a.informed_entity ?? []).map((e) => id(e?.route_id)).filter(Boolean))];
    return active && routes.length ? [{ routes, title: text(a.header_text), body: text(a.description_text) }] : [];
  });
}

export const STALE_S = 150;
export const DOWN_S = 900;

/** live | stale | down, judged by the age of the data itself, not by whether HTTP answered. */
export function feedState(now, feedTimestamp) {
  if (!feedTimestamp) return 'down';
  const age = now - feedTimestamp;
  return age > DOWN_S ? 'down' : age > STALE_S ? 'stale' : 'live';
}
