// Turns a photo into the face of a rave avatar. Everything here runs in the
// browser with MediaPipe; the photo itself is never uploaded. The result is a
// square face texture (see buildCharacter in rave-avatar.js) plus a matching
// skin tone, hair colour and hairstyle.

const CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const MODELS = 'https://storage.googleapis.com/mediapipe-models';
const SIZE = 512, EYE_LINE = 0.44;

// Landmark indices around the edge of the face, in order.
const OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];

/** An error whose message can be shown to the user as is. */
export class PhotoError extends Error {}

const canvasOf = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
const toHex = rgb => rgb.map(v => Math.round(v).toString(16).padStart(2, '0')).join('');

// Average colour of the samples between two lightness ranks (0 = darkest, 1 = lightest).
function typicalColor(samples, from, to) {
  const byLight = samples.map(c => [c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11, c]).sort((a, b) => a[0] - b[0]);
  const mid = byLight.slice(Math.floor(byLight.length * from), Math.ceil(byLight.length * to)).map(x => x[1]);
  return [0, 1, 2].map(i => mid.reduce((s, c) => s + c[i], 0) / mid.length);
}

async function readPhoto(blob) {
  const url = URL.createObjectURL(blob), img = new Image();
  img.src = url;
  try { await img.decode(); } catch { throw new PhotoError("That image couldn't be opened. Try a JPG or PNG."); } finally { URL.revokeObjectURL(url); }
  const k = Math.min(1, 1024 / Math.max(img.naturalWidth, img.naturalHeight));
  const cv = canvasOf(Math.round(img.naturalWidth * k), Math.round(img.naturalHeight * k));
  cv.getContext('2d', { willReadFrequently: true }).drawImage(img, 0, 0, cv.width, cv.height);
  return cv;
}

