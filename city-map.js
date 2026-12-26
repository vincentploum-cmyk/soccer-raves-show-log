// Interactive 3D venue map, drawn with three.js. three.js and the city model are
// only downloaded when the map is opened.
//
// nyc-city.bin holds real NYC geometry from Overture Maps (release 2026-12-16):
// land, parks, roads, and ~27,700 building footprints with heights. It keeps every
// building near a venue, and only the tall or large ones elsewhere. The file is a
// stream of varints; points are half-metre deltas from ORIGIN (see readCity).

const ORIGIN = { lng: -73.963, lat: 40.715 };
const KX = 111320 * Math.cos(ORIGIN.lat * Math.PI / 180), KY = 110950;
const MIN_DIST = 250, MAX_DIST = 26000;
const PITCH = 0.88, BEARING = 0.36; // radians: tilt from straight down, camera swing east of south
const SPLIT_DIST = 900; // closer than this, venues are never grouped
const AREAS = [
  ['Manhattan', 40.7615, -73.9790], ['Lower East Side', 40.7165, -73.9850], ['Chelsea', 40.7455, -74.0010],
  ['Williamsburg', 40.7135, -73.9570], ['East Williamsburg', 40.7125, -73.9405], ['Bushwick', 40.6950, -73.9180],
  ['Greenpoint', 40.7300, -73.9515], ['Gowanus', 40.6735, -73.9900], ['Sunset Park', 40.6470, -74.0090],
  ['Bed-Stuy', 40.6870, -73.9420], ['East River', 40.7215, -73.9690], ['Hudson River', 40.7560, -74.0150],
];

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const place = v => [(v.lng - ORIGIN.lng) * KX, -(v.lat - ORIGIN.lat) * KY]; // → world x, z

function readCity(buffer) {
  const bytes = new Uint8Array(buffer);
  let at = 0, x = 0, y = 0;
  const uint = () => {
    let n = 0, shift = 0, b;
    do { b = bytes[at++]; n |= (b & 127) << shift; shift += 7; } while (b & 128);
    return n;
  };
  const int = () => { const n = uint(); return n & 1 ? -(n + 1) / 2 : n / 2; };
  const list = read => Array.from({ length: uint() }, read);
  const line = () => list(() => { x += int(); y += int(); return [x / 2, y / 2]; });
  const polygons = () => list(() => list(line)); // [outer ring, ...holes]
  const city = {
    land: polygons(), parks: polygons(),
    roads: [list(line), list(line), list(line)], // highways, avenues, streets
    blocks: list(() => list(() => ({ height: uint() / 2, ring: line() }))),
  };
  if (at !== bytes.length) throw new Error('City model is incomplete');
  return city;
}

let cityData;
function loadCity() {
  cityData ||= fetch(new URL('./nyc-city.bin', import.meta.url)).then(r => {
    if (!r.ok) throw new Error('City model: HTTP ' + r.status);
    return r.arrayBuffer();
  }).then(readCity).catch(err => { cityData = null; throw err; });
  return cityData;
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
  for (const { height, ring } of buildings) {
    const n = ring.length, base = pos.length / 3;
    const hi = Math.max(1, stops.findIndex(s => s[0] >= height)), [a, from] = stops[hi - 1], [b, to] = stops[hi];
    c.lerpColors(from, to, (height - a) / (b - a));
    // Walls darken towards the street, which separates neighbouring buildings.
    for (const [y, shade] of [[0, .38], [height, 1]]) for (const [px, py] of ring) {
      pos.push(px, y, -py); color.push(c.r * shade, c.g * shade, c.b * shade);
    }
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      index.push(base + i, base + j, base + n + j, base + i, base + n + j, base + n + i);
    }
    for (const f of T.ShapeUtils.triangulateShape(ring.map(p => new T.Vector2(p[0], p[1])), []))
      index.push(base + n + f[0], base + n + f[1], base + n + f[2]);
  }
  return geometry(T, pos, index, color);
}

