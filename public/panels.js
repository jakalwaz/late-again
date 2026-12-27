// Everything readable: the scoreboard, a bus's card, the reliability receipt and the text list.
export const STEPS = [
  { key: 'early', name: '1+ min early', colour: '#6FB7FF' },
  { key: 'ontime', name: 'On time', colour: '#F6F1DC' },
  { key: 'late3', name: '3–5 min late', colour: '#FFD23F' },
  { key: 'late5', name: '5–10 min late', colour: '#FB7F1E' },
  { key: 'late10', name: '10+ min late', colour: '#E8327C' },
  { key: 'none', name: 'Waiting or no data', colour: '#8FA39A' },
];
const STEP = Object.fromEntries(STEPS.map((s) => [s.key, s]));

export function stepOf({ status, delay }) {
  if (status !== 'running' || delay == null) return STEP.none;
  if (delay < -60) return STEP.early;
  if (delay < 180) return STEP.ontime;
  if (delay < 300) return STEP.late3;
  return delay < 600 ? STEP.late5 : STEP.late10;
}

const h = (tag, props = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') el.style.cssText = v;
    else if (v != null && v !== false) el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter((x) => x != null && x !== false));
  return el;
};

const clockFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', hour: 'numeric', minute: '2-digit' });
const time = (epoch) => clockFormat.format(new Date(epoch * 1000)).replace(/\./g, '');
const hourFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', hour: 'numeric', hourCycle: 'h23' });
const hourName = (x) => `${x % 12 || 12} ${x < 12 ? 'am' : 'pm'}`;
const day = (yyyymmdd) => new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
  .format(Date.UTC(Math.floor(yyyymmdd / 1e4), (Math.floor(yyyymmdd / 100) % 100) - 1, yyyymmdd % 100));
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en-CA')} ${n === 1 ? one : many}`;
const whole = (s) => Math.trunc(Math.abs(s) / 60);

/** Plain words for one bus, e.g. "4 min late". */
function words({ status, delay }) {
  if (status === 'waiting') return 'Waiting to start';
  if (delay == null) return 'No prediction';
  if (delay < -60) return `${whole(delay)} min early`;
  return delay < 180 ? 'On time' : `${whole(delay)} min late`;
}
/** Averages keep one decimal: "+2.4 min". */
const average = (s) => {
  const m = Math.round(s / 6) / 10;
  return m === 0 ? '0 min' : `${m > 0 ? '+' : '−'}${Math.abs(m).toFixed(1)} min`;
};
const short = (city, route) => city.routes[route] ?? route;
const stopName = (city, id) => city.stops[id]?.[0] ?? 'Unknown stop';
const chip = (v) => h('i', { class: 'chip', style: `background:${stepOf(v).colour}`, 'aria-hidden': 'true' });

