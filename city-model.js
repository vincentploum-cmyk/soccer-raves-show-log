// Turns the city files into GPU-ready arrays. This runs in city-worker.js, off the main
// thread; city-map.js runs it directly only where module workers are unavailable.
import earcut from 'https://cdn.jsdelivr.net/npm/earcut@3.0.1/src/earcut.js';

const CELL = 1800; // metres: buildings are grouped this way so that off-screen ones are skipped
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

function reader(buffer) {
  const bytes = new Uint8Array(buffer);
  let at = 0, x = 0, y = 0;
  const uint = () => {
    let n = 0, shift = 0, b;
    do { b = bytes[at++]; n |= (b & 127) << shift; shift += 7; } while (b & 128);
    return n;
  };
  const int = () => { const n = uint(); return n & 1 ? -(n + 1) / 2 : n / 2; };
  const list = read => Array.from({ length: uint() }, read);
  const point = () => { x += int(); y += int(); return [x / 2, y / 2]; };
  const line = () => list(point);
  const text = () => { const n = uint(); return new TextDecoder().decode(bytes.subarray(at, at += n)); };
  // Heights in half metres, with flags for a raised base and a pointed roof.
  const building = () => {
    const n = uint();
    return { height: (n >> 2) / 2, base: n & 1 ? uint() / 2 : 0, peak: n & 2 ? uint() / 2 : 0, ring: line() };
  };
  const end = () => { if (at !== bytes.length) throw new Error('City model is incomplete'); };
  return { uint, list, point, line, text, building, end };
}

function readCity(buffer) {
  const { uint, list, line, building, end } = reader(buffer);
  const polygons = () => list(() => list(line)); // [outer ring, ...holes]
  const city = {
    land: polygons(), parks: polygons(),
    roads: [list(line), list(line), list(line)], // highways, avenues, streets
    bridges: list(() => ({ width: uint(), tower: uint(), towers: list(uint), line: line() })),
    blocks: list(() => list(building)),
  };
  end();
  return city;
}

function readDetail(buffer) {
  const { uint, list, point, text, building, end } = reader(buffer);
  const detail = {
    blocks: list(() => list(building)), trees: list(point), names: list(text),
    labels: list(() => ({ name: uint(), at: point(), angle: uint() * Math.PI / 180 })),
  };
  end();
  return detail;
}

const triangulate = (outer, holes = []) => {
  const starts = [];
  let n = outer.length;
  for (const hole of holes) { starts.push(n); n += hole.length; }
  return earcut([outer, ...holes].flat(2), starts);
};
const pack = (pos, index, color) => ({
  pos: new Float32Array(pos), index: pos.length / 3 > 65535 ? new Uint32Array(index) : new Uint16Array(index),
  ...(color && { color: new Float32Array(color) }),
});

function flatGeometry(polygons) {
  const pos = [], index = [];
  for (const rings of polygons) {
    const [outer, ...holes] = rings, base = pos.length / 3;
    for (const i of triangulate(outer, holes)) index.push(base + i);
    for (const p of [outer, ...holes].flat()) pos.push(p[0], 0, -p[1]);
  }
  return pack(pos, index);
}

function roadGeometry(lines, width) {
  const pos = [], index = [], w = width / 2;
  for (const line of lines) for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1], [bx, by] = line[i], len = Math.hypot(bx - ax, by - ay) || 1;
    const dx = (bx - ax) / len * w, dy = (by - ay) / len * w, n = pos.length / 3;
    // Overrun each end slightly so that corners have no gaps.
    const sx = ax - dx * .6, sy = ay - dy * .6, ex = bx + dx * .6, ey = by + dy * .6;
    pos.push(sx - dy, 0, -(sy + dx), sx + dy, 0, -(sy - dx), ex - dy, 0, -(ey + dx), ex + dy, 0, -(ey - dx));
    index.push(n, n + 1, n + 2, n + 1, n + 3, n + 2);
  }
  return pack(pos, index);
}

// Colours are linear light. Buildings under each height take the blend between stops.
const STOPS = [[0, .0685, .0685, .1384], [35, .2051, .1683, .4564], [150, .6939, .3813, .8714], [560, 1, .6939, .9047]];

