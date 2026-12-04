// Main-thread orchestrator: turns a configuration (camera + scene + exposure + ISP + view) into
// worker tasks, composites depth layers, runs metering / auto-exposure, ghosts, and the sensor/ISP stage.
import { deriveCamera, warpTables, invertTable } from './camera.js';
import { calibrate, estimateIlluminant } from './color.js';
import { isoGain, readNoiseAt, darkAt, CHANNEL_COLORS } from './sensor.js';
import { NL, ILLUMINANTS, LAMBDA, XYZ_TO_SRGB, srgbEncode, toXYZ } from './spectra.js';
import { M as MB, weightBins, unbin, BIN_LO, BIN_HI } from './bins.js';
import { smoothGather } from './tracer.js';
import { panelSpectra, layoutFill } from './display.js';

const QUALITY = {
  draft: { N: 512, lambdaStep: 4, spotGrid: 22, ghostGrid: 10, maxSources: 6, SS: 2, gatherStep: 12, gatherRays: 64, bounces: 2, maxBins: 8, maxDepth: 4, nShadow: 4, nRect: 1, bands: 2, nRough: 2 },
  standard: { N: 1024, lambdaStep: 2, spotGrid: 36, ghostGrid: 14, maxSources: 10, SS: 2, gatherStep: 8, gatherRays: 128, gatherSmooth: 5, bounces: 3, maxBins: 14, maxDepth: 6, nShadow: 8, nRect: 2, bands: 3, nRough: 4 },
  high: { N: 2048, lambdaStep: 1, spotGrid: 52, ghostGrid: 18, maxSources: 16, SS: 3, gatherStep: 6, gatherRays: 160, gatherSmooth: 5, bounces: 3, maxBins: 24, maxDepth: 8, nShadow: 12, nRect: 4, bands: 3, nRough: 6 },
};

const hexRGB = (h) => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];

// ------------------------------------------------------------------------------------------ worker pool
class Pool {
  constructor(url, n) {
    this.workers = [];
    this.seq = 1;
    this.pending = new Map();
    for (let i = 0; i < n; i++) {
      const w = new Worker(url, { type: 'module' });
      const slot = { w, busy: false, queue: [], idx: i };
      w.onmessage = (e) => this._done(slot, e.data);
      w.onerror = (e) => { console.error('worker error', e.message); };
      this.workers.push(slot);
    }
  }
  get size() { return this.workers.length; }
  /** queue a task on worker `wi` (or the least loaded one) */
  run(type, payload, { worker = -1, transfer = [], gen = 0, onProgress, steal = false } = {}) {
    const id = this.seq++;
    let slot;
    if (worker >= 0) slot = this.workers[worker % this.workers.length];
    else slot = this.workers.reduce((a, b) => (a.queue.length + (a.busy ? 1 : 0) <= b.queue.length + (b.busy ? 1 : 0) ? a : b));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onProgress });
      slot.queue.push({ id, msg: { id, type, ...payload }, transfer, gen, steal });
      this._pump(slot);
    });
  }
  broadcast(type, payload) { return Promise.all(this.workers.map((_, i) => this.run(type, payload, { worker: i }))); }
  cancelBefore(gen) {
    for (const s of this.workers) {
      s.queue = s.queue.filter((t) => {
        if (t.gen && t.gen < gen) { const p = this.pending.get(t.id); this.pending.delete(t.id); p && p.reject(new Error('cancelled')); return false; }
        return true;
      });
    }
  }
  _pump(slot) {
    if (slot.busy) return;
    if (!slot.queue.length) {
      // idle: take a stealable task (one that needs no worker-local state) from the busiest queue
      let from = null, best = 0;
      for (const o of this.workers) { const n = o.queue.reduce((a, t) => a + (t.steal ? 1 : 0), 0); if (n > best) { best = n; from = o; } }
      if (!from) return;
      for (let i = from.queue.length - 1; i >= 0; i--) if (from.queue[i].steal) { slot.queue.push(from.queue.splice(i, 1)[0]); break; }
    }
    const t = slot.queue.shift();
    slot.busy = true;
    slot.w.postMessage(t.msg, t.transfer);
  }
  _done(slot, data) {
    const p = this.pending.get(data.id);
    if (data.progress) { p && p.onProgress && p.onProgress(data.progress); return; }
    slot.busy = false;
    this.pending.delete(data.id);
    if (p) { if (data.error) p.reject(new Error(data.error)); else p.resolve(data.result); }
    this._pump(slot);
  }
}

// ------------------------------------------------------------------------------------------ helpers
function usedComps(layer) {
  const s = new Set();
  for (const c of layer.cards) {
    if (c.type === 'uniform') Object.keys(c.comps).forEach((k) => s.add(+k));
    else if (c.type === 'gradient') c.stops.forEach((st) => Object.keys(st[1]).forEach((k) => s.add(+k)));
    else if (c.type === 'image') c.compIdx.forEach((k) => s.add(k));
    else if (c.type === 'display') Object.values(c.compIndex).forEach((k) => s.add(k));
    else if (c.type === 'lights') c.list.forEach((l) => s.add(l.comp));
  }
  return [...s].sort((a, b) => a - b);
}

/**
 * Push-pull hole filling of a premultiplied layer {0..C-1: colour, alpha}: coarser averages are composited under
 * each finer level, so gaps up to ~2^levels pixels take the colour of their surroundings (alpha rises to match).
 */
function pushPullFill(e, C, w, h, levels, mask) {
  const lv = [{ w, h, P: Array.from({ length: C }, (_, c) => e[c]), A: e.alpha }];
  for (let l = 1; l <= levels; l++) {
    const f = lv[l - 1], W = Math.max(1, Math.ceil(f.w / 2)), H = Math.max(1, Math.ceil(f.h / 2));
    const P = Array.from({ length: C }, () => new Float32Array(W * H)), A = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let n = 0; const o = y * W + x;
      for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
        const xx = 2 * x + dx, yy = 2 * y + dy;
        if (xx >= f.w || yy >= f.h) continue;
        const q = yy * f.w + xx; n++;
        A[o] += Math.min(1, Math.max(0, f.A[q]));
        for (let c = 0; c < C; c++) if (f.P[c]) P[c][o] += f.P[c][q];
      }
      A[o] /= n; for (let c = 0; c < C; c++) P[c][o] /= n;
    }
    lv.push({ w: W, h: H, P, A });
  }
  for (let l = levels - 1; l >= 0; l--) {
    const f = lv[l], g = lv[l + 1];
    const last = l === 0;
    const outP = last ? f.P.map((p) => p && Float32Array.from(p)) : f.P, outA = last ? Float32Array.from(f.A) : f.A;
    for (let y = 0; y < f.h; y++) for (let x = 0; x < f.w; x++) {
      const q = y * f.w + x, a = Math.min(1, Math.max(0, f.A[q]));
      if (a >= 0.999) continue;
      const gq = Math.min(g.h - 1, y >> 1) * g.w + Math.min(g.w - 1, x >> 1);
      const ga = g.A[gq];
      if (ga <= 1e-6) continue;
      // the final level only fills what the mask allows (coarse levels stay full so the colour can travel)
      const mk = last && mask ? mask[q] : 1;
      if (mk <= 0) continue;
      outA[q] = a + (1 - a) * Math.min(1, ga) * mk;
      const s = (1 - a) * Math.min(1, ga) * mk / ga;
      for (let c = 0; c < C; c++) if (f.P[c]) outP[c][q] = f.P[c][q] + s * g.P[c][gq];
    }
    if (last) { for (let c = 0; c < C; c++) if (e[c]) e[c] = outP[c]; e.alpha = outA; }
  }
}
/** Fill mask from the pinhole occlusion by nearer layers. The tracer's layers are visibility-normalised, so a layer
 * only has a hole where nearer ones hid (almost) all of the pixel: 0 below 90 %, 1 above 98 %, dilated by r px
 * (the layer's own blur softens its hole edges by about that much). */
function occlMask(An, w, h, r) {
  const m = new Float32Array(w * h), t = new Float32Array(w * h);
  for (let q = 0; q < w * h; q++) m[q] = Math.min(1, Math.max(0, (An[q] - 0.9) / 0.08));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 0; for (let d = Math.max(0, x - r); d <= Math.min(w - 1, x + r); d++) v = Math.max(v, m[y * w + d]);
    t[y * w + x] = v;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 0; for (let d = Math.max(0, y - r); d <= Math.min(h - 1, y + r); d++) v = Math.max(v, t[d * w + x]);
    m[y * w + x] = v;
  }
  return m;
}
/** Add a coarse image (per-coarse-pixel energy, F×F fine pixels each) into a fine one, bilinear, energy-preserving */
function upsampleAdd(o, w, h, im, cw, ch, F, gain) {
  const s = gain / (F * F);
  for (let y = 0; y < h; y++) {
    const fy = Math.min(ch - 1, Math.max(0, (y + 0.5) / F - 0.5)), y0 = Math.floor(fy), y1 = Math.min(ch - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(cw - 1, Math.max(0, (x + 0.5) / F - 0.5)), x0 = Math.floor(fx), x1 = Math.min(cw - 1, x0 + 1), tx = fx - x0;
      const v = (im[y0 * cw + x0] * (1 - tx) + im[y0 * cw + x1] * tx) * (1 - ty) + (im[y1 * cw + x0] * (1 - tx) + im[y1 * cw + x1] * tx) * ty;
      o[y * w + x] += v * s;
    }
  }
}
function sceneHasFlicker3d(scene) {
  return scene.lights.some((l) => l.flicker) || scene.materials.some((m) => m.flicker);
}
function sceneHasFlicker(scene) {
  return scene.layers.some((l) => l.cards.some((c) => c.flicker || (c.type === 'lights' && c.list.some((x) => x.flicker))));
}

