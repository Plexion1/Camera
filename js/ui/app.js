// Camera Lab UI: viewer with look-around / zoom / tap-to-focus, stage tabs, and the control panels.
import { Engine } from '../engine/engine.js';
import { BODIES, CFA_LAYOUTS, pitchOf } from '../engine/sensor.js';
import { LENS_DESIGNS, specForFocal, scaleSpec, PROTECTORS, optimalPinhole } from '../engine/lenses.js';
import { IRIS_SHAPES, UDC_PANELS } from '../engine/aperture.js';
import { WB_PRESETS } from '../engine/color.js';
import { GLASSES } from '../engine/glass.js';
import { buildLens, paraxial, cloneSpec } from '../engine/lens.js';
import { autoSemiDiameters } from '../engine/optimize.js';
import { SCENES, buildScene } from '../scenes/index.js';
import { SCENES3D, buildScene3D } from '../scenes3d/index.js';
import { draw as drawTex } from '../scenes/kit.js';
import { CAMERA_PRESETS, SENSOR_SIZES, SHUTTERS, ISOS, fmtShutter, eflFor } from './presets.js';
import * as D from './draw.js';
import { chartProjector, measureColour, measureEdges, tileCropCentre, labToCss, linearize, GREYS } from './chartlab.js';
import { LAYOUT } from '../scenes/testchart.js';

const $ = (s, r = document) => r.querySelector(s);
function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'text') e.textContent = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(3)) if (c !== null && c !== undefined && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
  return e;
}
const fmt = (v, d = 2) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(Math.min(d, 1)) : v.toFixed(d));
const fmtDist = (mm) => (!isFinite(mm) || mm > 5e6 ? '∞' : mm >= 1000 ? `${fmt(mm / 1000)} m` : `${Math.round(mm)} mm`);
const fmtNits = (v) => (v >= 1e6 ? `${(v / 1e6).toFixed(1)} million` : v >= 1e4 ? `${Math.round(v / 1000)} thousand` : v >= 10 ? Math.round(v).toString() : v >= 0.1 ? v.toFixed(2) : v.toExponential(1));

// ------------------------------------------------------------------------------------------ state
const engine = new Engine({});
const S = {
  preset: 'phone', bodyId: 'phoneMain', body: { ...BODIES.phoneMain }, sizeId: 'preset',
  design: 'phone5p', efl: 6.8, N: 1.8, customSpec: null, customEfl: null,
  focus: { mode: 'auto', dist: 2000, u: 0.5, v: 0.5 },
  pinhole: { on: false, D: 0.3, f: 50 },
  iris: { shape: 'blades', blades: 7, roundness: 0.3, rotation: 0, custom: null },
  protector: { type: 'none', gap: 0.3, dirt: { smudge: 0, scratches: 0, dust: 0, smudgeAngle: 30, seed: 3 } },
  udc: { panel: null, displayOn: false, nits: 400, pwmHz: 240, pwmDuty: 0.5, leak: 0.02, color: 'white' },
  exposure: { mode: 'auto', ev: 0, shutter: 1 / 125, iso: 100, tempC: 30 },
  isp: { wb: 'auto', tone: 'standard', toneMode: 'hue', saturation: 1, sharpen: 0.3, nr: 0.25, demosaic: 'mhc', corrections: { distortion: true, vignetting: true }, hdr: { mode: 'off', frames: 3, stops: 2 }, ltm: -1 },
  scene: { kind: '3d', id: 'room', params: {}, view: 0 },
  pose: null, crop: null, stage: 'final', auto: true, previewQ: 'draft', shotQ: 'standard', upload: null,
};
let R = null, prevFinal = null, lastCam = null, sceneCache = { key: '', scene: null };

function applyPreset(id) {
  const p = CAMERA_PRESETS.find((x) => x.id === id);
  S.preset = id; S.bodyId = p.body; S.body = { ...BODIES[p.body] }; S.sizeId = 'preset';
  S.design = p.design; S.efl = eflFor(p.body, p.eq); S.N = p.N; S.customSpec = null;
  S.pinhole.on = !!p.pinhole;
  if (p.pinhole) { S.pinhole.f = S.efl; S.pinhole.D = +optimalPinhole(S.efl).toFixed(3); }
  S.protector = { type: p.protector || 'none', gap: 0.3, dirt: { smudge: 0, scratches: 0, dust: 0, smudgeAngle: 30, seed: 3, ...(p.dirt || {}) } };
  S.udc.panel = p.udc || null;
  // phones and pinholes have a fixed round hole; interchangeable lenses have blades (cine lenses many, rounded)
  const fixedHole = p.group === 'Phones' || p.group === 'Under-display cameras' || p.pinhole;
  S.iris = { shape: 'blades', blades: 7, roundness: 0.3, rotation: 0, custom: S.iris.custom, ...(fixedHole ? { shape: 'circle' } : {}), ...(p.iris || {}) };
  S.isp.ltm = -1;
}

// ------------------------------------------------------------------------------------------ config builders
function lensSpec() {
  if (S.customSpec) return S.customEfl && Math.abs(S.customEfl - S.efl) > 1e-6 ? scaleSpec(S.customSpec, S.efl / S.customEfl) : S.customSpec;
  return specForFocal(S.design, S.efl);
}
function cameraCfg(focusDist) {
  const lens = S.pinhole.on ? { pinhole: { D: S.pinhole.D, f: S.pinhole.f }, fNumber: S.pinhole.f / S.pinhole.D, focusDist: 1e9 } : { spec: lensSpec(), fNumber: S.N, focusDist };
  const col = { white: [1, 1, 1], red: [1, 0, 0], green: [0, 1, 0], blue: [0, 0, 1], black: [0, 0, 0] }[S.udc.color] || [1, 1, 1];
  return {
    body: S.body, lens, iris: S.iris, protector: S.protector,
    udc: S.udc.panel ? { panel: S.udc.panel, displayOn: S.udc.displayOn, nits: S.udc.nits, pwmHz: S.udc.pwmHz, pwmDuty: S.udc.pwmDuty, leak: S.udc.leak, color: col } : { panel: null },
  };
}
function camNow() { try { return engine.camera(cameraCfg(S.focus.mode === 'manual' ? S.focus.dist : (R?.focusUsed || 2000))); } catch (e) { console.warn(e); return null; } }
function getScene(cam) {
  if (S.scene.kind === '3d') {
    const key = JSON.stringify(['3d', S.scene.id, S.scene.params, SCENES3D[S.scene.id].upload ? S.uploadId || 0 : 0]);
    if (sceneCache.key !== key) sceneCache = { key, scene: buildScene3D(S.scene.id, S.scene.params, { image: S.upload }) };
    return sceneCache.scene;
  }
  const k = cam.k, b = S.body;
  const key = JSON.stringify(['2d', S.scene.id, S.scene.params, (b.w / k).toFixed(5), (b.h / k).toFixed(5), !!S.upload]);
  if (sceneCache.key !== key) sceneCache = { key, scene: buildScene(S.scene.id, S.scene.params, { hTan: b.w / 2 / k, vTan: b.h / 2 / k }, { image: S.upload }) };
  return sceneCache.scene;
}
/** a viewpoint with `fit` puts the camera on its line of sight at the distance where fit.w × fit.h fills the frame */
function fitView(v) {
  const b = S.body, f = S.pinhole.on ? S.pinhole.f : S.efl;
  const d = Math.max(v.fit.w / (b.w / f), v.fit.h / (b.h / f)) * (v.fit.margin ?? 1.05);
  const y = (v.yaw * Math.PI) / 180, p = (v.pitch * Math.PI) / 180;
  const dir = [Math.sin(y) * Math.cos(p), Math.sin(p), Math.cos(y) * Math.cos(p)];
  v.pos = v.fit.center.map((c, i) => c - dir[i] * d);
  v.focus = d;
}
function ensurePose(scene) {
  if (S.scene.kind !== '3d') return null;
  const v = scene.views[S.scene.view] || scene.views[0];
  if (v.fit) {
    const key = `${S.pinhole.on ? S.pinhole.f : S.efl.toFixed(4)}:${S.body.w}:${S.body.h}`;
    if (v.fitKey !== key) { fitView(v); v.fitKey = key; S.pose = null; }
  }
  if (!S.pose) S.pose = { pos: [...v.pos], yaw: v.yaw, pitch: v.pitch, roll: v.roll || 0 };
  return S.pose;
}
function ispCfg() {
  const isp = { ...S.isp, corrections: { ...S.isp.corrections } };
  isp.ltm = S.isp.ltm >= 0 ? { strength: S.isp.ltm } : undefined;
  if (S.scene.kind !== '3d' && isp.wb === 'auto') isp.wb = 'scene';
  return isp;
}

// ------------------------------------------------------------------------------------------ rendering
let renderTimer = 0, busy = false, wantShot = false;
function changed(now = false) {
  updateSummaries();
  if (!S.auto && !now) return;
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => render(S.previewQ), now ? 0 : 350);
}
async function render(quality) {
  clearTimeout(renderTimer);
  const t0 = performance.now();
  setProgress(0.02, 'Getting ready');
  try {
    const cam0 = engine.camera(cameraCfg(S.focus.mode === 'manual' ? S.focus.dist : 2000));
    const scene = getScene(cam0);
    const pose = ensurePose(scene);
    let focusDist = S.focus.dist;
    if (S.pinhole.on) focusDist = 1e9;
    else if (S.focus.mode === 'auto') {
      if (scene.type === '3d') {
        const v = scene.views[S.scene.view];
        // a viewpoint can name its subject distance; a tap on the photo overrides it
        const moved = v ? Math.hypot(pose.pos[0] - v.pos[0], pose.pos[1] - v.pos[1], pose.pos[2] - v.pos[2]) : Infinity;
        if (!S.focus.tapped && v?.focus && moved < 0.1 * v.focus) focusDist = v.focus;
        else focusDist = await engine.probe({ camera: cameraCfg(2000), scene, pose }, S.focus.u, S.focus.v);
        if (!isFinite(focusDist) || focusDist <= 0) focusDist = v?.focus || 1e7;
        focusDist = Math.min(1e7, focusDist);
      } else focusDist = scene.focusDist || 2000;
    }
    const camera = cameraCfg(focusDist);
    const cfg = {
      camera, scene, pose, exposure: { ...S.exposure }, isp: ispCfg(), quality,
      view: S.crop ? { mode: 'native', roi: S.crop } : { mode: 'fit' }, seed: 1,
    };
    busy = true; $('#shoot').disabled = false;
    const r = await engine.render(cfg, (txt, f) => setProgress(f, txt));
    r.focusUsed = focusDist; r.quality = quality; r.wall = performance.now() - t0;
    if (R && R.post) prevFinal = { data: R.post.final, w: R.post.w, h: R.post.h };
    R = r; lastCam = r.cam;
    show();
    setProgress(1, '');
    updateInfo();
  } catch (e) {
    if (String(e.message || e).includes('cancelled')) return;
    console.error(e);
    toast(`Something went wrong: ${String(e.message || e).split('\n')[0]}`, 5000);
    setProgress(1, '');
  } finally { busy = false; }
}
function setProgress(f, txt) {
  const p = $('#prog');
  p.style.width = `${Math.round(f * 100)}%`;
  p.classList.toggle('idle', f >= 1);
  if (txt) $('#status').textContent = txt;
  else if (f >= 1) $('#status').textContent = '';
}