// Buildings are stored small: half-metre integer positions, and one byte per colour channel
// plus one for the street-level shading. Channels are square-rooted to keep dark tones smooth.
function blockGeometry(buildings) {
  let points = 0;
  for (const b of buildings) points += b.ring.length * 2 + (b.peak ? 1 : 0);
  const pos = new Int16Array(points * 4), color = new Uint8Array(points * 4), index = [];
  let at = 0, tone = [0, 0, 0];
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const add = (x, y, z, shade) => {
    const p = [Math.round(x * 2), Math.round(y * 2), Math.round(z * 2)], n = at++ * 4;
    for (let k = 0; k < 3; k++) {
      pos[n + k] = p[k]; color[n + k] = tone[k];
      if (p[k] < lo[k]) lo[k] = p[k];
      if (p[k] > hi[k]) hi[k] = p[k];
    }
    color[n + 3] = Math.min(1, shade) * 255;
  };
  for (const { height, base: floor, peak, ring } of buildings) {
    const n = ring.length, base = at, eaves = height - peak;
    const s = Math.max(1, STOPS.findIndex(stop => stop[0] >= height)), a = STOPS[s - 1], b = STOPS[s], k = (height - a[0]) / (b[0] - a[0]);
    // A slight, fixed difference per building stops rows from merging into one block.
    const tint = .86 + Math.abs(Math.sin(ring[0][0] * 12.9898 + ring[0][1] * 78.233) * 43758.5) % 1 * .28;
    tone = [1, 2, 3].map(c => Math.sqrt(Math.min(1, (a[c] + (b[c] - a[c]) * k) * tint)) * 255);
    // Walls darken towards the street, which separates neighbouring buildings.
    for (const [px, py] of ring) add(px, floor, -py, .38 + .62 * floor / height);
    for (const [px, py] of ring) add(px, eaves, -py, 1);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      index.push(base + i, base + j, base + n + j, base + i, base + n + j, base + n + i);
    }
    if (peak) {
      add(ring.reduce((t, p) => t + p[0], 0) / n, height, -ring.reduce((t, p) => t + p[1], 0) / n, 1);
      for (let i = 0; i < n; i++) index.push(base + n + i, base + n + (i + 1) % n, base + 2 * n);
    } else for (const i of triangulate(ring)) index.push(base + n + i);
  }
  const center = lo.map((v, i) => (v + hi[i]) / 2);
  return {
    pos, color, index: points > 65535 ? new Uint32Array(index) : new Uint16Array(index),
    center, radius: Math.hypot(...hi.map((v, i) => v - center[i])),
  };
}

// A plain box for a building seen from far away: lined up with its longest wall and
// keeping its floor area. Small pieces, invisible at that range, are dropped.
function boxed({ height, base, ring }) {
  let area = 0, longest = 0, ux = 1, uy = 0;
  ring.forEach(([x, y], i) => {
    const [nx, ny] = ring[(i + 1) % ring.length], len = Math.hypot(nx - x, ny - y);
    area += (x * ny - nx * y) / 2;
    if (len > longest) { longest = len; ux = (nx - x) / len; uy = (ny - y) / len; }
  });
  area = Math.abs(area);
  if (area < 110 || height - base < 6) return null;
  const us = ring.map(([x, y]) => x * ux + y * uy), vs = ring.map(([x, y]) => y * ux - x * uy);
  const u0 = Math.min(...us), u1 = Math.max(...us), v0 = Math.min(...vs), v1 = Math.max(...vs);
  const k = Math.sqrt(area / ((u1 - u0) * (v1 - v0) || 1)), cu = (u0 + u1) / 2, cv = (v0 + v1) / 2, hu = (u1 - u0) / 2 * k, hv = (v1 - v0) / 2 * k;
  return { height, base, peak: 0, ring: [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => {
    const u = cu + a * hu, v = cv + b * hv;
    return [u * ux - v * uy, u * uy + v * ux];
  }) };
}

function cells(blocks, withBoxes) {
  const grid = new Map();
  for (const b of blocks.flat()) {
    const key = Math.floor(b.ring[0][0] / CELL) + ',' + Math.floor(b.ring[0][1] / CELL);
    if (grid.has(key)) grid.get(key).push(b); else grid.set(key, [b]);
  }
  return [...grid.values()].map(list => ({
    ...blockGeometry(list), far: withBoxes ? blockGeometry(list.map(boxed).filter(Boolean)) : null,
  }));
}