/** Square-wave PWM average over each row's exposure window (rolling shutter) */
function rowFactorFn(rt, fl) {
  if (!fl || !fl.hz) return () => 1;
  const per = 1 / fl.hz, duty = Math.min(1, Math.max(0.01, fl.duty ?? 0.5));
  const F = (t) => { const n = Math.floor(t / per); const r = t - n * per; return n * duty * per + Math.min(r, duty * per); };
  return (rel) => {
    const t0 = rel * rt.readout + (fl.phase || 0);
    const T = rt.exposure;
    return (F(t0 + T) - F(t0)) / Math.max(T, 1e-9) / duty;
  };
}

/** spectral-weight scalar: Σλ S·spd·T·unit */
function chanCompWeight(ch, spd, trans) {
  let s = 0;
  for (let i = 0; i < NL; i++) s += ch.S[i] * spd[i] * trans[i] * ch.unit[i];
  return s;
}

// ------------------------------------------------------------------------------------------ engine
export class Engine {
  constructor({ workerUrl, workers } = {}) {
    const n = workers || Math.max(2, Math.min(8, (navigator.hardwareConcurrency || 4) - 1));
    this.pool = new Pool(workerUrl || new URL('./worker.js', import.meta.url), n);
    this.gen = 0;
    this.sceneKey = null;
    this.camCache = { key: null, cam: null };
    this.optCache = { key: null, data: null };
  }

  camera(camCfg) {
    const key = JSON.stringify(camCfg);
    if (this.camCache.key !== key) this.camCache = { key, cam: deriveCamera(camCfg) };
    return this.camCache.cam;
  }

  /** Geometry for the render grid (ideal coordinates) and the output (real sensor coordinates). */
  geometry(cam, view, quality, distortionCorrected = false) {
    const Q = QUALITY[quality] || QUALITY.standard;
    const N = Q.N;
    const b = cam.body;
    const pitch = cam.pitch; // mm
    const wt = warpTables(cam.field, cam.field.halfDiag * 1.02, 96);
    const maxScale = Math.max(1, ...wt.map((t) => Math.max(...t.scale)));
    if (view.mode === 'native') {
      const s = 2, q = pitch / s;
      let pw = Math.min(b.resX, Math.floor((0.62 * N) / s / 2) * 2);
      let ph = Math.min(b.resY, Math.round((pw * b.h) / b.w / 2) * 2);
      const u = view.roi ? view.roi[0] : 0.5, v = view.roi ? view.roi[1] : 0.5;
      // the crop shown (display coordinates: after the ISP's distortion correction, when that is on)
      const dpx0 = Math.max(0, Math.min(b.resX - pw, Math.round(u * b.resX - pw / 2)));
      const dpy0 = Math.max(0, Math.min(b.resY - ph, Math.round(v * b.resY - ph / 2)));
      const ow = pw * s, oh = ph * s;
      const dox0 = -b.w / 2 + dpx0 * pitch, doy0 = b.h / 2 - dpy0 * pitch;
      const g = Math.min(wt.length - 1, 1);
      // ...and the patch of real photosites behind it: corrected display point x shows ideal x·alpha, which the
      // lens put at real radius ρ(ideal); simulate the sensor there so the correction never samples outside it
      let px0 = dpx0, py0 = dpy0;
      if (distortionCorrected) {
        const T = wt[g], n = T.scale.length, rid = (m) => ((T.rhoMax * m) / (n - 1)) * T.scale[m];
        const toReal = (ri) => { let m = 1; while (m < n - 1 && rid(m) < ri) m++; const a = rid(m - 1), c = rid(m), t = c > a ? (ri - a) / (c - a) : 0; return ((m - 1 + Math.max(0, Math.min(1, t))) * T.rhoMax) / (n - 1); };
        const hd = Math.hypot(b.w, b.h) / 2, sc = toReal(hd) / hd, alpha = sc > 1 ? 1 / sc : 1;
        const dcx = dox0 + (ow * q) / 2, dcy = doy0 - (oh * q) / 2, ri = Math.hypot(dcx, dcy) * alpha;
        const k = ri > 1e-9 ? (toReal(ri) / ri) * alpha : 1 / T.scale[0];
        px0 = Math.max(0, Math.min(b.resX - pw, Math.round((dcx * k + b.w / 2) / pitch - pw / 2)));
        py0 = Math.max(0, Math.min(b.resY - ph, Math.round((b.h / 2 - dcy * k) / pitch - ph / 2)));
      }
      const ox0 = -b.w / 2 + px0 * pitch, oy0 = b.h / 2 - py0 * pitch;
      const cx = ox0 + (ow * q) / 2, cy = oy0 - (oh * q) / 2;
      const rho = Math.hypot(cx, cy);
      const tt = Math.min(95.999, (rho / wt[g].rhoMax) * 95);
      const sc = wt[g].scale[Math.floor(tt)];
      const icx = cx * sc, icy = cy * sc;
      const rw = Math.min(N - 16, Math.ceil(ow * 1.06) + 12), rh = Math.min(N - 16, Math.ceil(oh * 1.06) + 12);
      const x0 = icx - (N / 2) * q, y0 = icy + (N / 2) * q;
      const i0 = Math.round(N / 2 - rw / 2), j0 = Math.round(N / 2 - rh / 2);
      return {
        mode: 'native', N, q, x0, y0, frame: [i0, i0 + rw, j0, j0 + rh], rx0: x0 + i0 * q, ry0: y0 - j0 * q, rw, rh,
        ow, oh, ox0, oy0, s, px0, py0, pw, ph, B: 1, pitch, Q, wt, dox0, doy0, dpx0, dpy0,
      };
    }
    // fit: whole sensor
    let q = Math.max(pitch, (b.w * maxScale) / (0.74 * N));
    const ow = Math.round(b.w / q), oh = Math.round(b.h / q);
    const rw = Math.min(N - 8, Math.ceil(ow * maxScale) + 6), rh = Math.min(N - 8, Math.ceil(oh * maxScale) + 6);
    const x0 = -(N / 2) * q, y0 = (N / 2) * q;
    const i0 = Math.round(N / 2 - rw / 2), j0 = Math.round(N / 2 - rh / 2);
    return {
      mode: 'fit', N, q, x0, y0, frame: [i0, i0 + rw, j0, j0 + rh], rx0: x0 + i0 * q, ry0: y0 - j0 * q, rw, rh,
      ow, oh, ox0: -(ow * q) / 2, oy0: (oh * q) / 2, s: 1, B: q / pitch, pitch, Q, wt,
    };
  }

  /** Send a scene to all workers (once per scene key) */
  async loadScene(scene) {
    if (this.sceneKey === scene.key) return;
    if (scene.type === '3d') {
      this.sceneKey = scene.key;
      await this.pool.broadcast('scene3d', { scene });
      this.optCache = { key: null, data: null };
      return;
    }
    for (const l of scene.layers) l.used = usedComps(l);
    this.sceneKey = scene.key;
    const payload = { key: scene.key, scene: { comps: scene.comps.map((c) => ({ spd: c.spd, key: c.key })), layers: scene.layers.map((l) => ({ d: l.d, used: l.used, cards: l.cards })) } };
    await this.pool.broadcast('scene', payload);
    this.optCache = { key: null, data: null };
  }

