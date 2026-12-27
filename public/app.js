import { createMap } from './map.js';
import { busCard, busList, latestNow, receipts, STEPS, stepOf, stopCard } from './panels.js';

const $ = (id) => document.getElementById(id);
const POLL_MS = 10_000;
let city = null;
let live = null;
let stats = null;
let statsError = null;
let stopInfo = null;
let stopError = null;
let skew = 0; //        server clock minus ours
let serverMs = Date.now();
let lastOk = 0;
let ui = { tab: 'now', route: '', bus: null, stop: null, place: 'campus', days: 'all', receiptRoute: '' };
let map = null;

const clock = () => Date.now() / 1000 + skew;

async function get(path) {
  const res = await fetch(path, { signal: AbortSignal.timeout(15_000) }).catch(() => {
    throw new Error('Can’t reach the Late Again server.');
  });
  // Taken fresh for every response, unlike the cached body, so the glide clock does not jitter.
  serverMs = Number(res.headers.get('x-server-ms')) || Date.now();
  const body = await res.json();
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body;
}

function paint(v) {
  const step = stepOf(v);
  const minutes = v.delay == null ? 0 : Math.trunc(v.delay / 60);
  return { colour: step.colour, glow: minutes >= 5, tag: minutes >= 5 ? `+${minutes}` : '' };
}

function set(change) {
  ui = { ...ui, ...change };
  render();
}

function status() {
  const el = $('status');
  let level = 'live';
  let text;
  const age = live ? Math.max(0, Math.round(clock() - live.feed)) : null;
  const ago = age < 90 ? `${age} s` : `${Math.round(age / 60)} min`;
  if (!live) [level, text] = ['down', statusError ?? 'Connecting'];
  else if (Date.now() - lastOk > 45_000) [level, text] = ['down', `Can’t reach the Late Again server. Showing buses from ${ago} ago.`];
  else if (live.recorderAge > 120) [level, text] = ['down', `The recorder has stopped. Showing buses from ${ago} ago.`];
  else if (age > 900) [level, text] = ['down', `London Transit’s feed is down. Last positions were ${ago} ago.`];
  else if (age > 150) [level, text] = ['stale', `London Transit’s feed has stalled. Last positions were ${ago} ago.`];
  else if (!live.vehicles.length) [level, text] = ['stale', 'No buses are reporting right now.'];
  else text = `Live, ${live.vehicles.length} buses, feed ${ago} old`;
  if (el.textContent !== text) el.textContent = text;
  el.dataset.level = level;
  map?.update({ dim: level !== 'live' });
  const changed = stalled !== (level !== 'live');
  stalled = level !== 'live';
  if (changed) render();
}
let statusError = null;
let stalled = true;

