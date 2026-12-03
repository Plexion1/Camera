// Main-thread orchestrator: turns a configuration (camera + scene + exposure + ISP + view) into
// worker tasks, composites depth layers, runs metering / auto-exposure, ghosts, and the sensor/ISP stage.
import { deriveCamera, warpTables, invertTable } from './camera.js';
import { calibrate } from './color.js';
import { isoGain, readNoiseAt, darkAt, CHANNEL_COLORS } from './sensor.js';
import { NL, ILLUMINANTS } from './spectra.js';
import { panelSpectra, layoutFill } from './display.js';

const QUALITY = {
  draft: { N: 512, lambdaStep: 4, spotGrid: 22, ghostGrid: 10, maxSources: 6 },
  standard: { N: 1024, lambdaStep: 2, spotGrid: 36, ghostGrid: 14, maxSources: 10 },
  high: { N: 2048, lambdaStep: 1, spotGrid: 52, ghostGrid: 18, maxSources: 16 },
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
  run(type, payload, { worker = -1, transfer = [], gen = 0, onProgress } = {}) {
    const id = this.seq++;
    let slot;
    if (worker >= 0) slot = this.workers[worker % this.workers.length];
    else slot = this.workers.reduce((a, b) => (a.queue.length + (a.busy ? 1 : 0) <= b.queue.length + (b.busy ? 1 : 0) ? a : b));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onProgress });
      slot.queue.push({ id, msg: { id, type, ...payload }, transfer, gen });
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
    if (slot.busy || !slot.queue.length) return;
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
  geometry(cam, view, quality) {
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
      const px0 = Math.max(0, Math.min(b.resX - pw, Math.round(u * b.resX - pw / 2)));
      const py0 = Math.max(0, Math.min(b.resY - ph, Math.round(v * b.resY - ph / 2)));
      const ow = pw * s, oh = ph * s;
      const ox0 = -b.w / 2 + px0 * pitch, oy0 = b.h / 2 - py0 * pitch;
      const cx = ox0 + (ow * q) / 2, cy = oy0 - (oh * q) / 2;
      const rho = Math.hypot(cx, cy);
      const g = Math.min(wt.length - 1, 1);
      const tt = Math.min(95.999, (rho / wt[g].rhoMax) * 95);
      const sc = wt[g].scale[Math.floor(tt)];
      const icx = cx * sc, icy = cy * sc;
      const rw = Math.min(N - 16, Math.ceil(ow * 1.06) + 12), rh = Math.min(N - 16, Math.ceil(oh * 1.06) + 12);
      const x0 = icx - (N / 2) * q, y0 = icy + (N / 2) * q;
      const i0 = Math.round(N / 2 - rw / 2), j0 = Math.round(N / 2 - rh / 2);
      return {
        mode: 'native', N, q, x0, y0, frame: [i0, i0 + rw, j0, j0 + rh], rx0: x0 + i0 * q, ry0: y0 - j0 * q, rw, rh,
        ow, oh, ox0, oy0, s, px0, py0, pw, ph, B: 1, pitch, Q, wt,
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
    const G = this.geometry(cam, cfg.view || { mode: 'fit' }, cfg.quality || 'standard');
    const Q = G.Q;
    const C = cam.channels.length;
    const body = cam.body;
    // --- colour calibration for white balance
    const wbKey = cfg.isp.wb || 'scene';
    const wbIllum = wbKey === 'scene' ? scene.illum || ILLUMINANTS.D65.spd : (ILLUMINANTS[wbKey] || ILLUMINANTS.D65).spd;
    const cal = calibrate(cam.channels, cam.trans, wbIllum);
    const yW = cam.channels.map((_, c) => (cal.mono ? 1 : 0.2126 * cal.ccm[0][c] + 0.7152 * cal.ccm[1][c] + 0.0722 * cal.ccm[2][c]) * cal.wb[c]);
    // per-(channel, component) scalar rate weights (incl. UDC panel transmission)
    const udcT = cam.info.udcT;
    const chanW = cam.channels.map((ch) => scene.comps.map((cp) => chanCompWeight(ch, cp.spd, cam.trans) * udcT));
    // --- metering render (no optics)
    onProgress('Metering the scene', 0.02);
    const Nm = Math.min(512, Math.max(256, G.N / 2));
    const f = Nm / G.N;
    const meterJob = {
      sceneKey: scene.key,
      rowTiming: { rowOffset: 0, j0: ((G.y0 - body.h / 2) / G.q) * f, rows: (body.h / G.q) * f, span: 1, readout: 0, exposure: 0.01 },
      meter: { N: Nm, q: G.q / f, x0: G.x0, y0: G.y0, k: cam.k, frame: G.frame.map((v) => Math.round(v * f)), chanW, yW, mainQ: G.q, maxSources: Q.maxSources },
    };
    const meterKey = `${scene.key}|${JSON.stringify(meterJob.meter.frame)}|${G.x0.toFixed(6)}|${G.y0.toFixed(6)}|${Nm}|${cam.k}`;
    const met = await this.pool.run('meter', { job: meterJob, key: meterKey }, { worker: 0, gen });
    // --- exposure
    const ex = cfg.exposure;
    const FW = body.fullWell;
    const Ym = Math.exp(0.7 * Math.log(Math.max(met.mean, 1e-30)) + 0.3 * Math.log(Math.max(met.logMean, 1e-30)));
    const target = 0.14;
    let t, iso;
    const eq35 = cam.info.eq35;
    const isoMax = body.isoMax || ({ phone: 6400, udc: 3200, compact: 6400, dslr: 25600, mirrorless: 51200, medium: 12800, cinema: 12800 }[body.klass] || 12800);
    if (ex.mode === 'manual') { t = ex.shutter; iso = ex.iso; }
    else {
      const need = ((target * FW) / Math.max(Ym, 1e-30)) * 2 ** (ex.ev || 0);
      const tMax = ex.tMax || Math.min(1 / 10, 2 / eq35);
      t = Math.min(need, tMax);
      iso = Math.min(isoMax, Math.max(body.baseISO, (body.baseISO * need) / t));
      if (iso >= isoMax) t = Math.min(30, (need * body.baseISO) / isoMax);
      t = Math.max(1 / 32000, t);
      if (ex.mode === 'shutter') { t = ex.shutter; iso = Math.min(isoMax, Math.max(body.baseISO, (body.baseISO * need) / t)); }
      if (ex.mode === 'iso') { iso = ex.iso; t = Math.min(30, Math.max(1 / 32000, (need * body.baseISO) / iso)); }
      iso = Math.round(iso);
    }
    const gain = isoGain(body, iso);
    const clipE = FW / gain;
    const readout = body.shutter === 'global' ? 0 : (body.readoutMs || 10) / 1000;
    const flicker = sceneHasFlicker(scene);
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
    const optKey = JSON.stringify([this.camCache.key, scene.key, G.N, G.q, G.x0, G.y0, G.frame, Q, flicker ? [t, readout] : 0]);
    let opt = this.optCache.key === optKey ? this.optCache.data : null;
    const stats = {};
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
      const sources = cam.pinhole ? [] : await this.pool.run('sources', { job: meterJob, key: meterKey, thr }, { worker: 0, gen });
      const ghostP = [];
      if (sources.length && cfg.ghosts !== false) {
        const per = Math.ceil(sources.length / this.pool.size);
        for (let w = 0; w < this.pool.size; w++) {
          const sub = sources.slice(w * per, (w + 1) * per);
          if (!sub.length) continue;
          const gjob = {
            sceneKey: scene.key, lensSpec: cam.spec, fNumber: cfg.camera.lens.fNumber, imageZ: cam.imageZ, pinhole: cam.pinhole, diff: cam.diff,
            channels: job.channels, trans: cam.trans, grid: { q: G.q, x0: G.ox0, y0: G.oy0, frame: [0, G.ow, 0, G.oh] },
            ghost: { sensorR: body.sensorR ?? 0.03, grid: Q.ghostGrid, maxPairs: 80 },
          };
          ghostP.push(this.pool.run('ghosts', { job: gjob, sources: sub }, { worker: (w + 1) % this.pool.size, gen }));
        }
      }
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
      const gres = await Promise.all(ghostP);
      let ghosts = null, ghostList = [];
      if (gres.length) {
        ghosts = Array.from({ length: C }, () => new Float32Array(G.ow * G.oh));
        for (const g of gres) { g.imgs.forEach((im, c) => { const o = ghosts[c]; for (let k = 0; k < o.length; k++) o[k] += im[k] * udcT; }); ghostList.push(...g.list); }
        ghostList.sort((a, b) => b.strength - a.strength);
      }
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
      geo: { mode: G.mode, q: G.q, rx0: G.rx0, ry0: G.ry0, rw: G.rw, rh: G.rh, ox0: G.ox0, oy0: G.oy0, ow: G.ow, oh: G.oh, s: G.s, B: G.B, px0: G.px0 || 0, py0: G.py0 || 0 },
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
      exposure: { t, iso, ev: Math.log2((100 * (cfg.camera.lens.fNumber || cam.info.N) ** 2) / (t * iso)), clipE, flicker },
      calibration: cal, ghostList: opt.ghostList, sources: opt.sources, stats, ms: performance.now() - t0,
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

  optimizeLens(spec, vars, opts, iterations, onProgress) {
    return this.pool.run('optimize', { spec, vars, opts, iterations }, { onProgress });
  }
}

function interpRI(field, r) {
  const { ri, riR } = field;
  const t = Math.min(ri.length - 1.0001, (r / riR[riR.length - 1]) * (ri.length - 1));
  const a = Math.floor(t), f = t - a;
  return ri[a] * (1 - f) + ri[a + 1] * f;
}

export { QUALITY };
