// Adds up the reliability numbers off the main thread, so a big history never freezes the site.
import { DatabaseSync } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';
import { reliability } from './stats.js';

const REFRESH_MS = 5 * 60_000;
const RETRY_MS = 10_000; //  nothing recorded yet, or the database was busy

function refresh() {
  let wait = REFRESH_MS;
  let db = null;
  try {
    db = new DatabaseSync(workerData.path, { readOnly: true, timeout: 3000 });
    for (const place of ['campus', 'city']) for (const days of ['all', 'weekday', 'weekend']) {
      parentPort.postMessage({ key: `${place}:${days}`, stats: reliability(db, { place, days }) });
    }
  } catch (error) {
    console.error('stats refresh failed:', error.message);
    wait = RETRY_MS;
  } finally {
    db?.close();
  }
  setTimeout(refresh, wait);
}
refresh();
