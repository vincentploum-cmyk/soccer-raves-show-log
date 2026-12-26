// Interactive 3D venue map, drawn with three.js. three.js and the city model are
// only downloaded when the map is opened.
//
// Two files hold real NYC geometry from Overture Maps (release 2026-12-16):
//   nyc-city.bin    land, parks, roads, bridges, and the tall or large buildings
//   nyc-detail.bin  smaller buildings (all of them near venues), trees, street names
// The second loads after the map is on screen, and its buildings are built as the
// camera nears them. Both are streams of varints; points are half-metre deltas from
// ORIGIN (see reader). Bridge towers and cables are modelled from the known spans.

const ORIGIN = { lng: -73.963, lat: 40.715 };
const KX = 111320 * Math.cos(ORIGIN.lat * Math.PI / 180), KY = 110950;
const MIN_DIST = 160, MAX_DIST = 26000, MAX_DIST_NARROW = 48000; // metres; tall phone frames need more room
const PITCH = 0.88, BEARING = 0.36; // radians: tilt from straight down, camera swing east of south
const DETAIL_DIST = 8000, CLOSE_DIST = 3400; // small buildings; trees, street names and shadows
const SLOW_FRAME = 45; // ms: a device this slow drops shadows and some sharpness
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const place = v => [(v.lng - ORIGIN.lng) * KX, -(v.lat - ORIGIN.lat) * KY]; // → world x, z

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

const files = {};
function load(name, read) {
  files[name] ||= fetch(new URL(name, import.meta.url)).then(r => {
    if (!r.ok) throw new Error(name + ': HTTP ' + r.status);
    return r.arrayBuffer();
  }).then(read).catch(err => { delete files[name]; throw err; });
  return files[name];
}

function flatGeometry(T, polygons) {
  const pos = [], index = [];
  for (const rings of polygons) {
    const [outer, ...holes] = rings.map(r => r.map(p => new T.Vector2(p[0], p[1])));
    const base = pos.length / 3;
    // triangulateShape numbers points outer ring first, then each hole.
    for (const f of T.ShapeUtils.triangulateShape(outer, holes)) index.push(base + f[0], base + f[1], base + f[2]);
    for (const p of [outer, ...holes].flat()) pos.push(p.x, 0, -p.y);
  }
  return geometry(T, pos, index);
}

function roadGeometry(T, lines, width) {
  const pos = [], index = [], w = width / 2;
  for (const line of lines) for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1], [bx, by] = line[i], len = Math.hypot(bx - ax, by - ay) || 1;
    const dx = (bx - ax) / len * w, dy = (by - ay) / len * w, n = pos.length / 3;
    // Overrun each end slightly so that corners have no gaps.
    const sx = ax - dx * .6, sy = ay - dy * .6, ex = bx + dx * .6, ey = by + dy * .6;
    pos.push(sx - dy, 0, -(sy + dx), sx + dy, 0, -(sy - dx), ex - dy, 0, -(ey + dx), ex + dy, 0, -(ey - dx));
    index.push(n, n + 1, n + 2, n + 1, n + 3, n + 2);
  }
  return geometry(T, pos, index);
}

function geometry(T, pos, index, color) {
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  if (color) g.setAttribute('color', new T.Float32BufferAttribute(color, 3));
  g.setIndex(index);
  return g;
}

function blockGeometry(T, buildings) {
  const pos = [], index = [], color = [], c = new T.Color(), stops = [[0, '#4a4a68'], [35, '#7d72b4'], [150, '#d9a6f0'], [560, '#ffd9f4']]
    .map(([at, hex]) => [at, new T.Color(hex)]);
  const add = (x, y, z, shade) => { pos.push(x, y, z); color.push(c.r * shade, c.g * shade, c.b * shade); };
  for (const { height, base: floor, peak, ring } of buildings) {
    const n = ring.length, base = pos.length / 3, eaves = height - peak;
    const hi = Math.max(1, stops.findIndex(s => s[0] >= height)), [a, from] = stops[hi - 1], [b, to] = stops[hi];
    // A slight, fixed difference per building stops rows from merging into one block.
    const tint = .86 + Math.abs(Math.sin(ring[0][0] * 12.9898 + ring[0][1] * 78.233) * 43758.5) % 1 * .28;
    c.lerpColors(from, to, (height - a) / (b - a)).multiplyScalar(tint);
    // Walls darken towards the street, which separates neighbouring buildings.
    for (const [px, py] of ring) add(px, floor, -py, .38 + .62 * floor / height);
    for (const [px, py] of ring) add(px, eaves, -py, 1);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      index.push(base + i, base + j, base + n + j, base + i, base + n + j, base + n + i);
    }
    if (peak) {
      add(ring.reduce((t, p) => t + p[0], 0) / n, height, -ring.reduce((t, p) => t + p[1], 0) / n, 1.1);
      for (let i = 0; i < n; i++) index.push(base + n + i, base + n + (i + 1) % n, base + 2 * n);
    } else for (const f of T.ShapeUtils.triangulateShape(ring.map(p => new T.Vector2(p[0], p[1])), []))
      index.push(base + n + f[0], base + n + f[1], base + n + f[2]);
  }
  return geometry(T, pos, index, color);
}