export function latestNow(vehicles, { city, ui, set, pick, now, stalled }) {
  const usable = vehicles.filter((v) => v.status === 'running' && v.delay != null && now - v.ts < 300);
  const groups = Map.groupBy(usable, (v) => v.route);
  const rows = [...groups].map(([route, buses]) => ({ route, buses: buses.toSorted((a, b) => b.delay - a.delay), avg: buses.reduce((s, b) => s + b.delay, 0) / buses.length }))
    .toSorted((a, b) => b.avg - a.avg);
  const ranked = rows.filter((r) => r.buses.length > 1);
  const single = rows.filter((r) => r.buses.length === 1);
  const late = usable.filter((v) => v.delay >= 300).length;
  const most = Math.max(300, ...ranked.map((r) => r.avg));

  if (!usable.length) return h('section', {}, h('h2', {}, 'Most late right now'), h('p', {}, ui.route ? `No Route ${short(city, ui.route)} buses are reporting a delay right now.` : 'No buses are reporting a delay right now.'));
  return h('section', {},
    h('h2', {}, `${ui.route ? `Route ${short(city, ui.route)}` : 'Most late'} ${stalled ? 'when the data stopped' : 'right now'}`),
    h('p', {}, `${late} of ${plural(usable.length, 'moving bus', 'moving buses')} ${stalled ? (late === 1 ? 'was' : 'were') : late === 1 ? 'is' : 'are'} 5 or more minutes late.`),
    ranked.length > 0 && h('ol', { class: 'board' }, ranked.map(({ route, buses, avg }) => h('li', {},
      h('button', { type: 'button', 'data-key': `r${route}`, onclick: () => set({ route: ui.route === route ? '' : route, bus: null }), 'aria-pressed': ui.route === route },
        h('b', {}, short(city, route)),
        h('span', { class: 'bar', 'aria-hidden': 'true' }, h('i', { style: `width:${Math.max(2, (Math.max(0, avg) / most) * 100)}%;background:${stepOf({ status: 'running', delay: avg }).colour}` })),
        h('span', { class: 'value' }, average(avg)),
        h('small', {}, `average of ${buses.length} buses`))))),
    single.length > 0 && h('h3', {}, 'Only one bus out, so no average'),
    single.length > 0 && h('ul', { class: 'singles' }, single.map(({ route, buses: [v] }) => h('li', {},
      h('button', { type: 'button', 'data-key': `s${v.bus}`, onclick: () => pick(v.bus, true) }, chip(v), h('b', {}, short(city, route)), ` ${words(v)}`)))));
}

const waves = () => h('span', { class: 'waves', 'aria-hidden': 'true' }, h('i'), h('i'));
/** Minutes away, rounded down so nobody misses a bus by trusting us. */
const minutes = (epoch, now) => Math.max(0, Math.floor((epoch - now) / 60));
const NOTE = { scheduled: 'Timetable only', missing: 'Should be out, but no bus on the tracker', canceled: 'Cancelled' };

export function stopCard(id, info, error, { city, set, pick, now }) {
  const row = (r) => {
    const live = r.state === 'live';
    const here = { status: 'running', delay: r.time - r.scheduled }; // how late it will be at this stop, not where it is now
    const away = minutes(r.time, now);
    const about = [
      h('b', { class: 'route' }, short(city, r.route)),
      h('span', { class: 'towards' }, r.headsign.replace(/^\d+\w?\s+/, ''), h('small', {}, live
        ? [chip(here), words(here)]
        : `${NOTE[r.state]}, ${time(r.scheduled)}`)),
      h('span', { class: 'count' }, r.state === 'canceled' ? '—' : h('b', {}, away === 0 ? 'now' : away), away > 0 && r.state !== 'canceled' && ' min', live && waves()),
    ];
    return h('li', { class: r.state }, live
      ? h('button', { type: 'button', 'data-key': `d${r.trip}`, onclick: () => pick(r.bus, true), title: 'Follow this bus' }, about)
      : h('div', {}, about));
  };
  return h('section', { class: 'card' },
    h('button', { type: 'button', class: 'close', 'data-key': 'close', onclick: () => set({ stop: null }) }, 'Close'),
    h('h2', {}, stopName(city, id)),
    error ? h('p', { role: 'alert' }, `Couldn’t load this stop. ${error}`)
      : !info ? h('p', {}, 'Checking what’s coming')
        : [
          !info.fresh && h('p', {}, 'No live data right now, so these are timetable times.'),
          info.rows.length ? h('ul', { class: 'departures' }, info.rows.map(row)) : h('p', {}, 'Nothing due here in the next 90 minutes.'),
          info.rows.length > 0 && h('p', { class: 'fine' }, waves(), ' means a bus is really on its way, using London Transit’s own prediction. Grey is only the timetable.'),
        ]);
}

