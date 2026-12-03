// Wave + geometric optics: point-spread functions and optical transfer functions.
//
// Model: PSF(x; λ, depth) = G(x; λ, depth) ⊗ D(x; λ)
//   G = geometric spot from real ray tracing through the lens (defocus, spherical aberration, chromatic focus)
//   D = Fraunhofer diffraction of the pupil: |FT{ iris × UDC panel × dirt screen }|², scaled by λ
// D is computed once with an FFT of the complex pupil and resampled for every wavelength.
import { fft2c } from './fft.js';
import { makeIris, udcAmplitude, buildDirtScreen } from './aperture.js';
import { LAMBDA, NL } from './spectra.js';
import { buildLens, setFNumber, focusAt, pupilGrid, objectPoint, paraxial } from './lens.js';

/**
 * Diffraction pattern(s) of the pupil.
 * p = { M, epR (mm), iris, udc: panel|null, udcScale (mm per µm, normally 1e-3), dirt, protectorGap }
 * returns { M, dnu (cycles/mm), pats: [{lambda, I: Float32Array (centred, sums to `trans`)}], trans, scatterLoss }
 */
export function diffractionPattern(p) {
  const M = p.M;
  const Mp = M / 2; // pupil diameter in samples (2x oversampled intensity)
  const span = (2 * p.epR * M) / Mp; // mm across the grid
  const dx = span / M;
  const inside = makeIris(p.iris || { shape: 'circle' });
  const udc = p.udc ? udcAmplitude(p.udc) : null;
  const dirt = buildDirtScreen(M, span, p.dirt, p.epR);
  // amplitude (with anti-aliased iris edge) and optical path difference (µm)
  const amp = new Float32Array(M * M);
  let irisPow = 0;
  const SS = 3;
  for (let j = 0; j < M; j++) {
    const y = (j - M / 2 + 0.5) * dx;
    for (let i = 0; i < M; i++) {
      const x = (i - M / 2 + 0.5) * dx;
      const r = Math.hypot(x, y) / p.epR;
      if (r > 1.6) continue;
      let c = 0;
      if (r < 0.5 && inside(x / p.epR, y / p.epR) && inside((x + dx * 0.5) / p.epR, y / p.epR) && p.iris?.shape !== 'custom' && p.iris?.shape !== 'triple' && p.iris?.shape !== 'donut') c = 1;
      else {
        for (let b = 0; b < SS; b++) for (let a = 0; a < SS; a++) {
          if (inside((x + ((a + 0.5) / SS - 0.5) * dx) / p.epR, (y + ((b + 0.5) / SS - 0.5) * dx) / p.epR)) c++;
        }
        c /= SS * SS;
      }
      if (!c) continue;
      const a = Math.sqrt(c);
      irisPow += c;
      let t = a;
      if (udc) {
        // panel coordinates in µm; supersample the panel structure (it is finer than the grid at large pupils)
        let s = 0;
        const S2 = dx * 1000 > 6 ? 4 : 2;
        for (let b = 0; b < S2; b++) for (let aa = 0; aa < S2; aa++) {
          s += udc((x + ((aa + 0.5) / S2 - 0.5) * dx) * 1000, (y + ((b + 0.5) / S2 - 0.5) * dx) * 1000);
        }
        t *= s / (S2 * S2);
      }
      if (dirt) t *= dirt.amp[j * M + i];
      amp[j * M + i] = t;
    }
  }
  const lambdas = dirt ? [430, 500, 570, 640, 710] : [550];
  const pats = [];
  let trans = 0;
  for (const lam of lambdas) {
    const re = new Float64Array(M * M), im = new Float64Array(M * M);
    let pw = 0;
    for (let k = 0; k < M * M; k++) {
      const a = amp[k];
      if (!a) continue;
      if (dirt && dirt.opd[k]) {
        const ph = (2 * Math.PI * dirt.opd[k]) / (lam / 1000);
        re[k] = a * Math.cos(ph); im[k] = a * Math.sin(ph);
      } else re[k] = a;
      pw += a * a;
    }
    fft2c(re, im, M, false);
    const I = new Float32Array(M * M);
    const norm = 1 / (M * M * irisPow);
    let tot = 0;
    for (let j = 0; j < M; j++) {
      const sj = (j + M / 2) & (M - 1);
      for (let i = 0; i < M; i++) {
        const si = (i + M / 2) & (M - 1);
        const k = sj * M + si;
        const v = (re[k] * re[k] + im[k] * im[k]) * norm;
        I[j * M + i] = v; tot += v;
      }
    }
    trans = pw / irisPow;
    pats.push({ lambda: lam, I, tot });
  }
  return { M, dnu: 1 / span, pats, trans, dx, epR: p.epR };
}