// ------------------------------------------------------------------------------------------ viewer
const view = { img: null, rect: null };
function stageImage() {
  if (!R) return null;
  const P = R.post;
  switch (S.stage) {
    case 'optical': return { data: P.optical, w: P.ow, h: P.oh };
    case 'raw': return { data: P.raw, w: P.w, h: P.h, pixel: true };
    case 'scene': return { data: R.scenePreview.data, w: R.scenePreview.w, h: R.scenePreview.h };
    case 'lum': {
      if (!R.meterMap) return { data: R.scenePreview.data, w: R.scenePreview.w, h: R.scenePreview.h };
      const m = D.luminanceMap(R.meterMap.Y, R.meterMap.w, R.meterMap.h);
      view.lum = m;
      return { data: m.data, w: R.meterMap.w, h: R.meterMap.h };
    }
    default: return { data: P.final, w: P.w, h: P.h };
  }
}
function toCanvas(img) {
  const c = document.createElement('canvas'); c.width = img.w; c.height = img.h;
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.data), img.w, img.h), 0, 0);
  return c;
}
function show(img) {
  const src = img || stageImage();
  if (src) { view.img = toCanvas(src); view.pixel = !!src.pixel; }
  paint();
  $('#lumlegend').hidden = S.stage !== 'lum' || !view.lum;
  if (S.stage === 'lum' && view.lum) {
    const { lo, hi } = view.lum;
    $('#lumlo').textContent = `${fmtNits(10 ** lo)} cd/m²`; $('#lumhi').textContent = `${fmtNits(10 ** hi)} cd/m²`;
  }
}
function paint() {
  const cv = $('#view'), box = cv.parentElement;
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const W = box.clientWidth, H = box.clientHeight;
  cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  const g = cv.getContext('2d');
  g.fillStyle = '#0b0c0d'; g.fillRect(0, 0, cv.width, cv.height);
  if (!view.img) return;
  const ar = view.img.width / view.img.height;
  let w = W, h = W / ar;
  if (h > H) { h = H; w = H * ar; }
  const x = (W - w) / 2, y = (H - h) / 2;
  view.rect = { x, y, w, h };
  g.imageSmoothingEnabled = !view.pixel && w < view.img.width * 2.5;
  g.imageSmoothingQuality = 'high';
  g.drawImage(view.img, x * dpr, y * dpr, w * dpr, h * dpr);
  if (CL.show && CL.res && CL.forR === R && S.stage === 'final' && R) {
    // outline the regions the chart measurements read (photo pixels -> screen)
    const sx = (w * dpr) / R.post.w, sy = (h * dpr) / R.post.h;
    const box = (b, col) => { g.strokeStyle = col; g.strokeRect(x * dpr + b.x0 * sx, y * dpr + b.y0 * sy, (b.x1 - b.x0 + 1) * sx, (b.y1 - b.y0 + 1) * sy); };
    g.lineWidth = Math.max(1, dpr);
    for (const p of CL.res.colour?.patches || []) if (p) box(p.box, '#ffd400');
    for (const q of CL.res.colour?.greys || []) if (q) box(q.box, '#00e0ff');
    for (const e of CL.res.edges) box(e.box, '#ff3b8b');
  }
}
function toast(msg, ms = 2200) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('on'), ms);
}
function hud() {
  const H = $('#hud'); H.replaceChildren();
  if (!R) return;
  const ex = R.exposure, info = R.cam.info;
  const N = S.pinhole.on ? S.pinhole.f / S.pinhole.D : S.N;
  const add = (t, cls) => H.append(el('span', { class: cls }, t));
  add(`${fmtShutter(ex.t)} · f/${fmt(N, 1)} · ISO ${ex.iso}`);
  add(`${Math.round(info.eq35)} mm equiv.`, 'opt');
  if (R.calibration?.awb) add(`white balance ${Math.round(R.calibration.awb.cct)} K`, 'opt');
  const hd = R.post.stats.hdr;
  if (hd && hd.plan.length > 1) add(`HDR ${hd.plan.length} frames`);
  const clip = R.post.stats.clipFrac;
  if (clip > 0.002) add(`${(clip * 100).toFixed(1)}% blown out`, 'warn');
  if (ex.flicker) add('lights flicker: banding possible', 'warn');
  add(`${R.quality} · ${(R.wall / 1000).toFixed(1)} s`);
}

// pointer interaction: drag = look around (3D) or pan the 100% crop; wheel / pinch = zoom; tap = focus + measure
const ptrs = new Map();
let drag = null, previewBusy = false, previewWant = false;
function imgUV(cx, cy) {
  const r = view.rect, box = $('#view').getBoundingClientRect();
  if (!r) return null;
  const u = (cx - box.left - r.x) / r.w, v = (cy - box.top - r.y) / r.h;
  return u >= 0 && u <= 1 && v >= 0 && v <= 1 ? [u, v] : null;
}
function frameUV(u, v) {
  // image (u, v) -> whole-sensor (u, v), accounting for a 100% crop
  if (!R || R.geometry.mode !== 'native') return [u, v];
  const G = R.geometry, b = S.body;
  return [((G.dpx0 ?? G.px0) + u * G.pw) / b.resX, ((G.dpy0 ?? G.py0) + v * G.ph) / b.resY];
}
async function livePreview() {
  if (previewBusy) { previewWant = true; return; }
  previewBusy = true;
  try {
    const cam = engine.camera(cameraCfg(2000));
    const scene = getScene(cam);
    const p = await engine.preview3d({ camera: cameraCfg(2000), scene, pose: S.pose }, 200);
    if (drag || previewWant) show({ data: p.data, w: p.w, h: p.h });
  } catch (e) { /* superseded */ }
  previewBusy = false;
  if (previewWant) { previewWant = false; livePreview(); }
}
function setupViewer() {
  const box = $('.viewer');
  box.addEventListener('pointerdown', (e) => {
    box.setPointerCapture(e.pointerId);
    ptrs.set(e.pointerId, [e.clientX, e.clientY]);
    if (ptrs.size === 1) drag = { x: e.clientX, y: e.clientY, moved: 0, pose: S.pose ? JSON.parse(JSON.stringify(S.pose)) : null, crop: S.crop ? [...S.crop] : null };
    if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; drag = { pinch: Math.hypot(a[0] - b[0], a[1] - b[1]), efl: S.efl, moved: 99 }; }
  });
  box.addEventListener('pointermove', (e) => {
    if (!ptrs.has(e.pointerId) || !drag) return;
    ptrs.set(e.pointerId, [e.clientX, e.clientY]);
    if (drag.pinch && ptrs.size === 2) {
      const [a, b] = [...ptrs.values()];
      zoomTo(drag.efl * Math.hypot(a[0] - b[0], a[1] - b[1]) / drag.pinch, false);
      return;
    }
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    const was = drag.moved;
    drag.moved = Math.max(drag.moved, Math.hypot(dx, dy));
    if (drag.moved < 5) return;
    if (was < 5) engine.cancel(); // free the workers for the live preview
    box.classList.add('dragging');
    if (S.crop && drag.crop && R) {
      const G = R.geometry;
      const sx = G.pw / S.body.resX / (view.rect?.w || 1), sy = G.ph / S.body.resY / (view.rect?.h || 1);
      S.crop = [Math.min(1, Math.max(0, drag.crop[0] - dx * sx)), Math.min(1, Math.max(0, drag.crop[1] - dy * sy))];
      return;
    }
    if (S.scene.kind !== '3d' || !drag.pose || !lastCam) return;
    const degPerPx = (lastCam.info.hfov || 60) / Math.max(200, view.rect?.w || 600);
    S.pose.yaw = drag.pose.yaw - dx * degPerPx;
    S.pose.pitch = Math.max(-85, Math.min(85, drag.pose.pitch + dy * degPerPx));
    livePreview();
  });
  const end = (e) => {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.delete(e.pointerId);
    box.classList.remove('dragging');
    if (ptrs.size > 0) return;
    const d = drag; drag = null;
    if (!d) return;
    if (d.pinch) { changed(); return; }
    if (d.moved < 5) tap(e.clientX, e.clientY);
    else changed();
  };
  box.addEventListener('pointerup', end);
  box.addEventListener('pointercancel', end);
  box.addEventListener('wheel', (e) => { e.preventDefault(); zoomTo(S.efl * Math.exp(-e.deltaY * 0.0015), true); }, { passive: false });
  box.addEventListener('dblclick', (e) => { const uv = imgUV(e.clientX, e.clientY); toggleCrop(uv ? frameUV(...uv) : [0.5, 0.5]); });
  new ResizeObserver(() => paint()).observe(box);
  window.addEventListener('keydown', (e) => {
    if (e.target.closest('input,select,textarea')) return;
    const m = { w: 'fwd', s: 'back', a: 'left', d: 'right', q: 'down', e: 'up' }[e.key.toLowerCase()];
    if (m) { move(m); e.preventDefault(); }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { if (S.pose) { S.pose.yaw += e.key === 'ArrowLeft' ? -3 : 3; livePreview(); changed(); } }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { if (S.pose) { S.pose.pitch += e.key === 'ArrowUp' ? 3 : -3; livePreview(); changed(); } }
  });
}
function zoomTo(efl, render = true) {
  const b = S.body, d = Math.hypot(b.w, b.h);
  const lo = (10 * d) / 43.267, hi = (800 * d) / 43.267;
  S.efl = Math.min(hi, Math.max(lo, efl));
  if (S.pinhole.on) S.pinhole.f = S.efl;
  toast(`${Math.round((S.efl * 43.267) / d)} mm equivalent (${fmt(S.efl, 1)} mm real)`, 1200);
  if (S.scene.kind === '3d') livePreview();
  refreshPanel('lens');
  if (render) changed();
  else { clearTimeout(renderTimer); }
}
function tap(cx, cy) {
  const uv = imgUV(cx, cy);
  if (!uv || !R) return;
  const [u, v] = frameUV(...uv);
  const fm = $('#focusmark'), box = $('.viewer').getBoundingClientRect();
  fm.style.left = `${cx - box.left}px`; fm.style.top = `${cy - box.top}px`;
  fm.classList.add('on'); setTimeout(() => fm.classList.remove('on'), 900);
  let msg = '';
  const mm = R.meterMap;
  if (mm) {
    const i = Math.min(mm.w - 1, Math.floor(u * mm.w)), j = Math.min(mm.h - 1, Math.floor(v * mm.h));
    const Y = mm.Y[j * mm.w + i], dz = mm.depth[j * mm.w + i];
    msg = `Brightness here: ${fmtNits(Y)} cd/m² · ${fmtDist(dz)} away`;
  }
  if (S.focus.mode === 'auto' && !S.pinhole.on) {
    S.focus.u = u; S.focus.v = v; S.focus.tapped = true;
    toast(msg ? `Focusing here. ${msg}` : 'Focusing here', 3200);
    changed(true);
  } else if (msg) toast(msg, 3200);
}
function toggleCrop(uv) {
  S.crop = S.crop ? null : uv;
  $('#crop').setAttribute('aria-pressed', S.crop ? 'true' : 'false');
  toast(S.crop ? '100% view: every photosite of the sensor. Drag to move around.' : 'Whole frame', 2000);
  changed(true);
}
function move(dir) {
  if (!S.pose) return;
  const step = 250, y = (S.pose.yaw * Math.PI) / 180;
  const f = [Math.sin(y), 0, Math.cos(y)], r = [Math.cos(y), 0, -Math.sin(y)];
  const p = S.pose.pos;
  const d = { fwd: [f, 1], back: [f, -1], left: [r, -1], right: [r, 1] }[dir];
  if (d) for (let k = 0; k < 3; k++) p[k] += d[0][k] * d[1] * step;
  if (dir === 'up') p[1] += 150; if (dir === 'down') p[1] = Math.max(80, p[1] - 150);
  livePreview(); changed();
}

