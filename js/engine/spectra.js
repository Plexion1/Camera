// Spectral data and colorimetry. All spectra are sampled on LAMBDA (nm).
// Radiometric spectra are in W·sr⁻¹·m⁻²·nm⁻¹ (radiance) or W·m⁻²·nm⁻¹ (irradiance).

export const L0 = 380, L1 = 780, DL = 10;
export const NL = (L1 - L0) / DL + 1;
export const LAMBDA = new Float64Array(NL).map((_, i) => L0 + i * DL);

export const H_PLANCK = 6.62607015e-34, C_LIGHT = 2.99792458e8, KM = 683.002;

/** Photon energy (J) at wavelength nm */
export const photonEnergy = (nm) => (H_PLANCK * C_LIGHT) / (nm * 1e-9);

/** Sample a function of wavelength onto LAMBDA */
export function sample(fn) {
  const a = new Float64Array(NL);
  for (let i = 0; i < NL; i++) a[i] = fn(LAMBDA[i]);
  return a;
}

// --- CIE 1931 2° colour matching functions: Wyman, Sloan & Shirley (2013) multi-lobe fit ---
function g(x, mu, s1, s2) {
  const t = (x - mu) / (x < mu ? s1 : s2);
  return Math.exp(-0.5 * t * t);
}
export function cmfX(l) { return 1.056 * g(l, 599.8, 37.9, 31.0) + 0.362 * g(l, 442.0, 16.0, 26.7) - 0.065 * g(l, 501.1, 20.4, 26.2); }
export function cmfY(l) { return 0.821 * g(l, 568.8, 46.9, 40.5) + 0.286 * g(l, 530.9, 16.3, 31.1); }
export function cmfZ(l) { return 1.217 * g(l, 437.0, 11.8, 36.0) + 0.681 * g(l, 459.0, 26.0, 13.8); }
export const XBAR = sample(cmfX), YBAR = sample(cmfY), ZBAR = sample(cmfZ);

// CIE D65 relative SPD, 380..780 every 10 nm
const D65_TABLE = [49.98, 54.65, 82.75, 91.49, 93.43, 86.68, 104.86, 117.01, 117.81, 114.86, 115.92, 108.81, 109.35, 107.80, 104.79, 107.69, 104.41, 104.05, 100.00, 96.33, 95.79, 88.69, 90.01, 89.60, 87.70, 83.29, 83.70, 80.03, 80.21, 82.28, 78.28, 69.72, 71.61, 74.35, 61.60, 69.89, 75.09, 63.59, 46.42, 66.81, 63.38];

function interpTable(table, start, step) {
  return (l) => {
    const f = (l - start) / step;
    const i = Math.floor(f);
    if (i < 0) return table[0];
    if (i >= table.length - 1) return table[table.length - 1];
    const t = f - i;
    return table[i] * (1 - t) + table[i + 1] * t;
  };
}

export const d65 = interpTable(D65_TABLE, 380, 10);
// CIE D50 relative SPD, 380..780 every 10 nm (graphic-arts / colour-lab daylight)
const D50_TABLE = [24.49, 29.87, 49.31, 56.51, 60.03, 57.82, 74.83, 87.25, 90.61, 91.37, 95.11, 91.96, 95.72, 96.61, 97.13, 102.10, 100.75, 102.32, 100.00, 97.73, 98.92, 93.50, 97.69, 99.27, 99.04, 95.72, 98.86, 95.67, 98.19, 103.00, 99.13, 87.38, 91.60, 92.89, 76.85, 86.51, 92.58, 78.23, 57.69, 82.92, 78.27];
export const d50 = interpTable(D50_TABLE, 380, 10);

/** Planck spectral radiance (relative, normalised to 1 at 560 nm) */
export function planck(l, T) {
  const c2 = 1.4388e7; // nm·K
  const f = (x) => 1 / (Math.pow(x, 5) * (Math.exp(c2 / (x * T)) - 1));
  return f(l) / f(560);
}

const gauss = (l, mu, sigma) => Math.exp(-0.5 * ((l - mu) / sigma) ** 2);

/** Add emission lines [nm, rel] to a sampled spectrum, spreading each line over neighbouring bins. */
function lines(list, width = 2) {
  const a = new Float64Array(NL);
  for (const [nm, p] of list) {
    // a line of FWHM `width` integrated into 10 nm bins with a narrow gaussian
    const s = Math.max(width, 1) / 2.355;
    for (let i = 0; i < NL; i++) {
      // integrate gaussian over bin [λ-5, λ+5]
      const lo = (LAMBDA[i] - DL / 2 - nm) / (s * Math.SQRT2), hi = (LAMBDA[i] + DL / 2 - nm) / (s * Math.SQRT2);
      a[i] += (p * (erf(hi) - erf(lo))) / 2 / DL;
    }
  }
  return a;
}

export function erf(x) {
  // Abramowitz-Stegun 7.1.26
  const s = Math.sign(x); x = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * x);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return s * y;
}