function render() {
  if (!city) return;
  for (const tab of document.querySelectorAll('[role=tab]')) {
    const on = tab.id === `tab-${ui.tab}`;
    tab.setAttribute('aria-selected', on);
    tab.tabIndex = on ? 0 : -1;
  }
  const view = $('view');
  view.setAttribute('aria-labelledby', `tab-${ui.tab}`);
  const vehicles = live?.vehicles ?? [];
  const selected = vehicles.find((v) => v.bus === ui.bus);
  const shown = ui.route ? vehicles.filter((v) => v.route === ui.route) : vehicles;
  const context = { city, ui, set, pick, openStop, now: clock(), stalled, alerts: live?.alerts ?? [] };
  const parts = [];
  if (ui.bus) parts.push(busCard(selected, context));
  if (ui.stop) parts.push(stopCard(ui.stop, stopInfo, stopError, context));
  if (ui.tab === 'now') parts.push(latestNow(shown, context));
  if (ui.tab === 'receipts') parts.push(receipts(stats, statsError, context));
  if (ui.tab === 'list') parts.push(busList(shown, context));

  // Keep keyboard focus and scroll where they were across live refreshes.
  const focus = document.activeElement?.dataset?.key;
  const scroll = $('scroll').scrollTop;
  view.replaceChildren(...parts);
  $('scroll').scrollTop = scroll;
  if (focus) view.querySelector(`[data-key="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
  $('route').value = ui.route;
  map.update({ vehicles, route: ui.route, selected: ui.bus, stop: ui.stop });
}

function pick(bus, centre = false) {
  set({ bus, stop: null });
  if (bus) {
    fold(false);
    $('scroll').scrollTop = 0;
    if (centre) map.centre(bus);
  }
}

function openStop(stop, centre = false) {
  stopInfo = null;
  stopError = null;
  set({ stop, bus: null });
  fold(false);
  $('scroll').scrollTop = 0;
  if (centre) map.centreStop(stop);
  loadStop();
}

async function loadStop() {
  const { stop } = ui;
  if (!stop) return;
  try {
    const fresh = await get(`/api/stop?id=${encodeURIComponent(stop)}`);
    if (ui.stop !== stop) return;
    stopInfo = fresh;
    stopError = null;
  } catch (error) {
    if (ui.stop !== stop) return;
    stopError = error.message;
  }
  render();
}

async function loadStats() {
  const { place, days } = ui;
  const stillWanted = () => ui.place === place && ui.days === days;
  try {
    const fresh = await get(`/api/stats?place=${place}&days=${days}`);
    if (!stillWanted()) return; // a slow answer to an old filter
    stats = fresh;
    statsError = null;
  } catch (error) {
    if (!stillWanted()) return;
    statsError = error.message;
  }
  if (ui.tab === 'receipts') render();
}

function fold(shut) {
  $('panel').classList.toggle('folded', shut);
  $('fold').textContent = shut ? 'Show' : 'Hide';
  $('fold').setAttribute('aria-expanded', !shut);
  layout();
}

function layout() {
  const panel = $('panel').getBoundingClientRect();
  const phone = innerWidth < 760;
  map?.setInset(phone
    ? { top: 130, right: 0, left: 0, bottom: innerHeight - panel.top + 36 }
    : { top: 0, right: innerWidth - panel.left, left: 0, bottom: 0 });
}

async function poll() {
  try {
    const next = await get('/api/live');
    const drift = (serverMs - Date.now()) / 1000;
    if (Math.abs(drift - skew) > 0.5) skew = drift;
    live = next;
    lastOk = Date.now();
    statusError = null;
    status();
    render();
    loadStop();
  } catch (error) {
    statusError = error.message;
    status();
  }
  setTimeout(poll, POLL_MS);
}

function wire() {
  $('legend').append(...STEPS.map((s) => {
    const li = document.createElement('li');
    const dot = document.createElement('i');
    dot.style.background = s.colour;
    li.append(dot, s.name);
    return li;
  }));
  const running = Object.entries(city.routes).toSorted((a, b) => Number(a[1]) - Number(b[1]));
  $('route').append(...running.map(([id, short]) => new Option(`Route ${short}`, id)));
  $('route').addEventListener('change', (e) => set({ route: e.target.value, bus: null, stop: null }));
  for (const b of document.querySelectorAll('[data-view]')) b.addEventListener('click', () => map.show(b.dataset.view));
  for (const b of document.querySelectorAll('[data-zoom]')) b.addEventListener('click', () => map.zoom(Number(b.dataset.zoom)));
  $('fold').addEventListener('click', () => fold(!$('panel').classList.contains('folded')));
  const tabs = [...document.querySelectorAll('[role=tab]')];
  for (const [i, tab] of tabs.entries()) {
    tab.addEventListener('click', () => {
      fold(false);
      set({ tab: tab.id.slice(4), bus: null, stop: null });
      $('scroll').scrollTop = 0;
      if (ui.tab === 'receipts') loadStats();
    });
    tab.addEventListener('keydown', (e) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!step) return;
      const next = tabs[(i + step + tabs.length) % tabs.length];
      next.focus();
      next.click();
    });
  }
  addEventListener('keydown', (e) => e.key === 'Escape' && (ui.bus || ui.stop) && set({ bus: null, stop: null }));
  addEventListener('resize', layout);
}

async function start() {
  try {
    city = await get('/api/city');
  } catch (error) {
    statusError = `${error.message} Trying again.`;
    status();
    setTimeout(start, 5000);
    return;
  }
  map = createMap($('map'), city, { onPick: (bus) => pick(bus), onStop: (stop) => openStop(stop) });
  map.update({ clock, paint });
  ui = { ...ui, reload: loadStats };
  wire();
  layout();
  render();
  poll();
  setInterval(status, 1000);
  setInterval(() => ui.tab === 'receipts' && loadStats(), 60_000);
  window.lateAgain = { map, get live() { return live; } }; // for the verification script
}
start();
