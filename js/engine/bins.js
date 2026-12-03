// Coarse spectral bins used by the 3D light-transport tracer.
// The 41 samples of LAMBDA (380..780 nm, 10 nm) are grouped into M = 21 bins of 20 nm (last bin = 780 nm).
// A *radiance* in bin form is the SUM of the 10 nm samples inside the bin (so sensor rates are Σ_m W_m·L_m
// with W_m = mean of the per-sample weights). A *reflectance/transmittance* in bin form is the MEAN.
import { NL, LAMBDA, REFL_BASIS, withLuminance, ILLUMINANTS, XBAR, YBAR, ZBAR, DL, KM } from './spectra.js';

export const M = Math.ceil(NL / 2);
export const BIN_LO = Int32Array.from({ length: M }, (_, m) => 2 * m);
export const BIN_HI = Int32Array.from({ length: M }, (_, m) => Math.min(NL, 2 * m + 2));
export const BIN_LAMBDA = Float64Array.from({ length: M }, (_, m) => (LAMBDA[BIN_LO[m]] + LAMBDA[BIN_HI[m] - 1]) / 2);

/** radiance-like spectrum (41 samples) -> bins (sum) */
export function binSum(spd) {
  const o = new Float64Array(M);
  for (let m = 0; m < M; m++) for (let i = BIN_LO[m]; i < BIN_HI[m]; i++) o[m] += spd[i];
  return o;
}
/** ratio-like spectrum (41 samples or function of λ) -> bins (mean) */
export function binMean(spd) {
  const f = typeof spd === 'function' ? Float64Array.from(LAMBDA, spd) : spd;
  const o = new Float64Array(M);
  for (let m = 0; m < M; m++) { let s = 0; for (let i = BIN_LO[m]; i < BIN_HI[m]; i++) s += f[i]; o[m] = s / (BIN_HI[m] - BIN_LO[m]); }
  return o;
}
/** bins (sum) -> 41 samples (each sample gets an equal share of its bin) */
export function unbin(b) {
  const o = new Float64Array(NL);
  for (let m = 0; m < M; m++) { const n = BIN_HI[m] - BIN_LO[m]; for (let i = BIN_LO[m]; i < BIN_HI[m]; i++) o[i] = b[m] / n; }
  return o;
}
/** per-sample weights (e.g. S·T·unit) -> per-bin weights (mean), for rates = Σ_m W_m·L_m */
export const weightBins = binMean;

/** Spectral radiance (bins) of an emitter with luminance `nits` and relative SPD `spd` (name or array) */
export function emitterBins(spd, nits) {
  const s = typeof spd === 'string' ? (ILLUMINANTS[spd] || ILLUMINANTS.D65).spd : spd;
  return binSum(withLuminance(s, nits));
}

/** Reflectance basis in bin form: 3 x M (mean) */
export const BASIS_BINS = REFL_BASIS.map((b) => binMean(b));
/** CIE weights in bin form (so that Y = Σ_m YB_m·L_m gives luminance in cd/m²) */
export const XB = binMean(XBAR).map((v) => v * DL * KM), YB = binMean(YBAR).map((v) => v * DL * KM), ZB = binMean(ZBAR).map((v) => v * DL * KM);

/** Metal reflectance spectra (normal incidence, bins) */
const gaussL = (l, m, s) => Math.exp(-0.5 * ((l - m) / s) ** 2);
export const METALS = {
  silver: binMean((l) => 0.97 - 0.25 * Math.exp(-(l - 380) / 18)),
  aluminium: binMean((l) => 0.915 - 0.05 * gaussL(l, 820, 60) - 0.01 * gaussL(l, 780, 40)),
  chrome: binMean((l) => 0.62 + 0.03 * (l - 380) / 400),
  gold: binMean((l) => 0.35 + 0.62 / (1 + Math.exp(-(l - 530) / 18))),
  copper: binMean((l) => 0.45 + 0.52 / (1 + Math.exp(-(l - 575) / 15))),
  steel: binMean((l) => 0.55 + 0.05 * (l - 380) / 400),
};
