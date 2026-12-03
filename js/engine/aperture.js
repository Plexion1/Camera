// Aperture (iris / pinhole) shapes and the complex pupil-plane mask used for wave-optics diffraction.
// Shapes are defined in normalised stop coordinates (u, v), where the unit circle is the nominal
// opening for the chosen f-number. Polygon irises are scaled to have the same area as the circle.
import { mulberry32, gaussRand } from './rng.js';

export const IRIS_SHAPES = {
  circle: 'Perfect circle',
  blades: 'Iris blades (polygon)',
  star: 'Star',
  heart: 'Heart',
  cross: 'Cross / plus',
  slit: 'Slit',
  square: 'Square (diagonal)',
  donut: 'Donut (mirror lens)',
  triple: 'Three pinholes',
  custom: 'Custom drawing',
};

/**
 * Build an inside(u, v) test for an iris description:
 * { shape, blades, roundness (0..1), rotation (deg), custom: {n, data: Uint8Array} }
 */
export function makeIris(iris) {
  const shape = iris.shape || 'blades';
  const rot = ((iris.rotation || 0) * Math.PI) / 180;
  const cr = Math.cos(rot), sr = Math.sin(rot);
  const R = (u, v) => [cr * u + sr * v, -sr * u + cr * v];
  let fn;
  switch (shape) {
    case 'circle': fn = (u, v) => u * u + v * v <= 1; break;
    case 'blades': {
      // n straight blades form a regular polygon; "roundness" curves the blades toward a circle.
      // The opening is scaled to the same area as the nominal circle so exposure is unchanged.
      const n = Math.max(3, Math.round(iris.blades || 7));
      const round = Math.min(1, Math.max(0, iris.roundness ?? 0.3));
      const step = (2 * Math.PI) / n;
      const NT = 1440, tab = new Float64Array(NT);
      let area = 0;
      for (let k = 0; k < NT; k++) {
        let th = (2 * Math.PI * k) / NT + Math.PI / 2;
        th = ((th % step) + step) % step - step / 2;
        const rp = Math.cos(Math.PI / n) / Math.cos(th); // polygon with circumradius 1
        const r = rp * (1 - round) + round * (0.5 * (1 + Math.cos(Math.PI / n)) + 0 * rp);
        tab[k] = r; area += 0.5 * r * r * ((2 * Math.PI) / NT);
      }
      const sc = Math.sqrt(Math.PI / area);
      for (let k = 0; k < NT; k++) tab[k] *= sc;
      fn = (u, v) => {
        let th = Math.atan2(v, u); if (th < 0) th += 2 * Math.PI;
        const r = tab[Math.min(NT - 1, Math.floor((th / (2 * Math.PI)) * NT))];
        return u * u + v * v <= r * r;
      };
      break;
    }
    case 'star': {
      const n = Math.max(3, Math.round(iris.blades || 5));
      fn = (u, v) => {
        const r = Math.hypot(u, v), th = Math.atan2(v, u) + Math.PI / 2;
        const f = (Math.cos(n * th) + 1) / 2;
        return r <= 0.55 + 0.75 * Math.pow(f, 2.2);
      };
      break;
    }
    case 'heart':
      fn = (u, v) => { const x = u * 1.15, y = v * 1.15 + 0.15; const q = x * x + y * y - 0.55; return q * q * q - x * x * y * y * y * 0.9 <= 0; };
      break;
    case 'cross': fn = (u, v) => (Math.abs(u) < 0.32 && Math.abs(v) < 1.05) || (Math.abs(v) < 0.32 && Math.abs(u) < 1.05); break;
    case 'slit': fn = (u, v) => Math.abs(u) < 0.22 && Math.abs(v) < 1.3; break;
    case 'square': fn = (u, v) => Math.abs(u) + Math.abs(v) <= 1.25; break;
    case 'donut': fn = (u, v) => { const r2 = u * u + v * v; return r2 <= 1.12 && r2 >= 0.36; }; break;
    case 'triple': {
      const c = [[0, 0.62], [-0.54, -0.31], [0.54, -0.31]];
      fn = (u, v) => c.some(([x, y]) => (u - x) ** 2 + (v - y) ** 2 <= 0.2);
      break;
    }
    case 'custom': {
      const cm = iris.custom;
      if (!cm || !cm.data) { fn = (u, v) => u * u + v * v <= 1; break; }
      const n = cm.n;
      fn = (u, v) => {
        const x = Math.floor(((u + 1.25) / 2.5) * n), y = Math.floor(((1.25 - v) / 2.5) * n);
        if (x < 0 || y < 0 || x >= n || y >= n) return false;
        return cm.data[y * n + x] > 127;
      };
      break;
    }
    default: fn = (u, v) => u * u + v * v <= 1;
  }
  return (u, v) => { const [a, b] = R(u, v); return fn(a, b); };
}

