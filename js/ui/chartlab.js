// Chart measurements: reads the Camera Lab test chart back out of a simulated photo, like a lab's analysis software.
//   • sharpness: ISO 12233 slanted-edge SFR (per-row edge centroids, line fit, 4× oversampled edge profile,
//     windowed derivative, Fourier transform) -> MTF curve, MTF50, contrast at Nyquist
//   • colour: CIEDE2000 between each ColorChecker patch in the photo and the patch's true colour, computed from its
//     measured reflectance spectrum under the scene's light and adapted to D50 (as the ColorChecker reference is)
//   • tone and noise: the 20-step grey scale (output lightness, signal-to-noise ratio)
// Geometry comes from the scene (where the chart is) and the camera (projection, distortion, ISP correction), so
// the measured regions land on the patches whatever lens, sensor or framing is used.
import { LAYOUT, tileGeometry, GREYS } from '../scenes/testchart.js';
import { CC_NAMES, ccReflectance } from '../engine/data/colorchecker.js';
import { LAMBDA, XBAR, YBAR, ZBAR, SRGB_TO_XYZ, srgbDecode, mat3mul, mat3inv, mat3mm, d50 } from '../engine/spectra.js';

const D2R = Math.PI / 180;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// ------------------------------------------------------------------------------------------ projection
function basis(p) {
  const yaw = (p.yaw || 0) * D2R, pitch = (p.pitch || 0) * D2R, roll = (p.roll || 0) * D2R;
  const f = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
  let r = [Math.cos(yaw), 0, -Math.sin(yaw)];
  let u = [f[1] * r[2] - f[2] * r[1], f[2] * r[0] - f[0] * r[2], f[0] * r[1] - f[1] * r[0]];
  if (roll) { const c = Math.cos(roll), s = Math.sin(roll); const r2 = r.map((v, i) => c * v + s * u[i]), u2 = u.map((v, i) => -s * r[i] + c * v); r = r2; u = u2; }
  return { f, r, u };
}
/**
 * Chart millimetres (a right, b up from the chart centre) -> photo pixel coordinates (x right, y down; pixel
 * centres at integers), for the render result R. Returns null if the chart is not in a scene.
 */
export function chartProjector(R, scene, pose) {
  const ch = scene?.chart;
  if (!ch || !R) return null;
  const G = R.geometry, k = R.cam.k;
  const P = scene.type === '3d' ? pose : { pos: [0, 0, 0], yaw: 0, pitch: 0, roll: 0 };
  const B = basis(P), o = P.pos;
  // ideal (rectilinear) image radius -> real radius on the sensor, from the green channel's warp table
  const tab = G.wt[R.chanIdx ? R.chanIdx[1] : Math.min(G.wt.length - 1, 1)];
  const n = tab.nR, rid = new Float64Array(n), rho = new Float64Array(n);
  for (let m = 0; m < n; m++) { rho[m] = (tab.rhoMax * m) / (n - 1); rid[m] = rho[m] * tab.scale[m]; }
  const toReal = (ri) => {
    if (ri <= 0) return 0;
    if (ri >= rid[n - 1]) return ri / tab.scale[n - 1];
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (rid[mid] < ri) lo = mid; else hi = mid; }
    const t = (ri - rid[lo]) / Math.max(1e-12, rid[hi] - rid[lo]);
    return rho[lo] + t * (rho[hi] - rho[lo]);
  };
  const corr = R.correction;
  const pitch = G.mode === 'native' ? G.q * G.s : G.q;
  const proj = (a, b) => {
    const W = [0, 1, 2].map((i) => ch.center[i] + a * ch.right[i] + b * ch.up[i]);
    const d = [W[0] - o[0], W[1] - o[1], W[2] - o[2]];
    const z = dot(d, B.f);
    if (z <= 1) return null;
    const xi = (k * dot(d, B.r)) / z, yi = (k * dot(d, B.u)) / z;
    let x, y;
    if (corr && corr.distortion) { x = xi / corr.alpha; y = yi / corr.alpha; }
    else { const ri = Math.hypot(xi, yi), s = ri > 0 ? toReal(ri) / ri : 1 / tab.scale[0]; x = xi * s; y = yi * s; }
    // a corrected picture has its own origin (a 100% crop simulates the photosites behind it, elsewhere)
    const X0 = corr && corr.distortion ? G.dox0 ?? G.ox0 : G.ox0, Y0 = corr && corr.distortion ? G.doy0 ?? G.oy0 : G.oy0;
    return [(x - X0) / pitch - 0.5, (Y0 - y) / pitch - 0.5];
  };
  // sensor-wide (u, v) of a chart point, for choosing a 100% crop there
  proj.sensorUV = (a, b, body) => {
    const p = proj(a, b);
    if (!p) return null;
    const X0 = corr && corr.distortion ? G.dox0 ?? G.ox0 : G.ox0, Y0 = corr && corr.distortion ? G.doy0 ?? G.oy0 : G.oy0;
    const x = X0 + (p[0] + 0.5) * pitch, y = Y0 - (p[1] + 0.5) * pitch;
    return [(x + body.w / 2) / body.w, (body.h / 2 - y) / body.h];
  };
  proj.pixelMM = pitch; // size of one photo pixel on the sensor (mm)
  return proj;
}

