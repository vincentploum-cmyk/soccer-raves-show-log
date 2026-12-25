// 3D rave avatars: the customisation options, how a choice is stored, and the
// three.js scene that draws it. three.js itself is only downloaded when a scene
// is first opened, so the show log doesn't pay for it on every page load.
//
// Storage: an avatar is a rendered portrait in the `avatars` bucket whose URL
// carries the character's settings in its fragment, e.g.
//   https://…/avatars/123.jpg#rave=1&hair=mohawk&top=jersey…
// Every <img> that shows friend.avatar_url keeps working (fragments are never
// sent to the server), and the settings can be read back to edit or animate it.
// Avatars made from a photo also have a face texture next to the portrait, named
// by `photo=` in the fragment (`photo` is its full URL once parsed).

const color = (id, hex) => ({ id, hex });
const NEONS = [
  color('lime', '#B5FF5A'), color('pink', '#FF2D92'), color('cyan', '#00E5FF'), color('purple', '#9D5CFF'),
  color('orange', '#FF8A1F'), color('yellow', '#FFE14A'), color('red', '#FF3D5A'), color('blue', '#2F6BFF'),
  color('white', '#F4F4F8'), color('black', '#1B1B26'),
];
const opts = (...pairs) => pairs.map(([id, label]) => ({ id, label }));

// `tab` groups fields in the builder. Ids are saved in URLs: add, don't rename.
export const RAVE_FIELDS = [
  { key: 'skin', tab: 'Face', label: 'Skin', when: c => !c.photo, colors: [
    color('s1', '#FFE0CC'), color('s2', '#F2C19E'), color('s3', '#D99E73'), color('s4', '#B37548'),
    color('s5', '#85502F'), color('s6', '#54301F'), color('alien', '#7CE577'), color('cyber', '#8FA8FF'),
  ] },
  { key: 'face', tab: 'Face', label: 'Expression', when: c => !c.photo, options: opts(['happy', 'Happy'], ['grin', 'Big grin'], ['chill', 'Chill'], ['wink', 'Wink'], ['wow', 'Drop face']) },
  { key: 'gems', tab: 'Face', label: 'Face paint', options: opts(['none', 'None'], ['gems', 'Face gems'], ['stripes', 'Match-day stripes']) },
  { key: 'eyewear', tab: 'Face', label: 'Eyewear', options: opts(['none', 'None'], ['shutter', 'Shutter shades'], ['goggles', 'Kaleidoscope'], ['visor', 'Cyber visor']) },

  { key: 'hair', tab: 'Hair', label: 'Style', options: opts(['none', 'Bald'], ['short', 'Short'], ['mohawk', 'Mohawk'], ['buns', 'Space buns'], ['long', 'Long'], ['curly', 'Curly'], ['braids', 'Braids']) },
  { key: 'hairColor', tab: 'Hair', label: 'Color', colors: [
    color('dark', '#231815'), color('brown', '#6B3F24'), color('blonde', '#E8C271'), color('ginger', '#C9562B'), ...NEONS.filter(c => c.id !== 'black'),
  ] },
  { key: 'hat', tab: 'Hair', label: 'Headwear', options: opts(['none', 'None'], ['bucket', 'Bucket hat'], ['cap', 'Cap'], ['headphones', 'Headphones'], ['bunny', 'Bunny ears'], ['halo', 'Halo']) },
  { key: 'hatColor', tab: 'Hair', label: 'Headwear color', colors: NEONS, when: c => c.hat !== 'none' },

  { key: 'top', tab: 'Outfit', label: 'Top', options: opts(['jersey', 'Soccer jersey'], ['tank', 'Tank top'], ['hoodie', 'Hoodie'], ['fur', 'Fluffy coat'], ['led', 'LED suit']) },
  { key: 'topColor', tab: 'Outfit', label: 'Top color', colors: NEONS },
  { key: 'num', tab: 'Outfit', label: 'Jersey number', number: true, when: c => c.top === 'jersey' },
  { key: 'bottom', tab: 'Outfit', label: 'Bottoms', options: opts(['shorts', 'Shorts'], ['pants', 'Cargo pants'], ['tutu', 'Tutu']) },
  { key: 'bottomColor', tab: 'Outfit', label: 'Bottoms color', colors: NEONS },
  { key: 'shoes', tab: 'Outfit', label: 'Shoes', options: opts(['sneakers', 'Sneakers'], ['platforms', 'Platforms'], ['fluffies', 'Fluffies']) },
  { key: 'shoeColor', tab: 'Outfit', label: 'Shoe color', colors: NEONS },

  { key: 'prop', tab: 'Gear', label: 'In hand', options: opts(['none', 'Nothing'], ['glowsticks', 'Glow sticks'], ['fan', 'Rave fan'], ['ball', 'Soccer ball']) },
  { key: 'wings', tab: 'Gear', label: 'Wings', options: opts(['none', 'None'], ['butterfly', 'Butterfly'], ['angel', 'Angel']) },
  { key: 'kandi', tab: 'Gear', label: 'Kandi bracelets', options: opts(['none', 'None'], ['on', 'Stacked']) },
  { key: 'glow', tab: 'Gear', label: 'Glow color', colors: NEONS.filter(c => c.id !== 'black') },

  { key: 'dance', tab: 'Vibe', label: 'Dance', options: opts(['bounce', 'Bounce'], ['fistpump', 'Fist pump'], ['shuffle', 'Shuffle'], ['wave', 'Hands up']) },
  { key: 'scene', tab: 'Vibe', label: 'Stage', options: opts(['lasers', 'Lasers'], ['sunset', 'Desert sunrise'], ['warehouse', 'Warehouse'], ['forest', 'Forest']) },
];
export const RAVE_TABS = [...new Set(RAVE_FIELDS.map(f => f.tab))];

export const DEFAULT_RAVE = {
  skin: 's3', face: 'happy', gems: 'gems', eyewear: 'none', hair: 'short', hairColor: 'dark', hat: 'bucket', hatColor: 'purple',
  top: 'jersey', topColor: 'pink', num: '10', bottom: 'shorts', bottomColor: 'black', shoes: 'sneakers', shoeColor: 'white',
  prop: 'glowsticks', wings: 'none', kandi: 'on', glow: 'cyan', dance: 'bounce', scene: 'lasers',
};

// Skin and hair can also be an exact colour (six hex digits) matched from a photo.
export const isCustomColor = v => /^[0-9a-f]{6}$/.test(v);
const isValid = (f, v) => f.number ? /^[1-9]?\d$/.test(v)
  : (f.colors || f.options).some(o => o.id === v) || (['skin', 'hairColor'].includes(f.key) && isCustomColor(v));