/** Fraction of the unit-circle area that the iris transmits (for exposure). */
export function irisAreaFraction(inside, n = 200) {
  let c = 0;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const u = -1.4 + (2.8 * (i + 0.5)) / n, v = -1.4 + (2.8 * (j + 0.5)) / n;
    if (inside(u, v)) c++;
  }
  return (c * (2.8 / n) ** 2) / Math.PI;
}

/** Render a small preview bitmap of an iris (n x n, alpha 0..255) */
export function irisBitmap(inside, n = 96) {
  const out = new Uint8ClampedArray(n * n);
  const S = 3;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    let c = 0;
    for (let b = 0; b < S; b++) for (let a = 0; a < S; a++) {
      const u = -1.3 + (2.6 * (i + (a + 0.5) / S)) / n, v = 1.3 - (2.6 * (j + (b + 0.5) / S)) / n;
      if (inside(u, v)) c++;
    }
    out[j * n + i] = Math.round((255 * c) / (S * S));
  }
  return out;
}

// -------------------------------------------------------------------------------------------
// Under-display camera (UDC) panel structure, in µm, for one repeating cell of the display
// directly above the camera. Opaque = anode pads + TFT + wiring. Openings transmit `tOpen`.
export const UDC_PANELS = {
  fold5: {
    name: 'Galaxy Z Fold 5 inner screen (UDC zone, estimated)',
    pitch: 70, // µm; UDC zone uses reduced pixel density
    pads: [[-12, -12, 13], [12, 12, 13], [12, -12, 9], [-12, 12, 9]], // [x, y, halfSize] diamonds (rotated squares)
    wire: 3.5, wireAxes: 'xy', padShape: 'diamond', stack: 'foldable', note: 'Samsung does not publish the UDC-zone pixel geometry; values are representative estimates.',
  },
  iphoneduo: {
    name: 'iPhone Duo inner screen (UDC patch, estimated)',
    pitch: 64,
    pads: [[-11, -11, 11.5], [11, 11, 11.5], [11, -11, 8], [-11, 11, 8]],
    wire: 3, wireAxes: 'xy', padShape: 'round', wiggle: 0.35, stack: 'foldableCPI',
    note: 'Apple has not published the panel structure over the camera. Reported: a patch with fewer pixels; this geometry is an estimate.',
  },
  axon: {
    name: 'ZTE Axon 40 Ultra UDC zone (400 ppi, estimated)',
    pitch: 63.5,
    pads: [[-13, 0, 10], [13, 0, 10], [0, 13, 8], [0, -13, 8]],
    wire: 2.5, wireAxes: 'x', padShape: 'round', stack: 'bar',
    note: 'Estimated geometry for a 400 ppi under-display zone.',
  },
  fulldensity: {
    name: 'Ordinary OLED (no UDC zone, 460 ppi)',
    pitch: 55,
    pads: [[-12, -12, 16], [12, 12, 16], [12, -12, 12], [-12, 12, 12]],
    wire: 5, wireAxes: 'xy', padShape: 'diamond', stack: 'foldable',
    note: 'A camera behind a normal-density panel (with TFTs everywhere) gets very little light.',
  },
};

