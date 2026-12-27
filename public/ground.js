// The real city under the buses: water, parks, streets, buildings and their names, from OpenStreetMap.
// Shapes become Path2D objects in metres once, when their tile arrives; drawing is then only a transform and a fill.
const RISE = 0.62; //     height foreshortening, the same as the buses
export const DETAIL_K = 0.15; // zoom at which single buildings appear
const SOLID_K = 0.3; //   zoom at which they stand up
const TALL = 11; //       metres; taller ones are painted one by one, back to front
const FLOOR = 3.4;

const INK = {
  lawn: '#1D4A3C', wood: '#133A2C', pitch: '#275C45', campus: '#253A4B', hospital: '#1D4549', water: '#0E3350', rail: '#0D2722',
  parking: '#1B3E39', path: '#6E8C80', street: '#30554B', main: '#3C6458', trunkL: '#0E2F27', trunkR: '#285E49', window: '#F0CF86',
};
// Roof, wall in the light, wall in the shade. Index is the kind from tools/build-map.mjs.
const PAINT = [
  ['#3D6156', '#24453C', '#132E28'], // houses and everything else
  ['#8375B8', '#4D4475', '#332C52'], // university and college
  ['#4FA39B', '#2D625D', '#1C423F'], // hospital
  ['#7C7755', '#4B4833', '#312F21'], // shops, offices, industry
  ['#6C8FA3', '#3E5562', '#293A44'], // schools, churches, civic
  ['#A884B5', '#63496D', '#43314B'], // residences
];
const ROAD_M = [17, 13, 10];

const unpack = (flat, ox = 0, oy = 0) => {
  const out = [];
  let [x, y] = [0, 0];
  for (let i = 0; i < flat.length; i += 2) {
    x += flat[i];
    y += flat[i + 1];
    out.push([ox + x / 2, oy + y / 2]);
  }
  return out;
};
const trace = (path, points, closed, lift = 0) => {
  points.forEach(([x, y], i) => (i ? path.lineTo(x, y + lift) : path.moveTo(x, y + lift)));
  if (closed) path.closePath();
};
const pathOf = (list, closed) => {
  const path = new Path2D();
  for (const item of list) for (const points of closed && Array.isArray(item[0]) ? item : [item]) trace(path, unpack(points), closed);
  return path;
};