const addArr = (a, b, k = 1) => { const o = new Float64Array(NL); for (let i = 0; i < NL; i++) o[i] = a[i] + k * b[i]; return o; };

// Illuminant / emitter library. `spd` is relative; it is normalised later to a luminance.
export const ILLUMINANTS = {
  D65: { name: 'Daylight D65 (overcast/shade)', spd: sample(d65) },
  D50: { name: 'Daylight D50 (colour-viewing booth)', spd: sample(d50) },
  SUN: { name: 'Direct sunlight (~5500 K)', spd: sample((l) => d65(l) * planck(l, 5000) / planck(l, 6504)) },
  A: { name: 'Tungsten bulb (2856 K)', spd: sample((l) => planck(l, 2856)) },
  HALOGEN: { name: 'Halogen (3200 K)', spd: sample((l) => planck(l, 3200)) },
  LED5000: { name: 'Cool LED 5000 K', spd: sample((l) => 1.48 * gauss(l, 452, 10) + gauss(l, 564, l < 564 ? 50 : 70)) },
  LED4000: { name: 'White LED 4000 K', spd: sample((l) => 1.07 * gauss(l, 452, 10) + gauss(l, 574, l < 574 ? 50 : 70)) },
  LED2700: { name: 'Warm LED 2700 K', spd: sample((l) => 0.45 * gauss(l, 450, 10) + gauss(l, 594, l < 594 ? 50 : 70)) },
  TRI: { name: 'Fluorescent tube (tri-phosphor)', spd: addArr(sample((l) => 0.15 * gauss(l, 660, 40)), lines([[436, 0.5 * 10], [487, 0.25 * 10], [545, 1.0 * 10], [612, 0.45 * 10]], 9.4)) },
  HPS: { name: 'High-pressure sodium street lamp', spd: addArr(sample((l) => 0.25 * gauss(l, 600, 25) + 0.1 * gauss(l, 560, 20)), lines([[568, 3], [583, 8], [596, 8], [615, 4], [498, 1], [466, 0.6]], 6)) },
  LPS: { name: 'Low-pressure sodium (589 nm)', spd: lines([[589.0, 10], [589.6, 10]], 1) },
  MERCURY: { name: 'Mercury vapour', spd: addArr(sample((l) => 0.04 * gauss(l, 610, 40)), lines([[405, 4], [436, 8], [546, 10], [577, 4], [579, 4]])) },
  NEON: { name: 'Neon tube', spd: lines([[585.2, 8], [588.2, 3], [594.5, 4], [597.6, 2], [603.0, 2], [607.4, 3], [609.6, 3], [614.3, 4], [616.4, 2], [621.7, 2], [626.6, 3], [630.5, 2], [633.4, 4], [638.3, 4], [640.2, 7], [650.6, 4], [653.3, 2], [659.9, 2], [667.8, 3], [671.7, 2], [692.9, 4], [703.2, 6]]) },
  REDLED: { name: 'Red LED (625 nm)', spd: sample((l) => gauss(l, 625, 9)) },
  AMBERLED: { name: 'Amber LED (595 nm)', spd: sample((l) => gauss(l, 595, 7)) },
  GREENLED: { name: 'Green LED (525 nm)', spd: sample((l) => gauss(l, 525, 14)) },
  BLUELED: { name: 'Blue LED (465 nm)', spd: sample((l) => gauss(l, 465, 10)) },
  SKY: { name: 'Blue sky (~12000 K)', spd: sample((l) => d65(l) * planck(l, 12000) / planck(l, 6504)) },
  MOON: { name: 'Moonlight (~4100 K)', spd: sample((l) => d65(l) * planck(l, 4100) / planck(l, 6504)) },
};

/** Integrate spectrum against CMFs -> XYZ (unnormalised, Δλ included) */
export function toXYZ(spd) {
  let X = 0, Y = 0, Z = 0;
  for (let i = 0; i < NL; i++) { X += spd[i] * XBAR[i]; Y += spd[i] * YBAR[i]; Z += spd[i] * ZBAR[i]; }
  return [X * DL, Y * DL, Z * DL];
}

/** Luminance (cd/m²) of a spectral radiance in W/(sr·m²·nm) */
export const luminance = (spd) => KM * toXYZ(spd)[1];

/** Scale a relative SPD so that it has luminance Lv (cd/m²). */
export function withLuminance(spd, Lv) {
  const y = luminance(spd);
  const k = y > 0 ? Lv / y : 0;
  return spd.map((v) => v * k);
}

export const XYZ_TO_SRGB = [
  [3.2404542, -1.5371385, -0.4985314],
  [-0.969266, 1.8760108, 0.041556],
  [0.0556434, -0.2040259, 1.0572252],
];
export const SRGB_TO_XYZ = [
  [0.4124564, 0.3575761, 0.1804375],
  [0.2126729, 0.7151522, 0.072175],
  [0.0193339, 0.119192, 0.9503041],
];