/** Opacity test for UDC structure at (x, y) in µm. Returns transmitted amplitude (0..1). */
export function udcAmplitude(panel) {
  const P = panel.pitch;
  const pads = panel.pads;
  const w2 = (panel.wire || 0) / 2;
  const t = Math.sqrt(panel.tOpen ?? 1); // material losses of the open areas come from the panel's layer stack
  const wig = panel.wiggle || 0;
  const diamond = panel.padShape === 'diamond';
  return (x, y) => {
    // optional curved ("snake") wiring breaks up the regular grating
    let xx = x, yy = y;
    if (wig) { xx += wig * P * 0.12 * Math.sin((2 * Math.PI * y) / (P * 3.1)); yy += wig * P * 0.12 * Math.sin((2 * Math.PI * x) / (P * 2.7)); }
    let lx = ((xx % P) + P) % P - P / 2, ly = ((yy % P) + P) % P - P / 2;
    for (const [px, py, h] of pads) {
      const dx = lx - px, dy = ly - py;
      if (diamond ? Math.abs(dx) + Math.abs(dy) <= h * 1.3 : dx * dx + dy * dy <= h * h) return 0;
    }
    // wiring runs along cell borders
    const bx = P / 2 - Math.abs(lx), by = P / 2 - Math.abs(ly);
    if (panel.wireAxes.includes('x') && by < w2) return 0;
    if (panel.wireAxes.includes('y') && bx < w2) return 0;
    return t;
  };
}

/** Mean intensity transmission of the panel structure */
export function udcTransmission(panel, n = 64) {
  const a = udcAmplitude(panel);
  let s = 0;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const v = a(((i + 0.5) * panel.pitch) / n, ((j + 0.5) * panel.pitch) / n); s += v * v; }
  return s / (n * n);
}

/** Fraction of the cell area covered by emitting pads (used for the display-on veil) */
export function udcPadFraction(panel, n = 64) {
  const a = udcAmplitude({ ...panel, wire: 0, wiggle: 0, tOpen: 1 });
  let s = 0;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) if (a(((i + 0.5) * panel.pitch) / n, ((j + 0.5) * panel.pitch) / n) === 0) s++;
  return s / (n * n);
}

// -------------------------------------------------------------------------------------------
// Dirt on a protector / front filter: produces a phase + amplitude screen (deterministic per seed).
/**
 * Build a dirt screen on an n x n grid spanning `span` mm (the pupil grid), returns
 * { phaseH: Float32Array (optical path difference in µm), amp: Float32Array (amplitude 0..1) } or null
 * dirt = { smudge: 0..1, smudgeAngle: deg, scratches: 0..1, dust: 0..1, seed }
 */