// ------------------------------------------------------------------------------------------ control builders
function slider({ label, min, max, step = 0.01, get, set, show = (v) => fmt(v), log = false, onDone }) {
  const toPos = (v) => (log ? Math.log(v / min) / Math.log(max / min) : (v - min) / (max - min));
  const fromPos = (p) => (log ? min * (max / min) ** p : min + p * (max - min));
  const b = el('b', {}, show(get()));
  const inp = el('input', { type: 'range', min: 0, max: 1000, step: 1, 'aria-label': label });
  inp.value = Math.round(toPos(get()) * 1000);
  inp.addEventListener('input', () => {
    let v = fromPos(inp.value / 1000);
    if (!log && step) v = Math.round(v / step) * step;
    set(v); b.textContent = show(v);
  });
  inp.addEventListener('change', () => { (onDone || (() => changed()))(); });
  return el('div', { class: 'row' }, el('label', {}, label, b), inp);
}
function select({ label, options, get, set }) {
  const s = el('select', { 'aria-label': label });
  const list = Array.isArray(options) ? options : Object.entries(options);
  let lastGroup = null, parent = s;
  for (const o of list) {
    const [v, t, grp] = Array.isArray(o) ? o : [o.value, o.label];
    if (grp && grp !== lastGroup) { parent = el('optgroup', { label: grp }); s.append(parent); lastGroup = grp; }
    parent.append(el('option', { value: v }, t));
  }
  s.value = String(get());
  s.addEventListener('change', () => { set(s.value); changed(); });
  return el('div', { class: 'row' }, label ? el('label', {}, label) : null, s);
}
function toggle({ label, get, set }) {
  const i = el('input', { type: 'checkbox' }); i.checked = !!get();
  i.addEventListener('change', () => { set(i.checked); changed(); });
  return el('label', { class: 'tog' }, label, i);
}
function chips(options, get, set, label) {
  const box = el('div', { class: 'chips', role: 'group', 'aria-label': label || '' });
  for (const [v, t] of options) {
    const b = el('button', { type: 'button', 'aria-pressed': String(get() === v) }, t);
    b.addEventListener('click', () => { set(v); for (const x of box.children) x.setAttribute('aria-pressed', String(x === b)); changed(); });
    box.append(b);
  }
  return el('div', { class: 'row' }, label ? el('span', { class: 'lab' }, label) : null, box);
}
const note = (t, est) => el('p', { class: `note${est ? ' est' : ''}` }, t);

// ------------------------------------------------------------------------------------------ panels
const PANELS = {};
function panel(id, title, build) { PANELS[id] = { title, build }; }
function refreshPanel(id) {
  const d = document.getElementById(`p-${id}`);
  if (!d) return;
  const body = d.querySelector('.sec');
  body.replaceChildren(...[PANELS[id].build()].flat().filter(Boolean));
  updateSummaries();
}
function refreshAll() { for (const id of Object.keys(PANELS)) refreshPanel(id); }
function updateSummaries() {
  const cam = camNow();
  const set = (id, t) => { const s = document.querySelector(`#p-${id} summary small`); if (s) s.textContent = t; };
  const b = S.body;
  set('camera', `${(b.resX * b.resY / 1e6).toFixed(0)} MP · ${CFA_LAYOUTS[b.cfa]?.name.split(' (')[0] || b.cfa}`);
  if (cam) set('lens', S.pinhole.on ? `pinhole ${S.pinhole.D} mm` : `${fmt(S.efl, 1)} mm (${Math.round(cam.info.eq35)} equiv.) f/${fmt(S.N, 1)}`);
  set('aperture', IRIS_SHAPES[S.iris.shape] || S.iris.shape);
  set('protector', PROTECTORS[S.protector.type]?.name || 'none');
  set('udc', S.udc.panel ? `${UDC_PANELS[S.udc.panel].name.split(' (')[0]} · screen ${S.udc.displayOn ? 'on' : 'off'}` : 'no screen over the camera');
  set('exposure', `${S.exposure.mode} · HDR ${S.isp.hdr.mode}`);
  set('look', `${S.isp.tone} · WB ${S.isp.wb}`);
  set('scene', S.scene.kind === '3d' ? SCENES3D[S.scene.id].name.split(' (')[0] : SCENES.find((x) => x.id === S.scene.id)?.name);
}

panel('camera', 'Camera & sensor', () => {
  const b = S.body;
  const presetOpts = CAMERA_PRESETS.map((p) => [p.id, p.name, p.group]);
  const out = [
    select({ label: 'Camera', options: presetOpts, get: () => S.preset, set: (v) => { applyPreset(v); S.pose && null; refreshAll(); } }),
  ];
  if (b.note) out.push(note(b.note, /estimat/i.test(b.note)));
  out.push(select({ label: 'Sensor size', options: [['preset', `As built (${b.w.toFixed(1)} × ${b.h.toFixed(1)} mm)`], ...Object.entries(SENSOR_SIZES).map(([k, s]) => [k, s.name])], get: () => S.sizeId,
    set: (v) => {
      S.sizeId = v; const base = BODIES[S.bodyId];
      const sz = v === 'preset' ? base : SENSOR_SIZES[v];
      const mp = (b.resX * b.resY) / 1e6, pitch0 = pitchOf(base);
      b.w = sz.w; b.h = sz.h;
      b.resX = Math.round(Math.sqrt((mp * 1e6 * b.w) / b.h)); b.resY = Math.round((b.resX * b.h) / b.w);
      b.fullWell = Math.round(base.fullWell * (pitchOf(b) / pitch0) ** 2);
      refreshAll();
    } }));
  out.push(slider({ label: 'Resolution', min: 1, max: 200, log: true, get: () => (b.resX * b.resY) / 1e6, show: (v) => `${v < 10 ? v.toFixed(1) : Math.round(v)} MP · ${pitchOf({ w: b.w, resX: Math.sqrt((v * 1e6 * b.w) / b.h) }).toFixed(2)} µm pixels`,
    set: (v) => {
      const base = BODIES[S.bodyId], p0 = pitchOf(b), fw0 = b.fullWell;
      b.resX = Math.round(Math.sqrt((v * 1e6 * b.w) / b.h)); b.resY = Math.round((b.resX * b.h) / b.w);
      b.fullWell = Math.round(fw0 * (pitchOf(b) / p0) ** 2); void base;
    } }));
  out.push(select({ label: 'Colour filter pattern', options: Object.entries(CFA_LAYOUTS).map(([k, l]) => [k, l.name]), get: () => b.cfa, set: (v) => { b.cfa = v; } }));
  out.push(toggle({ label: 'Back-side illuminated (better in low light)', get: () => b.bsi !== false, set: (v) => { b.bsi = v; } }));
  out.push(select({ label: 'Infrared filter', options: [['standard', 'Standard hot mirror'], ['phone', 'Phone (blue glass, cuts earlier)'], ['weak', 'Weak'], ['none', 'Removed (full-spectrum)']], get: () => b.irCut || 'standard', set: (v) => { b.irCut = v; } }));
  out.push(slider({ label: 'Anti-aliasing (low-pass) filter', min: 0, max: 1, get: () => b.olpf || 0, show: (v) => (v < 0.02 ? 'none' : `${v.toFixed(2)} px`), set: (v) => { b.olpf = v; } }));
  out.push(select({ label: 'Shutter', options: [['rolling', 'Electronic rolling shutter'], ['mechanical', 'Mechanical shutter'], ['global', 'Global shutter']], get: () => b.shutter, set: (v) => { b.shutter = v; if (v === 'global') b.readoutMs = 0; else if (!b.readoutMs) b.readoutMs = 10; refreshPanel('camera'); } }));
  if (b.shutter !== 'global') out.push(slider({ label: 'Sensor readout time', min: 1, max: 40, step: 0.5, get: () => b.readoutMs || 10, show: (v) => `${v.toFixed(1)} ms`, set: (v) => { b.readoutMs = v; } }));
  out.push(slider({ label: 'Full-well capacity', min: 1000, max: 200000, log: true, get: () => b.fullWell, show: (v) => `${Math.round(v).toLocaleString()} electrons`, set: (v) => { b.fullWell = Math.round(v); } }));
  out.push(slider({ label: 'Read noise', min: 0.5, max: 8, get: () => b.readNoise, show: (v) => `${v.toFixed(1)} e⁻`, set: (v) => { b.readNoise = v; } }));
  return out;
});