  /**
   * Render. cfg = { camera, scene (built scene object), exposure, isp, view:{mode, roi}, quality, seed, stagesWanted }
   * onProgress(text, frac)
   */
  async render(cfg, onProgress = () => {}) {
    const gen = ++this.gen;
    this.pool.cancelBefore(gen);
    const t0 = performance.now();
    const cam = this.camera(cfg.camera);
    const scene = cfg.scene;
    await this.loadScene(scene);
    if (gen !== this.gen) throw new Error('cancelled');
    const G = this.geometry(cam, cfg.view || { mode: 'fit' }, cfg.quality || 'standard', !!cfg.isp?.corrections?.distortion);
    const Q = G.Q;
    const C = cam.channels.length;
    const body = cam.body;
    // --- colour calibration for white balance
    const wbKey = cfg.isp.wb || 'scene';
    const wbIllum = wbKey === 'scene' || wbKey === 'auto' ? scene.illum || ILLUMINANTS.D65.spd : (ILLUMINANTS[wbKey] || ILLUMINANTS.D65).spd;
    let cal = calibrate(cam.channels, cam.trans, wbIllum);
    const yW = cam.channels.map((_, c) => (cal.mono ? 1 : 0.2126 * cal.ccm[0][c] + 0.7152 * cal.ccm[1][c] + 0.0722 * cal.ccm[2][c]) * cal.wb[c]);
    // per-(channel, component) scalar rate weights (incl. UDC panel transmission)
    const udcT = cam.info.udcT;
    const is3d = scene.type === '3d';
    onProgress('Metering the scene', 0.02);
    let met, meterJob = null, meterKey = null, chanW = null;
    if (is3d) {
      met = await this._meter3d(cfg, cam, G, Q, yW, gen);
      if (wbKey === 'auto') {
        // camera-style AWB: grey world over mid-tones (no lamps / clipped areas)
        const C = cam.channels.length, n = met.pw * met.ph;
        const lum = Array.from(met.rate).filter((v, i) => !met.isLight[i]).sort((a, b) => a - b);
        const lo = lum[Math.floor(lum.length * 0.05)] || 0, hi = lum[Math.floor(lum.length * 0.97)] || Infinity;
        // per-pixel channel signals of the usable mid-tones
        const px = [];
        // sky is left out, as phone ISPs do with sky segmentation (it is the light source, not a surface lit by it)
        const sky = (i) => met.depth && met.depth[i] >= 1e11;
        let nSky = 0; for (let i = 0; i < n; i++) if (sky(i)) nSky++;
        const useSky = nSky > 0.9 * n;
        // how bright the scene is (median luminance of surfaces): > ~1000 cd/m² only happens in daylight
        const ys = Array.from(met.Y).filter((_, i) => !met.isLight[i] && !sky(i)).sort((a, b) => a - b);
        const yMed = ys.length ? ys[ys.length >> 1] : 0;
        const daylight = 0.5 * Math.max(0, Math.min(1, (Math.log10(Math.max(yMed, 1e-6)) - 2) / 1.2));
        // far brighter than the surfaces around them: screens, lamps, specular glints (they don't show the light falling on the scene)
        const yCap = 6 * yMed;
        for (let i = 0; i < n; i++) {
          if (met.isLight[i] || met.rate[i] < lo || met.rate[i] > hi || (!useSky && sky(i)) || (yMed > 0 && !useSky && met.Y[i] > yCap)) continue;
          const v = new Float64Array(C);
          for (let c = 0; c < C; c++) { let s = 0; const W = met.Wc[c]; for (let m = 0; m < MB; m++) s += W[m] * met.spec[i * MB + m]; v[c] = s; }
          px.push(v);
        }
        // grey world first, then (like camera AWB) only the pixels that look near-neutral under that estimate:
        // a lawn or a blue sky says little about the light, grey gravel, concrete, clouds and bark say a lot
        const lchr = (v) => { const l = Array.from(v, (x) => Math.log(Math.max(x, 1e-30))); const g = l.reduce((a, b) => a + b, 0) / l.length; return l.map((x) => x - g); };
        const average = (keep) => { const a = new Float64Array(C); for (const v of keep) for (let c = 0; c < C; c++) a[c] += v[c]; return Array.from(a); };
        let est = estimateIlluminant(cam.channels, cam.trans, average(px), { daylight });
        if (C >= 3 && px.length > 50) {
          for (let it = 0; it < 3; it++) {
            const ref = lchr(cam.channels.map((ch) => { let s = 0; for (let i = 0; i < ch.S.length; i++) s += ch.S[i] * cam.trans[i] * est.spd[i] * (ch.unit ? ch.unit[i] : 1); return s; }));
            const dist = px.map((v) => { const q = lchr(v); let d = 0; for (let c = 0; c < C; c++) d += (q[c] - ref[c]) ** 2; return Math.sqrt(d); });
            let tau = 0.2, keep = [];
            for (; tau < 1.6; tau *= 1.5) { keep = px.filter((_, i) => dist[i] < tau); if (keep.length >= Math.max(30, px.length * 0.08)) break; }
            if (keep.length < 30) break;
            est = estimateIlluminant(cam.channels, cam.trans, average(keep), { daylight });
          }
        }
        cal = calibrate(cam.channels, cam.trans, est.spd);
        cal.awb = { cct: est.cct, tint: est.tint };
        met.preview = xyzPreview(met.X, met.Y, met.Z, met.pw, met.ph, toXYZ(est.spd));
      }
    }
    else {
      chanW = cam.channels.map((ch) => scene.comps.map((cp) => chanCompWeight(ch, cp.spd, cam.trans) * udcT));
      const Nm = Math.min(512, Math.max(256, G.N / 2));
      const f = Nm / G.N;
      meterJob = {
        sceneKey: scene.key,
        rowTiming: { rowOffset: 0, j0: ((G.y0 - body.h / 2) / G.q) * f, rows: (body.h / G.q) * f, span: 1, readout: 0, exposure: 0.01 },
        meter: { N: Nm, q: G.q / f, x0: G.x0, y0: G.y0, k: cam.k, frame: G.frame.map((v) => Math.round(v * f)), chanW, yW, mainQ: G.q, maxSources: Q.maxSources },
      };
      meterKey = `${scene.key}|${JSON.stringify(meterJob.meter.frame)}|${G.x0.toFixed(6)}|${G.y0.toFixed(6)}|${Nm}|${cam.k}`;
      met = await this.pool.run('meter', { job: meterJob, key: meterKey }, { worker: 0, gen });
    }
    if (gen !== this.gen) throw new Error('cancelled');
    // --- exposure
    const ex = cfg.exposure;
    const FW = body.fullWell;
    // multi-frame HDR meters for the mid-tones (short frames protect the highlights)
    const hdrM = cfg.isp.hdr && cfg.isp.hdr.mode && cfg.isp.hdr.mode !== 'off' && cfg.isp.hdr.mode !== 'night';
    const wMean = hdrM ? 0.25 : 0.7;
    const Ym = Math.exp(wMean * Math.log(Math.max(met.mean, 1e-30)) + (1 - wMean) * Math.log(Math.max(met.logMean, 1e-30)));
    const target = 0.14;
    let t, iso;
    const eq35 = cam.info.eq35;
    const isoMax = body.isoMax || ({ phone: 6400, udc: 3200, compact: 6400, dslr: 25600, mirrorless: 51200, medium: 12800, cinema: 12800 }[body.klass] || 12800);
    if (ex.mode === 'manual') { t = ex.shutter; iso = ex.iso; }
    else {
      let need = ((target * FW) / Math.max(Ym, 1e-30)) * 2 ** (ex.ev || 0);
      // highlight protection, as evaluative metering does: keep the brightest ~3% of the frame (lamps excluded) out of
      // clipping, but never pull the exposure down by more than 1.5 EV (multi-frame HDR protects highlights itself)
      const pHi = met.pHi ?? met.p98 ?? 0;
      const need0 = need;
      if (!hdrM && pHi > 0) need = Math.max(Math.min(need, (0.9 * FW * 2 ** (ex.ev || 0)) / pHi), need / 2 ** 1.5);
      // low-light target: like phone and camera AE, render dim scenes darker than mid-grey so night still looks like
      // night (−0 EV at EV100 ≥ 7, −1.5 EV at EV100 ≤ 0); together with the highlight pull at most −2 EV
      const Nf = cfg.camera.lens.fNumber || cam.info.N || 2;
      const ev100 = Math.log2((Nf * Nf) / need0) - Math.log2(body.baseISO / 100);
      need *= 2 ** (-1.5 * Math.min(1, Math.max(0, (7 - ev100) / 7)));
      need = Math.max(need, need0 / 4);
      // program line, as cameras of each class run it: hold a hand-holdable shutter speed and raise ISO first; only
      // past a class-typical ISO slow the shutter down to the stabilised limit; then go to the top ISO; then longer.
      // Cinema cameras hold a 180° shutter (1/48 s at 24 fps) and ride the ISO.
      const base = body.baseISO, kl = body.klass;
      const tMax = ex.tMax || Math.min(1 / 10, 2 / eq35);
      const cine = kl === 'cinema';
      const tPref = cine ? 1 / 48 : Math.min(tMax, 1 / Math.max(50, 2 * eq35));
      const isoPref = Math.min(isoMax, { phone: 800, udc: 800, compact: 1600, dslr: 3200, mirrorless: 6400, medium: 3200, cinema: isoMax }[kl] || 1600);
      t = Math.min(need, tPref);
      iso = Math.min(isoPref, Math.max(base, (base * need) / t));
      if ((base * need) / t > isoPref * 1.0001) {
        t = Math.min(cine ? 1 / 24 : tMax, (need * base) / isoPref);
        iso = Math.min(isoMax, Math.max(base, (base * need) / t));
        if ((base * need) / t > isoMax * 1.0001) t = Math.min(30, (need * base) / isoMax);
      }
      t = Math.max(1 / 32000, t);
      if (ex.mode === 'shutter') { t = ex.shutter; iso = Math.min(isoMax, Math.max(body.baseISO, (body.baseISO * need) / t)); }
      if (ex.mode === 'iso') { iso = ex.iso; t = Math.min(30, Math.max(1 / 32000, (need * body.baseISO) / iso)); }
      iso = Math.round(iso);
    }
    const gain = isoGain(body, iso);
    const clipE = FW / gain;
    const readout = body.shutter === 'global' ? 0 : (body.readoutMs || 10) / 1000;
    const flicker = is3d ? sceneHasFlicker3d(scene) : sceneHasFlicker(scene);
    const rowTiming = { rowOffset: 0, j0: (G.y0 - body.h / 2) / G.q, rows: body.h / G.q, span: 1, readout, exposure: flicker ? t : 0.01 };
    // --- optical render (cached)
    const job = {
      sceneKey: scene.key,
      grid: { N: G.N, q: G.q, x0: G.x0, y0: G.y0, k: cam.k, frame: G.frame },
      channels: cam.channels.map((ch) => ({ name: ch.name, S: ch.S, unit: ch.unit, key: ch.key })),
      trans: cam.trans, transKey: Array.from(cam.trans.filter((_, i) => i % 4 === 0), (v) => v.toFixed(4)).join(','),
      diff: cam.diff, fw: cam.fw, lambdaStep: Q.lambdaStep, lensSpec: cam.spec, fNumber: cfg.camera.lens.fNumber, imageZ: cam.imageZ,
      pinhole: cam.pinhole, pinholeR: cam.pinhole ? cfg.camera.lens.pinhole.D / 2 : 0, spotGrid: Q.spotGrid, glare: cam.glare, rowTiming,
      focusLayer: 0,
    };
    const optKey = JSON.stringify([this.camCache.key, scene.key, G.N, G.q, G.x0, G.y0, G.frame, Q, flicker || is3d ? [t, readout] : 0, is3d ? cfg.pose : 0]);
    let opt = this.optCache.key === optKey ? this.optCache.data : null;
    const stats = {};
    if (!opt && is3d) {
      opt = await this._optics3d(cfg, cam, G, Q, met, job, { t, clipE, rowTiming }, gen, onProgress, stats);
      this.optCache = { key: optKey, data: opt };
    }
    if (!opt) {
      const nL = scene.layers.length;
      const groups = Math.max(1, Math.floor(this.pool.size / C));
      let done = 0;
      const total = nL * C;
      const tasks = [];
      for (let li = 0; li < nL; li++) for (let c = 0; c < C; c++) {
        const w = (c % this.pool.size) + C * (li % groups);
        tasks.push(this.pool.run('layer', { job, li, chans: [c], withAlpha: c === 0 && li > 0 }, { worker: w, gen }).then((r) => {
          done++; onProgress(`Optics: layer ${li + 1}/${nL}, channel ${cam.channels[c].name}`, 0.05 + 0.7 * (done / total));
          return { li, c, r };
        }));
      }
      // ghosts in parallel (sources above ~80% of clipping)
      const thr = (0.8 * clipE) / t;
      const sr = cam.pinhole ? { list: [], veil: [] } : await this.pool.run('sources', { job: meterJob, key: meterKey, thr }, { worker: 0, gen });
      const sources = sr.list;
      sources.veil = sr.veil; sources.thr = thr;
      const ghostP = this._runGhosts(cfg, cam, G, Q, job, sources, gen, scene.key);
      const results = await Promise.all(tasks);
      if (gen !== this.gen) throw new Error('cancelled');
      // composite far -> near
      const n = G.rw * G.rh;
      const chans = Array.from({ length: C }, () => new Float32Array(n));
      const byLayer = Array.from({ length: nL }, () => ({}));
      for (const { li, c, r } of results) { byLayer[li][c] = r.imgs[c]; if (r.alpha) byLayer[li].alpha = r.alpha; Object.assign(stats, r.stats); }
      for (let li = 0; li < nL; li++) {
        const a = byLayer[li].alpha;
        for (let c = 0; c < C; c++) {
          const img = byLayer[li][c], o = chans[c];
          if (li === 0 || !a) for (let k = 0; k < n; k++) o[k] = (li === 0 ? 0 : o[k]) + img[k];
          else for (let k = 0; k < n; k++) o[k] = o[k] * (1 - Math.min(1, Math.max(0, a[k]))) + img[k];
        }
      }
      const { ghosts, ghostList } = await ghostP;
      opt = { chans, ghosts, ghostList, sources };
      this.optCache = { key: optKey, data: opt };
    }
    if (gen !== this.gen) throw new Error('cancelled');
    onProgress('Sensor & image processing', 0.85);
    // --- UDC display-on veil
    let veil = null, veilRow = null;
    const u = cfg.camera.udc;
    if (cam.udc && u && u.displayOn) {
      // area-averaged radiance of the OLED pixels right above the camera; a fraction leaks backwards into the lens
      const ps = panelSpectra('oled', 'diamond', u.nits ?? 400), fill = layoutFill('diamond');
      const col = u.color || [1, 1, 1];
      const L = new Float64Array(NL);
      for (let i = 0; i < NL; i++) L[i] = (u.leak ?? 0.02) * (col[0] * fill.R * ps.R[i] + col[1] * fill.G * ps.G[i] + col[2] * fill.B * ps.B[i]);
      veil = cam.channels.map((ch) => chanCompWeight(ch, L, cam.trans));
      const rt = { readout, exposure: t };
      const fn = rowFactorFn(rt, { hz: u.pwmHz ?? 240, duty: u.pwmDuty ?? 0.5 });
      veilRow = new Float32Array(G.oh);
      for (let j = 0; j < G.oh; j++) { const y = G.oy0 - (j + 0.5) * G.q; veilRow[j] = fn((body.h / 2 - y) / body.h); }
    }
    // --- lens-correction tables for the ISP
    const rgbIdx = [['R', 'FB', 'M'], ['G', 'Y', 'W', 'FM', 'E'], ['B', 'FT', 'C']].map((names) => {
      for (const nm of names) { const i = cam.channels.findIndex((ch) => ch.name === nm); if (i >= 0) return i; }
      return Math.min(C - 1, 1);
    });
    const corrections = cfg.isp.corrections || {};
    let correction = null;
    if (corrections.distortion || corrections.vignetting) {
      const nT = 128, rMax = cam.field.halfDiag * 1.4;
      const inv = rgbIdx.map((ci) => {
        const tab = G.wt[ci];
        const rhos = Array.from({ length: tab.nR }, (_, m) => (tab.rhoMax * m) / (tab.nR - 1));
        const rid = rhos.map((r, m) => r * tab.scale[m]);
        const s = new Float32Array(nT), v = new Float32Array(nT);
        for (let m = 0; m < nT; m++) {
          const r = (rMax * m) / (nT - 1);
          let rho = m === 0 ? 0 : invertTable(rid, rhos, r);
          if (rho === null) rho = r / tab.scale[tab.nR - 1];
          s[m] = m === 0 ? 1 / tab.scale[0] : rho / r;
          const ri = interpRI(cam.field, r);
          v[m] = Math.min(10, Math.pow(Math.max(ri, 0.02), -(corrections.vigStrength ?? 0.85)));
        }
        return { s, v, n: nT, rMax };
      });
      const sc = inv[1].s[Math.round((cam.field.halfDiag / rMax) * (nT - 1))];
      correction = { inv, alpha: corrections.distortion && sc > 1 ? 1 / sc : 1 };
    }
    // --- sensor description
    const cfa = cam.cfa;
    const frac = cam.channels.map((_, c) => (cfa.stacked ? 1 : cfa.tile.filter((v) => v === c).length / cfa.tile.length));
    let mix = null;
    if (!cfa.stacked) {
      mix = cam.channels.map((_, c) => {
        const row = new Float64Array(C);
        let cnt = 0;
        for (let y = 0; y < cfa.tileH; y++) for (let x = 0; x < cfa.tileW; x++) {
          if (cfa.tile[y * cfa.tileW + x] !== c) continue;
          for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const nx = (x + dx + cfa.tileW) % cfa.tileW, ny = (y + dy + cfa.tileH) % cfa.tileH;
            row[cfa.tile[ny * cfa.tileW + nx]]++; cnt++;
          }
        }
        const x = body.crosstalk || 0;
        return Array.from(row, (v, d) => (d === c ? 1 - x : 0) + (x * v) / Math.max(1, cnt));
      });
    }
    const sensor = {
      tile: cfa.tile, tileW: cfa.tileW, tileH: cfa.tileH, stacked: cfa.stacked, names: cam.channels.map((c) => c.name),
      fullWell: FW, readNoise: readNoiseAt(body, iso), dark: darkAt(body, cfg.exposure.tempC ?? 30), prnu: body.prnu ?? 0.005, adcBits: body.adcBits || 12,
      gain, olpf: body.olpf || 0, crosstalk: body.crosstalk || 0, bloom: body.bloom ?? 0.0, frac, mix,
    };
    const P = {
      geo: { mode: G.mode, q: G.q, rx0: G.rx0, ry0: G.ry0, rw: G.rw, rh: G.rh, ox0: G.ox0, oy0: G.oy0, dox0: G.dox0 ?? G.ox0, doy0: G.doy0 ?? G.oy0, ow: G.ow, oh: G.oh, s: G.s, B: G.B, px0: G.px0 || 0, py0: G.py0 || 0 },
      chans: opt.chans.map((a) => Float32Array.from(a)), ghosts: opt.ghosts ? opt.ghosts.map((a) => Float32Array.from(a)) : null,
      warp: G.wt, veil, veilRow, sensor, exposure: { t }, correction,
      isp: { ...cfg.isp, ccm: cal.ccm, wb: cal.wb }, colors: cam.channels.map((ch) => hexRGB(CHANNEL_COLORS[ch.name] || '#ffffff')),
      seed: cfg.seed || 1, noise: cfg.noise !== false,
    };
    const post = await this.pool.run('post', { P }, { gen, transfer: [...P.chans.map((a) => a.buffer), ...(P.ghosts || []).map((a) => a.buffer)] });
    if (gen !== this.gen) throw new Error('cancelled');
    onProgress('Done', 1);
    return {
      gen, post, scenePreview: { data: met.preview, w: met.pw, h: met.ph }, cam, geometry: G,
      meterMap: is3d ? { Y: met.Y, depth: met.depth, w: met.pw, h: met.ph, qm: met.qm, x0: met.x0m, y0: met.y0m } : null, bins: opt.bins || null,
      exposure: { t, iso, ev: Math.log2((100 * (cfg.camera.lens.fNumber || cam.info.N) ** 2) / (t * iso)), clipE, flicker },
      calibration: cal, ghostList: opt.ghostList, sources: opt.sources, stats, ms: performance.now() - t0,
      correction: correction ? { alpha: correction.alpha, distortion: !!corrections.distortion } : null, chanIdx: rgbIdx,
    };
  }

  /** PSF image for the analysis panel (diffraction ⊗ geometric, green channel, at focus distance) */
  async psf(cfg, scene, c = 1, n = 128) {
    const cam = this.camera(cfg.camera);
    const G = this.geometry(cam, { mode: 'native', roi: [0.5, 0.5] }, 'standard');
    await this.loadScene(scene);
    let li = 0, best = Infinity;
    scene.layers.forEach((l, i) => { const d = Math.abs(Math.log(l.d / (cam.focusDist || 1e9))); if (d < best) { best = d; li = i; } });
    const job = {
      sceneKey: scene.key, grid: { N: G.N, q: G.q, x0: G.x0, y0: G.y0, k: cam.k, frame: G.frame },
      channels: cam.channels.map((ch) => ({ name: ch.name, S: ch.S, unit: ch.unit, key: ch.key })), trans: cam.trans, transKey: 'psf',
      diff: cam.diff, fw: cam.fw, lambdaStep: 2, lensSpec: cam.spec, fNumber: cfg.camera.lens.fNumber, imageZ: cam.imageZ,
      pinhole: cam.pinhole, pinholeR: cam.pinhole ? cfg.camera.lens.pinhole.D / 2 : 0, spotGrid: 40, glare: cam.glare,
      rowTiming: { rowOffset: 0, j0: 0, rows: 1, span: 1, readout: 0, exposure: 0.01 }, wantPSF: true, focusLayer: li,
    };
    const img = await this.pool.run('psf', { job, c: Math.min(c, cam.channels.length - 1), li, n });
    return { img, n, q: G.q };
  }


  /** per-channel sensor weights in tracer bins (S·T·unit, mean over each bin) — no UDC factor */
  _chanBins(cam) {
    return cam.channels.map((ch) => weightBins(Float64Array.from(LAMBDA, (_, i) => ch.S[i] * cam.trans[i] * ch.unit[i])));
  }

  /** 3D metering: low-resolution trace of the frame (luminance, preview, depth range, bright regions) */
  async _meter3d(cfg, cam, G, Q, yW, gen, opts = {}) {
    const pose = poseRad(cfg.pose);
    const Nm = opts.Nm || Math.min(512, Math.max(256, G.N / 2));
    const f = Nm / G.N, qm = G.q / f;
    const [i0, i1, j0, j1] = G.frame.map((v) => Math.round(v * f));
    const udcT = cam.info.udcT;
    const Wc = this._chanBins(cam);
    const Wlum = new Float64Array(MB);
    for (let c = 0; c < Wc.length; c++) for (let m = 0; m < MB; m++) Wlum[m] += yW[c] * Wc[c][m] * udcT;
    const body = cam.body;
    const rowTiming = { rowOffset: 0, j0: ((G.y0 - body.h / 2) / G.q) * f, rows: (body.h / G.q) * f, span: 1, readout: 0, exposure: 0.01 };
    const w = i1 - i0, h = j1 - j0;
    const P = this.pool.size, chunk = Math.ceil(h / P);
    const tasks = [];
    for (let k = 0; k < P; k++) {
      const a = j0 + k * chunk, b = Math.min(j1, a + chunk);
      if (a >= b) continue;
      const job = { grid: { N: Nm, q: qm, x0: G.x0, y0: G.y0, k: cam.k }, rows: [a, b], cols: [i0, i1], cam: pose, gatherStep: 6, gatherRays: opts.rays ?? (Q.N <= 512 ? 16 : 32), bounces: 2, Wlum, rowTiming, seed: 7 };
      tasks.push(this.pool.run('meter3d', { job }, { worker: k, gen }).then((r) => ({ a, r })));
    }
    const parts = await Promise.all(tasks);
    const Y = new Float32Array(w * h), X = new Float32Array(w * h), Z = new Float32Array(w * h), rate = new Float32Array(w * h), depth = new Float32Array(w * h);
    const spec = new Float32Array(w * h * MB), isLight = new Uint8Array(w * h);
    let uLo = Infinity, uHi = -Infinity;
    for (const { a, r } of parts) {
      const o = (a - j0) * w;
      Y.set(r.Y, o); X.set(r.X, o); Z.set(r.Z, o); rate.set(r.rate, o); depth.set(r.depth, o); spec.set(r.spec, o * MB); isLight.set(r.isLight, o);
      uLo = Math.min(uLo, r.uLo); uHi = Math.max(uHi, r.uHi);
    }
    // centre-weighted metering with highlights capped (a lamp or the sun does not set the exposure)
    const vals = [];
    for (let k = 0; k < rate.length; k += 3) vals.push(Math.max(0, rate[k]));
    vals.sort((p, q) => p - q);
    const pct = (p) => vals[Math.min(vals.length - 1, Math.floor(p * vals.length))] || 0;
    const cap = Math.max(pct(0.5) * 6, pct(0.9) * 1.5);
    let sw = 0, sm = 0, sl = 0;
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const u = ((i + 0.5) / w - 0.5) * 2, v = ((j + 0.5) / h - 0.5) * 2;
      const ww = Math.exp(-1.2 * (u * u + v * v));
      const y = Math.min(cap, Math.max(0, rate[j * w + i]));
      sw += ww; sm += ww * y; sl += ww * Math.log(y + 1e-30);
    }
    const mean = sm / sw, logMean = Math.exp(sl / sw);
    // the brightest few percent of the frame that are not light sources (walls, windows, sky) for highlight protection
    const lit = [];
    for (let k = 0; k < rate.length; k += 3) if (!isLight[k]) lit.push(Math.max(0, rate[k]));
    lit.sort((p, q) => p - q);
    const pHi = lit.length ? lit[Math.min(lit.length - 1, Math.floor(0.97 * lit.length))] : 0;
    const preview = xyzPreview(X, Y, Z, w, h);
    return { mean, logMean, pHi, max: pct(1), preview, pw: w, ph: h, Y, X, Z, depth, spec, isLight, rate, uLo, uHi, qm, x0m: G.x0 + i0 * qm, y0m: G.y0 - j0 * qm, i0, j0, Wc, Wlum };
  }

  /** Fast interactive preview of a 3D scene (no optics/sensor): returns { data RGBA, w, h, Y, depth } */
  async preview3d(cfg, size = 160) {
    const gen = this.gen;
    const cam = this.camera(cfg.camera);
    await this.loadScene(cfg.scene);
    const G = this.geometry(cam, { mode: 'fit' }, 'draft');
    const fr = G.frame;
    const Nm = Math.max(64, Math.round((size / Math.max(1, fr[1] - fr[0])) * G.N));
    const cal = calibrate(cam.channels, cam.trans, cfg.scene.illum || ILLUMINANTS.D65.spd);
    const yW = cam.channels.map((_, c) => (cal.mono ? 1 : 0.2126 * cal.ccm[0][c] + 0.7152 * cal.ccm[1][c] + 0.0722 * cal.ccm[2][c]) * cal.wb[c]);
    const met = await this._meter3d(cfg, cam, G, QUALITY.draft, yW, gen, { Nm, rays: 8 });
    return { data: xyzPreview(met.X, met.Y, met.Z, met.pw, met.ph, toXYZ(cfg.scene.illum || ILLUMINANTS.D65.spd)), w: met.pw, h: met.ph, Y: met.Y, depth: met.depth };
  }

  /** Axial distance to the surface seen at normalised frame position (u, v in 0..1) — for tap-to-focus */
  async probe(cfg, u, v) {
    const cam = this.camera(cfg.camera);
    await this.loadScene(cfg.scene);
    const b = cam.body;
    const x = (u - 0.5) * b.w, y = (0.5 - v) * b.h;
    return this.pool.run('probe', { cam: poseRad(cfg.pose), tx: x / cam.k, ty: y / cam.k }, { worker: 0 });
  }

  /** 3D optics: depth-binned ray tracing -> per-bin, per-sub-band PSF imaging -> composite; ghosts from lights */
  async _optics3d(cfg, cam, G, Q, met, job, ex, gen, onProgress, stats) {
    const scene = cfg.scene;
    const pose = poseRad(cfg.pose);
    const C = cam.channels.length, nb = Q.bands;
    const Wc = met.Wc;
    // ---- spectral sub-bands per channel (equal response)
    const bandOf = [], bandSamples = [], alphaBand = [];
    for (let c = 0; c < C; c++) {
      const w = Wc[c];
      const tot = w.reduce((a, b) => a + b, 0) || 1;
      let cum = 0;
      const bo = new Int32Array(MB);
      for (let m = 0; m < MB; m++) { bo[m] = Math.min(nb - 1, Math.floor((nb * (cum + w[m] / 2)) / tot)); cum += w[m]; }
      bandOf.push(bo);
      const ranges = [], wsum = [];
      for (let b = 0; b < nb; b++) {
        let lo = -1, hi = -1, ws = 0;
        for (let m = 0; m < MB; m++) if (bo[m] === b && w[m] > 0) { if (lo < 0) lo = m; hi = m; ws += w[m]; }
        ranges.push(lo < 0 ? [0, 0] : [BIN_LO[lo], BIN_HI[hi]]); wsum.push(ws);
      }
      bandSamples.push(ranges);
      alphaBand.push(wsum.indexOf(Math.max(...wsum)));
    }
    const CB = C * nb;
    const W = [];
    for (let c = 0; c < C; c++) for (let b = 0; b < nb; b++) W.push(Float64Array.from({ length: MB }, (_, m) => (bandOf[c][m] === b ? Wc[c][m] : 0)));
    // ---- depth bins (uniform in 1/z so each step changes the defocus blur by ~1.5 px)
    const Dep = 2 * cam.p.epR, k = cam.k;
    const uf = isFinite(cam.focusDist) ? 1 / cam.focusDist : 0;
    const uLo = Math.max(0, (isFinite(met.uLo) ? met.uLo : 0) * 0.9), uHi = Math.max(uLo + 1e-12, (isFinite(met.uHi) ? met.uHi : 0) * 1.1);
    // one slice sits exactly on the focal plane; slices widen away from it (where the blur is large anyway)
    const duT = (1.0 * G.q) / Math.max(1e-9, Dep * k);
    const us = depthSlices(uLo, uHi, uf, duT, Q.maxBins);
    const nB = us.length;
    const binDepth = (b) => 1 / Math.max(1e-9, us[b]);
    // ---- traced region = frame + blur margin
    const blurPx = (Dep * k * Math.max(Math.abs(uLo - uf), Math.abs(uHi - uf))) / G.q;
    const [fi0, fi1, fj0, fj1] = G.frame;
    const guard = Math.min(fi0, fj0, G.N - fi1, G.N - fj1);
    const margin = Math.max(2, Math.min(guard - 2, Math.ceil(blurPx / 2) + 4));
    const ti0 = fi0 - margin, ti1 = fi1 + margin, tj0 = fj0 - margin, tj1 = fj1 + margin;
    // ghost sources first (quick, needs an idle worker)
    const thr = (0.8 * ex.clipE) / ex.t;
    const sources = await this._sources3d(cfg, cam, G, Q, met, thr, pose, gen);
    // ---- indirect-light gather grid for the whole traced region (computed once, smoothed, shared)
    const GS = Q.gatherStep;
    const gi0 = Math.floor(ti0 / GS) - 1, gi1 = Math.ceil(ti1 / GS) + 1, gj0 = Math.floor(tj0 / GS) - 1, gj1 = Math.ceil(tj1 / GS) + 1;
    const gw = gi1 - gi0, gh = gj1 - gj0;
    const gP = new Float64Array(gw * gh * 7), gE = new Float64Array(gw * gh * MB), gOK = new Uint8Array(gw * gh);
    {
      const per = Math.ceil(gh / (this.pool.size * 2));
      const gt = [];
      for (let a = gj0, n = 0; a < gj1; a += per, n++) {
        const grows = [a, Math.min(gj1, a + per)];
        gt.push(this.pool.run('gather', { job: { grid: { N: G.N, q: G.q, x0: G.x0, y0: G.y0, k }, cam: pose, gatherStep: GS, gatherRays: Q.gatherRays, bounces: Q.bounces, nShadow: Q.nShadow, nRect: Q.nRect, gcols: [gi0, gi1], grows, seed: cfg.seed || 1 } }, { worker: n % this.pool.size, gen }).then((r) => {
          const o = (grows[0] - gj0) * gw;
          gP.set(r.gP, o * 7); gE.set(r.gE, o * MB); gOK.set(r.gOK, o);
        }));
      }
      onProgress('Indirect light', 0.05);
      await Promise.all(gt);
      if (gen !== this.gen) throw new Error('cancelled');
    }
    const gEs = smoothGather(gP, gE, gOK, gw, gh, Q.gatherSmooth || 2);
    // many small row bands, stolen by whichever worker is free (mirror / glass regions cost far more than walls)
    const nChunks = this.pool.size * 8, chunk = Math.ceil((tj1 - tj0) / nChunks);
    const tjob = {
      gather: { gi0, gj0, gw, gh, gP, gE: gEs, gOK },
      grid: { N: G.N, q: G.q, x0: G.x0, y0: G.y0, k }, cols: [ti0, ti1], cam: pose, SS: Q.SS, W, bins: { us: Float64Array.from(us), n: nB },
      gatherStep: Q.gatherStep, gatherRays: Q.gatherRays, bounces: Q.bounces, rowTiming: ex.rowTiming, maxDepth: Math.max(Q.maxDepth, Math.min(24, scene.depth || 0)), nShadow: Q.nShadow, nRect: Q.nRect, nRough: Q.nRough, seed: cfg.seed || 1,
    };
    let done = 0;
    const traces = [];
    for (let a = tj0, n = 0; a < tj1; a += chunk, n++) {
      const rows = [a, Math.min(tj1, a + chunk)];
      traces.push(this.pool.run('trace', { job: { ...tjob, rows } }, { worker: n % this.pool.size, gen, steal: true }).then((r) => { done++; onProgress(`Ray tracing the scene (${Math.round((100 * done) / traces.length)}%)`, 0.05 + 0.45 * (done / traces.length)); return r; }));
    }
    // ghosts from lights / sun / bright regions run alongside
    const ghostP = this._runGhosts(cfg, cam, G, Q, job, sources, gen);
    const parts = await Promise.all(traces);
    if (gen !== this.gen) throw new Error('cancelled');
    // ---- image each (bin, channel)
    const groups = Math.max(1, Math.floor(this.pool.size / C));
    const tasks = [];
    const pin = new Map(); // per-bin pinhole coverage (visibility-normalised), for the partial-occlusion fill mask
    let ldone = 0;
    for (let b = 0; b < nB; b++) {
      let n = 0;
      for (const p of parts) n += p[b].n;
      if (!n) continue;
      const idx = new Int32Array(n), alpha = new Float32Array(n);
      { let o = 0; for (const p of parts) { idx.set(p[b].idx, o); alpha.set(p[b].alpha, o); o += p[b].n; } }
      pin.set(b, { idx, alpha });
      for (let c = 0; c < C; c++) {
        const vals = new Float32Array(n * nb);
        let o = 0;
        for (const p of parts) {
          const pv = p[b].vals, pn = p[b].n;
          for (let r = 0; r < pn; r++) for (let bb = 0; bb < nb; bb++) vals[(o + r) * nb + bb] = pv[r * CB + c * nb + bb];
          o += pn;
        }
        const ljob = { ...job, bands: bandSamples[c], alphaBand: alphaBand[c], d: Math.min(1e9, binDepth(b)), recs: { n, idx: c === 0 ? idx : idx.slice(), alpha: c === 0 ? alpha : alpha.slice(), vals } };
        const wk = (c % this.pool.size) + C * (b % groups);
        tasks.push(this.pool.run('layer3d', { job: ljob, c, withAlpha: c === 0 }, { worker: wk, gen, transfer: [vals.buffer] }).then((r) => {
          ldone++; onProgress(`Optics: depth layer ${b + 1}/${nB}`, 0.5 + 0.3 * (ldone / (nB * C)));
          return { b, c, r };
        }));
      }
    }
    const results = await Promise.all(tasks);
    if (gen !== this.gen) throw new Error('cancelled');
    const nPix = G.rw * G.rh;
    const chans = Array.from({ length: C }, () => new Float32Array(nPix));
    const byBin = new Map();
    for (const { b, c, r } of results) {
      if (!byBin.has(b)) byBin.set(b, {});
      const e = byBin.get(b);
      e[c] = r.img; if (r.alpha) e.alpha = r.alpha;
      stats[c] = { eta: r.eta };
    }
    const order = [...byBin.keys()].sort((p, q) => p - q);
    // Partial occlusion: a lens sees "around" a defocused foreground object by up to its blur radius, so a farther
    // layer's holes (where a nearer object hid it from the pinhole camera ray) are filled from its own surroundings,
    // out to the largest blur radius of the layers in front. Opaque in-focus foregrounds still cover the fill.
    // Only pixels that nearer layers hid from the pinhole ray are filled (not the open gaps of a mesh's own layer).
    const blurR = (b) => (Dep * k * Math.abs(1 / binDepth(b) - uf)) / G.q / 2;
    // A surface between two bin centres is dithered over both, so the adjacent nearer bin is the same surface (or one
    // at practically the same depth): it is not counted as an occluder to see around.
    let A = new Float32Array(nPix), Aprev = new Float32Array(nPix), lastB = -1;
    const occl = new Map();
    for (let n = order.length - 1; n >= 0; n--) {
      const b = order[n], pb = pin.get(b);
      occl.set(b, lastB === b + 1 ? Aprev : Float32Array.from(A));
      Aprev = Float32Array.from(A);
      lastB = b;
      if (!pb) continue;
      for (let r = 0; r < pb.idx.length; r++) {
        const i = (pb.idx[r] % G.N) - fi0, j = Math.floor(pb.idx[r] / G.N) - fj0;
        if (i < 0 || j < 0 || i >= G.rw || j >= G.rh) continue;
        const q = j * G.rw + i;
        A[q] = Math.min(1, A[q] + pb.alpha[r] * (1 - A[q]));
      }
    }
    order.forEach((b, n) => {
      const e = byBin.get(b);
      if (!e.alpha) return;
      // the hidden part is needed out to the larger of the occluders' blur (seen around them) and this layer's own
      // blur (its defocused image reaches behind the occluder's edge)
      let rMax = blurR(b);
      for (let m = n + 1; m < order.length; m++) rMax = Math.max(rMax, blurR(order[m]));
      if (rMax < 1.5) return;
      const levels = Math.min(7, Math.ceil(Math.log2(rMax + 1)));
      pushPullFill(e, C, G.rw, G.rh, levels, occlMask(occl.get(b), G.rw, G.rh, Math.ceil(blurR(b)) + 1));
    });
    order.forEach((b) => {
      const e = byBin.get(b), a = e.alpha;
      for (let c = 0; c < C; c++) {
        const img = e[c], o = chans[c];
        if (!img) continue;
        if (!a) for (let q = 0; q < nPix; q++) o[q] += img[q];
        else for (let q = 0; q < nPix; q++) o[q] = o[q] * (1 - Math.min(1, Math.max(0, a[q]))) + img[q];
      }
    });
    const { ghosts, ghostList } = await ghostP;
    return { chans, ghosts, ghostList, sources, bins: { n: nB, uLo, us, depths: order.map(binDepth), margin } };
  }

  /** Ghost sources for a 3D scene: every lamp / panel light / the sun (even outside the frame, if not hidden) + bright extended regions */
  async _sources3d(cfg, cam, G, Q, met, thr, pose, gen) {
    if (cam.pinhole || cfg.ghosts === false) return [];
    const sc = cfg.scene;
    const B = basis(pose);
    const pxSolid = (G.q / cam.k) ** 2;
    const halfDiag = Math.hypot(cam.body.w, cam.body.h) / 2 / cam.k;
    const cand = [];
    const add = (dir, dist, L, omega, obj) => {
      const zc = dir[0] * B.f[0] + dir[1] * B.f[1] + dir[2] * B.f[2];
      if (zc < 0.1) return;
      const tx = (dir[0] * B.r[0] + dir[1] * B.r[1] + dir[2] * B.r[2]) / zc, ty = (dir[0] * B.u[0] + dir[1] * B.u[1] + dir[2] * B.u[2]) / zc;
      if (Math.hypot(tx, ty) > 1.6 * halfDiag + 0.05) return;
      let rate = 0;
      for (let m = 0; m < MB; m++) rate += met.Wlum[m] * L[m];
      const flux = (rate * omega) / pxSolid;
      if (flux < 0.5 * thr) return;
      const ang = Math.sqrt(omega / Math.PI) * 2 / Math.max(0.1, zc); // apparent diameter (tan units)
      cand.push({ dir, dist, obj, tanX: tx, tanY: ty, spdBins: L.map((v) => (v * omega) / pxSolid), flux, ext: [ang, ang] });
    };
    for (const l of sc.lights) {
      const v = [l.c[0] - pose.pos[0], l.c[1] - pose.pos[1], l.c[2] - pose.pos[2]];
      const d = Math.hypot(...v), dir = v.map((x) => x / d);
      let omega;
      if (l.type === 'sphere') {
        if (d <= l.r) continue;
        omega = (Math.PI * l.r * l.r) / (d * d);
        if (l.prof) omega *= profile(l.prof, dir.map((x) => -x));
      } else {
        const cosL = -(dir[0] * l.n[0] + dir[1] * l.n[1] + dir[2] * l.n[2]);
        const c2 = l.twoSided ? Math.abs(cosL) : cosL;
        if (c2 <= 0) continue;
        omega = (l.area * c2) / (d * d);
      }
      add(dir, d - (l.r || 0) * 1.01, l.L, omega, l.obj);
    }
    if (sc.sun) {
      const Om = 2 * Math.PI * (1 - sc.sun.cosR);
      add(sc.sun.dir, Infinity, sc.sun.E.map((v) => v / Om), Om, -1);
    }
    cand.sort((a, b) => b.flux - a.flux);
    cand.length = Math.min(cand.length, Q.maxSources);
    let vis = [];
    if (cand.length) vis = await this.pool.run('lightvis', { cam: pose, list: cand.map((c) => ({ dir: c.dir, dist: c.dist, obj: c.obj })) }, { worker: 0, gen });
    const out = [];
    cand.forEach((c, i) => { if (vis[i] > 0.01) out.push({ tanX: c.tanX, tanY: c.tanY, spd: Array.from(unbin(c.spdBins.map((v) => v * vis[i]))), w: c.flux * vis[i], kind: 'light', ext: c.ext }); });
    // bright extended regions (sky, windows, screens) from the metering trace, 8x8 tiles
    const w = met.pw, h = met.ph, T = 8, area = (met.qm / G.q) ** 2;
    const tiles = new Map();
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const o = j * w + i;
      if (met.isLight[o] || met.rate[o] < thr) continue;
      const key = ((j / T) | 0) * 4096 + ((i / T) | 0);
      let t = tiles.get(key);
      if (!t) { t = { key, w: 0, x: 0, y: 0, s: new Float64Array(MB), i0: i, i1: i, j0: j, j1: j }; tiles.set(key, t); }
      t.i0 = Math.min(t.i0, i); t.i1 = Math.max(t.i1, i); t.j0 = Math.min(t.j0, j); t.j1 = Math.max(t.j1, j);
      const y = met.rate[o];
      t.w += y; t.x += y * (met.x0m + (i + 0.5) * met.qm); t.y += y * (met.y0m - (j + 0.5) * met.qm);
      for (let m = 0; m < MB; m++) t.s[m] += met.spec[o * MB + m] * area;
    }
    const tl = [...tiles.values()].sort((a, b) => b.w - a.w).slice(0, Math.max(0, Q.maxSources - out.length));
    for (const t of tl) out.push({ tanX: t.x / t.w / cam.k, tanY: t.y / t.w / cam.k, spd: Array.from(unbin(t.s)), w: t.w, kind: 'region', ext: [((t.i1 - t.i0 + 1) * met.qm) / cam.k, ((t.j1 - t.j0 + 1) * met.qm) / cam.k] });
    // everything else in the frame also sends light down every ghost path: a coarse grid of extended "veil" sources
    // (their ghosts are broad, so they are traced on a coarse grid). This is the scene-dependent veiling glare.
    const used = new Set(tl.map((t) => t.key));
    // lights already traced individually: skip their own pixels (every other light still feeds the veil at its
    // real brightness)
    const discs = out.filter((s) => s.kind === 'light').map((s) => [(s.tanX * cam.k - met.x0m) / met.qm - 0.5, (met.y0m - s.tanY * cam.k) / met.qm - 0.5, Math.max(1.5, (s.ext[0] * cam.k) / met.qm / 2 + 1)]);
    const inDisc = (i, j) => discs.some(([x, y, r]) => (i - x) ** 2 + (j - y) ** 2 <= r * r);
    const VT = Math.max(T, Math.ceil(Math.max(w, h) / 12));
    const vt = new Map();
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const o = j * w + i;
      if (met.isLight[o] && inDisc(i, j)) continue;
      if (met.rate[o] >= thr && used.has(((j / T) | 0) * 4096 + ((i / T) | 0))) continue;
      const y = met.rate[o];
      if (!(y > 0)) continue;
      const key = ((j / VT) | 0) * 4096 + ((i / VT) | 0);
      let t = vt.get(key);
      if (!t) { t = { w: 0, x: 0, y: 0, s: new Float64Array(MB), i0: i, i1: i, j0: j, j1: j }; vt.set(key, t); }
      t.i0 = Math.min(t.i0, i); t.i1 = Math.max(t.i1, i); t.j0 = Math.min(t.j0, j); t.j1 = Math.max(t.j1, j);
      t.w += y; t.x += y * (met.x0m + (i + 0.5) * met.qm); t.y += y * (met.y0m - (j + 0.5) * met.qm);
      for (let m = 0; m < MB; m++) t.s[m] += met.spec[o * MB + m] * area;
    }
    out.veil = [...vt.values()].map((t) => ({ tanX: t.x / t.w / cam.k, tanY: t.y / t.w / cam.k, spd: Array.from(unbin(t.s)), w: t.w, kind: 'veil', ext: [((t.i1 - t.i0 + 1) * met.qm) / cam.k, ((t.j1 - t.j0 + 1) * met.qm) / cam.k] }));
    out.thr = thr;
    return out;
  }

  _runGhosts(cfg, cam, G, Q, job, sources, gen, sceneKey) {
    const udcT = cam.info.udcT;
    const ghostP = [];
    if (sources.length && cfg.ghosts !== false) {
      const per = Math.ceil(sources.length / this.pool.size);
      for (let w = 0; w < this.pool.size; w++) {
        const sub = sources.slice(w * per, (w + 1) * per);
        if (!sub.length) continue;
        const gjob = {
          sceneKey, lensSpec: cam.spec, fNumber: cfg.camera.lens.fNumber, imageZ: cam.imageZ, pinhole: cam.pinhole, diff: cam.diff,
          channels: job.channels, trans: cam.trans, grid: { q: G.q, x0: G.ox0, y0: G.oy0, frame: [0, G.ow, 0, G.oh] },
          ghost: { sensorR: cam.body.sensorR ?? 0.03, grid: Q.ghostGrid, maxPairs: 80 },
        };
        ghostP.push(this.pool.run('ghosts', { job: gjob, sources: sub }, { worker: (w + 1) % this.pool.size, gen, steal: true }));
      }
    }
    // the rest of the scene: coarse ghost grid, upsampled below
    const veil = sources.veil || [];
    const F = Math.max(1, Math.round(Math.max(G.ow, G.oh) / 128));
    const vw = Math.ceil(G.ow / F), vh = Math.ceil(G.oh / F);
    if (veil.length && cfg.ghosts !== false) {
      const per = Math.ceil(veil.length / this.pool.size);
      for (let w = 0; w < this.pool.size; w++) {
        const sub = veil.slice(w * per, (w + 1) * per);
        if (!sub.length) continue;
        const gjob = {
          sceneKey, lensSpec: cam.spec, fNumber: cfg.camera.lens.fNumber, imageZ: cam.imageZ, pinhole: cam.pinhole, diff: cam.diff,
          channels: job.channels, trans: cam.trans, grid: { q: G.q * F, x0: G.ox0, y0: G.oy0, frame: [0, vw, 0, vh] },
          // ghosts fainter than ~3e-5 of the clip level are invisible even when dozens of them overlap
          ghost: { sensorR: cam.body.sensorR ?? 0.03, grid: 8, maxPairs: 48, minRate: (sources.thr || 0) * 3e-5 * F * F },
        };
        ghostP.push(this.pool.run('ghosts', { job: gjob, sources: sub }, { worker: w % this.pool.size, gen, steal: true }).then((r) => ({ ...r, coarse: F, list: [] })));
      }
    }
    return Promise.all(ghostP).then((gres) => {
      let ghosts = null; const ghostList = [];
      if (gres.length) {
        const C = cam.channels.length;
        ghosts = Array.from({ length: C }, () => new Float32Array(G.ow * G.oh));
        for (const g of gres) {
          if (g.coarse) { g.imgs.forEach((im, c) => upsampleAdd(ghosts[c], G.ow, G.oh, im, vw, vh, g.coarse, udcT)); continue; }
          g.imgs.forEach((im, c) => { const o = ghosts[c]; for (let k = 0; k < o.length; k++) o[k] += im[k] * udcT; }); ghostList.push(...g.list);
        }
        ghostList.sort((a, b) => b.strength - a.strength);
      }
      return { ghosts, ghostList };
    });
  }

  /** abandon the render in progress (queued work is dropped; running tasks finish) */
  cancel() { this.gen++; this.pool.cancelBefore(this.gen); }

  optimizeLens(spec, vars, opts, iterations, onProgress) {
    return this.pool.run('optimize', { spec, vars, opts, iterations }, { onProgress });
  }
}

