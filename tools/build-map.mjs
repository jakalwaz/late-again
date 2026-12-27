// Step 2 of 2: pack data/osm into public/map. base.json holds the big shapes, x_y.json one square kilometre of detail.
// Coordinates are whole half-metres from the tile's corner (base.json: from the map's corner), each point relative to the last.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { toXY } from '../lib/geo.js';

const IN = new URL('../data/osm/', import.meta.url);
const OUT = new URL('../public/map/', import.meta.url);
const TILE = 1000;
const ORIGIN = toXY(42.885, -81.385).map(Math.round);
export const KIND = { plain: 0, campus: 1, hospital: 2, shop: 3, civic: 4, residence: 5 };
const MAIN = { motorway: 0, trunk: 0, primary: 1, secondary: 1, tertiary: 2 };

const load = (prefix) => {
  const seen = new Map();
  for (const file of readdirSync(IN).filter((f) => f.startsWith(prefix))) {
    for (const e of JSON.parse(readFileSync(new URL(file, IN), 'utf8')).elements) seen.set(e.type + e.id, { ...e, tags: e.tags ?? {} });
  }
  return [...seen.values()];
};
const line = (geometry) => geometry.filter(Boolean).map((p) => {
  const [x, y] = toXY(p.lat, p.lon);
  return [x - ORIGIN[0], y - ORIGIN[1]];
});
const same = (a, b) => Math.abs(a[0] - b[0]) < 0.01 && Math.abs(a[1] - b[1]) < 0.01;

/** Join a relation's loose member lines end to end into closed rings. */
function stitch(lines) {
  const rings = [];
  let open = lines.filter((l) => l.length > 1);
  while (open.length) {
    let [ring, ...rest] = open;
    for (let grew = true; grew && !same(ring[0], ring.at(-1));) {
      const i = rest.findIndex((l) => same(l[0], ring.at(-1)) || same(l.at(-1), ring.at(-1)));
      grew = i >= 0;
      if (!grew) break;
      const next = same(rest[i][0], ring.at(-1)) ? rest[i] : rest[i].toReversed();
      ring = [...ring, ...next.slice(1)];
      rest = rest.toSpliced(i, 1);
    }
    if (same(ring[0], ring.at(-1)) && ring.length > 3) rings.push(ring);
    open = rest;
  }
  return rings;
}
/** Outer rings first, then holes; an even-odd fill sorts them out. */
const ringsOf = (e) => {
  if (e.type === 'way') return e.geometry && same(...[line(e.geometry)].flatMap((l) => [l[0], l.at(-1)])) ? [line(e.geometry)] : [];
  const part = (role) => stitch((e.members ?? []).filter((m) => m.geometry && (m.role === 'inner') === (role === 'inner')).map((m) => line(m.geometry)));
  return [...part('outer'), ...part('inner')];
};

