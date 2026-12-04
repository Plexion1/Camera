// Spectral 3D light-transport tracer (runs inside workers).
//
// Rays start at the camera's entrance pupil and are traced into a scene of instanced primitives (sphere,
// box, quad, disk, cylinder) with physically based materials. Everything is spectral (21 bins of 20 nm)
// and absolute (W·sr⁻¹·m⁻² per bin), so brightness, colour casts, HDR range and exposure all emerge.
//   • direct light: next-event estimation from sphere/spot/rect lights and the sun (soft shadows,
//     shadow rays pass through glass and partially through meshes / cut-out foliage)
//   • indirect light: multi-bounce diffuse path tracing at a screen-space grid of gather points
//     (deterministic seeds → identical across worker strips), edge-aware interpolation
//   • specular: mirrors/metals, dielectric coats (Fresnel), real glass slabs (double images), rough GGX
//   • emitters: lights, textured emitters, displays with exact sub-pixel area integration
//   • anti-aliasing: S×S sub-samples per pixel + analytic box-filtered periodic patterns (meshes, weaves,
//     stripes, display sub-pixels) using ray differentials → moiré comes out of the sensor sampling
// Every contribution is tagged with the axial depth of its (virtual) image point, so reflections are
// defocused at the right distance. Output: per depth bin, sparse visibility-normalised layer records.
import { M, BASIS_BINS, METALS, XB, YB, ZB } from './bins.js';
import { buildMips } from './cards.js';
import { LAYOUTS } from './display.js';
import { buildSAT, satSum } from './display.js';

let S = null; // compiled scene

// ------------------------------------------------------------------------------------------ small utils
const EPS = 1e-3;
function hash32(a) { a |= 0; a = Math.imul(a ^ (a >>> 16), 0x7feb352d); a = Math.imul(a ^ (a >>> 15), 0x846ca68b); return (a ^ (a >>> 16)) >>> 0; }
const rnd = (seed) => hash32(seed) / 4294967296;
function inv34(O) {
  const [a, b, c, tx, d, e, f, ty, g, h, i, tz] = O;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  const m = [A / det, -(b * i - c * h) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, -(a * f - c * d) / det, C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
  return [m[0], m[1], m[2], -(m[0] * tx + m[1] * ty + m[2] * tz), m[3], m[4], m[5], -(m[3] * tx + m[4] * ty + m[5] * tz), m[6], m[7], m[8], -(m[6] * tx + m[7] * ty + m[8] * tz)];
}
// spectral scratch stack
const STK = Array.from({ length: 512 }, () => new Float64Array(M));
let sp = 0;
const take = () => { const a = STK[sp++]; a.fill(0); return a; };

// ------------------------------------------------------------------------------------------ compile
export function loadScene3D(sc) {
  const textures = (sc.textures || []).map((t) => (t ? { w: t.w, h: t.h, mips: buildMips(t, t.linear !== false) } : null));
  const mats = sc.materials.map((m) => prepMaterial(m));
  const objs = sc.objects.map((o, idx) => {
    const O = o.O, I = inv34(O);
    const sx = Math.hypot(O[0], O[4], O[8]), sy = Math.hypot(O[1], O[5], O[9]), sz = Math.hypot(O[2], O[6], O[10]);
    const zr = o.shape === 'quad' || o.shape === 'disk' ? 0 : 1;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const X of [-1, 1]) for (const Y of [-1, 1]) for (const Z of [-zr, zr]) {
      for (let k = 0; k < 3; k++) {
        const v = O[4 * k] * X + O[4 * k + 1] * Y + O[4 * k + 2] * Z + O[4 * k + 3];
        lo[k] = Math.min(lo[k], v); hi[k] = Math.max(hi[k], v);
      }
    }
    if (o.shape === 'blob') {
      // smooth union of ellipsoids (world space): bounds from the parts plus their blend radius
      const B = o.blob, n = B.parts.length;
      const C = new Float64Array(3 * n), IR = new Float64Array(9 * n), RR = new Float64Array(3 * n), K = new Float64Array(n), MI = new Int32Array(n);
      const blo = [Infinity, Infinity, Infinity], bhi = [-Infinity, -Infinity, -Infinity];
      B.parts.forEach((q, i) => {
        C.set(q.c, 3 * i); RR.set(q.r, 3 * i); K[i] = q.k; MI[i] = q.mat;
        const R = q.R; // rows of the part's rotation; local = Rᵀ·(p − c)
        IR.set([R[0][0], R[1][0], R[2][0], R[0][1], R[1][1], R[2][1], R[0][2], R[1][2], R[2][2]], 9 * i);
        const m = Math.max(...q.r) + q.k;
        for (let k = 0; k < 3; k++) { blo[k] = Math.min(blo[k], q.c[k] - m); bhi[k] = Math.max(bhi[k], q.c[k] + m); }
      });
      const bc = [0, 1, 2].map((k) => (blo[k] + bhi[k]) / 2), br = Math.max(...[0, 1, 2].map((k) => (bhi[k] - blo[k]) / 2));
      return { ...o, idx, I: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], sx: br, sy: br, sz: br, lo: blo, hi: bhi, shapeId: 5, m: mats[o.mat], bl: { n, C, IR, RR, K, MI, bc, br } };
    }
    return { ...o, idx, I, sx, sy, sz, lo, hi, shapeId: { sphere: 0, box: 1, quad: 2, disk: 3, cyl: 4 }[o.shape], m: mats[o.mat] };
  });
  const lights = (sc.lights || []).map((l) => ({ ...l, L: Float64Array.from(l.L), Y: lumY(l.L) }));
  const sun = sc.sun ? { ...sc.sun, E: Float64Array.from(sc.sun.E), Ld: Float64Array.from(sc.sun.E).map((v) => v / (2 * Math.PI * (1 - sc.sun.cosR))), Y: lumY(sc.sun.E) } : null;
  const sky = sc.sky ? { zen: Float64Array.from(sc.sky.zen), hor: Float64Array.from(sc.sky.hor), gnd: Float64Array.from(sc.sky.gnd), k: sc.sky.k ?? 3 } : null;
  if (sky && sc.sky.clouds) sky.cl = buildClouds(sc.sky.clouds, sun, sky);
  // window portals (sampling hint for indirect daylight): centre, unit axes, half sizes, inward normal, area
  const portals = (sc.portals || []).map((q) => {
    const lu = Math.hypot(...q.u), lv = Math.hypot(...q.v);
    return { c: q.c, uh: q.u.map((x) => x / lu), vh: q.v.map((x) => x / lv), lu, lv, n: q.n, A: 4 * lu * lv };
  });
  // portals the sun shines in through (weights ∝ projected area along the sun direction)
  let sunPortal = null;
  if (sun && sun.dir[1] > 0 && portals.length) {
    const w = new Float64Array(portals.length);
    let sw = 0;
    portals.forEach((q, i) => { w[i] = q.A * Math.max(0, -(sun.dir[0] * q.n[0] + sun.dir[1] * q.n[1] + sun.dir[2] * q.n[2])); sw += w[i]; });
    if (sw > 0) { for (let i = 0; i < w.length; i++) w[i] /= sw; sunPortal = { w }; }
  }
  S = { key: sc.key, objs, mats, textures, lights, sun, sky, portals, sunPortal, bvh: buildBVH(objs), lightObj: new Set(lights.map((l) => l.obj)) };
  return true;
}
function lumY(b) { let y = 0; for (let m = 0; m < M; m++) y += YB[m] * b[m]; return y; }

function binsFromRGB(r, g, b, out) {
  // linear sRGB albedo -> reflectance bins via the smooth basis (clamped to [0,1])
  const SRGB_TO_BASIS = S_TB;
  const w0 = Math.max(0, SRGB_TO_BASIS[0][0] * r + SRGB_TO_BASIS[0][1] * g + SRGB_TO_BASIS[0][2] * b);
  const w1 = Math.max(0, SRGB_TO_BASIS[1][0] * r + SRGB_TO_BASIS[1][1] * g + SRGB_TO_BASIS[1][2] * b);
  const w2 = Math.max(0, SRGB_TO_BASIS[2][0] * r + SRGB_TO_BASIS[2][1] * g + SRGB_TO_BASIS[2][2] * b);
  for (let m = 0; m < M; m++) out[m] = Math.min(1, w0 * BASIS_BINS[0][m] + w1 * BASIS_BINS[1][m] + w2 * BASIS_BINS[2][m]);
  return out;
}
import { SRGB_TO_BASIS as S_TB } from './spectra.js';

function prepMaterial(m) {
  const o = { ...m };
  // measured spectral reflectance (bins) wins over an RGB albedo
  o.refl = m.reflBins ? Float64Array.from(m.reflBins) : binsFromRGB(...(m.albedo || [0.5, 0.5, 0.5]), new Float64Array(M));
  if (m.transBins) o.trans = Float64Array.from(m.transBins); // diffuse transmittance (thin leaves, paper, fabric)
  if (m.refl2Bins) o.refl2 = Float64Array.from(m.refl2Bins);
  else if (m.albedo2) o.refl2 = binsFromRGB(...m.albedo2, new Float64Array(M));
  if (m.kind === 'metal') { o.metalR = Float64Array.from(METALS[m.metal || 'silver']); if (m.tint) { const t = binsFromRGB(...m.tint, new Float64Array(M)); for (let k = 0; k < M; k++) o.metalR[k] *= t[k]; } }
  if (m.emit) o.emit = Float64Array.from(m.emit);
  if (m.kind === 'glass') { o.ior = m.ior || 1.52; o.absorb = m.absorb ? Float64Array.from(m.absorb) : null; }
  if (m.kind === 'display') prepDisplay(o);
  o.coatIor = m.coat ? m.coat.ior || 1.5 : 0;
  o.rough = m.coat ? m.coat.rough ?? 0 : m.rough ?? 0;
  return o;
}

// ------------------------------------------------------------------------------------------ BVH
function buildBVH(objs) {
  // binned surface-area-heuristic build: big objects (ground planes, walls) stay near the root and clusters of
  // small ones (leaf cards, books) get tight boxes, so rays visit few nodes
  const idx = objs.map((_, i) => i);
  const nodes = []; // {lo, hi, left, right, start, count}
  const order = [];
  const cen = objs.map((o) => [0, 1, 2].map((k) => 0.5 * (o.lo[k] + o.hi[k])));
  const area = (lo, hi) => { const x = Math.max(0, hi[0] - lo[0]), y = Math.max(0, hi[1] - lo[1]), z = Math.max(0, hi[2] - lo[2]); return x * y + y * z + z * x; };
  const NB = 16;
  function build(list) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const i of list) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], objs[i].lo[k]); hi[k] = Math.max(hi[k], objs[i].hi[k]); }
    const node = { lo, hi, left: -1, right: -1, start: 0, count: 0 };
    const ni = nodes.length; nodes.push(node);
    const leaf = () => { node.start = order.length; node.count = list.length; order.push(...list); return ni; };
    if (list.length <= 2) return leaf();
    const clo = [Infinity, Infinity, Infinity], chi = [-Infinity, -Infinity, -Infinity];
    for (const i of list) for (let k = 0; k < 3; k++) { clo[k] = Math.min(clo[k], cen[i][k]); chi[k] = Math.max(chi[k], cen[i][k]); }
    let best = Infinity, bAx = -1, bSplit = 0;
    for (let ax = 0; ax < 3; ax++) {
      const ext = chi[ax] - clo[ax];
      if (ext <= 1e-9) continue;
      const cnt = new Int32Array(NB), blo = [], bhi = [];
      for (let b = 0; b < NB; b++) { blo.push([Infinity, Infinity, Infinity]); bhi.push([-Infinity, -Infinity, -Infinity]); }
      for (const i of list) {
        const b = Math.min(NB - 1, Math.floor(((cen[i][ax] - clo[ax]) / ext) * NB));
        cnt[b]++;
        for (let k = 0; k < 3; k++) { blo[b][k] = Math.min(blo[b][k], objs[i].lo[k]); bhi[b][k] = Math.max(bhi[b][k], objs[i].hi[k]); }
      }
      // sweep: areas of everything left / right of each bin boundary
      const aL = new Float64Array(NB), nL = new Int32Array(NB);
      let l = [Infinity, Infinity, Infinity], h = [-Infinity, -Infinity, -Infinity], n = 0;
      for (let b = 0; b < NB - 1; b++) { n += cnt[b]; for (let k = 0; k < 3; k++) { l[k] = Math.min(l[k], blo[b][k]); h[k] = Math.max(h[k], bhi[b][k]); } aL[b] = n ? area(l, h) : 0; nL[b] = n; }
      l = [Infinity, Infinity, Infinity]; h = [-Infinity, -Infinity, -Infinity]; n = 0;
      for (let b = NB - 1; b > 0; b--) {
        n += cnt[b]; for (let k = 0; k < 3; k++) { l[k] = Math.min(l[k], blo[b][k]); h[k] = Math.max(h[k], bhi[b][k]); }
        const c = nL[b - 1] * aL[b - 1] + n * (n ? area(l, h) : 0);
        if (nL[b - 1] && n && c < best) { best = c; bAx = ax; bSplit = b; }
      }
    }
    const pa = area(lo, hi);
    if (bAx < 0 || (list.length <= 4 && best >= list.length * pa)) {
      if (list.length <= 4) return leaf();
      // degenerate centroids: fall back to a median split
      list.sort((a2, b2) => cen[a2][0] - cen[b2][0]);
      const m = list.length >> 1;
      node.left = build(list.slice(0, m)); node.right = build(list.slice(m));
      return ni;
    }
    const ext = chi[bAx] - clo[bAx];
    const L = [], R = [];
    for (const i of list) (Math.min(NB - 1, Math.floor(((cen[i][bAx] - clo[bAx]) / ext) * NB)) < bSplit ? L : R).push(i);
    node.left = build(L); node.right = build(R);
    return ni;
  }
  if (idx.length) build(idx);
  const n = nodes.length;
  const B = new Float64Array(6 * n), L = new Int32Array(n), R = new Int32Array(n), ST = new Int32Array(n), CT = new Int32Array(n);
  nodes.forEach((d, i) => { B.set(d.lo, 6 * i); B.set(d.hi, 6 * i + 3); L[i] = d.left; R[i] = d.right; ST[i] = d.start; CT[i] = d.count; });
  return { B, L, R, ST, CT, order: Int32Array.from(order), n };
}

// ------------------------------------------------------------------------------------------ intersection
// Hit record (module-level scratch)
const H = { t: 0, ob: null, lx: 0, ly: 0, lz: 0, face: 0, nx: 0, ny: 0, nz: 0, px: 0, py: 0, pz: 0, mi: -1, m: null };
const STACK = new Int32Array(256), STACKT = new Float64Array(256);

