// Camera colour calibration from spectra: white balance gains and a colour correction matrix (CCM)
// mapping any set of sensor channels (RGB, RYYB, CYGM, RGBW, Foveon, ...) to linear sRGB.
import { NL, LAMBDA, XBAR, YBAR, ZBAR, XYZ_TO_SRGB, REFL_BASIS, ILLUMINANTS, mat3mul, mat3inv, mat3mm } from './spectra.js';

const sig = (x) => 1 / (1 + Math.exp(-x));
const gss = (l, m, s) => Math.exp(-0.5 * ((l - m) / s) ** 2);

/** Training reflectances: smooth spectra spanning natural colours (bumps, steps, basis mixes). */
export const TRAINING = (() => {
  const S = [];
  const mk = (f) => Float64Array.from(LAMBDA, (l) => Math.min(1, Math.max(0, f(l))));
  for (let c = 420; c <= 680; c += 20) for (const w of [25, 50]) S.push(mk((l) => 0.06 + 0.8 * gss(l, c, w)));
  for (let c = 450; c <= 650; c += 25) { S.push(mk((l) => 0.05 + 0.85 * sig((l - c) / 15))); S.push(mk((l) => 0.05 + 0.85 * (1 - sig((l - c) / 15)))); }
  for (let a = 0; a <= 4; a++) for (let b = 0; b <= 4; b++) for (let c = 0; c <= 4; c++) {
    if ((a + b + c) % 2) continue;
    S.push(Float64Array.from(LAMBDA, (_, i) => 0.03 + (0.9 * (a * REFL_BASIS[0][i] + b * REFL_BASIS[1][i] + c * REFL_BASIS[2][i])) / 4));
  }
  // skin-like and foliage-like
  S.push(mk((l) => 0.2 + 0.4 * sig((l - 580) / 25) - 0.05 * gss(l, 545, 15) - 0.05 * gss(l, 575, 10)));
  S.push(mk((l) => 0.05 + 0.08 * gss(l, 550, 30) + 0.5 * sig((l - 705) / 12)));
  return S;
})();

// Bradford chromatic adaptation
const BRAD = [[0.8951, 0.2664, -0.1614], [-0.7502, 1.7135, 0.0367], [0.0389, -0.0685, 1.0296]];
function adaptMatrix(srcXYZ, dstXYZ) {
  const s = mat3mul(BRAD, srcXYZ.map((v) => v / srcXYZ[1])), d = mat3mul(BRAD, dstXYZ.map((v) => v / dstXYZ[1]));
  const D = [[d[0] / s[0], 0, 0], [0, d[1] / s[1], 0], [0, 0, d[2] / s[2]]];
  return mat3mm(mat3inv(BRAD), mat3mm(D, BRAD));
}

function xyzOf(spd) {
  let X = 0, Y = 0, Z = 0;
  for (let i = 0; i < NL; i++) { X += spd[i] * XBAR[i]; Y += spd[i] * YBAR[i]; Z += spd[i] * ZBAR[i]; }
  return [X, Y, Z];
}

/** Solve (A^T W A + λI) x = A^T W b for each column of B. A: n x C, B: n x 3 -> returns C x 3 */
function lsq(A, B, W, ridge = 1e-6) {
  const C = A[0].length;
  const M = Array.from({ length: C }, () => new Float64Array(C));
  const R = Array.from({ length: C }, () => new Float64Array(3));
  for (let n = 0; n < A.length; n++) {
    for (let i = 0; i < C; i++) {
      for (let j = 0; j < C; j++) M[i][j] += W[n] * A[n][i] * A[n][j];
      for (let k = 0; k < 3; k++) R[i][k] += W[n] * A[n][i] * B[n][k];
    }
  }
  let tr = 0; for (let i = 0; i < C; i++) tr += M[i][i];
  for (let i = 0; i < C; i++) M[i][i] += ridge * tr / C;
  // Gauss-Jordan
  const aug = M.map((row, i) => [...row, ...R[i]]);
  for (let col = 0; col < C; col++) {
    let piv = col;
    for (let r = col + 1; r < C; r++) if (Math.abs(aug[r][col]) > Math.abs(aug[piv][col])) piv = r;
    [aug[col], aug[piv]] = [aug[piv], aug[col]];
    const d = aug[col][col] || 1e-12;
    for (let j = 0; j < C + 3; j++) aug[col][j] /= d;
    for (let r = 0; r < C; r++) if (r !== col) { const f = aug[r][col]; for (let j = 0; j < C + 3; j++) aug[r][j] -= f * aug[col][j]; }
  }
  return aug.map((row) => row.slice(C));
}

/**
 * Calibrate a camera for an illuminant.
 * channels: [{S}] sensor spectral sensitivities (on LAMBDA); trans: optics transmission; illum: SPD
 * Returns { wb: [C] gains (min 1), ccm: [3][C] (WB'd raw -> linear sRGB, white -> 1,1,1), mono }
 */
