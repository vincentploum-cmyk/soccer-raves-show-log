// Interactive 3D venue map, drawn with three.js. three.js and the city model are
// only downloaded when the map is opened.
//
// Two files hold real NYC geometry from Overture Maps (release 2026-12-16):
//   nyc-city.bin    land, parks, roads, bridges, and the tall or large buildings
//   nyc-detail.bin  smaller buildings (all of them near venues), trees, street names
// The second loads after the map is on screen, and its buildings are uploaded as the
// camera nears them. city-model.js decodes both in a worker. Both are streams of varints; points are half-metre deltas from
// ORIGIN (see reader). Bridge towers and cables are modelled from the known spans.

const ORIGIN = { lng: -73.963, lat: 40.715 };
const KX = 111320 * Math.cos(ORIGIN.lat * Math.PI / 180), KY = 110950;
const MIN_DIST = 160, MAX_DIST = 26000, MAX_DIST_NARROW = 48000; // metres; tall phone frames need more room
const PITCH = 0.88, BEARING = 0.36; // radians: tilt from straight down, camera swing east of south
const DETAIL_DIST = 5000, CLOSE_DIST = 2600; // small buildings; trees, street names and shadows
const SLOW_FRAME = 38; // ms between frames before quality steps down (30 fps power saving is fine)
// Best first. A device that cannot keep up moves down a step, and starts there next time.
const QUALITY = [
  { sharpness: 1.5, shadows: true, detail: 1 },
  { sharpness: 1, shadows: false, detail: .7 },
  { sharpness: .7, shadows: false, detail: 0 },
];
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const place = v => [(v.lng - ORIGIN.lng) * KX, -(v.lat - ORIGIN.lat) * KY]; // → world x, z

// Runs city-model.js in a worker, or here if the worker cannot start.
function cityBuilder() {
  const waiting = {};
  let worker = null;
  const started = new Promise(resolve => {
    const local = () => { worker?.terminate(); worker = null; resolve(); };
    try {
      worker = new Worker(new URL('./city-worker.js', import.meta.url), { type: 'module' });
      const late = setTimeout(local, 6000);
      worker.onerror = () => { clearTimeout(late); local(); };
      worker.onmessage = ({ data }) => {
        if (data.part === 'ready') { clearTimeout(late); return resolve(); }
        const { ok, fail } = waiting[data.part];
        if (data.error) fail(new Error(data.error)); else ok(data.result);
      };
    } catch { local(); }
  });
  return {
    async build(part) {
      await started;
      if (!worker) { const m = await import('./city-model.js'); return part === 'city' ? m.buildCity() : m.buildDetail(); }
      return new Promise((ok, fail) => { waiting[part] = { ok, fail }; worker.postMessage(part); });
    },
    stop() { worker?.terminate(); },
  };
}

function geometry(T, { pos, index, color, center, radius }) {
  const g = new T.BufferGeometry(), small = pos instanceof Int16Array;
  g.setAttribute('position', new T.BufferAttribute(pos, small ? 4 : 3));
  if (color) g.setAttribute('color', small ? new T.BufferAttribute(color, 4, true) : new T.BufferAttribute(color, 3));
  g.setIndex(new T.BufferAttribute(index, 1));
  if (center) g.boundingSphere = new T.Sphere(new T.Vector3(...center), radius);
  return g;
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
  const geo = geometry(T, { pos: new Float32Array(pos), index: new Uint32Array(index) });
  geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  const map = new T.CanvasTexture(canvas);
  map.anisotropy = anisotropy;
  const mesh = new T.Mesh(geo, new T.MeshBasicMaterial({ map, color: '#d9cff5', transparent: true, depthWrite: false, side: T.DoubleSide }));
  mesh.renderOrder = -3;
  return mesh;
}