function hitObject(ob, ox, oy, oz, dx, dy, dz, tmin, tmax, rec) {
  const I = ob.I;
  const px = I[0] * ox + I[1] * oy + I[2] * oz + I[3], py = I[4] * ox + I[5] * oy + I[6] * oz + I[7], pz = I[8] * ox + I[9] * oy + I[10] * oz + I[11];
  const qx = I[0] * dx + I[1] * dy + I[2] * dz, qy = I[4] * dx + I[5] * dy + I[6] * dz, qz = I[8] * dx + I[9] * dy + I[10] * dz;
  let t = Infinity, face = 0;
  switch (ob.shapeId) {
    case 0: { // unit sphere
      const a = qx * qx + qy * qy + qz * qz, b = px * qx + py * qy + pz * qz, c = px * px + py * py + pz * pz - 1;
      const disc = b * b - a * c;
      if (disc < 0) return false;
      const s = Math.sqrt(disc);
      let t0 = (-b - s) / a;
      if (t0 <= tmin) t0 = (-b + s) / a;
      if (t0 <= tmin || t0 >= tmax) return false;
      t = t0; break;
    }
    case 1: { // box [-1,1]^3 (slabs, no allocation)
      let t0 = -Infinity, t1 = Infinity, f0 = 0, f1 = 0;
      for (let k = 0; k < 3; k++) {
        const Pk = k === 0 ? px : k === 1 ? py : pz, Qk = k === 0 ? qx : k === 1 ? qy : qz;
        if (Math.abs(Qk) < 1e-15) { if (Pk < -1 || Pk > 1) return false; continue; }
        let ta = (-1 - Pk) / Qk, tb = (1 - Pk) / Qk;
        let fa = -(k + 1), fb = k + 1;
        if (ta > tb) { const x = ta; ta = tb; tb = x; const y = fa; fa = fb; fb = y; }
        if (ta > t0) { t0 = ta; f0 = fa; }
        if (tb < t1) { t1 = tb; f1 = fb; }
        if (t0 > t1) return false;
      }
      if (t0 > tmin && t0 < tmax) { t = t0; face = f0; } else if (t1 > tmin && t1 < tmax) { t = t1; face = f1; } else return false;
      break;
    }
    case 2: case 3: { // quad / disk at z = 0
      if (Math.abs(qz) < 1e-15) return false;
      const t0 = -pz / qz;
      if (t0 <= tmin || t0 >= tmax) return false;
      const x = px + t0 * qx, y = py + t0 * qy;
      if (ob.shapeId === 2 ? (x < -1 || x > 1 || y < -1 || y > 1) : x * x + y * y > 1) return false;
      t = t0; break;
    }
    case 4: { // cylinder x²+y²<=1, |z|<=1, optional caps
      const a = qx * qx + qy * qy, b = px * qx + py * qy, c = px * px + py * py - 1;
      if (a > 1e-15) {
        const disc = b * b - a * c;
        if (disc >= 0) {
          const s = Math.sqrt(disc);
          for (let r = 0; r < 2; r++) {
            const tt = (-b + (r ? s : -s)) / a;
            if (tt > tmin && tt < Math.min(t, tmax)) { const z = pz + tt * qz; if (z >= -1 && z <= 1) { t = tt; face = 0; break; } }
          }
        }
      }
      if (ob.caps && Math.abs(qz) > 1e-15) {
        for (let zc = -1; zc <= 1; zc += 2) {
          const tt = (zc - pz) / qz;
          if (tt > tmin && tt < Math.min(t, tmax)) { const x = px + tt * qx, y = py + tt * qy; if (x * x + y * y <= 1) { t = tt; face = zc; } }
        }
      }
      if (!(t < tmax)) return false;
      break;
    }
    case 5: { // blob: sphere-trace the smooth-union distance field inside its bounds
      const lo = ob.lo, hi = ob.hi;
      let t0 = -Infinity, t1 = Infinity;
      for (let k = 0; k < 3; k++) {
        const Pk = k === 0 ? ox : k === 1 ? oy : oz, Qk = k === 0 ? dx : k === 1 ? dy : dz;
        if (Math.abs(Qk) < 1e-15) { if (Pk < lo[k] || Pk > hi[k]) return false; continue; }
        let ta = (lo[k] - Pk) / Qk, tb = (hi[k] - Pk) / Qk;
        if (ta > tb) { const q = ta; ta = tb; tb = q; }
        if (ta > t0) t0 = ta; if (tb < t1) t1 = tb;
        if (t0 > t1) return false;
      }
      t1 = Math.min(t1, tmax);
      let tt = Math.max(t0, tmin);
      if (tt >= t1) return false;
      // leaving the surface (shadow / reflected rays start on it): step off first
      if (blobSDF(ob.bl, ox + dx * tt, oy + dy * tt, oz + dz * tt) < 0.02) tt += 0.06;
      let ok = false;
      for (let it = 0; it < 200 && tt < t1; it++) {
        const d = blobSDF(ob.bl, ox + dx * tt, oy + dy * tt, oz + dz * tt);
        if (d < 0.004) { ok = true; break; }
        tt += Math.max(0.003, d * 0.9);
      }
      if (!ok || tt >= t1) return false;
      t = tt; face = 0;
      rec.mi = ob.bl.MI[BLOB_NEAR];
      rec.t = t; rec.ob = ob; rec.face = 0; rec.lx = ox + t * dx; rec.ly = oy + t * dy; rec.lz = oz + t * dz;
      return true;
    }
    default: return false;
  }
  rec.mi = -1;
  rec.t = t; rec.ob = ob; rec.face = face;
  rec.lx = px + t * qx; rec.ly = py + t * qy; rec.lz = pz + t * qz;
  return true;
}

/** entry distance of a ray into box o (Infinity if missed or beyond tmax) */
function boxEntry(B, o, ox, oy, oz, ix, iy, iz, tmax) {
  let t0 = (B[o] - ox) * ix, t1 = (B[o + 3] - ox) * ix;
  let tmin = Math.min(t0, t1), tmx = Math.max(t0, t1);
  t0 = (B[o + 1] - oy) * iy; t1 = (B[o + 4] - oy) * iy;
  tmin = Math.max(tmin, Math.min(t0, t1)); tmx = Math.min(tmx, Math.max(t0, t1));
  t0 = (B[o + 2] - oz) * iz; t1 = (B[o + 5] - oz) * iz;
  tmin = Math.max(tmin, Math.min(t0, t1)); tmx = Math.min(tmx, Math.max(t0, t1));
  return tmx >= Math.max(tmin, 0) && tmin < tmax ? Math.max(tmin, 0) : Infinity;
}
function boxHit(B, o, ox, oy, oz, ix, iy, iz, tmax) {
  let t0 = (B[o] - ox) * ix, t1 = (B[o + 3] - ox) * ix;
  let tmin = Math.min(t0, t1), tmx = Math.max(t0, t1);
  t0 = (B[o + 1] - oy) * iy; t1 = (B[o + 4] - oy) * iy;
  tmin = Math.max(tmin, Math.min(t0, t1)); tmx = Math.min(tmx, Math.max(t0, t1));
  t0 = (B[o + 2] - oz) * iz; t1 = (B[o + 5] - oz) * iz;
  tmin = Math.max(tmin, Math.min(t0, t1)); tmx = Math.min(tmx, Math.max(t0, t1));
  return tmx >= Math.max(tmin, 0) && tmin < tmax;
}

/** closest hit along the ray; fills H; returns true on hit */
function intersect(ox, oy, oz, dx, dy, dz, tmax = Infinity, skip = -1) {
  const bv = S.bvh;
  if (!bv.n) return false;
  const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz;
  let best = tmax, found = false, top = 0;
  if (boxEntry(bv.B, 0, ox, oy, oz, ix, iy, iz, best) === Infinity) return false;
  STACK[top] = 0; STACKT[top++] = 0;
  const tmp = TMP;
  while (top) {
    --top;
    const ni = STACK[top];
    if (STACKT[top] >= best) continue; // a closer hit was found after this node was queued
    if (bv.L[ni] < 0) {
      for (let k = bv.ST[ni], e = k + bv.CT[ni]; k < e; k++) {
        const ob = S.objs[bv.order[k]];
        if (ob.idx === skip || ob.invisible) continue;
        if (hitObject(ob, ox, oy, oz, dx, dy, dz, EPS * 1e-3, best, tmp)) { best = tmp.t; found = true; copyHit(tmp, H); }
      }
    } else {
      // visit the nearer child first
      const a = bv.L[ni], b = bv.R[ni];
      const ta = boxEntry(bv.B, 6 * a, ox, oy, oz, ix, iy, iz, best), tb = boxEntry(bv.B, 6 * b, ox, oy, oz, ix, iy, iz, best);
      if (ta <= tb) { if (tb < Infinity) { STACK[top] = b; STACKT[top++] = tb; } if (ta < Infinity) { STACK[top] = a; STACKT[top++] = ta; } }
      else { if (ta < Infinity) { STACK[top] = a; STACKT[top++] = ta; } STACK[top] = b; STACKT[top++] = tb; }
    }
  }
  if (found) finishHit(ox, oy, oz, dx, dy, dz);
  return found;
}
const TMP = { t: 0, ob: null, lx: 0, ly: 0, lz: 0, face: 0, mi: -1 };
function copyHit(a, b) { b.t = a.t; b.ob = a.ob; b.lx = a.lx; b.ly = a.ly; b.lz = a.lz; b.face = a.face; b.mi = a.mi; }

/** smooth-union distance (mm) of a blob's ellipsoids at (x,y,z); sets BLOB_NEAR to the closest part */
let BLOB_NEAR = 0;
function blobSDF(B, x, y, z) {
  const C = B.C, IR = B.IR, RR = B.RR, K = B.K;
  let d = Infinity, bd = Infinity;
  for (let i = 0, n = B.n; i < n; i++) {
    const qx = x - C[3 * i], qy = y - C[3 * i + 1], qz = z - C[3 * i + 2], o = 9 * i;
    const lx = IR[o] * qx + IR[o + 1] * qy + IR[o + 2] * qz, ly = IR[o + 3] * qx + IR[o + 4] * qy + IR[o + 5] * qz, lz = IR[o + 6] * qx + IR[o + 7] * qy + IR[o + 8] * qz;
    const rx = RR[3 * i], ry = RR[3 * i + 1], rz = RR[3 * i + 2];
    const a = lx / rx, b = ly / ry, c = lz / rz, k0 = Math.sqrt(a * a + b * b + c * c);
    const a2 = a / rx, b2 = b / ry, c2 = c / rz, k1 = Math.sqrt(a2 * a2 + b2 * b2 + c2 * c2);
    const e = k1 > 1e-12 ? (k0 * (k0 - 1)) / k1 : -Math.min(rx, ry, rz);
    if (e < bd) { bd = e; BLOB_NEAR = i; }
    if (d === Infinity) d = e;
    else { const k = K[i], h = Math.max(k - Math.abs(d - e), 0) / k; d = Math.min(d, e) - h * h * k * 0.25; }
  }
  return d;
}
function finishHit(ox, oy, oz, dx, dy, dz) {
  const ob = H.ob, I = ob.I;
  H.px = ox + H.t * dx; H.py = oy + H.t * dy; H.pz = oz + H.t * dz;
  let nlx = 0, nly = 0, nlz = 0;
  switch (ob.shapeId) {
    case 0: nlx = H.lx; nly = H.ly; nlz = H.lz; break;
    case 1: { const a = Math.abs(H.face) - 1, s = Math.sign(H.face); if (a === 0) nlx = s; else if (a === 1) nly = s; else nlz = s; break; }
    case 2: case 3: nlz = 1; break;
    case 4: if (H.face === 0) { nlx = H.lx; nly = H.ly; } else nlz = H.face; break;
    case 5: { const B = ob.bl, e = 0.02, x = H.lx, y = H.ly, z = H.lz;
      nlx = blobSDF(B, x + e, y, z) - blobSDF(B, x - e, y, z); nly = blobSDF(B, x, y + e, z) - blobSDF(B, x, y - e, z); nlz = blobSDF(B, x, y, z + e) - blobSDF(B, x, y, z - e); break; }
  }
  H.m = H.mi >= 0 ? S.mats[H.mi] : ob.m;
  let nx = I[0] * nlx + I[4] * nly + I[8] * nlz, ny = I[1] * nlx + I[5] * nly + I[9] * nlz, nz = I[2] * nlx + I[6] * nly + I[10] * nlz;
  const l = Math.hypot(nx, ny, nz) || 1;
  H.nx = nx / l; H.ny = ny / l; H.nz = nz / l;
}

/** planar/uv coordinates of the current hit: sets P.u, P.v (0..1), P.a, P.b (mm from the face centre), P.ha, P.hb (half sizes), P.ia, P.ib (local axes) */
const P = { u: 0, v: 0, a: 0, b: 0, ha: 1, hb: 1, ia: 0, ib: 1, curved: false };
function planarCoords() {
  const ob = H.ob;
  P.curved = false;
  switch (ob.shapeId) {
    case 0: {
      P.u = 0.5 + Math.atan2(H.lx, H.lz) / (2 * Math.PI); P.v = Math.acos(Math.max(-1, Math.min(1, H.ly))) / Math.PI;
      P.a = (P.u - 0.5) * 2 * Math.PI * ob.sx; P.b = (0.5 - P.v) * Math.PI * ob.sy; P.ha = Math.PI * ob.sx; P.hb = 0.5 * Math.PI * ob.sy; P.curved = true; P.ia = 0; P.ib = 1; break;
    }
    case 1: {
      const a = Math.abs(H.face) - 1;
      let c1, c2, s1, s2;
      if (a === 0) { c1 = H.lz * Math.sign(H.face); c2 = H.ly; s1 = ob.sz; s2 = ob.sy; P.ia = 2; P.ib = 1; }
      else if (a === 1) { c1 = H.lx; c2 = -H.lz * Math.sign(H.face); s1 = ob.sx; s2 = ob.sz; P.ia = 0; P.ib = 2; }
      else { c1 = -H.lx * Math.sign(H.face); c2 = H.ly; s1 = ob.sx; s2 = ob.sy; P.ia = 0; P.ib = 1; }
      P.u = (c1 + 1) / 2; P.v = (1 - c2) / 2; P.a = c1 * s1; P.b = c2 * s2; P.ha = s1; P.hb = s2; break;
    }
    case 2: case 3: P.u = (H.lx + 1) / 2; P.v = (1 - H.ly) / 2; P.a = H.lx * ob.sx; P.b = H.ly * ob.sy; P.ha = ob.sx; P.hb = ob.sy; P.ia = 0; P.ib = 1; break;
    case 5: {
      const B = ob.bl, x = H.lx - B.bc[0], y = H.ly - B.bc[1], z = H.lz - B.bc[2], r = Math.hypot(x, y, z) || 1;
      P.u = 0.5 + Math.atan2(x, z) / (2 * Math.PI); P.v = Math.acos(Math.max(-1, Math.min(1, y / r))) / Math.PI;
      P.a = (P.u - 0.5) * 2 * Math.PI * B.br; P.b = (0.5 - P.v) * Math.PI * B.br; P.ha = Math.PI * B.br; P.hb = 0.5 * Math.PI * B.br; P.curved = true; P.ia = 0; P.ib = 1; break;
    }
    case 4:
      if (H.face === 0) { P.u = 0.5 + Math.atan2(H.lx, H.ly) / (2 * Math.PI); P.v = (1 - H.lz) / 2; P.a = (P.u - 0.5) * 2 * Math.PI * ob.sx; P.b = H.lz * ob.sz; P.ha = Math.PI * ob.sx; P.hb = ob.sz; P.curved = true; }
      else { P.u = (H.lx + 1) / 2; P.v = (1 - H.ly) / 2; P.a = H.lx * ob.sx; P.b = H.ly * ob.sy; P.ha = ob.sx; P.hb = ob.sy; }
      P.ia = 0; P.ib = 1; break;
  }
}

// ------------------------------------------------------------------------------------------ footprint (ray differentials)
// aux rays: [ox,oy,oz,dx,dy,dz] x 2 ; footprint vectors (world) e1, e2 at the hit; converted to the face's planar mm axes.
const FP = { a1: 0, b1: 0, a2: 0, b2: 0, wa: 0, wb: 0, area: 0 };
function footprint(aux) {
  FP.a1 = FP.b1 = FP.a2 = FP.b2 = 0; FP.wa = FP.wb = 1e-6; FP.area = 1e-12;
  if (!aux) return;
  const nx = H.nx, ny = H.ny, nz = H.nz;
  const I = H.ob.I;
  const sc = [H.ob.sx, H.ob.sy, H.ob.sz];
  for (let r = 0; r < 2; r++) {
    const o = r * 6;
    const den = aux[o + 3] * nx + aux[o + 4] * ny + aux[o + 5] * nz;
    let ex, ey, ez;
    if (Math.abs(den) < 1e-9) { ex = ey = ez = 1e3; }
    else {
      const t = ((H.px - aux[o]) * nx + (H.py - aux[o + 1]) * ny + (H.pz - aux[o + 2]) * nz) / den;
      ex = aux[o] + t * aux[o + 3] - H.px; ey = aux[o + 1] + t * aux[o + 4] - H.py; ez = aux[o + 2] + t * aux[o + 5] - H.pz;
    }
    // to local object axes (direction only), then scale to mm along the face axes
    const lx = I[0] * ex + I[1] * ey + I[2] * ez, ly = I[4] * ex + I[5] * ey + I[6] * ez, lz = I[8] * ex + I[9] * ey + I[10] * ez;
    const L = [lx, ly, lz];
    let a = L[P.ia] * sc[P.ia], b = L[P.ib] * sc[P.ib];
    if (P.curved) { const len = Math.hypot(ex, ey, ez); a = r === 0 ? len : 0; b = r === 0 ? 0 : len; }
    if (r === 0) { FP.a1 = a; FP.b1 = b; } else { FP.a2 = a; FP.b2 = b; }
  }
  const area = Math.abs(FP.a1 * FP.b2 - FP.a2 * FP.b1) + 1e-12;
  const ba = Math.abs(FP.a1) + Math.abs(FP.a2) + 1e-9, bb = Math.abs(FP.b1) + Math.abs(FP.b2) + 1e-9;
  // equal-area axis-aligned box with the parallelogram's aspect (keeps the DC term exact)
  FP.wa = Math.sqrt((area * ba) / bb); FP.wb = area / FP.wa; FP.area = area;
}
function propagateAux(aux, px, py, pz, nx, ny, nz, mode, eta) {
  // planar-interface approximation: move aux origins to the tangent plane, then reflect/refract their dirs
  if (!aux) return null;
  const out = new Float64Array(12);
  for (let r = 0; r < 2; r++) {
    const o = r * 6;
    const dx = aux[o + 3], dy = aux[o + 4], dz = aux[o + 5];
    const den = dx * nx + dy * ny + dz * nz;
    const t = Math.abs(den) < 1e-12 ? 0 : ((px - aux[o]) * nx + (py - aux[o + 1]) * ny + (pz - aux[o + 2]) * nz) / den;
    out[o] = aux[o] + t * dx; out[o + 1] = aux[o + 1] + t * dy; out[o + 2] = aux[o + 2] + t * dz;
    if (mode === 'refl') { const k = 2 * den; out[o + 3] = dx - k * nx; out[o + 4] = dy - k * ny; out[o + 5] = dz - k * nz; }
    else if (mode === 'refr') {
      const c = -den, k = 1 - eta * eta * (1 - c * c);
      if (k < 0) { out[o + 3] = dx; out[o + 4] = dy; out[o + 5] = dz; }
      else { const f = eta * c - Math.sqrt(k); out[o + 3] = eta * dx + f * nx; out[o + 4] = eta * dy + f * ny; out[o + 5] = eta * dz + f * nz; }
    } else { out[o + 3] = dx; out[o + 4] = dy; out[o + 5] = dz; }
  }
  return out;
}