function simplify(points, tol) {
  if (points.length < 3) return points;
  const [a, b] = [points[0], points.at(-1)];
  const len2 = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2;
  let worst = tol;
  let at = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const [px, py] = [points[i][0] - a[0], points[i][1] - a[1]];
    const t = len2 ? Math.max(0, Math.min(1, (px * (b[0] - a[0]) + py * (b[1] - a[1])) / len2)) : 0;
    const off = Math.hypot(px - t * (b[0] - a[0]), py - t * (b[1] - a[1]));
    if (off > worst) [worst, at] = [off, i];
  }
  return at ? [...simplify(points.slice(0, at + 1), tol).slice(0, -1), ...simplify(points.slice(at), tol)] : [a, b];
}
/** A closed ring starts and ends at one point, so split it at the far side before simplifying. */
const simplifyRing = (ring, tol) => {
  const far = ring.reduce((best, p, i) => (Math.hypot(p[0] - ring[0][0], p[1] - ring[0][1]) > Math.hypot(ring[best][0] - ring[0][0], ring[best][1] - ring[0][1]) ? i : best), 0);
  return [...simplify(ring.slice(0, far + 1), tol).slice(0, -1), ...simplify(ring.slice(far), tol).slice(0, -1)];
};
const area = (ring) => Math.abs(ring.reduce((s, p, i) => { const q = ring[(i + 1) % ring.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
const middle = (ring) => { const n = ring.length; return [ring.reduce((s, p) => s + p[0], 0) / n, ring.reduce((s, p) => s + p[1], 0) / n]; };
const box = (ring) => [Math.min(...ring.map((p) => p[0])), Math.min(...ring.map((p) => p[1])), Math.max(...ring.map((p) => p[0])), Math.max(...ring.map((p) => p[1]))];
const within = ([x, y], ring) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [[ax, ay], [bx, by]] = [ring[i], ring[j]];
    if ((ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
};
const zone = (elements) => {
  const shapes = elements.map(ringsOf).filter((r) => r.length).map((rings) => ({ rings, b: box(rings.flat()) }));
  return ([x, y]) => shapes.some(({ rings, b }) => x >= b[0] && y >= b[1] && x <= b[2] && y <= b[3] && rings.filter((r) => within([x, y], r)).length % 2 === 1);
};
const pack = (points, [ox, oy] = [0, 0]) => {
  let [px, py] = [0, 0];
  return points.flatMap(([x, y]) => {
    const [ix, iy] = [Math.round((x - ox) * 2), Math.round((y - oy) * 2)];
    const step = [ix - px, iy - py];
    [px, py] = [ix, iy];
    return step;
  });
};

const areas = load('areas');
const tagged = (key, pattern) => areas.filter((e) => pattern.test(e.tags[key] ?? ''));
const campusAreas = tagged('amenity', /^(university|college)$/);
const hospitalAreas = tagged('amenity', /^hospital$/);
const woods = [...tagged('natural', /^wood$/), ...tagged('landuse', /^forest$/)];
const lawns = [...tagged('leisure', /^(park|golf_course|nature_reserve)$/), ...tagged('landuse', /^(cemetery|recreation_ground|village_green)$/)];
const waters = [...tagged('natural', /^water$/), ...tagged('waterway', /^riverbank$/)];
const [onCampus, onHospital, inWater] = [campusAreas, hospitalAreas, waters].map(zone);

const tiles = new Map();
const tileAt = ([x, y]) => {
  const key = `${Math.floor(x / TILE)}_${Math.floor(y / TILE)}`;
  if (!tiles.has(key)) tiles.set(key, { corner: [Math.floor(x / TILE) * TILE, Math.floor(y / TILE) * TILE], buildings: [], streets: [], paths: [], parking: [], trees: [], names: [], streetNames: [] });
  return tiles.get(key);
};

const metres = (t) => { const n = Number.parseFloat(t.height ?? t['building:height']); return Number.isFinite(n) && n > 1 && n < 250 ? n : null; };
function kindOf(t, at) {
  if (/\b(residence|dormitory)\b/i.test(`${t.name ?? ''} ${t.building}`)) return KIND.residence;
  if (/^(hospital|clinic)$/.test(t.amenity ?? t.building) || onHospital(at)) return KIND.hospital;
  if (onCampus(at) || t.building === 'university' || t.building === 'college') return KIND.campus;
  if (/^(retail|commercial|supermarket|industrial|warehouse|office|hotel|kiosk)$/.test(t.building) || t.shop || t.office) return KIND.shop;
  if (/^(school|church|civic|public|government|stadium|fire_station|train_station|cathedral|museum|library)$/.test(t.building) || /^(school|place_of_worship|library|townhall|fire_station|police|theatre)$/.test(t.amenity ?? '')) return KIND.civic;
  return KIND.plain;
}
const guess = (t, kind, size) => {
  if (/^(garage|garages|shed|carport|roof)$/.test(t.building)) return 3;
  if (kind === KIND.campus || kind === KIND.hospital) return size < 200 ? 6 : 14;
  if (kind === KIND.residence) return 18;
  return size > 1200 ? 9 : 6;
};
const tidy = (name) => name.replace(/\s*\((Residence|.*Addition)\)/i, '').replace(/\s+/g, ' ').trim().slice(0, 60);

let kept = 0;
const named = new Map();
for (const e of load('buildings')) {
  const rings = ringsOf(e);
  if (!rings.length) continue;
  const size = area(rings[0]);
  if (size < 28) continue;
  const at = middle(rings[0]);
  const kind = kindOf(e.tags, at);
  const levels = Number.parseFloat(e.tags['building:levels']);
  const tall = Math.round(metres(e.tags) ?? (levels > 0 && levels < 60 ? levels * 3.3 + 1 : guess(e.tags, kind, size)));
  const tile = tileAt(at);
  const fine = kind === KIND.campus || kind === KIND.residence || size > 1500 ? 0.6 : 1.2;
  const shapes = rings.map((r) => simplifyRing(r, fine)).filter((r) => r.length > 2);
  if (!shapes.length) continue;
  tile.buildings.push([tall, kind, ...shapes.map((r) => pack(r, tile.corner))]);
  kept++;
  if (!e.tags.name) continue;
  // Several footprints can share one name (a building and its wings); label the largest.
  const name = tidy(e.tags.name);
  const twin = named.get(name);
  if (!twin || (twin.size < size && Math.hypot(twin.at[0] - at[0], twin.at[1] - at[1]) < 250)) named.set(name, { name, at, size, kind });
  else if (Math.hypot(twin.at[0] - at[0], twin.at[1] - at[1]) >= 250) named.set(name + e.id, { name, at, size, kind });
}
for (const { name, at, size, kind } of named.values()) {
  const tile = tileAt(at);
  tile.names.push([name, ...pack([at], tile.corner), Math.round(size), kind]);
}

/** Where along a road its name reads best: the middle of its longest nearly straight stretch. */
function nameSpot(points) {
  const straight = simplify(points, 6);
  let best = { len: 0 };
  for (let i = 1; i < straight.length; i++) {
    const [a, b] = [straight[i - 1], straight[i]];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len > best.len) best = { len, at: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], angle: Math.atan2(b[1] - a[1], b[0] - a[0]) };
  }
  return best;
}
const nameStreet = (tags, points, rank) => {
  const spot = nameSpot(points);
  if (!tags.name || spot.len < 60) return;
  const tile = tileAt(spot.at);
  tile.streetNames.push([tags.name, ...pack([spot.at], tile.corner), Math.round(spot.angle * 100) / 100, Math.round(spot.len), rank]);
};

const roads = [];
for (const e of load('streets')) {
  const points = line(e.geometry);
  const main = MAIN[e.tags.highway.replace('_link', '')];
  const half = points[points.length >> 1];
  nameStreet(e.tags, points, main == null ? (onCampus(half) ? 2 : 3) : 1);
  if (main != null) roads.push([main, pack(simplify(points, 2.5))]);
  else { const tile = tileAt(half); tile.streets.push(pack(simplify(points, 1.2), tile.corner)); }
}
for (const e of load('paths')) {
  if (e.tags.amenity === 'parking') {
    for (const ring of ringsOf(e)) { const tile = tileAt(ring[0]); tile.parking.push(pack(simplifyRing(ring, 1), tile.corner)); }
    continue;
  }
  const points = line(e.geometry);
  const half = points[points.length >> 1];
  const tile = tileAt(half);
  if (e.tags.highway === 'service') { tile.streets.push(pack(simplify(points, 1), tile.corner)); nameStreet(e.tags, points, 2); }
  else tile.paths.push(pack(simplify(points, 0.8), tile.corner));
}

let seed = 519;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const plant = (at, size) => { const tile = tileAt(at); tile.trees.push(...pack([at], tile.corner), Math.round(size * 10)); };
const points = load('points');
for (const e of points) if (e.tags.natural === 'tree') plant(line([e])[0], 0.7 + random() * 0.4);
for (const [list, gap, chance] of [[woods, 19, 0.92], [lawns, 46, 0.4]]) {
  for (const rings of list.map(ringsOf).filter((r) => r.length)) {
    const b = box(rings.flat());
    for (let x = b[0]; x < b[2]; x += gap) for (let y = b[1]; y < b[3]; y += gap) {
      const at = [x + random() * gap, y + random() * gap];
      if (random() < chance && rings.filter((r) => within(at, r)).length % 2 === 1 && !inWater(at)) plant(at, 0.7 + random() * 0.6);
    }
  }
}

const shapes = (list, tol, least) => list.map((e) => ringsOf(e).filter((r) => area(r) > least).map((r) => pack(simplifyRing(r, tol)))).filter((r) => r.length);
const spotted = (list, least) => list.filter((e) => e.tags.name).flatMap((e) => { const r = ringsOf(e)[0]; return r && area(r) > least ? [[tidy(e.tags.name), ...pack([middle(r)]), Math.round(area(r))]] : []; });
const base = {
  origin: ORIGIN, tile: TILE,
  water: shapes(waters, 2.5, 300),
  streams: areas.filter((e) => /^(river|stream)$/.test(e.tags.waterway ?? '') && e.type === 'way').map((e) => pack(simplify(line(e.geometry), 3))),
  woods: shapes(woods, 4, 800),
  lawns: shapes(lawns, 3, 800),
  pitches: shapes(tagged('leisure', /^pitch$/), 1, 400),
  campus: shapes(campusAreas, 2, 3000),
  hospital: shapes(hospitalAreas, 2, 2000),
  rail: areas.filter((e) => e.tags.railway === 'rail' && e.type === 'way').map((e) => pack(simplify(line(e.geometry), 2))),
  roads,
  parks: spotted(lawns, 25000),
  waterNames: areas.filter((e) => e.type === 'way' && e.tags.waterway && e.tags.name).map((e) => ({ name: e.tags.name, ...nameSpot(line(e.geometry)) })).filter((w) => w.len > 120).map((w) => [w.name, ...pack([w.at]), Math.round(w.angle * 100) / 100]),
  places: points.filter((e) => e.tags.place && e.tags.name).map((e) => [e.tags.name, ...pack(line([e]))]),
};

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
let bytes = 0;
const save = (name, value) => { const text = JSON.stringify(value); bytes += text.length; writeFileSync(new URL(name, OUT), text); return text.length; };
const sizes = [...tiles].filter(([key]) => /^\d+_\d+$/.test(key)).map(([key, { corner, ...tile }]) => save(`${key}.json`, tile));
const baseSize = save('base.json', { ...base, tiles: [...tiles.keys()].filter((k) => /^\d+_\d+$/.test(k)) });
console.log({ buildings: kept, named: named.size, tiles: sizes.length, largestTileKB: Math.round(Math.max(...sizes) / 1024), baseKB: Math.round(baseSize / 1024), totalMB: (bytes / 1e6).toFixed(1) });