// Decks, piers and towers as one solid mesh, cables as lines.
function bridgeGeometry(T, bridges) {
  const pos = [], index = [], color = [], cables = [], c = new T.Color('#8f83bd');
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
  const lines = new T.BufferGeometry();
  lines.setAttribute('position', new T.Float32BufferAttribute(cables, 3));
  return { solid: geometry(T, pos, index, color), lines };
}

// Street names, painted flat on the roads from one shared texture.
function streetNames(T, { names, labels }, anisotropy) {
  const canvas = document.createElement('canvas'), size = 2048, row = 40;
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d');
  g.font = '600 28px system-ui, sans-serif'; g.textBaseline = 'middle'; g.fillStyle = '#fff';
  let x = 0, y = 0;
  const spots = names.map(name => {
    const w = Math.ceil(g.measureText(name).width) + 8;
    if (x + w > size) { x = 0; y += row; }
    g.fillText(name, x + 4, y + row / 2);
    const spot = { x, y, w };
    x += w;
    return spot;
  });
  const pos = [], uv = [], index = [], scale = 9.5 / row;
  for (const { name, at: [px, py], angle } of labels) {
    const { x: u, y: v, w } = spots[name], n = pos.length / 3, c = Math.cos(angle), s = Math.sin(angle), hw = w * scale / 2, hh = row * scale / 2;
    if (v + row > size) continue;
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      pos.push(px + a * hw * c - b * hh * s, 0, -(py + a * hw * s + b * hh * c));
      uv.push((u + (a + 1) / 2 * w) / size, 1 - (v + (1 - b) / 2 * row) / size);
    }
    index.push(n, n + 1, n + 2, n, n + 2, n + 3);
  }
  const geo = geometry(T, pos, index);
  geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  const map = new T.CanvasTexture(canvas);
  map.anisotropy = anisotropy;
  const mesh = new T.Mesh(geo, new T.MeshBasicMaterial({ map, color: '#d9cff5', transparent: true, depthWrite: false, side: T.DoubleSide }));
  mesh.renderOrder = -3;
  return mesh;
}

// Windows, some of them lit, drawn in the shader and faded out before they get small enough to shimmer.
function addWindows(material) {
  material.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCity;')
      // The model carries no normals. Shadow lookups only need a valid one.
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0., 1., 0.);')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCity = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCity;')
      .replace('#include <emissivemap_fragment>', `
        vec3 face = normalize(cross(dFdx(vCity), dFdy(vCity)));
        if (abs(face.y) < .5) {
          vec2 wall = vec2(dot(vCity.xz, normalize(vec2(-face.z, face.x))) / 3.2, vCity.y / 3.4);
          vec2 cell = floor(wall), f = fract(wall);
          float on = step(.74, fract(sin(dot(cell + floor(vCity.xz / 40.), vec2(12.9898, 78.233))) * 43758.5453));
          float pane = step(.22, f.x) * step(f.x, .78) * step(.25, f.y) * step(f.y, .75);
          float fade = 1. - smoothstep(.15, .5, max(fwidth(wall.x), fwidth(wall.y)));
          diffuseColor.rgb *= 1. - .3 * pane * fade * (1. - on);
          totalEmissiveRadiance += vec3(1., .72, .42) * on * pane * fade * .75;
        }`);
  };
}

/**
 * Mount the map in `host`. It draws the city and a beam per venue; the page places
 * the clickable names using `project`. `onClose()` reports a tap on the map, and
 * `onLost()` that the browser dropped the WebGL context.
 * Returns { setVenues(venues, { fit }), project(venue), focus(venue), showAll(), on, off, destroy() }.
 */
