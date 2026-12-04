// Natural and built materials with measured-style spectral reflectance, tileable procedural textures, and
// procedural trees, bushes, hedges and houses for the 3D scenes.
//
// Spectra: 380–800 nm in 20 nm steps, typical values from field/lab spectroscopy (LOPEX / USGS / ASTER-style
// libraries): green leaves reflect ~12% at 550 nm, ~4% in the red where chlorophyll absorbs, then jump to ~45% past
// 700 nm (the "red edge"), so how green foliage looks depends on each camera's IR-cut filter; leaves also transmit
// light (backlit leaves glow yellow-green). Textures only carry relative variation; the spectra carry the colour.
import { rng, draw, rotM, hex } from './kit3d.js';

const L0 = 380, DL = 20;
const tab = (v) => (nm) => { const x = (nm - L0) / DL, i = Math.max(0, Math.min(v.length - 2, Math.floor(x))), t = Math.max(0, Math.min(1, x - i)); return v[i] * (1 - t) + v[i + 1] * t; };
/* eslint-disable no-multi-spaces */
//                          380    400    420    440    460    480    500    520    540    560    580    600    620    640    660    680    700    720    740    760    780    800
export const SPEC = {
  leaf:       tab([0.045, 0.045, 0.046, 0.047, 0.048, 0.050, 0.060, 0.098, 0.135, 0.135, 0.108, 0.084, 0.073, 0.067, 0.056, 0.046, 0.120, 0.320, 0.450, 0.490, 0.500, 0.505]),
  leafT:      tab([0.005, 0.006, 0.007, 0.008, 0.009, 0.012, 0.022, 0.070, 0.115, 0.112, 0.082, 0.052, 0.042, 0.036, 0.022, 0.012, 0.085, 0.280, 0.420, 0.460, 0.470, 0.470]),
  leafLight:  tab([0.050, 0.050, 0.052, 0.054, 0.056, 0.060, 0.080, 0.140, 0.185, 0.185, 0.160, 0.125, 0.105, 0.095, 0.080, 0.060, 0.150, 0.360, 0.480, 0.510, 0.520, 0.520]),
  conifer:    tab([0.030, 0.030, 0.031, 0.032, 0.033, 0.034, 0.040, 0.060, 0.080, 0.082, 0.068, 0.054, 0.048, 0.045, 0.039, 0.033, 0.080, 0.210, 0.300, 0.330, 0.340, 0.345]),
  grass:      tab([0.035, 0.035, 0.036, 0.037, 0.038, 0.040, 0.050, 0.082, 0.110, 0.112, 0.094, 0.077, 0.069, 0.064, 0.055, 0.045, 0.105, 0.270, 0.380, 0.420, 0.430, 0.435]),
  dryGrass:   tab([0.070, 0.080, 0.090, 0.100, 0.110, 0.125, 0.140, 0.165, 0.190, 0.210, 0.235, 0.255, 0.275, 0.290, 0.300, 0.310, 0.330, 0.360, 0.390, 0.410, 0.420, 0.425]),
  bark:       tab([0.050, 0.055, 0.060, 0.065, 0.070, 0.075, 0.080, 0.088, 0.097, 0.106, 0.116, 0.126, 0.136, 0.146, 0.156, 0.168, 0.185, 0.205, 0.225, 0.240, 0.250, 0.258]),
  birch:      tab([0.300, 0.400, 0.460, 0.500, 0.520, 0.540, 0.550, 0.560, 0.570, 0.580, 0.585, 0.590, 0.595, 0.600, 0.605, 0.610, 0.620, 0.630, 0.640, 0.650, 0.655, 0.660]),
  soil:       tab([0.060, 0.070, 0.080, 0.090, 0.100, 0.110, 0.122, 0.135, 0.150, 0.165, 0.180, 0.195, 0.208, 0.220, 0.230, 0.240, 0.250, 0.260, 0.268, 0.275, 0.282, 0.288]),
  gravel:     tab([0.150, 0.170, 0.190, 0.205, 0.220, 0.235, 0.250, 0.265, 0.280, 0.292, 0.305, 0.315, 0.325, 0.333, 0.340, 0.346, 0.352, 0.358, 0.364, 0.368, 0.372, 0.375]),
  asphalt:    tab([0.050, 0.055, 0.058, 0.060, 0.062, 0.064, 0.066, 0.068, 0.070, 0.072, 0.074, 0.076, 0.078, 0.080, 0.082, 0.084, 0.086, 0.088, 0.090, 0.092, 0.094, 0.096]),
  concrete:   tab([0.200, 0.230, 0.250, 0.265, 0.275, 0.285, 0.293, 0.300, 0.306, 0.311, 0.316, 0.320, 0.324, 0.328, 0.331, 0.334, 0.337, 0.340, 0.343, 0.346, 0.348, 0.350]),
  brick:      tab([0.060, 0.065, 0.070, 0.074, 0.078, 0.082, 0.088, 0.095, 0.105, 0.125, 0.170, 0.225, 0.270, 0.300, 0.320, 0.335, 0.350, 0.362, 0.372, 0.380, 0.386, 0.390]),
  terracotta: tab([0.060, 0.062, 0.066, 0.070, 0.074, 0.080, 0.088, 0.100, 0.120, 0.160, 0.230, 0.300, 0.350, 0.380, 0.400, 0.410, 0.420, 0.430, 0.440, 0.450, 0.455, 0.460]),
  slate:      tab([0.070, 0.072, 0.074, 0.076, 0.078, 0.079, 0.080, 0.081, 0.082, 0.083, 0.084, 0.085, 0.086, 0.087, 0.088, 0.089, 0.090, 0.091, 0.092, 0.093, 0.094, 0.095]),
  // titanium-white paint: rutile absorbs below ~410 nm
  whitePaint: tab([0.080, 0.180, 0.620, 0.820, 0.860, 0.870, 0.875, 0.878, 0.880, 0.880, 0.880, 0.880, 0.878, 0.876, 0.874, 0.872, 0.870, 0.868, 0.866, 0.864, 0.862, 0.860]),
  // human skin (light-medium): melanin slope in the blue, haemoglobin "W" at 540/575 nm, high in the red
  skin:       tab([0.110, 0.125, 0.145, 0.165, 0.185, 0.205, 0.225, 0.235, 0.225, 0.225, 0.255, 0.380, 0.470, 0.505, 0.525, 0.545, 0.560, 0.575, 0.585, 0.595, 0.600, 0.605]),
  skinDark:   tab([0.040, 0.045, 0.050, 0.056, 0.063, 0.070, 0.078, 0.085, 0.086, 0.090, 0.105, 0.150, 0.195, 0.220, 0.240, 0.258, 0.275, 0.292, 0.308, 0.322, 0.335, 0.345]),
  lips:       tab([0.080, 0.085, 0.090, 0.095, 0.100, 0.105, 0.110, 0.110, 0.100, 0.100, 0.130, 0.260, 0.360, 0.400, 0.420, 0.440, 0.455, 0.470, 0.480, 0.490, 0.495, 0.500]),
  stone:      tab([0.120, 0.135, 0.150, 0.162, 0.172, 0.180, 0.188, 0.195, 0.202, 0.208, 0.214, 0.220, 0.225, 0.230, 0.234, 0.238, 0.242, 0.246, 0.250, 0.253, 0.256, 0.258]),
};
/* eslint-enable no-multi-spaces */