/**
 * Resample the diffraction pattern for wavelength `lam` (nm) to a fine grid of pitch q (mm),
 * accumulating `weight * PSF` into `out` (N x N, origin at [0,0], wrapped). fw = working focal distance (mm).
 * Uses exact box integration of the piecewise-constant pattern (separable).
 */
export function accumulateDiffraction(D, lam, fw, q, N, weight, out, tmp, Rcap = Infinity) {
  // choose pattern (nearest wavelength when several were computed for a phase screen)
  let pat = D.pats[0];
  for (const p of D.pats) if (Math.abs(p.lambda - lam) < Math.abs(pat.lambda - lam)) pat = p;
  const M = D.M;
  const delta = (lam * 1e-6) * fw * D.dnu; // mm in the image per pattern sample
  const s = q / delta; // pattern samples per fine pixel
  const halfExt = (M / 2) * delta; // mm
  const R = Math.min(N / 2 - 1, Math.floor(halfExt / q), Rcap);
  const W = 2 * R + 1;
  // x-pass: for each pattern row, integrate into W target columns
  // target col t (−R..R) covers pattern coords [ (t-0.5)s + M/2 , (t+0.5)s + M/2 ] in sample units where sample k spans [k, k+1)
  const cols = new Array(W);
  for (let t = -R; t <= R; t++) {
    const a = (t - 0.5) * s + M / 2, b = (t + 0.5) * s + M / 2;
    const k0 = Math.max(0, Math.floor(a)), k1 = Math.min(M - 1, Math.floor(b - 1e-12));
    const ks = [], ws = [];
    for (let k = k0; k <= k1; k++) { const w = Math.min(b, k + 1) - Math.max(a, k); if (w > 0) { ks.push(k); ws.push(w); } }
    cols[t + R] = [ks, ws];
  }
  if (!tmp || tmp.length < M * W) tmp = new Float32Array(M * W);
  const I = pat.I;
  for (let l = 0; l < M; l++) {
    const ro = l * M, to = l * W;
    for (let c = 0; c < W; c++) {
      const [ks, ws] = cols[c];
      let acc = 0;
      for (let n = 0; n < ks.length; n++) acc += ws[n] * I[ro + ks[n]];
      tmp[to + c] = acc;
    }
  }
  // y-pass with taper near the edge of the computed extent (energy outside is returned as scatter)
  let kept = 0;
  for (let t = -R; t <= R; t++) {
    const [ls, ws] = cols[t + R];
    const yrow = ((t % N) + N) % N;
    for (let c = 0; c < W; c++) {
      let acc = 0;
      for (let n = 0; n < ls.length; n++) acc += ws[n] * tmp[ls[n] * W + c];
      if (!acc) continue;
      const tx = c - R;
      const r = Math.hypot(tx, t) / (R + 0.5);
      const taper = r < 0.8 ? 1 : r >= 1 ? 0 : 0.5 + 0.5 * Math.cos((Math.PI * (r - 0.8)) / 0.2);
      const v = acc * taper;
      kept += v;
      out[yrow * N + (((tx % N) + N) % N)] += weight * v;
    }
  }
  return { kept, tmp };
}

/** Near-field window radius (pixels) common to all wavelengths (set by the shortest one). */
export function nearRadius(D, fw, q, N, lamMin = 400) {
  const delta = lamMin * 1e-6 * fw * D.dnu;
  return Math.min(N / 2 - 1, Math.floor(((D.M / 2) * delta) / q));
}

/**
 * Rasterise a geometric spot (pupilGrid result) into an N x N wrapped grid with pitch q (mm),
 * centred on (cx, cy) mm. Energy-conserving: each pupil cell's flux is spread over its image quad.
 */
