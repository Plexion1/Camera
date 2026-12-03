// Per-depth-layer optical imaging (runs inside a worker).
import { rfft2, irfft2, halfSpec, mulAcc, mulInPlace } from './fft.js';
import { renderCards } from './cards.js';
import { diffractionPattern, accumulateDiffraction, rasterSpot, axialSpots, spotWeights, glareOTF, lensForJob, SPOT_LAMBDAS, nearRadius } from './optics.js';
import { edgeHistogram, spikeTemplate } from './farfield.js';
import { LAMBDA, NL, ILLUMINANTS } from './spectra.js';
import { makeIris } from './aperture.js';
import { haloAt } from './scatter.js';

const cache = { diff: new Map(), dk: new Map(), spots: new Map(), edges: new Map(), spikes: new Map() };
function lru(map, key, make, max = 6) {
  if (map.has(key)) { const v = map.get(key); map.delete(key); map.set(key, v); return v; }
  const v = make();
  map.set(key, v);
  while (map.size > max) map.delete(map.keys().next().value);
  return v;
}

/** Row-exposure flicker factor: average of a PWM square wave over the row's exposure window */
export function makeRowFactor(job) {
  const rt = job.rowTiming;
  return (j, fl) => {
    if (!fl || !fl.hz) return 1;
    const rel = rt.rowOffset + ((j - rt.j0) / rt.rows) * rt.span; // 0..1 sensor height
    const t0 = rel * rt.readout + (fl.phase || 0);
    const T = rt.exposure;
    const per = 1 / fl.hz, duty = Math.min(1, Math.max(0.01, fl.duty ?? 0.5));
    // integral of a square wave (on for duty*per at the start of each period) over [t0, t0+T]
    const F = (t) => { const n = Math.floor(t / per); const r = t - n * per; return n * duty * per + Math.min(r, duty * per); };
    const on = (F(t0 + T) - F(t0)) / Math.max(T, 1e-9);
    return on / duty; // normalised so the time-average is 1
  };
}

/** Render one layer's components and coverage on the full grid. */
export function renderLayer(job, li) {
  const N = job.grid.N;
  const layer = job.layers[li];
  const comps = job.comps.map((_, k) => (layer.used.includes(k) ? new Float32Array(N * N) : null));
  const alpha = new Float32Array(N * N);
  const target = {
    N, x0: job.grid.x0, y0: job.grid.y0, q: job.grid.q, k: job.grid.k, d: layer.d,
    comps, alpha, cols: [0, N], rows: [0, N], rowFactor: makeRowFactor(job),
  };
  renderCards(layer.cards, target);
  // fade the guard band toward the grid edge to suppress FFT wrap-around
  const edge = Math.floor(N * 0.04);
  if (edge > 1) {
    const w = new Float32Array(N);
    for (let i = 0; i < N; i++) { const e = Math.min(i, N - 1 - i); w[i] = e >= edge ? 1 : 0.5 - 0.5 * Math.cos((Math.PI * e) / edge); }
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const f = w[i] * w[j];
      if (f === 1) continue;
      const idx = j * N + i;
      for (const c of comps) if (c) c[idx] *= f;
    }
  }
  return { comps, alpha };
}

function diffKey(job) { const d = job.diff; return JSON.stringify([d.M, d.epR.toFixed(5), d.iris, d.udc && d.udc.name, d.udc && [d.udc.pitch, d.udc.wire, d.udc.tOpen, d.udc.wiggle], d.dirt]); }

/** Spectral weights W_{c,k}(λ) on LAMBDA for channel c and component k */
function weightsCK(job, c, k) {
  const S = job.channels[c].S, spd = job.comps[k].spd, T = job.trans;
  const w = new Float64Array(NL);
  for (let i = 0; i < NL; i++) w[i] = S[i] * spd[i] * T[i] * job.channels[c].unit[i];
  return w;
}