export function busCard(v, { city, set, now, alerts, openStop }) {
  const close = h('button', { type: 'button', class: 'close', 'data-key': 'close', onclick: () => set({ bus: null }) }, 'Close');
  if (!v) return h('section', { class: 'card' }, close, h('h2', {}, 'Bus out of service'), h('p', {}, 'It has stopped reporting a trip.'));
  const age = Math.max(0, Math.round(now - v.ts));
  const notes = alerts.filter((a) => a.routes.includes(v.route));
  return h('section', { class: 'card' }, close,
    h('h2', {}, `Route ${short(city, v.route)}`),
    h('p', { class: 'headsign' }, v.headsign),
    h('p', { class: 'verdict' }, chip(v), words(v), age <= 90 && waves()),
    v.next.length > 0
      ? h('table', {}, h('caption', {}, 'Next stops'),
        h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Stop'), h('th', { scope: 'col' }, 'Timetable'), h('th', { scope: 'col' }, 'Arrives'))),
        h('tbody', {}, v.next.map((s) => h('tr', {}, h('td', {}, h('button', { type: 'button', class: 'link', 'data-key': `n${s.stop}`, onclick: () => openStop(s.stop, true) }, stopName(city, s.stop))), h('td', {}, time(s.scheduled)), h('td', { class: 'eta' }, h('b', {}, minutes(s.time, now) === 0 ? 'now' : `${minutes(s.time, now)} min`))))))
      : h('p', {}, 'The feed has no predictions for this trip.'),
    h('p', { class: 'fine' }, `Bus ${v.bus}. Last GPS fix ${age} s ago${age > 300 ? ', too old to trust' : ''}. Arrival times are London Transit’s own predictions.`),
    notes.length > 0 && h('details', {}, h('summary', { 'data-key': 'notes' }, plural(notes.length, 'service notice')), notes.map((a) => h('p', {}, h('b', {}, `${a.title.toLowerCase().replace(/^./, (c) => c.toUpperCase())}. `), a.body))));
}