/** Resolves to { face: Blob, skin, hair, hairColor }; hair fields may be missing. */
export async function faceFromPhoto(blob) {
  const photo = await readPhoto(blob), { width: W, height: H } = photo;
  const { FilesetResolver, FaceLandmarker, ImageSegmenter } = await import(`${CDN}/vision_bundle.mjs`);
  const files = await FilesetResolver.forVisionTasks(`${CDN}/wasm`);

  const landmarker = await FaceLandmarker.createFromOptions(files, {
    baseOptions: { modelAssetPath: `${MODELS}/face_landmarker/face_landmarker/float16/1/face_landmarker.task` }, runningMode: 'IMAGE', numFaces: 5,
  });
  let faces;
  try { faces = landmarker.detect(photo).faceLandmarks; } finally { landmarker.close(); }
  if (!faces.length) throw new PhotoError("We couldn't find a face. Try a clear, well-lit photo looking at the camera.");

  // The biggest face is the one the photo is of.
  const points = faces.map(f => f.map(p => [p.x * W, p.y * H]));
  const span = f => Math.hypot(f[10][0] - f[152][0], f[10][1] - f[152][1]);
  const f = points.reduce((a, b) => span(b) > span(a) ? b : a);
  if (span(f) < 70) throw new PhotoError('The face is too small in this photo. Try one taken closer up.');

  // Face-aligned axes: origin between the eyes, x along the eye line, y down.
  const [e1, e2] = [f[468], f[473]], ipd = Math.hypot(e2[0] - e1[0], e2[1] - e1[1]);
  const ox = (e1[0] + e2[0]) / 2, oy = (e1[1] + e2[1]) / 2, cos = (e2[0] - e1[0]) / ipd, sin = (e2[1] - e1[1]) / ipd;
  const local = ([x, y]) => [(x - ox) * cos + (y - oy) * sin, -(x - ox) * sin + (y - oy) * cos];
  const left = Math.abs(local(f[1])[0] - local(f[234])[0]), right = Math.abs(local(f[454])[0] - local(f[1])[0]);
  if (Math.min(left, right) / Math.max(left, right) < 0.35) throw new PhotoError('The face is turned sideways. Try a photo looking straight at the camera.');

  const px = photo.getContext('2d').getImageData(0, 0, W, H).data;
  const at = (x, y) => { const i = (Math.min(H - 1, Math.max(0, Math.round(y))) * W + Math.min(W - 1, Math.max(0, Math.round(x)))) * 4; return [px[i], px[i + 1], px[i + 2]]; };
  const skinSamples = [], reach = ipd * 0.06;
  for (const i of [50, 280, 205, 425, 151, 101, 330]) for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++)
    skinSamples.push(at(f[i][0] + dx * reach / 2, f[i][1] + dy * reach / 2));
  const skin = toHex(typicalColor(skinSamples, 0.2, 0.65));

  const chin = local(f[152])[1];
  let hair = {}, fringe = null; // fringe: mask of hair over the forehead
  try {
    const seg = await ImageSegmenter.createFromOptions(files, {
      baseOptions: { modelAssetPath: `${MODELS}/image_segmenter/hair_segmenter/float32/1/hair_segmenter.tflite` },
      runningMode: 'IMAGE', outputCategoryMask: true, outputConfidenceMasks: false,
    });
    try {
      const mask = seg.segment(photo).categoryMask, m = mask.getAsUint8Array(), mw = mask.width, mh = mask.height;
      const samples = [], step = Math.max(1, Math.round(Math.sqrt(mw * mh) / 200));
      let below = 0;
      fringe = canvasOf(mw, mh);
      const fc = fringe.getContext('2d'), fd = fc.createImageData(mw, mh);
      for (let i = 0; i < m.length; i++) if (m[i]) {
        // Full strength above the brows, fading out by eye level.
        const y = local([(i % mw) / mw * W, Math.floor(i / mw) / mh * H])[1] / ipd;
        fd.data[i * 4 + 3] = 255 * Math.min(1, Math.max(0, (-0.1 - y) / 0.3));
      }
      fc.putImageData(fd, 0, 0);
      for (let y = 0; y < mh; y += step) for (let x = 0; x < mw; x += step) if (m[y * mw + x]) {
        const X = x / mw * W, Y = y / mh * H, [lx, ly] = local([X, Y]);
        if (Math.abs(lx) > ipd * 2.6 || ly < -ipd * 3.2) continue; // someone else's hair
        if (ly < ipd * 0.4) samples.push(at(X, Y)); // above the mouth, so beards don't count
        else if (ly > chin * 1.05) below++;
      }
      // Areas in units of ipd², so photo size doesn't matter.
      const unit = (step * W / mw) * (step * H / mh) / (ipd * ipd);
      if (samples.length * unit < 0.35) hair = { hair: 'none' };
      else hair = { hair: below * unit > 0.6 ? 'long' : 'short', hairColor: toHex(typicalColor(samples, 0.1, 0.5)) };
      mask.close();
    } finally { seg.close(); }
  } catch (err) { console.warn('[rave avatar] hair matching skipped', err); }

  // Texture: the head seen from the front, 1 unit = SIZE px, on plain skin.
  const scale = Math.min(0.345 / ipd, 0.52 / chin) * SIZE;
  const place = p => { const [x, y] = local(p); return [SIZE / 2 + x * scale, SIZE * EYE_LINE + y * scale]; };
  const cut = canvasOf(SIZE, SIZE), c = cut.getContext('2d');
  const oval = OVAL.map(i => place(f[i])), mx = oval.reduce((s, p) => s + p[0], 0) / oval.length, my = oval.reduce((s, p) => s + p[1], 0) / oval.length;
  // Feathered edge from nested outlines (Safari has no canvas blur filter).
  const N = 20;
  for (let i = 0; i < N; i++) {
    const k = 1 - i * 0.011;
    c.globalAlpha = 1 / (N - i);
    c.beginPath(); oval.forEach(([x, y]) => c.lineTo(mx + (x - mx) * k, my + (y - my) * k)); c.fill();
  }
  c.globalAlpha = 1; c.globalCompositeOperation = 'source-in';
  c.setTransform(cos * scale, -sin * scale, sin * scale, cos * scale,
    SIZE / 2 - (ox * cos + oy * sin) * scale, SIZE * EYE_LINE - (-ox * sin + oy * cos) * scale);
  c.imageSmoothingQuality = 'high'; c.drawImage(photo, 0, 0);
  // The avatar has its own hair, so wipe the real one off the forehead.
  if (fringe) {
    c.globalCompositeOperation = 'destination-out';
    const d = ipd * 0.05;
    for (const [dx, dy] of [[0, 0], [d, 0], [-d, 0], [0, d], [d, d], [-d, d]]) c.drawImage(fringe, dx, dy, W, H);
  }
  const out = canvasOf(SIZE, SIZE), o = out.getContext('2d');
  o.fillStyle = '#' + skin; o.fillRect(0, 0, SIZE, SIZE); o.drawImage(cut, 0, 0);
  const face = await new Promise(r => out.toBlob(r, 'image/jpeg', 0.92));
  if (!face) throw new Error('Could not encode face');

  return { face, skin, ...hair };
}
