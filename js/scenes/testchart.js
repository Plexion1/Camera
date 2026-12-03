// Camera Lab test chart: an ISO 12233-style resolution chart combined with a colour checker and a grey scale.
// One layout (millimetres, origin at the chart centre, x right, y up) drives three things:
//   • a canvas drawing (2D scenes, and the paper base of the 3D chart),
//   • the 3D chart, whose measurable parts are separate surfaces with exact geometry and measured spectra,
//   • the chart analysis (js/ui/chartlab.js), which reads the same regions back out of the photo.
import { draw } from './kit.js';
import { CC_REFL, CC_NAMES, ccReflectance } from '../engine/data/colorchecker.js';
import { LAMBDA, XBAR, YBAR, ZBAR, d65, XYZ_TO_SRGB, srgbEncode, mat3mul } from '../engine/spectra.js';

export const CHART_W = 960, CHART_H = 640;
/** paper reflectances (spectrally flat): ISO 12233:2017 e-SFR edges are 4:1 contrast */
export const REFL = { bg: 0.3, white: 0.86, black: 0.035, edgeLight: 0.72, edgeDark: 0.18 };
const EDGE_ANGLE = 5; // degrees: the slant that lets a pixel grid sample the edge at sub-pixel offsets
/** 20-step reflection grey scale, 0.1 density per step (like a Kodak Q-13/Q-14 grey scale) */
export const GREYS = Array.from({ length: 20 }, (_, i) => 0.9 * 10 ** (-0.1 * i));

const tiles = [[0, 0, 'centre'], [-405, 245, 'top left'], [405, 245, 'top right'], [-405, -245, 'bottom left'], [405, -245, 'bottom right']]
  .map(([cx, cy, name]) => ({ cx, cy, s: 100, inner: 56, angle: EDGE_ANGLE, name }));
const stars = [
  { cx: 310, cy: 40, R: 110, n: 72 }, { cx: 0, cy: 165, R: 85, n: 60 },
  { cx: -105, cy: 0, R: 40, n: 36 }, { cx: 105, cy: 0, R: 40, n: 36 },
  { cx: -290, cy: 245, R: 45, n: 36 }, { cx: 290, cy: 245, R: 45, n: 36 }, { cx: -290, cy: -245, R: 45, n: 36 }, { cx: 290, cy: -245, R: 45, n: 36 },
];
const CCP = 40, CCG = 6, CCX = -310, CCY = 66;
const patches = CC_REFL.map((_, i) => {
  const c = i % 6, r = Math.floor(i / 6);
  return { i, name: CC_NAMES[i], cx: CCX - 2.5 * (CCP + CCG) + c * (CCP + CCG), cy: CCY + 1.5 * (CCP + CCG) - r * (CCP + CCG), w: CCP, h: CCP };
});
const greys = GREYS.map((R, i) => ({ i, R, cx: -445 + 13.5 + 27 * (i % 10), cy: i < 10 ? -50 : -80, w: 27, h: 30 }));
// frequency sweeps: 'chirp' = vertical bars whose period shrinks left to right (horizontal detail);
// 'fan' = near-horizontal lines converging to the right (vertical detail). Periods in mm on the chart.
const sweeps = [
  { kind: 'chirp', cx: -310, cy: -117, w: 270, h: 26, p0: 2.4, p1: 0.4 },
  { kind: 'fan', cx: -310, cy: -153, w: 270, h: 26, p0: 2.4, p1: 0.4 },
  { kind: 'chirp', cx: 310, cy: -105, w: 260, h: 26, p0: 0.6, p1: 0.1 },
  { kind: 'fan', cx: 310, cy: -141, w: 260, h: 26, p0: 0.6, p1: 0.1 },
];
const textPanel = { cx: 0, cy: -130, w: 300, h: 120 };
const fiducials = [[-468, 308], [468, 308], [-468, -308], [468, -308]];
export const LAYOUT = { W: CHART_W, H: CHART_H, tiles, stars, patches, greys, sweeps, textPanel, fiducials, cc: { cx: CCX, cy: CCY, w: 6 * (CCP + CCG) - CCG, h: 4 * (CCP + CCG) - CCG } };