// ------------------------------------------------------------------------------------------ texture helpers
const enc = (v) => Math.round(255 * Math.pow(Math.max(0, Math.min(1, v)), 1 / 2.2));
/** tileable value-noise fBm on an n×n grid (values ~0..1) */
export function fbm(n, seed, oct = [[4, 1], [8, 0.5], [16, 0.25], [32, 0.125]]) {
  const R = rng(seed), out = new Float32Array(n * n);
  for (const [f, a] of oct) {
    const L = new Float32Array(f * f).map(() => R());
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const u = (x / n) * f, v = (y / n) * f, i0 = Math.floor(u), j0 = Math.floor(v);
      let tx = u - i0, ty = v - j0; tx = tx * tx * (3 - 2 * tx); ty = ty * ty * (3 - 2 * ty);
      const i1 = (i0 + 1) % f, j1 = (j0 + 1) % f;
      out[y * n + x] += a * (L[j0 * f + i0] * (1 - tx) * (1 - ty) + L[j0 * f + i1] * tx * (1 - ty) + L[j1 * f + i0] * (1 - tx) * ty + L[j1 * f + i1] * tx * ty);
    }
  }
  let lo = Infinity, hi = -Infinity; for (const v of out) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  for (let i = 0; i < out.length; i++) out[i] = (out[i] - lo) / (hi - lo || 1);
  return out;
}
/** RGBA texture from a per-pixel function returning linear [r,g,b] (and optional alpha) multipliers */
export function pixTex(w, h, fn) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = fn(x, y), o = (y * w + x) * 4;
    data[o] = enc(c[0]); data[o + 1] = enc(c[1]); data[o + 2] = enc(c[2]); data[o + 3] = c.length > 3 ? Math.round(255 * c[3]) : 255;
  }
  return { w, h, data };
}
/** draw fn at (x, y) and at its wrapped copies, so the texture tiles seamlessly */
function wrapped(w, h, x, y, r, fn) {
  for (const ox of [-w, 0, w]) for (const oy of [-h, 0, h]) {
    const X = x + ox, Y = y + oy;
    if (X + r < 0 || X - r > w || Y + r < 0 || Y - r > h) continue;
    fn(X, Y);
  }
}
const css = (v, a = 1) => `rgba(${enc(v[0])},${enc(v[1])},${enc(v[2])},${a})`;

/** leaves on a transparent background (relative brightness/hue variation; ~cover of the area is leaf) */
export function leafTex(seed = 1, opts = {}) {
  const w = opts.size || 512, h = w, R = rng(seed);
  // ~2400 leaves of ~120 px² on 512² cover ~65% of the tile (1 − e^(−area/tile))
  const n = opts.count || 2400, s = opts.leaf || 22, needle = !!opts.needle;
  return draw(w, h, (c) => {
    c.clearRect(0, 0, w, h);
    for (let k = 0; k < n; k++) {
      const x = R() * w, y = R() * h, a = R() * Math.PI * 2, L = s * (0.7 + R() * 0.6);
      const v = 0.55 + R() * 0.45, hue = (R() - 0.5) * 0.25;
      const col = [v * (1 + hue), v, v * (1 - hue * 1.2)];
      wrapped(w, h, x, y, L, (X, Y) => {
        c.save(); c.translate(X, Y); c.rotate(a);
        if (needle) {
          // a twig with needles
          c.strokeStyle = css(col.map((q) => q * 0.8)); c.lineWidth = 1.2; c.beginPath(); c.moveTo(-L, 0); c.lineTo(L, 0); c.stroke();
          c.strokeStyle = css(col); c.lineWidth = 1;
          for (let t = -L; t < L; t += 2.5) { c.beginPath(); c.moveTo(t, 0); c.lineTo(t + 3, L * 0.32); c.moveTo(t, 0); c.lineTo(t + 3, -L * 0.32); c.stroke(); }
        } else {
          // a leaf: two arcs, a darker midrib
          c.fillStyle = css(col);
          c.beginPath(); c.moveTo(-L / 2, 0); c.quadraticCurveTo(0, -L * 0.36, L / 2, 0); c.quadraticCurveTo(0, L * 0.36, -L / 2, 0); c.fill();
          c.strokeStyle = css(col.map((q) => q * 0.75), 0.7); c.lineWidth = 0.8; c.beginPath(); c.moveTo(-L / 2, 0); c.lineTo(L / 2, 0); c.stroke();
        }
        c.restore();
      });
    }
  });
}
/**
 * A spray of leaves on twigs (cut-out card): a few twigs from the bottom centre, leaves along them and in an
 * irregular blob; the rest is transparent. Roughly half the card is leaf.
 */