// ------------------------------------------------------------------------------------------ image access
const LIN = Float32Array.from({ length: 256 }, (_, i) => srgbDecode(i / 255));
/** linear-light RGB planes and luminance of an RGBA8 sRGB photo */
export function linearize(img) {
  const n = img.w * img.h, d = img.data;
  const r = new Float32Array(n), g = new Float32Array(n), b = new Float32Array(n), Y = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    r[i] = LIN[d[4 * i]]; g[i] = LIN[d[4 * i + 1]]; b[i] = LIN[d[4 * i + 2]];
    Y[i] = 0.2126 * r[i] + 0.7152 * g[i] + 0.0722 * b[i];
  }
  return { w: img.w, h: img.h, r, g, b, Y };
}
/** pixel box covering the chart rectangle (centre cx, cy; size w × h mm), shrunk to `inner` of its size */
function boxOf(proj, cx, cy, w, h, inner, L) {
  const pts = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => proj(cx + (sx * w * inner) / 2, cy + (sy * h * inner) / 2));
  if (pts.some((p) => !p)) return null;
  const x0 = Math.ceil(Math.min(...pts.map((p) => p[0]))), x1 = Math.floor(Math.max(...pts.map((p) => p[0])));
  const y0 = Math.ceil(Math.min(...pts.map((p) => p[1]))), y1 = Math.floor(Math.max(...pts.map((p) => p[1])));
  if (x0 < 0 || y0 < 0 || x1 >= L.w || y1 >= L.h) return null;
  return { x0, y0, x1, y1, n: (x1 - x0 + 1) * (y1 - y0 + 1) };
}
function boxStats(L, bx) {
  let r = 0, g = 0, b = 0, y = 0, y2 = 0;
  for (let j = bx.y0; j <= bx.y1; j++) for (let i = bx.x0; i <= bx.x1; i++) {
    const k = j * L.w + i; r += L.r[k]; g += L.g[k]; b += L.b[k]; y += L.Y[k]; y2 += L.Y[k] * L.Y[k];
  }
  const n = bx.n, mY = y / n;
  return { rgb: [r / n, g / n, b / n], Y: mY, sd: Math.sqrt(Math.max(0, y2 / n - mY * mY)), n };
}