export function busList(vehicles, { city, ui, pick, now }) {
  const rows = vehicles.toSorted((a, b) => Number(short(city, a.route)) - Number(short(city, b.route)) || (b.delay ?? -1e9) - (a.delay ?? -1e9));
  return h('section', {},
    h('h2', {}, ui.route ? `Route ${short(city, ui.route)} buses` : 'All buses'),
    h('p', {}, `${plural(rows.length, 'bus', 'buses')} reporting.`),
    h('table', { class: 'list' },
      h('thead', {}, h('tr', {}, ['Route', 'Next stop', 'Running'].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, rows.map((v) => h('tr', {},
        h('td', {}, h('button', { type: 'button', 'data-key': `b${v.bus}`, onclick: () => pick(v.bus, true), 'aria-label': `Route ${short(city, v.route)} ${v.headsign}, bus ${v.bus}: show on map` }, short(city, v.route))),
        h('td', {}, v.next[0] ? stopName(city, v.next[0].stop) : 'Unknown', h('small', {}, `towards ${v.headsign.replace(/^\d+\w?\s+/, '')}`)),
        h('td', {}, chip(v), now - v.ts > 300 ? 'GPS lost' : words(v)))))));
}

const HOLIDAY = (d) => d % 10000 >= 1219 || d % 10000 <= 103;

function caveat({ days, firstDay, lastDay, firstAt, lastAt }) {
  const span = days === 1 ? `${day(firstDay)}, ${time(firstAt)} to ${time(lastAt)}` : `${day(firstDay)} to ${day(lastDay)}`;
  const holiday = HOLIDAY(firstDay) && HOLIDAY(lastDay) ? ' That is the Christmas holiday period, when students are away and roads are different.' : '';
  if (days >= 14) return `Recorded ${span}.`;
  return `This is only ${plural(days, 'service day')} of recording: ${span}.${holiday} It shows the recorder works. It does not show what a normal week is like.`;
}

const NEVER_MIN = 20; // trips on a route before a share of them means anything

/** Buses that never came. City-wide always: a missing bus misses every stop on its route. */
function noShowTable(rows, city) {
  const total = (key) => rows.reduce((s, r) => s + r[key], 0);
  const [due, missing, canceled] = ['due', 'missing', 'canceled'].map(total);
  if (!due) return [h('h3', {}, 'Never showed up'), h('p', {}, 'No complete trips checked yet. A trip is checked an hour after it should have finished.')];
  const worst = rows.filter((r) => r.missing > 0).toSorted((a, b) => b.missing / b.due - a.missing / a.due);
  return [
    h('h3', {}, 'Never showed up'),
    h('p', { class: 'claim' }, missing ? `${plural(missing, 'trip')} of ${due.toLocaleString('en-CA')} never had a bus.` : `All ${plural(due, 'trip')} checked had a bus.`),
    missing > 0 && h('p', { class: 'sample' }, `Across the whole city. ${canceled === 0 ? 'None were' : canceled === missing ? (missing === 1 ? 'It was' : 'All were') : `Only ${canceled} of them ${canceled === 1 ? 'was' : 'were'}`} marked cancelled in the feed.`),
    worst.length > 0 && h('table', { class: 'routes' },
      h('caption', {}, 'Missing trips by route'),
      h('thead', {}, h('tr', {}, ['Route', 'Missing', 'Checked', 'Share'].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, worst.map((r) => h('tr', {}, h('th', { scope: 'row' }, short(city, r.route)), h('td', {}, r.missing.toLocaleString('en-CA')), h('td', {}, r.due.toLocaleString('en-CA')),
        h('td', {}, r.due < NEVER_MIN ? 'too few' : `${((r.missing / r.due) * 100).toFixed(1)}%`))))),
  ];
}

export function receipts(stats, error, { city, ui, set }) {
  const pickList = (name, key, value, options) => h('label', {}, name, ' ', h('select', {
    'data-key': key, onchange: (e) => { set({ [key]: e.target.value }); ui.reload(); },
  }, options.map(([v, text]) => h('option', { value: v, selected: v === value }, text))));
  const top = [
    h('h2', {}, 'Receipts'),
    h('div', { class: 'filters' },
      pickList('Where', 'place', ui.place, [['campus', 'Western campus'], ['city', 'Whole city']]),
      pickList('When', 'days', ui.days, [['all', 'Every day'], ['weekday', 'Weekdays'], ['weekend', 'Weekends']])),
  ];
  if (error) return h('section', { class: 'slip' }, top, h('p', { role: 'alert' }, `Couldn’t load the record. ${error}`));
  if (!stats) return h('section', { class: 'slip' }, top, h('p', {}, 'Adding it up'));
  const { record, rule, routes, hours, noShows } = stats;
  if (!record.arrivals) return h('section', { class: 'slip' }, top, h('p', {}, 'No arrivals recorded yet. The first ones land a few minutes after the recorder starts.'));

  const solid = routes.filter((r) => r.avg != null).toSorted((a, b) => b.avg - a.avg);
  const thin = routes.filter((r) => r.avg == null);
  const known = routes.some((r) => r.route === ui.receiptRoute);
  const route = known ? ui.receiptRoute : solid[0]?.route;
  const mine = routes.find((r) => r.route === route);
  const where = ui.place === 'campus' ? 'at campus' : 'across the city';
  // The service day starts around 4 am, so 1 am belongs at the end.
  const byHour = hours.filter((x) => x.route === route).toSorted((a, b) => ((a.hour + 20) % 24) - ((b.hour + 20) % 24));
  const thisHour = Number(hourFormat.format(new Date())) % 24;
  const focus = byHour.find((x) => x.hour === thisHour && x.avg != null) ?? byHour.findLast((x) => x.avg != null) ?? mine;
  const scale = Math.max(300, ...byHour.map((x) => Math.abs(x.avg ?? 0)));
  const sentence = (x) => {
    const m = Math.abs(x.avg / 60).toFixed(1);
    const when = x.hour == null ? '' : ` around ${hourName(x.hour)}`;
    const young = record.days < 14; // past tense until there is enough to generalise from
    if (m === '0.0') return `Route ${short(city, route)} ${young ? 'averaged' : 'is, on average,'} right on time ${where}${when}${young ? ' so far' : ''}.`;
    return `Route ${short(city, route)} ${young ? 'averaged' : 'is on average'} ${m} min ${x.avg > 0 ? 'late' : 'early'} ${where}${when}${young ? ' so far' : ''}.`;
  };
  const size = (x) => `${plural(x.trips, 'trip')}, ${plural(x.n, 'arrival')}`;

  return h('section', { class: 'slip' }, top,
    h('p', { class: 'caveat' }, caveat(record)),
    focus?.avg != null
      ? [h('p', { class: 'claim' }, sentence(focus)), h('p', { class: 'sample' }, `From ${size(focus)}. ${focus.late}% were over ${rule.lateS / 60} min late.`)]
      : h('p', { class: 'claim' }, 'Not enough trips recorded here yet to say anything fair.'),
    byHour.length > 0 && h('table', { class: 'hours' },
      h('caption', {}, `Route ${short(city, route)} by hour ${where}`),
      h('thead', { class: 'sr' }, h('tr', {}, ['Hour', 'Average delay', 'Sample'].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, byHour.map((x) => h('tr', { title: x.avg == null ? 'Too few trips to average' : `${x.late}% over ${rule.lateS / 60} min late` },
        h('th', { scope: 'row' }, hourName(x.hour)),
        x.avg == null ? h('td', { class: 'thin' }, 'too few') : h('td', {}, h('i', { class: 'ink', style: `width:${(Math.abs(x.avg) / scale) * 55}%` }), h('span', {}, average(x.avg))),
        h('td', { class: 'n' }, plural(x.trips, 'trip')))))),
    solid.length > 0 && h('table', { class: 'routes' },
      h('caption', {}, `Routes ${where}, most late first`),
      h('thead', {}, h('tr', {}, ['Route', 'Average', `Over ${rule.lateS / 60} min`, 'Trips', 'Arrivals'].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, solid.map((r) => h('tr', { class: r.route === route ? 'on' : null },
        h('th', { scope: 'row' }, h('button', { type: 'button', 'data-key': `q${r.route}`, 'aria-pressed': r.route === route, onclick: () => set({ receiptRoute: r.route }) }, short(city, r.route))),
        h('td', {}, average(r.avg)), h('td', {}, `${r.late}%`), h('td', {}, r.trips.toLocaleString('en-CA')), h('td', {}, r.n.toLocaleString('en-CA')))))),
    thin.length > 0 && h('p', { class: 'fine' }, `Held back, fewer than ${rule.minTrips} trips or ${rule.minArrivals} arrivals: ${thin.map((r) => `${short(city, r.route)} (${plural(r.trips, 'trip')})`).join(', ')}.`),
    noShowTable(noShows, city),
    h('details', {}, h('summary', { 'data-key': 'how' }, 'How lateness is measured'),
      h('p', {}, 'An arrival is the moment a bus’s GPS track reaches a stop, worked out between two position reports up to 90 seconds apart, then compared with the timetable. If the reports are further apart, London Transit’s last prediction is used, but only when it falls between them.'),
      h('p', {}, 'Each trip counts once per stop per service day. First stops are left out because buses wait there. A bus that arrives early and waits still counts as early. Skipped stops and cancelled trips are not in the averages, so a bus that never came does not show up as late. It is counted under “Never showed up” instead.'),
      h('p', {}, 'A trip never showed up if no bus reported running it, checked an hour after its scheduled end. A bus with a broken tracker looks the same. Trips are skipped if this site stopped recording for more than five minutes while they were meant to run.'),
      h('p', {}, `So far: ${plural(record.arrivals, 'arrival')}, ${Math.round((record.gps / record.arrivals) * 100)}% from GPS, ${record.excluded} thrown out as impossible, ${plural(record.canceled, 'cancelled trip')} seen.`)));
}