// ------------------------------------------------------------------------------------------ textures & patterns
const T4 = new Float64Array(4), T4b = new Float64Array(4);
function texFetch(texId, u, v, footU, footV, out) {
  const T = S.textures[texId];
  if (!T) { out[0] = out[1] = out[2] = out[3] = 1; return out; }
  u -= Math.floor(u); v -= Math.floor(v);
  const fx = footU * T.w, fy = footV * T.h;
  const lod = Math.max(0, Math.log2(Math.max(fx, fy, 1e-9)));
  const l0 = Math.min(T.mips.length - 1, Math.floor(lod)), l1 = Math.min(T.mips.length - 1, l0 + 1), lt = Math.min(1, lod - Math.floor(lod));
  bil(T.mips[l0], u, v, out);
  if (lt > 0 && l1 !== l0) { bil(T.mips[l1], u, v, T4b); for (let k = 0; k < 4; k++) out[k] = out[k] * (1 - lt) + T4b[k] * lt; }
  return out;
}
function bil(L, u, v, out) {
  const w = L.w, h = L.h, d = L.d;
  let x = u * w - 0.5, y = v * h - 0.5;
  const x0 = Math.floor(x), y0 = Math.floor(y), tx = x - x0, ty = y - y0;
  const X0 = ((x0 % w) + w) % w, X1 = (X0 + 1) % w, Y0 = Math.min(h - 1, Math.max(0, y0)), Y1 = Math.min(h - 1, Math.max(0, y0 + 1));
  const a = (Y0 * w + X0) * 4, b = (Y0 * w + X1) * 4, c = (Y1 * w + X0) * 4, e = (Y1 * w + X1) * 4;
  for (let k = 0; k < 4; k++) out[k] = d[a + k] * (1 - tx) * (1 - ty) + d[b + k] * tx * (1 - ty) + d[c + k] * (1 - tx) * ty + d[e + k] * tx * ty;
}
/** fraction of [x0, x1) covered by the periodic set ∪ [k·p + a, k·p + b) (exact box filter) */
function periodicFrac(x0, x1, p, a, b) {
  const G = (x) => { const n = Math.floor(x / p); return n * (b - a) + Math.min(b - a, Math.max(0, x - n * p - a)); };
  const w = x1 - x0;
  if (w <= 1e-12) { const r = x0 - Math.floor(x0 / p) * p; return r >= a && r < b ? 1 : 0; }
  return (G(x1) - G(x0)) / w;
}
/** pattern value (fraction of colour B / coverage) over the footprint box centred at (A, Bc) */
/** fraction of [x0, x1] inside [lo, hi] (box filter; a point sample when the footprint is empty) */
function spanFrac(x0, x1, lo, hi) {
  const w = x1 - x0;
  if (w <= 1e-12) return x0 >= lo && x0 < hi ? 1 : 0;
  return Math.max(0, Math.min(x1, hi) - Math.max(x0, lo)) / w;
}
function patternCover(pt, A, B, wa, wb) {
  if (pt.type === 'star') {
    // Siemens star / converging-line wedge: pt.n spokes (pt.n may be fractional for a wedge cut from a far-off star)
    const x = A - (pt.cx || 0), y = B - (pt.cy || 0), r = Math.hypot(x, y);
    if (pt.r0 && r < pt.r0) return pt.mid ?? 0.5;
    const per = (2 * Math.PI) / pt.n, th = Math.atan2(y, x) + (pt.phase || 0);
    const hw = (0.5 * Math.sqrt(Math.max(wa * wb, 1e-18))) / Math.max(r, 1e-9); // footprint in angle
    return periodicFrac(th - hw, th + hw, per, 0, per / 2);
  }
  if (pt.type === 'chirp') {
    // bars across local a whose period sweeps geometrically from p0 (a = -L/2) to p1 (a = +L/2)
    const L = pt.L, r = pt.p1 / pt.p0, lr = Math.log(r);
    const cyc = (a) => { const t = Math.max(0, Math.min(1, a / L + 0.5)); return (L / pt.p0) * (1 - Math.pow(r, -t)) / lr; };
    return periodicFrac(cyc(A - wa / 2), cyc(A + wa / 2), 1, 0, 0.5);
  }
  if (pt.type === 'rect') {
    // a rotated rectangle (slanted-edge target), exact box-filtered coverage
    const c = Math.cos(pt.angle || 0), s = Math.sin(pt.angle || 0);
    const x = c * (A - (pt.cx || 0)) + s * (B - (pt.cy || 0)), y = -s * (A - (pt.cx || 0)) + c * (B - (pt.cy || 0));
    const ha = Math.abs(c) * wa / 2 + Math.abs(s) * wb / 2, hb = Math.abs(s) * wa / 2 + Math.abs(c) * wb / 2;
    const f = Math.sqrt((wa * wb) / Math.max(1e-18, 4 * ha * hb));
    return spanFrac(x - ha * f, x + ha * f, -pt.w / 2, pt.w / 2) * spanFrac(y - hb * f, y + hb * f, -pt.h / 2, pt.h / 2);
  }
  let a = A, b = B, ha = wa / 2, hb = wb / 2;
  if (pt.angle) {
    const c = Math.cos(pt.angle), s = Math.sin(pt.angle);
    a = c * A + s * B; b = -s * A + c * B;
    const na = Math.abs(c) * ha + Math.abs(s) * hb, nb = Math.abs(s) * ha + Math.abs(c) * hb;
    // keep area: shrink the bounding box to the original area
    const f = Math.sqrt((ha * hb) / Math.max(1e-18, na * nb)); ha = na * f; hb = nb * f;
  }
  const px = pt.pitch, py = pt.pitchY || pt.pitch;
  const fx = periodicFrac(a - ha, a + ha, px, 0, pt.wire), fy = periodicFrac(b - hb, b + hb, py, 0, pt.wireY ?? pt.wire);
  switch (pt.type) {
    case 'mesh': return 1 - (1 - fx) * (1 - fy); // wires along both axes
    case 'lines': return fx; // parallel wires / stripes / slats
    case 'checker': return fx * (1 - fy) + (1 - fx) * fy;
    case 'weave': return fx * fy + 0.5 * ((1 - fx) * fy + fx * (1 - fy)); // over/under approximation
    default: return 0;
  }
}

// ------------------------------------------------------------------------------------------ displays
function prepDisplay(o) {
  const lay = LAYOUTS[o.layout] || LAYOUTS['rgb-stripe'];
  o.lay = lay;
  o.hasW = lay.em.some((e) => e.c === 'W');
  o.nc = o.hasW ? 4 : 3;
  const cw = o.cw, ch = o.ch;
  o.r = o.pxW / cw; // display pixels per content pixel (integer multiple of the layout cell)
  // content per channel (with W split for WRGB)
  const nc = o.nc;
  const C = new Float32Array(cw * ch * nc);
  for (let i = 0; i < cw * ch; i++) {
    let r = o.content[3 * i], g = o.content[3 * i + 1], b = o.content[3 * i + 2];
    if (o.hasW) { const w = Math.min(r, g, b); C[i * 4 + 3] = w; r -= w; g -= w; b -= w; }
    C[i * nc] = r; C[i * nc + 1] = g; C[i * nc + 2] = b;
  }
  o.C = C;
  o.sats = [];
  for (let c = 0; c < nc; c++) { const a = new Float64Array(cw * ch); for (let i = 0; i < cw * ch; i++) a[i] = C[i * nc + c]; o.sats.push(buildSAT(a, cw, ch)); }
  o.ems = lay.em.map((e) => ({ ch: { R: 0, G: 1, B: 2, W: 3 }[e.c], rects: e.r }));
  o.spec = ['R', 'G', 'B', 'W'].map((c) => (o.spectra[c] ? Float64Array.from(o.spectra[c]) : null));
}
const DSUM = new Float64Array(4);
/** average emitter drive per channel over the footprint [X0,X1)x[Y0,Y1) (display-pixel units) */
function displayDrive(d, X0, X1, Y0, Y1, out) {
  out[0] = out[1] = out[2] = out[3] = 0;
  const W = d.pxW, Hh = d.pxH;
  const cx0 = Math.max(0, X0), cx1 = Math.min(W, X1), cy0 = Math.max(0, Y0), cy1 = Math.min(Hh, Y1);
  if (cx1 <= cx0 || cy1 <= cy0) return out;
  const area = Math.max(1e-12, (X1 - X0) * (Y1 - Y0));
  const r = d.r, lay = d.lay, pw = lay.cw, ph = lay.ch;
  const a0 = Math.floor(cx0 / r), a1 = Math.floor((cx1 - 1e-9) / r), b0 = Math.floor(cy0 / r), b1 = Math.floor((cy1 - 1e-9) / r);
  const nc = d.nc;
  if ((a1 - a0 + 1) * (b1 - b0 + 1) <= 9) {
    for (let b = b0; b <= b1; b++) {
      const ya = Math.max(cy0, b * r), yb = Math.min(cy1, (b + 1) * r);
      for (let a = a0; a <= a1; a++) {
        const xa = Math.max(cx0, a * r), xb = Math.min(cx1, (a + 1) * r);
        const o = (b * d.cw + a) * nc;
        for (const e of d.ems) {
          const v = d.C[o + e.ch];
          if (!v) continue;
          let s = 0;
          for (const rc of e.rects) s += periodicFrac(xa, xb, pw, rc[0], rc[2]) * (xb - xa) * periodicFrac(ya, yb, ph, rc[1], rc[3]) * (yb - ya);
          out[e.ch] += v * s;
        }
      }
    }
  } else {
    // content average via SAT (exact for the piecewise-constant content) x exact periodic emitter overlap
    const ox = {}, oy = {};
    const avg = [];
    for (let c = 0; c < nc; c++) avg.push(contentIntegral(d.sats[c], cx0 / r, cx1 / r, cy0 / r, cy1 / r) * r * r / ((cx1 - cx0) * (cy1 - cy0)));
    for (const e of d.ems) {
      let s = 0;
      for (const rc of e.rects) s += periodicFrac(cx0, cx1, pw, rc[0], rc[2]) * periodicFrac(cy0, cy1, ph, rc[1], rc[3]);
      out[e.ch] += avg[e.ch] * s * (cx1 - cx0) * (cy1 - cy0);
    }
  }
  for (let c = 0; c < 4; c++) out[c] /= area;
  return out;
}
function contentIntegral(sat, x0, x1, y0, y1) {
  // exact integral of piecewise-constant data over [x0,x1)x[y0,y1) in cell units
  const i0 = Math.floor(x0), i1 = Math.floor(x1 - 1e-12), j0 = Math.floor(y0), j1 = Math.floor(y1 - 1e-12);
  const wx = (i) => Math.min(x1, i + 1) - Math.max(x0, i), wy = (j) => Math.min(y1, j + 1) - Math.max(y0, j);
  let s = 0;
  const rowsum = (j, w) => {
    if (i0 === i1) return w * wx(i0) * satSum(sat, i0, i0 + 1, j, j + 1);
    return w * (wx(i0) * satSum(sat, i0, i0 + 1, j, j + 1) + wx(i1) * satSum(sat, i1, i1 + 1, j, j + 1) + satSum(sat, i0 + 1, i1, j, j + 1));
  };
  if (j0 === j1) return rowsum(j0, wy(j0));
  s += rowsum(j0, wy(j0)) + rowsum(j1, wy(j1));
  if (j1 > j0 + 1) {
    if (i0 === i1) s += wx(i0) * satSum(sat, i0, i0 + 1, j0 + 1, j1);
    else s += wx(i0) * satSum(sat, i0, i0 + 1, j0 + 1, j1) + wx(i1) * satSum(sat, i1, i1 + 1, j0 + 1, j1) + satSum(sat, i0 + 1, i1, j0 + 1, j1);
  }
  return s;
}

