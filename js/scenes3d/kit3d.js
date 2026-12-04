// 3D scene builder (main thread). Units: millimetres, world Y up. Photometric inputs (lumens, candela,
// lux, cd/m²) are converted into absolute spectral radiance in tracer bins.
import { emitterBins, binSum, binMean, M } from '../engine/bins.js';
import { ILLUMINANTS, srgbDecode, withLuminance } from '../engine/spectra.js';
import { panelSpectra, LAYOUTS } from '../engine/display.js';
import { draw, displayContent, rng } from '../scenes/kit.js';

const D2R = Math.PI / 180;
export const hex = (h) => {
  let v = h.replace('#', '');
  if (v.length === 3) v = v.split('').map((c) => c + c).join('');
  return [0, 2, 4].map((i) => srgbDecode(parseInt(v.slice(i, i + 2), 16) / 255));
};
const spdOf = (s) => (typeof s === 'string' ? (ILLUMINANTS[s] || ILLUMINANTS.D65).spd : s);

/** rotation matrix R = Ry(yaw)·Rx(pitch)·Rz(roll) (degrees) as rows */
export function rotM(yaw = 0, pitch = 0, roll = 0) {
  const cy = Math.cos(yaw * D2R), sy = Math.sin(yaw * D2R), cp = Math.cos(pitch * D2R), spp = Math.sin(pitch * D2R), cr = Math.cos(roll * D2R), sr = Math.sin(roll * D2R);
  const Ry = [[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]], Rx = [[1, 0, 0], [0, cp, -spp], [0, spp, cp]], Rz = [[cr, -sr, 0], [sr, cr, 0], [0, 0, 1]];
  const mm = (a, b) => a.map((r) => [0, 1, 2].map((j) => r[0] * b[0][j] + r[1] * b[1][j] + r[2] * b[2][j]));
  return mm(mm(Ry, Rx), Rz);
}
const apply = (R, v) => [0, 1, 2].map((i) => R[i][0] * v[0] + R[i][1] * v[1] + R[i][2] * v[2]);
/** direction from yaw/pitch (degrees): yaw 0 = +Z, positive yaw toward +X, pitch up positive */
export const dirYP = (yaw, pitch) => [Math.sin(yaw * D2R) * Math.cos(pitch * D2R), Math.sin(pitch * D2R), Math.cos(yaw * D2R) * Math.cos(pitch * D2R)];

export class Scene3D {
  constructor(id, params) {
    this.id = id; this.params = params;
    this.objects = []; this.materials = []; this.textures = []; this.lights = [];
    this.sun_ = null; this.sky_ = null; this.views = []; this.notes = []; this.portals = [];
    this.illum = null; this._illumY = 0; this.matCache = new Map();
  }
  // ---------------------------------------------------------------- materials
  /**
   * opts: { albedo '#rrggbb'|[lin r,g,b], reflectance (spectral), tex, rep:[u,v], tint (texture × reflectance), tex2/rep2 (large-scale
   * variation, multiplied), alphaTex, transmittance (spectral, thin translucent sheets), coat:{ior, rough}, pattern, albedo2, emit (bins), emitTex, kind }
   */
  mat(opts = {}) {
    const m = { kind: opts.kind || 'diffuse', ...opts };
    if (typeof m.albedo === 'string') m.albedo = hex(m.albedo);
    if (typeof m.albedo2 === 'string') m.albedo2 = hex(m.albedo2);
    if (typeof m.tint === 'string') m.tint = hex(m.tint);
    // spectral reflectance: a number (flat), 41 samples (380..780 nm) or a function of wavelength in nm
    const spec = (r) => Array.from(binMean(typeof r === 'number' ? () => r : r));
    if (m.reflectance !== undefined) { m.reflBins = spec(m.reflectance); delete m.reflectance; }
    if (m.reflectance2 !== undefined) { m.refl2Bins = spec(m.reflectance2); delete m.reflectance2; }
    if (m.transmittance !== undefined) { m.transBins = spec(m.transmittance); delete m.transmittance; }
    if (m.tex2 === undefined) m.tex2 = -1;
    if (m.tex === undefined) m.tex = -1;
    this.materials.push(m);
    return this.materials.length - 1;
  }
  /** add an RGBA8 texture {w,h,data}; or draw one with fn(ctx,w,h) */
  tex(t, w, h) {
    if (typeof t === 'function') t = draw(w, h, t);
    this.textures.push(t);
    return this.textures.length - 1;
  }
  emitBins(spd, nits) { return Array.from(emitterBins(spdOf(spd), nits)); }
  /** remember the dominant illuminant for "scene" white balance */
  _illum(spd, weight) { if (weight > this._illumY) { this._illumY = weight; this.illum = spdOf(spd); } }