/** Everything one tile draws, in metres from its corner. */
function buildTile(raw, tilt) {
  const up = RISE / tilt; // metres of height, expressed as metres of ground further north
  const flat = PAINT.map(() => new Path2D());
  const low = PAINT.map(() => ({ roof: new Path2D(), light: new Path2D(), shade: new Path2D() }));
  const lowWindows = new Path2D();
  const shadows = new Path2D();
  const tall = [];
  let dice = 7;
  const roll = () => (dice = (dice * 16807) % 2147483647) / 2147483647;

  for (const [height, kind, ...packed] of raw.buildings) {
    const rings = packed.map((r) => unpack(r));
    for (const ring of rings) trace(flat[kind], ring, true);
    const single = height > TALL;
    const into = single ? { kind, roof: new Path2D(), light: new Path2D(), shade: new Path2D(), windows: new Path2D(), y: Math.min(...rings[0].map((p) => p[1])) } : low[kind];
    const windows = single ? into.windows : lowWindows;
    for (const ring of rings) {
      trace(into.roof, ring, true, height * up);
      const turning = ring.reduce((s, p, i) => { const q = ring[(i + 1) % ring.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) > 0;
      const hole = ring !== rings[0];
      ring.forEach((p, i) => {
        const q = ring[(i + 1) % ring.length];
        const [a, b] = turning !== hole ? [p, q] : [q, p];
        const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
        if (dx <= 0.05) return; // only walls facing us can be seen
        const wall = dy < 0 ? into.light : into.shade;
        trace(wall, [a, b, [b[0], b[1] + height * up], [a[0], a[1] + height * up]], true);
        const len = Math.hypot(dx, dy);
        const across = Math.floor((len - 1.5) / 4);
        const floors = Math.max(1, Math.floor((height - 1) / FLOOR));
        for (let f = 0; f < floors; f++) for (let w = 0; w < across; w++) {
          if (roll() > (single ? 0.42 : 0.22)) continue;
          const [s, e] = [(1.75 + w * 4) / len, (3.75 + w * 4) / len];
          const [z0, z1] = [(1.1 + f * FLOOR) * up, (2.7 + f * FLOOR) * up];
          trace(windows, [[a[0] + dx * s, a[1] + dy * s + z0], [a[0] + dx * e, a[1] + dy * e + z0], [a[0] + dx * e, a[1] + dy * e + z1], [a[0] + dx * s, a[1] + dy * s + z1]], true);
        }
      });
    }
    trace(shadows, rings[0].map(([x, y]) => [x + height * 0.45, y - height * 0.28]), true);
    if (single) tall.push(into);
  }

  const [left, right] = [new Path2D(), new Path2D()];
  for (let i = 0; i < raw.trees.length; i += 3) {
    const [x, y, s] = [raw.trees[i] / 2, raw.trees[i + 1] / 2, raw.trees[i + 2] / 10];
    for (const [path, side] of [[left, -1], [right, 1]]) trace(path, [[x, y + 11 * s * up], [x + side * 3.8 * s, y], [x, y - 1.3 * s]], true);
  }
  return {
    flat, low, lowWindows, shadows, tall: tall.toSorted((a, b) => b.y - a.y), left, right,
    streets: pathOf(raw.streets, false), paths: pathOf(raw.paths, false), parking: pathOf(raw.parking, true),
    names: raw.names, streetNames: raw.streetNames,
  };
}

/** Break a long name into two even lines. */
function wrap(name) {
  if (name.length < 17 || !name.includes(' ')) return [name];
  const gaps = [...name.matchAll(/ /g)].map((m) => m.index);
  const cut = gaps.reduce((best, i) => (Math.abs(i - name.length / 2) < Math.abs(best - name.length / 2) ? i : best));
  return [name.slice(0, cut), name.slice(cut + 1)];
}

export function createGround({ tilt, font, onChange }) {
  let base = null;
  let layers = null;
  const tiles = new Map(); // key -> 'loading' | built tile
  const load = async (name) => {
    const res = await fetch(`/map/${name}.json`);
    if (!res.ok) throw new Error(`map piece ${name}: HTTP ${res.status}`);
    return res.json();
  };

  async function start(attempt = 0) {
    try {
      const raw = await load('base');
      layers = {
        ...Object.fromEntries(['water', 'woods', 'lawns', 'pitches', 'campus', 'hospital'].map((k) => [k, pathOf(raw[k], true)])),
        streams: pathOf(raw.streams, false), rail: pathOf(raw.rail, false),
        roads: ROAD_M.map((_, c) => pathOf(raw.roads.filter(([kind]) => kind === c).map(([, points]) => points), false)),
      };
      base = { ...raw, known: new Set(raw.tiles) };
      onChange();
    } catch (error) {
      // The buses matter more than the scenery, so carry on without it and try again.
      console.warn(error.message);
      setTimeout(() => start(attempt + 1), Math.min(60_000, 3000 * 2 ** attempt));
    }
  }
  start();

  /** Tiles touching the screen plus a margin for long streets and tall roofs; missing ones are requested. */
  function visible(view, size) {
    const [w, h] = [size.w / 2 / view.k + 150, size.h / 2 / view.k / tilt + 150];
    const [cx, cy] = [view.x - base.origin[0], view.y - base.origin[1]];
    const out = [];
    for (let ty = Math.floor((cy + h) / base.tile); ty >= Math.floor((cy - h) / base.tile); ty--) {
      for (let tx = Math.floor((cx - w) / base.tile); tx <= Math.floor((cx + w) / base.tile); tx++) {
        const key = `${tx}_${ty}`;
        if (!base.known.has(key)) continue;
        const tile = tiles.get(key);
        if (!tile) {
          tiles.set(key, 'loading');
          load(key).then((raw) => { tiles.set(key, buildTile(raw, tilt)); onChange(); })
            .catch((error) => { console.warn(error.message); setTimeout(() => tiles.delete(key), 5000); });
        } else if (tile !== 'loading') out.push({ tile, x: tx * base.tile, y: ty * base.tile });
      }
    }
    return out;
  }

  /** Put the canvas in metres, with (x, y) from the map's corner as the origin. */
  function metres(c, view, size, x = 0, y = 0) {
    const [k, d] = [view.k, size.dpr];
    c.setTransform(d * k, 0, 0, -d * k * tilt, d * ((base.origin[0] + x - view.x) * k + size.w / 2), d * (-(base.origin[1] + y - view.y) * k * tilt + size.h / 2));
  }

  /** Everything that lies flat, under the bus routes. */
  function drawLand(c, view, size) {
    if (!base) return;
    const { k } = view;
    const near = k > DETAIL_K;
    c.save();
    c.lineJoin = c.lineCap = 'round';
    metres(c, view, size);
    const paint = (path, colour) => { c.fillStyle = colour; c.fill(path, 'evenodd'); };
    const stroke = (path, colour, width) => { c.strokeStyle = colour; c.lineWidth = width; c.stroke(path); };
    paint(layers.lawns, INK.lawn);
    paint(layers.campus, INK.campus);
    paint(layers.hospital, INK.hospital);
    paint(layers.woods, INK.wood);
    if (near) paint(layers.pitches, INK.pitch);
    stroke(layers.streams, INK.water, near ? 5 : 0.8 / k);
    paint(layers.water, INK.water);
    if (near) {
      stroke(layers.rail, INK.rail, 3.5);
      for (const { tile, x, y } of visible(view, size)) {
        metres(c, view, size, x, y);
        paint(tile.parking, INK.parking);
        stroke(tile.streets, INK.street, Math.max(6.5, 1 / k));
        if (k > SOLID_K) stroke(tile.paths, INK.path, Math.max(1.4, 0.8 / k));
      }
      metres(c, view, size);
    }
    layers.roads.forEach((path, i) => stroke(path, near ? INK.main : INK.street, near ? ROAD_M[i] : (1.3 - i * 0.3) / k));
    c.restore();
  }

  /** Everything that stands up, over the bus routes. */
  function drawBuildings(c, view, size) {
    if (!base || view.k <= DETAIL_K) return;
    c.save();
    const shown = visible(view, size);
    const fill = (path, colour) => { c.fillStyle = colour; c.fill(path); };
    for (const { tile, x, y } of shown) {
      metres(c, view, size, x, y);
      if (view.k < SOLID_K) {
        tile.flat.forEach((path, kind) => { c.fillStyle = PAINT[kind][0]; c.fill(path, 'evenodd'); });
        continue;
      }
      fill(tile.shadows, 'rgb(4 18 15 / .35)');
      const block = ({ roof, light, shade }, kind, windows) => {
        fill(light, PAINT[kind][1]);
        fill(shade, PAINT[kind][2]);
        if (windows && view.k > 0.5) fill(windows, INK.window);
        c.fillStyle = PAINT[kind][0];
        c.fill(roof, 'evenodd');
      };
      tile.low.forEach((group, kind) => { fill(group.light, PAINT[kind][1]); fill(group.shade, PAINT[kind][2]); });
      if (view.k > 0.5) fill(tile.lowWindows, INK.window);
      tile.low.forEach((group, kind) => { c.fillStyle = PAINT[kind][0]; c.fill(group.roof, 'evenodd'); });
      fill(tile.left, INK.trunkL);
      fill(tile.right, INK.trunkR);
      for (const b of tile.tall) block(b, b.kind, b.windows);
    }
    c.restore();
  }

  /** Names, most useful first; a name that would touch another is left out. `keepOut` holds boxes already in use. */
  function drawNames(c, view, size, keepOut = []) {
    if (!base || view.k <= DETAIL_K) return;
    const { k } = view;
    const at = (x, y) => [(base.origin[0] + x - view.x) * k + size.w / 2, -(base.origin[1] + y - view.y) * k * tilt + size.h / 2];
    const boxes = [...keepOut];
    const free = (box) => {
      if (box[2] < 0 || box[3] < 0 || box[0] > size.w || box[1] > size.h) return false;
      if (boxes.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) return false;
      boxes.push(box);
      return true;
    };
    c.save();
    c.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.lineJoin = 'round';
    const write = (name, [px, py], { colour, weight = 600, px: height = 12.5, style = '' }) => {
      c.font = `${style} ${weight} ${height}px ${font}`;
      const lines = wrap(name);
      const half = Math.max(...lines.map((l) => c.measureText(l).width)) / 2 + 4;
      const tall = (lines.length * (height + 2)) / 2 + 2;
      if (!free([px - half, py - tall, px + half, py + tall])) return;
      c.lineWidth = 3.5;
      c.strokeStyle = 'rgb(10 28 24 / .85)';
      c.fillStyle = colour;
      lines.forEach((text, i) => {
        const y = py + (i - (lines.length - 1) / 2) * (height + 2);
        c.strokeText(text, px, y);
        c.fillText(text, px, y);
      });
    };
    const shown = visible(view, size);

    const buildings = shown.flatMap(({ tile, x, y }) => tile.names.map(([name, nx, ny, area, kind]) => ({ name, x: x + nx / 2, y: y + ny / 2, kind, rank: area * (kind === 0 || kind === 3 ? 0.35 : 2) })))
      .filter((b) => Math.sqrt(b.rank) * k > 24).toSorted((a, b) => b.rank - a.rank);
    for (const b of buildings) write(b.name, at(b.x, b.y + 6), { colour: ['#D5E2D8', '#E6DFFF', '#D2F5F0', '#EAE6CB', '#DCEBF3', '#F1DDF7'][b.kind] });

    const streets = shown.flatMap(({ tile, x, y }) => tile.streetNames.map(([name, nx, ny, angle, len, rank]) => ({ name, x: x + nx / 2, y: y + ny / 2, angle, len, rank })))
      .filter((s) => s.rank < 3 ? k > 0.2 : k > 0.55).toSorted((a, b) => a.rank - b.rank || b.len - a.len);
    const used = [];
    c.font = `600 12px ${font}`;
    for (const s of streets) {
      const width = c.measureText(s.name).width;
      const [px, py] = at(s.x, s.y);
      let turn = Math.atan2(-Math.sin(s.angle) * tilt, Math.cos(s.angle));
      const room = s.len * k * Math.hypot(Math.cos(s.angle), Math.sin(s.angle) * tilt);
      if (room < width * 0.8 || used.some((u) => u.name === s.name && Math.hypot(u.px - px, u.py - py) < 320)) continue;
      if (Math.abs(turn) > Math.PI / 2) turn += Math.PI;
      const [hx, hy] = [Math.abs(Math.cos(turn)) * width / 2 + 7, Math.abs(Math.sin(turn)) * width / 2 + 7];
      if (!free([px - hx, py - hy, px + hx, py + hy])) continue;
      used.push({ name: s.name, px, py });
      c.save();
      c.translate(px, py);
      c.rotate(turn);
      c.lineWidth = 3;
      c.strokeStyle = 'rgb(20 50 43 / .9)';
      c.fillStyle = '#B4CDBF';
      c.strokeText(s.name, 0, 0);
      c.fillText(s.name, 0, 0);
      c.restore();
    }

    for (const [name, x, y] of base.places) if (k < 0.5) write(name, at(x / 2, y / 2), { colour: '#A9C4B6', px: 14 });
    for (const [name, x, y, area] of base.parks) if (Math.sqrt(area) * k > 60) write(name, at(x / 2, y / 2), { colour: '#8FCBA0' });
    const rivers = new Set();
    for (const [name, x, y] of base.waterNames) {
      const p = at(x / 2, y / 2);
      const spot = `${name}${Math.round(p[0] / 400)},${Math.round(p[1] / 400)}`;
      if (rivers.has(spot)) continue;
      rivers.add(spot);
      write(name, p, { colour: '#7FB6DB', style: 'italic' });
    }
    c.restore();
  }

  return { drawLand, drawBuildings, drawNames, get ready() { return Boolean(base); } };
}