export function sprayTex(seed = 1, opts = {}) {
  const w = opts.size || 512, R = rng(seed), needle = !!opts.needle;
  return draw(w, w, (c) => {
    c.clearRect(0, 0, w, w);
    const leaf = (X, Y, a, L, col) => {
      c.save(); c.translate(X, Y); c.rotate(a);
      if (needle) {
        c.strokeStyle = css(col); c.lineWidth = 1.3;
        for (let t = -L; t < L; t += 3) { c.beginPath(); c.moveTo(t, 0); c.lineTo(t + 5, L * 0.45); c.moveTo(t, 0); c.lineTo(t + 5, -L * 0.45); c.stroke(); }
      } else {
        c.fillStyle = css(col);
        c.beginPath(); c.moveTo(0, 0); c.quadraticCurveTo(L * 0.5, -L * 0.36, L, 0); c.quadraticCurveTo(L * 0.5, L * 0.36, 0, 0); c.fill();
        c.strokeStyle = css(col.map((q) => q * 0.72), 0.6); c.lineWidth = 0.8; c.beginPath(); c.moveTo(0, 0); c.lineTo(L, 0); c.stroke();
      }
      c.restore();
    };
    const tw = 3 + Math.floor(R() * 3);
    for (let t = 0; t < tw; t++) {
      // a twig: a slightly curved line from near the bottom centre outward
      const a0 = -Math.PI / 2 + (R() - 0.5) * 2.2, len = w * (0.32 + R() * 0.16);
      let x = w / 2 + (R() - 0.5) * w * 0.1, y = w * 0.92, a = a0;
      c.strokeStyle = css([0.25, 0.2, 0.15]); c.lineWidth = needle ? 3 : 2.2;
      const pts = [];
      for (let k = 0; k < 24; k++) { const nx = x + Math.cos(a) * len / 24, ny = y + Math.sin(a) * len / 24; c.beginPath(); c.moveTo(x, y); c.lineTo(nx, ny); c.stroke(); x = nx; y = ny; a += (R() - 0.5) * 0.12; pts.push([x, y, a]); }
      const per = needle ? 3 : 2;
      pts.forEach(([px, py, pa], k) => {
        if (k < 4) return;
        for (let q = 0; q < per; q++) {
          const v = 0.5 + R() * 0.5, hue = (R() - 0.5) * 0.25, side = q % 2 ? 1 : -1;
          leaf(px, py, pa + side * (0.6 + R() * 0.5), (needle ? 26 : 30) * (0.7 + R() * 0.6), [v * (1 + hue), v, v * (1 - hue * 1.2)]);
        }
      });
    }
    // fill: loose leaves in an irregular blob around the twigs
    const blob = Array.from({ length: 7 }, () => [w / 2 + (R() - 0.5) * w * 0.4, w * 0.25 + R() * w * 0.45, w * (0.12 + R() * 0.1)]);
    for (let k = 0; k < (needle ? 600 : 1000); k++) {
      const b = blob[Math.floor(R() * blob.length)], a = R() * Math.PI * 2, d = Math.sqrt(R()) * b[2];
      const v = 0.45 + R() * 0.55, hue = (R() - 0.5) * 0.25;
      leaf(b[0] + Math.cos(a) * d, b[1] + Math.sin(a) * d, R() * Math.PI * 2, (needle ? 24 : 28) * (0.7 + R() * 0.6), [v * (1 + hue), v, v * (1 - hue * 1.2)]);
    }
  });
}
/** lawn: blades over darker gaps (shadowed blades and soil), plus clover-like specks */
export function grassTex(seed = 2, size = 512) {
  const w = size, h = size, R = rng(seed);
  return draw(w, h, (c) => {
    c.fillStyle = css([0.32, 0.30, 0.24]); c.fillRect(0, 0, w, h);
    for (let k = 0; k < 9000; k++) {
      const x = R() * w, y = R() * h, L = 5 + R() * 14, a = -Math.PI / 2 + (R() - 0.5) * 1.6;
      const v = 0.45 + R() * 0.55, hue = (R() - 0.4) * 0.3;
      c.strokeStyle = css([v * (1 + hue), v, v * (1 - hue)]); c.lineWidth = 0.8 + R() * 1.2;
      wrapped(w, h, x, y, L, (X, Y) => { c.beginPath(); c.moveTo(X, Y); c.quadraticCurveTo(X + Math.cos(a) * L * 0.5 + (R() - 0.5) * 3, Y + Math.sin(a) * L * 0.5, X + Math.cos(a) * L, Y + Math.sin(a) * L); c.stroke(); });
    }
  });
}
/** large-scale patchiness (multiplies another texture): darker/lusher and drier/yellower areas */
export function patchTex(seed = 3, opts = {}) {
  const n = opts.size || 256, f = fbm(n, seed), g = fbm(n, seed + 11, [[2, 1], [4, 0.6], [8, 0.3]]);
  const lo = opts.lo ?? 0.72, warm = opts.warm ?? 0.18;
  return pixTex(n, n, (x, y) => {
    const v = lo + (1 - lo) * f[y * n + x], d = Math.max(0, g[y * n + x] - 0.55) * 2 * warm;
    return [v * (1 + d * 0.4), v * (1 - d * 0.05), v * (1 - d * 0.9)];
  });
}
/** vertical furrowed bark */
export function barkTex(seed = 4, light = false) {
  const w = 256, h = 512, f = fbm(w, seed, [[8, 1], [16, 0.6], [32, 0.3], [64, 0.2]]), R = rng(seed);
  const cols = Array.from({ length: 24 }, () => R());
  return pixTex(w, h, (x, y) => {
    const u = x / w, fu = u * 24, i = Math.floor(fu), t = fu - i;
    const ridge = Math.pow(Math.sin(Math.PI * t), 0.6) * (0.75 + 0.25 * cols[i % 24]);
    const n = f[((y >> 1) % w) * w + x];
    if (light) { const mark = n > 0.72 && (y % 97) < 30 ? 0.12 : 1; const v = (0.85 + 0.15 * n) * mark; return [v, v, v * 0.98]; }
    const v = 0.35 + 0.55 * ridge * (0.7 + 0.3 * n);
    return [v, v * 0.97, v * 0.94];
  });
}
/** gravel / fine stones */
export function gravelTex(seed = 5, size = 512) {
  const w = size, R = rng(seed);
  return draw(w, w, (c) => {
    c.fillStyle = css([0.55, 0.53, 0.5]); c.fillRect(0, 0, w, w);
    for (let k = 0; k < 7000; k++) {
      const x = R() * w, y = R() * w, r = 1 + R() * 3.5, v = 0.45 + R() * 0.6, t = (R() - 0.5) * 0.15;
      c.fillStyle = css([v * (1 + t), v, v * (1 - t)]);
      wrapped(w, w, x, y, r, (X, Y) => { c.beginPath(); c.ellipse(X, Y, r, r * (0.6 + R() * 0.4), R() * 3, 0, 7); c.fill(); });
    }
  });
}
/** asphalt: aggregate speckle, a few cracks and patch repairs */
export function asphaltTex(seed = 6, size = 512) {
  const w = size, R = rng(seed), f = fbm(w, seed + 1, [[4, 1], [8, 0.5], [16, 0.3]]);
  const base = pixTex(w, w, (x, y) => { const v = 0.78 + 0.22 * f[y * w + x] + (R() - 0.5) * 0.35; return [v, v, v]; });
  return draw(w, w, (c) => {
    c.putImageData(new ImageData(new Uint8ClampedArray(base.data), w, w), 0, 0);
    for (let k = 0; k < 3; k++) { c.fillStyle = css([0.62, 0.62, 0.63], 0.6); const x = R() * w * 0.7, y = R() * w * 0.7; c.fillRect(x, y, 40 + R() * 90, 30 + R() * 70); }
    c.strokeStyle = css([0.35, 0.35, 0.35], 0.8); c.lineWidth = 1;
    for (let k = 0; k < 5; k++) { let x = R() * w, y = R() * w; c.beginPath(); c.moveTo(x, y); for (let s = 0; s < 12; s++) { x += (R() - 0.5) * 30; y += (R() - 0.3) * 25; c.lineTo(x, y); } c.stroke(); }
  });
}
/** paving slabs (sidewalk) */
export function pavingTex(seed = 7, n = 4) {
  const w = 512, R = rng(seed), f = fbm(w, seed, [[8, 1], [16, 0.5], [64, 0.3]]);
  const tone = Array.from({ length: n * n }, () => 0.85 + R() * 0.15);
  return pixTex(w, w, (x, y) => {
    const s = w / n, i = Math.floor(x / s), j = Math.floor(y / s), gx = x % s, gy = y % s;
    if (gx < 3 || gy < 3) return [0.45, 0.44, 0.42];
    const v = tone[j * n + i] * (0.85 + 0.15 * f[y * w + x]);
    return [v, v * 0.99, v * 0.97];
  });
}
/** roof tiles / shingles: rows of overlapping tiles with shadow lines */
export function roofTex(seed = 8) {
  const w = 256, h = 256, R = rng(seed), rows = 16, cols = 8;
  const tone = Array.from({ length: rows * cols * 2 }, () => 0.75 + R() * 0.25);
  return pixTex(w, h, (x, y) => {
    const rh = h / rows, r = Math.floor(y / rh), cw = w / cols, xo = (x + (r % 2) * cw * 0.5) % w, c = Math.floor(xo / cw);
    const t = (y % rh) / rh, gx = xo % cw;
    const shade = t > 0.82 ? 0.45 : 1 - 0.25 * t;
    const v = tone[(r * cols + c) % tone.length] * shade * (gx < 1.5 ? 0.6 : 1);
    return [v, v, v];
  });
}
/** a wall finish (render / plaster): low-contrast mottling */
export function plasterTex(seed = 9, amp = 0.08) {
  const n = 256, f = fbm(n, seed, [[4, 1], [16, 0.5], [64, 0.35], [128, 0.2]]);
  return pixTex(n, n, (x, y) => { const v = 1 - amp + amp * f[y * n + x]; return [v, v, v]; });
}