/** Settings for a rave avatar URL, or null if it's an ordinary photo. */
export function parseRaveAvatar(url) {
  const at = (url || '').indexOf('#rave=');
  if (at < 0) return null;
  const params = new URLSearchParams(url.slice(at + 1));
  const cfg = { ...DEFAULT_RAVE };
  for (const f of RAVE_FIELDS) {
    const v = params.get(f.key);
    if (v !== null && isValid(f, v)) cfg[f.key] = v;
  }
  const photo = params.get('photo');
  if (/^[\w-]+\.jpg$/.test(photo || '')) cfg.photo = url.slice(0, url.lastIndexOf('/', at) + 1) + photo;
  return cfg;
}

export function raveAvatarUrl(imageUrl, cfg) {
  const params = new URLSearchParams({ rave: '1' });
  for (const f of RAVE_FIELDS) params.set(f.key, isValid(f, cfg[f.key]) ? cfg[f.key] : DEFAULT_RAVE[f.key]);
  if (cfg.photo) params.set('photo', cfg.photo.split('/').pop());
  return `${imageUrl.split('#')[0]}#${params}`;
}

export function randomRave() {
  const pick = a => a[Math.floor(Math.random() * a.length)].id;
  return Object.fromEntries(RAVE_FIELDS.map(f => [f.key, f.number ? String(1 + Math.floor(Math.random() * 99)) : pick(f.colors || f.options)]));
}

const hexOf = (key, cfg) => isCustomColor(cfg[key]) ? '#' + cfg[key] : RAVE_FIELDS.find(f => f.key === key).colors.find(c => c.id === cfg[key]).hex;

// ===== Character =====
const HEAD_R = 0.5;