export const srgbEncode = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
export const srgbDecode = (v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));

export function mat3mul(m, v) {
  return [m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2], m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2], m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2]];
}
export function mat3inv(m) {
  const [a, b, c] = m[0], [d, e, f] = m[1], [g_, h, i] = m[2];
  const A = e * i - f * h, B = -(d * i - f * g_), C = d * h - e * g_;
  const det = a * A + b * B + c * C;
  return [
    [A / det, -(b * i - c * h) / det, (b * f - c * e) / det],
    [B / det, (a * i - c * g_) / det, -(a * f - c * d) / det],
    [C / det, -(a * h - b * g_) / det, (a * e - b * d) / det],
  ];
}
export function mat3mm(a, b) {
  const o = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) o[i][j] += a[i][k] * b[k][j];
  return o;
}

/** linear sRGB of a spectral radiance, scaled so that Y=1 corresponds to `whiteY` (in XYZ units) */
export function spdToLinearSRGB(spd, whiteY = 1) {
  const xyz = toXYZ(spd).map((v) => v / whiteY);
  return mat3mul(XYZ_TO_SRGB, xyz);
}

// --- Reflectance basis: three smooth, non-negative spectra that sum to 1 (perfect white).
// Used to turn sRGB albedo values into physically plausible reflectance spectra.
const sig = (x) => 1 / (1 + Math.exp(-x));
export const REFL_BASIS = [
  sample((l) => sig((l - 588) / 11)), // "red"
  sample((l) => Math.max(0, 1 - sig((l - 588) / 11) - (1 - sig((l - 492) / 10)))), // "green"
  sample((l) => 1 - sig((l - 492) / 10)), // "blue"
];

// Matrix mapping basis weights -> linear sRGB under D65 (white = basis sum = flat 1)
const d65spd = ILLUMINANTS.D65.spd;
const whiteY = toXYZ(d65spd)[1];
export const BASIS_TO_SRGB = (() => {
  const cols = REFL_BASIS.map((b) => spdToLinearSRGB(b.map((v, i) => v * d65spd[i]), whiteY));
  return [
    [cols[0][0], cols[1][0], cols[2][0]],
    [cols[0][1], cols[1][1], cols[2][1]],
    [cols[0][2], cols[1][2], cols[2][2]],
  ];
})();
export const SRGB_TO_BASIS = mat3inv(BASIS_TO_SRGB);

/** linear sRGB albedo -> basis weights (clamped to [0, 1.2]) */
export function albedoToBasis(r, g, b, out = [0, 0, 0]) {
  const m = SRGB_TO_BASIS;
  out[0] = Math.max(0, m[0][0] * r + m[0][1] * g + m[0][2] * b);
  out[1] = Math.max(0, m[1][0] * r + m[1][1] * g + m[1][2] * b);
  out[2] = Math.max(0, m[2][0] * r + m[2][1] * g + m[2][2] * b);
  return out;
}

/** Reflectance spectrum for an sRGB (gamma-encoded, 0..255) colour */
export function reflectanceFromSRGB8(r8, g8, b8) {
  const w = albedoToBasis(srgbDecode(r8 / 255), srgbDecode(g8 / 255), srgbDecode(b8 / 255));
  const a = new Float64Array(NL);
  for (let i = 0; i < NL; i++) a[i] = Math.min(1, w[0] * REFL_BASIS[0][i] + w[1] * REFL_BASIS[1][i] + w[2] * REFL_BASIS[2][i]);
  return a;
}

// --- Silicon absorption coefficient (1/µm), used for Foveon layers and QE modelling
const SI_ALPHA = [[380, 12], [400, 9.5], [420, 4.5], [450, 2.55], [480, 1.6], [500, 1.11], [550, 0.7], [600, 0.414], [650, 0.281], [700, 0.19], [750, 0.13], [780, 0.105]];
export function siAlpha(l) {
  for (let i = 0; i < SI_ALPHA.length - 1; i++) {
    const [l0, a0] = SI_ALPHA[i], [l1, a1] = SI_ALPHA[i + 1];
    if (l <= l1) {
      const t = Math.max(0, (l - l0) / (l1 - l0));
      return Math.exp(Math.log(a0) * (1 - t) + Math.log(a1) * t);
    }
  }
  return SI_ALPHA[SI_ALPHA.length - 1][1];
}

/** Dominant-wavelength-ish colour for drawing a wavelength (sRGB 0..255) */
export function wavelengthColor(l) {
  const xyz = [cmfX(l), cmfY(l), cmfZ(l)];
  let rgb = mat3mul(XYZ_TO_SRGB, xyz);
  const mn = Math.min(...rgb);
  if (mn < 0) rgb = rgb.map((v) => v - mn);
  const mx = Math.max(...rgb, 1e-9);
  return rgb.map((v) => Math.round(255 * srgbEncode(Math.min(1, v / mx))));
}

export { gauss };