panel('lens', 'Lens & focus', () => {
  const cam = camNow();
  const d = Math.hypot(S.body.w, S.body.h);
  const out = [];
  out.push(toggle({ label: 'Pinhole instead of a lens', get: () => S.pinhole.on, set: (v) => { S.pinhole.on = v; if (v) { S.pinhole.f = S.efl; S.pinhole.D = +optimalPinhole(S.efl).toFixed(3); } refreshAll(); } }));
  if (S.pinhole.on) {
    out.push(slider({ label: 'Pinhole diameter', min: 0.05, max: 3, log: true, get: () => S.pinhole.D, show: (v) => `${v.toFixed(3)} mm (f/${Math.round(S.pinhole.f / v)})`, set: (v) => { S.pinhole.D = v; } }));
    out.push(el('button', { class: 'btn', type: 'button', onclick: () => { S.pinhole.D = +optimalPinhole(S.pinhole.f).toFixed(3); refreshPanel('lens'); changed(); } }, 'Use the sharpest size (Rayleigh)'));
  } else {
    out.push(select({ label: 'Lens design', options: [...Object.entries(LENS_DESIGNS).map(([k, l]) => [k, l.name]), ...(S.customSpec ? [['custom', 'Your edited lens']] : [])], get: () => (S.customSpec ? 'custom' : S.design),
      set: (v) => { if (v !== 'custom') { S.design = v; S.customSpec = null; } refreshPanel('lens'); } }));
    const ld = LENS_DESIGNS[S.design];
    if (!S.customSpec && ld?.note) out.push(note(ld.note));
    out.push(slider({ label: 'Zoom (focal length)', min: (10 * d) / 43.267, max: (800 * d) / 43.267, log: true, get: () => S.efl, show: (v) => `${fmt(v, 1)} mm · ${Math.round((v * 43.267) / d)} mm equiv.`, set: (v) => { S.efl = v; } }));
    out.push(slider({ label: 'Aperture (f-number)', min: 0.95, max: 32, log: true, get: () => S.N, show: (v) => `f/${fmt(v, 1)}`, set: (v) => { S.N = v; } }));
    if (cam && ld && !S.customSpec) {
      const half = Math.atan(d / 2 / cam.k) * 180 / Math.PI;
      if (half > ld.halfField * 1.08) out.push(note(`This design was made for ±${ld.halfField}° but the sensor sees ±${half.toFixed(0)}°: expect dark, soft corners (that is real).`, true));
    }
  }
  out.push(chips([['auto', 'Autofocus (tap the photo)'], ['manual', 'Manual focus']], () => S.focus.mode, (v) => { S.focus.mode = v; refreshPanel('lens'); }, 'Focus'));
  if (S.focus.mode === 'manual') out.push(slider({ label: 'Focus distance', min: 50, max: 1e7, log: true, get: () => S.focus.dist, show: fmtDist, set: (v) => { S.focus.dist = v; } }));
  else if (R) out.push(note(`Focused at ${fmtDist(R.focusUsed)}.`));
  if (cam) {
    const i = cam.info;
    out.push(el('p', { class: 'note' }, `Depth of field: ${fmtDist(i.near)} to ${fmtDist(i.far)} · hyperfocal ${fmtDist(i.hyperfocal)}`));
  }
  // lens drawing + element editor
  const fig = el('div', { class: 'fig tall' }, el('canvas', { id: 'lensfig', 'aria-label': 'Lens cross-section with traced rays' }));
  out.push(fig);
  out.push(el('div', { class: 'legend' }, el('span', {}, el('i', { style: 'background:#3d9df5' }), 'centre'), el('span', {}, el('i', { style: 'background:#2fbf71' }), '70% field'), el('span', {}, el('i', { style: 'background:#e8533a' }), 'edge of frame'), el('span', {}, el('i', { style: 'background:var(--accent)' }), 'iris')));
  if (!S.pinhole.on) out.push(lensEditor());
  requestAnimationFrame(() => { const c = camNow(); if (c && $('#lensfig')) D.drawLens($('#lensfig'), c, selSurf); });
  return out;
});

let selSurf = -1;
function lensEditor() {
  const det = el('details', { class: 'sub' }, el('summary', {}, 'Edit the glass elements'));
  const spec = cloneSpec(lensSpec());
  const glassOpts = [['AIR', 'air'], ...Object.keys(GLASSES).filter((g) => g !== 'AIR').map((g) => [g, g])];
  const commit = (sp) => { S.customSpec = sp; S.customEfl = S.efl; try { const L = buildLens(sp); const p = paraxial(L); if (isFinite(p.efl) && p.efl > 0) { S.efl = p.efl; S.customEfl = p.efl; } } catch { /* keep */ } refreshPanel('lens'); changed(); };
  const tb = el('tbody');
  spec.surfaces.forEach((s, i) => {
    const num = (key, val, w) => {
      const inp = el('input', { inputmode: 'decimal', value: val === Infinity ? '∞' : +(+val).toPrecision(5), style: w ? `width:${w}` : null, 'aria-label': `${key} of surface ${i + 1}` });
      inp.addEventListener('change', () => {
        const t = inp.value.trim();
        const v = /^(inf|∞|flat)/i.test(t) ? Infinity : parseFloat(t);
        if (!(key === 'r' && v === Infinity) && !isFinite(v)) return;
        const sp = cloneSpec(spec);
        sp.surfaces[i][key] = key === 'r' && Math.abs(v) < 1e-6 ? Infinity : v;
        commit(sp);
      });
      inp.addEventListener('focus', () => { selSurf = i; const c = camNow(); if (c) D.drawLens($('#lensfig'), c, i + (c.specOffset || 0)); });
      return inp;
    };
    const gs = el('select', { 'aria-label': `glass after surface ${i + 1}` }, glassOpts.map(([v, t]) => el('option', { value: v }, t)));
    gs.value = s.glass || 'AIR';
    gs.addEventListener('change', () => { const sp = cloneSpec(spec); sp.surfaces[i].glass = gs.value; commit(sp); });
    const del = el('button', { class: 'btn', type: 'button', title: 'Remove surface', onclick: () => { const sp = cloneSpec(spec); if (sp.surfaces.length > 2 && !s.stop) { sp.surfaces.splice(i, 1); commit(sp); } } }, '×');
    tb.append(el('tr', { class: selSurf === i ? 'sel' : '' },
      el('td', {}, s.stop ? 'iris' : s.ideal ? 'ideal' : `${i + 1}`),
      el('td', {}, s.ideal ? '—' : num('r', s.r)), el('td', {}, num('t', s.t)), el('td', {}, gs), el('td', {}, num('sd', s.sd)), el('td', {}, s.ideal ? '' : num('k', s.k || 0)), el('td', {}, del)));
  });
  const table = el('div', { class: 'scroll' }, el('table', { class: 'lenstab' }, el('thead', {}, el('tr', {}, ['#', 'radius', 'gap after', 'material after', 'half-size', 'conic', ''].map((h) => el('th', {}, h)))), tb));
  const prog = el('span', { class: 'tip' });
  const optimiseBtn = el('button', { class: 'btn primary', type: 'button' }, 'Optimise for sharpness');
  optimiseBtn.addEventListener('click', async () => {
    const sp = cloneSpec(lensSpec());
    const vars = [];
    sp.surfaces.forEach((s, i) => { if (!s.stop && !s.ideal && !s.protector && i < sp.surfaces.length - 1 + 1 && isFinite(s.r) !== undefined) vars.push({ s: i, p: 'c' }); });
    const cam = camNow();
    const fieldTan = cam ? Math.hypot(S.body.w, S.body.h) / 2 / cam.k : 0.5;
    optimiseBtn.disabled = true; prog.textContent = 'Optimising…';
    try {
      const r = await engine.optimizeLens(sp, vars, { fNumber: S.N, fieldTan, targetEFL: S.efl, minCT: 0.4, minET: 0.25 }, 40, (p) => { prog.textContent = `step ${p.it + 1}: blur score ${p.merit.toExponential(2)}`; });
      const out = autoSemiDiameters(r.spec, S.N, fieldTan) || r.spec;
      commit(out.spec || out);
      toast('Lens re-optimised: curvatures adjusted to minimise blur across the frame.');
    } catch (e) { prog.textContent = `Could not optimise: ${e.message.split('\n')[0]}`; }
    optimiseBtn.disabled = false;
  });
  const addBtn = el('button', { class: 'btn', type: 'button', onclick: () => {
    const sp = cloneSpec(lensSpec());
    const at = Math.max(0, Math.min(sp.surfaces.length - 1, (selSurf >= 0 ? selSurf : sp.surfaces.length - 2) + 1));
    const f = S.efl * 3;
    sp.surfaces.splice(at, 0, { r: f, t: Math.max(0.4, S.efl * 0.05), glass: 'N-BK7', sd: Math.max(...sp.surfaces.map((x) => x.sd || 1)) * 0.9 }, { r: -f, t: Math.max(0.2, S.efl * 0.03), glass: 'AIR', sd: Math.max(...sp.surfaces.map((x) => x.sd || 1)) * 0.9 });
    commit(sp);
  } }, 'Add an element');
  const resetBtn = el('button', { class: 'btn', type: 'button', onclick: () => { S.customSpec = null; refreshPanel('lens'); changed(); } }, 'Back to the original');
  det.append(el('div', { class: 'sec' }, note('Radii, gaps and half-sizes in mm (type ∞ for flat). Materials are real optical glasses and plastics with their dispersion. Rays are re-traced live.'), table, el('div', { class: 'chips' }, optimiseBtn, addBtn, resetBtn), prog));
  if (S.customSpec) det.open = true;
  return det;
}

