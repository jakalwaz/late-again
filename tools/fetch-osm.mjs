// Step 1 of 2: download London from OpenStreetMap into data/osm. Files already there are kept, so it can resume.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const OUT = new URL('../data/osm/', import.meta.url);
const HOSTS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const AGENT = 'late-again/0.1 (hobby transit map)';
const [S, W, N, E] = [42.885, -81.385, 43.07, -81.11];
const CAMPUS = '42.992,-81.300,43.020,-81.258';

const strips = (count) => Array.from({ length: count }, (_, i) => {
  const step = (E - W) / count;
  return `${S},${(W + step * i).toFixed(4)},${N},${(W + step * (i + 1)).toFixed(4)}`;
});
const all = `${S},${W},${N},${E}`;
const jobs = [
  ['areas', all, 'nwr[natural~"^(water|wood)$"];nwr[waterway=riverbank];way[waterway~"^(river|stream)$"][name];nwr[landuse~"^(forest|cemetery|recreation_ground|village_green)$"];nwr[leisure~"^(park|golf_course|pitch|nature_reserve)$"];nwr[amenity~"^(university|college|hospital)$"];way[railway=rail][!service];'],
  ['points', all, 'node[place~"^(suburb|neighbourhood|quarter)$"];node[natural=tree];'],
  ['paths', CAMPUS, 'way[highway~"^(footway|pedestrian|path|service|cycleway|steps)$"];way[amenity=parking];'],
  ['buildings-relations', all, 'relation[building];'],
  ...strips(3).map((box, i) => [`streets-${i}`, box, 'way[highway~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street)(_link)?$"];']),
  ...strips(10).map((box, i) => [`buildings-${i}`, box, 'way[building];']),
];

async function ask(query) {
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const res = await fetch(HOSTS[attempt % HOSTS.length], {
        method: 'POST', headers: { 'user-agent': AGENT, 'content-type': 'application/x-www-form-urlencoded' },
        body: `data=${encodeURIComponent(query)}`, signal: AbortSignal.timeout(150_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (json.remark) throw new Error(json.remark); // Overpass reports running out of time inside a 200
      return json;
    } catch (error) {
      console.log('  retrying:', error.message);
      await new Promise((r) => setTimeout(r, 5000 * (attempt + 1)));
    }
  }
  throw new Error('OpenStreetMap would not answer; run this again later');
}

mkdirSync(OUT, { recursive: true });
for (const [name, box, what] of jobs) {
  const file = fileURLToPath(new URL(`${name}.json`, OUT));
  if (existsSync(file)) continue;
  const json = await ask(`[out:json][timeout:120][bbox:${box}];(${what});out geom;`);
  writeFileSync(file, JSON.stringify(json));
  console.log(name, json.elements.length);
}
console.log('done');
