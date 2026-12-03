// Emissive displays at sub-pixel level: layouts, emission spectra, and an exact area-integrating renderer.
import { sample, gauss, toXYZ, mat3inv, mat3mul, ILLUMINANTS, KM } from './spectra.js';

// Emission spectra per panel technology (relative, before white-balancing to D65).
const asym = (l, m, s1, s2) => Math.exp(-0.5 * ((l - m) / (l < m ? s1 : s2)) ** 2);
export const PANEL_TECH = {
  oled: {
    name: 'OLED (phone)', R: (l) => asym(l, 618, 12, 17), G: (l) => asym(l, 530, 13, 17), B: (l) => asym(l, 462, 9, 13), black: 0,
  },
  lcd: {
    name: 'LCD, white-LED backlight', black: 0.0012,
    R: (l) => (0.6 * Math.exp(-0.5 * ((l - 448) / 9) ** 2) + Math.exp(-0.5 * ((l - 560) / 55) ** 2)) * (0.02 + 0.92 / (1 + Math.exp(-(l - 592) / 10))),
    G: (l) => (0.6 * Math.exp(-0.5 * ((l - 448) / 9) ** 2) + Math.exp(-0.5 * ((l - 560) / 55) ** 2)) * (0.02 + 0.85 * Math.exp(-0.5 * ((l - 530) / 33) ** 2)),
    B: (l) => (0.6 * Math.exp(-0.5 * ((l - 448) / 9) ** 2) + Math.exp(-0.5 * ((l - 560) / 55) ** 2)) * (0.02 + 0.85 * Math.exp(-0.5 * ((l - 452) / 24) ** 2)),
  },
  qdoled: { name: 'QD-OLED (TV/monitor)', R: (l) => gauss(l, 628, 9.5), G: (l) => gauss(l, 532, 9), B: (l) => gauss(l, 456, 8), black: 0 },
  microled: { name: 'MicroLED', R: (l) => gauss(l, 632, 7.5), G: (l) => gauss(l, 523, 13), B: (l) => gauss(l, 461, 8.5), black: 0 },
  woled: {
    name: 'WOLED with white sub-pixel (TV)', black: 0,
    white: (l) => 0.9 * gauss(l, 458, 10) + 0.7 * gauss(l, 555, 22) + 0.55 * gauss(l, 612, 20),
    R: (l) => (0.9 * gauss(l, 458, 10) + 0.7 * gauss(l, 555, 22) + 0.55 * gauss(l, 612, 20)) * (0.02 + 0.92 / (1 + Math.exp(-(l - 588) / 9))),
    G: (l) => (0.9 * gauss(l, 458, 10) + 0.7 * gauss(l, 555, 22) + 0.55 * gauss(l, 612, 20)) * (0.02 + 0.85 * gauss(l, 535, 28)),
    B: (l) => (0.9 * gauss(l, 458, 10) + 0.7 * gauss(l, 555, 22) + 0.55 * gauss(l, 612, 20)) * (0.02 + 0.85 * gauss(l, 455, 22)),
    W: (l) => 0.9 * gauss(l, 458, 10) + 0.7 * gauss(l, 555, 22) + 0.55 * gauss(l, 612, 20),
  },
};

