// Reliability numbers. Every one carries its sample size; small samples come back with no number at all.
export const MIN_ARRIVALS = 20;
export const MIN_TRIPS = 5; //  one late trip makes 40 late arrivals, so trips are what really count
export const LATE_S = 300;
const SANE = [-1200, 5400]; //  outside this a bus is running a different trip than the feed claims

// Western University main campus and its gates.
export const CAMPUS = [
  'ALUMHAL1', 'ALUMHAL2', 'DELAHAL2', 'DELAHALL', 'LAMBMID1', 'MIDDPERT', 'NATSCI', 'RICHUNI1', 'RICHUNI2', 'UNIVHOS1', 'UNIVHOS2',
  'UNIVRIC1', 'UNIVSUN1', 'UNIVSUN2', 'WESTELG1', 'WESTELG2', 'WESTELG3', 'WESTLAM1', 'WESTLAM2', 'WESTPHA3',
];

const FILTER = `
  FROM arrivals
  WHERE delay BETWEEN ${SANE[0]} AND ${SANE[1]}
    AND (:campus = 0 OR stop_id IN (SELECT value FROM json_each(:stops)))
    AND (:weekend = -1 OR weekend = :weekend)`;
const MEASURES = `
  COUNT(*) AS n, COUNT(DISTINCT service_date || '/' || trip_id) AS trips, AVG(delay) AS avg,
  AVG(delay > ${LATE_S}) AS late`;

const honest = ({ n, trips, avg, late, ...rest }) => {
  const enough = n >= MIN_ARRIVALS && trips >= MIN_TRIPS;
  return { ...rest, n, trips, avg: enough ? Math.round(avg) : null, late: enough ? Math.round(late * 100) : null };
};

// ponytail: full scan per filter, about 2 s per 2M rows. It runs in a worker, so it costs freshness, not uptime; add a roll-up table once a refresh takes minutes.
export function reliability(db, { place = 'campus', days = 'all' } = {}) {
  const args = { campus: Number(place === 'campus'), stops: JSON.stringify(CAMPUS), weekend: { all: -1, weekday: 0, weekend: 1 }[days] };
  const byHour = db.prepare(`SELECT route_id AS route, hour, ${MEASURES} ${FILTER} GROUP BY route_id, hour`).all(args);
  const byRoute = db.prepare(`SELECT route_id AS route, ${MEASURES} ${FILTER} GROUP BY route_id`).all(args);
  const record = db.prepare(`
    SELECT COUNT(*) AS arrivals, COUNT(DISTINCT service_date) AS days, MIN(service_date) AS firstDay, MAX(service_date) AS lastDay,
      MIN(scheduled + delay) AS firstAt, MAX(scheduled + delay) AS lastAt, SUM(source = 'gps') AS gps,
      SUM(delay NOT BETWEEN ${SANE[0]} AND ${SANE[1]}) AS excluded FROM arrivals`).get();
  const { canceled } = db.prepare('SELECT COUNT(*) AS canceled FROM cancellations').get();
  const noShows = db.prepare(`
    SELECT o.route_id AS route, COUNT(*) AS due, SUM(came = 0) AS missing, SUM(came = 0 AND c.trip_id IS NOT NULL) AS canceled
    FROM outcomes o LEFT JOIN cancellations c USING (service_date, trip_id)
    WHERE :weekend = -1 OR weekend = :weekend GROUP BY o.route_id`).all({ weekend: args.weekend });
  return {
    noShows,
    record: { ...record, canceled },
    rule: { minArrivals: MIN_ARRIVALS, minTrips: MIN_TRIPS, lateS: LATE_S },
    routes: byRoute.map(honest),
    hours: byHour.map(honest),
  };
}