// ------------------------------------------------------------------------------------------ vegetation
const D2R = Math.PI / 180;
/** texture repeats for an ellipsoid of radius r so one leaf tile covers `tile` mm of its surface */
const sphRep = (r, tile = 1400) => ({ rep: [Math.max(1, Math.round((2 * Math.PI * r) / tile)), Math.max(1, Math.round((Math.PI * r) / tile))] });
/** shared foliage/bark materials for a scene (created once) */
export function natureMats(S) {
  if (S._nature) return S._nature;
  const lt = S.tex(leafTex(31)), lt2 = S.tex(leafTex(32, { count: 3400 })), nt = S.tex(leafTex(33, { needle: true, count: 1300, leaf: 26 }));
  const btex = S.tex(barkTex(4)), birchTex = S.tex(barkTex(5, true));
  S._nature = {
    leaf: S.mat({ albedo: [1, 1, 1], tex: lt, alphaTex: true, tint: true, reflectance: SPEC.leaf, transmittance: SPEC.leafT, leafy: 1 }),
    leafDense: S.mat({ albedo: [1, 1, 1], tex: lt2, alphaTex: true, tint: true, reflectance: SPEC.leaf, transmittance: SPEC.leafT, leafy: 1 }),
    leafLight: S.mat({ albedo: [1, 1, 1], tex: lt, alphaTex: true, tint: true, reflectance: SPEC.leafLight, transmittance: SPEC.leafT, leafy: 1 }),
    needles: S.mat({ albedo: [1, 1, 1], tex: nt, alphaTex: true, tint: true, reflectance: SPEC.conifer, transmittance: (nm) => SPEC.leafT(nm) * 0.5, leafy: 1 }),
    core: S.mat({ reflectance: (nm) => SPEC.leaf(nm) * 0.35 }), // deep inside a crown: leaves in leaves' shade
    bark: S.mat({ albedo: [1, 1, 1], tex: btex, tint: true, reflectance: SPEC.bark }),
    birch: S.mat({ albedo: [1, 1, 1], tex: birchTex, tint: true, reflectance: SPEC.birch }),
    texLeaf: lt,
  };
  const sp1 = S.tex(sprayTex(41)), sp2 = S.tex(sprayTex(42)), spN = S.tex(sprayTex(43, { needle: true }));
  const card = (tex, spec, trans) => S.mat({ albedo: [1, 1, 1], tex, alphaTex: true, tint: true, reflectance: spec, transmittance: trans, leafy: 0.45 });
  S._nature.sprays = [card(sp1, SPEC.leaf, SPEC.leafT), card(sp2, SPEC.leaf, SPEC.leafT)];
  S._nature.spraysLight = [card(sp1, SPEC.leafLight, SPEC.leafT), card(sp2, SPEC.leafLight, SPEC.leafT)];
  S._nature.spraysNeedle = [card(spN, SPEC.conifer, (nm) => SPEC.leafT(nm) * 0.5)];
  return S._nature;
}
/** cylinder between two points (radius r) */
function limb(S, p0, p1, r, mat) {
  const d = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]], L = Math.hypot(...d);
  return S.cyl([(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, (p0[2] + p1[2]) / 2], r, L, mat, [Math.atan2(d[0], d[2]) / D2R, -Math.asin(d[1] / L) / D2R, 0]);
}
/**
 * Broadleaf tree (oak / maple / lime-like). opts: { h total height, R crown radius, seed, kind: 'broad'|'conifer'|'birch', y0 }
 * Leaves are a few dozen overlapping shells of cut-out leaves around branches, so sky shows through the gaps, the
 * crown shades itself, and leaves lit from behind glow (spectral transmittance).
 */