// Sub-pixel layouts. A layout is a repeating cell of cw x ch display pixels. Each emitter has a
// channel, the content pixel (dx, dy) inside the cell it shows, and rectangles in pixel units
// (relative to the cell's top-left). Diamonds are approximated by stacked rectangles.
const diamond = (cx, cy, r, steps = 4) => {
  const out = [];
  for (let k = 0; k < steps; k++) {
    const y0 = -r + (2 * r * k) / steps, y1 = -r + (2 * r * (k + 1)) / steps;
    const ym = 0.5 * (y0 + y1);
    const hw = r - Math.abs(ym);
    out.push([cx - hw, cy + y0, cx + hw, cy + y1]);
  }
  return out;
};
export const LAYOUTS = {
  'rgb-stripe': { name: 'RGB stripe (LCD / MicroLED)', cw: 1, ch: 1, em: [
    { c: 'R', px: [0, 0], r: [[0.04, 0.06, 0.30, 0.94]] }, { c: 'G', px: [0, 0], r: [[0.37, 0.06, 0.63, 0.94]] }, { c: 'B', px: [0, 0], r: [[0.70, 0.06, 0.96, 0.94]] }] },
  'bgr-stripe': { name: 'BGR stripe', cw: 1, ch: 1, em: [
    { c: 'B', px: [0, 0], r: [[0.04, 0.06, 0.30, 0.94]] }, { c: 'G', px: [0, 0], r: [[0.37, 0.06, 0.63, 0.94]] }, { c: 'R', px: [0, 0], r: [[0.70, 0.06, 0.96, 0.94]] }] },
  'diamond': { name: 'Diamond PenTile (Samsung / iPhone OLED)', cw: 2, ch: 2, em: [
    { c: 'R', px: [0, 0], r: diamond(0.5, 0.5, 0.36) }, { c: 'B', px: [1, 1], r: diamond(1.5, 1.5, 0.42) },
    { c: 'B', px: [0, 1], r: diamond(0.5, 1.5, 0.42) }, { c: 'R', px: [1, 0], r: diamond(1.5, 0.5, 0.36) },
    { c: 'G', px: [0, 0], r: [[0.88, 0.86, 1.12, 1.14]] }, { c: 'G', px: [1, 0], r: [[1.88, 0.86, 2.0, 1.14], [0, 0.86, 0.12, 1.14]] },
    { c: 'G', px: [0, 1], r: [[0.88, 1.86, 1.12, 2.0], [0.88, 0, 1.12, 0.14]] }, { c: 'G', px: [1, 1], r: [[1.88, 1.86, 2.0, 2.0], [0, 1.86, 0.12, 2.0], [1.88, 0, 2.0, 0.14], [0, 0, 0.12, 0.14]] }] },
  'rgbg': { name: 'RGBG PenTile (early AMOLED)', cw: 2, ch: 1, em: [
    { c: 'R', px: [0, 0], r: [[0.05, 0.08, 0.55, 0.92]] }, { c: 'G', px: [0, 0], r: [[0.66, 0.2, 0.92, 0.8]] },
    { c: 'B', px: [1, 0], r: [[1.05, 0.08, 1.55, 0.92]] }, { c: 'G', px: [1, 0], r: [[1.66, 0.2, 1.92, 0.8]] }] },
  'qdoled': { name: 'QD-OLED triangle (Samsung Display)', cw: 1, ch: 1, em: [
    { c: 'G', px: [0, 0], r: [[0.08, 0.06, 0.46, 0.44]] }, { c: 'R', px: [0, 0], r: [[0.54, 0.06, 0.92, 0.44]] }, { c: 'B', px: [0, 0], r: [[0.08, 0.54, 0.92, 0.94]] }] },
  'woled': { name: 'WRGB stripe (WOLED TV)', cw: 1, ch: 1, em: [
    { c: 'W', px: [0, 0], r: [[0.03, 0.08, 0.22, 0.9]] }, { c: 'R', px: [0, 0], r: [[0.27, 0.08, 0.46, 0.9]] }, { c: 'B', px: [0, 0], r: [[0.51, 0.08, 0.70, 0.9]] }, { c: 'G', px: [0, 0], r: [[0.75, 0.08, 0.94, 0.9]] }] },
};

/**
 * Spectra for a panel, white-balanced to D65 at peak luminance `nits` (cd/m², full-white, area-averaged).
 * Returns { R, G, B, W? } radiance spectra (W/(sr·m²·nm)) that each emitter emits when driven at 1.0,
 * *per unit of emitter area fraction* (i.e. already divided by the emitter fill factor of the layout).
 */
export function panelSpectra(techId, layoutId, nits) {
  const tech = PANEL_TECH[techId] || PANEL_TECH.oled;
  const lay = LAYOUTS[layoutId] || LAYOUTS['rgb-stripe'];
  const base = { R: sample(tech.R), G: sample(tech.G), B: sample(tech.B) };
  // emitter fill fraction per channel (area of emitters of that colour per cell area)
  const fill = { R: 0, G: 0, B: 0, W: 0 };
  for (const e of lay.em) for (const r of e.r) fill[e.c] += ((r[2] - r[0]) * (r[3] - r[1])) / (lay.cw * lay.ch);
  // Solve for channel scales giving D65 white at the requested luminance (area-averaged)
  const P = ['R', 'G', 'B'].map((c) => toXYZ(base[c].map((v) => v * fill[c])));
  const w = toXYZ(ILLUMINANTS.D65.spd);
  const target = w.map((v) => (v / w[1]) * (nits / KM));
  const M = [[P[0][0], P[1][0], P[2][0]], [P[0][1], P[1][1], P[2][1]], [P[0][2], P[1][2], P[2][2]]];
  let k = mat3mul(mat3inv(M), target);
  const out = {};
  ['R', 'G', 'B'].forEach((c, i) => { out[c] = base[c].map((v) => v * Math.max(0, k[i])); });
  if (lay.em.some((e) => e.c === 'W')) {
    const ws = sample(tech.W);
    const y = toXYZ(ws.map((v) => v * fill.W))[1];
    out.W = ws.map((v) => (v * (nits / KM)) / y);
  }
  return out;
}