/** the dark square's corners / edges of a slanted-edge tile, in chart mm */
export function tileGeometry(t) {
  const a = (t.angle * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), h = t.inner / 2;
  const R = (x, y) => [t.cx + c * x - s * y, t.cy + s * x + c * y];
  return {
    corners: [R(-h, h), R(h, h), R(h, -h), R(-h, -h)], // TL, TR, BR, BL
    // each edge: midpoint, unit vector along it, unit normal pointing out of the dark square
    edges: [
      { side: 'left', mid: R(-h, 0), along: [-s, c], out: [-c, -s], vertical: true },
      { side: 'right', mid: R(h, 0), along: [-s, c], out: [c, s], vertical: true },
      { side: 'top', mid: R(0, h), along: [c, s], out: [-s, c], vertical: false },
      { side: 'bottom', mid: R(0, -h), along: [c, s], out: [s, -c], vertical: false },
    ],
  };
}

// ------------------------------------------------------------------------------------------ pattern maths
/** cycles of a geometric sweep from period p0 at -L/2 to p1 at +L/2, at position a */
function sweepCycles(a, L, p0, p1) {
  const r = p1 / p0, t = Math.max(0, Math.min(1, a / L + 0.5));
  return ((L / p0) * (1 - Math.pow(r, -t))) / Math.log(r);
}
/** the fan is a sector of a far-off Siemens star: apex beyond the fine end, spoke count giving p1 there */
export function fanParams(sw) {
  const d1 = sw.w / (sw.p0 / sw.p1 - 1);
  return { cx: sw.w / 2 + d1, cy: 0, n: (2 * Math.PI * d1) / sw.p1 };
}
const frac = (x0, x1, p, a, b) => {
  const G = (x) => { const n = Math.floor(x / p); return n * (b - a) + Math.min(b - a, Math.max(0, x - n * p - a)); };
  return x1 - x0 < 1e-12 ? 0 : (G(x1) - G(x0)) / (x1 - x0);
};

// ------------------------------------------------------------------------------------------ colour of the patches
/** sRGB (8-bit) of each ColorChecker patch seen under D65 (for the 2D chart drawing) */
export const CC_SRGB = (() => {
  let Yw = 0;
  for (let i = 0; i < LAMBDA.length; i++) Yw += d65(LAMBDA[i]) * YBAR[i];
  return CC_REFL.map((_, p) => {
    let X = 0, Y = 0, Z = 0;
    for (let i = 0; i < LAMBDA.length; i++) { const v = d65(LAMBDA[i]) * ccReflectance(p, LAMBDA[i]); X += v * XBAR[i]; Y += v * YBAR[i]; Z += v * ZBAR[i]; }
    return mat3mul(XYZ_TO_SRGB, [X / Yw, Y / Yw, Z / Yw]).map((v) => Math.round(255 * srgbEncode(Math.max(0, Math.min(1, v)))));
  });
})();
const grey8 = (R) => Math.round(255 * srgbEncode(R));
const greyCss = (R) => { const v = grey8(R); return `rgb(${v},${v},${v})`; };