export function addTree(S, x, z, opts = {}) {
  const N = natureMats(S), R = rng(opts.seed ?? Math.round(x * 13 + z * 7));
  const y0 = opts.y0 ?? 0, kind = opts.kind || 'broad';
  const h = opts.h ?? 9000, CR = opts.R ?? 3000;
  (S.trees ||= []).push({ x, z, y0, h, R: CR, kind });
  if (kind === 'conifer') {
    const r0 = Math.max(90, h * 0.018);
    S.post(x, y0, z, r0, h * 0.95, N.bark);
    const base = y0 + h * 0.1, step = Math.max(380, h / 24);
    for (let y = base; y < y0 + h; y += step * (0.85 + R() * 0.3)) {
      const t = (y - base) / (y0 + h - base), rad = CR * (1 - t) * (0.85 + R() * 0.3) + 200;
      // a whorl of branches: sprays drooping slightly, pointing outward
      const k = Math.max(4, Math.round(rad / 220));
      for (let i = 0; i < k; i++) {
        const a = (i / k) * Math.PI * 2 + R() * 0.6, d = rad * (0.45 + R() * 0.35);
        const p = [x + Math.cos(a) * d, y - d * 0.12, z + Math.sin(a) * d];
        const len = rad * (0.9 + R() * 0.3), wd = Math.max(500, len * 0.55);
        // card in the branch's plane: long axis outward, tilted 10–25° down at the tip
        S.quad(p, [len, wd], N.spraysNeedle[0], [Math.atan2(Math.cos(a), Math.sin(a)) / D2R + 90, -78 + R() * 20, (R() - 0.5) * 30]);
      }
      if (rad > 500) S.sphere([x, y, z], [rad * 0.4, step * 0.6, rad * 0.4], N.core);
    }
    return;
  }
  const birch = kind === 'birch';
  const barkM = birch ? N.birch : N.bark;
  const leafM = birch ? N.leafLight : (R() < 0.5 ? N.leaf : N.leafDense);
  const r0 = opts.trunk ?? Math.max(70, h * (birch ? 0.012 : 0.026));
  // crown: from ~2.5–4 m up to the top, about 0.6× as wide as the tree is tall (birch: narrower, higher)
  const yb = y0 + Math.max(2200, h * (birch ? 0.38 : 0.28));
  const cr = [CR, (y0 + h - yb) / 2, CR * (0.9 + R() * 0.2)];
  const ctr = [x + (R() - 0.5) * CR * 0.15, yb + cr[1], z + (R() - 0.5) * CR * 0.15];
  const top = [ctr[0], ctr[1] - cr[1] * 0.25, ctr[2]];
  // trunk with a root flare, slightly tapering, up into the crown
  S.cyl([x, y0 + 150, z], [r0 * 1.35, r0 * 1.35], 300, barkM, [0, 90, 0]);
  const mid = [(x + top[0]) / 2, (y0 + top[1]) / 2, (z + top[2]) / 2];
  limb(S, [x, y0, z], mid, r0, barkM);
  limb(S, [mid[0], mid[1] - 50, mid[2]], top, r0 * 0.85, barkM);
  // main limbs (they stay inside the leaves)
  const nL = 3 + Math.floor(R() * 3);
  for (let i = 0; i < nL; i++) {
    const a = (i / nL) * Math.PI * 2 + R() * 0.8, e = 0.2 + R() * 0.6;
    const end = [ctr[0] + Math.cos(a) * cr[0] * 0.55 * Math.cos(e), ctr[1] + cr[1] * 0.55 * Math.sin(e), ctr[2] + Math.sin(a) * cr[2] * 0.55 * Math.cos(e)];
    limb(S, top, end, r0 * (0.38 + R() * 0.15), barkM);
    const m2 = [(top[0] + end[0]) / 2, (top[1] + end[1]) / 2, (top[2] + end[2]) / 2], a2 = a + (R() - 0.5) * 1.6;
    limb(S, m2, [m2[0] + Math.cos(a2) * cr[0] * 0.3, m2[1] + cr[1] * (0.1 + R() * 0.25), m2[2] + Math.sin(a2) * cr[2] * 0.3], r0 * 0.2, barkM);
  }
  // foliage: leaf-spray cards through the crown, denser toward the outside, each facing up/outward at random
  const cs = opts.card ?? Math.max(650, CR * 0.3);
  const n = opts.cards ?? Math.min(700, Math.round(8 * (cr[0] * cr[1] * cr[2]) / (cs * cs * cs) + 60));
  sprayCards(S, ctr, cr, n, cs, birch ? N.spraysLight : N.sprays, R, 0.45);
  // inside: a dense leaf shell and a dark core, so a crown is only see-through near its edges
  S.sphere(ctr, [cr[0] * 0.5, cr[1] * 0.5, cr[2] * 0.5], leafM, [R() * 360, 0, 0], sphRep(cr[0] * 0.5));
  S.sphere(ctr, [cr[0] * 0.33, cr[1] * 0.33, cr[2] * 0.33], N.core);
}
/** n leaf-spray cards (size s) in an ellipsoid (centre c, radii r) */
export function sprayCards(S, c, r, n, s, mats, R, inner = 0.4) {
  for (let i = 0; i < n; i++) {
    // radius: mostly in the outer shell
    const u = R() * 2 - 1, ph = R() * Math.PI * 2, sq = Math.sqrt(1 - u * u), rr = inner + (1 - inner) * Math.pow(R(), 0.6);
    const o = [sq * Math.cos(ph), u, sq * Math.sin(ph)];
    const p = [c[0] + r[0] * rr * o[0], c[1] + r[1] * rr * o[1], c[2] + r[2] * rr * o[2]];
    // facing: outward and up, randomised
    let nx = o[0] * 0.7 + (R() - 0.5) * 1.2, ny = o[1] * 0.4 + 0.45 + (R() - 0.5) * 1.0, nz = o[2] * 0.7 + (R() - 0.5) * 1.2;
    const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
    const sz = s * (0.75 + R() * 0.5);
    S.quad(p, [sz, sz], mats[i % mats.length], [Math.atan2(-nx, -nz) / D2R, Math.asin(ny) / D2R, R() * 360]);
  }
}
/** low shrub: leaf-spray cards around a dark core, sitting on y0 */
export function addBush(S, x, z, r = 700, opts = {}) {
  const N = natureMats(S), R = rng(opts.seed ?? Math.round(x * 5 + z * 3)), y0 = opts.y0 ?? 0;
  const c = [x, y0 + r * 0.55, z], rr = [r, r * 0.6, r * (0.85 + R() * 0.3)];
  S.sphere(c, rr.map((v) => v * 0.6), N.core);
  sprayCards(S, c, rr, opts.n ?? Math.round(18 + r / 60), Math.max(350, r * 0.45), N.sprays, R, 0.5);
}
/** trimmed hedge along x from x0 to x1 */
export function addHedge(S, x0, x1, z, h = 1200, d = 700, opts = {}) {
  const N = natureMats(S), y0 = opts.y0 ?? 0;
  const L = Math.abs(x1 - x0), cx = (x0 + x1) / 2;
  S.box([cx, y0 + h / 2 - 30, z], [L - 120, h - 120, d - 120], N.core);
  const shell = S.mat({ albedo: [1, 1, 1], tex: N.texLeaf, alphaTex: true, tint: true, reflectance: SPEC.leaf, transmittance: SPEC.leafT, leafy: 0.7, rep: [Math.max(1, L / 700), Math.max(1, h / 700)] });
  for (const k of [0, 1]) S.box([cx, y0 + h / 2, z], [L - k * 80, h - k * 60, d - k * 80], shell);
}