// Decks, piers and towers as one solid mesh, cables as lines.
function bridgeGeometry(bridges) {
  const pos = [], index = [], color = [], cables = [], c = { r: .2747, g: .2270, b: .5089 };
  // A box around a segment from a to b (world points), `w` wide and `t` deep.
  const box = (a, b, w, t, shade = 1) => {
    const len = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1, sx = -(b[2] - a[2]) / len * w / 2, sz = (b[0] - a[0]) / len * w / 2, n = pos.length / 3;
    for (const p of [a, b]) for (const [k, y] of [[-1, -t], [1, -t], [1, 0], [-1, 0]]) {
      pos.push(p[0] + sx * k, p[1] + y, p[2] + sz * k);
      color.push(c.r * shade, c.g * shade, c.b * shade);
    }
    for (const f of [[0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7], [0, 3, 2, 1], [4, 5, 6, 7]])
      index.push(n + f[0], n + f[1], n + f[2], n + f[0], n + f[2], n + f[3]);
  };
  for (const { width, tower, towers, line } of bridges) {
    const run = [0];
    for (let i = 1; i < line.length; i++) run.push(run[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
    const total = run.at(-1), rise = towers.length ? [towers[0], towers.at(-1)] : [total * .35, total * .65];
    const deck = s => s < rise[0] ? 3 + 36 * s / rise[0] : s > rise[1] ? 3 + 36 * (total - s) / (total - rise[1])
      : 39 + 4 * Math.sin(Math.PI * (s - rise[0]) / (rise[1] - rise[0]));
    const along = s => {
      const i = clamp(run.findIndex(r => r >= s), 1, line.length - 1), k = (s - run[i - 1]) / (run[i] - run[i - 1]), a = line[i - 1], b = line[i];
      const dx = (b[0] - a[0]) / (run[i] - run[i - 1]), dy = (b[1] - a[1]) / (run[i] - run[i - 1]);
      return { x: a[0] + (b[0] - a[0]) * k, z: -(a[1] + (b[1] - a[1]) * k), dx, dz: -dy };
    };
    const at = (s, y, side = 0) => { const p = along(s); return [p.x - p.dz * side, y, p.z + p.dx * side]; };
    const steps = Math.ceil(total / 20), half = width / 2;
    for (let i = 0; i < steps; i++) box(at(total * i / steps, deck(total * i / steps)), at(total * (i + 1) / steps, deck(total * (i + 1) / steps)), width, 3);
    for (let s = 60; s < total; s += 60) if (s < rise[0] - 20 || s > rise[1] + 20) { const y = deck(s) - 3; if (y > 6) box(at(s - 2, y), at(s + 2, y), width * .7, y, .5); }
    for (const s of towers) {
      for (const side of [-half, half]) box(at(s - 5, tower, side), at(s + 5, tower, side), 7, tower, 1.25);
      for (const y of [tower, deck(s) + (tower - deck(s)) * .45]) box(at(s - 4, y), at(s + 4, y), width, 6, 1.25);
    }
    const spans = towers.length ? [Math.max(0, towers[0] - 290), ...towers, Math.min(total, towers.at(-1) + 290)] : [];
    for (let i = 1; i < spans.length; i++) {
      const from = spans[i - 1], to = spans[i], y0 = i === 1 ? deck(from) : tower, y1 = i === spans.length - 1 ? deck(to) : tower;
      const cable = s => { const k = (s - from) / (to - from), sag = i === 1 || i === spans.length - 1 ? 14 : tower - deck((from + to) / 2) - 4; return y0 + (y1 - y0) * k - sag * 4 * k * (1 - k); };
      const n = Math.ceil((to - from) / 14);
      for (const side of [-half, half]) for (let j = 0; j < n; j++) {
        const s = from + (to - from) * j / n, e = from + (to - from) * (j + 1) / n;
        cables.push(...at(s, cable(s), side), ...at(e, cable(e), side));
        if (j) cables.push(...at(s, cable(s), side), ...at(s, deck(s), side));
      }
    }
  }
  return { solid: pack(pos, index, color), lines: new Float32Array(cables) };
}

async function read(name, parse) {
  const res = await fetch(new URL(name, import.meta.url));
  if (!res.ok) throw new Error(name + ': HTTP ' + res.status);
  return parse(await res.arrayBuffer());
}

export async function buildCity() {
  const { land, parks, roads: [highways, avenues, streets], bridges, blocks } = await read('./nyc-city.bin', readCity);
  return {
    // Bottom to top.
    ground: [
      [flatGeometry(land), '#1d1c2b'], [flatGeometry(parks), '#1f3a35'],
      [roadGeometry(streets, 13), '#262438', true], [roadGeometry(avenues, 20), '#2b2840', true], // pavements, close up only
      [roadGeometry(streets, 9), '#36344d'], [roadGeometry(avenues, 15), '#48446a'], [roadGeometry(highways, 20), '#6d5f94'],
    ],
    bridges: bridgeGeometry(bridges), blocks: cells(blocks, true),
  };
}

export async function buildDetail() {
  const { blocks, ...rest } = await read('./nyc-detail.bin', readDetail);
  return { ...rest, blocks: cells(blocks) };
}

// Every typed array inside a result, so that a worker can hand them over without copying.
export function buffers(value, found = []) {
  if (ArrayBuffer.isView(value)) found.push(value.buffer);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) buffers(v, found);
  return found;
}