export function buildDirtScreen(n, span, dirt, epR) {
  if (!dirt || (!dirt.smudge && !dirt.scratches && !dirt.dust)) return null;
  const rng = mulberry32(dirt.seed || 7);
  const opd = new Float32Array(n * n);
  const amp = new Float32Array(n * n).fill(1);
  const dx = span / n; // mm per sample
  if (dirt.smudge > 0) {
    // Fingerprint/wipe: random field with long correlation along the wipe direction, short across.
    // Built in Fourier space (anisotropic Gaussian spectrum), then shaped into a few greasy blobs.
    const ang = ((dirt.smudgeAngle ?? 30) * Math.PI) / 180;
    const cA = Math.cos(ang), sA = Math.sin(ang);
    const Lalong = 0.6, Lacross = 0.012 + 0.03 * (1 - dirt.smudge); // mm correlation lengths
    const re = new Float64Array(n * n), im = new Float64Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const fx = (i < n / 2 ? i : i - n) / span, fy = (j < n / 2 ? j : j - n) / span; // cycles/mm
      const fa = fx * cA + fy * sA, fc = -fx * sA + fy * cA;
      const s = Math.exp(-0.5 * ((fa * Lalong) ** 2 + (fc * Lacross) ** 2) * 39.5);
      re[j * n + i] = gaussRand(rng) * s; im[j * n + i] = gaussRand(rng) * s;
    }
    fft2cLocal(re, im, n);
    let rms = 0;
    for (let i = 0; i < n * n; i++) rms += re[i] * re[i];
    rms = Math.sqrt(rms / (n * n)) || 1;
    // coverage: a few elliptical blobs (fingertip-sized relative to pupil, ~ fraction of it)
    const blobs = [];
    const nb = 1 + Math.floor(dirt.smudge * 3);
    for (let b = 0; b < nb; b++) blobs.push([(rng() - 0.5) * 1.2 * epR, (rng() - 0.5) * 1.2 * epR, (0.6 + 0.8 * rng()) * epR * (0.5 + dirt.smudge)]);
    const hOil = 0.25 + 0.9 * dirt.smudge; // µm rms film-thickness variation
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const x = (i - n / 2) * dx, y = (j - n / 2) * dx;
      let cov = 0;
      for (const [bx, by, br] of blobs) { const d2 = ((x - bx) ** 2 + (y - by) ** 2) / (br * br); cov = Math.max(cov, Math.exp(-d2 * d2)); }
      const k = j * n + i;
      opd[k] = (re[k] / rms) * hOil * 0.48 * cov; // (n_oil - 1) ≈ 0.48
      amp[k] *= 1 - 0.06 * cov * dirt.smudge; // oil also absorbs/scatters a little
    }
  }
  if (dirt.scratches > 0) {
    const ns = Math.round(3 + 40 * dirt.scratches);
    for (let s = 0; s < ns; s++) {
      // fine hairline scratches, mostly sweeping arcs (from wiping), width 4-15 µm
      const cx = (rng() - 0.5) * 3 * epR, cy = (rng() - 0.5) * 3 * epR;
      const r0 = epR * (0.8 + 3 * rng());
      const a0 = rng() * 2 * Math.PI, a1 = a0 + 0.3 + rng() * 0.8;
      const w = (0.004 + 0.011 * rng()) * (1 + dirt.scratches);
      const steps = Math.ceil(((a1 - a0) * r0) / (dx * 0.5));
      for (let t = 0; t <= steps; t++) {
        const a = a0 + ((a1 - a0) * t) / steps;
        const x = cx + r0 * Math.cos(a), y = cy + r0 * Math.sin(a);
        const i = Math.round(x / dx + n / 2), j = Math.round(y / dx + n / 2);
        const rad = Math.max(0, Math.ceil(w / dx / 2));
        for (let b = -rad; b <= rad; b++) for (let c = -rad; c <= rad; c++) {
          const ii = i + c, jj = j + b;
          if (ii < 0 || jj < 0 || ii >= n || jj >= n) continue;
          const cover = Math.min(1, w / dx);
          amp[jj * n + ii] *= 1 - 0.85 * cover;
        }
      }
    }
  }
  if (dirt.dust > 0) {
    const nd = Math.round(10 + 400 * dirt.dust);
    for (let s = 0; s < nd; s++) {
      const x = (rng() - 0.5) * 2.4 * epR, y = (rng() - 0.5) * 2.4 * epR;
      const r = (0.005 + 0.06 * Math.pow(rng(), 3)) * (0.5 + dirt.dust); // mm
      const i0 = Math.round(x / dx + n / 2), j0 = Math.round(y / dx + n / 2), rr = Math.ceil(r / dx) + 1;
      for (let b = -rr; b <= rr; b++) for (let c = -rr; c <= rr; c++) {
        const ii = i0 + c, jj = j0 + b;
        if (ii < 0 || jj < 0 || ii >= n || jj >= n) continue;
        const d = Math.hypot(c * dx, b * dx);
        const cov = Math.min(1, Math.max(0, (r - d) / dx + 0.5));
        amp[jj * n + ii] *= 1 - cov;
      }
    }
  }
  return { opd, amp };
}

// small local complex FFT (avoid circular import)
import { fft2c } from './fft.js';
function fft2cLocal(re, im, n) { fft2c(re, im, n, false); }