// ------------------------------------------------------------------------------------------ buildings
/**
 * A house: rendered walls with windows (glass + white frames + sills), a door and a pitched tiled roof.
 * (x, z) is the centre of the footprint; the facade with the door faces -Z. opts: { w, d, h, wall, roof, seed, lit }
 */
export function addHouse(S, x, z, opts = {}) {
  const w = opts.w ?? 9000, d = opts.d ?? 7000, h = opts.h ?? 5600, R = rng(opts.seed ?? 3);
  const wall = S.mat({ albedo: [1, 1, 1], tex: S.tex(opts.brick ? opts.brick : plasterTex(opts.seed ?? 3, 0.1)), tint: true, reflectance: opts.wallSpec || SPEC.whitePaint, rep: opts.brick ? [w / 1100, h / 1100] : [w / 3000, h / 3000] });
  S.box([x, h / 2, z], [w, h, d], wall);
  // roof: attic prism (gables in the wall finish) and two tiled slabs at 40°
  const pitch = opts.pitch ?? 40, rise = (d / 2) * Math.tan(pitch * D2R);
  const s = d / 2 / Math.cos(pitch * D2R); // slope length
  const roofM = S.mat({ albedo: [1, 1, 1], tex: S.tex(roofTex(opts.seed ?? 8)), tint: true, reflectance: opts.roofSpec || SPEC.terracotta, rep: [w / 2200, s / 2200] });
  // gable: a box rotated 45° would only fit a 45° roof; use a stack of thin boxes (stepped triangle)
  const steps = 16;
  for (let i = 0; i < steps; i++) {
    const t0 = i / steps, t1 = (i + 1) / steps, dd = d * (1 - t1) + 1;
    S.box([x, h + rise * (t0 + t1) / 2, z], [w - 40, rise / steps + 2, dd], wall);
  }
  const ov = 450, th = 120;
  for (const sgn of [-1, 1]) {
    const rot = [0, sgn * pitch, 0];
    const Rm = rotM(...rot);
    // slab centre: half way up the slope, lifted by half its thickness along its normal
    const nrm = [Rm[0][1], Rm[1][1], Rm[2][1]];
    const c = [x, h + rise / 2 + nrm[1] * th / 2, z + sgn * (d / 4) + nrm[2] * th / 2];
    S.box(c, [w + 2 * ov, th, s + ov], roofM, rot);
  }
  // chimney
  if (opts.chimney !== false) S.box([x + w * 0.28, h + rise * 0.85, z + d * 0.1], [700, rise * 0.9, 700], opts.brick ? wall : S.mat({ albedo: [1, 1, 1], tex: S.tex(plasterTex(4, 0.15)), tint: true, reflectance: SPEC.brick }));
  // windows on the front (-Z) and the facade facing +Z
  const glass = S.mat({ albedo: '#0d0f12', coat: { ior: 1.52, rough: 0.0 } });
  const frame = S.mat({ reflectance: SPEC.whitePaint, coat: { ior: 1.5, rough: 0.3 } });
  const sill = S.mat({ reflectance: SPEC.stone });
  const lit = opts.lit ? S.mat({ albedo: '#202020', emit: S.emitBins('LED2700', opts.lit) }) : null;
  const cols = Math.max(2, Math.round(w / 2600));
  for (const face of [-1, 1]) {
    const fz = z + face * (d / 2 + 2);
    for (let row = 0; row < 2; row++) for (let c = 0; c < cols; c++) {
      const wx = x - w / 2 + (w / cols) * (c + 0.5), wy = row ? h * 0.72 : h * 0.3;
      if (face === -1 && row === 0 && c === Math.floor(cols / 2)) continue; // the door goes here
      const ww = 1100, wh = 1300;
      S.box([wx, wy, fz], [ww + 140, wh + 140, 30], frame);
      S.box([wx, wy, fz + face * 6], [ww, wh, 30], lit && R() < 0.4 ? lit : glass);
      S.box([wx, wy, fz + face * 12], [50, wh, 30], frame);
      S.box([wx, wy + wh * 0.15, fz + face * 12], [ww, 50, 30], frame);
      S.box([wx, wy - wh / 2 - 90, fz + face * 60], [ww + 260, 60, 150], sill);
    }
  }
  const dx = x - w / 2 + (w / cols) * (Math.floor(cols / 2) + 0.5);
  S.box([dx, 1100, z - d / 2 - 15], [1100, 2200, 40], S.mat({ albedo: opts.door || '#24384f', coat: { ior: 1.5, rough: 0.15 } }));
  S.box([dx, 1100, z - d / 2 - 8], [1300, 2350, 20], frame);
  S.box([dx, 80, z - d / 2 - 300], [1600, 160, 600], sill);
}