function buildCharacter(T, cfg, faceImg) {
  const c = {};
  for (const k of ['skin', 'hairColor', 'hatColor', 'topColor', 'bottomColor', 'shoeColor', 'glow']) c[k] = hexOf(k, cfg);

  const mat = (hex, extra) => new T.MeshStandardMaterial({ color: hex, roughness: 0.62, ...extra });
  // Lit mostly by itself, so neons keep their hue instead of clipping to white.
  const glowMat = (hex, i = 0.8) => new T.MeshStandardMaterial({ color: new T.Color(hex).multiplyScalar(0.3), emissive: hex, emissiveIntensity: i, roughness: 0.5 });
  const skin = mat(c.skin), hairM = mat(c.hairColor, { roughness: 0.8 }), hatM = mat(c.hatColor), topM = mat(c.topColor);
  const bottomM = mat(c.bottomColor), shoeM = mat(c.shoeColor), glowM = glowMat(c.glow), ink = mat('#17121c', { roughness: 0.25 });
  const white = mat('#ffffff'), rubber = mat('#e9e9f2');

  const group = (parent, x = 0, y = 0, z = 0) => { const g = new T.Group(); g.position.set(x, y, z); parent.add(g); return g; };
  const mesh = (parent, geo, m, x = 0, y = 0, z = 0) => { const o = new T.Mesh(geo, m); o.position.set(x, y, z); o.castShadow = true; parent.add(o); return o; };
  const ball = r => new T.SphereGeometry(r, 28, 20);
  // Limb segment hanging from its parent's origin.
  const limb = (parent, r, len, m) => mesh(parent, new T.CapsuleGeometry(r, len, 6, 18), m, 0, -len / 2, 0);
  // Fuzz: many small tufts sharing one draw call.
  const fuzz = (parent, m, points, size) => {
    const inst = new T.InstancedMesh(new T.IcosahedronGeometry(size, 1), m, points.length);
    const o = new T.Object3D();
    points.forEach((p, i) => {
      o.position.set(...p); o.scale.setScalar(0.75 + ((i * 37) % 10) / 18); o.rotation.set(i, i * 2, i * 3); o.updateMatrix();
      inst.setMatrixAt(i, o.matrix);
    });
    inst.castShadow = true;
    parent.add(inst);
  };
  // Evenly spread points on a sphere (golden spiral).
  const spiral = (n, r, keep = () => true) => {
    const out = [];
    for (let i = 0; i < n; i++) {
      const y = 1 - (2 * (i + 0.5)) / n, s = Math.sqrt(1 - y * y), a = i * 2.39996;
      const p = [Math.cos(a) * s * r, y * r, Math.sin(a) * s * r];
      if (keep(p)) out.push(p);
    }
    return out;
  };

  const lift = cfg.shoes === 'platforms' ? 0.14 : 0;
  const root = new T.Group();
  const body = group(root, 0, 0.7 + lift, 0);

  // --- Legs
  const legs = [1, -1].map(side => {
    const hip = group(body, side * 0.15, 0, 0);
    const pants = cfg.bottom === 'pants';
    limb(hip, pants ? 0.135 : 0.105, 0.26, pants ? bottomM : skin);
    if (cfg.bottom === 'shorts') mesh(hip, new T.CylinderGeometry(0.15, 0.175, 0.24, 24), bottomM, 0, -0.1, 0);
    const knee = group(hip, 0, -0.3, 0);
    limb(knee, pants ? 0.13 : 0.09, 0.2, pants ? bottomM : skin);
    if (pants) {
      mesh(knee, new T.CylinderGeometry(0.13, 0.17, 0.2, 24), bottomM, 0, -0.17, 0);
      mesh(hip, new T.BoxGeometry(0.06, 0.15, 0.15), bottomM, side * 0.13, -0.2, 0);
      mesh(hip, new T.BoxGeometry(0.065, 0.02, 0.155), glowM, side * 0.133, -0.15, 0);
    } else if (cfg.shoes !== 'fluffies') {
      mesh(knee, new T.CylinderGeometry(0.1, 0.095, 0.13, 20), white, 0, -0.2, 0);
    }
    const foot = group(knee, 0, -0.33, 0.05);
    const shoe = mesh(foot, ball(0.14), shoeM); shoe.scale.set(0.9, 0.68, 1.4);
    const sole = mesh(foot, new T.CapsuleGeometry(0.125, 0.14, 4, 20), lift ? shoeM : rubber, 0, -0.045 - lift / 2, 0);
    sole.rotation.x = Math.PI / 2; sole.scale.set(1, 1, lift ? 0.85 : 0.22);
    if (lift) { const strip = mesh(foot, new T.TorusGeometry(0.135, 0.016, 8, 32), glowM, 0, -0.1, 0); strip.rotation.x = Math.PI / 2; strip.scale.y = 1.5; }
    if (cfg.shoes === 'fluffies') {
      const pts = [];
      for (let r = 0; r < 6; r++) for (let a = 0; a < 11; a++) {
        const th = (a + r * 0.5) / 11 * Math.PI * 2, rad = 0.12 + r * 0.017;
        pts.push([Math.cos(th) * rad, 0.02 - r * 0.052, Math.sin(th) * rad]);
      }
      fuzz(knee, shoeM, pts, 0.055);
    }
    return { hip, knee };
  });
  mesh(body, ball(0.27), bottomM, 0, 0.04, 0).scale.set(0.95, 0.62, 0.75);
  if (cfg.bottom === 'tutu') {
    const soft = mat(c.bottomColor, { transparent: true, opacity: 0.6, side: T.DoubleSide, depthWrite: false });
    for (let i = 0; i < 3; i++) {
      const geo = new T.CylinderGeometry(0.24, 0.56 - i * 0.05, 0.1, 72, 1, true), p = geo.attributes.position;
      for (let v = 0; v < p.count; v++) if (p.getY(v) < 0) p.setY(v, p.getY(v) + Math.sin(Math.atan2(p.getZ(v), p.getX(v)) * 18 + i) * 0.035);
      geo.computeVertexNormals();
      mesh(body, geo, soft, 0, 0.07 - i * 0.04, 0);
    }
  }

  // --- Torso
  const chest = group(body, 0, 0.05, 0);
  const profile = [[0.001, 0], [0.272, 0], [0.276, 0.04], [0.25, 0.18], [0.285, 0.36], [0.27, 0.47], [0.19, 0.555], [0.11, 0.59], [0.001, 0.6]];
  const torso = grow => {
    const pts = new T.SplineCurve(profile.map(([r, y]) => new T.Vector2(r > 0.01 ? r + grow : r, y))).getPoints(40).map(p => new T.Vector2(Math.max(p.x, 0), p.y));
    const g = new T.LatheGeometry(pts, 48); g.scale(1, 1, 0.8); return g;
  };
  let torsoMat = topM;
  if (cfg.top === 'jersey') {
    const cv = document.createElement('canvas'); cv.width = 1024; cv.height = 512;
    const x = cv.getContext('2d');
    const dark = ['black', 'blue', 'purple', 'red', 'pink'].includes(cfg.topColor);
    x.fillStyle = c.topColor; x.fillRect(0, 0, 1024, 512);
    x.fillStyle = dark ? 'rgba(255,255,255,.2)' : 'rgba(0,0,0,.16)';
    for (let i = 0; i < 8; i++) x.fillRect(i * 128 + 96, 0, 64, 512);
    x.fillStyle = dark ? '#fff' : '#17121c'; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.font = '800 175px "Bricolage Grotesque", sans-serif';
    // u=0 is the chest (and the texture seam), u=0.5 is the back.
    for (const px of [0, 512, 1024]) x.fillText(cfg.num, px, 262);
    const tex = new T.CanvasTexture(cv); tex.colorSpace = T.SRGBColorSpace; tex.anisotropy = 4;
    torsoMat = new T.MeshStandardMaterial({ map: tex, roughness: 0.6 });
  } else if (cfg.top === 'led') torsoMat = mat('#14141f', { roughness: 0.3, metalness: 0.4 });
  mesh(chest, torso(0), torsoMat);
  mesh(chest, new T.CylinderGeometry(0.1, 0.12, 0.16, 20), skin, 0, 0.62, 0);
  if (cfg.top === 'hoodie') {
    const hood = mesh(chest, new T.TorusGeometry(0.17, 0.085, 14, 32), topM, 0, 0.55, -0.05); hood.rotation.x = Math.PI / 2 - 0.25;
    const pocket = mesh(chest, new T.CapsuleGeometry(0.06, 0.16, 4, 16), topM, 0, 0.13, 0.19); pocket.rotation.z = Math.PI / 2; pocket.scale.z = 0.5;
    for (const s of [1, -1]) mesh(chest, new T.CapsuleGeometry(0.011, 0.14, 4, 8), glowM, s * 0.06, 0.42, 0.245).rotation.x = -0.1;
  }
  if (cfg.top === 'fur') {
    const pts = [];
    for (let r = 0; r < 9; r++) for (let a = 0; a < 20; a++) {
      const th = (a + (r % 2) / 2) / 20 * Math.PI * 2;
      if (Math.cos(th) > 0.93 && r < 8) continue; // open front
      const rad = r > 6 ? 0.24 - (r - 6) * 0.03 : 0.275 + r * 0.004;
      pts.push([Math.sin(th) * rad, r * 0.068 - 0.02, Math.cos(th) * rad * 0.86]);
    }
    fuzz(chest, topM, pts, 0.07);
  }
  if (cfg.top === 'led') {
    for (const [y, r] of [[0.1, 0.262], [0.24, 0.264], [0.38, 0.289]]) {
      const ring = mesh(chest, new T.TorusGeometry(r, 0.012, 8, 56), glowMat(y === 0.24 ? c.topColor : c.glow, 1), 0, y, 0);
      ring.rotation.x = Math.PI / 2; ring.scale.y = 0.8;
    }
  }

  // --- Arms
  const sleeve = { jersey: 'short', tank: 'none' }[cfg.top] || 'long';
  const sleeveM = cfg.top === 'led' ? torsoMat : topM;
  const arms = [1, -1].map(side => {
    const shoulder = group(chest, side * 0.29, 0.45, 0);
    limb(shoulder, 0.078, 0.22, skin);
    if (sleeve !== 'none') mesh(shoulder, ball(0.108), sleeveM);
    if (sleeve === 'short') mesh(shoulder, new T.CylinderGeometry(0.104, 0.122, 0.16, 24), sleeveM, 0, -0.08, 0);
    if (sleeve === 'long') limb(shoulder, 0.1, 0.22, sleeveM);
    const elbow = group(shoulder, 0, -0.26, 0);
    limb(elbow, 0.07, 0.2, skin);
    if (sleeve === 'long') limb(elbow, 0.096, 0.13, sleeveM);
    if (cfg.top === 'fur') {
      const pts = [];
      for (let r = 0; r < 4; r++) for (let a = 0; a < 7; a++) { const th = (a + r / 2) / 7 * Math.PI * 2; pts.push([Math.cos(th) * 0.09, -r * 0.065, Math.sin(th) * 0.09]); }
      fuzz(shoulder, topM, pts, 0.055); fuzz(elbow, topM, pts, 0.055);
    }
    if (cfg.top === 'led') { const r = mesh(elbow, new T.TorusGeometry(0.098, 0.011, 8, 28), glowM, 0, -0.08, 0); r.rotation.x = Math.PI / 2; }
    if (cfg.kandi === 'on') ['#FF2D92', '#FFE14A', '#00E5FF'].forEach((hex, i) => {
      const beads = new T.InstancedMesh(new T.SphereGeometry(0.02, 8, 6), glowMat(hex, 0.8), 14), m4 = new T.Matrix4();
      for (let b = 0; b < 14; b++) beads.setMatrixAt(b, m4.makeTranslation(Math.cos(b / 14 * 6.2832) * 0.082, 0, Math.sin(b / 14 * 6.2832) * 0.082));
      beads.position.y = -0.155 - i * 0.034; elbow.add(beads);
    });
    const hand = group(elbow, 0, -0.27, 0);
    mesh(hand, ball(0.088), skin);
    mesh(hand, ball(0.035), skin, -side * 0.06, 0.01, 0.05);
    return { shoulder, elbow, hand };
  });

  // --- Props. Hands point down (-y) at rest, so props extend along -y.
  if (cfg.prop === 'glowsticks') {
    const rim = new T.MeshBasicMaterial({ color: c.glow, transparent: true, opacity: 0.22, blending: T.AdditiveBlending, depthWrite: false });
    arms.forEach(({ hand }) => {
      const s = group(hand, 0, -0.05, 0.05); s.rotation.x = -0.5;
      mesh(s, new T.CapsuleGeometry(0.026, 0.4, 6, 14), glowMat(c.glow, 1), 0, -0.14, 0);
      mesh(s, new T.CapsuleGeometry(0.065, 0.4, 6, 14), rim, 0, -0.14, 0).castShadow = false;
    });
  }
  if (cfg.prop === 'fan') {
    const f = group(arms[1].hand, 0, -0.05, 0.07);
    const N = 11, span = 2.6;
    for (let i = 0; i < N; i++) {
      const a = (i / (N - 1) - 0.5) * span;
      const slat = new T.Shape(); slat.moveTo(-0.01, 0); slat.lineTo(-0.075, -0.5); slat.lineTo(0.075, -0.5); slat.lineTo(0.01, 0);
      const s = mesh(f, new T.ShapeGeometry(slat), i % 2 ? mat('#1b1b26', { side: T.DoubleSide }) : mat(c.glow, { side: T.DoubleSide, emissive: c.glow, emissiveIntensity: 0.45 }), 0, 0, (i % 2) * 0.008);
      s.rotation.z = a;
    }
  }
  if (cfg.prop === 'ball') {
    const b = group(arms[1].hand, 0, -0.2, 0.05);
    mesh(b, ball(0.19), white);
    const g = (1 + Math.sqrt(5)) / 2;
    for (const [i, j] of [[1, g], [1, -g], [-1, g], [-1, -g]]) for (const v of [[0, i, j], [i, j, 0], [j, 0, i]]) {
      const n = new T.Vector3(...v).normalize();
      mesh(b, new T.SphereGeometry(0.198, 5, 3, 0, Math.PI * 2, 0, 0.36), ink).quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), n);
    }
  }

  // --- Wings
  const wings = [];
  if (cfg.wings !== 'none') [1, -1].forEach(side => {
    const w = group(chest, side * 0.06, 0.34, -0.24); wings.push({ g: w, side });
    const inner = group(w); inner.scale.x = side;
    if (cfg.wings === 'butterfly') {
      const wing = (s, m, z) => {
        const up = new T.Shape(); up.moveTo(0, 0); up.bezierCurveTo(0.12, 0.6, 0.75, 0.78, 0.78, 0.42); up.bezierCurveTo(0.8, 0.12, 0.35, -0.02, 0, 0);
        const lo = new T.Shape(); lo.moveTo(0, 0); lo.bezierCurveTo(0.4, 0, 0.68, -0.18, 0.55, -0.42); lo.bezierCurveTo(0.42, -0.62, 0.1, -0.35, 0, 0);
        for (const sh of [up, lo]) { const o = mesh(inner, new T.ShapeGeometry(sh, 24), m, s < 1 ? 0.05 : 0, 0, z); o.scale.setScalar(s); }
      };
      wing(1, mat('#17121c', { side: T.DoubleSide }), 0);
      const lit = new T.MeshStandardMaterial({ color: c.glow, emissive: c.glow, emissiveIntensity: 0.9, side: T.DoubleSide });
      wing(0.84, lit, 0.008); wing(0.84, lit, -0.008);
    } else {
      const m = mat('#ffffff', { emissive: c.glow, emissiveIntensity: 0.22 });
      for (let row = 0; row < 3; row++) for (let i = 0; i < 7 - row; i++) {
        const len = 0.42 - row * 0.09 - i * 0.02;
        const f = group(inner, 0.08 + i * 0.085, 0.12 + Math.sin(i * 0.5) * 0.2 - row * 0.02, row * 0.022);
        f.rotation.z = 0.15 + i * 0.13;
        mesh(f, new T.CapsuleGeometry(0.052, len, 4, 10), m, 0, -len / 2, 0).scale.z = 0.35;
      }
    }
  });

  // --- Head
  const head = group(chest, 0, 1.08, 0);
  if (faceImg) {
    head.scale.set(0.93, 1.03, 0.96); // less of a ball; hair and hats follow
    // Project the photo straight onto the front of the head. Its border is plain
    // skin, so the back of the head just samples a corner.
    const geo = new T.SphereGeometry(HEAD_R, 72, 56), p = geo.attributes.position, uv = geo.attributes.uv, nm = geo.attributes.normal;
    const n = new T.Vector3();
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      if (z < 0) { uv.setXY(i, 0.01, 0.01); continue; }
      uv.setXY(i, x + 0.5, y + 0.5);
      // A little relief so the nose catches the light.
      const dx = x / 0.055, dy = (y + 0.07) / 0.085, bump = 0.045 * Math.exp(-(dx * dx + dy * dy) / 2);
      if (bump < 0.0005) continue;
      n.set(x, y, z).normalize(); n.x += bump * dx / 0.055 * 0.7; n.y += bump * dy / 0.085 * 0.7; n.normalize();
      nm.setXYZ(i, n.x, n.y, n.z); p.setZ(i, z + bump);
    }
    const map = new T.Texture(faceImg); map.colorSpace = T.SRGBColorSpace; map.anisotropy = 4; map.needsUpdate = true;
    mesh(head, geo, new T.MeshStandardMaterial({ map, roughness: 0.7 }));
  } else mesh(head, ball(HEAD_R), skin);
  // Place something on the face: az/el in radians from straight ahead.
  const onFace = (geo, m, az, el, r = HEAD_R, parent = head) => {
    const p = new T.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
    const o = mesh(parent, geo, m); o.position.copy(p).multiplyScalar(r); o.lookAt(p.multiplyScalar(4)); o.castShadow = false;
    return o;
  };
  // Curved stroke that follows the face, through [az, el] points.
  const stroke = (pts, m, w = 0.017, r = HEAD_R + 0.002) => {
    const v = pts.map(([a, e]) => new T.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)).multiplyScalar(r));
    const curve = new T.CatmullRomCurve3(v);
    mesh(head, new T.TubeGeometry(curve, 24, w, 8), m).castShadow = false;
    for (const end of [v[0], v[v.length - 1]]) mesh(head, new T.SphereGeometry(w, 8, 8), m, ...end).castShadow = false;
  };
  for (const s of [1, -1]) {
    mesh(head, ball(0.1), skin, s * 0.49, -0.03, 0).scale.set(0.6, 1, 0.8);
    if (!faceImg) {
    const shut = cfg.face === 'chill' || (cfg.face === 'wink' && s === -1);
    if (shut) stroke([[s * 0.24, 0.02], [s * 0.36, cfg.face === 'chill' ? -0.05 : 0.08], [s * 0.48, 0.02]], ink);
    else {
      const big = cfg.face === 'wow' ? 1.2 : 1;
      onFace(ball(0.068), ink, s * 0.36, 0.03, HEAD_R - 0.012).scale.set(big, 1.35 * big, 0.4);
      onFace(ball(0.024), glowMat('#ffffff', 0.7), s * 0.36 + 0.045, 0.1, HEAD_R + 0.012).scale.z = 0.4;
    }
    stroke([[s * 0.24, 0.27], [s * 0.36, 0.31], [s * 0.48, 0.26]], cfg.hair === 'none' ? ink : hairM, 0.016);
    const blush = new T.MeshBasicMaterial({ color: '#ff5a7d', transparent: true, opacity: 0.28, depthWrite: false });
    onFace(new T.CircleGeometry(0.062, 24), blush, s * 0.58, -0.2, HEAD_R + 0.012);
    }
    if (cfg.gems === 'gems') [[0.5, -0.1], [0.6, -0.06], [0.69, 0], [0.75, 0.08]].forEach(([a, e], i) =>
      onFace(new T.OctahedronGeometry(0.026 - i * 0.002), glowMat(i % 2 ? '#ffffff' : c.glow, 0.8), s * a, e, HEAD_R + 0.008));
    if (cfg.gems === 'stripes') [c.topColor, c.glow].forEach((hex, i) =>
      stroke([[s * 0.46, -0.13 - i * 0.09], [s * 0.72, -0.1 - i * 0.09]], glowMat(hex, 0.7), 0.018));
  }
  if (!faceImg) onFace(ball(0.045), skin, 0, -0.08, HEAD_R + 0.008);
  if (faceImg) { /* the photo has its own mouth */ } else if (cfg.face === 'grin' || cfg.face === 'wow') {
    const wow = cfg.face === 'wow';
    const s = new T.Shape();
    if (wow) s.absellipse(0, 0, 0.065, 0.085, 0, Math.PI * 2);
    else { s.moveTo(-0.15, 0.045); s.lineTo(0.15, 0.045); s.bezierCurveTo(0.14, -0.13, -0.14, -0.13, -0.15, 0.045); }
    onFace(new T.ShapeGeometry(s, 24), mat('#a3284a'), 0, -0.3, HEAD_R + 0.024);
    if (!wow) onFace(new T.PlaneGeometry(0.25, 0.036), glowMat('#ffffff', 0.8), 0, -0.262, HEAD_R + 0.03);
  } else stroke(cfg.face === 'chill' ? [[-0.16, -0.31], [0.02, -0.33], [0.2, -0.27]] : [[-0.22, -0.25], [0, -0.34], [0.22, -0.25]], ink);

  // --- Eyewear
  if (cfg.eyewear === 'shutter') {
    for (const s of [1, -1]) {
      const g = onFace(new T.TorusGeometry(0.135, 0.02, 10, 32), glowM, s * 0.34, 0.03, HEAD_R + 0.06); g.scale.y = 0.85;
      for (let i = -2; i <= 2; i++) mesh(g, new T.BoxGeometry(0.265 * Math.sqrt(1 - (i * 0.19) ** 2), 0.022, 0.02), glowM, 0, i * 0.046, 0);
      stroke([[s * 0.6, 0.05], [s * 1.1, 0.04], [s * 1.5, 0.02]], glowM, 0.016, HEAD_R + 0.05);
    }
    stroke([[-0.09, 0.06], [0, 0.08], [0.09, 0.06]], glowM, 0.018, HEAD_R + 0.06);
  } else if (cfg.eyewear === 'goggles') {
    for (const s of [1, -1]) {
      const g = onFace(new T.TorusGeometry(0.135, 0.032, 12, 36), mat('#d8b25a', { metalness: 0.7, roughness: 0.3 }), s * 0.34, 0.03, HEAD_R + 0.06);
      ['#FF2D92', '#FFE14A', '#B5FF5A', '#00E5FF', '#2F6BFF', '#9D5CFF'].forEach((hex, i) =>
        mesh(g, new T.CircleGeometry(0.128, 6, i * Math.PI / 3, Math.PI / 3), glowMat(hex, 0.8)));
      stroke([[s * 0.62, 0.05], [s * 1.1, 0.04], [s * 1.6, 0.04], [s * 2.4, 0.04], [s * Math.PI, 0.04]], ink, 0.026, HEAD_R + 0.04);
    }
    stroke([[-0.08, 0.05], [0.08, 0.05]], ink, 0.024, HEAD_R + 0.06);
  } else if (cfg.eyewear === 'visor') {
    const m = new T.MeshStandardMaterial({ color: c.glow, emissive: c.glow, emissiveIntensity: 0.55, transparent: true, opacity: 0.82, roughness: 0.1, side: T.DoubleSide });
    mesh(head, new T.SphereGeometry(HEAD_R + 0.055, 48, 12, Math.PI / 2 - 1.25, 2.5, Math.PI / 2 - 0.25, 0.42), m);
    for (const e of [0.25, -0.17]) stroke([-1.25, -0.6, 0, 0.6, 1.25].map(a => [a, e]), ink, 0.016, HEAD_R + 0.055);
  }

  // --- Hair (flattened styles under hats that cover the crown)
  const covered = cfg.hat === 'bucket' || cfg.hat === 'cap';
  const cap = (r = HEAD_R + 0.03, len = 0.5, tilt = faceImg ? -0.62 : -0.42) => { mesh(head, new T.SphereGeometry(r, 40, 24, 0, Math.PI * 2, 0, Math.PI * len), hairM).rotation.x = tilt; };
  if (cfg.hair === 'short') {
    cap();
    if (!covered) fuzz(head, hairM, spiral(300, HEAD_R + 0.015, ([, y, z]) => y > 0.1 && y - z * (faceImg ? 0.7 : 0.45) > 0.06), 0.066);
  } else if (cfg.hair === 'mohawk') {
    mesh(head, new T.SphereGeometry(HEAD_R + 0.008, 40, 24, 0, Math.PI * 2, 0, Math.PI * 0.46), mat(c.hairColor, { transparent: true, opacity: 0.45 })).rotation.x = -0.45;
    for (let i = 0; i < 9; i++) {
      const a = 0.62 - i * 0.29; // front hairline round to the nape
      if (covered && a > -0.95) continue;
      const len = 0.36 - Math.abs(i - 3) * 0.022;
      const s = mesh(head, new T.ConeGeometry(0.1, len, 14), hairM, 0, Math.cos(a) * (HEAD_R + len / 2 - 0.03), Math.sin(a) * (HEAD_R + len / 2 - 0.03));
      s.rotation.x = a; s.scale.x = 0.6;
    }
  } else if (cfg.hair === 'buns') {
    cap();
    for (const s of [1, -1]) {
      const [x, y, z] = covered ? [0.47, -0.2, -0.2] : [0.36, 0.48, -0.04];
      mesh(head, ball(0.18), hairM, s * x, y, z);
      if (!covered) { const t = mesh(head, new T.TorusGeometry(0.115, 0.03, 10, 28), glowM, s * 0.29, 0.39, -0.03); t.lookAt(s * 3, 3.9, -0.3); }
    }
  } else if (cfg.hair === 'long') {
    cap();
    const back = mesh(head, new T.CapsuleGeometry(0.4, 0.5, 10, 32), hairM, 0, -0.25, -0.2); back.scale.set(1.18, 1, 0.62);
    for (const s of [1, -1]) { const l = mesh(head, new T.CapsuleGeometry(0.09, 0.55, 8, 16), hairM, s * 0.47, -0.22, 0.04); l.rotation.z = s * 0.06; l.scale.z = 1.4; }
  } else if (cfg.hair === 'curly') {
    cap();
    fuzz(head, hairM, spiral(170, HEAD_R + 0.09, ([, y, z]) => y - z * (faceImg ? 0.9 : 0.75) > 0.13 && (!covered || y < 0.18)), 0.135);
  } else if (cfg.hair === 'braids') {
    cap();
    for (const s of [1, -1]) for (let i = 0; i < 8; i++) {
      mesh(head, ball(0.092 - i * 0.005), hairM, s * (0.47 + Math.sin(i * 0.42) * 0.07), -0.12 - i * 0.115, 0.02 + i * 0.012).scale.set(1.05, 0.85, 1);
      if (i === 1 || i === 6) mesh(head, new T.TorusGeometry(0.085, 0.02, 8, 24), glowM, s * (0.47 + Math.sin(i * 0.42) * 0.07), -0.175 - i * 0.115, 0.02 + i * 0.012).rotation.x = Math.PI / 2;
    }
  }

  // --- Headwear
  if (cfg.hat === 'bucket') {
    const hat = group(head, 0, 0.23, -0.03); hat.rotation.x = -0.1;
    const m = mat(c.hatColor, { side: T.DoubleSide, roughness: 0.85 });
    const pts = [[0, 0.44], [0.34, 0.43], [0.42, 0.38], [0.535, 0.03], [0.55, 0], [0.74, -0.14]].map(p => new T.Vector2(...p));
    mesh(hat, new T.LatheGeometry(pts, 56), m);
    const band = mesh(hat, new T.TorusGeometry(0.55, 0.018, 8, 64), glowM, 0, 0.03, 0); band.rotation.x = Math.PI / 2;
  } else if (cfg.hat === 'cap') {
    const hat = group(head, 0, 0.1, 0); hat.rotation.x = -0.16;
    mesh(hat, new T.SphereGeometry(HEAD_R + 0.055, 40, 20, 0, Math.PI * 2, 0, Math.PI * 0.46), hatM);
    const brim = mesh(hat, new T.CylinderGeometry(0.4, 0.4, 0.035, 40), hatM, 0, 0.03, 0.4); brim.scale.z = 0.95; brim.rotation.x = 0.5;
    mesh(hat, ball(0.04), glowM, 0, HEAD_R + 0.055, 0);
  } else if (cfg.hat === 'headphones') {
    mesh(head, new T.TorusGeometry(HEAD_R + 0.1, 0.038, 12, 48, Math.PI), hatM);
    for (const s of [1, -1]) {
      const cup = mesh(head, new T.CylinderGeometry(0.17, 0.17, 0.13, 32), hatM, s * 0.56, -0.02, 0); cup.rotation.z = Math.PI / 2;
      const ring = mesh(head, new T.TorusGeometry(0.115, 0.018, 10, 32), glowM, s * 0.628, -0.02, 0); ring.rotation.y = Math.PI / 2;
    }
  } else if (cfg.hat === 'bunny') {
    mesh(head, new T.TorusGeometry(HEAD_R + 0.045, 0.026, 10, 40, Math.PI), hatM);
    for (const s of [1, -1]) {
      const ear = group(head, s * 0.2, 0.5, 0); ear.rotation.z = -s * 0.2;
      mesh(ear, new T.CapsuleGeometry(0.1, 0.38, 8, 20), hatM, 0, 0.25, 0).scale.z = 0.45;
      mesh(ear, new T.CapsuleGeometry(0.055, 0.3, 8, 16), glowMat(c.glow, 0.8), 0, 0.25, 0.03).scale.z = 0.45;
    }
  } else if (cfg.hat === 'halo') {
    const halo = mesh(head, new T.TorusGeometry(0.34, 0.036, 14, 56), glowMat(c.hatColor, 0.9), 0, 0.82, 0); halo.rotation.x = Math.PI / 2 - 0.25;
  }

  return { root, body, chest, head, arms, legs, wings, baseY: 0.7 + lift };
}