// ------------------------------------------------------------------------------------------ sky & lights
// ------------------------------------------------------------------------------------------ clouds
// A layer of cumulus at height H: optical depth from a tileable fBm field. Each cloud pixel is a slab lit by the
// actual sun (its spectrum and direction) and the sky: diffuse transmission through the base (two-stream,
// T = 1/(1 + 0.75·τ·(1−g))), reflection from sunlit sides, and Henyey–Greenstein forward scattering that makes
// thin edges near the sun glow (silver linings). Far clouds fade into the horizon haze.
function buildClouds(o, sun, sky) {
  const N = 512, g = new Float32Array(N * N), R = rng32(o.seed ?? 7);
  const oct = [[4, 1], [8, 0.5], [16, 0.28], [32, 0.15], [64, 0.08]];
  for (const [f, a] of oct) {
    const L = new Float32Array(f * f); for (let i = 0; i < L.length; i++) L[i] = R();
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const u = (x / N) * f, v = (y / N) * f, i0 = Math.floor(u), j0 = Math.floor(v);
      let tx = u - i0, ty = v - j0; tx = tx * tx * (3 - 2 * tx); ty = ty * ty * (3 - 2 * ty);
      const i1 = (i0 + 1) % f, j1 = (j0 + 1) % f;
      const val = L[j0 * f + i0] * (1 - tx) * (1 - ty) + L[j0 * f + i1] * tx * (1 - ty) + L[j1 * f + i0] * (1 - tx) * ty + L[j1 * f + i1] * tx * ty;
      g[y * N + x] += a * val;
    }
  }
  let lo = Infinity, hi = -Infinity; for (const v of g) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  for (let i = 0; i < g.length; i++) g[i] = (g[i] - lo) / (hi - lo);
  // threshold so that `cover` of the sky is cloud
  const sorted = Float32Array.from(g).sort();
  const cover = Math.min(0.95, Math.max(0.02, o.cover ?? 0.3));
  const thr = sorted[Math.floor((1 - cover) * (sorted.length - 1))];
  const cl = { g, N, tile: o.tile ?? 14e6, H: o.height ?? 1.6e6, thr, soft: (1 - thr) * 0.55, tau: o.tau ?? 40, ox: 0, oz: 0, fade: o.fade ?? 30e6,
    sunE: sun ? sun.E : null, sunDir: sun ? sun.dir : [0, 1, 0], amb: new Float64Array(M) };
  for (let m = 0; m < M; m++) cl.amb[m] = 0.5 * (sky.zen[m] + sky.hor[m]);
  // mean optical depth where it is cloudy (for the smoothed sky seen by diffuse indirect rays)
  { let sT = 0, nT = 0; for (let i = 0; i < g.length; i += 7) { const d = (g[i] - thr) / ((1 - thr) * 0.55); if (d > 0) { sT += (o.tau ?? 40) * Math.min(1, d) ** 2; nT++; } } cl.tauMean = nT ? sT / nT : 0; cl.cover = cover; }
  // the sun is in a gap (the scene's direct sunlight assumes a clear line of sight)
  if (sun && sun.dir[1] > 0.01) {
    for (let k = 0; k < 400; k++) {
      let worst = 0;
      for (let a = 0; a < 9; a++) {
        const e = a ? 0.03 : 0, ph = a * 0.785;
        const dx = sun.dir[0] + e * Math.cos(ph), dy = Math.max(0.01, sun.dir[1] + e * Math.sin(ph)), dz = sun.dir[2] - e * Math.cos(ph) * 0.5;
        worst = Math.max(worst, cloudTau(cl, dx, dy, dz));
      }
      if (worst <= 0) break;
      cl.ox = R() * cl.tile; cl.oz = R() * cl.tile;
    }
  }
  return cl;
}
function rng32(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function cloudField(cl, X, Z) {
  const N = cl.N, u = (((X / cl.tile) % 1) + 1) % 1 * N, v = (((Z / cl.tile) % 1) + 1) % 1 * N;
  const i0 = Math.floor(u), j0 = Math.floor(v), tx = u - i0, ty = v - j0, i1 = (i0 + 1) % N, j1 = (j0 + 1) % N, g = cl.g;
  return g[j0 * N + i0] * (1 - tx) * (1 - ty) + g[j0 * N + i1] * tx * (1 - ty) + g[j1 * N + i0] * (1 - tx) * ty + g[j1 * N + i1] * tx * ty;
}
/** vertical optical depth of the cloud layer along a ray direction (0 = clear) */
function cloudTau(cl, dx, dy, dz) {
  if (dy <= 0.004) return 0;
  const s = cl.H / dy, X = dx * s + cl.ox, Z = dz * s + cl.oz;
  // fine detail: the same field 9× smaller, so edges stay ragged when zoomed in
  const f = cloudField(cl, X, Z) + 0.12 * (cloudField(cl, X * 9.13 + 1e6, Z * 9.13) - 0.5);
  const d = (f - cl.thr) / cl.soft;
  return d <= 0 ? 0 : cl.tau * Math.min(1, d) * Math.min(1, d);
}
const CLOUD_G = 0.75;
function cloudOver(cl, dx, dy, dz, out, smooth) {
  // smooth: diffuse indirect rays see the layer's average (coverage × mean cloud) instead of individual clouds;
  // the light a wall receives from a cloudy sky barely depends on where each cloud is, but sampling them is noisy
  const tau = smooth ? cl.tauMean : cloudTau(cl, dx, dy, dz);
  if (tau <= 0) return;
  const s = cl.H / dy;
  const mu = Math.max(0.05, dy);
  const alpha = (1 - Math.exp(-tau / mu)) * Math.exp(-s / cl.fade) * (smooth ? cl.cover : 1); // opacity (far clouds sink into the haze)
  if (alpha <= 1e-4) return;
  const sd = cl.sunDir, mu0 = Math.max(0, sd[1]);
  const cosT = dx * sd[0] + dy * sd[1] + dz * sd[2];
  const T = 1 / (1 + 0.75 * tau * (1 - CLOUD_G)); // diffuse transmission of the slab
  // seen from below (base: transmitted sunlight) vs. near the horizon (sides: reflected sunlight, if facing the sun)
  const side = Math.exp(-dy / 0.12);
  const base = T * mu0, lit = (1 - T) * Math.max(0.06, 0.5 - 0.5 * cosT);
  const hg = (1 - CLOUD_G * CLOUD_G) / Math.pow(1 + CLOUD_G * CLOUD_G - 2 * CLOUD_G * cosT, 1.5); // HG phase × 4π
  const fwd = (hg / (4 * Math.PI)) * Math.exp(-0.35 * tau) * Math.PI; // single scattering, thin parts only (×π: in E/π units)
  const kSun = ((1 - side) * base + side * lit + fwd) / Math.PI;
  const E = cl.sunE;
  // with a sun the layer is lit by it plus the clear sky; without one (overcast scenes) the sky luminance given for
  // the scene already is the overcast's, so the clouds keep it, only a little darker where they are thickest
  const kAmb = E ? 0.35 + 0.45 * T : 0.8 + 0.4 * T;
  for (let m = 0; m < M; m++) {
    const Lc = (E ? E[m] * kSun : 0) + cl.amb[m] * kAmb;
    out[m] = out[m] * (1 - alpha) + Lc * alpha;
  }
}

function skyRadiance(dx, dy, dz, out, withSun) {
  out.fill(0);
  const sk = S.sky;
  if (sk) {
    if (dy >= 0) { const t = Math.pow(1 - dy, sk.k); for (let m = 0; m < M; m++) out[m] = sk.zen[m] * (1 - t) + sk.hor[m] * t; }
    else { const t = Math.min(1, -dy * 8); for (let m = 0; m < M; m++) out[m] = sk.hor[m] * (1 - t) + sk.gnd[m] * t; }
    if (sk.cl && dy > 0.004) cloudOver(sk.cl, dx, dy, dz, out, !withSun);
  }
  const sun = S.sun;
  if (withSun && sun && dx * sun.dir[0] + dy * sun.dir[1] + dz * sun.dir[2] >= sun.cosR) for (let m = 0; m < M; m++) out[m] += sun.Ld[m];
  return out;
}
function profileFactor(l, wx, wy, wz) {
  // spot/beam profile of a light for emission direction w (unit, away from the light)
  const p = l.prof;
  if (!p) return 1;
  const c = wx * p.dir[0] + wy * p.dir[1] + wz * p.dir[2];
  if (c >= p.cosIn) return cutFactor(p, wy);
  if (c <= p.cosOut) return (p.back ?? 0) * cutFactor(p, wy);
  const t = (c - p.cosOut) / (p.cosIn - p.cosOut);
  return ((p.back ?? 0) + (1 - (p.back ?? 0)) * t * t * (3 - 2 * t)) * cutFactor(p, wy);
}
/** headlamp cut-off: above a world elevation the beam drops to a small leak (sy = sine of the emission elevation) */
export function cutFactor(p, sy) {
  const k = p.cut;
  if (!k) return 1;
  const t = Math.max(0, Math.min(1, (sy - k.s0) / (k.s1 - k.s0)));
  return 1 - (1 - k.leak) * t * t * (3 - 2 * t);
}
/** transmittance along a shadow ray (glass passes, meshes/cut-outs partially); 0 if blocked */
function shadowT(ox, oy, oz, dx, dy, dz, tmax, skipObj, Tout) {
  let tr = 1, oX = ox, oY = oy, oZ = oz, left = tmax;
  for (let it = 0; it < 24; it++) {
    if (!intersect(oX, oY, oZ, dx, dy, dz, left, skipObj)) return tr;
    const m = H.m;
    if (H.ob.idx === skipObj) return tr;
    if (H.ob.noShadow) { /* pass */ }
    else if (m.kind === 'glass') { tr *= m.shadowT ?? 0.9; if (Tout && m.absorb) for (let k = 0; k < M; k++) Tout[k] *= m.absorb[k]; }
    else if (m.pattern && m.pattern.see) { planarCoords(); tr *= 1 - patternCover(m.pattern, P.a, P.b, 0, 0); }
    else if (m.alphaTex) { planarCoords(); const rp = H.ob.rep || m.rep; texFetch(m.tex, P.u * (rp ? rp[0] : 1), P.v * (rp ? rp[1] : 1), 0, 0, T4); tr *= 1 - T4[3]; }
    else return 0;
    if (tr < 1e-4) return 0;
    oX = H.px + dx * EPS; oY = H.py + dy * EPS; oZ = H.pz + dz * EPS; left -= H.t + EPS;
    if (left <= 0) return tr;
  }
  return tr;
}

// shading context (per sub-sample), set by the caller
const CTX = { alphaN: 0, curW: 1, rrc: 0, rr: false, rowFactor: null, row: 0, nShadow: 8, nRect: 2, jit: [0.5, 0.5], seed: 0, gather: null, quality: 1, thru: 0 };
const LCAND = []; // light ranking scratch

/** Direct illumination (diffuse, ρ/π·E) and GGX coat highlights at the current hit, added to out (radiance bins). */
function directLight(px, py, pz, nx, ny, nz, vx, vy, vz, refl, coat, rough, out, flick = true, skipObj = -1) {
  const lights = S.lights;
  LCAND.length = 0;
  for (let i = 0; i < lights.length; i++) {
    const l = lights[i];
    let lx, ly, lz, est;
    if (l.type === 'sphere') { lx = l.c[0] - px; ly = l.c[1] - py; lz = l.c[2] - pz; const d2 = lx * lx + ly * ly + lz * lz; const d = Math.sqrt(d2); const c = (lx * nx + ly * ny + lz * nz) / d; if (c < -l.r / d) continue; est = (l.Y * l.r * l.r * Math.max(0.05, c)) / d2; }
    else { lx = l.c[0] - px; ly = l.c[1] - py; lz = l.c[2] - pz; const d2 = lx * lx + ly * ly + lz * lz + 1e-9; est = (l.Y * l.area) / d2; if (lx * l.n[0] + ly * l.n[1] + lz * l.n[2] > 0 && !l.twoSided) continue; }
    if (est <= 0) continue;
    LCAND.push([est, i]);
  }
  // faint paths (seen after weak reflections, rough-reflection samples) get fewer exact shadow rays: the brightest
  // lights are still tested individually, the rest share one visibility test
  const nSh = CTX.curW < 0.03 ? 1 : CTX.curW < 0.25 ? Math.min(3, CTX.nShadow) : CTX.nShadow;
  if (LCAND.length > nSh) LCAND.sort((a, b) => b[0] - a[0]);
  const Ls = take();
  const nS = Math.min(nSh, LCAND.length);
  let restVis = 1;
  for (let k = 0; k < LCAND.length; k++) {
    const l = lights[LCAND[k][1]];
    const fl = flick && l.flicker && CTX.rowFactor ? CTX.rowFactor(CTX.row, l.flicker) : 1;
    if (l.type === 'sphere') {
      const cx = l.c[0] - px, cy = l.c[1] - py, cz = l.c[2] - pz;
      const d2 = cx * cx + cy * cy + cz * cz, d = Math.sqrt(d2);
      if (d <= l.r * 1.0001) continue;
      const sinA2 = (l.r * l.r) / d2, cosA = Math.sqrt(Math.max(0, 1 - sinA2));
      const omega = 2 * Math.PI * (1 - cosA);
      // uniform cone sample (jittered per sub-sample)
      const u1 = (CTX.jit[0] + 0.618 * k) % 1, u2 = (CTX.jit[1] + 0.414 * k) % 1;
      const ct = 1 - u1 * (1 - cosA), st = Math.sqrt(Math.max(0, 1 - ct * ct)), ph = 2 * Math.PI * u2;
      const wx0 = cx / d, wy0 = cy / d, wz0 = cz / d;
      // basis around w0
      const ax = Math.abs(wx0) < 0.9 ? 1 : 0, ay = ax ? 0 : 1;
      let tx = ay * wz0 - 0 * wy0, ty = 0 * wx0 - ax * wz0, tz = ax * wy0 - ay * wx0;
      const tl = Math.hypot(tx, ty, tz); tx /= tl; ty /= tl; tz /= tl;
      const bx = wy0 * tz - wz0 * ty, by = wz0 * tx - wx0 * tz, bz = wx0 * ty - wy0 * tx;
      const wx = ct * wx0 + st * (Math.cos(ph) * tx + Math.sin(ph) * bx), wy = ct * wy0 + st * (Math.cos(ph) * ty + Math.sin(ph) * by), wz = ct * wz0 + st * (Math.cos(ph) * tz + Math.sin(ph) * bz);
      const cosN = wx * nx + wy * ny + wz * nz;
      if (cosN <= 0) continue;
      // distance to the sphere along w
      const bq = wx * cx + wy * cy + wz * cz, cq = d2 - l.r * l.r, disc = Math.max(0, bq * bq - cq);
      const tHit = bq - Math.sqrt(disc);
      let vis = 1;
      if (k < nS || k === nS) {
        vis = shadowT(px + nx * EPS, py + ny * EPS, pz + nz * EPS, wx, wy, wz, tHit * 0.999, l.obj, null);
        if (k === nS) restVis = vis;
      } else vis = restVis;
      if (vis <= 0) continue;
      const pf = profileFactor(l, -wx, -wy, -wz) * fl * vis;
      // diffuse: ρ/π · L · Ω · cos
      const kd = (omega * cosN * pf) / Math.PI;
      // GGX coat highlight (roughness widened by the light's angular size)
      let ks = 0;
      if (coat && rough >= 0.04) ks = ggxSpec(nx, ny, nz, vx, vy, vz, wx, wy, wz, Math.min(1, rough + 0.5 * Math.sqrt(sinA2)), coat) * omega * cosN * pf;
      for (let m = 0; m < M; m++) Ls[m] += l.L[m] * (kd * refl[m] + ks);
    } else if (l.type === 'rect') {
      const nR = CTX.curW < 0.25 ? 1 : CTX.nRect;
      let acc = 0, accS = 0;
      for (let s = 0; s < nR; s++) {
        const u = ((CTX.jit[0] + (s + 0.5) / nR + 0.37 * k) % 1) * 2 - 1, v = ((CTX.jit[1] + ((s * 0.618) % 1) + 0.21 * k) % 1) * 2 - 1;
        const qx = l.c[0] + u * l.ex[0] + v * l.ey[0] - px, qy = l.c[1] + u * l.ex[1] + v * l.ey[1] - py, qz = l.c[2] + u * l.ex[2] + v * l.ey[2] - pz;
        const d2 = qx * qx + qy * qy + qz * qz, d = Math.sqrt(d2);
        const wx = qx / d, wy = qy / d, wz = qz / d;
        const cosN = wx * nx + wy * ny + wz * nz;
        let cosL = -(wx * l.n[0] + wy * l.n[1] + wz * l.n[2]);
        if (l.twoSided) cosL = Math.abs(cosL);
        if (cosN <= 0 || cosL <= 0) continue;
        let vis = 1;
        if (k <= nS) { vis = shadowT(px + nx * EPS, py + ny * EPS, pz + nz * EPS, wx, wy, wz, d * 0.999, l.obj, null); if (k === nS) restVis = vis; }
        else vis = restVis;
        if (vis <= 0) continue;
        const g = (cosN * cosL * l.area) / d2 * vis * fl;
        acc += g;
        if (coat && rough >= 0.04) accS += ggxSpec(nx, ny, nz, vx, vy, vz, wx, wy, wz, rough, coat) * g;
      }
      acc /= nR; accS /= nR;
      for (let m = 0; m < M; m++) Ls[m] += l.L[m] * ((acc * refl[m]) / Math.PI + accS);
    }
  }
  // sun
  const sun = S.sun;
  if (sun) {
    const c0 = sun.dir[0] * nx + sun.dir[1] * ny + sun.dir[2] * nz;
    if (c0 > -0.01) {
      // jitter within the disc for soft shadows
      const r = Math.sqrt(1 - sun.cosR * sun.cosR) * Math.sqrt(CTX.jit[0]), ph = 2 * Math.PI * CTX.jit[1];
      const ax = Math.abs(sun.dir[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
      let tx = ax[1] * sun.dir[2] - ax[2] * sun.dir[1], ty = ax[2] * sun.dir[0] - ax[0] * sun.dir[2], tz = ax[0] * sun.dir[1] - ax[1] * sun.dir[0];
      const tl = Math.hypot(tx, ty, tz); tx /= tl; ty /= tl; tz /= tl;
      const bx = sun.dir[1] * tz - sun.dir[2] * ty, by = sun.dir[2] * tx - sun.dir[0] * tz, bz = sun.dir[0] * ty - sun.dir[1] * tx;
      let wx = sun.dir[0] + r * (Math.cos(ph) * tx + Math.sin(ph) * bx), wy = sun.dir[1] + r * (Math.cos(ph) * ty + Math.sin(ph) * by), wz = sun.dir[2] + r * (Math.cos(ph) * tz + Math.sin(ph) * bz);
      const wl = Math.hypot(wx, wy, wz); wx /= wl; wy /= wl; wz /= wl;
      const cosN = wx * nx + wy * ny + wz * nz;
      if (cosN > 0) {
        const Tg = take(); Tg.fill(1);
        const vis = shadowT(px + nx * EPS, py + ny * EPS, pz + nz * EPS, wx, wy, wz, Infinity, -1, Tg);
        if (vis > 0) {
          const ks = coat && rough >= 0.02 ? ggxSpec(nx, ny, nz, vx, vy, vz, wx, wy, wz, Math.max(rough, 0.02), coat) * cosN * vis : 0;
          for (let m = 0; m < M; m++) Ls[m] += sun.E[m] * Tg[m] * ((refl[m] * cosN * vis) / Math.PI + ks);
        }
        sp--; // Tg
      }
    }
  }
  for (let m = 0; m < M; m++) out[m] += Ls[m];
  sp--; // Ls
}

function fresnel(cosI, n) {
  // unpolarised dielectric Fresnel reflectance, light coming from air (n1 = 1)
  const c = Math.min(1, Math.max(0, cosI));
  const s2 = 1 - c * c, sT2 = s2 / (n * n);
  if (sT2 >= 1) return 1;
  const cT = Math.sqrt(1 - sT2);
  const rs = (c - n * cT) / (c + n * cT), rp = (n * c - cT) / (n * c + cT);
  return 0.5 * (rs * rs + rp * rp);
}
function ggxSpec(nx, ny, nz, vx, vy, vz, lx, ly, lz, a, ior) {
  // f_s = F·D·G / (4 cosI cosO) ; v and l point away from the surface
  let hx = vx + lx, hy = vy + ly, hz = vz + lz;
  const hl = Math.hypot(hx, hy, hz) || 1; hx /= hl; hy /= hl; hz /= hl;
  const nh = Math.max(0, nx * hx + ny * hy + nz * hz), nv = Math.max(1e-4, nx * vx + ny * vy + nz * vz), nl = Math.max(1e-4, nx * lx + ny * ly + nz * lz);
  const a2 = a * a;
  const dd = nh * nh * (a2 - 1) + 1;
  const D = a2 / (Math.PI * dd * dd);
  const k = a / 2;
  const G = (nv / (nv * (1 - k) + k)) * (nl / (nl * (1 - k) + k));
  const F = fresnel(vx * hx + vy * hy + vz * hz, ior);
  return (F * D * G) / (4 * nv * nl);
}

// ------------------------------------------------------------------------------------------ surface evaluation
const ALB = new Float64Array(M), ALB2 = new Float64Array(M), DRV = new Float64Array(4);
/**
 * Evaluate the material at the current hit (H, P set): fills albedo bins (diffuse reflectance) and adds the
 * surface's own emission (radiance) into `emit`. Returns coverage (1 = opaque).
 */
function surface(m, vdx, vdy, vdz, emit, wantCov) {
  let cov = 1;
  const rep = H.ob.rep || m.rep || [1, 1]; // an object may scale its material's texture (e.g. leaf shells of any size)
  // albedo
  if (m.kind === 'diffuse' || m.kind === 'display') {
    if (typeof m.tex === 'number' && m.tex >= 0) {
      texFetch(m.tex, P.u * rep[0], P.v * rep[1], (FP.wa / (2 * P.ha)) * rep[0], (FP.wb / (2 * P.hb)) * rep[1], T4);
      const a = T4[3];
      if (m.alphaTex) cov = a;
      const ia = a > 1e-6 ? 1 / a : 0;
      binsFromRGB(T4[0] * ia * (m.texGain ?? 1), T4[1] * ia * (m.texGain ?? 1), T4[2] * ia * (m.texGain ?? 1), ALB);
      if (m.tint) for (let k = 0; k < M; k++) ALB[k] *= m.refl[k];
    } else ALB.set(m.refl);
    if (typeof m.tex2 === 'number' && m.tex2 >= 0) {
      const r2 = m.rep2 || [1, 1];
      texFetch(m.tex2, P.u * r2[0], P.v * r2[1], (FP.wa / (2 * P.ha)) * r2[0], (FP.wb / (2 * P.hb)) * r2[1], T4);
      binsFromRGB(T4[0], T4[1], T4[2], ALB2);
      for (let k = 0; k < M; k++) ALB[k] *= ALB2[k];
    }
    if (m.pattern) {
      const f = patternCover(m.pattern, P.a, P.b, FP.wa, FP.wb);
      if (m.pattern.see) cov *= f; // wires/threads are the only solid part
      else if (m.refl2) for (let k = 0; k < M; k++) ALB[k] = ALB[k] * (1 - f) + m.refl2[k] * f;
    }
  } else ALB.fill(0);
  // emission
  if (m.emit) {
    let g = 1;
    if (typeof m.emitTex === 'number' && m.emitTex >= 0) {
      texFetch(m.emitTex, P.u * rep[0], P.v * rep[1], (FP.wa / (2 * P.ha)) * rep[0], (FP.wb / (2 * P.hb)) * rep[1], T4);
      // backlit print / sign: white emitter filtered by the image's reflectance-like transmittance
      binsFromRGB(T4[0], T4[1], T4[2], ALB2);
      for (let k = 0; k < M; k++) emit[k] += m.emit[k] * ALB2[k];
      g = 0;
    }
    if (g) {
      let f = 1;
      if (m.flicker && CTX.rowFactor) f = CTX.rowFactor(CTX.row, m.flicker);
      for (let k = 0; k < M; k++) emit[k] += m.emit[k] * f;
    }
  }
  if (m.kind === 'display') {
    const d = m;
    // panel coordinates in display pixels (top-left origin)
    const X = ((P.a + P.ha) / (2 * P.ha)) * d.pxW, Y = ((P.hb - P.b) / (2 * P.hb)) * d.pxH;
    const sx = d.pxW / (2 * P.ha), sy = d.pxH / (2 * P.hb);
    const hw = 0.5 * FP.wa * sx, hh = 0.5 * FP.wb * sy;
    displayDrive(d, X - hw, X + hw, Y - hh, Y + hh, DRV);
    let f = 1;
    if (d.flicker && CTX.rowFactor) f = CTX.rowFactor(CTX.row, d.flicker);
    // viewing-angle falloff (LCD) ; OLED ≈ Lambertian
    const cv = Math.abs(vdx * H.nx + vdy * H.ny + vdz * H.nz);
    f *= d.angular ? Math.pow(cv, d.angular) : 1;
    for (let c = 0; c < 4; c++) { const s = d.spec[c]; if (!s || !DRV[c]) continue; const v = DRV[c] * f; for (let k = 0; k < M; k++) emit[k] += s[k] * v; }
  }
  return wantCov ? cov : 1;
}

// ------------------------------------------------------------------------------------------ path tracing
// Records produced for the current sub-sample: depth z (axial, mm; Infinity for sky) + radiance bins + alpha
const REC_Z = new Float64Array(256), REC_A = new Float64Array(256), REC_L = new Float64Array(256 * M), REC_LIGHT = new Uint8Array(256), REC_K = new Uint8Array(256);
let nRec = 0;
function pushRec(z, L, isLight, kind = 0) {
  if (nRec >= 256) return -1;
  REC_Z[nRec] = z; REC_A[nRec] = 0; REC_LIGHT[nRec] = isLight ? 1 : 0; REC_K[nRec] = kind;
  REC_L.set(L, nRec * M);
  return nRec++;
}
let COS0 = 1; // primary ray direction · camera forward (depth of virtual image = path length · COS0)

/**
 * Trace a ray and push records. wt = spectral throughput; len = path length so far; cw = coverage weight
 * (>0 for primary / pass-through rays); kind: 0 coverage/smooth-specular (sees lights & sun disc), 1 rough.
 */
function traceRay(ox, oy, oz, dx, dy, dz, aux, wt, len, cw, depth, kind) {
  if (!intersect(ox, oy, oz, dx, dy, dz)) {
    const L = take();
    skyRadiance(dx, dy, dz, L, kind === 0);
    for (let m = 0; m < M; m++) L[m] *= wt[m];
    const r = pushRec(Infinity, L, false, kind);
    if (cw > 0 && r >= 0) REC_A[r] += cw;
    sp--;
    return;
  }
  const t = H.t, ob = H.ob, m = H.m;
  const px = H.px, py = H.py, pz = H.pz, hface = H.face;
  const hnx = H.nx, hny = H.ny, hnz = H.nz;
  let nx = hnx, ny = hny, nz = hnz;
  const front = nx * dx + ny * dy + nz * dz < 0;
  if (!front && m.kind !== 'glass') { nx = -nx; ny = -ny; nz = -nz; }
  if (m.leafy) {
    // foliage: the shell only says where leaves are; each leaf has its own (random) orientation and is two-sided,
    // so the normal is drawn per sample around the shell normal (averaged over a pixel's samples)
    const hh = hash32(hash32(Math.floor(px * 1.7) ^ hash32(Math.floor(py * 1.9) ^ hash32(Math.floor(pz * 2.3)))) + Math.floor(CTX.jit[0] * 65536) * 31 + Math.floor(CTX.jit[1] * 65536));
    const u = rnd(hh) * 2 - 1, ph = 2 * Math.PI * rnd(hh ^ 0x5bd1e995), sq = Math.sqrt(1 - u * u), k = m.leafy;
    nx += k * sq * Math.cos(ph); ny += k * u; nz += k * sq * Math.sin(ph);
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    if (nx * dx + ny * dy + nz * dz > 0) { nx = -nx; ny = -ny; nz = -nz; }
  }
  const L2 = len + t, z = L2 * COS0;
  planarCoords();
  footprint(aux);
  const vx = -dx, vy = -dy, vz = -dz;
  // light geometry seen by rough/indirect rays: counted by NEE instead
  const isLightObj = S.lightObj.has(ob.idx);
  if (kind === 1 && isLightObj) { const L = take(); pushRec(z, L, false, 1); sp--; return; }
  const emit = take();
  let cov = surface(m, vx, vy, vz, emit, true);
  // cut-out foliage: the first leaf layer on a path is split exactly (clean edges); deeper layers pick leaf or gap
  // at random with the right probability (same average, far fewer shading points inside a crown)
  if (m.alphaTex && cov > 0 && cov < 1 && CTX.alphaN > 0) cov = rnd(hash32(Math.floor(px * 7.3) ^ hash32(Math.floor(pz * 5.1) + Math.floor(CTX.jit[0] * 1e6)))) < cov ? 1 : 0;
  if (m.alphaTex) CTX.alphaN++;
  // partial coverage: what is behind continues straight on
  let cwS = cw, wS = wt;
  if (cov < 1) {
    const auxP = propagateAux(aux, px, py, pz, H.nx, H.ny, H.nz, 'pass');
    const sx = px + dx * EPS, sy = py + dy * EPS, sz = pz + dz * EPS;
    const sv = [cov, nx, ny, nz, px, py, pz];
    const saveP = { ...P }, saveFP = { ...FP }, saveH = { ...H };
    // records are premultiplied by the fraction of the sample they cover (their coverage goes to REC_A), so the
    // layer compositor can un-occlude what is behind a defocused fence / mesh / leaf
    { const w2 = take(); for (let k = 0; k < M; k++) w2[k] = wt[k] * (1 - cov); traceRay(sx, sy, sz, dx, dy, dz, auxP, w2, L2, cw > 0 ? cw * (1 - cov) : 0, depth, kind); sp--; }
    Object.assign(P, saveP); Object.assign(FP, saveFP); Object.assign(H, saveH);
    void sv;
    cwS = cw * cov;
    wS = take(); for (let k = 0; k < M; k++) wS[k] = wt[k] * cov;
    if (cov < 1e-4) { sp -= 2; return; } // a gap: nothing here to shade (wS, emit)
  }
  const start = nRec;
  const Lsurf = take();
  // ---- emission (lights are profiled)
  if (isLightObj && ob.lightIdx !== undefined) {
    const l = S.lights[ob.lightIdx];
    let f = profileFactor(l, vx, vy, vz) * (l.flicker && CTX.rowFactor ? CTX.rowFactor(CTX.row, l.flicker) : 1);
    if (l.type === 'rect' && !l.twoSided && vx * l.n[0] + vy * l.n[1] + vz * l.n[2] <= 0) f = 0;
    for (let k = 0; k < M; k++) Lsurf[k] += l.L[k] * f * wS[k];
  } else for (let k = 0; k < M; k++) Lsurf[k] += emit[k] * wS[k];
  // ---- material response
  const coat = m.coatIor || 0, rough = m.rough || 0;
  let Fc = 0;
  if (m.kind === 'diffuse' || m.kind === 'display') {
    const cosV = Math.max(1e-4, nx * vx + ny * vy + nz * vz);
    Fc = coat ? fresnel(cosV, coat) : 0;
    if (m.kind === 'display') { Fc = fresnel(cosV, m.coverIor || 1.5) * (m.ar ? 0.15 : 1); }
    const refl = take();
    for (let k = 0; k < M; k++) refl[k] = ALB[k] * (1 - Fc);
    const Ld = take();
    CTX.curW = maxOf(wS);
    directLight(px, py, pz, nx, ny, nz, vx, vy, vz, refl, coat, rough, Ld, true, ob.idx);
    // indirect diffuse
    if (CTX.gather) CTX.gather(px, py, pz, nx, ny, nz, refl, Ld, depth, kind);
    // thin translucent sheets (leaves): direct light reaching the far side is diffusely transmitted (τ/π·E)
    if (m.trans && kind === 0 && CTX.curW > 0.1) directLight(px, py, pz, -nx, -ny, -nz, vx, vy, vz, m.trans, 0, 0, Ld, true, ob.idx);
    for (let k = 0; k < M; k++) Lsurf[k] += Ld[k] * wS[k];
    sp -= 2;
    // specular coat reflection (smooth: one mirror ray; rough: one GGX sample)
    if ((coat || m.kind === 'display') && depth < CTX.maxDepth && Fc > 0.002) {
      const rw = take();
      if (rough < 0.04) {
        const dn = dx * nx + dy * ny + dz * nz;
        const rx = dx - 2 * dn * nx, ry = dy - 2 * dn * ny, rz = dz - 2 * dn * nz;
        for (let k = 0; k < M; k++) rw[k] = wS[k] * Fc;
        if (roulette(rw)) traceRay(px + nx * EPS, py + ny * EPS, pz + nz * EPS, rx, ry, rz, propagateAux(aux, px, py, pz, nx, ny, nz, 'refl'), rw, L2, 0, depth + 1, kind);
      } else if (depth === 0 || kind === 0) {
        const nR = CTX.nRough || 2;
        for (let s2 = 0; s2 < nR; s2++) {
          const u1 = (CTX.jit[0] + s2 / nR) % 1, u2 = (CTX.jit[1] + s2 * 0.618034) % 1;
          const [rx, ry, rz, wgt] = sampleGGXRefl(nx, ny, nz, vx, vy, vz, rough, u1, u2, m.kind === 'display' ? m.coverIor || 1.5 : coat);
          if (rx * nx + ry * ny + rz * nz <= 0 || wgt <= 0) continue;
          for (let k = 0; k < M; k++) rw[k] = (wS[k] * wgt) / nR;
          if (roulette(rw)) traceRay(px + nx * EPS, py + ny * EPS, pz + nz * EPS, rx, ry, rz, null, rw, L2, 0, depth + 1, 1);
        }
      }
      sp--;
    }
  } else if (m.kind === 'metal') {
    if (depth < CTX.maxDepth) {
      const rw = take();
      const cosV = Math.max(1e-4, nx * vx + ny * vy + nz * vz);
      // Schlick-style angular rise of metal reflectance toward grazing incidence
      const g = Math.pow(1 - cosV, 5);
      for (let k = 0; k < M; k++) rw[k] = wS[k] * (m.metalR[k] + (1 - m.metalR[k]) * g);
      if (rough < 0.04) {
        const dn = dx * nx + dy * ny + dz * nz;
        const rx = dx - 2 * dn * nx, ry = dy - 2 * dn * ny, rz = dz - 2 * dn * nz;
        if (roulette(rw)) traceRay(px + nx * EPS, py + ny * EPS, pz + nz * EPS, rx, ry, rz, propagateAux(aux, px, py, pz, nx, ny, nz, 'refl'), rw, L2, 0, depth + 1, kind);
      } else {
        const nR = depth === 0 ? CTX.nRough || 2 : 1;
        const rw2 = take();
        for (let s2 = 0; s2 < nR; s2++) {
          const u1 = (CTX.jit[0] + s2 / nR) % 1, u2 = (CTX.jit[1] + s2 * 0.618034) % 1;
          const [rx, ry, rz, wgt] = sampleGGXRefl(nx, ny, nz, vx, vy, vz, rough, u1, u2, 0);
          if (rx * nx + ry * ny + rz * nz <= 0 || wgt <= 0) continue;
          for (let k = 0; k < M; k++) rw2[k] = (rw[k] * wgt) / nR;
          if (roulette(rw2)) traceRay(px + nx * EPS, py + ny * EPS, pz + nz * EPS, rx, ry, rz, null, rw2, L2, 0, depth + 1, 1);
        }
        sp--;
      }
      // highlights from lights for rough metals
      if (rough >= 0.04) { const Ld = take(); CTX.curW = maxOf(wS); directLight(px, py, pz, nx, ny, nz, vx, vy, vz, ZERO, 1e6, rough, Ld, true, ob.idx); for (let k = 0; k < M; k++) Lsurf[k] += Ld[k] * wS[k] * m.metalR[k]; sp--; }
      sp--;
    }
  } else if (m.kind === 'glass') {
    if (depth < CTX.maxDepth) {
      // real dielectric interface: reflect + refract (both branches traced), absorption inside
      const entering = front;
      let gnx = hnx, gny = hny, gnz = hnz;
      if (!entering) { gnx = -gnx; gny = -gny; gnz = -gnz; }
      const n = m.ior, eta = entering ? 1 / n : n;
      const cosI = -(dx * gnx + dy * gny + dz * gnz);
      let R = entering ? fresnel(cosI, n) : fresnelInside(cosI, n);
      if (m.splitR !== undefined && (entering || m.splitBoth) && (m.splitFace === undefined || m.splitFace === hface)) R = m.splitR;
      if (m.arR !== undefined) R = Math.min(R, m.arR + 0 * R);
      const k = 1 - eta * eta * (1 - cosI * cosI);
      if (k < 0) R = 1;
      const rw = take();
      // absorption over the travelled distance inside the glass
      for (let q = 0; q < M; q++) rw[q] = wS[q] * R;
      const rx = dx + 2 * cosI * gnx, ry = dy + 2 * cosI * gny, rz = dz + 2 * cosI * gnz;
      if (R > 1e-4 && maxOf(rw) > CTX.minW && roulette(rw)) traceRay(px + gnx * EPS, py + gny * EPS, pz + gnz * EPS, rx, ry, rz, propagateAux(aux, px, py, pz, gnx, gny, gnz, 'refl'), rw, L2, 0, depth + 1, kind);
      if (k >= 0 && R < 1) {
        const f = eta * cosI - Math.sqrt(k);
        const tx = eta * dx + f * gnx, ty = eta * dy + f * gny, tz = eta * dz + f * gnz;
        for (let q = 0; q < M; q++) rw[q] = wS[q] * (1 - R);
        // absorption: estimate path inside by tracing to the exit (applied when leaving)
        if (!entering && m.absorb) for (let q = 0; q < M; q++) rw[q] *= Math.pow(m.absorb[q], t);
        // CTX.thru counts pure transmissions on the current camera path (screen-space indirect stays valid behind thin glass)
        if (maxOf(rw) > CTX.minW && roulette(rw)) { CTX.thru++; traceRay(px - gnx * EPS, py - gny * EPS, pz - gnz * EPS, tx, ty, tz, propagateAux(aux, px, py, pz, gnx, gny, gnz, 'refr', eta), rw, L2, 0, depth + 1, kind); CTX.thru--; }
      }
      sp--;
    }
  } else if (m.kind === 'emit') { /* emission only */ }
  const r0 = pushRec(z, Lsurf, isLightObj, kind);
  // see-through patterns are made of thin wires / threads: convex cylinders whose reflections form a virtual image
  // within r/2 of the wire (not at the flat-mirror depth), so the whole subtree belongs to the wire's own depth
  if (m.pattern && m.pattern.see) for (let k = start; k < nRec; k++) REC_Z[k] = z;
  sp--; // Lsurf
  if (cov < 1) sp--; // wS
  sp--; // emit
  // coverage: the farthest record in this surface's subtree carries the coverage
  if (cwS > 0) {
    let best = r0, bz = -1;
    for (let k = start; k < nRec; k++) if (REC_Z[k] > bz) { bz = REC_Z[k]; best = k; }
    if (best >= 0) REC_A[best] += cwS;
  }
}
/**
 * Russian roulette for faint branches (weak reflections of reflections…): below a throughput of 0.03 a branch
 * survives with probability w/0.03 and carries 0.03/w more weight, so the expected image is unchanged while the
 * number of traced branches stays bounded. Scales rw in place; returns whether to trace it.
 */
function roulette(rw) {
  const w = maxOf(rw);
  if (w >= RR_W || !CTX.rr) return w > CTX.minW;
  if (w <= 0) return false;
  const u = rnd(hash32(CTX.rrc++ * 0x9e3779b1 + ((CTX.jit[0] * 4294967296) | 0)));
  if (u * RR_W >= w) return false;
  const g = RR_W / w;
  for (let k = 0; k < M; k++) rw[k] *= g;
  return true;
}
const RR_W = 0.03;
const ZERO = new Float64Array(M);
function maxOf(a) { let m = 0; for (let k = 0; k < a.length; k++) if (a[k] > m) m = a[k]; return m; }
function fresnelInside(cosI, n) {
  // from glass (n) to air
  const s2 = 1 - cosI * cosI, sT2 = n * n * s2;
  if (sT2 >= 1) return 1;
  const cT = Math.sqrt(1 - sT2);
  const rs = (n * cosI - cT) / (n * cosI + cT), rp = (cosI - n * cT) / (cosI + n * cT);
  return 0.5 * (rs * rs + rp * rp);
}
/** sample a GGX microfacet normal ∝ D(h)(n·h), reflect v; returns [lx, ly, lz, weight] with weight = F·G·(v·h)/((n·v)(n·h)) (F = 1 if ior = 0) */
function sampleGGXRefl(nx, ny, nz, vx, vy, vz, a, u1, u2, ior) {
  // sample a microfacet normal from D, reflect v
  const th = Math.atan((a * Math.sqrt(u1)) / Math.sqrt(Math.max(1e-9, 1 - u1))), ph = 2 * Math.PI * u2;
  const ax = Math.abs(nx) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  let tx = ax[1] * nz - ax[2] * ny, ty = ax[2] * nx - ax[0] * nz, tz = ax[0] * ny - ax[1] * nx;
  const tl = Math.hypot(tx, ty, tz); tx /= tl; ty /= tl; tz /= tl;
  const bx = ny * tz - nz * ty, by = nz * tx - nx * tz, bz = nx * ty - ny * tx;
  const st = Math.sin(th), ct = Math.cos(th);
  const hx = ct * nx + st * (Math.cos(ph) * tx + Math.sin(ph) * bx), hy = ct * ny + st * (Math.cos(ph) * ty + Math.sin(ph) * by), hz = ct * nz + st * (Math.cos(ph) * tz + Math.sin(ph) * bz);
  const vh = vx * hx + vy * hy + vz * hz;
  const lx = 2 * vh * hx - vx, ly = 2 * vh * hy - vy, lz = 2 * vh * hz - vz;
  const nv = Math.max(1e-4, nx * vx + ny * vy + nz * vz), nl = nx * lx + ny * ly + nz * lz, nh = Math.max(1e-4, ct);
  if (nl <= 0 || vh <= 0) return [lx, ly, lz, 0];
  const k = a / 2;
  const G = (nv / (nv * (1 - k) + k)) * (nl / (nl * (1 - k) + k));
  const F = ior ? fresnel(vh, ior) : 1;
  return [lx, ly, lz, Math.min(4, (F * G * vh) / (nv * nh))];
}

// ------------------------------------------------------------------------------------------ indirect light (gather)
/** Multi-bounce diffuse path tracing from a point: returns mean incident radiance E/π (bins) */
// ---- window portals: which portals face this point, how much each is worth sampling, and the portal pdf of a direction
const PW = new Float64Array(16);
function portalWeights(px, py, pz, nx, ny, nz) {
  const P = S.portals;
  let sum = 0;
  for (let i = 0; i < P.length && i < 16; i++) {
    const q = P[i];
    const ex = px - q.c[0], ey = py - q.c[1], ez = pz - q.c[2];
    const h = ex * q.n[0] + ey * q.n[1] + ez * q.n[2]; // height above the portal on the room side
    let w = 0;
    if (h > 1) {
      // corners above this surface's horizon (the rectangle is convex: none above = wholly invisible)
      let up = 0;
      for (let k = 0; k < 4; k++) {
        const su = k & 1 ? 1 : -1, sv = k & 2 ? 1 : -1;
        const cx = -ex + su * q.lu * q.uh[0] + sv * q.lv * q.vh[0], cy = -ey + su * q.lu * q.uh[1] + sv * q.lv * q.vh[1], cz = -ez + su * q.lu * q.uh[2] + sv * q.lv * q.vh[2];
        if (cx * nx + cy * ny + cz * nz > 0) up++;
      }
      // rough solid angle × visible fraction: only steers how rays are shared between portals
      const d2 = ex * ex + ey * ey + ez * ez;
      if (up) w = ((q.A * h) / (Math.sqrt(d2) * (d2 + q.A))) * (up / 4);
    }
    PW[i] = w; sum += w;
  }
  if (sum > 0) for (let i = 0; i < P.length && i < 16; i++) PW[i] /= sum;
  return sum;
}
function portalPdf(px, py, pz, dx, dy, dz) {
  const P = S.portals;
  let pdf = 0;
  for (let i = 0; i < P.length && i < 16; i++) {
    if (PW[i] <= 0) continue;
    const q = P[i];
    const dn = dx * q.n[0] + dy * q.n[1] + dz * q.n[2];
    if (dn >= -1e-6) continue; // must head out through the portal
    const t = ((q.c[0] - px) * q.n[0] + (q.c[1] - py) * q.n[1] + (q.c[2] - pz) * q.n[2]) / dn;
    if (t <= 0) continue;
    const hx = px + t * dx - q.c[0], hy = py + t * dy - q.c[1], hz = pz + t * dz - q.c[2];
    if (Math.abs(hx * q.uh[0] + hy * q.uh[1] + hz * q.uh[2]) > q.lu || Math.abs(hx * q.vh[0] + hy * q.vh[1] + hz * q.vh[2]) > q.lv) continue;
    pdf += (PW[i] * t * t) / (q.A * -dn);
  }
  return pdf;
}

const HSV = { t: 0, ob: null, lx: 0, ly: 0, lz: 0, face: 0, nx: 0, ny: 0, nz: 0, px: 0, py: 0, pz: 0, mi: -1, m: null };
function saveH(a, b) { b.t = a.t; b.ob = a.ob; b.lx = a.lx; b.ly = a.ly; b.lz = a.lz; b.face = a.face; b.nx = a.nx; b.ny = a.ny; b.nz = a.nz; b.px = a.px; b.py = a.py; b.pz = a.pz; b.mi = a.mi; b.m = a.m; }
/**
 * Solid-angle pdf with which the sun-patch strategy produces direction (dx,dy,dz) whose first hit is the current
 * hit record H: a uniform point on a sun portal, carried along the sun direction to the first surface. knownVis:
 * index of the portal already known to light H (the sampled one) — skips its occlusion test.
 */
function sunPatchPdf(dx, dy, dz, knownVis) {
  const sp = S.sunPortal, L = S.sun.dir;
  const yx = H.px, yy = H.py, yz = H.pz, d = H.t;
  const cY = Math.abs(H.nx * dx + H.ny * dy + H.nz * dz), cL = Math.abs(H.nx * L[0] + H.ny * L[1] + H.nz * L[2]);
  if (cY < 1e-6 || cL < 1e-9) return 0;
  let pdf = 0, saved = false;
  for (let i = 0; i < S.portals.length; i++) {
    if (!(sp.w[i] > 0)) continue;
    const q = S.portals[i];
    const ln = L[0] * q.n[0] + L[1] * q.n[1] + L[2] * q.n[2];
    const t = ((q.c[0] - yx) * q.n[0] + (q.c[1] - yy) * q.n[1] + (q.c[2] - yz) * q.n[2]) / ln;
    if (!(t > 0)) continue;
    const hx = yx + t * L[0] - q.c[0], hy = yy + t * L[1] - q.c[1], hz = yz + t * L[2] - q.c[2];
    if (Math.abs(hx * q.uh[0] + hy * q.uh[1] + hz * q.uh[2]) > q.lu || Math.abs(hx * q.vh[0] + hy * q.vh[1] + hz * q.vh[2]) > q.lv) continue;
    if (i !== knownVis) {
      if (!saved) { saveH(H, HSV); saved = true; }
      if (intersect(yx + L[0] * EPS, yy + L[1] * EPS, yz + L[2] * EPS, L[0], L[1], L[2], t - 2 * EPS)) continue;
    }
    pdf += (sp.w[i] * cL) / (q.A * -ln);
  }
  if (saved) saveH(HSV, H);
  return (pdf * d * d) / cY;
}

function gatherAt(px, py, pz, nx, ny, nz, nRays, bounces, seed, out) {
  out.fill(0);
  const ax = Math.abs(nx) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  let tx = ax[1] * nz - ax[2] * ny, ty = ax[2] * nx - ax[0] * nz, tz = ax[0] * ny - ax[1] * nx;
  const tl = Math.hypot(tx, ty, tz); tx /= tl; ty /= tl; tz /= tl;
  const bx = ny * tz - nz * ty, by = nz * tx - nx * tz, bz = nx * ty - ny * tx;
  // Daylight through a window comes from two small, very bright targets: the sky seen through the opening and the
  // sun patch it casts into the room. Besides cosine-distributed rays (C), aim rays through the window portals (P)
  // and at the sun patch (U: portal points carried along the sun direction to the first surface). The strategies are
  // combined with the balance heuristic, so the result is unbiased; only the noise changes.
  const usePortals = S.portals.length > 0 && portalWeights(px, py, pz, nx, ny, nz) > 0;
  const useSun = usePortals && !!S.sunPortal;
  const nU = useSun ? Math.round(nRays * 0.35) : 0, nP = usePortals ? Math.round(nRays * (useSun ? 0.25 : 0.5)) : 0, nC = nRays - nP - nU;
  const n1 = Math.max(1, Math.round(Math.sqrt(nC))), n2 = Math.ceil(nC / n1);
  const m1 = Math.max(1, Math.round(Math.sqrt(nP))), m2 = nP ? Math.ceil(nP / m1) : 0;
  const k1 = Math.max(1, Math.round(Math.sqrt(nU))), k2 = nU ? Math.ceil(nU / k1) : 0;
  const nCr = n1 * n2, nPr = m1 * m2, nUr = k1 * k2, nAll = nCr + nPr + nUr;
  const thr = take(), Lr = take(), tmp = take();
  const savedJ = CTX.jit, savedRF = CTX.rowFactor, savedW = CTX.curW;
  CTX.rowFactor = null; CTX.curW = 1;
  for (let s = 0; s < nAll; s++) {
    const tech = s < nCr ? 0 : s < nCr + nPr ? 1 : 2;
    const si = tech === 0 ? s : tech === 1 ? s - nCr : s - nCr - nPr, cols = tech === 0 ? n2 : tech === 1 ? m2 : k2;
    const a = Math.floor(si / cols), b = si % cols;
    const h = hash32(seed * 9781 + a * 131 + b * 7 + tech * 0x5bd1e995);
    let dx, dy, dz, cosP, ud = 0, pick = -1;
    if (tech === 0) {
      const u1 = (a + rnd(h)) / n1, u2 = (b + rnd(h ^ 0x9e3779b9)) / n2;
      // cosine-weighted direction
      const r = Math.sqrt(u1), ph = 2 * Math.PI * u2, zc = Math.sqrt(Math.max(0, 1 - u1));
      dx = r * Math.cos(ph) * tx + r * Math.sin(ph) * bx + zc * nx; dy = r * Math.cos(ph) * ty + r * Math.sin(ph) * by + zc * ny; dz = r * Math.cos(ph) * tz + r * Math.sin(ph) * bz + zc * nz;
      cosP = zc;
    } else {
      // pick a portal by weight, then a stratified point on it
      const W = tech === 1 ? PW : S.sunPortal.w;
      let r = rnd(h ^ 0x27d4eb2f), i = 0;
      while (i < S.portals.length - 1 && (r >= W[i] || !(W[i] > 0))) { r -= W[i]; i++; }
      const q = S.portals[i];
      const su = (2 * (a + rnd(h))) / (tech === 1 ? m1 : k1) - 1, sv = (2 * (b + rnd(h ^ 0x9e3779b9))) / cols - 1;
      let qx = q.c[0] + su * q.lu * q.uh[0] + sv * q.lv * q.vh[0], qy = q.c[1] + su * q.lu * q.uh[1] + sv * q.lv * q.vh[1], qz = q.c[2] + su * q.lu * q.uh[2] + sv * q.lv * q.vh[2];
      if (tech === 2) {
        // follow the sunbeam through this point of the window to the surface it lands on
        const L = S.sun.dir;
        if (!intersect(qx, qy, qz, -L[0], -L[1], -L[2])) continue;
        qx = H.px; qy = H.py; qz = H.pz; pick = i;
      }
      dx = qx - px; dy = qy - py; dz = qz - pz;
      ud = Math.hypot(dx, dy, dz); dx /= ud; dy /= ud; dz /= ud;
      cosP = dx * nx + dy * ny + dz * nz;
      if (cosP <= 1e-6) continue; // target below this surface's horizon: contributes nothing
    }
    let ox = px + nx * EPS, oy = py + ny * EPS, oz = pz + nz * EPS;
    let passes = 0, first = true, w0 = 0;
    for (let bnc = 0; bnc < bounces; bnc++) {
      CTX.jit = [rnd(h + 17 * bnc), rnd(h + 31 * bnc + 5)];
      const hit = intersect(ox, oy, oz, dx, dy, dz);
      if (first) {
        // MIS weight (balance heuristic) of this direction, from the pdfs of all strategies
        first = false;
        let pu = 0;
        if (hit && nUr) {
          if (tech === 2 && Math.abs(H.t - ud) > 1e-3 * ud + 0.5) break; // the sunlit point is hidden from here
          pu = sunPatchPdf(dx, dy, dz, pick);
        }
        const pp = nPr ? portalPdf(px, py, pz, dx, dy, dz) : 0;
        w0 = (nAll * cosP) / (nCr * cosP + Math.PI * (nPr * pp + nUr * pu));
        if (!(w0 > 0)) break;
        thr.fill(w0);
      }
      if (!hit) {
        skyRadiance(dx, dy, dz, tmp, false);
        for (let k = 0; k < M; k++) out[k] += thr[k] * tmp[k];
        break;
      }
      const ob = H.ob, m = H.m;
      let hx = H.nx, hy = H.ny, hz = H.nz;
      if (hx * dx + hy * dy + hz * dz > 0 && m.kind !== 'glass') { hx = -hx; hy = -hy; hz = -hz; }
      const qx = H.px, qy = H.py, qz = H.pz;
      if (S.lightObj.has(ob.idx)) break; // counted by NEE
      planarCoords(); FP.wa = FP.wb = 1; FP.area = 1;
      tmp.fill(0);
      if (m.kind === 'glass') { for (let k = 0; k < M; k++) thr[k] *= m.shadowT ?? 0.9; ox = qx + dx * EPS; oy = qy + dy * EPS; oz = qz + dz * EPS; continue; }
      if (m.kind === 'metal') {
        const dn = dx * hx + dy * hy + dz * hz;
        dx -= 2 * dn * hx; dy -= 2 * dn * hy; dz -= 2 * dn * hz;
        for (let k = 0; k < M; k++) thr[k] *= m.metalR[k];
        ox = qx + hx * EPS; oy = qy + hy * EPS; oz = qz + hz * EPS; continue;
      }
      let cov = surface(m, -dx, -dy, -dz, tmp, true);
      if (m.alphaTex) {
        if (rnd(h + 977 * bnc + 61 * passes) >= cov) { if (++passes < 24) bnc--; ox = qx + dx * EPS; oy = qy + dy * EPS; oz = qz + dz * EPS; continue; }
        cov = 1;
      }
      for (let k = 0; k < M; k++) out[k] += thr[k] * tmp[k] * cov;
      if (cov < 0.5 && m.pattern) { ox = qx + dx * EPS; oy = qy + dy * EPS; oz = qz + dz * EPS; continue; }
      // direct light at the secondary vertex
      Lr.fill(0);
      directLight(qx, qy, qz, hx, hy, hz, -dx, -dy, -dz, ALB, 0, 0, Lr, false, ob.idx);
      for (let k = 0; k < M; k++) { out[k] += thr[k] * Lr[k] * cov; thr[k] *= ALB[k] * cov; }
      // continue (cosine-weighted)
      const u3 = rnd(h + 101 * bnc + 3), u4 = rnd(h + 211 * bnc + 9);
      const ax2 = Math.abs(hx) < 0.9 ? [1, 0, 0] : [0, 1, 0];
      let sx = ax2[1] * hz - ax2[2] * hy, sy = ax2[2] * hx - ax2[0] * hz, sz = ax2[0] * hy - ax2[1] * hx;
      const sl = Math.hypot(sx, sy, sz); sx /= sl; sy /= sl; sz /= sl;
      const cx = hy * sz - hz * sy, cy = hz * sx - hx * sz, cz = hx * sy - hy * sx;
      const rr = Math.sqrt(u3), pp = 2 * Math.PI * u4, zz = Math.sqrt(Math.max(0, 1 - u3));
      dx = rr * Math.cos(pp) * sx + rr * Math.sin(pp) * cx + zz * hx; dy = rr * Math.cos(pp) * sy + rr * Math.sin(pp) * cy + zz * hy; dz = rr * Math.cos(pp) * sz + rr * Math.sin(pp) * cz + zz * hz;
      ox = qx + hx * EPS; oy = qy + hy * EPS; oz = qz + hz * EPS;
      if (maxOf(thr) < 0.01 * w0) break;
    }
  }
  CTX.jit = savedJ; CTX.rowFactor = savedRF; CTX.curW = savedW;
  for (let k = 0; k < M; k++) out[k] /= nAll;
  sp -= 3;
  return out;
}

/** Edge-aware smoothing of a gather grid (positions/normals gP (7 per point: p, n, z), values gE (M per point)). */
export function smoothGather(gP, gE, gOK, gw, gh, R, stride = 7) {
  const out = new Float64Array(gE.length);
  for (let gj = 0; gj < gh; gj++) for (let gi = 0; gi < gw; gi++) {
    const g = gj * gw + gi;
    if (!gOK[g]) continue;
    const o = g * stride;
    let ws = 0;
    for (let dj = -R; dj <= R; dj++) for (let di = -R; di <= R; di++) {
      const a = gi + di, b = gj + dj;
      if (a < 0 || b < 0 || a >= gw || b >= gh) continue;
      const h = b * gw + a;
      if (!gOK[h]) continue;
      const q = h * stride;
      const nd = gP[o + 3] * gP[q + 3] + gP[o + 4] * gP[q + 4] + gP[o + 5] * gP[q + 5];
      if (nd < 0.8) continue;
      const pd = Math.abs((gP[q] - gP[o]) * gP[o + 3] + (gP[q + 1] - gP[o + 1]) * gP[o + 4] + (gP[q + 2] - gP[o + 2]) * gP[o + 5]);
      if (pd > 0.02 * gP[o + 6] + 2) continue;
      const w = Math.exp(-(di * di + dj * dj) / (0.5 * R * R + 0.5)) * Math.pow(nd, 8);
      ws += w;
      for (let m = 0; m < M; m++) out[g * M + m] += w * gE[h * M + m];
    }
    if (ws > 0) for (let m = 0; m < M; m++) out[g * M + m] /= ws;
  }
  return out;
}

// ------------------------------------------------------------------------------------------ camera rays
function camBasis(cam) {
  const { yaw, pitch, roll } = cam; // radians
  const f = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
  let r = [Math.cos(yaw), 0, -Math.sin(yaw)];
  let u = [f[1] * r[2] - f[2] * r[1], f[2] * r[0] - f[0] * r[2], f[0] * r[1] - f[1] * r[0]];
  if (roll) { const c = Math.cos(roll), s = Math.sin(roll); const r2 = r.map((v, i) => c * v + s * u[i]), u2 = u.map((v, i) => -s * r[i] + c * v); r = r2; u = u2; }
  return { o: cam.pos, f, r, u };
}

/**
 * Trace a block of grid rows. job: {
 *   grid: {N, q, x0, y0, k}, rows: [j0, j1], cols: [i0, i1], cam: {pos, yaw, pitch, roll}, SS (sub-samples per axis),
 *   W: Float64Array[CB][M] rate weights per (channel, sub-band) row, bins: {us (inverse depths, ascending), n}, gatherStep, gatherRays, bounces,
 *   rowTiming (for PWM), maxDepth, nShadow, nRect }
 * returns per bin: { idx: Int32Array, alpha: Float32Array, vals: Float32Array(n*CB) }
 */
export function traceBlock(job, rowFactorFn) {
  const { N, q, x0, y0, k } = job.grid;
  const [j0, j1] = job.rows, [i0, i1] = job.cols;
  const B = camBasis(job.cam);
  const SS = job.SS || 2;
  const W = job.W, CB = W.length;
  const nB = job.bins.n;
  CTX.rowFactor = rowFactorFn; CTX.nShadow = job.nShadow || 8; CTX.nRect = job.nRect || 2; CTX.maxDepth = job.maxDepth || 6; CTX.minW = 1e-4; CTX.nRough = job.nRough || 2; CTX.rr = true; CTX.curW = 1;
  // ---- gather grid (screen space): precomputed for the whole frame by gatherGrid() tasks and smoothed on the main thread
  const G = job.gatherStep || 8;
  const ray = (fx, fy, out) => {
    const x = x0 + fx * q, y = y0 - fy * q;
    const tx = x / k, ty = y / k;
    let dx = B.f[0] + tx * B.r[0] + ty * B.u[0], dy = B.f[1] + tx * B.r[1] + ty * B.u[1], dz = B.f[2] + tx * B.r[2] + ty * B.u[2];
    const l = Math.hypot(dx, dy, dz); out[0] = dx / l; out[1] = dy / l; out[2] = dz / l;
    return out;
  };
  const dtmp = [0, 0, 0];
  const gg = job.gather || { gi0: 0, gj0: 0, gw: 0, gh: 0, gP: new Float64Array(0), gE: new Float64Array(0), gOK: new Uint8Array(0) };
  const gi0 = gg.gi0, gj0 = gg.gj0, gw = gg.gw, gh = gg.gh, gP = gg.gP, gE = gg.gE, gOK = gg.gOK;
  // mean indirect irradiance (for diffuse surfaces seen in rough reflections)
  const avgE = new Float64Array(M);
  { let n = 0; for (let g = 0; g < gw * gh; g++) if (gOK[g]) { n++; for (let m = 0; m < M; m++) avgE[m] += gE[g * M + m]; } if (n) for (let m = 0; m < M; m++) avgE[m] /= n; }
  // world-space cache for diffuse hits seen through mirrors / glass (deterministic per cell)
  const wcache = new Map();
  let curI = 0, curJ = 0;
  const Etmp = new Float64Array(M);
  CTX.gather = (px, py, pz, nx, ny, nz, refl, out, depth, kind) => {
    if (!job.gatherRays) return;
    if (depth === CTX.thru && kind === 0) {
      // interpolate from the 4 surrounding screen-space gather points (edge-aware; points on another surface,
      // e.g. behind curved glass, fail the normal / plane tests and fall back to the world cache)
      const fx = (curI - G / 2) / G - gi0, fy = (curJ - G / 2) / G - gj0;
      const a = Math.floor(fx), b = Math.floor(fy), tx = fx - a, ty = fy - b;
      Etmp.fill(0);
      let wsum = 0;
      const zp = (px - B.o[0]) * B.f[0] + (py - B.o[1]) * B.f[1] + (pz - B.o[2]) * B.f[2];
      for (let v = 0; v < 2; v++) for (let u = 0; u < 2; u++) {
        const gi = a + u, gj = b + v;
        if (gi < 0 || gj < 0 || gi >= gw || gj >= gh) continue;
        const g = gj * gw + gi;
        if (!gOK[g]) continue;
        const o = g * 7;
        const nd = nx * gP[o + 3] + ny * gP[o + 4] + nz * gP[o + 5];
        if (nd < 0.7) continue;
        // plane distance test (rejects points across depth discontinuities)
        const pd = Math.abs((gP[o] - px) * nx + (gP[o + 1] - py) * ny + (gP[o + 2] - pz) * nz);
        if (pd > 0.03 * zp + 2) continue;
        const w = (u ? tx : 1 - tx) * (v ? ty : 1 - ty) * Math.pow(nd, 8) + 1e-6;
        wsum += w;
        for (let m = 0; m < M; m++) Etmp[m] += w * gE[g * M + m];
      }
      if (wsum > 0.02) { for (let m = 0; m < M; m++) out[m] += (refl[m] * Etmp[m]) / wsum; return; }
      // near silhouettes the 4 neighbours may all lie on another surface: widen the search (5x5 cells)
      // before falling back to the coarse world cache (avoids gather-cell staircases along edges)
      wsum = 0; Etmp.fill(0);
      for (let v = -2; v <= 3; v++) for (let u = -2; u <= 3; u++) {
        const gi = a + u, gj = b + v;
        if (gi < 0 || gj < 0 || gi >= gw || gj >= gh) continue;
        const g = gj * gw + gi;
        if (!gOK[g]) continue;
        const o = g * 7;
        const nd = nx * gP[o + 3] + ny * gP[o + 4] + nz * gP[o + 5];
        if (nd < 0.7) continue;
        const pd = Math.abs((gP[o] - px) * nx + (gP[o + 1] - py) * ny + (gP[o + 2] - pz) * nz);
        if (pd > 0.03 * zp + 2) continue;
        const dd = (u - tx) ** 2 + (v - ty) ** 2;
        const w = Math.exp(-dd / 2.5) * Math.pow(nd, 8);
        wsum += w;
        for (let m = 0; m < M; m++) Etmp[m] += w * gE[g * M + m];
      }
      if (wsum > 1e-3) { for (let m = 0; m < M; m++) out[m] += (refl[m] * Etmp[m]) / wsum; return; }
    }
    if (kind === 1) { for (let m = 0; m < M; m++) out[m] += refl[m] * avgE[m]; return; }
    // fallback / secondary: world cache keyed by a distance-scaled cell
    const dist = Math.hypot(px - B.o[0], py - B.o[1], pz - B.o[2]);
    const cs = Math.pow(2, Math.ceil(Math.log2(Math.max(4, dist * 0.02))));
    // jittered lookup: each sample reads a cell within ±½ cell of the hit, so the sub-pixel samples blend
    // neighbouring cells (a smooth result) instead of showing the cache grid as blocks
    const hj = hash32(CTX.rrc++ * 0x85ebca6b + curI * 73856093 + curJ * 19349663);
    const jx = (rnd(hj) - 0.5) * cs, jy = (rnd(hj ^ 0x68e31da4) - 0.5) * cs, jz = (rnd(hj ^ 0xb5297a4d) - 0.5) * cs;
    const ci = Math.floor((px + jx) / cs), cj = Math.floor((py + jy) / cs), ck = Math.floor((pz + jz) / cs);
    const key = (Math.log2(cs) | 0) * 1e15 + (((ci * 73856093) ^ (cj * 19349663) ^ (ck * 83492791)) >>> 0) * 32 + (Math.round(nx * 1.5) + 2) * 9 + (Math.round(ny * 1.5) + 2) * 3 + (Math.round(nz * 1.5) + 2);
    let e = wcache.get(key);
    if (!e) {
      const saveH = { ...H }, saveP = { ...P }, saveFP = { ...FP }, saveJ = CTX.jit;
      e = new Float64Array(M);
      gatherAt(px, py, pz, nx, ny, nz, kind === 1 ? 12 : Math.max(16, job.gatherRays >> 1), Math.max(1, (job.bounces || 3) - 1), hash32(ci * 7919 + cj * 31 + ck * 17), e);
      wcache.set(key, e);
      Object.assign(H, saveH); Object.assign(P, saveP); Object.assign(FP, saveFP); CTX.jit = saveJ;
    }
    for (let m = 0; m < M; m++) out[m] += refl[m] * e[m];
  };
  // ---- per-bin output (growable)
  const outB = Array.from({ length: nB }, () => ({ n: 0, idx: new Int32Array(1024), alpha: new Float32Array(1024), vals: new Float32Array(1024 * CB) }));
  const push = (b, idx, a, v) => {
    const o = outB[b];
    if (o.n >= o.idx.length) {
      const cap = o.idx.length * 2;
      const ni = new Int32Array(cap); ni.set(o.idx); o.idx = ni;
      const na = new Float32Array(cap); na.set(o.alpha); o.alpha = na;
      const nv = new Float32Array(cap * CB); nv.set(o.vals); o.vals = nv;
    }
    o.idx[o.n] = idx; o.alpha[o.n] = a; o.vals.set(v, o.n * CB); o.n++;
  };
  const pixA = new Float64Array(nB), pixV = new Float64Array(nB * CB), touched = new Uint8Array(nB);
  // rough-reflection (stochastic) contributions are kept apart per bin so that isolated outliers ("fireflies")
  // can be spread over their neighbourhood afterwards (energy-conserving)
  const pixN = new Float64Array(nB * CB), touchedN = new Uint8Array(nB);
  const noisy = Array.from({ length: nB }, () => ({ pix: [], vals: [] }));
  const vtmp = new Float64Array(CB), vout = new Float32Array(CB);
  const aux = new Float64Array(12);
  const wt1 = new Float64Array(M).fill(1);
  const US = job.bins.us; // slice inverse depths, ascending
  const fwd = B.f;
  const SS2 = SS * SS;
  for (let j = j0; j < j1; j++) {
    CTX.row = j; curJ = j;
    for (let i = i0; i < i1; i++) {
      curI = i;
      pixA.fill(0); pixV.fill(0); touched.fill(0); pixN.fill(0); touchedN.fill(0);
      const ph = hash32(i * 2654435761 + j * 40503 + (job.seed | 0));
      for (let s = 0; s < SS2; s++) {
        const sx = s % SS, sy = (s / SS) | 0;
        // stratified jitter
        const h = hash32(ph + s * 977);
        const jx = (sx + 0.5 + 0.8 * (rnd(h) - 0.5)) / SS, jy = (sy + 0.5 + 0.8 * (rnd(h ^ 0x5bd1e995) - 0.5)) / SS;
        CTX.jit = [(rnd(h + 1) + s / SS2) % 1, (rnd(h + 2) + ((s * 0.618) % 1)) % 1];
        ray(i + jx, j + jy, dtmp);
        const dx = dtmp[0], dy = dtmp[1], dz = dtmp[2];
        // differentials: one sub-sample step
        ray(i + jx + 1 / SS, j + jy, dtmp); aux[0] = B.o[0]; aux[1] = B.o[1]; aux[2] = B.o[2]; aux[3] = dtmp[0]; aux[4] = dtmp[1]; aux[5] = dtmp[2];
        ray(i + jx, j + jy + 1 / SS, dtmp); aux[6] = B.o[0]; aux[7] = B.o[1]; aux[8] = B.o[2]; aux[9] = dtmp[0]; aux[10] = dtmp[1]; aux[11] = dtmp[2];
        COS0 = dx * fwd[0] + dy * fwd[1] + dz * fwd[2];
        nRec = 0; sp = 0; CTX.alphaN = 0; CTX.alphaN = 0;
        traceRay(B.o[0], B.o[1], B.o[2], dx, dy, dz, aux, wt1, 0, 1 / SS2, 0, 0);
        // commit records: dithered depth binning
        const dither = (rnd(h + 3) + s / SS2) % 1;
        for (let r = 0; r < nRec; r++) {
          const z = REC_Z[r];
          const u = z === Infinity ? 0 : 1 / Math.max(1e-9, z);
          let bf;
          if (nB === 1 || u <= US[0]) bf = 0;
          else if (u >= US[nB - 1]) bf = nB - 1;
          else { let lo = 0, hi = nB - 1; while (hi - lo > 1) { const md = (lo + hi) >> 1; if (US[md] <= u) lo = md; else hi = md; } bf = lo + (u - US[lo]) / (US[hi] - US[lo]); }
          let b = Math.floor(bf);
          if (b < nB - 1 && bf - b > dither) b++;
          // rates for this record
          const Lo = r * M;
          let any = REC_A[r] > 0;
          for (let c = 0; c < CB; c++) { const w = W[c]; let v = 0; for (let m = 0; m < M; m++) v += w[m] * REC_L[Lo + m]; vtmp[c] = v; if (v) any = true; }
          if (!any) continue;
          if (REC_K[r] === 1) {
            touchedN[b] = 1; for (let c = 0; c < CB; c++) pixN[b * CB + c] += vtmp[c] / SS2;
            if (REC_A[r] > 0) { touched[b] = 1; pixA[b] += REC_A[r]; }
            continue;
          }
          touched[b] = 1;
          pixA[b] += REC_A[r];
          for (let c = 0; c < CB; c++) pixV[b * CB + c] += vtmp[c] / SS2;
        }
      }
      // visibility-normalised layer contributions (near -> far)
      let Anear = 0;
      const idx = j * N + i;
      for (let b = nB - 1; b >= 0; b--) {
        if (!touched[b] && !touchedN[b]) continue;
        const vis = 1 - Anear;
        const sc = vis > 0.02 ? 1 / vis : 0;
        if (sc && touched[b]) {
          for (let c = 0; c < CB; c++) vout[c] = pixV[b * CB + c] * sc;
          push(b, idx, Math.min(1, pixA[b] * sc), vout);
        }
        if (sc && touchedN[b]) {
          const nz = noisy[b];
          nz.pix.push((j - j0) * (i1 - i0) + (i - i0));
          for (let c = 0; c < CB; c++) nz.vals.push(pixN[b * CB + c] * sc);
        }
        Anear = Math.min(1, Anear + pixA[b]);
      }
    }
  }
  // firefly spreading: a pixel whose rough-reflection signal exceeds 4x the median of its 5x5 neighbourhood keeps
  // that much; the excess is redistributed over a Gaussian footprint sized to the excess (energy is conserved)
  const NB = new Float32Array(25);
  const bw = i1 - i0, bh = j1 - j0;
  for (let b = 0; b < nB; b++) {
    const nz = noisy[b];
    if (!nz.pix.length) continue;
    const Lb = new Float32Array(bw * bh), V = new Float32Array(bw * bh * CB);
    for (let e = 0; e < nz.pix.length; e++) {
      const p = nz.pix[e]; let l = 0;
      for (let c = 0; c < CB; c++) { const v = nz.vals[e * CB + c]; V[p * CB + c] = v; l += v; }
      Lb[p] = l;
    }
    const O = Float32Array.from(V);
    // typical level of this component in the block (median of non-zero pixels, sampled)
    const smp = [];
    for (let e = 0; e < nz.pix.length; e += Math.max(1, (nz.pix.length / 2048) | 0)) { const v = Lb[nz.pix[e]]; if (v > 0) smp.push(v); }
    smp.sort((a, b) => a - b);
    const typ = smp.length ? smp[smp.length >> 1] : 0;
    for (const p of nz.pix) {
      const l = Lb[p];
      if (l <= 0) continue;
      const x = p % bw, y = (p / bw) | 0;
      // robust local level: median of the 5x5 neighbourhood (fireflies can be dense, so not the max)
      let nn = 0;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= bw || yy >= bh) continue;
        NB[nn++] = Lb[yy * bw + xx];
      }
      const med = quickMedian(NB, nn);
      if (l <= 3 * med + 1e-30) continue;
      // keep 1.5x the local level; spread the rest so that it adds at most ~40% of the local level (radius 2..32)
      const keep = 1.5 * med, ref = Math.max(med, 0.5 * typ, 1e-4 * l);
      const ex = 1 - keep / l;
      const area = (l - keep) / (0.4 * ref);
      const rad = Math.max(2, Math.min(32, Math.ceil(Math.sqrt(area / Math.PI) * 1.4)));
      const sg2 = 2 * (rad / 2) ** 2;
      let wsum = 0;
      for (let dy = -rad; dy <= rad; dy++) for (let dx = -rad; dx <= rad; dx++) {
        const xx = x + dx, yy = y + dy, d2 = dx * dx + dy * dy;
        if (d2 > rad * rad || xx < 0 || yy < 0 || xx >= bw || yy >= bh) continue;
        wsum += Math.exp(-d2 / sg2);
      }
      for (let c = 0; c < CB; c++) {
        const mv = V[p * CB + c] * ex;
        if (!mv) continue;
        O[p * CB + c] -= mv;
        const f = mv / wsum;
        for (let dy = -rad; dy <= rad; dy++) for (let dx = -rad; dx <= rad; dx++) {
          const xx = x + dx, yy = y + dy, d2 = dx * dx + dy * dy;
          if (d2 > rad * rad || xx < 0 || yy < 0 || xx >= bw || yy >= bh) continue;
          O[(yy * bw + xx) * CB + c] += f * Math.exp(-d2 / sg2);
        }
      }
    }
    // light denoise: normalised 5x5 Gaussian over pixels that carry this component (glossy reflections are smooth;
    // pixels without it, e.g. matte objects in front, are not bled into)
    const mask = new Uint8Array(bw * bh);
    for (let p = 0; p < bw * bh; p++) for (let c = 0; c < CB; c++) if (O[p * CB + c]) { mask[p] = 1; break; }
    const O2 = new Float32Array(O.length);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      const p = y * bw + x;
      if (!mask[p]) continue;
      let ws = 0;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= bw || yy >= bh || !mask[yy * bw + xx]) continue;
        const w = GW5[(dy + 2) * 5 + dx + 2], q = (yy * bw + xx) * CB;
        ws += w;
        for (let c = 0; c < CB; c++) O2[p * CB + c] += w * O[q + c];
      }
      for (let c = 0; c < CB; c++) O2[p * CB + c] /= ws;
    }
    for (let p = 0; p < bw * bh; p++) {
      let any = false;
      for (let c = 0; c < CB; c++) { vout[c] = O2[p * CB + c]; if (vout[c]) any = true; }
      if (any) push(b, (j0 + ((p / bw) | 0)) * N + i0 + (p % bw), 0, vout);
    }
  }
  return outB.map((o) => ({ n: o.n, idx: o.idx.slice(0, o.n), alpha: o.alpha.slice(0, o.n), vals: o.vals.slice(0, o.n * CB) }));
}