// Lit windows, drawn in the shader and faded out before they get small enough to shimmer.
function addWindows(material) {
  material.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCity;')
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
          totalEmissiveRadiance += vec3(1., .72, .42) * on * pane * fade * .75;
        }`);
  };
}

/**
 * Mount the map in `host`. `onOpen(venue)` and `onClose()` report taps on a venue
 * and on empty map. `onLost()` is called if the browser drops the WebGL context.
 * Returns { setVenues(venues, { fit }), select(name), focus(venue), destroy() }.
 */
export async function createCityMap(host, { onOpen, onClose, onLost, reducedMotion = () => false }) {
  const [T, { MapControls }, city] = await Promise.all([
    import('three'), import('three/addons/controls/MapControls.js'), loadCity(),
  ]);

  const renderer = new T.WebGLRenderer({ antialias: true });
  const canvas = renderer.domElement;
  canvas.className = 'cm-canvas';
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'application');
  canvas.setAttribute('aria-label', '3D map of New York City. Arrow keys move, plus and minus zoom, Q and E turn. Every venue is also in the list.');
  const overlay = document.createElement('div');
  overlay.className = 'cm-overlay';
  host.append(canvas, overlay);

  const scene = new T.Scene();
  scene.background = new T.Color('#101a30');
  scene.fog = new T.Fog('#101a30', 1, 2);
  scene.add(new T.HemisphereLight('#cfc6ff', '#3a2b52', 2.1));
  const moon = new T.DirectionalLight('#ffe3f6', 2.2);
  moon.position.set(-.8, 1, .45);
  scene.add(moon);
  const camera = new T.PerspectiveCamera(42, 1, 5, 80000);

  // Ground layers share one plane: draw them in order and skip depth writes.
  [
    [flatGeometry(T, city.land), '#1d1c2b'], [flatGeometry(T, city.parks), '#1f3a35'],
    [roadGeometry(T, city.roads[2], 7), '#34324a'], [roadGeometry(T, city.roads[1], 14), '#48446a'],
    [roadGeometry(T, city.roads[0], 20), '#6d5f94'],
  ].forEach(([geo, color], i) => {
    const mesh = new T.Mesh(geo, new T.MeshBasicMaterial({ color, depthWrite: false, side: T.DoubleSide }));
    mesh.renderOrder = i - 10;
    scene.add(mesh);
  });
  const stone = new T.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  addWindows(stone);
  for (const block of city.blocks) scene.add(new T.Mesh(blockGeometry(T, block), stone));

  // One light beam per venue, holding its marker clear of the rooftops.
  const beamGeo = new T.CylinderGeometry(1, 1, 1, 12, 1, true).translate(0, .5, 0);
  const beamMat = live => new T.MeshBasicMaterial({ color: live ? '#ff409c' : '#a9a6c4', transparent: true, opacity: live ? .8 : .4, depthWrite: false, fog: false });
  const beamMats = [beamMat(false), beamMat(true)];

  const controls = new MapControls(camera, canvas);
  Object.assign(controls, { enableDamping: !reducedMotion(), dampingFactor: .09, minDistance: MIN_DIST, maxDistance: MAX_DIST, maxPolarAngle: 1.36, zoomToCursor: true });

  let pins = [], selected = null, flight = null, raf = 0, dead = false, width = 1, height = 1;
  const v3 = new T.Vector3();
  const draw = () => { if (!raf && !dead) raf = requestAnimationFrame(frame); };

  const areaLabels = AREAS.map(([name, lat, lng]) => {
    const el = document.createElement('span');
    el.className = 'cm-area' + (/River/.test(name) ? ' cm-water' : '');
    el.textContent = name;
    overlay.append(el);
    const [x, z] = place({ lat, lng });
    return { el, at: new T.Vector3(x, 0, z) };
  });

  const toScreen = at => {
    v3.copy(at).project(camera);
    return { x: (v3.x + 1) / 2 * width, y: (1 - v3.y) / 2 * height, on: v3.z < 1 && Math.abs(v3.x) < 1.1 && Math.abs(v3.y) < 1.1 };
  };
  const move = (el, p) => { el.style.transform = `translate(${p.x.toFixed(1)}px,${p.y.toFixed(1)}px)`; };

  const beamHeight = (venue, distance) => Math.max(45, distance * .055) * (1 + Math.min(venue.events.length, 12) * .07);

  function layoutPins() {
    const distance = controls.getDistance(), groups = [];
    // The chosen venue goes first, so it leads its group and keeps its label.
    for (const pin of [...pins].sort((a, b) => (b.venue.name === selected) - (a.venue.name === selected))) {
      const tall = beamHeight(pin.venue, distance);
      const thick = Math.max(1.6, distance * .0016);
      pin.beam.scale.set(thick, tall, thick);
      pin.top.set(pin.x, tall, pin.z);
      pin.screen = toScreen(pin.top);
      const near = distance > SPLIT_DIST && groups.find(g => Math.hypot(g.x - pin.screen.x, g.y - pin.screen.y) < 38);
      if (near) { near.pins.push(pin); continue; }
      // Next-door venues never separate by zooming, so set their markers side by side.
      while (distance <= SPLIT_DIST && groups.some(g => Math.abs(g.x - pin.screen.x) < 28 && Math.abs(g.y - pin.screen.y) < 28)) pin.screen.x += 30;
      groups.push({ ...pin.screen, pins: [pin] });
    }
    const shown = new Set(), boxes = groups.map(g => [g.x - 20, g.y - 20, g.x + 20, g.y + 20]);
    const free = b => !boxes.some(o => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]);
    for (const { pins: members, ...p } of groups) {
      const lead = members[0], { el, badge, label, venue } = lead, many = members.length > 1;
      shown.add(lead);
      lead.members = members;
      el.hidden = !p.on;
      move(el, p);
      el.classList.toggle('cm-group', many);
      el.classList.toggle('cm-live', members.some(m => m.venue.events.length));
      badge.textContent = many ? members.length : venue.events.length || '';
      const text = many ? `${members.length} venues. Zoom in` : `${venue.name}, ${venue.events.length} events`;
      if (el.title !== text) { el.title = text; el.setAttribute('aria-label', text); }
      // Names appear once zoomed in, wherever they do not cover something else.
      const half = venue.name.length * 3.9 + 10, box = [p.x - half, p.y - 46, p.x + half, p.y - 20];
      const chosen = venue.name === selected && !many;
      el.classList.toggle('cm-chosen', chosen);
      label.hidden = !chosen && (many || distance > 9000 || !free(box));
      if (!label.hidden) boxes.push(box);
    }
    for (const pin of pins) if (!shown.has(pin)) pin.el.hidden = true;
    for (const { el, at } of areaLabels) {
      const p = toScreen(at), half = el.textContent.length * 4 + 8;
      const box = [p.x - half, p.y - 10, p.x + half, p.y + 10];
      el.hidden = !p.on || distance < 1500 || !free(box);
      if (!el.hidden) { boxes.push(box); move(el, p); }
    }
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
    layoutPins();
    renderer.render(scene, camera);
    if (moving) draw();
  }

  function setCamera(distance, pitch, bearing) {
    camera.position.setFromSphericalCoords(distance, pitch, bearing).add(controls.target);
    camera.lookAt(controls.target);
  }
  function fly(target, distance, { pitch = PITCH, bearing = BEARING, ms = 1100 } = {}) {
    const from = { target: controls.target.clone(), distance: controls.getDistance(), pitch: controls.getPolarAngle(), bearing: controls.getAzimuthalAngle() };
    const turn = Math.atan2(Math.sin(bearing - from.bearing), Math.cos(bearing - from.bearing)); // shortest way round
    const to = { target, distance: clamp(distance, MIN_DIST, MAX_DIST), pitch };
    flight = { from, to, turn, ms: ms && !reducedMotion() ? ms : 1 };
    draw();
  }
  const hold = () => ({ pitch: controls.getPolarAngle(), bearing: controls.getAzimuthalAngle() });
  const zoom = factor => fly(controls.target.clone(), controls.getDistance() * factor, { ...hold(), ms: 280 });
  const turn = angle => fly(controls.target.clone(), controls.getDistance(), { pitch: controls.getPolarAngle(), bearing: controls.getAzimuthalAngle() + angle, ms: 350 });

  function fit(list, ms) {
    if (!list.length) return;
    // Project the pins through a trial camera, then correct zoom and centre until they
    // fill the frame, clear of the buttons, labels and credit.
    const trial = camera.clone(), at = new T.Vector3(), p = new T.Vector3();
    const free = { l: 36, r: width - 78, t: 62, b: height - 48 }, unit = 2 * Math.tan(camera.fov * Math.PI / 360) / height;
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
      distance = clamp(distance * Math.max((r - l) / (free.r - free.l), (b - t) / (free.b - free.t)) ** .7, 480, MAX_DIST);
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
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
    renderer.setSize(width, height, false);
    camera.aspect = width / height; camera.updateProjectionMatrix();
    draw();
  };
  const watch = new ResizeObserver(resize);
  watch.observe(host);
  resize();
  setCamera(MAX_DIST * .8, PITCH, BEARING);

  const clearPins = () => { for (const p of pins) { p.el.remove(); scene.remove(p.beam); } pins = []; };

  return {
    setVenues(venues, { fit: refit = false } = {}) {
      const first = !pins.length;
      clearPins();
      pins = venues.map(venue => {
        const [x, z] = place(venue);
        const el = document.createElement('button'), badge = document.createElement('b'), label = document.createElement('span');
        el.type = 'button'; el.className = 'cm-pin'; label.textContent = venue.name;
        el.append(badge, label); overlay.append(el);
        const beam = new T.Mesh(beamGeo, beamMats[+!!venue.events.length]);
        beam.position.set(x, 0, z); beam.renderOrder = 5; scene.add(beam);
        const pin = { venue, x, z, el, badge, label, beam, top: new T.Vector3(), members: [] };
        el.onclick = () => {
          if (pin.members.length < 2) return onOpen(venue);
          onClose();
          fit(pin.members, 900);
        };
        return pin;
      });
      if (first || refit) fit(pins, first ? 0 : 1100);
      draw();
    },
    select(name) { selected = name; draw(); },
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
      scene.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); });
      beamGeo.dispose(); beamMats.forEach(m => m.dispose());
      renderer.dispose(); renderer.forceContextLoss();
      host.replaceChildren();
    },
  };
}