// ===== Dances (128 BPM) =====
function pose(rig, dance, t, still) {
  const beat = still ? 0 : t * (128 / 60), w = beat * Math.PI;
  const s1 = Math.sin(w), bounce = Math.abs(s1);
  const [L, R] = rig.arms;
  const arm = (a, side, out, fwd, bend, bendFwd = 0) => {
    a.shoulder.rotation.set(-fwd, 0, side * out); a.elbow.rotation.set(-bendFwd, 0, side * bend);
  };
  // Bend the knees by `d`, keeping both feet planted under the hips.
  const squat = d => {
    const a = Math.acos(1 - d / 0.6);
    rig.legs.forEach(l => { l.hip.rotation.set(-a, 0, 0); l.knee.rotation.set(a, 0, 0); });
    rig.body.position.y = rig.baseY - 0.3 * (1 - Math.cos(a));
  };
  rig.body.position.x = 0; rig.body.rotation.set(0, 0, 0); rig.chest.rotation.set(0, 0, 0);
  if (dance === 'fistpump') {
    squat(bounce * 0.07);
    arm(R, -1, 2.5 + bounce * 0.3, 0, 0.75 - bounce * 0.65); arm(L, 1, 0.5, 0.2, -0.9, 0.9);
    rig.chest.rotation.z = s1 * 0.05; rig.head.rotation.set(bounce * 0.12, 0.12, 0);
  } else if (dance === 'shuffle') {
    squat(0.03);
    rig.legs.forEach((l, i) => {
      const k = Math.sin(w + i * Math.PI), up = Math.max(0, k);
      l.hip.rotation.x = -up * 1.0 - Math.min(0, k) * 0.35; l.knee.rotation.x = up * 1.25 + 0.1;
    });
    rig.body.position.y += bounce * 0.05; rig.body.position.x = Math.sin(w / 2) * 0.14;
    arm(L, 1, 0.45, s1 * 0.8, 0, 1.2); arm(R, -1, 0.45, -s1 * 0.8, 0, 1.2);
    rig.chest.rotation.y = s1 * 0.16; rig.head.rotation.set(0.05, -s1 * 0.1, 0);
  } else if (dance === 'wave') {
    squat(bounce * 0.05);
    const sway = Math.sin(w / 2);
    arm(L, 1, 2.55 - sway * 0.28, 0, 0.25 - sway * 0.3); arm(R, -1, 2.55 + sway * 0.28, 0, 0.25 + sway * 0.3);
    rig.chest.rotation.z = -sway * 0.09; rig.head.rotation.set(-0.06, 0, -sway * 0.1);
  } else {
    squat(bounce * 0.09);
    arm(L, 1, 0.65 + bounce * 0.12, 0.1, 1.5 + s1 * 0.25, 0.4); arm(R, -1, 0.65 + bounce * 0.12, 0.1, 1.5 - s1 * 0.25, 0.4);
    rig.chest.rotation.set(0, s1 * 0.09, 0); rig.head.rotation.set(bounce * 0.1, 0, Math.sin(w / 2) * 0.09);
  }
  rig.wings.forEach(({ g, side }) => { g.rotation.y = side * (0.35 + (still ? 0 : Math.sin(w) * 0.22)); });
}