export async function createCityMap(host, { onClose, onLost, reducedMotion = () => false }) {
  const [T, { MapControls }, city] = await Promise.all([
    import('three'), import('three/addons/controls/MapControls.js'), load('./nyc-city.bin', readCity),
  ]);

  const renderer = new T.WebGLRenderer({ antialias: true });
  const canvas = renderer.domElement;
  canvas.className = 'cm-canvas';
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'application');
  canvas.setAttribute('aria-label', '3D map of New York City. Arrow keys move, plus and minus zoom, Q and E turn. Every venue is also in the list.');
  host.append(canvas);

  const scene = new T.Scene();
  scene.background = new T.Color('#101a30');
  scene.fog = new T.Fog('#101a30', 1, 2);
  scene.add(new T.HemisphereLight('#cfc6ff', '#3a2b52', 2.1));
  const moon = new T.DirectionalLight('#ffe3f6', 2.2);
  moon.position.set(-.8, 1, .45);
  scene.add(moon, moon.target);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false; // the city never moves, so redraw only as the view does
  moon.castShadow = true;
  moon.shadow.mapSize.set(2048, 2048);
  moon.shadow.bias = -.0012;
  const camera = new T.PerspectiveCamera(42, 1, 5, 120000);

  // Ground layers share one plane: draw them in order and skip depth writes.
  [
    [flatGeometry(T, city.land), '#1d1c2b'], [flatGeometry(T, city.parks), '#1f3a35'],
    [roadGeometry(T, city.roads[2], 13), '#262438'], [roadGeometry(T, city.roads[1], 20), '#2b2840'], // pavements
    [roadGeometry(T, city.roads[2], 9), '#36344d'], [roadGeometry(T, city.roads[1], 15), '#48446a'],
    [roadGeometry(T, city.roads[0], 20), '#6d5f94'],
  ].forEach(([geo, color], i) => {
    const mesh = new T.Mesh(geo, new T.MeshBasicMaterial({ color, depthWrite: false, side: T.DoubleSide }));
    mesh.renderOrder = i - 10;
    scene.add(mesh);
  });
  const stone = new T.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  addWindows(stone);
  const solid = geo => {
    const mesh = new T.Mesh(geo, stone);
    mesh.castShadow = mesh.receiveShadow = true;
    scene.add(mesh);
    return mesh;
  };
  for (const block of city.blocks) solid(blockGeometry(T, block));
  const steel = new T.MeshLambertMaterial({ vertexColors: true, flatShading: true, side: T.DoubleSide });
  const bridges = bridgeGeometry(T, city.bridges);
  scene.add(new T.Mesh(bridges.solid, steel), new T.LineSegments(bridges.lines, new T.LineBasicMaterial({ color: '#b3a6e6', transparent: true, opacity: .6 })));

  // Catches building shadows on the ground.
  const shade = new T.Mesh(new T.PlaneGeometry(26000, 26000).rotateX(-Math.PI / 2), new T.ShadowMaterial({ color: '#05040c', opacity: .5, depthWrite: false }));
  shade.receiveShadow = true;
  shade.renderOrder = -2;
  scene.add(shade);

  // Close-up detail arrives after the map is usable. Without it the map still works.
  let cells = [], closeUp = [], pretty = true;
  const loadDetail = () => load('./nyc-detail.bin', readDetail).then(detail => {
    if (dead) return;
    cells = detail.blocks.map(block => {
      const p = block[block.length >> 1].ring[0];
      return { block, x: p[0], z: -p[1], mesh: null };
    });
    const crown = new T.IcosahedronGeometry(1, 0), trees = new T.InstancedMesh(crown, new T.MeshLambertMaterial({ color: '#4f8a6d', flatShading: true }), detail.trees.length);
    const m = new T.Matrix4();
    detail.trees.forEach(([x, y], i) => {
      const size = 2.4 + (i * 7919 % 100) / 55;
      trees.setMatrixAt(i, m.makeScale(size, size * 1.25, size).setPosition(x, size * 1.5, -y));
    });
    trees.castShadow = true;
    trees.frustumCulled = false;
    closeUp = [trees, streetNames(T, detail, Math.min(8, renderer.capabilities.getMaxAnisotropy()))];
    scene.add(...closeUp);
    draw();
  }).catch(err => console.warn('[venue map] close-up detail unavailable', err));

  // One light beam per venue, holding its marker clear of the rooftops.
  const beamGeo = new T.CylinderGeometry(1, 1, 1, 12, 1, true).translate(0, .5, 0);
  const beamMat = live => new T.MeshBasicMaterial({ color: live ? '#ff409c' : '#a9a6c4', transparent: true, opacity: live ? .8 : .4, depthWrite: false, fog: false });
  const beamMats = [beamMat(false), beamMat(true)];

  const controls = new MapControls(camera, canvas);
  Object.assign(controls, { enableDamping: !reducedMotion(), dampingFactor: .09, minDistance: MIN_DIST, maxPolarAngle: 1.36, zoomToCursor: true });

  let pins = [], flight = null, raf = 0, dead = false, width = 1, height = 1;
  const v3 = new T.Vector3();
  const draw = () => { if (!raf && !dead) raf = requestAnimationFrame(frame); };

  const listeners = new Set();
  const beamHeight = (venue, distance) => Math.max(45, distance * .055) * (1 + Math.min(venue.events.length, 12) * .07);

  function scaleBeams() {
    const distance = controls.getDistance(), thick = Math.max(1.6, distance * .0016);
    for (const pin of pins) {
      const tall = beamHeight(pin.venue, distance);
      pin.beam.scale.set(thick, tall, thick);
      pin.top.set(pin.x, tall, pin.z);
    }
  }

  // Show nearby small buildings, building the nearest missing ones a few per frame.
  function showDetail(distance) {
    const { x, z } = controls.target, reach = distance * 1.3 + 1300, wanted = [];
    for (const cell of cells) {
      const away = Math.hypot(cell.x - x, cell.z - z), show = distance < DETAIL_DIST && away < reach;
      if (cell.mesh) cell.mesh.visible = show;
      else if (show) wanted.push([away, cell]);
    }
    wanted.sort((a, b) => a[0] - b[0]);
    const stop = performance.now() + 7;
    let built = 0;
    while (built < wanted.length && (!built || performance.now() < stop)) {
      const cell = wanted[built++][1];
      cell.mesh = solid(blockGeometry(T, cell.block));
      cell.block = null;
    }
    for (const mesh of closeUp) mesh.visible = distance < CLOSE_DIST;
    return { built, more: built < wanted.length };
  }

  // Shadows cover the area around the view, redrawn once it has moved far enough.
  let shadowAt = null;
  function castShadows(distance, changed) {
    const on = pretty && distance < CLOSE_DIST, { x, z } = controls.target;
    shade.visible = on;
    moon.shadow.intensity = on ? 1 : 0;
    if (!on) { shadowAt = null; return; }
    const size = distance * 1.15 + 120;
    if (!changed && shadowAt && Math.hypot(x - shadowAt.x, z - shadowAt.z) < size * .15 && Math.abs(size / shadowAt.size - 1) < .2) return;
    shadowAt = { x, z, size };
    // Look further ahead than behind: the view covers more ground there.
    const a = controls.getAzimuthalAngle(), cx = x - Math.sin(a) * size * .3, cz = z - Math.cos(a) * size * .3;
    moon.target.position.set(cx, 0, cz);
    moon.position.set(cx - 1600, 2000, cz + 900);
    Object.assign(moon.shadow.camera, { left: -size, right: size, top: size, bottom: -size, near: 100, far: 6500 });
    moon.shadow.camera.updateProjectionMatrix();
    renderer.shadowMap.needsUpdate = true;
  }

  // Judge speed on back-to-back frames, ignoring those spent building the city.
  let previous = 0, slow = 0;
  function checkSpeed(now, busy) {
    const gap = now - previous;
    previous = now;
    if (!pretty || busy || gap > 400) return;
    slow = gap > SLOW_FRAME ? slow + 1 : Math.max(0, slow - 1);
    if (slow < 15) return;
    pretty = false;
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.25));
    renderer.setSize(width, height, false);
  }

  function frame(now) {
    raf = 0;
    if (flight) {
      flight.start ??= now;
      const t = Math.min(1, (now - flight.start) / flight.ms), e = t < .5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2;
      controls.target.lerpVectors(flight.from.target, flight.to.target, e);
      // Interpolate distance geometrically so that zoom speed looks even.
      setCamera(flight.from.distance * (flight.to.distance / flight.from.distance) ** e,
        flight.from.pitch + (flight.to.pitch - flight.from.pitch) * e, flight.from.bearing + flight.turn * e);
      if (t === 1) flight = null;
    }
    const moving = controls.update() || flight;
    // Keep the city in reach however far someone drags.
    const { target } = controls, x = clamp(target.x, -6500, 6200), z = clamp(target.z, -9400, 8900);
    camera.position.x += x - target.x; camera.position.z += z - target.z;
    target.set(x, 0, z);
    camera.updateMatrixWorld();
    const d = controls.getDistance();
    scene.fog.near = d * 1.3; scene.fog.far = d * 3.4 + 5000;
    const { built, more } = showDetail(d);
    checkSpeed(now, built);
    castShadows(d, built);
    scaleBeams();
    renderer.render(scene, camera);
    for (const fn of listeners) fn();
    if (moving || more) draw();
  }

  function setCamera(distance, pitch, bearing) {
    camera.position.setFromSphericalCoords(distance, pitch, bearing).add(controls.target);
    camera.lookAt(controls.target);
  }
  function fly(target, distance, { pitch = PITCH, bearing = BEARING, ms = 1100 } = {}) {
    const from = { target: controls.target.clone(), distance: controls.getDistance(), pitch: controls.getPolarAngle(), bearing: controls.getAzimuthalAngle() };
    const turn = Math.atan2(Math.sin(bearing - from.bearing), Math.cos(bearing - from.bearing)); // shortest way round
    const to = { target, distance: clamp(distance, MIN_DIST, controls.maxDistance), pitch };
    flight = { from, to, turn, ms: ms && !reducedMotion() ? ms : 1 };
    draw();
  }
  const hold = () => ({ pitch: controls.getPolarAngle(), bearing: controls.getAzimuthalAngle() });
  const zoom = factor => fly(controls.target.clone(), controls.getDistance() * factor, { ...hold(), ms: 280 });
  const turn = angle => fly(controls.target.clone(), controls.getDistance(), { pitch: controls.getPolarAngle(), bearing: controls.getAzimuthalAngle() + angle, ms: 350 });

  function fit(list, ms) {
    if (!list.length) return;
    // Project the pins through a trial camera, then correct zoom and centre until they
    // fill the frame, leaving room for the venue names either side.
    const trial = camera.clone(), at = new T.Vector3(), p = new T.Vector3();
    const inset = Math.min(115, width * .29), free = { l: inset, r: width - inset, t: 70, b: height - 70 }, unit = 2 * Math.tan(camera.fov * Math.PI / 360) / height;
    let distance = 9000;
    at.set(list.reduce((n, q) => n + q.x, 0) / list.length, 0, list.reduce((n, q) => n + q.z, 0) / list.length);
    for (let i = 0; i < 24; i++) {
      trial.position.setFromSphericalCoords(distance, PITCH, BEARING).add(at);
      trial.lookAt(at); trial.updateMatrixWorld();
      const xs = [], ys = [];
      for (const q of list) for (const y of [0, beamHeight(q.venue, distance)]) {
        p.set(q.x, y, q.z).project(trial);
        xs.push((p.x + 1) / 2 * width); ys.push((1 - p.y) / 2 * height);
      }
      const l = Math.min(...xs), r = Math.max(...xs), t = Math.min(...ys), b = Math.max(...ys);
      const right = ((l + r) - (free.l + free.r)) / 2 * unit * distance, down = ((t + b) - (free.t + free.b)) / 2 * unit * distance / Math.cos(PITCH);
      at.x += (right * Math.cos(BEARING) + down * Math.sin(BEARING)) * .7;
      at.z += (down * Math.cos(BEARING) - right * Math.sin(BEARING)) * .7;
      distance = clamp(distance * Math.max((r - l) / (free.r - free.l), (b - t) / (free.b - free.t)) ** .7, 480, controls.maxDistance);
    }
    fly(at, distance, { ms });
  }

  const buttons = document.createElement('div');
  buttons.className = 'cm-buttons';
  for (const [text, label, act] of [
    ['+', 'Zoom in', () => zoom(.55)], ['−', 'Zoom out', () => zoom(1.8)],
    ['↻', 'Turn the map', () => turn(Math.PI / 4)], ['⌂', 'Show all venues', () => { onClose(); fit(pins, 1100); }],
  ]) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = text; b.title = label; b.setAttribute('aria-label', label); b.onclick = act;
    buttons.append(b);
  }
  const credit = document.createElement('div');
  credit.className = 'cm-credit';
  credit.innerHTML = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>, <a href="https://docs.overturemaps.org/attribution/" target="_blank" rel="noopener">Overture Maps</a>';
  host.append(buttons, credit);

  // A tap on empty map closes the card; a drag does not.
  let press = null;
  canvas.addEventListener('pointerdown', e => { press = e.isPrimary ? [e.clientX, e.clientY] : null; });
  canvas.addEventListener('pointerup', e => { if (press && Math.hypot(e.clientX - press[0], e.clientY - press[1]) < 6) onClose(); press = null; });
  canvas.addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const pan = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (pan) {
      const a = controls.getAzimuthalAngle(), step = controls.getDistance() * .18, [x, z] = pan;
      const to = controls.target.clone();
      to.x += (x * Math.cos(a) + z * Math.sin(a)) * step; to.z += (z * Math.cos(a) - x * Math.sin(a)) * step;
      fly(to, controls.getDistance(), { ...hold(), ms: 200 });
    } else if (e.key === '+' || e.key === '=') zoom(.7);
    else if (e.key === '-') zoom(1.4);
    else if (e.key === 'q' || e.key === 'e') turn(e.key === 'q' ? -.4 : .4);
    else return;
    e.preventDefault();
  });
  controls.addEventListener('start', () => { flight = null; });
  canvas.addEventListener('wheel', () => { flight = null; }, { passive: true });
  controls.addEventListener('change', draw);
  const lost = e => { e.preventDefault(); if (!dead) onLost?.(); };
  canvas.addEventListener('webglcontextlost', lost);

  const resize = () => {
    width = host.clientWidth || 1; height = host.clientHeight || 1;
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, pretty ? 2 : 1.25));
    renderer.setSize(width, height, false);
    camera.aspect = width / height; camera.updateProjectionMatrix();
    controls.maxDistance = camera.aspect < .8 ? MAX_DIST_NARROW : MAX_DIST;
    draw();
  };
  const watch = new ResizeObserver(resize);
  watch.observe(host);
  resize();
  setCamera(MAX_DIST * .8, PITCH, BEARING);
  requestAnimationFrame(loadDetail);

  const clearPins = () => { for (const p of pins) scene.remove(p.beam); pins = []; };

  return {
    setVenues(venues, { fit: refit = false } = {}) {
      const first = !pins.length;
      clearPins();
      pins = venues.map(venue => {
        const [x, z] = place(venue);
        const beam = new T.Mesh(beamGeo, beamMats[+!!venue.events.length]);
        beam.position.set(x, 0, z); beam.renderOrder = 5; scene.add(beam);
        return { venue, x, z, beam, top: new T.Vector3(x, 0, z) };
      });
      if (first || refit) fit(pins, first ? 0 : 1100);
      draw();
    },
    // The venue's marker in host pixels; off-screen venues land outside the host.
    project(venue) {
      const pin = pins.find(p => p.venue.name === venue.name);
      if (!pin) return { x: -1, y: -1 };
      v3.copy(pin.top).project(camera);
      return v3.z < 1 ? { x: (v3.x + 1) / 2 * width, y: (1 - v3.y) / 2 * height } : { x: -1, y: -1 };
    },
    showAll() { fit(pins, 1100); },
    // Map-style events. Every redraw reports to every listener, whatever the type.
    on(type, fn) { listeners.add(fn); },
    off(type, fn) { listeners.delete(fn); },
    focus(venue) {
      const [x, z] = place(venue), distance = 620;
      // Aim nearer the viewer than the venue, which lifts it clear of the event card.
      const lift = distance * .24;
      fly(new T.Vector3(x + Math.sin(BEARING) * lift, 0, z + Math.cos(BEARING) * lift), distance, { pitch: .98 });
    },
    destroy() {
      dead = true;
      cancelAnimationFrame(raf);
      watch.disconnect(); controls.dispose(); clearPins();
      scene.traverse(o => { o.geometry?.dispose(); o.material?.map?.dispose(); o.material?.dispose(); if (o.isInstancedMesh) o.dispose(); });
      moon.dispose();
      beamGeo.dispose(); beamMats.forEach(m => m.dispose());
      renderer.dispose(); renderer.forceContextLoss();
      host.replaceChildren();
    },
  };
}