/**
 * Detailed facade: framed windows with sills, mullions and (when lit) curtains/blinds; a plain or rusticated
 * ground floor. Returns { albedo, emit } textures (emit = how much of each window glows). cols × rows windows.
 */
export function facadeTex2(cols, rows, seed, litFrac = 0.5, wall = '#6d665e', opts = {}) {
  const R = rng(seed), cw = 64, rh = 96, w = cols * cw, h = rows * rh;
  const kinds = Array.from({ length: cols * rows }, () => ({ lit: R() < litFrac ? 0.45 + R() * 0.55 : 0, warm: R() < 0.72, cover: R() < 0.5 ? Math.floor(R() * 3) + 1 : 0, open: R() }));
  const frameCol = opts.frame || '#d9d4c8';
  const win = (c, x, y, ww, hh) => [x + (cw - ww) / 2, y + rh * 0.18, ww, hh];
  const albedo = draw(w, h, (c) => {
    c.fillStyle = wall; c.fillRect(0, 0, w, h);
    // subtle staining/streaks and floor bands
    for (let k = 0; k < cols * 3; k++) { c.fillStyle = `rgba(0,0,0,${0.03 + R() * 0.05})`; c.fillRect(R() * w, R() * h, 2 + R() * 6, 20 + R() * 120); }
    for (let r = 0; r < rows; r++) { c.fillStyle = 'rgba(255,255,255,0.12)'; c.fillRect(0, r * rh + rh - 6, w, 4); c.fillStyle = 'rgba(0,0,0,0.18)'; c.fillRect(0, r * rh + rh - 2, w, 2); }
    for (let r = 0; r < rows; r++) for (let k = 0; k < cols; k++) {
      const [x, y, ww, hh] = win(c, k * cw, r * rh, 36, 56);
      c.fillStyle = frameCol; c.fillRect(x - 3, y - 3, ww + 6, hh + 6);
      c.fillStyle = '#20262c'; c.fillRect(x, y, ww, hh);
      // reflections of the sky in the upper panes
      const g = c.createLinearGradient(0, y, 0, y + hh); g.addColorStop(0, 'rgba(120,135,150,0.35)'); g.addColorStop(1, 'rgba(30,35,40,0)'); c.fillStyle = g; c.fillRect(x, y, ww, hh);
      c.fillStyle = frameCol; c.fillRect(x + ww / 2 - 1.5, y, 3, hh); c.fillRect(x, y + hh * 0.3, ww, 3);
      c.fillStyle = '#bdb6a8'; c.fillRect(x - 6, y + hh + 3, ww + 12, 5);
      const kd = kinds[r * cols + k];
      if (kd.cover === 1) { c.fillStyle = '#cfc4ae'; c.fillRect(x, y, ww * 0.35, hh); c.fillRect(x + ww * 0.65, y, ww * 0.35, hh); }
      if (kd.cover === 2) { c.fillStyle = '#d8d6d0'; c.fillRect(x, y, ww, hh * kd.open * 0.8); }
    }
  });
  const emit = draw(w, h, (c) => {
    c.fillStyle = '#000'; c.fillRect(0, 0, w, h);
    for (let r = 0; r < rows; r++) for (let k = 0; k < cols; k++) {
      const kd = kinds[r * cols + k];
      if (!kd.lit) continue;
      const [x, y, ww, hh] = win(c, k * cw, r * rh, 36, 56);
      const v = Math.round(255 * kd.lit);
      const col = kd.warm ? [v, Math.round(v * 0.8), Math.round(v * 0.52)] : [Math.round(v * 0.84), Math.round(v * 0.92), v];
      // interiors aren't uniform: brighter near the ceiling lamp, darker low down
      const g = c.createLinearGradient(0, y, 0, y + hh); g.addColorStop(0, `rgb(${col})`); g.addColorStop(1, `rgb(${col.map((q) => Math.round(q * 0.55))})`);
      c.fillStyle = g; c.fillRect(x, y, ww, hh);
      c.fillStyle = '#000'; c.fillRect(x + ww / 2 - 1.5, y, 3, hh); c.fillRect(x, y + hh * 0.3, ww, 3);
      // curtains/blinds glow dimmer (light through fabric)
      if (kd.cover === 1) { c.fillStyle = `rgba(${col.map((q) => Math.round(q * 0.35))},1)`; c.fillRect(x, y, ww * 0.35, hh); c.fillRect(x + ww * 0.65, y, ww * 0.35, hh); }
      if (kd.cover === 2) { c.fillStyle = `rgba(${col.map((q) => Math.round(q * 0.3))},1)`; c.fillRect(x, y, ww, hh * kd.open * 0.8); }
    }
  });
  return { albedo, emit, floorH: rh };
}

