// Scene-building kit: spectral components, cards and procedural textures.
import { NL, LAMBDA, ILLUMINANTS, REFL_BASIS, SRGB_TO_BASIS, withLuminance, luminance, KM, sample, srgbDecode } from '../engine/spectra.js';
import { panelSpectra, LAYOUTS } from '../engine/display.js';

export class SceneBuilder {
  constructor(id, params) {
    this.id = id; this.params = params;
    this.comps = []; this.compKeys = new Map();
    this.layerMap = new Map();
    this.illum = null; this.focusDist = 2000; this.notes = [];
  }
  /** add (or reuse) a spectral component; spd = spectral radiance per unit coefficient */
  comp(key, spd, label) {
    if (this.compKeys.has(key)) return this.compKeys.get(key);
    const i = this.comps.length;
    this.comps.push({ key, spd: Float64Array.from(spd), label: label || key });
    this.compKeys.set(key, i);
    return i;
  }
  /** Reflectance basis components lit by `illum` (name or SPD) at `lux`. Returns [r, g, b] comp indices. */
  reflect(illum, lux, tag = '') {
    const spd = typeof illum === 'string' ? ILLUMINANTS[illum].spd : illum;
    const name = typeof illum === 'string' ? illum : 'custom' + tag;
    // spectral irradiance with the requested illuminance; white diffuse radiance = E/π
    const E = withLuminance(spd, lux); // treat as "irradiance" normalised photometrically (cd->lux same scale)
    const L = E.map((v) => v / Math.PI);
    if (!this.illum) this.illum = spd;
    return REFL_BASIS.map((b, j) => this.comp(`refl:${name}:${lux.toPrecision(5)}:${j}${tag}`, L.map((v, i) => v * b[i]), `${name} ${['R', 'G', 'B'][j]}`));
  }
  /** Emitter component with luminance `nits` at coefficient 1 */
  emitter(key, spd, nits = 1) {
    return this.comp(`em:${key}:${nits}`, withLuminance(typeof spd === 'string' ? ILLUMINANTS[spd].spd : spd, nits), key);
  }
  /** Display components for a panel. Returns compIndex map {R, G, B, (W)} */
  display(tech, layout, nits) {
    const sp = panelSpectra(tech, layout, nits);
    const out = {};
    for (const c of Object.keys(sp)) out[c] = this.comp(`disp:${tech}:${layout}:${nits}:${c}`, sp[c], `${tech} ${c}`);
    return out;
  }
  layer(d) {
    const key = Math.round(d * 1000);
    if (!this.layerMap.has(key)) this.layerMap.set(key, { d, cards: [] });
    return this.layerMap.get(key);
  }
  add(d, card) { this.layer(d).cards.push(card); return card; }
  build() {
    const layers = [...this.layerMap.values()].sort((a, b) => b.d - a.d);
    return { id: this.id, key: `${this.id}:${JSON.stringify(this.params)}:${Math.random().toString(36).slice(2, 8)}`, comps: this.comps, layers, illum: this.illum || ILLUMINANTS.D65.spd, focusDist: this.focusDist, notes: this.notes };
  }
}

/** Image card helper: world rectangle centred at (cx, cy) mm with width W (height from the texture aspect). */
export function imageCard(tex, cx, cy, W, comps, opts = {}) {
  const H = opts.H || (W * tex.h) / tex.w;
  return { type: 'image', X0: cx - W / 2, Y0: cy + H / 2, W, H, tex, mode: 'albedo', compIdx: comps, basisM: SRGB_TO_BASIS, gain: opts.gain ?? 1, linear: opts.linear };
}

// ------------------------------------------------------------------------------------------ canvases
export function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
}
export function texFromCanvas(cv) {
  const ctx = cv.getContext('2d');
  const d = ctx.getImageData(0, 0, cv.width, cv.height);
  return { w: cv.width, h: cv.height, data: d.data };
}
export function draw(w, h, fn) {
  const cv = makeCanvas(w, h);
  const ctx = cv.getContext('2d');
  fn(ctx, w, h);
  return texFromCanvas(cv);
}

/** Display content (linear drive 0..1, RGB float) from a canvas drawing */
export function displayContent(w, h, fn) {
  const t = draw(w, h, fn);
  const out = new Float32Array(w * h * 3);
  const lut = new Float32Array(256).map((_, i) => srgbDecode(i / 255));
  for (let i = 0; i < w * h; i++) { out[i * 3] = lut[t.data[i * 4]]; out[i * 3 + 1] = lut[t.data[i * 4 + 1]]; out[i * 3 + 2] = lut[t.data[i * 4 + 2]]; }
  return out;
}

export const COLORCHECKER = [
  [115, 82, 68], [194, 150, 130], [98, 122, 157], [87, 108, 67], [133, 128, 177], [103, 189, 170],
  [214, 126, 44], [80, 91, 166], [193, 90, 99], [94, 60, 108], [157, 188, 64], [224, 163, 46],
  [56, 61, 150], [70, 148, 73], [175, 54, 60], [231, 199, 31], [187, 86, 149], [8, 133, 161],
  [243, 243, 242], [200, 200, 200], [160, 160, 160], [122, 122, 121], [85, 85, 85], [52, 52, 52],
];

/** Seeded RNG for procedural scenes */
export function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export { ILLUMINANTS, LAMBDA, NL, sample, luminance, KM, LAYOUTS };