// ===== Stage =====
const SCENES = {
  lasers: { sky: ['#150a35', '#3a1168', '#12061f'], floor: '#1d1236', key: '#ffffff', rim: ['#ff2d92', '#00e5ff'] },
  sunset: { sky: ['#40246e', '#f0567a', '#ffb45e'], floor: '#b8714c', key: '#ffe9d0', rim: ['#ff8a1f', '#ff2d92'] },
  warehouse: { sky: ['#0b1018', '#26364a', '#0a0d13'], floor: '#2a313c', key: '#e6f0ff', rim: ['#ffb27f', '#7fa6ff'] },
  forest: { sky: ['#04191d', '#0f5a51', '#0a2a22'], floor: '#17382b', key: '#eafff2', rim: ['#7fe9ff', '#b67fff'] },
};

function buildStage(T, cfg) {
  const def = SCENES[cfg.scene], glow = hexOf('glow', cfg), g = new T.Group(), beams = [];
  const cv = document.createElement('canvas'); cv.width = 16; cv.height = 512;
  const x = cv.getContext('2d'), grad = x.createLinearGradient(0, 0, 0, 512);
  def.sky.forEach((hex, i) => grad.addColorStop([0, 0.52, 1][i], hex));
  x.fillStyle = grad; x.fillRect(0, 0, 16, 512);
  const sky = new T.CanvasTexture(cv); sky.colorSpace = T.SRGBColorSpace;

  const floor = new T.Mesh(new T.CylinderGeometry(1.15, 1.25, 0.12, 64), new T.MeshStandardMaterial({ color: def.floor, roughness: 0.45 }));
  floor.position.y = -0.1; floor.receiveShadow = true; g.add(floor);
  const ring = new T.Mesh(new T.TorusGeometry(1.16, 0.02, 8, 96), new T.MeshBasicMaterial({ color: glow })); ring.rotation.x = Math.PI / 2; ring.position.y = -0.04; g.add(ring);

  const add = (geo, m, px, py, pz) => { const o = new T.Mesh(geo, m); o.position.set(px, py, pz); g.add(o); return o; };
  if (cfg.scene === 'lasers' || cfg.scene === 'warehouse') {
    const hexes = cfg.scene === 'lasers' ? ['#ff2d92', '#00e5ff', '#2f6bff', '#9d5cff'] : ['#dfeaff', glow];
    for (let i = 0; i < 8; i++) {
      const geo = new T.CylinderGeometry(cfg.scene === 'lasers' ? 0.018 : 0.03, cfg.scene === 'lasers' ? 0.018 : 0.45, 9, 16, 1, true); geo.translate(0, -4.5, 0);
      const b = add(geo, new T.MeshBasicMaterial({ color: hexes[i % hexes.length], transparent: true, opacity: cfg.scene === 'lasers' ? 0.6 : 0.09, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide }), (i - 3.5) * 0.65, 4.6, -2.6);
      beams.push({ o: b, i });
    }
  } else if (cfg.scene === 'sunset') {
    add(new T.CircleGeometry(1.35, 64), new T.MeshBasicMaterial({ color: '#ffe9a0' }), 0, 1.5, -5);
    for (const [px, r, hex] of [[-3.2, 1.9, '#7c3560'], [3.4, 2.2, '#8f3d5f'], [0.5, 1.2, '#a34a5e']]) add(new T.ConeGeometry(r, r * 0.9, 5), new T.MeshBasicMaterial({ color: hex }), px, -0.1, -4.2);
  } else {
    for (const [px, pz, k] of [[-1.9, -2.2, 1], [-2.9, -3.2, 1.3], [2, -2.4, 1.1], [3, -3.4, 1.35], [-0.9, -4, 1.2], [1, -4.2, 1.3]]) for (let i = 0; i < 3; i++)
      add(new T.ConeGeometry((0.75 - i * 0.17) * k, 1.1 * k, 9), new T.MeshStandardMaterial({ color: ['#12463a', '#17594a', '#1d6d58'][i], roughness: 1 }), px, (0.6 + i * 0.6) * k, pz);
    for (let i = 0; i < 26; i++) beams.push({ fly: add(new T.SphereGeometry(0.022, 8, 6), new T.MeshBasicMaterial({ color: i % 2 ? '#e8ff9a' : glow }), Math.sin(i * 7.3) * 2.2, 0.4 + (i * 0.37) % 2.8, -1.2 - (i % 5) * 0.4), i });
  }

  const key = new T.DirectionalLight(def.key, 2.1); key.position.set(1.6, 4, 4); key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024); key.shadow.normalBias = 0.03;
  Object.assign(key.shadow.camera, { left: -1.6, right: 1.6, top: 2.8, bottom: -1.2, near: 1, far: 9 });
  g.add(key, new T.HemisphereLight('#ffffff', '#a99bbd', 1.7));
  def.rim.forEach((hex, i) => { const l = new T.PointLight(hex, 16, 9); l.position.set(i ? 2.1 : -2.1, 2.1, -0.9); g.add(l); });

  const animate = t => beams.forEach(({ o, fly, i }) => {
    if (o) { o.rotation.z = Math.sin(t * 0.7 + i * 0.9) * 0.45; o.rotation.x = 0.12 * Math.cos(t * 0.5 + i); }
    else fly.position.y = 0.4 + ((i * 0.37 + t * 0.12) % 2.8);
  });
  return { g, sky, animate };
}

