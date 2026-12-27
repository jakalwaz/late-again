import { DatabaseSync } from 'node:sqlite';
import { localParts } from './time.js';

// Primary key = one bus trip, one stop visit, one service date. The first arrival wins.
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS arrivals (
    service_date INTEGER NOT NULL,
    trip_id      TEXT    NOT NULL,
    stop_seq     INTEGER NOT NULL,
    stop_id      TEXT    NOT NULL,
    route_id     TEXT    NOT NULL,
    scheduled    INTEGER NOT NULL,
    delay        INTEGER NOT NULL,
    hour         INTEGER NOT NULL,
    weekend      INTEGER NOT NULL,
    source       TEXT    NOT NULL CHECK (source IN ('gps', 'feed')),
    PRIMARY KEY (service_date, trip_id, stop_seq)
  ) WITHOUT ROWID, STRICT;
  CREATE TABLE IF NOT EXISTS cancellations (
    service_date INTEGER NOT NULL, trip_id TEXT NOT NULL, route_id TEXT NOT NULL,
    PRIMARY KEY (service_date, trip_id)
  ) WITHOUT ROWID, STRICT;
  CREATE TABLE IF NOT EXISTS seen (
    service_date INTEGER NOT NULL, trip_id TEXT NOT NULL,
    PRIMARY KEY (service_date, trip_id)
  ) WITHOUT ROWID, STRICT;
  CREATE TABLE IF NOT EXISTS watched (minute INTEGER PRIMARY KEY) STRICT;
  CREATE TABLE IF NOT EXISTS outcomes (
    service_date INTEGER NOT NULL, trip_id TEXT NOT NULL, route_id TEXT NOT NULL,
    start INTEGER NOT NULL, weekend INTEGER NOT NULL, came INTEGER NOT NULL,
    PRIMARY KEY (service_date, trip_id)
  ) WITHOUT ROWID, STRICT;
  CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID, STRICT;
`;

export function openStore(path) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; ${SCHEMA}`);
  const insert = db.prepare(`INSERT INTO arrivals VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`);
  const cancel = db.prepare(`INSERT INTO cancellations VALUES (?, ?, ?) ON CONFLICT DO NOTHING`);
  const put = db.prepare(`INSERT INTO state VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`);
  const see = db.prepare('INSERT INTO seen VALUES (?, ?) ON CONFLICT DO NOTHING');
  const watch = db.prepare('INSERT INTO watched VALUES (?) ON CONFLICT DO NOTHING');
  const settle = db.prepare('INSERT INTO outcomes VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING');
  const read = db.prepare(`SELECT value FROM state WHERE key = ?`);

  function transaction(work) {
    db.exec('BEGIN');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return {
    db,
    close: () => db.close(),
    put: (key, value) => put.run(key, JSON.stringify(value)),
    get: (key) => JSON.parse(read.get(key)?.value ?? 'null'),
    /** One good look at the whole city: when it was, and which trips had a bus. */
    addSighting: (t, trips) => transaction(() => {
      watch.run(t - (t % 60));
      for (const { date, trip } of trips) see.run(Number(date), trip);
    }),
    /** What judge() needs to know about one service date. */
    evidence(date, from) {
      const ids = (table) => new Set(db.prepare(`SELECT trip_id FROM ${table} WHERE service_date = ?`).all(Number(date)).map((r) => r.trip_id));
      const minutes = db.prepare('SELECT minute FROM watched WHERE minute >= ? ORDER BY minute').all(from).map((r) => r.minute);
      return { seen: ids('seen'), settled: ids('outcomes'), minutes };
    },
    addOutcomes: (rows) => transaction(() => {
      for (const r of rows) settle.run(Number(r.date), r.trip, r.route, r.start, isWeekend(r.date), Number(r.came));
    }),
    /** Returns how many rows were new. */
    addArrivals: (rows) => transaction(() => {
      let added = 0;
      for (const r of rows) {
        const { hour } = localParts(r.scheduled);
        added += Number(insert.run(Number(r.date), r.trip, r.seq, r.stop, r.route, r.scheduled, r.delay, hour, isWeekend(r.date), r.source).changes);
      }
      return added;
    }),
    addCancellation: (date, trip, route) => cancel.run(Number(date), trip, route),
  };
}

const serviceNoon = (date) => Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8), 17) / 1000;
const isWeekend = (date) => Number(localParts(serviceNoon(date)).weekday.startsWith('S'));