/** FFT of the diffraction PSF D_{c,k} (λ-integrated), cached */
function getFD(job, c, k) {
  const N = job.grid.N;
  const key = [diffKey(job), job.grid.q.toExponential(6), N, job.fw.toFixed(5), job.channels[c].key, job.comps[k].key, job.transKey, job.lambdaStep].join('|');
  return lru(cache.dk, key, () => {
    const D = lru(cache.diff, diffKey(job), () => diffractionPattern(job.diff), 2);
    const w = weightsCK(job, c, k);
    const out = new Float32Array(N * N);
    let tmp = null, total = 0, kept = 0, farW = 0;
    const step = job.lambdaStep || 1;
    const Rcap = nearRadius(D, job.fw, job.grid.q, N);
    for (let i = 0; i < NL; i += step) {
      let wi = 0;
      for (let s = 0; s < step && i + s < NL; s++) wi += w[i + s];
      if (wi <= 0) continue;
      total += wi;
      const lam = LAMBDA[Math.min(NL - 1, i + Math.floor(step / 2))];
      const r = accumulateDiffraction(D, lam, job.fw, job.grid.q, N, wi, out, tmp, Rcap);
      tmp = r.tmp; kept += wi * r.kept;
      farW += wi * (lam / 550);
    }
    // far-field edge-diffraction spikes beyond the FFT window (sunstars, UDC streaks)
    if (Rcap < N / 2 - 2 && job.spikes !== false) {
      const eh = lru(cache.edges, diffKey(job), () => edgeHistogram(job.diff), 2);
      const T = lru(cache.spikes, [diffKey(job), job.fw.toFixed(5), job.grid.q.toExponential(6), N, Rcap].join('|'), () => spikeTemplate(eh, job.fw, job.grid.q, N, Rcap), 2);
      const sc = farW * D.trans;
      let sT = 0;
      for (let k = 0; k < out.length; k++) { out[k] += sc * T[k]; sT += T[k]; }
      kept += sT * sc;
    }
    // energy scattered outside the computed PSF window (plus transmission loss) is not returned here;
    // the far-field part becomes veiling glare in the OTF (energy conservation).
    const spec = rfft2(out, N);
    const scatterFrac = total > 0 ? Math.max(0, D.trans - kept / total) : 0;
    return { spec, total, kept, scatterFrac, trans: D.trans };
  }, 16);
}

/** geometric spots for layer depth (cached) */
function getSpots(job, d) {
  const key = [JSON.stringify(job.lensSpec), job.fNumber, job.imageZ, JSON.stringify(job.diff.iris), d.toFixed(3), job.spotGrid].join('|');
  return lru(cache.spots, key, () => {
    const L = lensForJob({ ...job, irisFn: makeIris(job.diff.iris) });
    if (job.pinhole) { L.stopR = job.pinholeR; L.sd[L.stop] = job.pinholeR; }
    return axialSpots(L, d, job.spotGrid || 40);
  }, 8);
}

/** Geometric PSF spectrum for channel c at layer depth d */
function getFG(job, c, d, spots) {
  const N = job.grid.N;
  const w = spotWeights(job.channels[c].S, ILLUMINANTS.D65.spd);
  const out = new Float32Array(N * N);
  let used = 0;
  SPOT_LAMBDAS.forEach((lam, i) => {
    if (w[i] < 1e-4 || !spots[i].total) return;
    rasterSpot(spots[i], 0, 0, job.grid.q, N, w[i], out);
    used += w[i];
  });
  if (!used) out[0] = 1;
  else { const s = out.reduce((a, b) => a + b, 0) || 1; for (let i = 0; i < out.length; i++) out[i] /= s; }
  return { spec: rfft2(out, N), psf: job.wantPSF ? out : null };
}

/** Glare fraction for channel c: surface scatter ∝ λ⁻² (at the channel's mean wavelength) */
function glareEta(job, c) {
  const S = job.channels[c].S;
  let s = 0, sl = 0;
  for (let i = 0; i < S.length; i++) { s += S[i]; sl += S[i] * LAMBDA[i]; }
  const lc = s > 0 ? sl / s : 550;
  return (job.glare.eta || 0) * (550 / lc) ** 2;
}
/** Multiply a half spectrum by the veiling-glare OTF: (1 − η) + η·H(ρ), H = the lens's scatter halo */
function applyGlare(spec, job, eta) {
  if (eta <= 0 || !job.glare.tab) return;
  const N = job.grid.N, W = N / 2 + 1, q = job.grid.q;
  for (let y = 0; y < N; y++) {
    const fy = (y <= N / 2 ? y : y - N) / (N * q);
    for (let x = 0; x < W; x++) {
      const fx = x / (N * q);
      const g = 1 - eta + eta * haloAt(job.glare, Math.hypot(fx, fy));
      const k = y * W + x;
      spec.re[k] *= g; spec.im[k] *= g;
    }
  }
}

function crop(img, job) {
  const { N } = job.grid;
  const [i0, i1, j0, j1] = job.grid.frame;
  const w = i1 - i0, h = j1 - j0;
  const out = new Float32Array(w * h);
  for (let j = 0; j < h; j++) out.set(img.subarray((j + j0) * N + i0, (j + j0) * N + i1), j * w);
  return out;
}