// Four shadow lookups per pixel in place of three.js's seventeen.
function softShadows(T, shader) {
  shader.fragmentShader = shader.fragmentShader.replace('#include <shadowmap_pars_fragment>', T.ShaderChunk.shadowmap_pars_fragment.replace(
    /shadow = texture2DCompare\( shadowMap, shadowCoord\.xy, shadowCoord\.z \);/, `
      vec2 texel = shadowRadius / shadowMapSize;
      shadow = .25 * (texture2DCompare(shadowMap, shadowCoord.xy + texel * vec2(-.35, -.85), shadowCoord.z)
        + texture2DCompare(shadowMap, shadowCoord.xy + texel * vec2(.85, -.35), shadowCoord.z)
        + texture2DCompare(shadowMap, shadowCoord.xy + texel * vec2(.35, .85), shadowCoord.z)
        + texture2DCompare(shadowMap, shadowCoord.xy + texel * vec2(-.85, .35), shadowCoord.z));`));
}

// Windows, some of them lit, drawn in the shader and faded out before they get small enough to shimmer.
function addWindows(T, material, { lit = false, windows = true } = {}) {
  material.onBeforeCompile = shader => {
    if (!lit) softShadows(T, shader);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCity;')
      // The model carries no normals. Shadow lookups only need a valid one.
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0., 1., 0.);')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCity = position * .5;');
    // `lit`: work out the scene's fixed lights here, far cheaper than three.js lighting.
    if (lit) shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
        vec3 facing = normalize(cross(dFdx(vCity), dFdy(vCity)));
        vec3 light = mix(vec3(.0423, .0242, .0844), vec3(.6240, .5647, 1.), facing.y * .5 + .5) * 2.1
          + vec3(1., .7682, .9216) * 2.2 * max(0., dot(facing, normalize(vec3(-.8, 1., .45))));
        outgoingLight = outgoingLight * light * .3183 + cityGlow;
        #include <opaque_fragment>`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCity;')
      .replace('#include <color_fragment>', 'vec3 cityGlow = vec3(0.);\ndiffuseColor.rgb *= vColor.rgb * vColor.rgb * vColor.a;')
      .replace(lit ? '#include <specularmap_fragment>' : '#include <emissivemap_fragment>', !windows ? '' : `
        vec3 face = normalize(cross(dFdx(vCity), dFdy(vCity)));
        // Skip roofs, and walls too far away for windows to show.
        if (abs(face.y) < .5 && gl_FragCoord.w > 1. / 5000.) {
          vec2 wall = vec2(dot(vCity.xz, normalize(vec2(-face.z, face.x))) / 3.2, vCity.y / 3.4);
          vec2 cell = floor(wall), f = fract(wall);
          float on = step(.74, fract(sin(dot(cell + floor(vCity.xz / 40.), vec2(12.9898, 78.233))) * 43758.5453));
          float pane = step(.22, f.x) * step(f.x, .78) * step(.25, f.y) * step(f.y, .75);
          float fade = 1. - smoothstep(.15, .5, max(fwidth(wall.x), fwidth(wall.y)));
          diffuseColor.rgb *= 1. - .3 * pane * fade * (1. - on);
          cityGlow = vec3(1., .72, .42) * on * pane * fade * .75;
        }
        ${lit ? '' : 'totalEmissiveRadiance += cityGlow;'}`);
  };
  // Tells three.js that these variants are different shaders.
  material.customProgramCacheKey = () => `city${+lit}${+windows}`;
  return material;
}

/**
 * Mount the map in `host`. It draws the city and a beam per venue; the page places
 * the clickable names using `project`. `onClose()` reports a tap on the map, and
 * `onLost()` that the browser dropped the WebGL context.
 * Returns { setVenues(venues, { fit }), project(venue), focus(venue), showAll(),
 *   fitVenues(venues), on, off, destroy() }.
 */
