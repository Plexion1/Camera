// Veiling glare from lens surfaces: every polished (or moulded) surface is slightly rough and slightly dusty, so a
// small fraction of the light crossing it is scattered into a wide halo. The fraction follows from the surface
// roughness and the index step (total integrated scatter, TIS = (2π σ Δn / λ)²); the halo's size on the sensor
// follows from how far the optics behind that surface spread an angular deviation (a paraxial trace), and it is cut
// off where the downstream elements' clear apertures stop the scattered rays. The result is a radial glare spread
// function whose OTF multiplies every image (independent of scene content — scene-dependent glare comes from ghosts).
import { mediaIndices } from './lens.js';

const PLASTICS = new Set(['PMMA', 'E48R', 'PC', 'OKP4']);
// rms microroughness (nm): super-polished / good commercial glass ≈ 1 nm, precision-moulded optical plastics ≈ 3 nm
const SIGMA = { glass: 1.0, plastic: 3.0, protector: 1.5 };
// Harvey / ABg scatter shape for polished optics: BSDF ∝ 1 / (B + β²), shoulder at β0 = √B (direction cosines)
const BETA0_ROUGH = 0.01;
// particulate contamination on internal surfaces (fraction of area; a clean assembly is ~1e-4) and the size that
// sets the width of its forward-diffraction lobe (β ≈ λ / d)
const DUST = { cover: 1e-4, size: 20e-3 /* mm */ };

/** A&S 9.4.1 / 9.4.3 */
function besselJ0(x) {
  const ax = Math.abs(x);
  if (ax < 3) {
    const y = (x / 3) ** 2;
    return 1 + y * (-2.2499997 + y * (1.2656208 + y * (-0.3163866 + y * (0.0444479 + y * (-0.0039444 + y * 0.00021)))));
  }
  const y = 3 / ax;
  const f0 = 0.79788456 + y * (-0.00000077 + y * (-0.0055274 + y * (-0.00009512 + y * (0.00137237 + y * (-0.00072805 + y * 0.00014476)))));
  const t0 = ax - 0.78539816 + y * (-0.04166397 + y * (-0.00003954 + y * (0.00262573 + y * (-0.00054125 + y * (-0.00029333 + y * 0.00013558)))));
  return (f0 * Math.cos(t0)) / Math.sqrt(ax);
}

/** Normalised OTF of a truncated Lorentzian halo p(r) = 1/(a² + r²), 0 ≤ r ≤ R, at spatial frequency rho (cyc/mm) */
function haloOTF(a, R, rho) {
  if (rho <= 0) return 1;
  const k = 2 * Math.PI * rho;
  // integrate ∫ p(r) J0(kr) r dr on a grid that is logarithmic near the core and fine enough for the oscillations
  const norm = 0.5 * Math.log(1 + (R * R) / (a * a));
  let s = 0;
  const nLog = 160, r0 = a * 1e-3;
  let rPrev = 0, fPrev = 0;
  const step = (r) => { const f = (besselJ0(k * r) * r) / (a * a + r * r); s += 0.5 * (f + fPrev) * (r - rPrev); rPrev = r; fPrev = f; };
  const rL = Math.min(R, 10 * a);
  for (let i = 0; i <= nLog; i++) step(r0 * Math.pow(rL / r0, i / nLog));
  if (R > rL) {
    const n = Math.min(20000, Math.max(50, Math.ceil(((R - rL) * k) / 0.6)));
    for (let i = 1; i <= n; i++) step(rL + ((R - rL) * i) / n);
  }
  return Math.max(-0.2, Math.min(1, s / norm));
}

/**
 * Glare model for a compiled lens L (with protector surfaces, if any) focused at L.imageZ.
 * Returns { eta550, tab: Float32Array (OTF factor on a log-ρ grid), lr0, dlr, parts: [{surface, tis, dust, spreadMM}] }
 * so that G(ρ, λ) = 1 − η(λ) + η(λ)·H(ρ) with η(λ) = eta550 · (550/λ)² (roughness scatter ∝ λ⁻²).
 */
