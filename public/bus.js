// One little city bus, built from flat faces and lit from the upper left. It gains detail as it gets bigger.
// Model space: f runs forward, s to the bus's left, z up. All three are in units of half a bus length.
const W = 0.31; //      half width
const TOP = 0.88; //    roof height
const RISE = 0.62; //   how much height shows at this camera angle
const LIGHT = [-0.75, -0.66]; // moonlight direction on the ground plane, towards the light
const GLASS = '#14211F';
const TYRE = '#0B1210';

const memo = new Map();
/** A hex colour made darker (f < 1) or mixed towards white (f > 1). */
export function tone(hex, f) {
  const step = Math.round(f * 50);
  const key = hex + step;
  if (!memo.has(key)) {
    const g = step / 50;
    const mix = (v) => Math.round(g <= 1 ? v * g : v + (255 - v) * (g - 1));
    memo.set(key, `rgb(${[1, 3, 5].map((i) => mix(parseInt(hex.slice(i, i + 2), 16))).join(' ')})`);
  }
  return memo.get(key);
}

/** The footprint with rounded corners, anticlockwise from the front right. */
function outline(length, width, radius, steps) {
  const corners = [[1, -1, -90], [1, 1, 0], [-1, 1, 90], [-1, -1, 180]];
  return corners.flatMap(([f, s, from]) => Array.from({ length: steps + 1 }, (_, i) => {
    const a = ((from + (90 * i) / steps) * Math.PI) / 180;
    return [f * (length - radius) + Math.cos(a) * radius, s * (width - radius) + Math.sin(a) * radius];
  }));
}
const BODY = { small: outline(1, W, 0.1, 1), large: outline(1, W, 0.12, 3) };
const ROOF = { small: outline(0.95, W - 0.05, 0.08, 1), large: outline(0.95, W - 0.05, 0.1, 3) };
const UNIT = outline(0.24, 0.17, 0.04, 1);

const PANES = [[-0.8, -0.56], [-0.52, -0.28], [-0.24, 0], [0.04, 0.28], [0.32, 0.56]];
const DOOR_SIDE = [[-0.8, -0.56], [-0.52, -0.28], [0.06, 0.3], [0.34, 0.56]];
const DOORS = [[-0.23, 0.01], [0.61, 0.84]];
const WHEELS = [-0.6, 0.45];

/**
 * @param at    { x, y, heading, half, tilt }: screen position, direction, half length in px, ground tilt
 * @param look  { colour, lit, route }
 */
