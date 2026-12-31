// Step 2 of travel times: work out subway and driving minutes from every station to every venue.
// Usage: node bake.mjs GTFS_DIR ROADS.jsonl
//   GTFS_DIR: unzipped https://rrgtfsfeeds.s3.amazonaws.com/gtfs_subway.zip
//   ROADS.jsonl: from roads.py
// Reads the venues from index.html and writes travel-times.json beside it.
import fs from 'node:fs';
const [gtfs, roadsFile] = process.argv.slice(2), root = new URL('../../', import.meta.url);

const page = fs.readFileSync(new URL('index.html', root), 'utf8');
const source = page.slice(page.indexOf('const places = ['), page.indexOf('const venueKey'));
const venues = new Function(source + 'return places')().map(([, name, lat, lng]) => ({ name, lat, lng }));

const csv = name => {
  const [head, ...rows] = fs.readFileSync(`${gtfs}/${name}.txt`, 'utf8').trim().split(/\r?\n/)
    .map(l => (l.match(/("([^"]|"")*"|[^,]*)(,|$)/g) || []).map(c => c.replace(/,$/, '').replace(/^"|"$/g, '')));
  return rows.map(r => Object.fromEntries(head.map((h, i) => [h, r[i]])));
};
const metres = (a, b) => Math.hypot((a.lat - b.lat) * 111200, (a.lng - b.lng) * 84400);
const median = list => list.sort((a, b) => a - b)[list.length >> 1];

// Nobody walks across the East River: [latitude, longitude of mid-river].
const RIVER = [[40.69, -74.02], [40.7075, -73.9907], [40.7136, -73.9721], [40.7275, -73.967], [40.742, -73.965], [40.757, -73.955], [40.78, -73.937]];
const west = p => {
  const i = Math.max(1, RIVER.findIndex(r => r[0] > p.lat)), [a, b] = [RIVER[i - 1], RIVER[i]];
  return p.lng < a[1] + (b[1] - a[1]) * (p.lat - a[0]) / (b[0] - a[0]);
};
const walk = (a, b) => (west(a) === west(b) && metres(a, b) <= MAX_WALK ? metres(a, b) * WALK : Infinity);

// ---------- Subway: a Saturday night, leaving between 9 pm and midnight ----------
const FROM = 21 * 3600, UNTIL = 24 * 3600, STEP = 600, LAST = FROM + 7 * 3600;
const WALK = 1;                 // seconds per straight-line metre: 1.25 m/s, with streets 25% longer
const ENTER = 120, MAX_WALK = 2500;
const stations = [], at = new Map(), parent = new Map();
for (const s of csv('stops')) {
  if (s.location_type === '1') {
    at.set(s.stop_id, stations.length);
    stations.push({ id: s.stop_id, name: s.stop_name, lat: +s.stop_lat, lng: +s.stop_lon, lines: new Set() });
  } else parent.set(s.stop_id, s.parent_station);
}
const trips = new Map(csv('trips').map(t => [t.trip_id, t]));
const connections = [], tripIndex = new Map();
let previous = null;
for (const line of fs.readFileSync(`${gtfs}/stop_times.txt`, 'utf8').trim().split(/\r?\n/).slice(1)) {
  const [trip, stop, arrive, depart] = line.split(','), t = trips.get(trip);
  const seconds = x => x.split(':').reduce((n, v) => n * 60 + +v, 0);
  const s = at.get(parent.get(stop) || stop);
  const shift = t.service_id === 'Saturday' ? 0 : t.service_id === 'Sunday' ? 86400 : null;
  stations[s].lines.add(({ GS: 'S', FS: 'S', H: 'S', SI: 'SIR' })[t.route_id] || t.route_id.replace(/X$/, ''));
  if (shift === null) { previous = null; continue; }
  const now = { trip, s, arrive: seconds(arrive) + shift, depart: seconds(depart) + shift };
  if (previous?.trip === trip && previous.depart >= FROM && now.arrive <= LAST) {
    if (!tripIndex.has(trip)) tripIndex.set(trip, tripIndex.size);
    connections.push([previous.depart, now.arrive, previous.s, s, tripIndex.get(trip)]);
  }
  previous = now;
}
connections.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
const flat = Int32Array.from(connections.flat());
const change = stations.map(() => 120), links = stations.map(() => []);
for (const t of csv('transfers')) {
  const a = at.get(t.from_stop_id), b = at.get(t.to_stop_id), s = +t.min_transfer_time || 0;
  if (a === b) change[a] = s; else links[a].push([b, Math.max(s, 60)]);
}
const exits = venues.map(v => stations.map((s, i) => [i, walk(s, v)]).filter(([, w]) => w < Infinity));
function subway(origin) {
  const found = venues.map(() => []);
  for (let start = FROM; start < UNTIL; start += STEP) {
    // ready: earliest boarding time. there: earliest arrival on a platform.
    const ready = new Int32Array(stations.length).fill(1e9), there = new Int32Array(stations.length).fill(1e9), riding = new Uint8Array(tripIndex.size);
    ready[origin] = start + ENTER;
    for (const [b, s] of links[origin]) ready[b] = start + ENTER + s;
    for (let i = 0; i < flat.length; i += 5) {
      if (flat[i] < start) continue;
      const trip = flat[i + 4];
      if (!riding[trip] && ready[flat[i + 2]] > flat[i]) continue;
      riding[trip] = 1;
      const s = flat[i + 3], t = flat[i + 1];
      if (t >= there[s]) continue;
      there[s] = t;
      if (t + change[s] < ready[s]) ready[s] = t + change[s];
      for (const [b, w] of links[s]) if (t + w < ready[b]) ready[b] = t + w;
    }
    venues.forEach((v, k) => {
      let best = walk(stations[origin], v);
      for (const [s, w] of exits[k]) best = Math.min(best, there[s] + ENTER / 2 + w - start);
      found[k].push(best);
    });
  }
  return found.map(f => { const m = median(f); return m < 4 * 3600 ? Math.round(m / 60) : null; });
}

// ---------- Driving: fastest streets at usual speeds, including time at lights ----------
const KMH = { motorway: 62, trunk: 42, primary: 23, secondary: 21, tertiary: 19, unclassified: 17, residential: 16, living_street: 9 };
const PARK = 180;
const nodes = [], nodeAt = new Map(), into = [];
const node = (id, lng, lat) => {
  if (!nodeAt.has(id)) { nodeAt.set(id, nodes.length); nodes.push({ lat, lng, local: false }); into.push([]); }
  return nodeAt.get(id);
};
for (const line of fs.readFileSync(roadsFile, 'utf8').trim().split('\n')) {
  const [kind, xy, joints, forward, backward] = JSON.parse(line);
  if (!forward && !backward) continue;
  const run = [0];
  for (let i = 2; i < xy.length; i += 2) run.push(run.at(-1) + metres({ lng: xy[i - 2], lat: xy[i - 1] }, { lng: xy[i], lat: xy[i + 1] }));
  const total = run.at(-1);
  let last = null;
  for (const [id, share] of joints) {
    const d = share * total;
    let i = 1; while (i < run.length - 1 && run[i] < d) i++;
    const f = run[i] > run[i - 1] ? (d - run[i - 1]) / (run[i] - run[i - 1]) : 0;
    const n = node(id, xy[2 * i - 2] + (xy[2 * i] - xy[2 * i - 2]) * f, xy[2 * i - 1] + (xy[2 * i + 1] - xy[2 * i - 1]) * f);
    if (kind !== 'motorway' && kind !== 'trunk') nodes[n].local = true;
    if (last) {
      const s = (d - last.d) / (KMH[kind] / 3.6);
      if (forward) into[n].push(last.n, s);
      if (backward) into[last.n].push(n, s);
    }
    last = { n, d };
  }
}
function drivesTo(target) {
  const time = new Float64Array(nodes.length).fill(Infinity), heap = [[0, target]];
  time[target] = 0;
  while (heap.length) {
    const [t, n] = heap[0], end = heap.pop();
    if (heap.length) {
      let i = 0;
      for (;;) { let c = 2 * i + 1; if (c >= heap.length) break; if (c + 1 < heap.length && heap[c + 1][0] < heap[c][0]) c++; if (heap[c][0] >= end[0]) break; heap[i] = heap[c]; i = c; }
      heap[i] = end;
    }
    if (t > time[n]) continue;
    const e = into[n];
    for (let k = 0; k < e.length; k += 2) {
      const u = t + e[k + 1];
      if (u >= time[e[k]]) continue;
      time[e[k]] = u;
      let i = heap.length; const item = [u, e[k]]; heap.push(item);
      while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= u) break; heap[i] = heap[p]; i = p; }
      heap[i] = item;
    }
  }
  return time;
}
const near = p => nodes.map((n, i) => [n.local ? metres(n, p) : Infinity, i]).sort((a, b) => a[0] - b[0]).slice(0, 6).map(x => x[1]);
const doors = stations.map(near);
const drive = venues.map(v => {
  // The nearest corner that most of the city can reach.
  for (const n of near(v)) {
    const time = drivesTo(n), list = doors.map(d => Math.min(...d.map(i => time[i])));
    if (list.filter(Number.isFinite).length > stations.length * .9) return list.map(t => (Number.isFinite(t) ? Math.round((t + PARK) / 60) : null));
  }
  throw new Error('No road reaches ' + v.name);
});