// ------------------------------------------------------------------------------------------ drawing
/** draw the whole chart into a canvas context of w × h pixels */
function drawChart(g, w, h) {
  const k = w / CHART_W;
  const X = (x) => (x + CHART_W / 2) * k, Y = (y) => (CHART_H / 2 - y) * k;
  g.fillStyle = greyCss(REFL.bg); g.fillRect(0, 0, w, h);
  g.fillStyle = greyCss(REFL.black);
  const bw = 4 * k; g.fillRect(0, 0, w, bw); g.fillRect(0, h - bw, w, bw); g.fillRect(0, 0, bw, h); g.fillRect(w - bw, 0, bw, h);
  for (const [x, y] of fiducials) {
    g.fillStyle = greyCss(REFL.white); g.beginPath(); g.arc(X(x), Y(y), 7 * k, 0, 7); g.fill();
    g.fillStyle = greyCss(REFL.black); g.beginPath(); g.arc(X(x), Y(y), 4 * k, 0, 7); g.fill();
  }
  // slanted-edge tiles
  for (const t of tiles) {
    g.fillStyle = greyCss(REFL.edgeLight); g.fillRect(X(t.cx - t.s / 2), Y(t.cy + t.s / 2), t.s * k, t.s * k);
    g.save(); g.translate(X(t.cx), Y(t.cy)); g.rotate((-t.angle * Math.PI) / 180);
    g.fillStyle = greyCss(REFL.edgeDark); g.fillRect((-t.inner / 2) * k, (-t.inner / 2) * k, t.inner * k, t.inner * k); g.restore();
  }
  // Siemens stars
  for (const s of stars) {
    g.fillStyle = greyCss(REFL.white); g.beginPath(); g.arc(X(s.cx), Y(s.cy), s.R * k, 0, 7); g.fill();
    g.fillStyle = greyCss(REFL.black);
    for (let i = 0; i < s.n; i++) {
      const a0 = (2 * Math.PI * i) / s.n, a1 = (2 * Math.PI * (i + 0.5)) / s.n;
      g.beginPath(); g.moveTo(X(s.cx), Y(s.cy)); g.arc(X(s.cx), Y(s.cy), s.R * k, -a1, -a0); g.closePath(); g.fill();
    }
  }
  // colour checker on its black frame
  const cc = LAYOUT.cc;
  g.fillStyle = 'rgb(28,28,28)'; g.fillRect(X(cc.cx - cc.w / 2 - 8), Y(cc.cy + cc.h / 2 + 8), (cc.w + 16) * k, (cc.h + 16) * k);
  for (const p of patches) { g.fillStyle = `rgb(${CC_SRGB[p.i].join(',')})`; g.fillRect(X(p.cx - p.w / 2), Y(p.cy + p.h / 2), p.w * k, p.h * k); }
  for (const q of greys) { g.fillStyle = greyCss(q.R); g.fillRect(X(q.cx - q.w / 2), Y(q.cy + q.h / 2), q.w * k + 0.5, q.h * k + 0.5); }
  // sweeps, drawn per pixel with box-filtered coverage
  for (const sw of sweeps) {
    const x0 = Math.round(X(sw.cx - sw.w / 2)), y0 = Math.round(Y(sw.cy + sw.h / 2)), pw = Math.round(sw.w * k), ph = Math.round(sw.h * k);
    const img = g.getImageData(x0, y0, pw, ph);
    const fp = sw.kind === 'fan' ? fanParams(sw) : null;
    for (let j = 0; j < ph; j++) for (let i = 0; i < pw; i++) {
      const a = (i + 0.5) / k - sw.w / 2, b = sw.h / 2 - (j + 0.5) / k;
      let f;
      if (sw.kind === 'chirp') f = frac(sweepCycles(a - 0.5 / k, sw.w, sw.p0, sw.p1), sweepCycles(a + 0.5 / k, sw.w, sw.p0, sw.p1), 1, 0, 0.5);
      else { const x = a - fp.cx, y = b - fp.cy, r = Math.hypot(x, y), per = (2 * Math.PI) / fp.n, th = Math.atan2(y, x), hw = 0.5 / k / r; f = frac(th - hw, th + hw, per, 0, per / 2); }
      const v = grey8(REFL.white * (1 - f) + REFL.black * f), o = (j * pw + i) * 4;
      img.data[o] = img.data[o + 1] = img.data[o + 2] = v; img.data[o + 3] = 255;
    }
    g.putImageData(img, x0, y0);
    g.fillStyle = greyCss(REFL.black); g.font = `${4.5 * k}px sans-serif`; g.textBaseline = 'middle';
    g.textAlign = 'right'; g.fillText(`${sw.p0} mm`, X(sw.cx - sw.w / 2) - 3 * k, Y(sw.cy));
    g.textAlign = 'left'; g.fillText(`${sw.p1}`, X(sw.cx + sw.w / 2) + 3 * k, Y(sw.cy));
  }
  drawFinePrint(g, X(textPanel.cx - textPanel.w / 2), Y(textPanel.cy + textPanel.h / 2), textPanel.w * k, textPanel.h * k);
  // labels
  g.fillStyle = greyCss(REFL.black); g.textBaseline = 'alphabetic'; g.textAlign = 'center';
  g.font = `bold ${13 * k}px sans-serif`; g.fillText('CAMERA LAB  ·  RESOLUTION & COLOUR TEST CHART', X(0), Y(278));
  g.font = `${6.5 * k}px sans-serif`;
  g.fillText('960 × 640 mm  ·  slanted edges 4:1 at 5°  ·  ColorChecker 24 (measured spectra)  ·  20-step grey scale, 0.1 D per step', X(0), Y(262));
  g.textAlign = 'left'; g.font = `${5 * k}px sans-serif`;
  g.fillText('1', X(-445), Y(-100)); g.textAlign = 'right'; g.fillText('20', X(-175), Y(-100));
  g.textAlign = 'center';
  for (const t of tiles) g.fillText(t.name, X(t.cx), Y(t.cy - t.s / 2 - 7));
}
function drawFinePrint(g, x, y, w, h) {
  g.fillStyle = greyCss(REFL.white); g.fillRect(x, y, w, h);
  const mm = w / textPanel.w;
  g.fillStyle = greyCss(REFL.black); g.textAlign = 'left'; g.textBaseline = 'alphabetic';
  let yy = y + 4 * mm;
  const lines = [
    [7, 'bold', 'Fine print'], [4.5, '', 'The quick brown fox jumps over the lazy dog. 0123456789'],
    [3.2, '', 'Pack my box with five dozen liquor jugs. ABCDEFGHIJKLMNOPQRSTUVWXYZ'],
    [2.4, '', 'Sharpness, demosaicing errors, noise reduction smearing and moiré all show up in small text.'],
    [1.8, '', 'This line is 1.8 mm tall. A good lens on a dense sensor still reads it with the chart filling the frame.'],
    [1.35, '', 'This line is 1.35 mm tall: at this size most phones, and every camera with an anti-aliasing filter, begin to blur it into grey.'],
    [1.0, '', 'This line is 1.0 mm tall: only very sharp lenses on high-resolution sensors can read it when the whole chart is in the picture.'],
    [0.75, '', 'This line is 0.75 mm tall. Move the camera closer or zoom in and it becomes easy; from far away it is a grey band, as it should be.'],
  ];
  for (const [size, wt, txt] of lines) {
    yy += size * mm * 1.55;
    g.font = `${wt} ${size * mm}px serif`.trim();
    g.fillText(txt, x + 5 * mm, yy, w - 10 * mm);
  }
  // a block of high-contrast line pairs under the text
  const by = yy + 6 * mm;
  let bx = x + 5 * mm;
  for (const p of [2, 1.5, 1.2, 1, 0.8, 0.6, 0.5, 0.4, 0.3, 0.25]) {
    for (let i = 0; i < 5; i++) g.fillRect(bx + i * p * mm, by, (p / 2) * mm, 14 * mm);
    for (let i = 0; i < 5; i++) g.fillRect(bx, by + 16 * mm + i * p * mm, 5 * p * mm, (p / 2) * mm);
    bx += 5 * p * mm + 4 * mm;
  }
}

