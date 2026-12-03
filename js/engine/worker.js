// Web Worker entry: receives scenes and render tasks from the main-thread engine.
import { imageLayer, psfPreview, renderLayer, makeRowFactor, imageBin } from './layer.js';
import { loadScene3D, traceBlock, traceMeter, probeDepth, sceneLoaded, lightVisibility, gatherGrid } from './tracer.js';
import { renderCards } from './cards.js';
import { computeGhosts } from './ghosts.js';
import { runPost } from './post.js';
import { optimize } from './optimize.js';
import { NL, XBAR, YBAR, ZBAR, XYZ_TO_SRGB, srgbEncode, DL } from './spectra.js';

const scenes = new Map();
let lastMeter = null;

function withScene(job) {
  const sc = scenes.get(job.sceneKey);
  if (!sc) throw new Error('scene not loaded: ' + job.sceneKey);
  return { ...job, layers: sc.layers, comps: sc.comps };
}

/** Low-resolution un-blurred render of the whole scene: metering, scene preview, bright sources. */
function meter(job0) {
  const job = withScene(job0);
  const m = job.meter; // { N, q, x0, y0, frame:[i0,i1,j0,j1], chanW: [C][K] scalar weights, yW:[C], thrRate, maxSources, k }
  const N = m.N, K = job.comps.length;
  const acc = Array.from({ length: K }, () => new Float32Array(N * N));
  const rowFactor = makeRowFactor(job);
  for (const layer of job.layers) {
    const comps = job.comps.map((_, kk) => (layer.used.includes(kk) ? new Float32Array(N * N) : null));
    const alpha = new Float32Array(N * N);
    renderCards(layer.cards, { N, x0: m.x0, y0: m.y0, q: m.q, k: m.k, d: layer.d, comps, alpha, cols: [0, N], rows: [0, N], rowFactor });
    for (let kk = 0; kk < K; kk++) {
      const a = acc[kk], c = comps[kk];
      for (let i = 0; i < N * N; i++) a[i] = a[i] * (1 - Math.min(1, alpha[i])) + (c ? c[i] : 0);
    }
  }
  // channel images (rates) and "luminance" for metering
  const C = m.chanW.length;
  const Yl = new Float32Array(N * N);
  for (let i = 0; i < N * N; i++) {
    let y = 0;
    for (let c = 0; c < C; c++) { let v = 0; for (let kk = 0; kk < K; kk++) v += m.chanW[c][kk] * acc[kk][i]; y += m.yW[c] * v; }
    Yl[i] = y;
  }
  const [i0, i1, j0, j1] = m.frame;
  // metering: centre-weighted mean with highlights capped (so a tiny sun or lamp doesn't set the exposure)
  const vals = [];
  let mx = 0;
  for (let j = j0; j < j1; j += 2) for (let i = i0; i < i1; i += 2) { const y = Math.max(0, Yl[j * N + i]); vals.push(y); if (y > mx) mx = y; }
  vals.sort((a, b) => a - b);
  const pct = (p) => vals[Math.min(vals.length - 1, Math.floor(p * vals.length))] || 0;
  const cap = Math.max(pct(0.5) * 6, pct(0.9) * 1.5);
  let sw = 0, sm = 0, sl = 0;
  for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) {
    const u = ((i + 0.5 - (i0 + i1) / 2) / (i1 - i0)) * 2, v = ((j + 0.5 - (j0 + j1) / 2) / (j1 - j0)) * 2;
    const w = Math.exp(-1.2 * (u * u + v * v));
    const y = Math.min(cap, Math.max(0, Yl[j * N + i]));
    sw += w; sm += w * y; sl += w * Math.log(y + 1e-30);
  }
  const mean = sm / sw, logMean = Math.exp(sl / sw);
  // scene preview (CIE XYZ -> sRGB) normalised to the metered level
  const xyzW = job.comps.map((cp) => { let X = 0, Y = 0, Z = 0; for (let l = 0; l < NL; l++) { X += cp.spd[l] * XBAR[l]; Y += cp.spd[l] * YBAR[l]; Z += cp.spd[l] * ZBAR[l]; } return [X * DL, Y * DL, Z * DL]; });
  const fw = i1 - i0, fh = j1 - j0;
  const prev = new Uint8ClampedArray(fw * fh * 4);
  let ySum = 0, wN = 0;
  for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) { let Y = 0; for (let kk = 0; kk < K; kk++) Y += xyzW[kk][1] * acc[kk][j * N + i]; ySum += Math.log(Y + 1e-12); wN++; }
  const key = Math.exp(ySum / wN);
  const scale = 0.18 / Math.max(1e-12, Math.sqrt(key * Math.max(key, (mean / (logMean || 1)) * key)));
  for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) {
    let X = 0, Y = 0, Z = 0;
    for (let kk = 0; kk < K; kk++) { const a = acc[kk][j * N + i]; if (!a) continue; X += xyzW[kk][0] * a; Y += xyzW[kk][1] * a; Z += xyzW[kk][2] * a; }
    const r = (XYZ_TO_SRGB[0][0] * X + XYZ_TO_SRGB[0][1] * Y + XYZ_TO_SRGB[0][2] * Z) * scale;
    const g = (XYZ_TO_SRGB[1][0] * X + XYZ_TO_SRGB[1][1] * Y + XYZ_TO_SRGB[1][2] * Z) * scale;
    const b = (XYZ_TO_SRGB[2][0] * X + XYZ_TO_SRGB[2][1] * Y + XYZ_TO_SRGB[2][2] * Z) * scale;
    const o = ((j - j0) * fw + (i - i0)) * 4;
    const tm = (v) => { v = Math.max(0, v); return 255 * srgbEncode(v / (1 + v / 4)); };
    prev[o] = tm(r); prev[o + 1] = tm(g); prev[o + 2] = tm(b); prev[o + 3] = 255;
  }
  return { mean, logMean, max: mx, p50: pct(0.5), p98: pct(0.98), preview: prev, pw: fw, ph: fh, Yl, acc };
}