// ---------- One entry per station people would recognise ----------
const rows = stations.map((s, i) => ({ name: s.name, lines: [...s.lines].sort(), transit: subway(i), drive: drive.map(d => d[i]), lat: s.lat, lng: s.lng }));
const merged = [];
for (const r of rows) {
  // Same name and close by: one station with several platforms.
  const same = merged.find(m => m.name === r.name && metres(m, r) < 350);
  if (!same) { merged.push(r); continue; }
  same.lines = [...new Set([...same.lines, ...r.lines])].sort();
  for (const k of ['transit', 'drive']) same[k] = same[k].map((v, i) => (v === null ? r[k][i] : r[k][i] === null ? v : Math.min(v, r[k][i])));
}
merged.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
const feed = csv('feed_info')[0];
const out = {
  about: `Minutes from each station to each venue. Subway: MTA timetable ${feed.feed_version}, Saturday 9 pm to midnight. Roads: OpenStreetMap, Overture Maps.`,
  venues: venues.map(v => [v.name, v.lat, v.lng]),
  stations: merged.map(m => [m.name, m.lines.join(' '), m.transit, m.drive]),
};
fs.writeFileSync(new URL('travel-times.json', root), JSON.stringify(out));
console.log(merged.length, 'stations', connections.length, 'connections', nodes.length, 'corners');