export function rasterSpot(gr, cx, cy, q, N, weight, out) {
  const { g, pts, cw, extra } = gr;
  const n1 = g + 1;
  const tot = gr.total || 1;
  const splat = (x, y, w) => {
    // the optics form an inverted image; cameras display it rotated 180° (upright): negate both axes
    const fx = (cx - x) / q, fy = (y - cy) / q;
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const tx = fx - x0, ty = fy - y0;
    if (Math.abs(fx) > N / 2 - 2 || Math.abs(fy) > N / 2 - 2) return;
    const xa = ((x0 % N) + N) % N, xb = (xa + 1) % N, ya = ((y0 % N) + N) % N, yb = (ya + 1) % N;
    out[ya * N + xa] += w * (1 - tx) * (1 - ty); out[ya * N + xb] += w * tx * (1 - ty);
    out[yb * N + xa] += w * (1 - tx) * ty; out[yb * N + xb] += w * tx * ty;
  };
  for (let j = 0; j < g; j++) for (let i = 0; i < g; i++) {
    const w = cw[j * g + i];
    if (!w) continue;
    const a = j * n1 + i, b = a + 1, c = a + n1, d = c + 1;
    const ax = pts[2 * a], ay = pts[2 * a + 1], bx = pts[2 * b], by = pts[2 * b + 1];
    const cxx = pts[2 * c], cyy = pts[2 * c + 1], dxx = pts[2 * d], dyy = pts[2 * d + 1];
    // quad area in pixels
    const area = Math.abs(((dxx - ax) * (cyy - by) - (cxx - bx) * (dyy - ay)) * 0.5) / (q * q);
    const ns = Math.min(12, Math.max(1, Math.ceil(Math.sqrt(area * 2))));
    const ww = (weight * w) / (tot * ns * ns);
    for (let v = 0; v < ns; v++) for (let u = 0; u < ns; u++) {
      const fu = (u + 0.5) / ns, fv = (v + 0.5) / ns;
      const x = (1 - fu) * (1 - fv) * ax + fu * (1 - fv) * bx + (1 - fu) * fv * cxx + fu * fv * dxx;
      const y = (1 - fu) * (1 - fv) * ay + fu * (1 - fv) * by + (1 - fu) * fv * cyy + fu * fv * dyy;
      splat(x, y, ww);
    }
  }
  for (let k = 0; k < extra.length; k += 3) splat(extra[k], extra[k + 1], (weight * extra[k + 2]) / tot);
}

/** Wavelengths used for the geometric spot (chromatic focus), with band edges for weighting */
export const SPOT_LAMBDAS = [415, 450, 485, 520, 555, 590, 625, 660, 700];

/** Per-channel weights over SPOT_LAMBDAS from a sensitivity spectrum (sampled on LAMBDA) × reference SPD */
export function spotWeights(S, ref) {
  const w = new Float64Array(SPOT_LAMBDAS.length);
  for (let i = 0; i < NL; i++) {
    const l = LAMBDA[i];
    let best = 0;
    for (let k = 1; k < SPOT_LAMBDAS.length; k++) if (Math.abs(SPOT_LAMBDAS[k] - l) < Math.abs(SPOT_LAMBDAS[best] - l)) best = k;
    w[best] += S[i] * (ref ? ref[i] : 1);
  }
  const s = w.reduce((a, b) => a + b, 0) || 1;
  return w.map((v) => v / s);
}

/** Build a compiled lens for a job (spec + f-number + focus + iris) */
export function lensForJob(job) {
  const L = buildLens(job.lensSpec);
  if (!job.pinhole) setFNumber(L, job.fNumber);
  L.imageZ = job.imageZ;
  L.irisTest = job.irisFn || null;
  return L;
}

/**
 * Geometric spots for an on-axis object at depth d (mm from EP) for each SPOT_LAMBDA.
 */
export function axialSpots(L, d, g = 40) {
  const p = paraxial(L);
  const obj = objectPoint(L, 0, 0, d, p.epZ);
  return SPOT_LAMBDAS.map((lam) => pupilGrid(L, obj, lam, g, { parax: paraxial(L, lam) }));
}

/** Veiling-glare OTF factor at spatial frequency rho (cycles/mm): (1-η) + η·exp(-2π r0 ρ) */
export function glareOTF(eta, r0, rho) { return 1 - eta + eta * Math.exp(-2 * Math.PI * r0 * rho); }
