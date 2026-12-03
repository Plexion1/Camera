// Far-field diffraction spikes ("sunstars", UDC cross streaks) beyond the wave-optics FFT window.
//
// Asymptotically, the Fraunhofer pattern of an aperture with straight edges is a set of spikes: an edge of
// length L with unit normal n diffracts into a thin line along ±n whose line intensity (energy per unit
// length, for unit total PSF energy) at distance s from the centre is
//      ρ(s) = L · λ · f / (4 π² s² A)
// (A = open aperture area, f = working focal distance). It grows linearly with λ, so one template at
// λ0 is scaled per colour channel. Edges are found by marching squares on the (anti-aliased) aperture,
// binned by normal direction; curved edges therefore spread into a smooth fan of weak spikes.
import { makeIris, udcAmplitude } from './aperture.js';

const NBINS = 720; // normal directions over [0, π)

function marchingSegments(field, n, cell, level, onSeg) {
  // field: Float32Array n*n sampled at cell centres; cell = sample spacing (mm)
  for (let j = 0; j < n - 1; j++) for (let i = 0; i < n - 1; i++) {
    const a = field[j * n + i], b = field[j * n + i + 1], c = field[(j + 1) * n + i + 1], d = field[(j + 1) * n + i];
    const idx = (a > level ? 1 : 0) | (b > level ? 2 : 0) | (c > level ? 4 : 0) | (d > level ? 8 : 0);
    if (idx === 0 || idx === 15) continue;
    const pts = [];
    const lerp = (v0, v1) => (level - v0) / (v1 - v0);
    if ((idx & 1) !== (idx & 2) >> 1) pts.push([i + lerp(a, b), j]);
    if (((idx & 2) >> 1) !== ((idx & 4) >> 2)) pts.push([i + 1, j + lerp(b, c)]);
    if (((idx & 4) >> 2) !== ((idx & 8) >> 3)) pts.push([i + lerp(d, c), j + 1]);
    if (((idx & 8) >> 3) !== (idx & 1)) pts.push([i, j + lerp(a, d)]);
    for (let k = 0; k + 1 < pts.length; k += 2) {
      const dx = (pts[k + 1][0] - pts[k][0]) * cell, dy = (pts[k + 1][1] - pts[k][1]) * cell;
      const L = Math.hypot(dx, dy);
      if (L > 0) onSeg(dx, dy, L);
    }
  }
}

function addSeg(hist, dx, dy, L, w) {
  // normal direction angle (mod π)
  let th = Math.atan2(dx, -dy);
  th = ((th % Math.PI) + Math.PI) % Math.PI;
  hist[Math.min(NBINS - 1, Math.floor((th / Math.PI) * NBINS))] += L * w;
}

/**
 * Histogram of diffracting edge length (mm, amplitude-step² weighted) by normal direction.
 * diff = { epR, iris, udc } ; returns { hist: Float64Array(NBINS), area (mm²) }
 */
export function edgeHistogram(diff) {
  const hist = new Float64Array(NBINS);
  const inside = makeIris(diff.iris || { shape: 'circle' });
  const n = 384, span = 2.8; // u,v in [-1.4, 1.4]
  const f = new Float32Array(n * n);
  const S = 3;
  let open = 0;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    let c = 0;
    for (let b = 0; b < S; b++) for (let a = 0; a < S; a++) if (inside(-1.4 + (span * (i + (a + 0.5) / S)) / n, -1.4 + (span * (j + (b + 0.5) / S)) / n)) c++;
    f[j * n + i] = c / (S * S); open += c / (S * S);
  }
  const cell = (span / n) * diff.epR;
  const area = open * cell * cell;
  marchingSegments(f, n, cell, 0.5, (dx, dy, L) => addSeg(hist, dx, dy, L, 1));
  if (diff.udc) {
    // one panel cell sampled finely, edges scaled by the number of cells inside the pupil
    const P = diff.udc.pitch; // µm
    const m = 128, amp = udcAmplitude(diff.udc);
    const g = new Float32Array(m * m);
    let tmax = 0;
    for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) {
      // sample a 2x2-cell window so wiggly wiring is captured, use the centre cell's edges
      const v = amp(((i + 0.5) * P) / m, ((j + 0.5) * P) / m);
      g[j * m + i] = v; tmax = Math.max(tmax, v);
    }
    const cellsInPupil = area / ((P * 1e-3) ** 2);
    const wStep = tmax * tmax; // amplitude step squared
    const tmp = new Float64Array(NBINS);
    // periodic: wrap by padding one sample (approximate)
    marchingSegments(g, m, (P * 1e-3) / m, tmax / 2, (dx, dy, L) => addSeg(tmp, dx, dy, L, 1));
    for (let k = 0; k < NBINS; k++) hist[k] = hist[k] * wStep + tmp[k] * cellsInPupil * wStep;
  }
  return { hist, area };
}

/**
 * Rasterise the spike template into a wrapped N x N grid (origin at [0,0]) of pixel pitch q (mm).
 * Energies are for unit PSF energy at wavelength lambda0 (nm). Spikes start where the near-field
 * window (radius Rpx pixels) tapers out: weight (1 - taper).
 */
export function spikeTemplate(eh, fw, q, N, Rpx, lambda0 = 550) {
  const out = new Float32Array(N * N);
  const lam = lambda0 * 1e-6; // mm
  const sMax = (N / 2) * Math.SQRT2 * q;
  const ds = 0.5 * q;
  const R = Rpx + 0.5;
  const s0 = 0.8 * R * q;
  for (let b = 0; b < NBINS; b++) {
    const L = eh.hist[b];
    if (L <= 0) continue;
    const th = ((b + 0.5) / NBINS) * Math.PI;
    const cx = Math.cos(th), cy = Math.sin(th);
    const k = (L * lam * fw) / (4 * Math.PI * Math.PI * eh.area);
    for (let s = s0 + ds / 2; s < sMax; s += ds) {
      const r = s / (R * q);
      const taper = r < 0.8 ? 1 : r >= 1 ? 0 : 0.5 + 0.5 * Math.cos((Math.PI * (r - 0.8)) / 0.2);
      const e = ((k * ds) / (s * s)) * (1 - taper);
      if (e <= 0) continue;
      for (const sg of [1, -1]) {
        const fx = (sg * s * cx) / q, fy = (sg * s * cy) / q;
        if (Math.abs(fx) >= N / 2 - 1 || Math.abs(fy) >= N / 2 - 1) continue;
        const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
        const xa = (x0 + N) % N, xb = (x0 + 1 + N) % N, ya = (y0 + N) % N, yb = (y0 + 1 + N) % N;
        out[ya * N + xa] += e * (1 - tx) * (1 - ty); out[ya * N + xb] += e * tx * (1 - ty);
        out[yb * N + xa] += e * (1 - tx) * ty; out[yb * N + xb] += e * tx * ty;
      }
    }
  }
  return out;
}