// ------------------------------------------------------------------------------------------ colour science
const BRADFORD = [[0.8951, 0.2664, -0.1614], [-0.7502, 1.7135, 0.0367], [0.0389, -0.0685, 1.0296]];
const BRADFORD_INV = mat3inv(BRADFORD);
function adaptMatrix(srcW, dstW) {
  const s = mat3mul(BRADFORD, srcW), d = mat3mul(BRADFORD, dstW);
  return mat3mm(BRADFORD_INV, mat3mm([[d[0] / s[0], 0, 0], [0, d[1] / s[1], 0], [0, 0, d[2] / s[2]]], BRADFORD));
}
const spdXYZ = (fn) => { let X = 0, Y = 0, Z = 0; for (let i = 0; i < LAMBDA.length; i++) { const v = fn(LAMBDA[i], i); X += v * XBAR[i]; Y += v * YBAR[i]; Z += v * ZBAR[i]; } return [X, Y, Z]; };
const D50W = (() => { const w = spdXYZ((l) => d50(l)); return w.map((v) => v / w[1]); })();
const D65W = mat3mul(SRGB_TO_XYZ, [1, 1, 1]);
const SRGB_TO_D50 = mat3mm(adaptMatrix(D65W, D50W), SRGB_TO_XYZ);
function lab(XYZ, W = D50W) {
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const fx = f(XYZ[0] / W[0]), fy = f(XYZ[1] / W[1]), fz = f(XYZ[2] / W[2]);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}
const lstar = (Y) => (Y > 216 / 24389 ? 116 * Math.cbrt(Y) - 16 : (24389 / 27) * Y);
/** true colours of the 24 patches (Lab, D50) under an illuminant SPD (41 samples), and their luminance factor */
export function referenceColours(illum) {
  const S = illum;
  const w = spdXYZ((l, i) => S[i]);
  const M = adaptMatrix(w.map((v) => v / w[1]), D50W);
  return CC_NAMES.map((name, p) => {
    const x = spdXYZ((l, i) => S[i] * ccReflectance(p, l)).map((v) => v / w[1]);
    const xyz = mat3mul(M, x);
    return { name, Y: xyz[1], lab: lab(xyz) };
  });
}
/** CIEDE2000 colour difference; kL = 0 gives ΔC00 (chroma and hue only) */
export function deltaE00(L1, L2, kL = 1) {
  const [l1, a1, b1] = L1, [l2, a2, b2] = L2;
  const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2), Cm = (C1 + C2) / 2;
  const G = 0.5 * (1 - Math.sqrt(Cm ** 7 / (Cm ** 7 + 25 ** 7)));
  const a1p = (1 + G) * a1, a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2);
  const h = (b, a) => { const t = Math.atan2(b, a) / D2R; return t < 0 ? t + 360 : t; };
  const h1p = C1p ? h(b1, a1p) : 0, h2p = C2p ? h(b2, a2p) : 0;
  const dLp = l2 - l1, dCp = C2p - C1p;
  let dhp = 0;
  if (C1p * C2p) { dhp = h2p - h1p; if (dhp > 180) dhp -= 360; else if (dhp < -180) dhp += 360; }
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin((dhp / 2) * D2R);
  const Lmp = (l1 + l2) / 2, Cmp = (C1p + C2p) / 2;
  let hmp = h1p + h2p;
  if (C1p * C2p) { if (Math.abs(h1p - h2p) > 180) hmp += h1p + h2p < 360 ? 360 : -360; hmp /= 2; }
  const T = 1 - 0.17 * Math.cos((hmp - 30) * D2R) + 0.24 * Math.cos(2 * hmp * D2R) + 0.32 * Math.cos((3 * hmp + 6) * D2R) - 0.2 * Math.cos((4 * hmp - 63) * D2R);
  const SL = 1 + (0.015 * (Lmp - 50) ** 2) / Math.sqrt(20 + (Lmp - 50) ** 2), SC = 1 + 0.045 * Cmp, SH = 1 + 0.015 * Cmp * T;
  const RT = -2 * Math.sqrt(Cmp ** 7 / (Cmp ** 7 + 25 ** 7)) * Math.sin(60 * Math.exp(-(((hmp - 275) / 25) ** 2)) * D2R);
  const tl = kL ? dLp / (kL * SL) : 0;
  return Math.sqrt(tl * tl + (dCp / SC) ** 2 + (dHp / SH) ** 2 + RT * (dCp / SC) * (dHp / SH));
}
/** linear sRGB (D65 display) -> sRGB 8-bit string for drawing a reference swatch */
export function labToCss(L) {
  const fy = (L[0] + 16) / 116, fx = fy + L[1] / 500, fz = fy - L[2] / 200;
  const fi = (t) => (t ** 3 > 216 / 24389 ? t ** 3 : (116 * t - 16) / (24389 / 27));
  const xyz50 = [fi(fx) * D50W[0], fi(fy), fi(fz) * D50W[2]];
  const toSRGB = mat3inv(SRGB_TO_D50);
  const rgb = mat3mul(toSRGB, xyz50).map((v) => { const c = Math.max(0, Math.min(1, v)); return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)); });
  return `rgb(${rgb.join(',')})`;
}

// ------------------------------------------------------------------------------------------ colour + tone
/**
 * Measure colour patches and the grey scale in a photo. illum = scene light SPD (41 samples).
 * Returns null when the chart is not (fully enough) in the picture.
 */
