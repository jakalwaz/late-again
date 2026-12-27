// The model city: a tilted table-top view drawn on one canvas from the GTFS route shapes.
import { drawBusModel } from './bus.js';
import { cumulative, toXY } from './geo.js';
import { createGround, DETAIL_K } from './ground.js';

const TILT = 0.8;
export const LAG_S = 75; // play positions back this far behind, so buses glide between real fixes and never guess
const PLACES = {
  NATSCI: 'Western', KINGRICH: 'Downtown', FANSCOLL: 'Fanshawe', MASOSTO1: 'Masonville', WHITOMA1: 'White Oaks',
  ARGYMAL1: 'Argyle', YXUTERM: 'Airport', WESTMAL1: 'Westmount', BYBABELV: 'Byron', VICTZONB: 'Victoria Hospital',
};
const FONT = 'Bahnschrift, "DIN Alternate", "Roboto Condensed", "Arial Narrow", sans-serif';
const GROUND = '#173A34';

/** Position on a shape at d metres, with a heading averaged over a bus length so corners turn smoothly. */
function along(shape, d) {
  const at = (m) => {
    const x = Math.max(0, Math.min(shape.cum.at(-1), m));
    let lo = 1;
    let hi = shape.cum.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (shape.cum[mid] < x) lo = mid + 1;
      else hi = mid;
    }
    const span = shape.cum[lo] - shape.cum[lo - 1];
    const t = span ? (x - shape.cum[lo - 1]) / span : 0;
    const [a, b] = [shape.xy[lo - 1], shape.xy[lo]];
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  };
  const [p, a, b] = [at(d), at(d - 14), at(d + 14)];
  return { x: p[0], y: p[1], heading: Math.atan2(b[1] - a[1], b[0] - a[0]) };
}

const compass = (deg) => ((90 - deg) * Math.PI) / 180;

/** Where a bus was at time t, between two reported fixes. */
export function placeAt(trail, t, shapes, bearing) {
  let i = trail.findIndex((f) => f.ts > t);
  if (i < 0) i = trail.length;
  const a = trail[Math.max(0, i - 1)];
  const b = trail[Math.min(i, trail.length - 1)];
  const f = b.ts > a.ts ? Math.max(0, Math.min(1, (t - a.ts) / (b.ts - a.ts))) : 0;
  const shape = shapes[a.shape];
  if (shape && a.shape === b.shape && a.d != null && b.d != null) {
    const d = a.d + (b.d - a.d) * f;
    return { ...along(shape, d), d };
  }
  const [ax, ay] = toXY(a.lat, a.lon);
  const [bx, by] = toXY(b.lat, b.lon);
  const moved = Math.hypot(bx - ax, by - ay) > 8;
  return { x: ax + (bx - ax) * f, y: ay + (by - ay) * f, heading: moved ? Math.atan2(by - ay, bx - ax) : compass(bearing ?? 0) };
}

const SPARE = 180; //   px of ground drawn past each edge of the screen
const LAMPS_K = 0.09; // zoom at which stops appear and can be tapped