panel('aperture', 'Aperture & bokeh', () => {
  const grid = el('div', { class: 'irises' });
  for (const [k, name] of Object.entries(IRIS_SHAPES)) {
    const cv = el('canvas');
    const b = el('button', { type: 'button', 'aria-pressed': String(S.iris.shape === k), title: name }, cv, name.split(' (')[0].split(' / ')[0]);
    D.drawIris(cv, { ...S.iris, shape: k, custom: k === 'custom' ? S.iris.custom : null }, 28);
    b.addEventListener('click', () => { S.iris.shape = k; refreshPanel('aperture'); changed(); });
    grid.append(b);
  }
  const out = [note('The iris shape is what out-of-focus lights ("bokeh") look like, and the number of blades sets the number of spikes on sunstars (even blades: same number, odd: double).'), grid];
  if (['blades', 'star'].includes(S.iris.shape)) out.push(slider({ label: S.iris.shape === 'star' ? 'Points' : 'Blades', min: 3, max: 18, step: 1, get: () => S.iris.blades, show: (v) => `${Math.round(v)}`, set: (v) => { S.iris.blades = Math.round(v); }, onDone: () => { refreshPanel('aperture'); changed(); } }));
  if (S.iris.shape === 'blades') out.push(slider({ label: 'Blade curvature', min: 0, max: 1, get: () => S.iris.roundness, show: (v) => (v < 0.05 ? 'straight' : v > 0.95 ? 'round' : v.toFixed(2)), set: (v) => { S.iris.roundness = v; }, onDone: () => { refreshPanel('aperture'); changed(); } }));
  out.push(slider({ label: 'Rotation', min: 0, max: 90, step: 1, get: () => S.iris.rotation || 0, show: (v) => `${Math.round(v)}°`, set: (v) => { S.iris.rotation = v; }, onDone: () => { refreshPanel('aperture'); changed(); } }));
  // custom drawing
  const n = 96;
  const cv = el('canvas', { width: n, height: n, 'aria-label': 'Draw your own aperture' });
  const g = cv.getContext('2d');
  const paintCustom = () => {
    const id = g.createImageData(n, n);
    const data = S.iris.custom?.data;
    for (let i = 0; i < n * n; i++) { const v = data ? data[i] : 0; id.data[i * 4] = v; id.data[i * 4 + 1] = v; id.data[i * 4 + 2] = v; id.data[i * 4 + 3] = 255; }
    g.putImageData(id, 0, 0);
  };
  const ensure = () => { if (!S.iris.custom) S.iris.custom = { n, data: new Uint8Array(n * n) }; };
  let painting = false, erase = false;
  const dab = (e) => {
    const r = cv.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * n, y = ((e.clientY - r.top) / r.height) * n;
    ensure();
    const rad = 4.5;
    for (let j = Math.floor(y - rad); j <= y + rad; j++) for (let i = Math.floor(x - rad); i <= x + rad; i++) {
      if (i < 0 || j < 0 || i >= n || j >= n || (i - x) ** 2 + (j - y) ** 2 > rad * rad) continue;
      S.iris.custom.data[j * n + i] = erase ? 0 : 255;
    }
    S.iris.custom = { n, data: S.iris.custom.data };
    paintCustom();
  };
  cv.addEventListener('pointerdown', (e) => { painting = true; cv.setPointerCapture(e.pointerId); dab(e); });
  cv.addEventListener('pointermove', (e) => { if (painting) dab(e); });
  cv.addEventListener('pointerup', () => { painting = false; S.iris.shape = 'custom'; S.iris.custom = { n, data: Uint8Array.from(S.iris.custom.data) }; refreshPanel('aperture'); changed(); });
  paintCustom();
  const fillCircle = () => { ensure(); for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const u = ((i + 0.5) / n) * 2.5 - 1.25, v = 1.25 - ((j + 0.5) / n) * 2.5; S.iris.custom.data[j * n + i] = u * u + v * v <= 1 ? 255 : 0; } S.iris.custom = { n, data: Uint8Array.from(S.iris.custom.data) }; paintCustom(); };
  out.push(el('div', { class: 'drawbox' }, cv, el('div', { class: 'row' },
    el('span', { class: 'lab' }, 'Draw your own (white = open)'),
    el('div', { class: 'chips' },
      el('button', { type: 'button', 'aria-pressed': 'false', onclick: (e) => { erase = !erase; e.currentTarget.setAttribute('aria-pressed', String(erase)); e.currentTarget.textContent = erase ? 'Erasing' : 'Eraser'; } }, 'Eraser'),
      el('button', { type: 'button', onclick: () => { ensure(); S.iris.custom.data.fill(0); paintCustom(); } }, 'Clear'),
      el('button', { type: 'button', onclick: () => { fillCircle(); S.iris.shape = 'custom'; refreshPanel('aperture'); changed(); } }, 'Circle'),
    ))));
  return out;
});

panel('protector', 'Lens protector & dirt', () => {
  const p = S.protector, dt = p.dirt;
  const out = [note('A flat plate in front of the lens: its two extra surfaces bounce light back into the lens (ghosts, haze), and smudges or scratches on it scatter light (glare streaks).')];
  out.push(select({ label: 'Protector', options: Object.entries(PROTECTORS).map(([k, v]) => [k, v.name]), get: () => p.type, set: (v) => { p.type = v; refreshPanel('protector'); } }));
  if (p.type !== 'none') {
    out.push(slider({ label: 'Air gap to the lens', min: 0.02, max: 3, log: true, get: () => p.gap, show: (v) => `${v.toFixed(2)} mm`, set: (v) => { p.gap = v; } }));
    out.push(slider({ label: 'Fingerprint smudge', min: 0, max: 1, get: () => dt.smudge, show: (v) => (v < 0.02 ? 'clean' : `${Math.round(v * 100)}%`), set: (v) => { dt.smudge = v; } }));
    out.push(slider({ label: 'Smudge direction', min: 0, max: 180, step: 1, get: () => dt.smudgeAngle ?? 30, show: (v) => `${Math.round(v)}°`, set: (v) => { dt.smudgeAngle = v; } }));
    out.push(slider({ label: 'Fine scratches', min: 0, max: 1, get: () => dt.scratches, show: (v) => (v < 0.02 ? 'none' : `${Math.round(v * 100)}%`), set: (v) => { dt.scratches = v; } }));
    out.push(slider({ label: 'Dust', min: 0, max: 1, get: () => dt.dust, show: (v) => (v < 0.02 ? 'none' : `${Math.round(v * 100)}%`), set: (v) => { dt.dust = v; } }));
  }
  return out;
});

panel('udc', 'Under-display camera', () => {
  const u = S.udc;
  const out = [note('The camera looks through the OLED panel: the light has to squeeze between pixel pads and wires. That grid diffracts (haze, rainbow streaks around lights) and dims the image. With the screen lit, pixels right above the lens leak light into it.')];
  out.push(select({ label: 'Screen over the camera', options: [['', 'None (normal camera)'], ...Object.entries(UDC_PANELS).map(([k, v]) => [k, v.name])], get: () => u.panel || '', set: (v) => { u.panel = v || null; refreshPanel('udc'); } }));
  if (u.panel) {
    const P = UDC_PANELS[u.panel];
    if (P.note) out.push(note(P.note, true));
    if (u.panel === 'iphoneduo') out.push(note('iPhone Duo: the 4 MP sensor resolution is from reports; pixel size, field of view, panel layout and electronics are estimates.', true));
    out.push(toggle({ label: 'Screen lit while shooting', get: () => u.displayOn, set: (v) => { u.displayOn = v; refreshPanel('udc'); } }));
    if (u.displayOn) {
      out.push(slider({ label: 'Screen brightness', min: 2, max: 1600, log: true, get: () => u.nits, show: (v) => `${Math.round(v)} nits`, set: (v) => { u.nits = v; } }));
      out.push(chips([['white', 'White'], ['red', 'Red'], ['green', 'Green'], ['blue', 'Blue'], ['black', 'Black']], () => u.color, (v) => { u.color = v; }, 'Colour shown over the camera'));
      out.push(slider({ label: 'Dimming flicker (PWM)', min: 0, max: 2000, step: 10, get: () => u.pwmHz, show: (v) => (v < 5 ? 'none (DC)' : `${Math.round(v)} Hz`), set: (v) => { u.pwmHz = v; } }));
      out.push(slider({ label: 'Light leaking back into the lens', min: 0.001, max: 0.2, log: true, get: () => u.leak, show: (v) => `${(v * 100).toFixed(1)}%`, set: (v) => { u.leak = v; } }));
    }
  }
  return out;
});