function dispose(obj) {
  obj.traverse(o => {
    o.geometry?.dispose();
    for (const m of [].concat(o.material || [])) { m.map?.dispose(); m.dispose(); }
    if (o.isInstancedMesh || o.isLight) o.dispose();
  });
}

/**
 * Mount an interactive avatar in `host` (drag or arrow keys to turn it).
 * Returns { update(cfg), setDancing(bool), portrait() → Promise<Blob>, destroy() }.
 */
export async function createRaveStage(host, initial, { dancing = true } = {}) {
  const T = await import('three');
  // Used for the shirt number; a missing web font just falls back.
  await document.fonts?.load('800 175px "Bricolage Grotesque"').catch(() => {});

  const renderer = new T.WebGLRenderer({ antialias: true });
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = T.PCFSoftShadowMap;
  renderer.toneMapping = T.NeutralToneMapping;
  const canvas = renderer.domElement;
  canvas.style.cssText = 'display:block;width:100%;height:100%;cursor:grab;touch-action:pan-y;outline-offset:-3px';
  canvas.tabIndex = 0; canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', '3D avatar preview. Use left and right arrow keys to rotate.');
  host.appendChild(canvas);

  const scene = new T.Scene(), camera = new T.PerspectiveCamera(30, 1, 0.1, 40);
  let cfg, rig, stage, yaw = 0, moving = dancing, t = 0, last = 0, raf = 0, dead = false;

  // Face photos load in the background; the cartoon face stands in until then,
  // and for good if the photo is gone.
  const faces = new Map(); // url → { img, done }
  const loadFace = url => {
    if (!faces.has(url)) {
      const img = new Image(), entry = { img: null };
      img.crossOrigin = 'anonymous'; img.src = url;
      entry.done = img.decode().then(() => { entry.img = img; if (cfg?.photo === url) update(cfg); },
        err => console.warn('[rave avatar] face photo unavailable', err));
      faces.set(url, entry);
    }
    return faces.get(url);
  };

  const update = next => {
    if (dead) return;
    if (rig) { scene.remove(rig.root); dispose(rig.root); }
    if (!stage || next.scene !== cfg.scene || next.glow !== cfg.glow) {
      if (stage) { scene.remove(stage.g); dispose(stage.g); stage.sky.dispose(); }
      stage = buildStage(T, next); scene.add(stage.g); scene.background = stage.sky;
    }
    cfg = next; rig = buildCharacter(T, cfg, cfg.photo ? loadFace(cfg.photo).img : null); scene.add(rig.root);
  };

  // Fit the whole character (~3.2 tall, ~2.6 wide with arms up) in any aspect.
  const frame = () => {
    const w = host.clientWidth, ht = host.clientHeight;
    if (!w || !ht) return;
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2)); renderer.setSize(w, ht, false);
    camera.aspect = w / ht; camera.fov = 30;
    const half = Math.tan(Math.PI / 12), d = Math.max(1.62 / half, 1.3 / (half * camera.aspect));
    camera.position.set(0, 1.6, d + 0.4); camera.lookAt(0, 1.38, 0); camera.updateProjectionMatrix();
  };
  const ro = new ResizeObserver(frame); ro.observe(host);

  const loop = now => {
    raf = requestAnimationFrame(loop);
    const dt = Math.min((now - last) / 1000, 0.1); last = now;
    if (moving) t += dt;
    pose(rig, cfg.dance, t, !moving); stage.animate(t);
    rig.root.rotation.y = yaw;
    renderer.render(scene, camera);
  };

  let dragX = null;
  const down = e => { dragX = e.clientX; canvas.setPointerCapture(e.pointerId); canvas.style.cursor = 'grabbing'; };
  const move = e => { if (dragX === null) return; yaw += (e.clientX - dragX) * 0.012; dragX = e.clientX; };
  const up = () => { dragX = null; canvas.style.cursor = 'grab'; };
  const keydown = e => { if (e.key === 'ArrowLeft') yaw -= 0.25; else if (e.key === 'ArrowRight') yaw += 0.25; else return; e.preventDefault(); };
  canvas.addEventListener('pointerdown', down); canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up); canvas.addEventListener('keydown', keydown);

  if (initial.photo) await loadFace(initial.photo).done;
  update(initial); frame(); raf = requestAnimationFrame(n => { last = n; loop(n); });

  return {
    update,
    setDancing: v => { moving = v; },
    // Head-and-shoulders shot, since it's mostly seen as a small circle.
    portrait: async (size = 512) => {
      if (cfg.photo) await loadFace(cfg.photo).done;
      return new Promise((resolve, reject) => {
      pose(rig, 'bounce', 0, true); stage.animate(0.6); rig.root.rotation.y = 0.16;
      renderer.setPixelRatio(1); renderer.setSize(size, size, false);
      const y = rig.baseY + 1.13;
      camera.aspect = 1; camera.fov = 26; camera.position.set(0, y + 0.1, 4.7); camera.lookAt(0, y, 0); camera.updateProjectionMatrix();
      renderer.render(scene, camera);
      const out = document.createElement('canvas'); out.width = out.height = size;
      out.getContext('2d').drawImage(canvas, 0, 0, size, size); // same task as render, so the buffer is still valid
      frame();
      out.toBlob(b => b ? resolve(b) : reject(new Error('Could not render portrait')), 'image/jpeg', 0.9);
      });
    },
    destroy: () => {
      dead = true; cancelAnimationFrame(raf); ro.disconnect();
      dispose(scene); stage.sky.dispose(); renderer.dispose(); renderer.forceContextLoss(); canvas.remove();
    },
  };
}