export function createMap(canvas, city, { onPick, onStop }) {
  const ctx = canvas.getContext('2d');
  const base = document.createElement('canvas');
  const baseCtx = base.getContext('2d');
  const shapes = Object.fromEntries(Object.entries(city.shapes).map(([id, s]) => [id, { ...s, cum: cumulative(s.points), xy: s.points.map((p) => toXY(...p)) }]));
  const stopXY = Object.fromEntries(Object.entries(city.stops).map(([id, [, lat, lon]]) => [id, toXY(lat, lon)]));
  const bounds = (pts) => pts.reduce((b, [x, y]) => ({ x0: Math.min(b.x0, x), x1: Math.max(b.x1, x), y0: Math.min(b.y0, y), y1: Math.max(b.y1, y) }), { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity });
  const cityBox = bounds(Object.values(shapes).flatMap((s) => s.xy));
  const campusBox = bounds(city.campus.map((id) => stopXY[id]).filter(Boolean));
  const ground = createGround({ tilt: TILT, font: FONT, onChange: () => { dirty = true; } });
  const still = matchMedia('(prefers-reduced-motion: reduce)');

  let size = { w: 1, h: 1, dpr: 1 };
  let inset = { top: 0, right: 0, bottom: 0, left: 0 };
  let view = { x: 0, y: 0, k: 0.05 };
  let flight = null;
  let preset = 'city';
  let following = null; // bus the camera keeps in view until the map is moved by hand
  let dirty = true; //      what the ground shows has changed; a moved camera alone does not set this
  let shot = null; //       the view the ground was last drawn for
  let lastMove = { view, at: 0 };
  let scene = { vehicles: [], route: '', selected: null, stop: null, dim: false, clock: () => 0, paint: () => '#fff' };
  let drawn = [];
  let eased = new Map(); // bus -> last target and the leftover offset still being absorbed
  let lastFrame = 0;

  const sx = (x) => (x - view.x) * view.k + size.w / 2;
  const sy = (y) => -(y - view.y) * view.k * TILT + size.h / 2;
  const clampK = (k) => Math.max(0.018, Math.min(2.4, k));

  function framing(box, pad) {
    const w = Math.max(60, size.w - inset.left - inset.right - pad * 2);
    const h = Math.max(60, size.h - inset.top - inset.bottom - pad * 2);
    const k = clampK(Math.min(w / (box.x1 - box.x0), h / ((box.y1 - box.y0) * TILT)));
    return {
      k,
      x: (box.x0 + box.x1) / 2 + (inset.right - inset.left) / 2 / k,
      y: (box.y0 + box.y1) / 2 - (inset.bottom - inset.top) / 2 / k / TILT,
    };
  }
  const boxes = { city: () => framing(cityBox, 16), campus: () => framing(campusBox, 40) };

  function go(to, ms = 700) {
    if (still.matches || !ms) {
      view = to;
      flight = null;
    } else flight = { from: view, to, start: performance.now(), ms };
  }

  function resize() {
    const dpr = Math.min(2, devicePixelRatio || 1);
    size = { w: canvas.clientWidth, h: canvas.clientHeight, dpr };
    canvas.width = size.w * dpr;
    canvas.height = size.h * dpr;
    base.width = (size.w + SPARE * 2) * dpr;
    base.height = (size.h + SPARE * 2) * dpr;
    if (preset) go(boxes[preset](), 0);
    dirty = true;
  }

  function tracePath(c, list) {
    c.beginPath();
    for (const s of list) s.xy.forEach(([x, y], i) => (i ? c.lineTo(sx(x), sy(y)) : c.moveTo(sx(x), sy(y))));
  }

  /** Screen areas under the title and buttons, where a street name would only make both unreadable. */
  const covered = () => [...document.querySelectorAll('header, #controls, #legend')].map((el) => {
    const [r, map] = [el.getBoundingClientRect(), canvas.getBoundingClientRect()];
    const [x, y] = [SPARE - map.left, SPARE - map.top];
    return [r.left + x - 8, r.top + y - 8, r.right + x + 8, r.bottom + y + 8];
  });

  /** The ground is drawn a little larger than the screen, then slid around, because drawing it takes longer than a frame. */
  function drawBase() {
    const screen = size;
    size = { ...screen, w: screen.w + SPARE * 2, h: screen.h + SPARE * 2 };
    try {
      paintBase(baseCtx, screen.w < 600);
    } finally {
      size = screen;
    }
    shot = view;
    dirty = false;
  }

  /** Whether the drawn ground still covers the screen sharply enough, and where to put it. */
  function placeBase(time) {
    if (view !== lastMove.view) lastMove = { view, at: time };
    const zoom = view.k / shot.k;
    const [w, h] = [(size.w + SPARE * 2) * zoom, (size.h + SPARE * 2) * zoom];
    const x = (size.w - w) / 2 + (shot.x - view.x) * view.k;
    const y = (size.h - h) / 2 - (shot.y - view.y) * view.k * TILT;
    const covers = x <= 0 && y <= 0 && x + w >= size.w && y + h >= size.h;
    const resting = time - lastMove.at > 120;
    return { x, y, w, h, stale: !covers || zoom > 1.3 || zoom < 0.8 || (resting && view !== shot) };
  }

  function paintBase(c, narrow) {
    c.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
    c.fillStyle = GROUND;
    c.fillRect(0, 0, size.w, size.h);
    ground.drawLand(c, view, size);
    c.lineJoin = c.lineCap = 'round';
    const all = Object.values(shapes);
    const chosen = scene.route ? all.filter((s) => s.route === scene.route) : [];
    const road = Math.max(1.6, view.k * 13);
    c.lineWidth = road + 3;
    c.strokeStyle = '#0D2722';
    c.save();
    c.translate(0, 1.5);
    tracePath(c, all);
    c.stroke();
    c.restore();
    c.lineWidth = road;
    c.strokeStyle = scene.route ? '#38604F' : '#55806F';
    tracePath(c, all);
    c.stroke();
    if (chosen.length) {
      c.lineWidth = road + 0.8;
      c.strokeStyle = '#C9C39B';
      tracePath(c, chosen);
      c.stroke();
    }

    ground.drawBuildings(c, view, size);

    if (view.k > LAMPS_K) { // every real stop is a street lamp
      const r = Math.min(3, 0.7 + view.k * 3);
      const lit = scene.route ? new Set(chosen.flatMap((s) => s.stops)) : null;
      for (const [id, [x, y]] of Object.entries(stopXY)) {
        const [px, py] = [sx(x), sy(y)];
        if ((lit && !lit.has(id)) || px < 0 || px > size.w || py < 0 || py > size.h) continue;
        c.fillStyle = 'rgb(255 226 158 / .16)';
        c.beginPath();
        c.arc(px, py, r * 3, 0, 7);
        c.fill();
        c.fillStyle = '#FFE8B4';
        c.beginPath();
        c.arc(px, py, r, 0, 7);
        c.fill();
      }
    }

    c.textAlign = 'center';
    c.font = `600 ${narrow ? 12 : 14}px ${FONT}`;
    c.lineWidth = 4;
    c.strokeStyle = GROUND;
    c.fillStyle = '#B9D0C2';
    if (view.k > DETAIL_K) ground.drawNames(c, view, size, covered());
    else for (const [id, name] of Object.entries(PLACES)) {
      if (!stopXY[id] || (narrow && view.k < 0.05 && ['Argyle', 'Westmount', 'Victoria Hospital'].includes(name))) continue;
      const [px, py] = [sx(stopXY[id][0]), sy(stopXY[id][1]) + 24];
      c.strokeText(name, px, py);
      c.fillText(name, px, py);
    }
  }

  /** A small sign above a bus: route number, then how late it is in the lateness colour. */
  function badge(route, tag, x, y, colour) {
    ctx.font = `700 13px ${FONT}`;
    ctx.textAlign = 'left';
    const parts = [[route, '#0D2722', '#FFFFFF'], [tag, colour, '#1A1210']].filter(([text]) => text)
      .map(([text, back, ink]) => ({ text, back, ink, w: ctx.measureText(text).width + 10 }));
    const wide = parts.reduce((sum, p) => sum + p.w, 0);
    let left = Math.round(x - wide / 2);
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(left, y - 17, wide, 18, 5);
    ctx.clip();
    for (const { text, back, ink, w } of parts) {
      ctx.fillStyle = back;
      ctx.fillRect(left, y - 17, w + 1, 18);
      ctx.fillStyle = ink;
      ctx.fillText(text, left + 5, y - 3.5);
      left += w;
    }
    ctx.restore();
  }

  /** Rings spreading out from something live. Still when motion is reduced. */
  function pulse(px, py, r, time) {
    for (const phase of still.matches ? [0.5] : [0, 0.5]) {
      const f = still.matches ? phase : (time / 1800 + phase) % 1;
      ctx.strokeStyle = `rgb(255 255 255 / ${(1 - f) * 0.85})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(px, py, r * (0.8 + f), r * (0.8 + f) * TILT, 0, 0, 7);
      ctx.stroke();
    }
  }

  function drawBus(b, time) {
    const { px, py, heading, colour, faded, v } = b;
    const L = Math.min(74, 14 + view.k * 38) / 2;
    const [W, H] = [L * 0.31, L * 0.55];
    const [ux, uy] = [Math.cos(heading), Math.sin(heading)];
    const corner = (f, s) => [px + (ux * f - uy * s), py - (uy * f + ux * s) * TILT];
    const poly = (pts, fill) => {
      ctx.beginPath();
      pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
    };
    ctx.globalAlpha = faded ? 0.35 : 1;
    if (!faded) {
      const [hx, hy] = corner(L, 0);
      const [fx, fy] = corner(L * 3.4, 0);
      const beam = ctx.createLinearGradient(hx, hy, fx, fy);
      beam.addColorStop(0, 'rgb(255 236 180 / .5)');
      beam.addColorStop(1, 'rgb(255 236 180 / 0)');
      poly([corner(L, W * 0.7), corner(L * 3.4, W * 2.2), corner(L * 3.4, -W * 2.2), corner(L, -W * 0.7)], beam);
    }
    if (b.glow && !faded) {
      const r = L * 3.2;
      const g = ctx.createRadialGradient(px, py, 0, px, py, r);
      g.addColorStop(0, `${colour}88`);
      g.addColorStop(1, `${colour}00`);
      ctx.fillStyle = g;
      ctx.fillRect(px - r, py - r, r * 2, r * 2);
    }
    if (v.bus === scene.selected) {
      if (!faded) pulse(px, py, L * 1.3, time);
    }
    drawBusModel(ctx, { x: px, y: py, heading, half: L, tilt: TILT }, { colour, lit: v.status === 'running', route: city.routes[v.route] ?? v.route });
    ctx.globalAlpha = 1;
    const selected = v.bus === scene.selected;
    if (!faded && (view.k > 0.16 || selected || b.tag)) {
      const named = view.k > 0.16 || selected;
      badge(named ? city.routes[v.route] ?? v.route : '', b.tag, px, py - H - (Math.abs(uy) * L + Math.abs(ux) * W) * TILT - 4, colour);
    }
  }

  /** The chosen bus's route: faint behind it, bright ahead, with its next stops counted down. */
  function drawJourney(v, d) {
    const shape = shapes[v.trail.at(-1).shape];
    if (!shape) return;
    ctx.lineJoin = ctx.lineCap = 'round';
    ctx.lineWidth = 3;
    ctx.strokeStyle = `rgb(255 255 255 / ${d == null ? 0.75 : 0.25})`;
    tracePath(ctx, [shape]);
    ctx.stroke();
    if (d != null) {
      const here = along(shape, d);
      ctx.lineWidth = 4;
      ctx.strokeStyle = '#FFFFFF';
      tracePath(ctx, [{ xy: [[here.x, here.y], ...shape.xy.filter((_, i) => shape.cum[i] > d)] }]);
      ctx.stroke();
    }
    for (const { stop } of v.next) {
      if (!stopXY[stop]) continue;
      ctx.beginPath();
      ctx.arc(sx(stopXY[stop][0]), sy(stopXY[stop][1]), 4.5, 0, 7);
      ctx.fillStyle = GROUND;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    if (view.k < 0.16) return;
    ctx.font = `700 13px ${FONT}`;
    ctx.textAlign = 'left';
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#0D2722';
    ctx.fillStyle = '#FFFFFF';
    for (const { stop, time } of v.next.slice(0, 4)) {
      if (!stopXY[stop]) continue;
      const away = Math.floor((time - scene.clock()) / 60);
      const text = away > 0 ? `${away} min` : 'now';
      const [px, py] = [sx(stopXY[stop][0]) + 9, sy(stopXY[stop][1]) + 5];
      ctx.strokeText(text, px, py);
      ctx.fillText(text, px, py);
    }
  }

  /** Glide back to the followed bus once it nears the edge of the open map. */
  function follow() {
    const b = following && !flight && drawn.find((d) => d.v.bus === following);
    if (!b) return;
    const [w, h] = [size.w - inset.left - inset.right, size.h - inset.top - inset.bottom];
    const [fx, fy] = [(b.px - inset.left) / w, (b.py - inset.top) / h];
    if (fx < 0.25 || fx > 0.75 || fy < 0.25 || fy > 0.75) centreOn(b, view.k);
  }

  function centreOn(b, k) {
    preset = null;
    const x = (b.px - size.w / 2) / view.k + view.x;
    const y = -(b.py - size.h / 2) / view.k / TILT + view.y;
    go({ k, x: x + (inset.right - inset.left) / 2 / k, y: y - (inset.bottom - inset.top) / 2 / k / TILT });
  }

  function frame(time) {
    if (flight) {
      const f = Math.min(1, (time - flight.start) / flight.ms);
      const e = 1 - (1 - f) ** 3;
      const mix = (a, b) => a + (b - a) * e;
      const k = Math.exp(mix(Math.log(flight.from.k), Math.log(flight.to.k)));
      view = { x: mix(flight.from.x, flight.to.x), y: mix(flight.from.y, flight.to.y), k };
      if (f === 1) flight = null;
    }
    if (dirty || !shot || placeBase(time).stale) drawBase();
    const at = placeBase(time);
    const snap = (n) => Math.round(n * size.dpr); // whole pixels keep the lettering sharp while it slides
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(base, snap(at.x), snap(at.y), at.w * size.dpr, at.h * size.dpr);
    ctx.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
    const now = scene.clock();
    const t = (still.matches ? Math.floor(now / 10) * 10 : now) - LAG_S;
    // A late GPS report or a change of trip can move the target at once; absorb that over about a second.
    const fade = still.matches ? 0 : Math.exp(-(time - lastFrame) / 450);
    lastFrame = time;
    const settled = new Map();
    drawn = scene.vehicles.map((v) => {
      const target = placeAt(v.trail, t, shapes, v.bearing);
      const was = eased.get(v.bus);
      const leap = was ? Math.hypot(was.x - target.x, was.y - target.y) : 0;
      const kick = leap > 8 && leap < 1500 ? [was.x - target.x, was.y - target.y] : [0, 0];
      const off = was ? [was.off[0] * fade + kick[0], was.off[1] * fade + kick[1]] : [0, 0];
      settled.set(v.bus, { x: target.x, y: target.y, off });
      const p = { x: target.x + off[0], y: target.y + off[1], heading: target.heading };
      return { v, d: target.d, px: sx(p.x), py: sy(p.y), heading: p.heading, ...scene.paint(v), faded: scene.dim || (scene.route && v.route !== scene.route) || now - v.ts > 300 };
    }).toSorted((a, b) => b.faded - a.faded || a.py - b.py);
    eased = settled;
    const chosen = drawn.find((b) => b.v.bus === scene.selected);
    if (chosen) drawJourney(chosen.v, chosen.d);
    if (stopXY[scene.stop]) {
      const [px, py] = [sx(stopXY[scene.stop][0]), sy(stopXY[scene.stop][1])];
      pulse(px, py, 14, time);
      ctx.beginPath();
      ctx.arc(px, py, 6, 0, 7);
      ctx.fillStyle = '#FFE8B4';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#0D2722';
      ctx.stroke();
    }
    drawn.filter((b) => b.px > -60 && b.px < size.w + 60 && b.py > -60 && b.py < size.h + 60).forEach((b) => drawBus(b, time));
    follow();
    requestAnimationFrame(frame);
  }

  function zoomAt(px, py, factor) {
    following = null;
    const k = clampK(view.k * factor);
    const [wx, wy] = [(px - size.w / 2) / view.k + view.x, -(py - size.h / 2) / view.k / TILT + view.y];
    preset = null;
    flight = null;
    view = { k, x: wx - (px - size.w / 2) / k, y: wy + (py - size.h / 2) / k / TILT };
  }
  function pan(dx, dy) {
    following = null;
    preset = null;
    flight = null;
    view = { ...view, x: view.x - dx / view.k, y: view.y + dy / view.k / TILT };
  }

  const fingers = new Map();
  let travelled = 0;
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    fingers.set(e.pointerId, [e.offsetX, e.offsetY]);
    if (fingers.size === 1) travelled = 0;
  });
  canvas.addEventListener('pointermove', (e) => {
    const was = fingers.get(e.pointerId);
    if (!was) {
      canvas.style.cursor = nearest(e.offsetX, e.offsetY) || nearestStop(e.offsetX, e.offsetY) ? 'pointer' : 'grab';
      return;
    }
    const is = [e.offsetX, e.offsetY];
    travelled += Math.hypot(is[0] - was[0], is[1] - was[1]);
    if (fingers.size === 2) {
      const other = [...fingers].find(([id]) => id !== e.pointerId)[1];
      const spread = (p) => Math.hypot(p[0] - other[0], p[1] - other[1]);
      zoomAt((is[0] + other[0]) / 2, (is[1] + other[1]) / 2, spread(is) / Math.max(1, spread(was)));
      pan((is[0] - was[0]) / 2, (is[1] - was[1]) / 2);
    } else if (travelled > 4) pan(is[0] - was[0], is[1] - was[1]);
    fingers.set(e.pointerId, is);
  });
  const lift = (e) => {
    const tapped = fingers.size === 1 && travelled <= 4 && e.type === 'pointerup';
    fingers.delete(e.pointerId);
    if (!tapped) return;
    const bus = nearest(e.offsetX, e.offsetY)?.v.bus;
    const stop = bus ? null : nearestStop(e.offsetX, e.offsetY);
    if (stop) onStop(stop);
    else onPick(bus ?? null);
  };
  canvas.addEventListener('pointerup', lift);
  canvas.addEventListener('pointercancel', lift);
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    zoomAt(e.offsetX, e.offsetY, Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0015)));
  }, { passive: false });
  canvas.addEventListener('keydown', (e) => {
    const move = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] }[e.key];
    if (move) pan(...move);
    else if (e.key === '+' || e.key === '=') zoomAt(size.w / 2, size.h / 2, 1.4);
    else if (e.key === '-') zoomAt(size.w / 2, size.h / 2, 1 / 1.4);
    else return;
    e.preventDefault();
  });

  function nearest(x, y) {
    const near = drawn.filter((b) => !b.faded || !scene.route).map((b) => ({ b, d: Math.hypot(b.px - x, b.py - 4 - y) })).filter(({ d }) => d < 24);
    return near.length ? near.reduce((a, c) => (c.d < a.d ? c : a)).b : null;
  }

  function nearestStop(x, y) {
    if (view.k <= LAMPS_K) return null;
    let best = { id: null, d: 16 };
    for (const [id, p] of Object.entries(stopXY)) {
      const d = Math.hypot(sx(p[0]) - x, sy(p[1]) - y);
      if (d < best.d) best = { id, d };
    }
    return best.id;
  }

  new ResizeObserver(resize).observe(canvas);
  resize();
  requestAnimationFrame(frame);

  return {
    update(next) {
      if (next.route !== undefined && next.route !== scene.route) dirty = true;
      scene = { ...scene, ...next };
    },
    setInset(next) {
      inset = next;
      if (preset) go(boxes[preset](), 0);
    },
    show(name) {
      following = null;
      preset = name;
      go(boxes[name]());
    },
    zoom: (f) => zoomAt((size.w - inset.right + inset.left) / 2, (size.h - inset.bottom + inset.top) / 2, f),
    centre(bus) {
      const b = drawn.find((d) => d.v.bus === bus);
      if (b) centreOn(b, Math.max(view.k, 0.45));
      following = bus;
    },
    centreStop(id) {
      if (!stopXY[id]) return;
      following = null;
      centreOn({ px: sx(stopXY[id][0]), py: sy(stopXY[id][1]) }, Math.max(view.k, 0.35));
    },
    /** Where a bus is drawn right now, as [lat, lon]; used by the verification script. */
    positionOf(bus) {
      const b = drawn.find((d) => d.v.bus === bus);
      if (!b) return null;
      const [mx, my] = toXY(1, 1);
      return [((size.h / 2 - b.py) / view.k / TILT + view.y) / my, ((b.px - size.w / 2) / view.k + view.x) / mx];
    },
  };
}