/**
 * Depth slices (inverse distances u = 1/z, ascending) covering [uLo, uHi] with one slice on the focus uf.
 * Steps start at duT (≈ 1 px change of defocus blur) next to focus and grow geometrically (ratio r) so that no
 * more than maxN slices are needed; the blur assigned to a point is then off by at most ~(r-1)/2 of its own size.
 */
export function depthSlices(uLo, uHi, uf, duT, maxN) {
  if (!(uHi > uLo)) return [Math.max(0, uLo)];
  const a = Math.min(uHi, Math.max(uLo, uf));
  const cnt = (len, r) => (len <= 1e-15 ? 0 : r === 1 ? Math.ceil(len / duT - 1e-9) : Math.ceil(Math.log(1 + (len * (r - 1)) / duT) / Math.log(r) - 1e-9));
  const need = (r) => 1 + cnt(a - uLo, r) + cnt(uHi - a, r);
  let r = 1;
  if (need(1) > maxN) { let lo = 1, hi = 64; for (let it = 0; it < 50; it++) { const m = (lo + hi) / 2; if (need(m) > maxN) lo = m; else hi = m; } r = hi; }
  const us = [a];
  for (const sg of [-1, 1]) {
    const lim = sg < 0 ? uLo : uHi;
    let u = a, st = duT;
    for (let it = 0; it < maxN && Math.abs(lim - u) > 1e-15; it++) {
      u += sg * st; st *= r;
      if (sg * (lim - u) < 0.5 * st) u = lim; // a sliver left over: end on the limit instead
      us.push(u);
    }
  }
  us.sort((x, y) => x - y);
  return us.filter((u, i) => i === 0 || u - us[i - 1] > 1e-15);
}