const GW5 = Float32Array.from({ length: 25 }, (_, i) => Math.exp(-(((i % 5) - 2) ** 2 + (((i / 5) | 0) - 2) ** 2) / (2 * 1.1 * 1.1)));
function quickMedian(a, n) {
  const b = Array.from(a.subarray(0, n)).sort((x, y) => x - y);
  return n ? b[n >> 1] : 0;
}

/** Indirect-light gather points for global gather indices [gi0,gi1) x [gj0,gj1) (pixel centre = g·G + G/2). */
/** first opaque hit along a ray (into H): thin glass and see-through meshes / fences / blinds are looked through,
 *  so screen-space indirect light is gathered on what most of each pixel actually shows */
function firstOpaque(ox, oy, oz, dx, dy, dz) {
  for (let pass = 0; pass < 8; pass++) {
    if (!intersect(ox, oy, oz, dx, dy, dz)) return false;
    const m = H.m;
    if (m.kind !== 'glass' && !(m.pattern && m.pattern.see)) return true;
    ox = H.px + dx * EPS; oy = H.py + dy * EPS; oz = H.pz + dz * EPS;
  }
  return true;
}
export function gatherGrid(job) {
  const { q, x0, y0, k } = job.grid;
  const B = camBasis(job.cam);
  const G = job.gatherStep;
  const [gi0, gi1] = job.gcols, [gj0, gj1] = job.grows;
  const gw = gi1 - gi0, gh = gj1 - gj0;
  const gP = new Float64Array(gw * gh * 7), gE = new Float64Array(gw * gh * M), gOK = new Uint8Array(gw * gh);
  CTX.rowFactor = null; CTX.nShadow = job.nShadow || 8; CTX.nRect = job.nRect || 2; CTX.maxDepth = 2; CTX.minW = 1e-3; CTX.nRough = 1; CTX.rr = false; CTX.curW = 1;
  const Eg = new Float64Array(M);
  for (let gj = 0; gj < gh; gj++) for (let gi = 0; gi < gw; gi++) {
    const pi = (gi0 + gi) * G + G / 2, pj = (gj0 + gj) * G + G / 2;
    const tx = (x0 + pi * q) / k, ty = (y0 - pj * q) / k;
    let dx = B.f[0] + tx * B.r[0] + ty * B.u[0], dy = B.f[1] + tx * B.r[1] + ty * B.u[1], dz = B.f[2] + tx * B.r[2] + ty * B.u[2];
    const l = Math.hypot(dx, dy, dz); dx /= l; dy /= l; dz /= l;
    sp = 0;
    if (!firstOpaque(B.o[0], B.o[1], B.o[2], dx, dy, dz)) continue;
    let nx = H.nx, ny = H.ny, nz = H.nz;
    if (nx * dx + ny * dy + nz * dz > 0) { nx = -nx; ny = -ny; nz = -nz; }
    const m = H.m;
    if (m.kind === 'metal' || m.kind === 'glass' || m.kind === 'emit') continue;
    const g = gj * gw + gi;
    gP.set([H.px, H.py, H.pz, nx, ny, nz, (H.px - B.o[0]) * B.f[0] + (H.py - B.o[1]) * B.f[1] + (H.pz - B.o[2]) * B.f[2]], g * 7);
    gatherAt(H.px, H.py, H.pz, nx, ny, nz, job.gatherRays, job.bounces || 3, hash32(((gi0 + gi) * 73856093) ^ ((gj0 + gj) * 19349663) ^ (job.seed | 0)), Eg);
    gE.set(Eg, g * M);
    gOK[g] = 1;
  }
  return { gP, gE, gOK };
}