export function measureColour(img, proj, illum) {
  const L = linearize(img);
  const ref = referenceColours(illum);
  const pts = LAYOUT.patches.map((p) => { const bx = boxOf(proj, p.cx, p.cy, p.w, p.h, 0.6, L); return bx && bx.n >= 4 ? { ...p, box: bx, ...boxStats(L, bx) } : null; });
  const neutral = [19, 20, 21, 22].filter((i) => pts[i]);
  if (pts.filter(Boolean).length < 18 || neutral.length < 2) return null;
  // exposure: scale the photo's light so the mid neutrals match their true luminance (tone curve aside)
  const sumRef = neutral.reduce((s, i) => s + ref[i].Y, 0), sumMeas = neutral.reduce((s, i) => s + mat3mul(SRGB_TO_D50, pts[i].rgb)[1], 0);
  const e = sumRef / Math.max(1e-9, sumMeas);
  const patches = pts.map((p, i) => {
    if (!p) return null;
    const xyz = mat3mul(SRGB_TO_D50, p.rgb), labRaw = lab(xyz), labN = lab(xyz.map((v) => v * e));
    return { i, name: CC_NAMES[i], ref: ref[i].lab, meas: labN, measRaw: labRaw, dE: deltaE00(ref[i].lab, labN), dC: deltaE00(ref[i].lab, labN, 0), box: p.box, rgb: p.rgb };
  });
  const ok = patches.filter(Boolean);
  const mean = (a) => a.reduce((s, v) => s + v, 0) / Math.max(1, a.length);
  const colourP = ok.filter((p) => p.i < 18);
  const worst = ok.reduce((m, p) => (p.dE > m.dE ? p : m), ok[0]);
  const neutralP = ok.filter((p) => p.i >= 18);
  const sat = mean(colourP.map((p) => Math.hypot(p.meas[1], p.meas[2]))) / Math.max(1e-6, mean(colourP.map((p) => Math.hypot(p.ref[1], p.ref[2]))));
  // grey scale
  const greys = LAYOUT.greys.map((q) => {
    const bx = boxOf(proj, q.cx, q.cy, q.w, q.h, 0.6, L);
    if (!bx || bx.n < 4) return null;
    const st = boxStats(L, bx);
    const Lref = lstar(q.R);
    return { i: q.i, R: q.R, Lref, Lmeas: lstar(st.Y * e), Y: st.Y, sd: st.sd, snr: st.sd > 0 ? st.Y / st.sd : Infinity, n: st.n, box: bx };
  });
  const g18 = greys[7];
  return {
    patches, greys, e, exposureEV: Math.log2(1 / e),
    meanDE: mean(ok.map((p) => p.dE)), meanDC: mean(colourP.map((p) => p.dC)), maxDE: worst.dE, worst: worst.name,
    wbError: mean(neutralP.map((p) => Math.hypot(p.meas[1], p.meas[2]))), saturation: sat,
    snr18: g18 && isFinite(g18.snr) ? 20 * Math.log10(g18.snr) : null, pixelsPerPatch: Math.round(mean(ok.map((p) => p.box.n))),
  };
}

// ------------------------------------------------------------------------------------------ slanted edge
const OVERSAMPLE = 4;
/**
 * ISO 12233 slanted-edge SFR on luminance plane Y (w × h) inside pixel box bx. vertical = the edge runs roughly
 * up-down (measures horizontal sharpness). Returns { f (cycles/pixel), mtf, mtf50, mtfNyq, angle } or null.
 */