const cache = new Map();
/** the chart as an RGBA texture of the given width (cached) */
export function testChartTexture(w = 2400) {
  if (!cache.has(w)) cache.set(w, draw(w, Math.round((w * CHART_H) / CHART_W), (g, W, H) => drawChart(g, W, H)));
  return cache.get(w);
}
function finePrintTexture(w) {
  const key = `fp${w}`;
  if (!cache.has(key)) cache.set(key, draw(w, Math.round((w * textPanel.h) / textPanel.w), (g, W, H) => drawFinePrint(g, 0, 0, W, H)));
  return cache.get(key);
}

// ------------------------------------------------------------------------------------------ 3D chart
/**
 * Build the chart into a Scene3D, standing at `center` and facing -Z (toward a camera looking +Z).
 * Paper is matte. Every measured part is its own surface with an exact outline and a measured or flat spectrum,
 * laid 0.05 mm proud of the base print so it hides the drawn version.
 */
export function addTestChart(S, center, opts = {}) {
  const [cx, cy, cz] = center;
  const P = (x, y, dz = 0) => [cx + x, cy + y, cz - dz];
  const ov = { noShadow: true };
  const base = S.mat({ albedo: [1, 1, 1], tex: S.tex(testChartTexture(opts.baseRes || 1440)) });
  S.quad(P(0, 0), [CHART_W, CHART_H], base);
  // slanted-edge tiles: a light square with a dark rotated square, as one analytic pattern
  const tileMat = S.mat({ reflectance: REFL.edgeLight, reflectance2: REFL.edgeDark, pattern: { type: 'rect', angle: (EDGE_ANGLE * Math.PI) / 180, w: tiles[0].inner, h: tiles[0].inner } });
  for (const t of tiles) S.quad(P(t.cx, t.cy, 0.05), [t.s, t.s], tileMat, null, ov);
  // Siemens stars
  const starMats = new Map();
  for (const s of stars) {
    if (!starMats.has(s.n)) starMats.set(s.n, S.mat({ reflectance: REFL.white, reflectance2: REFL.black, pattern: { type: 'star', n: s.n } }));
    S.disk(P(s.cx, s.cy, 0.05), s.R, starMats.get(s.n), null, ov);
  }
  // colour checker patches with their measured spectra, and the grey scale
  for (const p of patches) S.quad(P(p.cx, p.cy, 0.05), [p.w, p.h], S.mat({ reflectance: (l) => ccReflectance(p.i, l) }), null, ov);
  for (const q of greys) S.quad(P(q.cx, q.cy, 0.05), [q.w, q.h], S.mat({ reflectance: q.R }), null, ov);
  for (const sw of sweeps) {
    const pattern = sw.kind === 'chirp' ? { type: 'chirp', L: sw.w, p0: sw.p0, p1: sw.p1 } : { type: 'star', ...fanParams(sw) };
    S.quad(P(sw.cx, sw.cy, 0.05), [sw.w, sw.h], S.mat({ reflectance: REFL.white, reflectance2: REFL.black, pattern }), null, ov);
  }
  S.quad(P(textPanel.cx, textPanel.cy, 0.05), [textPanel.w, textPanel.h], S.mat({ albedo: [1, 1, 1], tex: S.tex(finePrintTexture(opts.textRes || 1800)) }), null, ov);
  return { center: [cx, cy, cz], right: [1, 0, 0], up: [0, 1, 0], W: CHART_W, H: CHART_H };
}

/** a stand-alone ColorChecker board (black frame, 24 patches with measured spectra), facing -Z */
export function addColorChecker(S, pos, width) {
  const k = width / (6 * (CCP + CCG) + CCG + 16);
  const H = (4 * (CCP + CCG) + CCG + 16) * k;
  S.quad(pos, [width, H], S.mat({ reflectance: 0.03 }));
  for (const p of patches) S.quad([pos[0] + (p.cx - CCX) * k, pos[1] + (p.cy - CCY) * k, pos[2] - 0.5], [p.w * k, p.h * k], S.mat({ reflectance: (l) => ccReflectance(p.i, l) }), null, { noShadow: true });
}