/**
 * Image one layer for a list of channels.
 * Returns { imgs: {c: Float32Array(frame)}, alpha: Float32Array(frame)|null, psfs }
 */
export function imageLayer(job, li, chans, withAlpha) {
  const N = job.grid.N;
  const layer = job.layers[li];
  const { comps, alpha } = renderLayer(job, li);
  const A = comps.map((c) => (c ? rfft2(c, N) : null));
  const spots = getSpots(job, layer.d);
  const res = { imgs: {}, alpha: null, psfs: {}, stats: {} };
  for (const c of chans) {
    const FG = getFG(job, c, layer.d, spots);
    const Z = halfSpec(N);
    let scatterW = 0, totW = 0;
    for (let k = 0; k < A.length; k++) {
      if (!A[k]) continue;
      const FD = getFD(job, c, k);
      mulAcc(Z, A[k], FD.spec);
      scatterW += FD.scatterFrac * FD.total; totW += FD.total;
    }
    mulInPlace(Z, FG.spec);
    // veiling glare: base lens/coating glare + far-field scatter from dirt / panel outside the PSF window
    const eta = Math.min(0.6, glareEta(job, c) + (totW ? scatterW / totW : 0) * 0.9);
    applyGlare(Z, job, eta);
    res.stats[c] = { eta };
    res.imgs[c] = crop(irfft2(Z, N), job);
    if (job.wantPSF && li === job.focusLayer) res.psfs[c] = FG.psf;
  }
  if (withAlpha) {
    const c0 = chans[0];
    const Aa = rfft2(alpha, N);
    const FG = getFG(job, c0, layer.d, spots);
    mulInPlace(Aa, FG.spec);
    // normalised diffraction blur for the alpha (use first component's D, normalised)
    const k0 = layer.used[0];
    const FD = getFD(job, c0, k0);
    const sc = FD.total > 0 ? 1 / FD.spec.re[0] : 1;
    const Dn = { re: FD.spec.re.map((v) => v * sc), im: FD.spec.im.map((v) => v * sc) };
    mulInPlace(Aa, Dn);
    res.alpha = crop(irfft2(Aa, N), job);
  }
  return res;
}

/** Full PSF (diffraction ⊗ geometric) for display in the analysis panel: centred, size n x n */
export function psfPreview(job, c, li, n = 256) {
  const N = job.grid.N;
  const layer = job.layers[li];
  const spots = getSpots(job, layer.d);
  const FG = getFG(job, c, layer.d, spots);
  const k0 = layer.used[0] ?? 0;
  const FD = getFD(job, c, k0);
  const Z = { re: Float32Array.from(FD.spec.re), im: Float32Array.from(FD.spec.im), W: FD.spec.W, N };
  mulInPlace(Z, FG.spec);
  const img = irfft2(Z, N);
  const out = new Float32Array(n * n);
  const s = FD.total || 1;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const sx = ((x - n / 2) % N + N) % N, sy = ((y - n / 2) % N + N) % N;
    out[y * n + x] = img[sy * N + sx] / s;
  }
  return out;
}

// ============================================================================================ 3D bins
// A traced depth bin arrives as sparse records (pixel index, coverage alpha, per-sub-band rates). Each
// colour channel is split into spectral sub-bands; each sub-band is convolved with its own diffraction
// PSF (λ-weighted inside the band) and its own chromatic geometric spot at the bin depth.