// ------------------------------------------------------------------------------------------
// Area-exact rendering of a periodic emitter pattern with per-cell content.
// Each emitter contributes content(cell) * 1[rect] ; we integrate over each fine pixel's footprint.

/** 2D summed-area table (Float64) with one extra row/column of zeros */
export function buildSAT(data, w, h) {
  const W = w + 1;
  const s = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) { row += data[y * w + x]; s[(y + 1) * W + x + 1] = s[y * W + x + 1] + row; }
  }
  return { s, w, h, W };
}
/** sum of data over cells [i0, i1) x [j0, j1) (clamped) */
export function satSum(S, i0, i1, j0, j1) {
  if (i0 < 0) i0 = 0; if (j0 < 0) j0 = 0; if (i1 > S.w) i1 = S.w; if (j1 > S.h) j1 = S.h;
  if (i1 <= i0 || j1 <= j0) return 0;
  const s = S.s, W = S.W;
  return s[j1 * W + i1] - s[j0 * W + i1] - s[j1 * W + i0] + s[j0 * W + i0];
}

/**
 * Per-axis overlap description of interval [X0, X1] (in cell units, i.e. x / cellWidth) with a
 * periodic interval [a0, a1) inside each unit cell (a0, a1 in 0..1).
 * Returns {i0, i1, p0, p1, full} where cells i0..i1 overlap; p0/p1 are overlaps in cells i0 and i1
 * (if i0 === i1, p0 is the single overlap), full = a1 - a0.
 */
function axisOverlap(X0, X1, a0, a1, out) {
  const full = a1 - a0;
  const i0 = Math.floor(X0), i1 = Math.floor(X1 - 1e-12);
  const ov = (i, lo, hi) => Math.max(0, Math.min(hi, i + a1) - Math.max(lo, i + a0));
  out.i0 = i0; out.i1 = i1; out.full = full;
  if (i0 === i1) { out.p0 = ov(i0, X0, X1); out.p1 = 0; }
  else { out.p0 = ov(i0, X0, X1); out.p1 = ov(i1, X0, X1); }
  return out;
}

/** Integral of content*rect over footprint, given axis overlaps ox, oy and the content SAT */
function rectIntegral(S, ox, oy) {
  const { i0, i1, p0: px0, p1: px1, full: fx } = ox;
  const { i0: j0, i1: j1, p0: py0, p1: py1, full: fy } = oy;
  if (i0 === i1 && j0 === j1) return px0 * py0 * satSum(S, i0, i0 + 1, j0, j0 + 1);
  // row combination helper: Σ_i wx_i C(i, j) for a single row j
  const rowW = (j) => {
    if (i0 === i1) return px0 * satSum(S, i0, i0 + 1, j, j + 1);
    return px0 * satSum(S, i0, i0 + 1, j, j + 1) + px1 * satSum(S, i1, i1 + 1, j, j + 1) + fx * satSum(S, i0 + 1, i1, j, j + 1);
  };
  if (j0 === j1) return py0 * rowW(j0);
  let sum = py0 * rowW(j0) + py1 * rowW(j1);
  if (j1 > j0 + 1) {
    // interior rows: Σ_j fy * Σ_i wx_i C
    if (i0 === i1) sum += fy * px0 * satSum(S, i0, i0 + 1, j0 + 1, j1);
    else sum += fy * (px0 * satSum(S, i0, i0 + 1, j0 + 1, j1) + px1 * satSum(S, i1, i1 + 1, j0 + 1, j1) + fx * satSum(S, i0 + 1, i1, j0 + 1, j1));
  }
  return sum;
}

/**
 * Render a display into component buffers.
 * disp: { wPx, hPx (display resolution), pitch (mm per display pixel), layout, content: Float32Array(wPx*hPx*3) linear drive 0..1,
 *         X0, Y0 (world mm of display's top-left corner, Y up), compIndex: {R,G,B,W -> component buffer index}, flickerRow: fn(row)->factor }
 * target: { N, x0, y0, q, k, d, comps: [Float32Array], alpha: Float32Array, rows: [j0, j1], cols: [i0, i1] }
 */