export function drawBusModel(ctx, { x, y, heading, half, tilt }, { colour, lit, route }) {
  const [ux, uy] = [Math.cos(heading), Math.sin(heading)];
  // Far away a true-to-life bus is a sliver, so small ones are drawn stubbier, like toys.
  const wide = 1 + 0.4 * Math.max(0, Math.min(1, (20 - half) / 12));
  const at = (f, s, z) => [x + (ux * f - uy * s * wide) * half, y - ((uy * f + ux * s * wide) * tilt + z * RISE) * half];
  const fill = (points, style) => {
    ctx.beginPath();
    points.forEach(([a, b], i) => (i ? ctx.lineTo(a, b) : ctx.moveTo(a, b)));
    ctx.closePath();
    ctx.fillStyle = style;
    ctx.fill();
  };
  const size = half < 11 ? 'small' : 'large';
  const close = half > 19;
  const body = BODY[size];
  /** How bright a wall is, given which way it faces in model space. */
  const facing = (f, s) => {
    const [nx, ny] = [ux * f - uy * s, uy * f + ux * s];
    return { seen: ny < -0.001, glow: 0.56 + 0.3 * Math.max(0, nx * LIGHT[0] + ny * LIGHT[1]) };
  };

  fill(body.map(([f, s]) => { // shadow, thrown away from the light
    const [a, b] = at(f * 1.03, s * 1.12, 0);
    return [a + half * 0.1, b + half * 0.07];
  }), 'rgb(3 14 11 / .5)');

  const wall = (a, b, z0, z1, style) => fill([at(...a, z0), at(...b, z0), at(...b, z1), at(...a, z1)], style);
  body.forEach((a, i) => {
    const b = body[(i + 1) % body.length];
    const [df, ds] = [b[0] - a[0], b[1] - a[1]];
    const len = Math.hypot(df, ds);
    const { seen, glow } = facing(ds / len, -df / len);
    if (!seen) return;
    wall(a, b, 0.05, TOP - 0.05, tone(colour, glow));
    wall(a, b, 0.05, 0.13, tone(colour, glow * 0.55));
    if (size === 'large') wall(a, b, 0.4, 0.73, GLASS);
  });

  const warm = lit ? '#FFE3A1' : '#4A5F59';
  const bright = lit ? '#FFF4D2' : '#5C736C';
  for (const s of [1, -1]) {
    const { seen, glow } = facing(0, s);
    if (!seen) continue;
    const panel = (f0, f1, z0, z1, style) => wall([f0, s * W], [f1, s * W], z0, z1, style);
    if (size === 'small') {
      panel(-0.88, 0.88, 0.4, 0.72, GLASS);
      panel(-0.78, 0.78, 0.46, 0.68, warm);
      continue;
    }
    for (const [f0, f1] of s < 0 ? DOOR_SIDE : PANES) {
      panel(f0, f1, 0.44, 0.7, warm);
      if (close) panel(f0, f1, 0.62, 0.7, bright);
    }
    if (s < 0) for (const [f0, f1] of DOORS) {
      const mid = (f0 + f1) / 2;
      panel(f0, f1, 0.1, 0.73, GLASS);
      panel(f0 + 0.02, mid - 0.01, 0.15, 0.7, warm);
      panel(mid + 0.01, f1 - 0.02, 0.15, 0.7, warm);
    }
    if (close) panel(-0.86, s < 0 ? -0.26 : 0.86, 0.31, 0.335, tone(colour, glow * 1.45));
    for (const f of WHEELS) {
      const disc = (r, style) => fill(Array.from({ length: 12 }, (_, i) => at(f + Math.cos((i * Math.PI) / 6) * r, s * (W + 0.005), 0.13 + Math.sin((i * Math.PI) / 6) * r)), style);
      disc(0.145, tone(colour, glow * 0.35));
      disc(0.12, TYRE);
      if (close) disc(0.055, '#8C9A94');
    }
  }

  const front = facing(1, 0);
  const back = facing(-1, 0);
  const w = W - 0.05;
  if (front.seen) {
    const panel = (s0, s1, z0, z1, style) => wall([1, s0], [1, s1], z0, z1, style);
    panel(-w, w, 0.34, 0.72, GLASS);
    panel(-w + 0.02, w - 0.02, 0.37, 0.69, lit ? '#A9C4BD' : '#40544E');
    if (size === 'large') {
      fill([at(1, -w + 0.02, 0.37), at(1, 0.02, 0.37), at(1, 0.14, 0.69), at(1, -w + 0.02, 0.69)], lit ? '#D7E6DC' : '#4D635C');
      panel(-0.008, 0.008, 0.37, 0.69, GLASS);
      panel(-w, w, 0.735, 0.84, '#0A100F');
    }
    for (const s of [-1, 1]) panel(s * w, s * (w - 0.09), 0.17, 0.25, lit ? '#FFFBE8' : '#93A39D');
    if (close) panel(-0.12, 0.12, 0.17, 0.23, tone(colour, front.glow * 0.5));
  }
  if (back.seen) {
    const panel = (s0, s1, z0, z1, style) => wall([-1, s0], [-1, s1], z0, z1, style);
    panel(-w + 0.03, w - 0.03, 0.46, 0.69, warm);
    for (const s of [-1, 1]) panel(s * w, s * (w - 0.07), 0.2, 0.34, lit ? '#FF4A3D' : '#7C332D');
    if (size === 'large') for (const z of [0.2, 0.26, 0.32]) panel(-0.13, 0.13, z, z + 0.03, tone(colour, back.glow * 0.5));
  }

  // The roof: a rounded shoulder, a paler top, then the air conditioner.
  fill(body.map(([f, s]) => at(f, s, TOP - 0.05)), tone(colour, 0.86));
  fill(ROOF[size].map(([f, s]) => at(f, s, TOP)), tone(colour, 1.12));
  if (size === 'large') {
    const place = ([f, s], z) => at(f - 0.42, s, z);
    fill(UNIT.map(([f, s]) => { const [a, b] = place([f, s], TOP); return [a + half * 0.04, b + half * 0.03]; }), tone(colour, 0.7));
    UNIT.forEach((a, i) => {
      const b = UNIT[(i + 1) % UNIT.length];
      const { seen, glow } = facing(b[1] - a[1], a[0] - b[0]);
      if (seen) fill([place(a, TOP), place(b, TOP), place(b, TOP + 0.09), place(a, TOP + 0.09)], tone(colour, glow));
    });
    fill(UNIT.map((p) => place(p, TOP + 0.09)), tone(colour, 1.3));
    fill([[0.3, -0.1], [0.3, 0.1], [0.5, 0.1], [0.5, -0.1]].map(([f, s]) => at(f, s, TOP)), tone(colour, 0.9));
    if (close) for (const f of [-0.56, -0.42, -0.28]) fill([[f, -0.12], [f, 0.12], [f + 0.05, 0.12], [f + 0.05, -0.12]].map(([a, s]) => at(a, s, TOP + 0.09)), tone(colour, 0.82));
  }

  if (!route || !close) return;
  /** Text lying on a wall: `from` is its centre, `right` a model-space step to the reader's right. */
  const sign = (from, right, height) => {
    const o = at(...from);
    const r = at(from[0] + right[0], from[1] + right[1], from[2]);
    ctx.save();
    ctx.transform((r[0] - o[0]) / 100, (r[1] - o[1]) / 100, 0, (RISE * half) / 100, o[0], o[1]);
    ctx.font = `700 ${height * 128}px Bahnschrift, "DIN Alternate", "Roboto Condensed", "Arial Narrow", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#FFB52E';
    ctx.fillText(route, 0, 0);
    ctx.restore();
  };
  if (front.seen && uy < -0.2) sign([1, 0, 0.783], [0, 1], 0.1);
}