/** sample-index weights of a sub-band: w_i = S_c·T·unit for samples i in the band's bin range */
function bandWeights(job, c, band) {
  const S = job.channels[c].S, T = job.trans, U = job.channels[c].unit;
  const w = new Float64Array(NL);
  for (let i = band[0]; i < band[1]; i++) w[i] = S[i] * T[i] * U[i];
  return w;
}
function getFDband(job, c, bi) {
  const N = job.grid.N, band = job.bands[bi];
  const key = ['band', diffKey(job), job.grid.q.toExponential(6), N, job.fw.toFixed(5), job.channels[c].key, band.join('-'), job.transKey, job.lambdaStep].join('|');
  return lru(cache.dk, key, () => {
    const D = lru(cache.diff, diffKey(job), () => diffractionPattern(job.diff), 2);
    const w = bandWeights(job, c, band);
    const out = new Float32Array(N * N);
    let tmp = null, total = 0, kept = 0, farW = 0;
    const Rcap = nearRadius(D, job.fw, job.grid.q, N);
    const step = Math.max(1, Math.min(job.lambdaStep || 1, band[1] - band[0]));
    for (let i = band[0]; i < band[1]; i += step) {
      let wi = 0;
      for (let s = 0; s < step && i + s < band[1]; s++) wi += w[i + s];
      if (wi <= 0) continue;
      total += wi;
      const lam = LAMBDA[Math.min(band[1] - 1, i + Math.floor(step / 2))];
      const r = accumulateDiffraction(D, lam, job.fw, job.grid.q, N, wi, out, tmp, Rcap);
      tmp = r.tmp; kept += wi * r.kept; farW += wi * (lam / 550);
    }
    if (Rcap < N / 2 - 2 && job.spikes !== false && total > 0) {
      const eh = lru(cache.edges, diffKey(job), () => edgeHistogram(job.diff), 2);
      const T = lru(cache.spikes, [diffKey(job), job.fw.toFixed(5), job.grid.q.toExponential(6), N, Rcap].join('|'), () => spikeTemplate(eh, job.fw, job.grid.q, N, Rcap), 2);
      const sc = farW * D.trans;
      let sT = 0;
      for (let k = 0; k < out.length; k++) { out[k] += sc * T[k]; sT += T[k]; }
      kept += sT * sc;
    }
    // normalise so that a unit rate image keeps its energy (minus what scatters outside the window)
    if (total > 0) for (let k = 0; k < out.length; k++) out[k] /= total;
    const spec = rfft2(out, N);
    const scatterFrac = total > 0 ? Math.max(0, D.trans - kept / total) : 0;
    return { spec, total, scatterFrac, trans: D.trans };
  }, 24);
}
function getFGband(job, c, bi, d, spots) {
  const N = job.grid.N, band = job.bands[bi];
  const key = ['fgb', JSON.stringify(job.lensSpec), job.fNumber, job.imageZ, JSON.stringify(job.diff.iris), d.toPrecision(6), job.spotGrid, N, job.grid.q.toExponential(6), job.channels[c].key, band.join('-')].join('|');
  return lru(cache.fg || (cache.fg = new Map()), key, () => {
    const w = bandWeights(job, c, band);
    const sw = spotWeights(w, null);
    const out = new Float32Array(N * N);
    let used = 0;
    SPOT_LAMBDAS.forEach((lam, i) => {
      if (sw[i] < 1e-4 || !spots[i].total) return;
      rasterSpot(spots[i], 0, 0, job.grid.q, N, sw[i], out);
      used += sw[i];
    });
    if (!used) out[0] = 1;
    else { let s = 0; for (let i = 0; i < out.length; i++) s += out[i]; s = s || 1; for (let i = 0; i < out.length; i++) out[i] /= s; }
    return { spec: rfft2(out, N) };
  }, 48);
}

/**
 * job: { grid:{N,q,x0,y0,frame}, channels, trans, transKey, diff, fw, lambdaStep, lensSpec, fNumber, imageZ, pinhole, pinholeR,
 *        spotGrid, glare, bands:[[i0,i1],...] (sample ranges for channel c), d (bin depth, mm), recs:{n, idx, alpha, vals(n*B)} }
 */
export function imageBin(job, c, withAlpha) {
  const N = job.grid.N, B = job.bands.length;
  const rec = job.recs;
  const spots = getSpots(job, job.d);
  const Z = halfSpec(N);
  let scatterW = 0, totW = 0;
  const img = new Float32Array(N * N);
  for (let b = 0; b < B; b++) {
    img.fill(0);
    let any = 0;
    for (let r = 0; r < rec.n; r++) { const v = rec.vals[r * B + b]; if (v) { img[rec.idx[r]] += v; any += v; } }
    if (!any) continue;
    const A = rfft2(img, N);
    const FD = getFDband(job, c, b);
    mulInPlace(A, FD.spec);
    const FG = getFGband(job, c, b, job.d, spots);
    mulAcc(Z, A, FG.spec);
    scatterW += FD.scatterFrac * any; totW += any;
  }
  const eta = Math.min(0.6, glareEta(job, c) + (totW ? scatterW / totW : 0) * 0.9);
  applyGlare(Z, job, eta);
  const res = { img: crop(irfft2(Z, N), job), alpha: null, eta };
  if (withAlpha) {
    img.fill(0);
    for (let r = 0; r < rec.n; r++) img[rec.idx[r]] += rec.alpha[r];
    const Aa = rfft2(img, N);
    const bm = Math.floor(B / 2);
    mulInPlace(Aa, getFGband(job, c, bm, job.d, spots).spec);
    mulInPlace(Aa, getFDband(job, c, bm).spec);
    res.alpha = crop(irfft2(Aa, N), job);
  }
  return res;
}