  // ---------------------------------------------------------------- objects
  _obj(shape, pos, half, rot, mat, extra = {}) {
    const R = rotM(...(rot || [0, 0, 0]));
    const O = [];
    for (let i = 0; i < 3; i++) O.push(R[i][0] * half[0], R[i][1] * half[1], R[i][2] * half[2], pos[i]);
    this.objects.push({ shape, O, mat, ...extra });
    return this.objects.length - 1;
  }
  /** axis-aligned (then rotated) box: size [w,h,d] full extents, pos = centre */
  box(pos, size, mat, rot, extra) { return this._obj('box', pos, size.map((v) => v / 2), rot, mat, extra); }
  /** rectangle of size [w,h]; its textured front faces -Z before rotation (toward a camera looking +Z) */
  quad(pos, size, mat, rot, extra) { return this._obj('quad', pos, [size[0] / 2, size[1] / 2, 1], rot, mat, extra); }
  disk(pos, r, mat, rot, extra) { return this._obj('disk', pos, [r, r, 1], rot, mat, extra); }
  sphere(pos, r, mat, rot, extra) { const rr = Array.isArray(r) ? r : [r, r, r]; return this._obj('sphere', pos, rr, rot, mat, extra); }
  /** cylinder along local Z (length L) — rot [0,90,0] makes it vertical */
  cyl(pos, r, L, mat, rot, extra) { const rr = Array.isArray(r) ? r : [r, r]; return this._obj('cyl', pos, [rr[0], rr[1], L / 2], rot, mat, { caps: true, ...extra }); }
  /** vertical cylinder standing on y0 */
  post(x, y0, z, r, h, mat, extra) { return this.cyl([x, y0 + h / 2, z], r, h, mat, [0, 90, 0], extra); }
  /**
   * smooth union of ellipsoids (rendered by sphere tracing): parts [{ c:[x,y,z], r: number|[rx,ry,rz], rot:[yaw,pitch,roll], k: blend (mm), mat }].
   * Each point takes the material of the nearest part, so e.g. lips blend into skin.
   */
  blob(parts, extra = {}) {
    const P = parts.map((q) => ({ c: q.c, r: Array.isArray(q.r) ? q.r : [q.r, q.r, q.r], R: rotM(...(q.rot || [0, 0, 0])), k: Math.max(0.5, q.k ?? 10), mat: q.mat }));
    this.objects.push({ shape: 'blob', O: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], mat: P[0].mat, blob: { parts: P }, ...extra });
    return this.objects.length - 1;
  }
  /** floor-type quad (facing +Y) */
  floor(pos, size, mat, extra) { return this.quad(pos, size, mat, [0, -90, 0], extra); }

  // ---------------------------------------------------------------- lights
  /**
   * Spherical lamp. opts: { lumens | candela | nits, spd, prof:{dir:[x,y,z], inner, outer (deg half-angles), back, cut:{deg, soft, leak}}, flicker:{hz,duty} }
   * Lumens are for the bare (isotropic) bulb; with a profile, candela sets the on-axis intensity.
   */
  lamp(pos, r, opts = {}) {
    let nits;
    if (opts.nits) nits = opts.nits;
    else if (opts.candela) nits = opts.candela / (Math.PI * r * r * 1e-6);
    else nits = (opts.lumens ?? 800) / (4 * Math.PI) / (Math.PI * r * r * 1e-6);
    const L = this.emitBins(opts.spd || 'A', nits);
    const m = this.mat({ kind: 'emit', emit: L, albedo: [0.8, 0.8, 0.8] });
    const li = this.lights.length;
    const obj = this.sphere(pos, r, m, null, { lightIdx: li, noShadow: true });
    const pc = opts.prof?.cut; // { deg: cut-off elevation, soft: width (deg), leak: fraction above it }
    const prof = opts.prof ? {
      dir: norm(opts.prof.dir), cosIn: Math.cos((opts.prof.inner ?? 30) * D2R), cosOut: Math.cos((opts.prof.outer ?? 60) * D2R), back: opts.prof.back ?? 0,
      cut: pc ? { s0: Math.sin((pc.deg - (pc.soft ?? 0.5) / 2) * D2R), s1: Math.sin((pc.deg + (pc.soft ?? 0.5) / 2) * D2R), leak: pc.leak ?? 0.03 } : null,
    } : null;
    this.lights.push({ type: 'sphere', c: pos, r, L, prof, flicker: opts.flicker || null, obj });
    this._illum(opts.spd || 'A', nits * r * r * (opts.weight ?? 1));
    return li;
  }
  /** rectangular emitter (panel light / softbox / window glow), front faces -Z before rotation. opts: {nits | lumens, spd, twoSided} */
  panel(pos, size, rot, opts = {}) {
    const A = size[0] * size[1] * 1e-6; // m²
    const nits = opts.nits ?? (opts.lumens ?? 2000) / (Math.PI * A * (opts.twoSided ? 2 : 1));
    const L = this.emitBins(opts.spd || 'LED4000', nits);
    const m = this.mat({ kind: 'emit', emit: L });
    const li = this.lights.length;
    const obj = this.quad(pos, size, m, rot, { lightIdx: li, noShadow: true });
    const R = rotM(...(rot || [0, 0, 0]));
    this.lights.push({ type: 'rect', c: pos, ex: apply(R, [size[0] / 2, 0, 0]), ey: apply(R, [0, size[1] / 2, 0]), n: apply(R, [0, 0, -1]), area: size[0] * size[1], L, twoSided: !!opts.twoSided, flicker: opts.flicker || null, obj });
    this._illum(opts.spd || 'LED4000', nits * size[0] * size[1] * 1e-6 * (opts.weight ?? 1));
    return li;
  }
  /** sun: elevation/azimuth in degrees (azimuth 0 = +Z), illuminance on a surface facing the sun (lux) */
  sun(elev, azim, lux = 100000, spd = 'SUN') {
    const dir = dirYP(azim, elev);
    this.sun_ = { dir, cosR: Math.cos(0.2666 * D2R), E: this.emitBins(spd, lux) };
    this._illum(spd, lux * 1e-3);
  }
  /** sky dome: zenith & horizon luminance (cd/m²); ground radiance from ground albedo and sky/sun.
   *  opts.clouds = { cover (0..1), seed, height (mm), tau (optical depth of thick cloud) }: a sunlit cumulus layer */
  sky(zenNits, horNits, opts = {}) {
    const spd = opts.spd || 'SKY';
    const gA = opts.groundAlbedo ?? 0.15;
    const sunE = this.sun_ ? Math.max(0, this.sun_.dir[1]) * (opts.sunLux ?? 0) : 0;
    const gN = (gA * (sunE + Math.PI * 0.5 * (zenNits + horNits))) / Math.PI;
    this.sky_ = { zen: this.emitBins(spd, zenNits), hor: this.emitBins(opts.horSpd || spd, horNits), gnd: this.emitBins('D65', gN), k: opts.k ?? 3, clouds: opts.clouds || null };
    this._illum(spd, (zenNits + horNits) * 0.5 * Math.PI * 1e-3 * (opts.weight ?? 1));
  }

  // ---------------------------------------------------------------- displays
  /**
   * Emissive display with physical sub-pixels.
   * opts: { width (mm), res:[pxW,pxH], tech, layout, nits, r (display px per content px), draw(ctx,w,h),
   *         angular (LCD falloff exponent), flicker:{hz,duty}, coverIor, ar, bezel (mm), body: material }
   */
  display(pos, rot, opts) {
    const lay = LAYOUTS[opts.layout] || LAYOUTS['rgb-stripe'];
    const [pxW, pxH] = opts.res;
    let r = opts.r || 2;
    const lcm = lay.cw * lay.ch === 1 ? 1 : Math.max(lay.cw, lay.ch);
    r = Math.max(lcm, Math.round(r / lcm) * lcm);
    const cw = Math.floor(pxW / r), ch = Math.floor(pxH / r);
    const W = opts.width, Hh = (W * pxH) / pxW;
    const content = displayContent(cw, ch, opts.draw);
    const sp = panelSpectra(opts.tech || 'oled', opts.layout || 'diamond', opts.nits ?? 500);
    const spectra = {};
    for (const c of Object.keys(sp)) spectra[c] = Array.from(binSum(sp[c]));
    const m = this.mat({
      kind: 'display', albedo: [0.012, 0.012, 0.012], layout: opts.layout || 'diamond', pxW: cw * r, pxH: ch * r, cw, ch, content, spectra,
      angular: opts.angular ?? (opts.tech === 'lcd' ? 1.2 : 0), flicker: opts.flicker || null, coverIor: opts.coverIor ?? 1.5, ar: !!opts.ar, rough: 0,
    });
    const R = rotM(...(rot || [0, 0, 0]));
    const off = apply(R, [0, 0, 0.6]);
    this.quad(pos, [W * (cw * r) / pxW, Hh * (ch * r) / pxH], m, rot);
    // body / bezel behind the panel
    const bz = opts.bezel ?? 3, depth = opts.depth ?? 6;
    const body = opts.body ?? this.mat({ albedo: '#111214', coat: { ior: 1.5, rough: 0.25 } });
    this.box([pos[0] + off[0] + apply(R, [0, 0, depth / 2])[0], pos[1] + off[1] + apply(R, [0, 0, depth / 2])[1], pos[2] + off[2] + apply(R, [0, 0, depth / 2])[2]], [W + 2 * bz, Hh + 2 * bz, depth], body, rot);
    return m;
  }

  /** opts.fit = { center, w, h, margin }: the camera backs off along its view direction until w × h mm fills the frame */
  /**
   * Light portal: a window opening (rectangle c ± u ± v, u/v half-extent vectors) through which daylight enters a room;
   * inward = unit normal pointing into the room. Purely a sampling hint: indirect-light rays are aimed through it as
   * well as cosine-distributed (multiple importance sampling), so the result is unchanged but far less noisy.
   */
  portal(c, u, v, inward) { this.portals.push({ c, u, v, n: norm(inward) }); }
  view(name, pos, yaw, pitch = 0, opts = {}) { this.views.push({ name, pos, yaw, pitch, roll: opts.roll || 0, focus: opts.focus ?? null, efl: opts.efl ?? null, fit: opts.fit || null }); }

  build() {
    return {
      type: '3d', id: this.id,
      key: `3d:${this.id}:${JSON.stringify(this.params)}:${Math.random().toString(36).slice(2, 8)}`,
      objects: this.objects, materials: this.materials, textures: this.textures, lights: this.lights,
      sun: this.sun_, sky: this.sky_, portals: this.portals, views: this.views, notes: this.notes, depth: this.depth || 0, chart: this.chart || null,
      illum: this.illum || ILLUMINANTS.D65.spd,
    };
  }
}
function norm(v) { const l = Math.hypot(...v) || 1; return v.map((x) => x / l); }