/**
 * Low-resolution metering trace (1 sample / pixel): luminance (cd/m²), XYZ (for the scene preview), the
 * per-channel rate weights for auto-exposure, axial depth of the first hit (autofocus), the range of
 * image depths (incl. reflections), and per-pixel spectral radiance (for flare sources).
 */
export function traceMeter(job, rowFactorFn) {
  const { N, q, x0, y0, k } = job.grid;
  const [j0, j1] = job.rows, [i0, i1] = job.cols;
  const B = camBasis(job.cam);
  CTX.rowFactor = rowFactorFn; CTX.nShadow = 4; CTX.nRect = 1; CTX.maxDepth = 4; CTX.minW = 1e-3; CTX.nRough = 1; CTX.rr = false; CTX.curW = 1;
  const w = i1 - i0, h = j1 - j0;
  const Y = new Float32Array(w * h), X = new Float32Array(w * h), Z = new Float32Array(w * h), rate = new Float32Array(w * h), depth = new Float32Array(w * h);
  const spec = new Float32Array(w * h * M), isLight = new Uint8Array(w * h);
  let uLo = Infinity, uHi = -Infinity;
  const G = job.gatherStep || 6;
  // coarse gather grid shared by this block
  const gw = Math.ceil(w / G) + 1, gh = Math.ceil(h / G) + 1;
  const gE = new Float64Array(gw * gh * M), gN = new Float64Array(gw * gh * 3), gOK = new Uint8Array(gw * gh), gPm = new Float64Array(gw * gh * 7);
  const dir = (fx, fy) => {
    const xx = x0 + fx * q, yy = y0 - fy * q;
    const tx = xx / k, ty = yy / k;
    let dx = B.f[0] + tx * B.r[0] + ty * B.u[0], dy = B.f[1] + tx * B.r[1] + ty * B.u[1], dz = B.f[2] + tx * B.r[2] + ty * B.u[2];
    const l = Math.hypot(dx, dy, dz);
    return [dx / l, dy / l, dz / l];
  };
  const Eg = new Float64Array(M);
  if (job.gatherRays) for (let gj = 0; gj < gh; gj++) for (let gi = 0; gi < gw; gi++) {
    const d = dir(i0 + gi * G + 0.5, j0 + gj * G + 0.5);
    if (!firstOpaque(B.o[0], B.o[1], B.o[2], d[0], d[1], d[2])) continue;
    let nx = H.nx, ny = H.ny, nz = H.nz;
    if (nx * d[0] + ny * d[1] + nz * d[2] > 0) { nx = -nx; ny = -ny; nz = -nz; }
    const hp = [H.px, H.py, H.pz, nx, ny, nz, Math.hypot(H.px - B.o[0], H.py - B.o[1], H.pz - B.o[2])];
    gatherAt(H.px, H.py, H.pz, nx, ny, nz, job.gatherRays, job.bounces || 2, hash32(gi * 7919 + gj * 104729 + (job.seed | 0)), Eg);
    const g = gj * gw + gi;
    gE.set(Eg, g * M); gN.set([nx, ny, nz], g * 3); gOK[g] = 1;
    gPm.set(hp, g * 7);
  }
  if (job.gatherRays) gE.set(smoothGather(gPm, gE, gOK, gw, gh, 2));
  let ci = 0, cj = 0;
  const mcache = new Map();
  CTX.gather = (px, py, pz, nx, ny, nz, refl, out) => {
    if (!job.gatherRays) return;
    const fx = ci / G, fy = cj / G;
    const a = Math.min(gw - 2, Math.floor(fx)), b = Math.min(gh - 2, Math.floor(fy));
    let ws = 0;
    Eg.fill(0);
    for (let v = 0; v < 2; v++) for (let u = 0; u < 2; u++) {
      const g = (b + v) * gw + a + u;
      if (!gOK[g]) continue;
      const nd = nx * gN[g * 3] + ny * gN[g * 3 + 1] + nz * gN[g * 3 + 2];
      if (nd < 0.5) continue;
      const ww = (u ? fx - a : 1 - fx + a) * (v ? fy - b : 1 - fy + b) + 1e-4;
      ws += ww;
      for (let m = 0; m < M; m++) Eg[m] += ww * gE[g * M + m];
    }
    if (ws > 0) { for (let m = 0; m < M; m++) out[m] += (refl[m] * Eg[m]) / ws; return; }
    // no screen-space neighbour on this surface (e.g. a surface seen in a mirror): coarse world cache, as in the
    // main trace, so reflections are metered with their indirect light
    const cs = Math.pow(2, Math.ceil(Math.log2(Math.max(8, Math.hypot(px - B.o[0], py - B.o[1], pz - B.o[2]) * 0.04))));
    const cx = Math.floor(px / cs), cy = Math.floor(py / cs), cz = Math.floor(pz / cs);
    const key = (Math.log2(cs) | 0) * 1e15 + (((cx * 73856093) ^ (cy * 19349663) ^ (cz * 83492791)) >>> 0) * 32 + (Math.round(nx * 1.5) + 2) * 9 + (Math.round(ny * 1.5) + 2) * 3 + (Math.round(nz * 1.5) + 2);
    let e = mcache.get(key);
    if (!e) {
      const saveH = { ...H }, saveP = { ...P }, saveFP = { ...FP }, saveJ = CTX.jit;
      e = new Float64Array(M);
      gatherAt(px, py, pz, nx, ny, nz, 16, 1, hash32(cx * 7919 + cy * 31 + cz * 17), e);
      mcache.set(key, e);
      Object.assign(H, saveH); Object.assign(P, saveP); Object.assign(FP, saveFP); CTX.jit = saveJ;
    }
    for (let m = 0; m < M; m++) out[m] += refl[m] * e[m];
  };
  const wt1 = new Float64Array(M).fill(1);
  const auxM = new Float64Array(12);
  const Wl = job.Wlum; // rate-luminance weights (bins)
  for (let j = j0; j < j1; j++) {
    CTX.row = j; cj = j - j0;
    for (let i = i0; i < i1; i++) {
      ci = i - i0;
      const d = dir(i + 0.5, j + 0.5), da = dir(i + 1.5, j + 0.5), db = dir(i + 0.5, j + 1.5);
      auxM[0] = auxM[6] = B.o[0]; auxM[1] = auxM[7] = B.o[1]; auxM[2] = auxM[8] = B.o[2];
      auxM[3] = da[0]; auxM[4] = da[1]; auxM[5] = da[2]; auxM[9] = db[0]; auxM[10] = db[1]; auxM[11] = db[2];
      COS0 = d[0] * B.f[0] + d[1] * B.f[1] + d[2] * B.f[2];
      nRec = 0; sp = 0; CTX.alphaN = 0;
      CTX.jit = [rnd(hash32(i * 31 + j * 977)), rnd(hash32(i * 131 + j * 71))];
      traceRay(B.o[0], B.o[1], B.o[2], d[0], d[1], d[2], auxM, wt1, 0, 1, 0, 0);
      const o = (j - j0) * w + (i - i0);
      let yy = 0, xx = 0, zz = 0, rr = 0, zmin = Infinity;
      for (let r = 0; r < nRec; r++) {
        const Lo = r * M;
        for (let m = 0; m < M; m++) { const L = REC_L[Lo + m]; xx += XB[m] * L; yy += YB[m] * L; zz += ZB[m] * L; rr += Wl[m] * L; spec[o * M + m] += L; }
        const z = REC_Z[r];
        const u = z === Infinity ? 0 : 1 / z;
        if (u < uLo) uLo = u; if (u > uHi) uHi = u;
        if (REC_A[r] > 0 && z < zmin) zmin = z;
        if (REC_LIGHT[r]) isLight[o] = 1;
      }
      Y[o] = yy; X[o] = xx; Z[o] = zz; rate[o] = rr; depth[o] = zmin === Infinity ? 1e12 : zmin;
    }
  }
  return { w, h, Y, X, Z, rate, depth, spec, isLight, uLo, uHi };
}

/** Axial depth along a single ray from the camera (tap-to-focus). */
export function probeDepth(cam, tx, ty) {
  const B = camBasis(cam);
  let dx = B.f[0] + tx * B.r[0] + ty * B.u[0], dy = B.f[1] + tx * B.r[1] + ty * B.u[1], dz = B.f[2] + tx * B.r[2] + ty * B.u[2];
  const l = Math.hypot(dx, dy, dz); dx /= l; dy /= l; dz /= l;
  if (!intersect(B.o[0], B.o[1], B.o[2], dx, dy, dz)) return Infinity;
  return H.t * (dx * B.f[0] + dy * B.f[1] + dz * B.f[2]);
}

export function sceneLoaded(key) { return S && S.key === key; }

/** Fraction of each light/sun visible from the camera (occlusion test toward its centre). list: [{dir:[x,y,z] unit, dist}] */
export function lightVisibility(cam, list) {
  const o = cam.pos;
  return list.map((l) => shadowT(o[0], o[1], o[2], l.dir[0], l.dir[1], l.dir[2], l.dist, l.obj ?? -1, null));
}