export async function createCityMap(host, { onClose, onLost, reducedMotion = () => false }) {
  const builder = cityBuilder();
  const [T, { MapControls }, city] = await Promise.all([
    import('three'), import('three/addons/controls/MapControls.js'), builder.build('city'),
  ]).catch(err => { builder.stop(); throw err; });

  let level = 0;
  try { level = clamp(+sessionStorage.getItem('cityQuality') || 0, 0, QUALITY.length - 1); } catch {}
  const sharpness = () => Math.min(devicePixelRatio || 1, QUALITY[level].sharpness);
  let renderer;
  try {
    renderer = new T.WebGLRenderer({ antialias: level < 2, powerPreference: 'high-performance' });
  } catch (err) { builder.stop(); throw err; }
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
  renderer.shadowMap.type = T.BasicShadowMap; // one lookup, widened to four by softShadows
  renderer.shadowMap.autoUpdate = false; // the city never moves, so redraw only as the view does
  const shadowSize = matchMedia('(pointer: coarse)').matches ? 1024 : 2048;
  moon.shadow.mapSize.set(shadowSize, shadowSize);
  moon.shadow.bias = -.0012;
  const camera = new T.PerspectiveCamera(42, 1, 5, 120000);

  // Ground layers share one plane: draw them in order and skip depth writes. They follow
  // the buildings (order 0), so ground hidden behind a building costs nothing.
  const pavements = [];
  city.ground.forEach(([shape, color, closeOnly], i) => {
    const mesh = new T.Mesh(geometry(T, shape), new T.MeshBasicMaterial({ color, depthWrite: false, side: T.DoubleSide }));
    mesh.renderOrder = i + 1;
    if (closeOnly) pavements.push(mesh);
    scene.add(mesh);
  });
  // Three finishes: full lighting with shadows, the cheap version, and distant boxes.
  const stone = addWindows(T, new T.MeshLambertMaterial({ vertexColors: true, flatShading: true }));
  const quickStone = addWindows(T, new T.MeshBasicMaterial({ vertexColors: true }), { lit: true });
  const farStone = addWindows(T, new T.MeshBasicMaterial({ vertexColors: true }), { lit: true, windows: false });
  const solid = (shape, material = quickStone) => {
    const mesh = new T.Mesh(geometry(T, shape), material);
    mesh.scale.setScalar(.5); // stored in half metres
    mesh.updateMatrixWorld();
    mesh.matrixAutoUpdate = false;
    scene.add(mesh);
    return mesh;
  };
  const blocks = city.blocks.map(shape => ({
    x: shape.center[0] / 2, z: shape.center[2] / 2, radius: shape.radius / 2, near: solid(shape), far: solid(shape.far, farStone),
  }));
  // Pick full or boxed buildings per block, and the finish for the full ones.
  function dressBlocks(shadows) {
    const { x, y, z } = camera.position;
    for (const b of blocks) {
      const close = Math.hypot(b.x - x, y, b.z - z) - b.radius < (level ? 1500 : 2800);
      b.near.visible = close; b.far.visible = !close;
    }
    const finish = shadows ? stone : quickStone;
    for (const { near: mesh } of blocks) finishMesh(mesh, finish, shadows);
    for (const { mesh } of cells) if (mesh) finishMesh(mesh, finish, shadows);
  }
  function finishMesh(mesh, material, shadows) { mesh.material = material; mesh.castShadow = mesh.receiveShadow = shadows; }
  const steel = new T.MeshLambertMaterial({ vertexColors: true, flatShading: true, side: T.DoubleSide });
  const cables = new T.BufferGeometry().setAttribute('position', new T.BufferAttribute(city.bridges.lines, 3));
  scene.add(new T.Mesh(geometry(T, city.bridges.solid), steel), new T.LineSegments(cables, new T.LineBasicMaterial({ color: '#b3a6e6', transparent: true, opacity: .6 })));

  // Catches building shadows on the ground.
  const shade = new T.Mesh(new T.PlaneGeometry(26000, 26000).rotateX(-Math.PI / 2), new T.ShadowMaterial({ color: '#05040c', opacity: .5, depthWrite: false }));
  shade.material.onBeforeCompile = shader => softShadows(T, shader);
  shade.receiveShadow = true;
  shade.renderOrder = -2;
  scene.add(shade);

  // Close-up detail arrives after the map is usable. Without it the map still works.
  let cells = [], closeUp = [];
  const loadDetail = () => builder.build('detail').then(detail => {
    if (dead) return;
    cells = detail.blocks.map(shape => ({ shape, x: shape.center[0] / 2, z: shape.center[2] / 2, mesh: null }));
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
  }).catch(err => console.warn('[venue map] close-up detail unavailable', err)).finally(builder.stop);

  // One light beam per venue, holding its marker clear of the rooftops.
  const beamGeo = new T.CylinderGeometry(1, 1, 1, 12, 1, true).translate(0, .5, 0);
  let beams = null;
  const controls = new MapControls(camera, canvas);
  Object.assign(controls, { enableDamping: !reducedMotion(), dampingFactor: .09, minDistance: MIN_DIST, maxPolarAngle: 1.36, zoomToCursor: true });

  let pins = [], flight = null, raf = 0, dead = false, width = 1, height = 1;
  const v3 = new T.Vector3();
  const draw = () => { if (!raf && !dead) raf = requestAnimationFrame(frame); };

  const listeners = new Set();
  const beamHeight = (venue, distance) => Math.max(45, distance * .055) * (1 + Math.min(venue.events.length, 12) * .07);

  function scaleBeams() {
    const distance = controls.getDistance(), thick = Math.max(1.6, distance * .0016);
    const m = new T.Matrix4();
    pins.forEach((pin, i) => {
      const tall = beamHeight(pin.venue, distance);
      beams.setMatrixAt(i, m.makeScale(thick, tall, thick).setPosition(pin.x, 0, pin.z));
      pin.top.set(pin.x, tall, pin.z);
    });
    if (beams) beams.instanceMatrix.needsUpdate = true;
  }

  // Show nearby small buildings, uploading a couple of missing blocks per frame.
  function showDetail(distance) {
    const { x, z } = controls.target, reach = (distance * 1.1 + 1000) * QUALITY[level].detail, wanted = [];
    for (const cell of cells) {
      const away = Math.hypot(cell.x - x, cell.z - z), show = distance < DETAIL_DIST && away < reach;
      if (cell.mesh) cell.mesh.visible = show;
      else if (show) wanted.push([away, cell]);
    }
    wanted.sort((a, b) => a[0] - b[0]);
    const now = wanted.slice(0, 2);
    for (const [, cell] of now) { cell.mesh = solid(cell.shape); cell.shape = null; }
    for (const mesh of closeUp) mesh.visible = distance < CLOSE_DIST && (mesh !== closeUp[0] || level < 2); // trees go first
    return { built: now.length, more: wanted.length > now.length };
  }

  // Shadows cover the area around the view, redrawn once it has moved far enough.
  let shadowAt = null;
  function castShadows(distance, changed, moving) {
    const on = QUALITY[level].shadows && distance < CLOSE_DIST, { x, z } = controls.target;
    shade.visible = on;
    moon.castShadow = on; // off removes the shadow lookups from the shader, not just the shadows
    if (!on) { shadowAt = null; return; }
    const size = distance * 1.15 + 120;
    const drift = shadowAt ? Math.max(Math.hypot(x - shadowAt.x, z - shadowAt.z) / size, Math.abs(size / shadowAt.size - 1)) : Infinity;
    // Redrawing is dear, so mostly wait until the map comes to rest.
    if (moving ? drift < .4 : !changed && !shadowAt.stale && drift < .02) { if (changed) shadowAt.stale = true; return; }
    shadowAt = { x, z, size };
    // Look further ahead than behind: the view covers more ground there.
    const a = controls.getAzimuthalAngle(), cx = x - Math.sin(a) * size * .3, cz = z - Math.cos(a) * size * .3;
    moon.target.position.set(cx, 0, cz);
    moon.position.set(cx - 1600, 2000, cz + 900);
    Object.assign(moon.shadow.camera, { left: -size, right: size, top: size, bottom: -size, near: 100, far: 6500 });
    moon.shadow.camera.updateProjectionMatrix();
    renderer.shadowMap.needsUpdate = true;
  }

  // Judge speed on back-to-back frames only, ignoring those that upload buildings.
  let previous = 0, slow = 0;
  function checkSpeed(now, busy) {
    const gap = now - previous;
    if (!previous || busy || level === QUALITY.length - 1) return;
    slow = gap > SLOW_FRAME ? slow + (gap > 90 ? 3 : 1) : Math.max(0, slow - 1);
    if (slow < 10) return;
    slow = 0;
    level++;
    try { sessionStorage.setItem('cityQuality', level); } catch {}
    renderer.setPixelRatio(sharpness());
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
    scene.fog.near = d * 1.2; scene.fog.far = d * 3 + 3500;
    camera.far = scene.fog.far * 1.05; // nothing shows beyond the fog, so do not draw it
    camera.updateProjectionMatrix();
    const { built, more } = showDetail(d);
    for (const mesh of pavements) mesh.visible = d < CLOSE_DIST;
    dressBlocks(QUALITY[level].shadows && d < CLOSE_DIST);
    checkSpeed(now, built);
    castShadows(d, built, !!moving);
    scaleBeams();
    renderer.render(scene, camera);
    for (const fn of listeners) fn();
    previous = moving ? now : 0;
    if (moving || more || shadowAt?.stale) draw();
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
    // fill the frame, leaving room for the venue names either side on wide screens.
    const trial = camera.clone(), at = new T.Vector3(), p = new T.Vector3();
    const inset = width < 620 ? 46 : 115, free = { l: inset, r: width - (width < 620 ? 70 : inset), t: 70, b: height - 70 }, unit = 2 * Math.tan(camera.fov * Math.PI / 360) / height;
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
    renderer.setPixelRatio(sharpness());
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

  const clearPins = () => { if (beams) { scene.remove(beams); beams.material.dispose(); beams.dispose(); beams = null; } pins = []; };

  return {
    setVenues(venues, { fit: refit = false } = {}) {
      const first = !pins.length;
      clearPins();
      pins = venues.map(venue => {
        const [x, z] = place(venue);
        return { venue, x, z, top: new T.Vector3(x, 0, z) };
      });
      if (pins.length) {
        beams = new T.InstancedMesh(beamGeo, new T.MeshBasicMaterial({ transparent: true, opacity: .75, depthWrite: false, fog: false }), pins.length);
        pins.forEach((p, i) => beams.setColorAt(i, new T.Color(p.venue.events.length ? '#ff409c' : '#76738f')));
        beams.frustumCulled = false; beams.renderOrder = 5;
        scene.add(beams);
      }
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
    fitVenues(venues) { fit(pins.filter(p => venues.some(v => v.name === p.venue.name)), 900); },
    // Map-style events. Every redraw reports to every listener, whatever the type.
    on(type, fn) { listeners.add(fn); },
    off(type, fn) { listeners.delete(fn); },
    focus(venue) {
      const [x, z] = place(venue), distance = 620;
      // Aim nearer the viewer than the venue, which lifts it clear of the event card.
      const lift = distance * (camera.aspect < .8 ? .85 : .6);
      fly(new T.Vector3(x + Math.sin(BEARING) * lift, 0, z + Math.cos(BEARING) * lift), distance, { pitch: .98 });
    },
    destroy() {
      dead = true;
      builder.stop();
      cancelAnimationFrame(raf);
      watch.disconnect(); controls.dispose(); clearPins();
      scene.traverse(o => { o.geometry?.dispose(); o.material?.map?.dispose(); o.material?.dispose(); if (o.isInstancedMesh) o.dispose(); });
      moon.dispose();
      beamGeo.dispose(); for (const m of [stone, quickStone, farStone]) m.dispose();
      renderer.dispose(); renderer.forceContextLoss();
      host.replaceChildren();
    },
  };
}