export function slantedEdge(Y, w, h, bx, vertical) {
  const X0 = bx.x0, Y0 = bx.y0;
  const nA = vertical ? bx.x1 - bx.x0 + 1 : bx.y1 - bx.y0 + 1; // samples across the edge
  const nL = vertical ? bx.y1 - bx.y0 + 1 : bx.x1 - bx.x0 + 1; // lines along it
  if (nA < 12 || nL < 16) return null;
  const at = vertical ? (i, j) => Y[(Y0 + j) * w + X0 + i] : (i, j) => Y[(Y0 + i) * w + X0 + j];
  // polarity: make the profile rise across the box
  let first = 0, last = 0;
  for (let j = 0; j < nL; j++) { first += at(0, j) + at(1, j); last += at(nA - 1, j) + at(nA - 2, j); }
  const pol = last >= first ? 1 : -1;
  if (Math.abs(last - first) / (2 * nL) < 0.02) return null; // no edge here
  // per-line edge centroid of the windowed derivative, then a line fit; second pass with a narrower window
  const cent = new Float64Array(nL);
  let a = 0, b = 0;
  for (let pass = 0; pass < 2; pass++) {
    for (let j = 0; j < nL; j++) {
      let s = 0, sx = 0;
      const c0 = pass ? a + b * j : (nA - 1) / 2, hw = pass ? Math.max(4, nA / 4) : nA;
      for (let i = 1; i < nA - 1; i++) {
        if (Math.abs(i - c0) > hw) continue;
        const win = pass ? 0.54 + 0.46 * Math.cos((Math.PI * (i - c0)) / hw) : 1;
        const d = Math.max(0, pol * (at(i + 1, j) - at(i - 1, j)) * 0.5) * win;
        s += d; sx += d * i;
      }
      cent[j] = s > 0 ? sx / s : NaN;
    }
    let n = 0, Sj = 0, Sc = 0, Sjj = 0, Sjc = 0;
    for (let j = 0; j < nL; j++) if (isFinite(cent[j])) { n++; Sj += j; Sc += cent[j]; Sjj += j * j; Sjc += j * cent[j]; }
    if (n < 10) return null;
    b = (n * Sjc - Sj * Sc) / (n * Sjj - Sj * Sj); a = (Sc - b * Sj) / n;
  }
  const angle = Math.atan(b) / D2R;
  if (Math.abs(angle) < 1 || Math.abs(angle) > 20) return null; // too square to the pixel grid to super-resolve
  // 4× oversampled edge spread function (distances measured perpendicular to the edge)
  const cs = Math.cos(Math.atan(b));
  const half = Math.floor((nA / 2) * OVERSAMPLE * cs) - 2;
  const nb = 2 * half;
  const sum = new Float64Array(nb), cnt = new Float64Array(nb);
  for (let j = 0; j < nL; j++) for (let i = 0; i < nA; i++) {
    const dist = (i - (a + b * j)) * cs;
    const k = Math.floor(dist * OVERSAMPLE) + half;
    if (k < 0 || k >= nb) continue;
    sum[k] += at(i, j) * pol; cnt[k]++;
  }
  const esf = new Float64Array(nb);
  for (let k = 0; k < nb; k++) {
    if (cnt[k]) { esf[k] = sum[k] / cnt[k]; continue; }
    let l = k - 1, r = k + 1; while (l >= 0 && !cnt[l]) l--; while (r < nb && !cnt[r]) r++;
    esf[k] = l < 0 ? sum[r] / cnt[r] : r >= nb ? sum[l] / cnt[l] : ((sum[l] / cnt[l]) * (r - k) + (sum[r] / cnt[r]) * (k - l)) / (r - l);
  }
  // line spread function (central difference) with a Hamming window centred on its centroid
  const lsf = new Float64Array(nb);
  for (let k = 1; k < nb - 1; k++) lsf[k] = (esf[k + 1] - esf[k - 1]) / 2;
  let s = 0, sk = 0;
  for (let k = 0; k < nb; k++) { s += Math.max(0, lsf[k]); sk += k * Math.max(0, lsf[k]); }
  const mid = s > 0 ? sk / s : nb / 2;
  const span = Math.max(mid, nb - 1 - mid);
  for (let k = 0; k < nb; k++) lsf[k] *= 0.54 + 0.46 * Math.cos((Math.PI * (k - mid)) / span);
  // DFT up to 1 cycle/pixel; correct for the derivative filter
  const dx = 1 / OVERSAMPLE, f = [], mtf = [];
  let dc = 0; for (let k = 0; k < nb; k++) dc += lsf[k];
  if (!(dc > 0)) return null;
  const nf = Math.floor(nb * dx) + 1;
  for (let q = 0; q < nb; q++) {
    const fq = q / (nb * dx);
    if (fq > 1.0001) break;
    let re = 0, im = 0;
    for (let k = 0; k < nb; k++) { const ph = (-2 * Math.PI * q * k) / nb; re += lsf[k] * Math.cos(ph); im += lsf[k] * Math.sin(ph); }
    const x = 2 * Math.PI * fq * dx, corr = q ? Math.sin(x) / x : 1;
    f.push(fq); mtf.push(Math.hypot(re, im) / dc / corr);
  }
  void nf;
  const at50 = crossing(f, mtf, 0.5), nyq = interp(f, mtf, 0.5);
  return { f, mtf, mtf50: at50, mtfNyq: nyq, angle, lines: nL, across: nA };
}
function crossing(f, m, level) {
  for (let i = 1; i < f.length; i++) if (m[i] < level && m[i - 1] >= level) return f[i - 1] + ((m[i - 1] - level) / (m[i - 1] - m[i])) * (f[i] - f[i - 1]);
  return null;
}
function interp(f, m, x) {
  for (let i = 1; i < f.length; i++) if (f[i] >= x) { const t = (x - f[i - 1]) / (f[i] - f[i - 1]); return m[i - 1] * (1 - t) + m[i] * t; }
  return null;
}