export function calibrate(channels, trans, illum) {
  const C = channels.length;
  const resp = (refl) => channels.map((ch) => { let s = 0; for (let i = 0; i < NL; i++) s += ch.S[i] * trans[i] * refl[i] * illum[i] * (ch.unit ? ch.unit[i] : LAMBDA[i]); return s; });
  const white = resp(new Float64Array(NL).fill(1));
  const mx = Math.max(...white);
  const wb = white.map((v) => (v > 0 ? mx / v : 1));
  if (C === 1) return { wb, ccm: [[1], [1], [1]].map((r) => [r[0] / 1]), mono: true };
  const wXYZ = xyzOf(illum);
  const d65 = xyzOf(ILLUMINANTS.D65.spd);
  const adapt = adaptMatrix(wXYZ, d65);
  const toSRGB = mat3mm(XYZ_TO_SRGB, adapt);
  const A = [], B = [], W = [];
  const add = (refl, w) => {
    const r = resp(refl).map((v, c) => (v * wb[c]) / mx);
    const xyz = xyzOf(Float64Array.from(refl, (v, i) => v * illum[i])).map((v) => v / wXYZ[1]);
    const t = mat3mul(toSRGB, xyz);
    // normalise so that white -> (1,1,1)
    A.push(r); B.push(t); W.push(w);
  };
  for (const s of TRAINING) add(s, 1);
  add(new Float64Array(NL).fill(1), 400);
  add(new Float64Array(NL).fill(0.2), 100);
  const sol = lsq(A, B, W); // C x 3
  // scale so white maps to exactly (1,1,1)
  const ccm = [0, 1, 2].map((k) => sol.map((row) => row[k]));
  const wr = A[A.length - 2];
  for (let k = 0; k < 3; k++) { const s = ccm[k].reduce((a, v, c) => a + v * wr[c], 0) || 1; for (let c = 0; c < C; c++) ccm[k][c] /= s; }
  // colour error report (mean ΔE-ish in linear RGB)
  let err = 0;
  for (let n = 0; n < TRAINING.length; n++) {
    for (let k = 0; k < 3; k++) { const v = ccm[k].reduce((a, m, c) => a + m * A[n][c], 0); err += (v - B[n][k]) ** 2; }
  }
  return { wb, ccm, mono: false, rms: Math.sqrt(err / (TRAINING.length * 3)) };
}

export const WB_PRESETS = {
  scene: 'As shot (scene light)',
  D65: 'Daylight 6500K',
  SUN: 'Direct sun 5000K',
  A: 'Tungsten 2856K',
  LED4000: 'LED 4000K',
  LED2700: 'Warm LED 2700K',
  HPS: 'Sodium street light',
};

/**
 * Auto white balance (illuminant estimation, as camera AWB does): compares the robust grey-world
 * channel averages of the scene with the camera's response to candidate illuminants along the
 * Planckian/daylight locus (2000–12000 K) with a green–magenta tint, and returns the best match.
 * chanAvg: per-channel mean signal over mid-tone pixels. opts.daylight: weight of a prior toward ~5600 K.
 */
export function estimateIlluminant(channels, trans, chanAvg, opts = {}) {
  const C = channels.length;
  if (C < 2) return { spd: ILLUMINANTS.D65.spd, cct: 6504, tint: 0 };
  const planckN = (l, T) => 1 / (Math.pow(l * 1e-9, 5) * (Math.exp(1.4388e-2 / (l * 1e-9 * T)) - 1));
  const d65 = ILLUMINANTS.D65.spd;
  const cands = [];
  for (let T = 2000; T <= 12000; T *= 1.04) {
    for (const tint of [-0.12, -0.06, 0, 0.06, 0.12]) {
      const spd = Float64Array.from(LAMBDA, (l, i) => {
        const base = T < 4000 ? planckN(l, T) / planckN(560, T) : (d65[i] * planckN(l, T)) / planckN(l, 6504) / ((planckN(560, T) / planckN(560, 6504)));
        return base * (1 + tint * Math.exp(-0.5 * ((l - 535) / 45) ** 2));
      });
      cands.push({ T, tint, spd });
    }
  }
  const resp = (spd) => channels.map((ch) => { let s = 0; for (let i = 0; i < NL; i++) s += ch.S[i] * trans[i] * spd[i] * (ch.unit ? ch.unit[i] : 1); return s; });
  const norm = (v) => { const g = v.reduce((a, b) => a + Math.log(Math.max(b, 1e-30)), 0) / v.length; return v.map((x) => Math.log(Math.max(x, 1e-30)) - g); };
  const target = norm(chanAvg);
  let best = null, bd = Infinity;
  for (const c of cands) {
    const r = norm(resp(c.spd));
    let d = 0;
    for (let k = 0; k < C; k++) d += (r[k] - target[k]) ** 2;
    // prior: real scenes are rarely strongly tinted
    d += 0.4 * c.tint * c.tint;
    // prior from scene brightness (as camera AWB uses the lux level): very bright scenes are lit by daylight
    if (opts.daylight) d += opts.daylight * Math.log(c.T / 5600) ** 2;
    // camera AWB tuning leaves very warm light (sodium, candles, tungsten) a little warm rather than fully neutral
    if (c.T < 3000) d += 0.6 * Math.log(3000 / c.T) ** 2;
    if (d < bd) { bd = d; best = c; }
  }
  return { spd: best.spd, cct: Math.round(best.T), tint: best.tint };
}