/** Find bright sources for ghosts given a threshold rate on the meter grid. */
function findSources(job0, met, thr) {
  const job = withScene(job0);
  const m = job.meter, N = m.N, K = job.comps.length;
  const T = 8; // tile size in meter pixels
  const tiles = new Map();
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const y = met.Yl[j * N + i];
    if (y < thr) continue;
    const key = ((j / T) | 0) * 1000 + ((i / T) | 0);
    let t = tiles.get(key);
    if (!t) { t = { key, w: 0, x: 0, y: 0, coef: new Float64Array(K) }; tiles.set(key, t); }
    t.w += y; t.x += y * (m.x0 + (i + 0.5) * m.q); t.y += y * (m.y0 - (j + 0.5) * m.q);
    for (let kk = 0; kk < K; kk++) t.coef[kk] += met.acc[kk][j * N + i];
  }
  const area = (m.q / m.mainQ) ** 2; // meter pixel area in main fine pixels
  const list = [...tiles.values()].sort((a, b) => b.w - a.w).slice(0, m.maxSources || 12);
  // the rest of the scene as coarse extended "veil" sources (scene-dependent veiling glare through the ghost paths)
  const used = new Set(list.map((t) => t.key));
  const VT = Math.max(T, Math.ceil(N / 12));
  const vt = new Map();
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const y = met.Yl[j * N + i];
    if (!(y > 0)) continue;
    if (y >= thr && used.has(((j / T) | 0) * 1000 + ((i / T) | 0))) continue;
    const key = ((j / VT) | 0) * 1000 + ((i / VT) | 0);
    let t = vt.get(key);
    if (!t) { t = { w: 0, x: 0, y: 0, coef: new Float64Array(K), i0: i, i1: i, j0: j, j1: j }; vt.set(key, t); }
    t.i0 = Math.min(t.i0, i); t.i1 = Math.max(t.i1, i); t.j0 = Math.min(t.j0, j); t.j1 = Math.max(t.j1, j);
    t.w += y; t.x += y * (m.x0 + (i + 0.5) * m.q); t.y += y * (m.y0 - (j + 0.5) * m.q);
    for (let kk = 0; kk < K; kk++) t.coef[kk] += met.acc[kk][j * N + i];
  }
  const veil = [...vt.values()].map((t) => ({ tanX: t.x / t.w / m.k, tanY: t.y / t.w / m.k, coef: Array.from(t.coef, (v) => v * area), w: t.w, kind: 'veil', ext: [((t.i1 - t.i0 + 1) * m.q) / m.k, ((t.j1 - t.j0 + 1) * m.q) / m.k] }));
  return { list: list.map((t) => ({ tanX: t.x / t.w / m.k, tanY: t.y / t.w / m.k, coef: Array.from(t.coef, (v) => v * area), w: t.w })), veil };
}