export function lensScatter(L, spec, sensorHalfDiag) {
  const nI = mediaIndices(L, 550);
  const parts = [];
  for (let i = 0; i < L.n; i++) {
    if (L.ideal[i]) continue;
    const dn = Math.abs(nI[i + 1] - nI[i]);
    if (dn < 1e-4) continue;
    const surf = spec.surfaces[i] || {};
    // material of the solid side of this interface
    const mat = (nI[i + 1] > nI[i] ? surf.glass : spec.surfaces[i - 1]?.glass) || 'N-BK7';
    const sigma = surf.protector ? SIGMA.protector : PLASTICS.has(mat) ? SIGMA.plastic : SIGMA.glass;
    const tis = ((2 * Math.PI * sigma * 1e-6 * dn) / 550e-6) ** 2;
    // paraxial ray leaving surface i on axis with unit angle: image-plane displacement B and the largest angle the
    // downstream clear apertures pass
    let y = 0, u = 1, bMax = Infinity;
    for (let j = i + 1; j < L.n; j++) {
      y += u * (L.z[j] - L.z[j - 1]);
      if (L.sd && L.sd[j] && Math.abs(y) > 1e-9) bMax = Math.min(bMax, L.sd[j] / Math.abs(y));
      if (L.ideal[j]) u = u - y / L.fIdeal[j];
      else u = (nI[j] * u - y * (nI[j + 1] - nI[j]) * L.c[j]) / nI[j + 1];
    }
    const B = Math.abs(y + u * (L.imageZ - L.z[L.n - 1]));
    if (!(B > 1e-6)) continue;
    // scattered light cannot land farther out than the sensor corner from any point of the frame (and the
    // downstream apertures clip it): truncate the halo there
    const R = Math.min(B * Math.min(1, bMax), 2.2 * sensorHalfDiag);
    // fraction of a 1/(B0+β²) lobe (out to β = 1) that falls inside the truncation radius
    const inside = (b0) => Math.log(1 + (R / B) ** 2 / (b0 * b0)) / Math.log(1 + 1 / (b0 * b0));
    const bd = 550e-6 / DUST.size;
    // dust only settles on surfaces that face air (not inside cemented doublets)
    const dust = Math.min(nI[i], nI[i + 1]) < 1.01 ? DUST.cover * inside(bd) : 0;
    parts.push({ surface: i, tis: tis * inside(BETA0_ROUGH), dust, a: B * BETA0_ROUGH, ad: B * bd, R, spreadMM: B });
  }
  const eta550 = parts.reduce((s, p) => s + p.tis + p.dust, 0);
  // tabulate the mixture OTF on a log-ρ grid (0.01 … 10 000 cycles/mm)
  const n = 240, lr0 = Math.log(0.01), dlr = (Math.log(1e4) - lr0) / (n - 1);
  const tab = new Float32Array(n);
  if (eta550 > 0) for (let k = 0; k < n; k++) {
    const rho = Math.exp(lr0 + k * dlr);
    let s = 0;
    for (const p of parts) s += p.tis * haloOTF(p.a, p.R, rho) + p.dust * haloOTF(p.ad, p.R, rho);
    tab[k] = s / eta550;
  }
  return { eta550, tab, lr0, dlr, parts };
}

/** Halo OTF H(ρ) from a lensScatter table */
export function haloAt(g, rho) {
  if (rho <= 0) return 1;
  const x = (Math.log(rho) - g.lr0) / g.dlr;
  if (x <= 0) return g.tab[0];
  const n = g.tab.length;
  if (x >= n - 1) return g.tab[n - 1];
  const i = Math.floor(x), f = x - i;
  return g.tab[i] * (1 - f) + g.tab[i + 1] * f;
}