const D2R = Math.PI / 180;
function poseRad(p = {}) { return { pos: p.pos || [0, 1500, -3000], yaw: (p.yaw || 0) * D2R, pitch: (p.pitch || 0) * D2R, roll: (p.roll || 0) * D2R }; }
function basis(c) {
  const f = [Math.sin(c.yaw) * Math.cos(c.pitch), Math.sin(c.pitch), Math.cos(c.yaw) * Math.cos(c.pitch)];
  let r = [Math.cos(c.yaw), 0, -Math.sin(c.yaw)];
  let u = [f[1] * r[2] - f[2] * r[1], f[2] * r[0] - f[0] * r[2], f[0] * r[1] - f[1] * r[0]];
  if (c.roll) { const cs = Math.cos(c.roll), sn = Math.sin(c.roll); const r2 = r.map((v, i) => cs * v + sn * u[i]), u2 = u.map((v, i) => -sn * r[i] + cs * v); r = r2; u = u2; }
  return { f, r, u };
}
function profile(p, w) {
  const c = w[0] * p.dir[0] + w[1] * p.dir[1] + w[2] * p.dir[2];
  const k = p.cut ? (() => { const t = Math.max(0, Math.min(1, (w[1] - p.cut.s0) / (p.cut.s1 - p.cut.s0))); return 1 - (1 - p.cut.leak) * t * t * (3 - 2 * t); })() : 1;
  if (c >= p.cosIn) return k;
  if (c <= p.cosOut) return (p.back ?? 0) * k;
  const t = (c - p.cosOut) / (p.cosIn - p.cosOut);
  return ((p.back ?? 0) + (1 - (p.back ?? 0)) * t * t * (3 - 2 * t)) * k;
}
/** XYZ (absolute) -> display-referred sRGB preview with a global exposure key and gentle highlight roll-off */
function xyzPreview(X, Y, Z, w, h, white) {
  // von Kries adaptation of the scene white to D65 (approximate visual adaptation)
  let ax = 1, az = 1;
  if (white) { const d = toXYZ(ILLUMINANTS.D65.spd), wn = white.map((v) => v / white[1]), dn = d.map((v) => v / d[1]); ax = dn[0] / wn[0]; az = dn[2] / wn[2]; }
  let sl = 0, n = 0;
  for (let i = 0; i < Y.length; i++) { sl += Math.log(Math.max(Y[i], 1e-6)); n++; }
  const key = Math.exp(sl / Math.max(1, n));
  const scale = 0.18 / Math.max(1e-9, key);
  const out = new Uint8ClampedArray(w * h * 4);
  const tm = (v) => { v = Math.max(0, v); return 255 * srgbEncode(v / (1 + v / 4)); };
  for (let i = 0; i < w * h; i++) {
    const x = X[i] * scale * ax, y = Y[i] * scale, z = Z[i] * scale * az;
    out[i * 4] = tm(XYZ_TO_SRGB[0][0] * x + XYZ_TO_SRGB[0][1] * y + XYZ_TO_SRGB[0][2] * z);
    out[i * 4 + 1] = tm(XYZ_TO_SRGB[1][0] * x + XYZ_TO_SRGB[1][1] * y + XYZ_TO_SRGB[1][2] * z);
    out[i * 4 + 2] = tm(XYZ_TO_SRGB[2][0] * x + XYZ_TO_SRGB[2][1] * y + XYZ_TO_SRGB[2][2] * z);
    out[i * 4 + 3] = 255;
  }
  return out;
}

function interpRI(field, r) {
  const { ri, riR } = field;
  const t = Math.min(ri.length - 1.0001, (r / riR[riR.length - 1]) * (ri.length - 1));
  const a = Math.floor(t), f = t - a;
  return ri[a] * (1 - f) + ri[a + 1] * f;
}

export { QUALITY };