// ---------------------------------------------------------------- procedural textures
export function woodTex(w = 512, h = 512, base = '#8a5a34', seed = 3) {
  const R = rng(seed);
  return draw(w, h, (c) => {
    c.fillStyle = base; c.fillRect(0, 0, w, h);
    const planks = 6;
    for (let p = 0; p < planks; p++) {
      const y0 = (p * h) / planks;
      c.fillStyle = `rgba(${40 + R() * 40},${20 + R() * 20},0,${0.15 + R() * 0.2})`;
      c.fillRect(0, y0, w, h / planks);
      for (let k = 0; k < 40; k++) {
        c.strokeStyle = `rgba(50,25,8,${0.05 + R() * 0.12})`;
        c.lineWidth = 0.5 + R() * 1.5;
        c.beginPath();
        const yy = y0 + R() * (h / planks);
        c.moveTo(0, yy);
        for (let x = 0; x <= w; x += 32) c.lineTo(x, yy + Math.sin(x * 0.01 + k) * 2 + (R() - 0.5) * 2);
        c.stroke();
      }
      c.fillStyle = 'rgba(30,15,5,0.6)'; c.fillRect(0, y0, w, 1.5);
      const off = R() * w;
      c.fillRect(off, y0, 1.5, h / planks);
    }
  });
}
export function noiseTex(w, h, base, amp = 20, seed = 1, grain = 1) {
  const R = rng(seed);
  return draw(w, h, (c) => {
    c.fillStyle = base; c.fillRect(0, 0, w, h);
    const img = c.getImageData(0, 0, w, h), d = img.data;
    for (let y = 0; y < h; y += grain) for (let x = 0; x < w; x += grain) {
      const n = (R() - 0.5) * amp;
      for (let b = 0; b < grain; b++) for (let a = 0; a < grain; a++) {
        const o = ((y + b) * w + x + a) * 4;
        if (o >= d.length) continue;
        d[o] += n; d[o + 1] += n; d[o + 2] += n;
      }
    }
    c.putImageData(img, 0, 0);
  });
}
export function brickTex(w = 512, h = 512, col = '#9b4a32', mortar = '#bdb5a6', seed = 5) {
  const R = rng(seed);
  return draw(w, h, (c) => {
    c.fillStyle = mortar; c.fillRect(0, 0, w, h);
    const bh = h / 16, bw = w / 6;
    for (let r = 0; r < 16; r++) for (let k = -1; k < 7; k++) {
      const x = k * bw + (r % 2 ? bw / 2 : 0);
      const v = 0.8 + R() * 0.35;
      const base = hex8(col);
      c.fillStyle = `rgb(${base[0] * v},${base[1] * v},${base[2] * v})`;
      c.fillRect(x + 2, r * bh + 2, bw - 4, bh - 4);
    }
  });
}
const hex8 = (h) => hex(h).map((v) => 255 * Math.pow(v, 1 / 2.2));
/** building facade with lit/unlit windows; returns { albedo, emit } textures */
export function facadeTex(cols, rows, seed, litFrac = 0.5, wall = '#6d665e') {
  const R = rng(seed);
  const w = cols * 32, h = rows * 48;
  const lit = [];
  for (let i = 0; i < cols * rows; i++) lit.push(R() < litFrac ? 0.5 + R() * 0.5 : 0);
  const albedo = draw(w, h, (c) => {
    c.fillStyle = wall; c.fillRect(0, 0, w, h);
    for (let r = 0; r < rows; r++) for (let k = 0; k < cols; k++) { c.fillStyle = '#1b1f24'; c.fillRect(k * 32 + 7, r * 48 + 10, 18, 28); }
  });
  const emit = draw(w, h, (c) => {
    c.fillStyle = '#000'; c.fillRect(0, 0, w, h);
    for (let r = 0; r < rows; r++) for (let k = 0; k < cols; k++) {
      const v = lit[r * cols + k];
      if (!v) continue;
      const warm = R() < 0.7;
      const g = Math.round(255 * v);
      c.fillStyle = warm ? `rgb(${g},${Math.round(g * 0.82)},${Math.round(g * 0.55)})` : `rgb(${Math.round(g * 0.85)},${Math.round(g * 0.92)},${g})`;
      c.fillRect(k * 32 + 7, r * 48 + 10, 18, 28);
    }
  });
  return { albedo, emit };
}
export { draw, rng, M };