self.onmessage = (e) => {
  const msg = e.data;
  try {
    let result, transfer = [];
    switch (msg.type) {
      case 'scene':
        scenes.clear(); // keep one scene per worker (memory)
        scenes.set(msg.key, msg.scene);
        result = true; break;
      case 'meter': {
        const met = meter(msg.job);
        lastMeter = { key: msg.key, job: msg.job, met };
        result = { mean: met.mean, logMean: met.logMean, max: met.max, p50: met.p50, p98: met.p98, preview: met.preview, pw: met.pw, ph: met.ph };
        transfer = [met.preview.buffer];
        break;
      }
      case 'sources': {
        // uses the cached meter render when it matches
        let met = lastMeter && lastMeter.key === msg.key ? lastMeter.met : null;
        if (!met) met = meter(msg.job);
        result = findSources(msg.job, met, msg.thr);
        break;
      }
      case 'layer': {
        const job = withScene(msg.job);
        const r = imageLayer(job, msg.li, msg.chans, msg.withAlpha);
        result = r;
        for (const k in r.imgs) transfer.push(r.imgs[k].buffer);
        if (r.alpha) transfer.push(r.alpha.buffer);
        break;
      }
      case 'ghosts': {
        const job = msg.job.sceneKey ? withScene(msg.job) : msg.job;
        result = computeGhosts(job, msg.sources);
        transfer = result.imgs.map((a) => a.buffer);
        break;
      }
      case 'post': {
        result = runPost(msg.P);
        transfer = [result.final.buffer, result.optical.buffer, result.raw.buffer];
        break;
      }
      case 'psf': {
        const job = withScene(msg.job);
        result = psfPreview(job, msg.c, msg.li, msg.n);
        transfer = [result.buffer];
        break;
      }
      case 'optimize': {
        const r = optimize(msg.spec, msg.vars, msg.opts, msg.iterations, (it, merit) => self.postMessage({ id: msg.id, progress: { it, merit } }));
        result = r; break;
      }
      case 'scene3d':
        if (!sceneLoaded(msg.scene.key)) loadScene3D(msg.scene);
        result = true; break;
      case 'trace': {
        const rf = makeRowFactor(msg.job);
        const bins = traceBlock(msg.job, rf);
        result = bins;
        for (const b of bins) transfer.push(b.idx.buffer, b.alpha.buffer, b.vals.buffer);
        break;
      }
      case 'meter3d': {
        const r = traceMeter(msg.job, makeRowFactor(msg.job));
        result = r;
        transfer = [r.Y.buffer, r.X.buffer, r.Z.buffer, r.rate.buffer, r.depth.buffer, r.spec.buffer, r.isLight.buffer];
        break;
      }
      case 'layer3d': {
        const r = imageBin(msg.job, msg.c, msg.withAlpha);
        result = r;
        transfer = [r.img.buffer];
        if (r.alpha) transfer.push(r.alpha.buffer);
        break;
      }
      case 'gather': {
        const r = gatherGrid(msg.job);
        result = r; transfer = [r.gP.buffer, r.gE.buffer, r.gOK.buffer];
        break;
      }
      case 'probe': result = probeDepth(msg.cam, msg.tx, msg.ty); break;
      case 'lightvis': result = lightVisibility(msg.cam, msg.list); break;
      default: throw new Error('unknown task ' + msg.type);
    }
    self.postMessage({ id: msg.id, result }, transfer);
  } catch (err) {
    self.postMessage({ id: msg.id, error: String(err && err.stack || err) });
  }
};