/** the four corners (TL, TR, BR, BL) of each tile's dark square in photo pixels */
function tileCorners(proj, t) { const g = tileGeometry(t); const c = g.corners.map(([x, y]) => proj(x, y)); return c.some((p) => !p) ? null : c; }
/**
 * Measure the slanted edges visible in a photo: for each tile, the dark square's left edge (horizontal sharpness)
 * and top edge (vertical sharpness). Regions are chosen in pixels: a strip along the edge that keeps clear of the
 * corners and of the tile's outer border, clipped to the photo (so a 100% crop works too).
 */
export function measureEdges(img, proj, only = null) {
  const L = linearize(img);
  const res = [];
  LAYOUT.tiles.forEach((t, ti) => {
    if (only !== null && ti !== only) return;
    const c = tileCorners(proj, t);
    if (!c) return;
    for (const [side, P1, vertical] of [['left', c[3], true], ['top', c[1], false]]) {
      const P0 = c[0], len = Math.hypot(P1[0] - P0[0], P1[1] - P0[1]);
      const ppm = len / t.inner; // photo pixels per chart mm
      const W = Math.max(8, Math.min(40, Math.round(10 * ppm)));
      const d = [(P1[0] - P0[0]) / len, (P1[1] - P0[1]) / len];
      const t0 = W + 4, t1 = len - W - 4;
      if (t1 - t0 < 16) continue;
      const A = [P0[0] + d[0] * t0, P0[1] + d[1] * t0], B = [P0[0] + d[0] * t1, P0[1] + d[1] * t1];
      let bx;
      if (vertical) {
        const y0 = Math.max(1, Math.ceil(A[1])), y1 = Math.min(L.h - 2, Math.floor(B[1]));
        if (y1 - y0 < 16) continue;
        const xAt = (y) => A[0] + ((y - A[1]) / (B[1] - A[1])) * (B[0] - A[0]);
        const xa = xAt(y0), xb = xAt(y1);
        const x0 = Math.max(0, Math.floor(Math.min(xa, xb) - W)), x1 = Math.min(L.w - 1, Math.ceil(Math.max(xa, xb) + W));
        if (Math.min(xa, xb) - x0 < 8 || x1 - Math.max(xa, xb) < 8) continue; // keep both sides of the edge
        bx = { x0, x1, y0, y1 };
      } else {
        const x0 = Math.max(1, Math.ceil(A[0])), x1 = Math.min(L.w - 2, Math.floor(B[0]));
        if (x1 - x0 < 16) continue;
        const yAt = (x) => A[1] + ((x - A[0]) / (B[0] - A[0])) * (B[1] - A[1]);
        const ya = yAt(x0), yb = yAt(x1);
        const y0 = Math.max(0, Math.floor(Math.min(ya, yb) - W)), y1 = Math.min(L.h - 1, Math.ceil(Math.max(ya, yb) + W));
        if (Math.min(ya, yb) - y0 < 8 || y1 - Math.max(ya, yb) < 8) continue;
        bx = { x0, x1, y0, y1 };
      }
      const m = slantedEdge(L.Y, L.w, L.h, bx, vertical);
      if (m) res.push({ tile: ti, tileName: t.name, side, vertical, ...m, box: bx, ppm });
    }
  });
  return res;
}
/** a 100% crop centre (chart mm) that puts a tile's dark-square top-left corner a quarter of the way into the crop */
export function tileCropCentre(proj, ti, cropW, cropH, pxScale) {
  const t = LAYOUT.tiles[ti], c = tileCorners(proj, t);
  if (!c) return null;
  const ppm = (Math.hypot(c[3][0] - c[0][0], c[3][1] - c[0][1]) / t.inner) * pxScale; // crop pixels per chart mm
  const g = tileGeometry(t);
  const dx = Math.min(t.inner * 0.45, (0.25 * cropW) / ppm), dy = Math.min(t.inner * 0.45, (0.25 * cropH) / ppm);
  return [g.corners[0][0] + dx, g.corners[0][1] - dy];
}
export { GREYS };
