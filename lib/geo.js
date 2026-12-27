// Flat-earth geometry in metres. London spans ~25 km, so the error is negligible.
const LAT0 = 42.98;
const M_LAT = 111320;
const M_LON = M_LAT * Math.cos((LAT0 * Math.PI) / 180);

export const toXY = (lat, lon) => [lon * M_LON, lat * M_LAT];

export const distM = (aLat, aLon, bLat, bLon) =>
  Math.hypot((aLat - bLat) * M_LAT, (aLon - bLon) * M_LON);

/** Cumulative distance in metres along [[lat, lon], ...]. */
export function cumulative(points) {
  let total = 0;
  return points.map((p, i) => {
    if (i) total += distM(points[i - 1][0], points[i - 1][1], p[0], p[1]);
    return Math.round(total * 10) / 10;
  });
}

/** Closest point of every segment: [{ d: along-route metres, off: metres away }]. */
export function projections(points, cum, lat, lon, from = 0) {
  const [px, py] = toXY(lat, lon);
  const out = [];
  for (let i = 1; i < points.length; i++) {
    if (cum[i] < from) continue;
    const [ax, ay] = toXY(...points[i - 1]);
    const [bx, by] = toXY(...points[i]);
    const len2 = (bx - ax) ** 2 + (by - ay) ** 2;
    const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / len2)) : 0;
    const d = cum[i - 1] + t * (cum[i] - cum[i - 1]);
    if (d < from) continue;
    out.push({ d, off: Math.hypot(px - ax - t * (bx - ax), py - ay - t * (by - ay)) });
  }
  return out;
}

/**
 * Snap to the route. A route can pass the same corner twice, so among segments
 * nearly as close as the best one, take the one nearest the expected distance.
 */
export function snap(points, cum, lat, lon, expected = null, slack = 25) {
  const all = projections(points, cum, lat, lon);
  if (!all.length) return null;
  const best = all.reduce((a, b) => (b.off < a.off ? b : a));
  if (expected == null) return best;
  return all
    .filter((p) => p.off <= best.off + slack)
    .reduce((a, b) => (Math.abs(b.d - expected) + b.off * 2 < Math.abs(a.d - expected) + a.off * 2 ? b : a));
}