// ------------------------------------------------------------------------------------------ people
/** hair: fine strands (relative brightness), tileable */
export function hairTex(seed = 3) {
  const w = 256, R = rng(seed);
  return draw(w, w, (c) => {
    c.fillStyle = css([0.6, 0.6, 0.6]); c.fillRect(0, 0, w, w);
    for (let k = 0; k < 2600; k++) {
      const x = R() * w, y = R() * w, L = 20 + R() * 60, v = 0.35 + R() * 0.65;
      c.strokeStyle = css([v, v, v], 0.6); c.lineWidth = 0.6 + R() * 0.8;
      wrapped(w, w, x, y, L, (X, Y) => { c.beginPath(); c.moveTo(X, Y); c.quadraticCurveTo(X + (R() - 0.5) * 8, Y + L / 2, X + (R() - 0.5) * 6, Y + L); c.stroke(); });
    }
  });
}
/** an iris (radial fibres, darker limbal ring), pupil in the middle */
export function irisTex(col = [0.32, 0.2, 0.1], seed = 4) {
  const w = 128, R = rng(seed);
  return draw(w, w, (c) => {
    c.fillStyle = '#ffffff'; c.fillRect(0, 0, w, w);
    const cx = w / 2;
    const g = c.createRadialGradient(cx, cx, 4, cx, cx, cx);
    g.addColorStop(0, css(col.map((q) => q * 1.3))); g.addColorStop(0.75, css(col)); g.addColorStop(0.92, css(col.map((q) => q * 0.4))); g.addColorStop(1, css(col.map((q) => q * 0.3)));
    c.fillStyle = g; c.beginPath(); c.arc(cx, cx, cx - 1, 0, 7); c.fill();
    for (let k = 0; k < 220; k++) { const a = R() * Math.PI * 2, r0 = 14 + R() * 10, r1 = 40 + R() * 22; c.strokeStyle = css(col.map((q) => q * (0.6 + R() * 1.0)), 0.5); c.lineWidth = 0.8; c.beginPath(); c.moveTo(cx + Math.cos(a) * r0, cx + Math.sin(a) * r0); c.lineTo(cx + Math.cos(a) * r1, cx + Math.sin(a) * r1); c.stroke(); }
    c.fillStyle = '#050505'; c.beginPath(); c.arc(cx, cx, 15, 0, 7); c.fill();
  });
}
/**
 * A head-and-shoulders figure facing −Z, built from ellipsoids with adult proportions (head 230 mm chin to crown).
 * (x, hy, z) is the head centre. opts: { skin: 'light'|'dark', hair '#rrggbb', shirt '#rrggbb', eyes [r,g,b] }
 */
export function addPerson(S, x, hy, z, opts = {}) {
  const sk = opts.skin === 'dark' ? SPEC.skinDark : SPEC.skin;
  const skin = S.mat({ reflectance: sk, coat: { ior: 1.4, rough: 0.38 } });
  const lip = S.mat({ reflectance: opts.skin === 'dark' ? (l) => SPEC.lips(l) * 0.55 : SPEC.lips, coat: { ior: 1.4, rough: 0.18 } });
  const hairT = S.tex(hairTex(7));
  const hair = S.mat({ albedo: opts.hair || '#2a1d16', tex: hairT, tint: true, rep: [6, 3], coat: { ior: 1.55, rough: 0.28 } });
  const brow = S.mat({ albedo: opts.hair || '#2a1d16', tex: hairT, tint: true, rep: [1, 1] });
  const P = (dx, dy, dz) => [x + dx, hy + dy, z + dz];
  const part = (c, r, k, mat = skin, rot) => ({ c: P(...c), r, k, mat, rot });
  // the head as one smooth surface: skull, face, jaw, chin, cheekbones, brow, nose, lips, lids, ears, neck
  const parts = [
    part([0, 14, 8], [74, 92, 96], 18), part([0, -26, -12], [56, 74, 68], 18), part([0, -92, -44], [22, 18, 20], 12),
    part([0, 21, -64], [54, 10, 15], 10), part([0, -8, -78], [7.5, 26, 10], 8, skin, [0, -14, 0]), part([0, -33, -87], [9.5, 9, 10], 5),
    part([0, -55, -76], [19, 4, 6], 3, lip), part([0, -62, -75], [16.5, 5, 6.5], 3, lip), part([0, -150, 8], [46, 80, 48], 18),
  ];
  for (const s of [-1, 1]) {
    parts.push(part([s * 31, -60, -24], [27, 30, 41], 14), part([s * 37, -14, -47], [22, 16, 21], 12), part([s * 9.5, -37, -80], [6.5, 5.5, 6.5], 4));
    // eyelids: the upper one just reaches the top of the iris, the lower one its bottom edge
    parts.push(part([s * 31, 17, -66], [15, 4.5, 9], 2.5, skin, [0, -6, 0]), part([s * 31, -7.5, -66], [14, 3, 8.5], 2.5));
    parts.push(part([s * 73, -6, 6], [9, 28, 17], 5, skin, [s * 12, 0, 0]));
  }
  S.blob(parts);
  // eyes: sclera, glossy iris + pupil (catchlights come from the real lights), brows
  const sclera = S.mat({ albedo: '#e8e2d8', coat: { ior: 1.376, rough: 0.02 } });
  const iris = S.mat({ albedo: [1, 1, 1], tex: S.tex(irisTex(opts.eyes || [0.32, 0.2, 0.1])), coat: { ior: 1.376, rough: 0.0 } });
  for (const s of [-1, 1]) {
    const ex = s * 31, ey = 5, ez = -69;
    S.sphere(P(ex, ey, ez), 12, sclera);
    S.disk(P(ex, ey, ez - 11.7), 6.2, iris, [0, 0, 0]);
    S.sphere(P(s * 32, 26, -78), [19, 3.5, 6], brow, [0, 0, -s * 8]);
  }
  // hair: a shell over the crown and back, hairline above the forehead
  S.sphere(P(0, 40, 16), [80, 84, 98], hair);
  S.sphere(P(0, 10, 32), [79, 92, 84], hair);
  // shoulders, chest and upper arms in one smooth shirt
  const sh = hex(opts.shirt || '#2f4a6b');
  const shirt = S.mat({ albedo: sh, albedo2: sh.map((v) => v * 0.75), pattern: { type: 'weave', pitch: 0.8, wire: 0.4 } });
  const body = [part([0, -245, 14], [190, 70, 100], 60, shirt), part([0, -420, 20], [175, 190, 105], 60, shirt), part([0, -205, 6], [62, 22, 56], 20, shirt)];
  for (const s of [-1, 1]) body.push(part([s * 205, -390, 30], [58, 160, 60], 40, shirt, [0, 0, s * 6]));
  S.blob(body);
}