export function renderDisplay(disp, target) {
  const lay = LAYOUTS[disp.layout] || LAYOUTS['rgb-stripe'];
  const cellW = lay.cw * disp.pitch, cellH = lay.ch * disp.pitch; // mm
  const nCx = Math.ceil(disp.wPx / lay.cw), nCy = Math.ceil(disp.hPx / lay.ch);
  const { N, x0, y0, q, k, d } = target;
  const sc = d / k; // world mm per sensor mm
  // visible cell range (cell units) to limit the work
  const [ci0, ci1] = target.cols, [cj0, cj1] = target.rows;
  const wx0 = (x0 + ci0 * q) * sc - disp.X0, wx1 = (x0 + ci1 * q) * sc - disp.X0;
  const wyTop = disp.Y0 - (y0 - cj0 * q) * sc, wyBot = disp.Y0 - (y0 - cj1 * q) * sc;
  const cxa = Math.max(0, Math.floor(wx0 / cellW) - 1), cxb = Math.min(nCx, Math.ceil(wx1 / cellW) + 1);
  const cya = Math.max(0, Math.floor(wyTop / cellH) - 1), cyb = Math.min(nCy, Math.ceil(wyBot / cellH) + 1);
  if (cxb <= cxa || cyb <= cya) return;
  const vw = cxb - cxa, vh = cyb - cya;
  // emitter content SATs over the visible cells
  const hasW = lay.em.some((q2) => q2.c === 'W');
  const ems = lay.em.map((e) => {
    const data = new Float64Array(vw * vh);
    const ch = e.c === 'R' ? 0 : e.c === 'G' ? 1 : e.c === 'B' ? 2 : 3;
    for (let cy = 0; cy < vh; cy++) for (let cx = 0; cx < vw; cx++) {
      const px = (cxa + cx) * lay.cw + e.px[0], py = (cya + cy) * lay.ch + e.px[1];
      if (px >= disp.wPx || py >= disp.hPx) continue;
      // content may be stored at a lower resolution than the panel (cw x ch): nearest content pixel
      const o = disp.cw ? ((Math.floor((py * disp.ch) / disp.hPx) * disp.cw + Math.floor((px * disp.cw) / disp.wPx)) * 3) : (py * disp.wPx + px) * 3;
      let v;
      if (ch < 3) v = disp.content[o + ch];
      else v = Math.min(disp.content[o], disp.content[o + 1], disp.content[o + 2]);
      if (hasW && ch < 3) v = v - Math.min(disp.content[o], disp.content[o + 1], disp.content[o + 2]); // WRGB: white part goes to W
      data[cy * vw + cx] = Math.max(0, v);
    }
    return { e, sat: buildSAT(data, vw, vh), comp: target.comps[disp.compIndex[e.c]] };
  });
  const ox = {}, oy = {};
  const pixArea = q * sc * q * sc; // world mm² per fine pixel
  // Rotation: not supported in the exact path (handled by caller with supersampling)
  for (let j = cj0; j < cj1; j++) {
    const Yt = disp.Y0 - (y0 - j * q) * sc, Yb = disp.Y0 - (y0 - (j + 1) * q) * sc; // distance down from display top
    if (Yb <= 0 || Yt >= disp.hPx * disp.pitch) continue;
    const fl = disp.flickerRow ? disp.flickerRow(j) : 1;
    const rowOff = j * N;
    for (let i = ci0; i < ci1; i++) {
      const Xl = (x0 + i * q) * sc - disp.X0, Xr = (x0 + (i + 1) * q) * sc - disp.X0;
      if (Xr <= 0 || Xl >= disp.wPx * disp.pitch) continue;
      // coverage of the panel itself (for occlusion alpha)
      const cov = (Math.min(Xr, disp.wPx * disp.pitch) - Math.max(Xl, 0)) * (Math.min(Yb, disp.hPx * disp.pitch) - Math.max(Yt, 0)) / pixArea;
      const idx = rowOff + i;
      if (target.alpha) target.alpha[idx] = Math.min(1, target.alpha[idx] + cov);
      for (const em of ems) {
        let s = 0;
        for (const r of em.e.r) {
          // rectangle in cell-local units -> fraction of the cell
          const a0 = r[0] / lay.cw, a1 = r[2] / lay.cw, b0 = r[1] / lay.ch, b1 = r[3] / lay.ch;
          axisOverlap(Xl / cellW - cxa, Xr / cellW - cxa, a0, a1, ox);
          axisOverlap(Yt / cellH - cya, Yb / cellH - cya, b0, b1, oy);
          s += rectIntegral(em.sat, ox, oy);
        }
        // s is in (cell-units²) * content ; convert to average over the footprint
        em.comp[idx] += (fl * s * cellW * cellH) / pixArea;
      }
    }
  }
}

/** Emitter area fraction per channel for a layout (to convert per-emitter radiance to average) */
export function layoutFill(layoutId) {
  const lay = LAYOUTS[layoutId];
  const fill = { R: 0, G: 0, B: 0, W: 0 };
  for (const e of lay.em) for (const r of e.r) fill[e.c] += ((r[2] - r[0]) * (r[3] - r[1])) / (lay.cw * lay.ch);
  return fill;
}