panel('exposure', 'Exposure & HDR', () => {
  const e = S.exposure, h = S.isp.hdr;
  const out = [chips([['auto', 'Auto'], ['manual', 'Manual'], ['shutter', 'Shutter priority'], ['iso', 'ISO priority']], () => e.mode, (v) => { e.mode = v; refreshPanel('exposure'); }, 'Mode')];
  if (e.mode === 'auto' || e.mode === 'shutter' || e.mode === 'iso') out.push(slider({ label: 'Exposure compensation', min: -4, max: 4, step: 1 / 3, get: () => e.ev, show: (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} EV`, set: (v) => { e.ev = v; } }));
  if (e.mode === 'manual' || e.mode === 'shutter') out.push(slider({ label: 'Shutter speed', min: 0, max: SHUTTERS.length - 1, step: 1, get: () => SHUTTERS.findIndex((s) => Math.abs(Math.log(s / e.shutter)) < 0.2) || 8, show: (v) => fmtShutter(SHUTTERS[Math.round(v)]), set: (v) => { e.shutter = SHUTTERS[Math.round(v)]; } }));
  if (e.mode === 'manual' || e.mode === 'iso') out.push(slider({ label: 'ISO', min: 0, max: ISOS.length - 1, step: 1, get: () => Math.max(0, ISOS.findIndex((s) => s >= e.iso)), show: (v) => `${ISOS[Math.round(v)]}`, set: (v) => { e.iso = ISOS[Math.round(v)]; } }));
  out.push(slider({ label: 'Sensor temperature', min: 0, max: 60, step: 1, get: () => e.tempC, show: (v) => `${Math.round(v)} °C (dark current doubles every 6.5 °C)`, set: (v) => { e.tempC = v; } }));
  out.push(chips([['off', 'Single shot'], ['smart', 'Phone smart HDR'], ['bracket', 'Bracketed HDR'], ['night', 'Night mode stack']], () => h.mode, (v) => { h.mode = v; refreshPanel('exposure'); }, 'HDR'));
  out.push(note({
    off: 'One exposure. Anything brighter than the sensor\'s full well clips to white.',
    smart: 'Like a phone: a normal frame plus shorter ones, each with its own noise and clipping, merged in raw and then tone-mapped locally.',
    bracket: 'Like a DSLR auto-bracket: under, normal and over exposures merged by signal-to-noise, then tone-mapped locally.',
    night: 'Several equal frames averaged: noise drops by the square root of the frame count.',
  }[h.mode]));
  if (h.mode !== 'off') {
    out.push(slider({ label: 'Frames', min: 2, max: 9, step: 1, get: () => h.frames, show: (v) => `${Math.round(v)}`, set: (v) => { h.frames = Math.round(v); } }));
    if (h.mode !== 'night') out.push(slider({ label: 'Spacing', min: 0.5, max: 4, step: 0.5, get: () => h.stops, show: (v) => `${v} EV`, set: (v) => { h.stops = v; } }));
  }
  return out;
});

panel('look', 'Processing & colour', () => {
  const i = S.isp;
  return [
    select({ label: 'White balance', options: [['auto', 'Auto (camera AWB)'], ...Object.entries(WB_PRESETS)], get: () => i.wb, set: (v) => { i.wb = v; } }),
    select({ label: 'Tone curve', options: [['standard', 'Standard (camera JPEG)'], ['filmic', 'Filmic (soft highlights)'], ['linear', 'Linear'], ['log', 'Log (flat, for grading)'], ['raw', 'Raw values']], get: () => i.tone, set: (v) => { i.tone = v; } }),
    chips([['hue', 'Keep hue (burn to white)'], ['rgb', 'Per channel (classic)']], () => i.toneMode, (v) => { i.toneMode = v; }, 'Bright colours'),
    slider({ label: 'Local tone mapping (lift shadows, tame highlights)', min: -0.05, max: 1, get: () => i.ltm, show: (v) => (v < 0 ? 'auto' : `${Math.round(v * 100)}%`), set: (v) => { i.ltm = v < 0 ? -1 : v; } }),
    slider({ label: 'Saturation', min: 0, max: 2, get: () => i.saturation, show: (v) => `${Math.round(v * 100)}%`, set: (v) => { i.saturation = v; } }),
    slider({ label: 'Sharpening', min: 0, max: 1.5, get: () => i.sharpen, show: (v) => v.toFixed(2), set: (v) => { i.sharpen = v; } }),
    slider({ label: 'Noise reduction', min: 0, max: 1, get: () => i.nr, show: (v) => v.toFixed(2), set: (v) => { i.nr = v; } }),
    select({ label: 'Demosaicing', options: [['mhc', 'High quality (Malvar-He-Cutler)'], ['bilinear', 'Simple (bilinear)'], ['none', 'None — show the colour mosaic']], get: () => i.demosaic, set: (v) => { i.demosaic = v; } }),
    toggle({ label: 'Correct lens distortion', get: () => i.corrections.distortion, set: (v) => { i.corrections.distortion = v; } }),
    toggle({ label: 'Correct vignetting (dark corners)', get: () => i.corrections.vignetting, set: (v) => { i.corrections.vignetting = v; } }),
    note('Demosaicing, colour and tone only show in 100% view or full-quality photos at the sensor\'s real pixel grid; previews average photosites.'),
  ];
});

function uploadInput(label) {
  const inp = el('input', { type: 'file', accept: 'image/*', 'aria-label': 'Choose a photo' });
  inp.addEventListener('change', async () => {
    const f = inp.files[0]; if (!f) return;
    const bmp = await createImageBitmap(f);
    const s = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    S.upload = drawTex(Math.round(bmp.width * s), Math.round(bmp.height * s), (c, w, h) => c.drawImage(bmp, 0, 0, w, h));
    S.uploadId = (S.uploadId || 0) + 1;
    changed(true);
  });
  return el('div', { class: 'row' }, el('span', { class: 'lab' }, label), inp);
}
panel('scene', 'Scene', () => {
  const out = [];
  const opts = [...Object.entries(SCENES3D).map(([k, s]) => [`3d:${k}`, s.name, '3D worlds (look around)']), ...SCENES.map((s) => [`2d:${s.id}`, s.name, 'Flat test scenes'])];
  out.push(select({ label: 'Scene', options: opts, get: () => `${S.scene.kind}:${S.scene.id}`, set: (v) => { const [k, id] = v.split(':'); S.scene = { kind: k, id, params: {}, view: 0 }; S.pose = null; S.crop = null; S.focus.u = 0.5; S.focus.v = 0.5; S.focus.tapped = false; refreshPanel('scene'); } }));
  if (S.scene.kind === '3d') {
    const sc = SCENES3D[S.scene.id];
    let built = null; try { built = getScene(); } catch (e) { console.warn(e); }
    for (const [k, p] of Object.entries(sc.params)) {
      const get = () => S.scene.params[k] ?? p.value, set = (v) => { S.scene.params[k] = v; };
      if (p.type === 'select') out.push(select({ label: p.label, options: Object.entries(p.options), get, set }));
      else if (p.type === 'bool') out.push(toggle({ label: p.label, get, set }));
      else if (p.type === 'range' || p.type === 'log') out.push(slider({ label: p.label, min: p.min, max: p.max, step: p.step, log: p.type === 'log', get, set, show: (v) => fmt(v) }));
    }
    const views = built?.views || [];
    if (views.length) out.push(chips(views.map((v, i) => [i, v.name]), () => S.scene.view, (v) => { S.scene.view = +v; S.pose = null; S.focus.u = 0.5; S.focus.v = 0.5; S.focus.tapped = false; }, 'Viewpoints'));
    (built?.notes || []).forEach((t) => out.push(note(t)));
    if (sc.upload) out.push(uploadInput('Your photo (pick "Your photo" above to show it on the screen)'));
    out.push(note('Drag the photo to look around, scroll or pinch to zoom, tap to focus and read the brightness there. Keys W A S D walk, Q E go down/up; or use the arrows on the photo.'));
  } else {
    const sc = SCENES.find((s) => s.id === S.scene.id);
    out.push(note(sc.desc));
    for (const p of sc.params) {
      const get = () => S.scene.params[p.key] ?? p.def, set = (v) => { S.scene.params[p.key] = v; };
      if (p.type === 'select') out.push(select({ label: p.label, options: p.options.map((o) => [o.value, o.label]), get, set }));
      else if (p.type === 'bool') out.push(toggle({ label: p.label, get, set }));
      else out.push(slider({ label: p.label, min: p.min, max: p.max, step: p.step, log: p.type === 'log', get, set, show: (v) => fmt(v) }));
    }
    if (S.scene.id === 'upload') out.push(uploadInput('Your photo'));
  }
  return out;
});

panel('science', 'Science view', () => {
  const out = [];
  out.push(el('span', { class: 'lab' }, 'How each colour channel responds to light (lens, filters and screen included)'));
  const sp = el('div', { class: 'fig' }, el('canvas', { id: 'specfig', 'aria-label': 'Spectral sensitivity chart' }));
  const spTip = el('div', { class: 'tip' }, 'Move over the chart to read values.');
  out.push(sp, spTip);
  out.push(el('span', { class: 'lab' }, 'Point-spread function: a point of light at the focus distance, centre of frame (log scale)'));
  const ps = el('div', { class: 'fig sq' }, el('canvas', { id: 'psffig', 'aria-label': 'Point spread function image' }));
  out.push(ps);
  out.push(el('span', { class: 'lab' }, 'Sharpness (MTF): contrast kept at each level of detail'));
  const mt = el('div', { class: 'fig' }, el('canvas', { id: 'mtffig', 'aria-label': 'MTF chart' }));
  const mtTip = el('div', { class: 'tip' }, '');
  out.push(mt, mtTip);
  const tbl = el('table', { class: 'info', id: 'infotab' });
  out.push(tbl);
  const btn = el('button', { class: 'btn', type: 'button', onclick: () => updateScience(true) }, 'Recalculate');
  out.push(btn);
  requestAnimationFrame(() => updateScience(false));
  const cvS = sp.querySelector('canvas');
  cvS.addEventListener('pointermove', (e) => { const c = camNow(); if (!c) return; const r = cvS.getBoundingClientRect(); spTip.textContent = D.drawSpectra(cvS, c, e.clientX - r.left) || ''; });
  cvS.addEventListener('pointerleave', () => { const c = camNow(); if (c) D.drawSpectra(cvS, c); });
  const cvM = mt.querySelector('canvas');
  cvM.addEventListener('pointermove', (e) => { if (!sciMTF) return; const r = cvM.getBoundingClientRect(); mtTip.textContent = D.drawMTF(cvM, sciMTF.mtf, sciMTF.nyq, e.clientX - r.left) || ''; });
  return out;
});
// ------------------------------------------------------------------------------------------ chart measurements
const CL = { res: null, full: null, busy: false, show: false, forR: null, msg: '' };
const rating = (v, steps, words) => { for (let i = 0; i < steps.length; i++) if (v < steps[i]) return words[i]; return words[words.length - 1]; };
panel('chart', 'Chart measurements', () => {
  const out = [];
  const scene = sceneCache.scene;
  if (!scene?.chart) {
    out.push(note('Measures sharpness, colour accuracy and noise from a test chart, the way camera-review labs do. It works in the "Test lab" scene and the flat "Test chart".'));
    out.push(el('button', { class: 'btn primary', type: 'button', onclick: () => { S.scene = { kind: '3d', id: 'lab', params: {}, view: 0 }; S.pose = null; S.crop = null; S.focus.tapped = false; $('#qscene').value = '3d:lab'; refreshAll(); changed(true); } }, 'Go to the test lab'));
    return out;
  }
  out.push(el('table', { class: 'info', id: 'chartnums' }));
  out.push(el('div', { class: 'chips' },
    el('button', { class: 'btn primary', type: 'button', id: 'chartfull', onclick: measureFull }, 'Measure sharpness at full resolution'),
    toggle({ label: 'Show measured areas', get: () => CL.show, set: (v) => { CL.show = v; paint(); } })));
  out.push(el('p', { class: 'tip', id: 'chartmsg' }, CL.msg));
  out.push(el('span', { class: 'lab' }, 'Sharpness (MTF from the slanted edges)'));
  const mt = el('div', { class: 'fig' }, el('canvas', { id: 'chartmtf', 'aria-label': 'MTF curves measured from slanted edges' }));
  const mtTip = el('div', { class: 'tip' }, 'Move over the chart to read values.');
  out.push(mt, el('div', { class: 'legend', id: 'chartleg' }), mtTip);
  out.push(el('table', { class: 'info', id: 'chartedges' }));
  out.push(el('span', { class: 'lab' }, 'Colour: true colour (top-left) against the photo (bottom-right), ΔE00 on each'));
  const cc = el('div', { class: 'fig cc' }, el('canvas', { id: 'chartcc', 'aria-label': 'ColorChecker patches: true against measured colour' }));
  const ccTip = el('div', { class: 'tip' }, 'Move over a patch for its numbers.');
  out.push(cc, ccTip);
  out.push(el('span', { class: 'lab' }, 'Tone: how bright each grey step comes out'));
  const tn = el('div', { class: 'fig' }, el('canvas', { id: 'charttone', 'aria-label': 'Tone response from the grey scale' }));
  const tnTip = el('div', { class: 'tip' }, '');
  out.push(tn, tnTip);
  out.push(note('MTF50 is the finest detail the camera keeps at half contrast, in line widths per picture height (higher is sharper). ΔE00 is the colour difference a person sees: under 2 is hard to spot, over 6 is obvious. Colour-only ΔC leaves out brightness. Measurements follow ISO 12233 (slanted edge) and CIEDE2000.'));
  const cvM = mt.querySelector('canvas'), cvC = cc.querySelector('canvas'), cvT = tn.querySelector('canvas');
  cvM.addEventListener('pointermove', (e) => { const r = cvM.getBoundingClientRect(); mtTip.textContent = D.drawEdgeMTF(cvM, chartSeries(), e.clientX - r.left) || ''; });
  cvM.addEventListener('pointerleave', () => D.drawEdgeMTF(cvM, chartSeries()));
  cvC.addEventListener('pointermove', (e) => { const c = CL.res?.colour; if (!c) return; const r = cvC.getBoundingClientRect(); ccTip.textContent = D.drawPatchCompare(cvC, c.patches, c.refCss, c.measCss, [e.clientX - r.left, e.clientY - r.top]) || ''; });
  cvC.addEventListener('pointerleave', () => { const c = CL.res?.colour; if (c) D.drawPatchCompare(cvC, c.patches, c.refCss, c.measCss); });
  cvT.addEventListener('pointermove', (e) => { const c = CL.res?.colour; if (!c) return; const r = cvT.getBoundingClientRect(); tnTip.textContent = D.drawTone(cvT, c.greys, e.clientX - r.left) || ''; });
  cvT.addEventListener('pointerleave', () => { const c = CL.res?.colour; if (c) D.drawTone(cvT, c.greys); });
  requestAnimationFrame(() => updateChart());
  return out;
});
/** MTF series for the plot: centre, and the average of the corners (full-resolution results when measured) */
function chartSeries() {
  const edges = CL.full?.edges?.length ? CL.full.edges : CL.res?.edges || [];
  const avg = (list) => {
    if (!list.length) return null;
    const f = list[0].f.filter((v) => v <= 1);
    const mtf = f.map((x) => list.reduce((s, e) => s + interpAt(e.f, e.mtf, x), 0) / list.length);
    return { f, mtf };
  };
  const out = [];
  const c = avg(edges.filter((e) => e.tile === 0)), k = avg(edges.filter((e) => e.tile > 0));
  if (c) out.push({ name: 'Centre', role: 's1', ...c });
  if (k) out.push({ name: 'Corners', role: 's2', ...k });
  return out;
}
function interpAt(f, m, x) { for (let i = 1; i < f.length; i++) if (f[i] >= x) { const t = (x - f[i - 1]) / (f[i] - f[i - 1] || 1); return m[i - 1] * (1 - t) + m[i] * t; } return m[m.length - 1]; }
/** analyse the current photo (colour, tone, noise, and edges at the photo's own resolution) */
function analyseChart() {
  const scene = sceneCache.scene;
  if (!R || !scene?.chart || R === CL.forR) return;
  CL.forR = R; CL.full = null; CL.res = null; CL.msg = '';
  const proj = chartProjector(R, scene, S.scene.kind === '3d' ? S.pose : null);
  if (!proj) return;
  const img = { data: R.post.final, w: R.post.w, h: R.post.h };
  const colour = measureColour(img, proj, scene.illum);
  if (colour) {
    colour.refCss = colour.patches.map((p) => (p ? labToCss(p.ref) : '#000'));
    colour.measCss = colour.patches.map((p) => (p ? `rgb(${p.rgb.map((v) => Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055))).join(',')})` : '#000'));
  }
  const edges = measureEdges(img, proj);
  CL.res = { colour, edges, proj, native: R.geometry.mode === 'native', B: R.geometry.mode === 'native' ? 1 : R.geometry.B };
  if (!colour && !edges.length) CL.msg = 'The chart is not in the picture (or too small): pick the "Chart, filling the frame" viewpoint.';
}
function updateChart() {
  analyseChart();
  const det = $('#p-chart');
  if (!det || !det.open || !$('#chartnums')) return;
  const res = CL.res, b = S.body;
  $('#chartmsg').textContent = CL.msg;
  const rows = [];
  const full = CL.full?.edges?.length ? CL.full : null;
  const edges = full ? full.edges : res?.edges || [];
  // MTF50 in cycles per sensor pixel -> line widths per picture height
  const scale = full ? 1 : 1 / (res?.B || 1);
  const lwph = (cpp) => 2 * cpp * scale * b.resY;
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const m50 = (list) => { const v = list.map((e) => e.mtf50).filter((x) => x != null); return v.length ? mean(v) : null; };
  const cE = edges.filter((e) => e.tile === 0), kE = edges.filter((e) => e.tile > 0);
  const tag = full ? '' : ' (preview)';
  if (cE.length && m50(cE) != null) rows.push([`Sharpness, centre${tag}`, `${Math.round(lwph(m50(cE)))} LW/PH · MTF50 ${(m50(cE) * scale).toFixed(2)} cy/px`]);
  if (kE.length && m50(kE) != null) rows.push([`Sharpness, corners${tag}`, `${Math.round(lwph(m50(kE)))} LW/PH (${Math.round((100 * m50(kE)) / Math.max(1e-6, m50(cE) || m50(kE)))}% of centre)`]);
  if (full) {
    const nq = cE.map((e) => e.mtfNyq).filter((x) => x != null);
    if (nq.length) rows.push(['Contrast at Nyquist, centre', `${Math.round(mean(nq) * 100)}%${mean(nq) > 0.15 ? ' (moiré and false colour likely)' : ''}`]);
  }
  const c = res?.colour;
  if (c) {
    rows.push(['Colour error ΔC00 (18 colours)', `${c.meanDC.toFixed(1)} · ${rating(c.meanDC, [2.5, 5, 8], ['excellent', 'good', 'fair', 'poor'])}`]);
    rows.push(['Overall ΔE00 (mean · worst)', `${c.meanDE.toFixed(1)} · ${c.maxDE.toFixed(1)} ${c.worst}`]);
    rows.push(['Exposure', `${c.exposureEV >= 0 ? '+' : ''}${c.exposureEV.toFixed(2)} stops vs. true grey`]);
    rows.push(['White balance error (greys)', `ΔC ${c.wbError.toFixed(1)}`]);
    rows.push(['Colour saturation', `${Math.round(c.saturation * 100)}% of true`]);
    const snr = full?.snr18 ?? c.snr18;
    if (snr != null) rows.push([`Noise: SNR at 18% grey${full?.snr18 != null ? ', 100% pixels' : res.native ? '' : ' (preview pixels)'}`, `${snr.toFixed(1)} dB`]);
  }
  const sc = sceneCache.scene;
  if (sc?.chart?.texLimited) rows.push(['Chart drawing', `flat image, ${(sc.chart.texLimited * sc.chart.right[0]).toFixed(2)} mm per texel: use the Test lab for exact edges`]);
  $('#chartnums').replaceChildren(...rows.map(([a, v]) => el('tr', {}, el('td', {}, a), el('td', {}, v))));
  // per-location table
  const byTile = LAYOUT.tiles.map((t, ti) => {
    const h = edges.find((e) => e.tile === ti && e.vertical), v = edges.find((e) => e.tile === ti && !e.vertical);
    if (!h && !v) return null;
    const f = (e) => (e && e.mtf50 != null ? `${Math.round(lwph(e.mtf50))}` : '–');
    return el('tr', {}, el('td', {}, t.name), el('td', {}, `across ${f(h)} · up-down ${f(v)} LW/PH`));
  }).filter(Boolean);
  $('#chartedges').replaceChildren(...byTile);
  const ser = chartSeries();
  $('#chartleg').replaceChildren(...ser.map((s) => el('span', {}, el('i', { style: `background:var(--${s.role})` }), s.name)));
  if ($('#chartmtf')) D.drawEdgeMTF($('#chartmtf'), ser);
  if (c && $('#chartcc')) D.drawPatchCompare($('#chartcc'), c.patches, c.refCss, c.measCss);
  if (c && $('#charttone')) D.drawTone($('#charttone'), c.greys);
  if (CL.show) paint();
}
/** render 100% crops over each slanted-edge tile and the grey scale, and measure them at the sensor's own pixels */
async function measureFull() {
  const scene = sceneCache.scene, res = CL.res;
  if (!R || !scene?.chart || !res || CL.busy || busy) return;
  const btn = $('#chartfull');
  CL.busy = true; if (btn) btn.disabled = true;
  const baseR = R;
  const pose = S.pose ? JSON.parse(JSON.stringify(S.pose)) : null;
  const Gn = engine.geometry(baseR.cam, { mode: 'native', roi: [0.5, 0.5] }, 'standard');
  const pxScale = baseR.geometry.mode === 'native' ? 1 : baseR.geometry.B;
  const cfg = {
    camera: cameraCfg(baseR.focusUsed), scene, pose, isp: ispCfg(), quality: 'standard', seed: 1,
    exposure: { ...S.exposure, mode: 'manual', shutter: baseR.exposure.t, iso: baseR.exposure.iso },
  };
  const jobs = LAYOUT.tiles.map((t, ti) => ({ ti, name: t.name, c: tileCropCentre(res.proj, ti, Gn.pw, Gn.ph, pxScale) })).filter((j) => j.c);
  const g7 = LAYOUT.greys[7];
  jobs.push({ grey: true, name: 'grey scale', c: [g7.cx, g7.cy] });
  const edges = [], crops = [];
  let snr18 = null;
  try {
    for (let k = 0; k < jobs.length; k++) {
      const j = jobs[k];
      const uv = res.proj.sensorUV(j.c[0], j.c[1], S.body);
      if (!uv || uv[0] < 0 || uv[0] > 1 || uv[1] < 0 || uv[1] > 1) continue;
      CL.msg = `Measuring ${j.name} at 100% (${k + 1} of ${jobs.length})…`; if ($('#chartmsg')) $('#chartmsg').textContent = CL.msg;
      const r = await engine.render({ ...cfg, view: { mode: 'native', roi: uv } }, (txt, f) => setProgress((k + f) / jobs.length, `Chart ${k + 1}/${jobs.length}: ${txt}`));
      if (R !== baseR) throw new Error('cancelled');
      const proj = chartProjector(r, scene, pose);
      const img = { data: r.post.final, w: r.post.w, h: r.post.h };
      crops.push({ name: j.name, img, proj });
      if (j.grey) {
        const L = linearize(img);
        const q = LAYOUT.greys[7];
        const pts = [[-1, -1], [1, 1], [-1, 1], [1, -1]].map(([sx, sy]) => proj(q.cx + sx * q.w * 0.3, q.cy + sy * q.h * 0.3));
        const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
        const x0 = Math.max(0, Math.ceil(Math.min(...xs))), x1 = Math.min(L.w - 1, Math.floor(Math.max(...xs))), y0 = Math.max(0, Math.ceil(Math.min(...ys))), y1 = Math.min(L.h - 1, Math.floor(Math.max(...ys)));
        let s = 0, s2 = 0, n = 0;
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const v = L.Y[y * L.w + x]; s += v; s2 += v * v; n++; }
        if (n > 16) { const m = s / n, sd = Math.sqrt(Math.max(0, s2 / n - m * m)); snr18 = sd > 0 ? 20 * Math.log10(m / sd) : null; }
      } else edges.push(...measureEdges(img, proj, j.ti));
    }
    CL.full = { edges, snr18, crops };
    CL.msg = edges.length ? `Measured ${edges.length} edges at the sensor's full resolution.` : 'No edges could be measured at 100% (is the chart in focus and in the frame?).';
  } catch (e) {
    CL.msg = String(e.message || e).includes('cancelled') ? 'Stopped: the settings changed while measuring.' : `Could not measure: ${String(e.message || e).split('\n')[0]}`;
    if (!String(e.message || e).includes('cancelled')) console.error(e);
  } finally {
    CL.busy = false; if (btn) btn.disabled = false; setProgress(1, '');
    updateChart();
  }
}
let sciMTF = null, sciKey = '';
async function updateScience(force) {
  const det = $('#p-science');
  if (!det || !det.open) return;
  const cam = camNow();
  if (!cam) return;
  if ($('#specfig')) D.drawSpectra($('#specfig'), cam);
  // info table
  const i = cam.info, b = S.body;
  const rows = [
    ['Focal length', `${fmt(i.efl, 2)} mm (${Math.round(i.eq35)} mm equiv.)`], ['Field of view', `${i.hfov.toFixed(1)}° wide, ${i.dfov.toFixed(1)}° diagonal`],
    ['f-number / T-stop', `f/${fmt(i.N, 2)} · T/${fmt(i.tStop, 2)}`], ['Working f-number (at this focus)', `f/${fmt(i.Nw, 2)}`],
    ['Entrance pupil', `${fmt(i.epD, 2)} mm`], ['Pixel pitch', `${i.pitchUm.toFixed(2)} µm`], ['Diffraction blur (Airy disc)', `${i.airyUm.toFixed(1)} µm = ${i.airyPx.toFixed(1)} pixels`],
    ['Distortion at corner', `${i.distortion.toFixed(2)}%`], ['Corner brightness', `${Math.round(i.cornerRI * 100)}% of centre`], ['Lens transmission', `${Math.round(i.tAvg * 100)}%`],
    ['Sensor', `${b.w.toFixed(1)} × ${b.h.toFixed(1)} mm, ${(b.resX * b.resY / 1e6).toFixed(1)} MP`], ['Full well · read noise', `${b.fullWell.toLocaleString()} e⁻ · ${b.readNoise} e⁻`],
    ['Dynamic range (base ISO)', `${Math.log2(b.fullWell / b.readNoise).toFixed(1)} stops`],
  ];
  if (cam.udc) rows.push(['Light through the screen', `${(i.udcT * 100).toFixed(0)}%`]);
  if (R) rows.push(['Exposure', `${fmtShutter(R.exposure.t)} · ISO ${R.exposure.iso} · EV ${R.exposure.ev.toFixed(1)}`]);
  const tb = $('#infotab'); if (tb) tb.replaceChildren(...rows.map(([a, v]) => el('tr', {}, el('td', {}, a), el('td', {}, v))));
  // PSF + MTF (computed on a flat target at the focus distance)
  const key = JSON.stringify([engine.camCache.key]);
  if (!force && key === sciKey && sciMTF) { D.drawMTF($('#mtffig'), sciMTF.mtf, sciMTF.nyq); return; }
  sciKey = key;
  try {
    const camCfg = cameraCfg(R?.focusUsed || S.focus.dist);
    const c2 = engine.camera(camCfg);
    const chart = buildScene('chart', { distance: Math.min(100, (c2.focusDist || 2000) / 1000) }, { hTan: S.body.w / 2 / c2.k, vTan: S.body.h / 2 / c2.k });
    const ps = await engine.psf({ camera: camCfg, isp: ispCfg(), exposure: S.exposure }, chart, Math.min(1, c2.channels.length - 1), 128);
    if ($('#psffig')) D.drawPSF($('#psffig'), ps.img, ps.n);
    const mtf = D.mtfFromPSF(ps.img, ps.n, ps.q);
    sciMTF = { mtf, nyq: 1 / (2 * (pitchOf(S.body) / 1000)) };
    if ($('#mtffig')) D.drawMTF($('#mtffig'), sciMTF.mtf, sciMTF.nyq);
  } catch (e) { console.warn('psf', e); }
}
function updateInfo() {
  hud();
  updateChart();
  if (S.focus.mode === 'auto') refreshPanel('lens');
  if (S.scene.kind === '3d' && !$('#p-scene .chips button')) refreshPanel('scene');
  updateScience(false);
}

// ------------------------------------------------------------------------------------------ layout
function build() {
  const app = $('#app');
  const header = el('header', {},
    el('h1', {}, 'Camera ', el('span', {}, 'Lab')),
    el('div', { class: 'pick' }, el('label', { for: 'qpreset' }, 'Camera'), (() => {
      const s = el('select', { id: 'qpreset' });
      let grp = null, par = s;
      for (const p of CAMERA_PRESETS) { if (p.group !== grp) { par = el('optgroup', { label: p.group }); s.append(par); grp = p.group; } par.append(el('option', { value: p.id }, p.name)); }
      s.value = S.preset;
      s.addEventListener('change', () => { applyPreset(s.value); refreshAll(); changed(true); });
      return s;
    })()),
    el('div', { class: 'pick' }, el('label', { for: 'qscene' }, 'Scene'), (() => {
      const s = el('select', { id: 'qscene' });
      const g3 = el('optgroup', { label: '3D worlds' }), g2 = el('optgroup', { label: 'Flat test scenes' });
      for (const [k, sc] of Object.entries(SCENES3D)) g3.append(el('option', { value: `3d:${k}` }, sc.name));
      for (const sc of SCENES) g2.append(el('option', { value: `2d:${sc.id}` }, sc.name));
      s.append(g3, g2); s.value = `${S.scene.kind}:${S.scene.id}`;
      s.addEventListener('change', () => { const [k, id] = s.value.split(':'); S.scene = { kind: k, id, params: {}, view: 0 }; S.pose = null; S.crop = null; refreshPanel('scene'); changed(true); });
      return s;
    })()),
    el('span', { class: 'sp' }),
  );
  const viewer = el('div', { class: 'viewer' },
    el('canvas', { id: 'view', 'aria-label': 'Simulated photo. Drag to look around, tap to focus.' }),
    el('div', { class: 'prog idle', id: 'prog' }), el('div', { class: 'toast', id: 'toast', role: 'status' }), el('div', { class: 'focusmark', id: 'focusmark' }),
    el('div', { class: 'pad', id: 'pad' },
      ...[['', ''], ['fwd', '▲'], ['up', '⤒'], ['left', '◀'], ['back', '▼'], ['right', '▶']].map(([m, t]) => (m ? el('button', { type: 'button', 'aria-label': `move ${m}`, onclick: () => move(m) }, t) : el('span'))),
    ),
    el('div', { class: 'hud', id: 'hud' }),
  );
  const stages = [['final', 'Photo'], ['optical', 'Lens image'], ['raw', 'Sensor raw'], ['scene', 'Real scene'], ['lum', 'Brightness map']];
  const seg = el('div', { class: 'seg', role: 'group', 'aria-label': 'Stage' }, stages.map(([k, t]) => el('button', { type: 'button', 'aria-pressed': String(S.stage === k), 'data-k': k,
    onclick: (e) => { S.stage = k; for (const b of e.currentTarget.parentElement.children) b.setAttribute('aria-pressed', String(b.dataset.k === k)); show(); } }, t)));
  const cmp = el('button', { class: 'ghost', type: 'button', title: 'Hold to see the previous photo' }, 'Before');
  cmp.addEventListener('pointerdown', () => { if (prevFinal) show(prevFinal); });
  const back = () => show();
  cmp.addEventListener('pointerup', back); cmp.addEventListener('pointerleave', back);
  const crop = el('button', { class: 'ghost', id: 'crop', type: 'button', 'aria-pressed': 'false', onclick: () => toggleCrop(S.crop ? null : [S.focus.u, S.focus.v]) }, '100%');
  const autoB = el('button', { class: 'ghost', type: 'button', 'aria-pressed': String(S.auto), title: 'Re-render a preview whenever something changes' }, 'Live');
  autoB.addEventListener('click', () => { S.auto = !S.auto; autoB.setAttribute('aria-pressed', String(S.auto)); if (S.auto) changed(true); });
  const qsel = el('select', { 'aria-label': 'Photo quality', class: 'qsel' },
    el('option', { value: 'draft' }, 'Draft'), el('option', { value: 'standard' }, 'Standard'), el('option', { value: 'high' }, 'High (slow)'));
  qsel.value = S.shotQ; qsel.addEventListener('change', () => { S.shotQ = qsel.value; });
  const shoot = el('button', { class: 'shutter', id: 'shoot', type: 'button', 'aria-label': 'Take photo', onclick: () => render(S.shotQ) }, el('span', { class: 'lbl' }, 'Take photo'));
  const bar = el('div', { class: 'bar' }, seg, cmp, crop, autoB, el('span', { class: 'sp' }), el('span', { id: 'status', class: 'tip', style: 'color:#aab' }), qsel, shoot);
  const leg = el('div', { class: 'bar', id: 'lumlegend', hidden: true }, el('span', { id: 'lumlo' }), el('div', { class: 'lumbar', style: `flex:1;background:linear-gradient(90deg,${[0, 0.25, 0.5, 0.75, 1].map((t) => `rgb(${D.ramp(t).map(Math.round).join(',')})`).join(',')})` }), el('span', { id: 'lumhi' }));
  const stagewrap = el('div', { class: 'stagewrap' }, viewer, bar, leg);
  const aside = el('aside', { 'aria-label': 'Controls' });
  const open = new Set(['camera', 'scene']);
  for (const [id, p] of Object.entries(PANELS)) {
    const d = el('details', { id: `p-${id}`, open: open.has(id) }, el('summary', {}, p.title, el('small')), el('div', { class: 'sec' }));
    if (id === 'science') d.addEventListener('toggle', () => { if (d.open) { refreshPanel('science'); } });
    if (id === 'lens') d.addEventListener('toggle', () => { if (d.open) refreshPanel('lens'); });
    if (id === 'chart') d.addEventListener('toggle', () => { if (d.open) refreshPanel('chart'); });
    aside.append(d);
  }
  app.replaceChildren(header, stagewrap, aside);
  refreshAll();
  setupViewer();
}

applyPreset('phone');
build();
changed(true);
window.__lab = { S, engine, render, CL, cameraCfg, ispCfg, get scene() { return sceneCache.scene; }, applyPreset: (id) => { applyPreset(id); refreshAll(); }, get R() { return R; } };
