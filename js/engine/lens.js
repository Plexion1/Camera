// Sequential lens model + real ray tracer.
// Units: mm. Optical axis = +z, light travels toward +z. First surface vertex at z = 0.
// A lens spec is { name, surfaces: [ {r, t, glass, sd, k, asph:[A4,A6,...], coat, stop, ideal, f} ] }
//   r: radius of curvature (0 or ±Infinity => flat), t: distance to next vertex (last: back focus, set by focus)
//   glass: medium AFTER the surface ('AIR' or glass name / {nd, vd}), sd: clear semi-diameter
//   k: conic constant, asph: even asphere coefficients for ρ^4, ρ^6, ...
//   stop: true marks the aperture stop (iris). ideal: true marks a perfect thin lens of focal length f.
import { indexFn } from './glass.js';
import { LAMBDA } from './spectra.js';

export const LAMBDA_D = 587.56;

export function cloneSpec(spec) { return JSON.parse(JSON.stringify(spec, (k, v) => (v === Infinity ? 'Infinity' : v)), (k, v) => (v === 'Infinity' ? Infinity : v)); }

/** Compile a lens spec into flat arrays for fast tracing. */
export function buildLens(spec) {
  const S = spec.surfaces;
  const n = S.length;
  const L = {
    spec, n,
    z: new Float64Array(n), c: new Float64Array(n), k: new Float64Array(n), sd: new Float64Array(n),
    asph: [], glass: [], nfn: [], coat: [], ideal: new Uint8Array(n), fIdeal: new Float64Array(n),
    stop: -1, irisTest: null, stopR: 1,
  };
  let z = 0;
  for (let i = 0; i < n; i++) {
    const s = S[i];
    L.z[i] = z;
    L.c[i] = s.r && isFinite(s.r) ? 1 / s.r : 0;
    L.k[i] = s.k || 0;
    L.sd[i] = s.sd || 10;
    L.asph.push(s.asph && s.asph.some((a) => a) ? Float64Array.from(s.asph) : null);
    L.glass.push(s.glass || 'AIR');
    L.nfn.push(indexFn(s.glass || 'AIR'));
    L.coat.push(s.coat || 'multi');
    if (s.stop) { L.stop = i; L.stopR = s.sd; }
    if (s.ideal) { L.ideal[i] = 1; L.fIdeal[i] = s.f; }
    z += i < n - 1 ? s.t : 0;
  }
  L.lastZ = L.z[n - 1];
  L.imageZ = L.lastZ + S[n - 1].t; // sensor plane
  if (L.stop < 0) { L.stop = 0; L.stopR = L.sd[0]; }
  return L;
}

/** Refractive indices of each medium (index -1 = object space) at wavelength nm. Returns Float64Array n+1, [0] = object space */
export function mediaIndices(L, nm) {
  const a = new Float64Array(L.n + 1);
  a[0] = 1;
  for (let i = 0; i < L.n; i++) a[i + 1] = L.nfn[i](nm);
  return a;
}

// ---------------- Paraxial optics ----------------
/** Trace a paraxial ray (y, u) starting at the first vertex plane. Returns arrays of y and u after each surface. */
function parax(L, nIdx, y0, u0, upTo = L.n) {
  let y = y0, u = u0;
  const ys = [], us = [];
  for (let i = 0; i < upTo; i++) {
    const n1 = nIdx[i], n2 = nIdx[i + 1];
    if (L.ideal[i]) u = u - y / L.fIdeal[i];
    else u = (n1 * u - y * (n2 - n1) * L.c[i]) / n2;
    ys.push(y); us.push(u);
    if (i < L.n - 1) y = y + u * (L.z[i + 1] - L.z[i]);
  }
  return { ys, us, y, u };
}

/** First-order properties at wavelength nm */
export function paraxial(L, nm = LAMBDA_D) {
  const nIdx = mediaIndices(L, nm);
  const r1 = parax(L, nIdx, 1, 0);
  const yl = r1.y, ul = r1.u;
  const efl = -1 / ul;
  const bfl = -yl / ul; // from last vertex to rear focal point
  // stop images
  const s = L.stop;
  const a = parax(L, nIdx, 1, 0, s + 1).ys[s]; // y at stop for ray (1,0)
  const b = parax(L, nIdx, 0, 1, s + 1).ys[s]; // y at stop for ray (0,1)
  // chief ray from infinity with object-space angle u crosses axis at z = -b/a... y0 = -u*b/a, crosses axis at z_ep = -y0/u = b/a
  const epZ = s === 0 ? L.z[0] : b / a;
  const epR = L.stopR / Math.abs(a);
  // exit pupil: trace a ray through stop centre (y=0, u=1 at stop) to image space
  let xpZ = L.lastZ, xpR = L.stopR;
  {
    // ray at stop: y=0, u=1 (in stop medium). propagate forward
    let y = 0, u = 1, yM = L.stopR, uM = 0; // chief & marginal-from-stop-edge
    for (let i = s + 1; i < L.n; i++) {
      const dz = L.z[i] - L.z[i - 1];
      y += u * dz; yM += uM * dz;
      const n1 = nIdx[i], n2 = nIdx[i + 1];
      if (L.ideal[i]) { u = u - y / L.fIdeal[i]; uM = uM - yM / L.fIdeal[i]; }
      else { u = (n1 * u - y * (n2 - n1) * L.c[i]) / n2; uM = (n1 * uM - yM * (n2 - n1) * L.c[i]) / n2; }
    }
    if (s < L.n - 1) {
      // chief ray in image space: y + u*(z - lastZ) = 0
      const zx = L.lastZ - y / u;
      xpZ = zx;
      // pupil radius: marginal-from-stop-edge ray height at xp plane after propagating ... approximate with magnification
      xpR = Math.abs(yM + uM * (zx - L.lastZ));
    } else { xpZ = L.z[s]; xpR = L.stopR; }
  }
  // Petzval sum
  let petz = 0;
  for (let i = 0; i < L.n; i++) {
    const n1 = nIdx[i], n2 = nIdx[i + 1];
    if (L.ideal[i]) petz += 1 / L.fIdeal[i];
    else petz += ((n2 - n1) * L.c[i]) / (n1 * n2);
  }
  return { efl, bfl, epZ, epR, xpZ, xpR, stopScale: a, petzval: petz, fNumber: efl / (2 * epR) };
}

/** Back focal distance (last vertex -> image) for an object at distance d (from the entrance pupil). */
export function imageDistanceFor(L, d, nm = LAMBDA_D) {
  const p = paraxial(L, nm);
  const nIdx = mediaIndices(L, nm);
  if (!isFinite(d) || d > 1e8) return p.bfl;
  const zObj = p.epZ - d; // object plane z
  // marginal ray from axial object point: at first vertex y = h, u = h / (0 - zObj)
  const h = 1e-3;
  const r = parax(L, nIdx, h, h / (L.z[0] - zObj));
  return -r.y / r.u;
}

/** Set the stop radius so that the (infinity) f-number equals N. */
export function setFNumber(L, N) {
  const nIdx = mediaIndices(L, LAMBDA_D);
  const a = parax(L, nIdx, 1, 0, L.stop + 1).ys[L.stop];
  const efl = paraxial(L).efl;
  L.stopR = Math.abs((efl / (2 * N)) * a);
  L.sd[L.stop] = L.stopR;
  return L.stopR;
}

/** Move the sensor so objects at distance d (from EP) are in focus. Returns new image z. */
export function focusAt(L, d, nm = LAMBDA_D) {
  const bfd = imageDistanceFor(L, d, nm);
  L.imageZ = L.lastZ + bfd;
  return L.imageZ;
}

// ---------------- Real ray tracing ----------------
function sag(L, i, r2) {
  const c = L.c[i], k = L.k[i];
  let s = 0;
  if (c !== 0) {
    const q = 1 - (1 + k) * c * c * r2;
    s = (c * r2) / (1 + Math.sqrt(Math.max(q, 1e-12)));
  }
  const A = L.asph[i];
  if (A) { let p = r2 * r2; for (let j = 0; j < A.length; j++) { s += A[j] * p; p *= r2; } }
  return s;
}
// d(sag)/d(r2) * 2  -> gives dz/dx = x * dsag2, dz/dy = y * dsag2
function dsag2(L, i, r2) {
  const c = L.c[i], k = L.k[i];
  let d = 0;
  if (c !== 0) {
    const q = Math.sqrt(Math.max(1 - (1 + k) * c * c * r2, 1e-12));
    d = c / q; // d/dr of conic sag = c r / sqrt(1-(1+k)c²r²) => per r: c/q
  }
  const A = L.asph[i];
  if (A) { let p = r2; for (let j = 0; j < A.length; j++) { d += (2 * j + 4) * A[j] * p; p *= r2; } }
  return d;
}

/**
 * Intersect a ray with surface i. Ray state in R (Float64Array 6: x,y,z,dx,dy,dz) is updated in place
 * to the hit point. Returns false if missed / outside clear aperture. Also writes surface normal into N.
 */
const N3 = new Float64Array(3);
function intersect(L, i, R, checkAperture) {
  const zi = L.z[i];
  let px = R[0], py = R[1], pz = R[2] - zi;
  const dx = R[3], dy = R[4], dz = R[5];
  const c = L.c[i];
  let t;
  if (c === 0 || L.ideal[i]) {
    if (Math.abs(dz) < 1e-12) return false;
    t = -pz / dz;
  } else {
    const B = c * (px * dx + py * dy + pz * dz) - dz;
    const C = c * (px * px + py * py + pz * pz) - 2 * pz;
    const disc = B * B - c * C;
    if (disc < 0) return false;
    const den = -B + Math.sign(dz || 1) * Math.sqrt(disc);
    if (Math.abs(den) < 1e-15) return false;
    t = C / den;
  }
  let x = px + t * dx, y = py + t * dy, z = pz + t * dz;
  if (L.k[i] !== 0 || L.asph[i]) {
    // Newton iterations on f(t) = z(t) - sag(x(t), y(t))
    for (let it = 0; it < 12; it++) {
      const r2 = x * x + y * y;
      const f = z - sag(L, i, r2);
      const d2 = dsag2(L, i, r2);
      const fp = dz - d2 * (x * dx + y * dy);
      if (Math.abs(fp) < 1e-14) break;
      const dt = f / fp;
      t -= dt;
      x = px + t * dx; y = py + t * dy; z = pz + t * dz;
      if (Math.abs(dt) < 1e-10) break;
    }
  }
  const r2 = x * x + y * y;
  if (checkAperture && r2 > L.sd[i] * L.sd[i]) return false;
  if (!isFinite(x) || !isFinite(y)) return false;
  R[0] = x; R[1] = y; R[2] = z + zi;
  // normal (pointing toward +z side), un-normalised (-dz/dx, -dz/dy, 1)
  if (L.ideal[i] || (c === 0 && !L.asph[i])) { N3[0] = 0; N3[1] = 0; N3[2] = 1; }
  else {
    const d2 = dsag2(L, i, r2);
    const nx = -x * d2, ny = -y * d2, nz = 1;
    const inv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
    N3[0] = nx * inv; N3[1] = ny * inv; N3[2] = nz * inv;
  }
  return true;
}

function refract(R, n1, n2) {
  const eta = n1 / n2;
  let nx = N3[0], ny = N3[1], nz = N3[2];
  let cosi = -(nx * R[3] + ny * R[4] + nz * R[5]);
  if (cosi < 0) { nx = -nx; ny = -ny; nz = -nz; cosi = -cosi; }
  const k = 1 - eta * eta * (1 - cosi * cosi);
  if (k < 0) return false; // TIR
  const f = eta * cosi - Math.sqrt(k);
  R[3] = eta * R[3] + f * nx; R[4] = eta * R[4] + f * ny; R[5] = eta * R[5] + f * nz;
  return true;
}

function reflect(R) {
  const d = N3[0] * R[3] + N3[1] * R[4] + N3[2] * R[5];
  R[3] -= 2 * d * N3[0]; R[4] -= 2 * d * N3[1]; R[5] -= 2 * d * N3[2];
}

function idealLens(R, f) {
  // perfect thin lens acting on direction tangents
  const sx = R[3] / R[5], sy = R[4] / R[5];
  const nsx = sx - R[0] / f, nsy = sy - R[1] / f;
  const inv = 1 / Math.sqrt(1 + nsx * nsx + nsy * nsy);
  R[3] = nsx * inv; R[4] = nsy * inv; R[5] = inv;
}

/**
 * Trace one ray forward through all surfaces to the image plane.
 * R: Float64Array(6) start state (in object space). nIdx: media indices for the wavelength.
 * Returns true if the ray reaches the sensor; R holds the hit point at the sensor plane.
 * stopUV (optional Float64Array(2)) receives normalised stop coordinates.
 */
export function traceToImage(L, R, nIdx, stopUV, imageZ = L.imageZ) {
  for (let i = 0; i < L.n; i++) {
    if (!intersect(L, i, R, true)) return false;
    if (i === L.stop) {
      const u = R[0] / L.stopR, v = R[1] / L.stopR;
      if (stopUV) { stopUV[0] = u; stopUV[1] = v; }
      if (L.irisTest && !L.irisTest(u, v)) return false;
    }
    if (L.ideal[i]) idealLens(R, L.fIdeal[i]);
    else if (nIdx[i] !== nIdx[i + 1] || L.c[i] !== 0) { if (!refract(R, nIdx[i], nIdx[i + 1])) return false; }
  }
  if (R[5] <= 0) return false;
  const t = (imageZ - R[2]) / R[5];
  R[0] += t * R[3]; R[1] += t * R[4]; R[2] = imageZ;
  return true;
}

/**
 * Soft trace used by the optimiser: never clips on apertures. Returns 0 on success (R at image plane),
 * otherwise a positive "failure severity" that varies smoothly with the design (how far from grazing / TIR,
 * and how early in the lens it failed), so the optimiser has a gradient to escape failing configurations.
 */
export function traceSoft(L, R, nIdx, imageZ = L.imageZ, hmax = null) {
  for (let i = 0; i < L.n; i++) {
    if (!intersect(L, i, R, false)) return 10 + (L.n - i) * 2;
    if (hmax) { const h = Math.hypot(R[0], R[1]); if (h > hmax[i]) hmax[i] = h; }
    if (L.ideal[i]) { idealLens(R, L.fIdeal[i]); continue; }
    const eta = nIdx[i] / nIdx[i + 1];
    let cosi = -(N3[0] * R[3] + N3[1] * R[4] + N3[2] * R[5]);
    cosi = Math.abs(cosi);
    const k = 1 - eta * eta * (1 - cosi * cosi);
    if (k < 0.02) return 1 + (L.n - i) * 2 + (0.02 - k) * 50;
    refract(R, nIdx[i], nIdx[i + 1]);
  }
  if (R[5] <= 0.05) return 1 + (0.05 - R[5]) * 50;
  const t = (imageZ - R[2]) / R[5];
  R[0] += t * R[3]; R[1] += t * R[4]; R[2] = imageZ;
  return 0;
}

/** Single surface step (intersect without clipping + refract). Exported for diagnostics. */
export function _step(L, i, R, nIdx) {
  if (!intersect(L, i, R, false)) return false;
  if (L.ideal[i]) { idealLens(R, L.fIdeal[i]); return true; }
  return refract(R, nIdx[i], nIdx[i + 1]);
}

/** Trace a ghost path: reflect at surface b (going forward), then at surface a (going backward), a < b. */
export function traceGhost(L, R, nIdx, a, b, imageZ = L.imageZ) {
  for (let i = 0; i < Math.min(b, L.n); i++) {
    if (!intersect(L, i, R, true)) return false;
    if (i === L.stop && L.irisTest && !L.irisTest(R[0] / L.stopR, R[1] / L.stopR)) return false;
    if (L.ideal[i]) idealLens(R, L.fIdeal[i]); else if (!refract(R, nIdx[i], nIdx[i + 1])) return false;
  }
  if (b === L.n) {
    // reflection off the sensor surface (flat image plane)
    if (R[5] <= 0) return false;
    const t = (imageZ - R[2]) / R[5];
    R[0] += t * R[3]; R[1] += t * R[4]; R[2] = imageZ;
    R[5] = -R[5];
  } else {
    if (!intersect(L, b, R, true)) return false;
    reflect(R);
  }
  for (let i = b - 1; i > a; i--) {
    if (!intersect(L, i, R, true)) return false;
    if (i === L.stop && L.irisTest && !L.irisTest(R[0] / L.stopR, R[1] / L.stopR)) return false;
    if (L.ideal[i]) idealLens(R, -L.fIdeal[i]); else if (!refract(R, nIdx[i + 1], nIdx[i])) return false;
  }
  if (!intersect(L, a, R, true)) return false;
  reflect(R);
  for (let i = a + 1; i < L.n; i++) {
    if (!intersect(L, i, R, true)) return false;
    if (i === L.stop && L.irisTest && !L.irisTest(R[0] / L.stopR, R[1] / L.stopR)) return false;
    if (L.ideal[i]) idealLens(R, L.fIdeal[i]); else if (!refract(R, nIdx[i], nIdx[i + 1])) return false;
  }
  if (R[5] <= 0) return false;
  const t = (imageZ - R[2]) / R[5];
  R[0] += t * R[3]; R[1] += t * R[4]; R[2] = imageZ;
  return true;
}

/** Initialise ray from object point (or direction for infinity) aimed at point (ax, ay) on the plane z = aimZ. */
export function aimRay(R, obj, ax, ay, aimZ) {
  if (obj.inf) {
    // parallel beam with direction (tx, ty, 1) normalised; start 1 unit before first surface
    const inv = 1 / Math.sqrt(1 + obj.tx * obj.tx + obj.ty * obj.ty);
    const dx = obj.tx * inv, dy = obj.ty * inv, dz = inv;
    const z0 = -20 - Math.abs(aimZ);
    const t = (z0 - aimZ) / dz;
    R[0] = ax + t * dx; R[1] = ay + t * dy; R[2] = z0; R[3] = dx; R[4] = dy; R[5] = dz;
  } else {
    const dx = ax - obj.x, dy = ay - obj.y, dz = aimZ - obj.z;
    const inv = 1 / Math.sqrt(dx * dx + dy * dy + dz * dz);
    R[0] = obj.x; R[1] = obj.y; R[2] = obj.z; R[3] = dx * inv; R[4] = dy * inv; R[5] = dz * inv;
  }
}

/** Object point helper: field given as image-space-ish field angle (tan) at depth d from the EP. */
export function objectPoint(L, tanX, tanY, d, epZ) {
  if (!isFinite(d) || d > 1e8) return { inf: true, tx: tanX, ty: tanY };
  return { inf: false, x: tanX * d, y: tanY * d, z: epZ - d };
}

const RR = new Float64Array(6);

/** Find where the real chief ray (through stop centre) crosses the EP plane, by Newton iteration. */
export function findChief(L, obj, nIdx, epZ) {
  let ax = 0, ay = 0;
  if (!obj.inf && Math.abs(obj.x) + Math.abs(obj.y) < 1e-12) return [0, 0];
  if (obj.inf && Math.abs(obj.tx) + Math.abs(obj.ty) < 1e-12) return [0, 0];
  const stopHit = (x, y) => {
    aimRay(RR, obj, x, y, epZ);
    for (let i = 0; i <= L.stop; i++) {
      if (!intersect(L, i, RR, false)) return null;
      if (i === L.stop) return [RR[0], RR[1]];
      if (L.ideal[i]) idealLens(RR, L.fIdeal[i]); else if (!refract(RR, nIdx[i], nIdx[i + 1])) return null;
    }
    return null;
  };
  const h = 1e-4 * (L.stopR + 1);
  for (let it = 0; it < 20; it++) {
    const s = stopHit(ax, ay);
    if (!s) break;
    if (Math.hypot(s[0], s[1]) < 1e-9) break;
    const sx = stopHit(ax + h, ay), sy = stopHit(ax, ay + h);
    if (!sx || !sy) break;
    const j11 = (sx[0] - s[0]) / h, j21 = (sx[1] - s[1]) / h, j12 = (sy[0] - s[0]) / h, j22 = (sy[1] - s[1]) / h;
    const det = j11 * j22 - j12 * j21;
    if (Math.abs(det) < 1e-14) break;
    ax -= (j22 * s[0] - j12 * s[1]) / det;
    ay -= (-j21 * s[0] + j11 * s[1]) / det;
  }
  return [ax, ay];
}

/**
 * Trace a rectangular grid of rays across the entrance pupil for an object point.
 * Returns { nx, pts: Float64Array(2*(g+1)^2) image coords of grid corners, ok: Uint8Array corners passing,
 *           cw: Float32Array(g*g) cell weights (fraction of the cell transmitted, x obliquity), cx, cy (centroid),
 *           chief: [x,y] chief-ray image point, passFrac }
 */
export function pupilGrid(L, obj, nm, g, opts = {}) {
  const nIdx = mediaIndices(L, nm);
  const p = opts.parax || paraxial(L, nm);
  const epZ = p.epZ;
  const chief = findChief(L, obj, nIdx, epZ);
  // pupil extent search along 4 directions
  const pass = (x, y) => { aimRay(RR, obj, x, y, epZ); return traceToImage(L, RR, nIdx, null); };
  let ext = [p.epR * 1.05, p.epR * 1.05, p.epR * 1.05, p.epR * 1.05];
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  if (pass(chief[0], chief[1])) {
    for (let d = 0; d < 4; d++) {
      let lo = 0, hi = p.epR * 3;
      // ensure hi fails
      for (let s = 0; s < 3 && pass(chief[0] + dirs[d][0] * hi, chief[1] + dirs[d][1] * hi); s++) hi *= 2;
      for (let it = 0; it < 22; it++) {
        const m = 0.5 * (lo + hi);
        if (pass(chief[0] + dirs[d][0] * m, chief[1] + dirs[d][1] * m)) lo = m; else hi = m;
      }
      ext[d] = hi * 1.02 + 1e-6;
    }
  }
  const x0 = chief[0] - ext[1], x1 = chief[0] + ext[0], y0 = chief[1] - ext[3], y1 = chief[1] + ext[2];
  const n1 = g + 1;
  const pts = new Float64Array(2 * n1 * n1), ok = new Uint8Array(n1 * n1), uv = new Float64Array(2 * n1 * n1);
  const suv = new Float64Array(2);
  for (let j = 0; j <= g; j++) for (let i = 0; i <= g; i++) {
    const ax = x0 + ((x1 - x0) * i) / g, ay = y0 + ((y1 - y0) * j) / g;
    aimRay(RR, obj, ax, ay, epZ);
    const idx = j * n1 + i;
    // trace without iris to get stop coordinates; iris applied via coverage
    const iris = L.irisTest; L.irisTest = null;
    const good = traceToImage(L, RR, nIdx, suv, opts.imageZ ?? L.imageZ);
    L.irisTest = iris;
    if (good) { ok[idx] = 1; pts[2 * idx] = RR[0]; pts[2 * idx + 1] = RR[1]; uv[2 * idx] = suv[0]; uv[2 * idx + 1] = suv[1]; }
  }
  // cell weights: iris coverage x radiometric obliquity cos^4 (in tan-field coordinates).
  // Fully-valid cells become mesh quads; partially vignetted cells are sub-sampled into point splats (`extra`).
  const cw = new Float32Array(g * g);
  const extra = [];
  let tot = 0, cx = 0, cy = 0;
  const iris = L.irisTest;
  const cellArea = ((x1 - x0) / g) * ((y1 - y0) / g);
  const obliq = (ax, ay) => {
    let cs;
    if (!obj.inf) { const dx = ax - obj.x, dy = ay - obj.y, dz = epZ - obj.z; cs = dz / Math.sqrt(dx * dx + dy * dy + dz * dz); }
    else cs = 1 / Math.sqrt(1 + obj.tx * obj.tx + obj.ty * obj.ty);
    return cs * cs * cs * cs;
  };
  const SS = 4;
  for (let j = 0; j < g; j++) for (let i = 0; i < g; i++) {
    const a = j * n1 + i, b = a + 1, c = a + n1, d = c + 1;
    const nok = ok[a] + ok[b] + ok[c] + ok[d];
    const ax = x0 + ((x1 - x0) * (i + 0.5)) / g, ay = y0 + ((y1 - y0) * (j + 0.5)) / g;
    if (nok === 0) continue;
    if (nok < 4) {
      // partially vignetted: trace a sub-grid of rays, splat as points
      const ws = (cellArea * obliq(ax, ay)) / (SS * SS);
      for (let q = 0; q < SS; q++) for (let r = 0; r < SS; r++) {
        const sx = x0 + ((x1 - x0) * (i + (r + 0.5) / SS)) / g, sy = y0 + ((y1 - y0) * (j + (q + 0.5) / SS)) / g;
        aimRay(RR, obj, sx, sy, epZ);
        if (traceToImage(L, RR, nIdx, null, opts.imageZ ?? L.imageZ)) {
          extra.push(RR[0], RR[1], ws); tot += ws; cx += ws * RR[0]; cy += ws * RR[1];
        }
      }
      continue;
    }
    let cov = 1;
    if (iris) {
      const ins = (k) => (iris(uv[2 * k], uv[2 * k + 1]) ? 1 : 0);
      const corners = ins(a) + ins(b) + ins(c) + ins(d);
      const um = 0.25 * (uv[2 * a] + uv[2 * b] + uv[2 * c] + uv[2 * d]), vm = 0.25 * (uv[2 * a + 1] + uv[2 * b + 1] + uv[2 * c + 1] + uv[2 * d + 1]);
      const cm = iris(um, vm) ? 1 : 0;
      if (corners === 4 && cm) cov = 1;
      else if (corners === 0 && !cm) cov = 0;
      else {
        let s2 = 0;
        for (let q = 0; q < SS; q++) for (let r = 0; r < SS; r++) {
          const fu = (r + 0.5) / SS, fv = (q + 0.5) / SS;
          const u = (1 - fu) * (1 - fv) * uv[2 * a] + fu * (1 - fv) * uv[2 * b] + (1 - fu) * fv * uv[2 * c] + fu * fv * uv[2 * d];
          const v = (1 - fu) * (1 - fv) * uv[2 * a + 1] + fu * (1 - fv) * uv[2 * b + 1] + (1 - fu) * fv * uv[2 * c + 1] + fu * fv * uv[2 * d + 1];
          s2 += iris(u, v) ? 1 : 0;
        }
        cov = s2 / (SS * SS);
      }
    }
    if (cov <= 0) continue;
    const w = cov * obliq(ax, ay) * cellArea;
    cw[j * g + i] = w;
    tot += w;
    const mx = 0.25 * (pts[2 * a] + pts[2 * b] + pts[2 * c] + pts[2 * d]);
    const my = 0.25 * (pts[2 * a + 1] + pts[2 * b + 1] + pts[2 * c + 1] + pts[2 * d + 1]);
    cx += w * mx; cy += w * my;
  }
  // chief ray image point
  aimRay(RR, obj, chief[0], chief[1], epZ);
  const iris2 = L.irisTest; L.irisTest = null;
  const chiefOk = traceToImage(L, RR, nIdx, null, opts.imageZ ?? L.imageZ);
  L.irisTest = iris2;
  const nomArea = Math.PI * p.epR * p.epR;
  return {
    g, pts, ok, cw, extra: Float64Array.from(extra), total: tot, passFrac: tot / nomArea,
    cx: tot > 0 ? cx / tot : 0, cy: tot > 0 ? cy / tot : 0,
    chief: chiefOk ? [RR[0], RR[1]] : null, epBox: [x0, x1, y0, y1],
  };
}

/** RMS spot radius (mm) about centroid for a pupil grid result */
export function rmsSpot(gr) {
  const { g, pts, cw, extra } = gr;
  const n1 = g + 1;
  let s = 0, w = 0;
  for (let j = 0; j < g; j++) for (let i = 0; i < g; i++) {
    const ww = cw[j * g + i];
    if (!ww) continue;
    const a = j * n1 + i;
    const mx = 0.25 * (pts[2 * a] + pts[2 * (a + 1)] + pts[2 * (a + n1)] + pts[2 * (a + n1 + 1)]);
    const my = 0.25 * (pts[2 * a + 1] + pts[2 * (a + 1) + 1] + pts[2 * (a + n1) + 1] + pts[2 * (a + n1 + 1) + 1]);
    s += ww * ((mx - gr.cx) ** 2 + (my - gr.cy) ** 2); w += ww;
  }
  for (let k = 0; k < extra.length; k += 3) { s += extra[k + 2] * ((extra[k] - gr.cx) ** 2 + (extra[k + 1] - gr.cy) ** 2); w += extra[k + 2]; }
  return w > 0 ? Math.sqrt(s / w) : Infinity;
}

/** Fast polychromatic RMS spot on axis for a given image plane using a polar ray fan (for focusing). */
export function axialRms(L, d, imageZ, lambdas, weights, p) {
  p = p || paraxial(L);
  const obj = objectPoint(L, 0, 0, d, p.epZ);
  let s = 0, w = 0;
  const rings = [0.25, 0.5, 0.7, 0.85, 0.97];
  for (let li = 0; li < lambdas.length; li++) {
    const nIdx = mediaIndices(L, lambdas[li]);
    for (const rho of rings) {
      // rotational symmetry: one ray per ring suffices on axis; weight by ring area
      aimRay(RR, obj, rho * p.epR, 0, p.epZ);
      if (!traceToImage(L, RR, nIdx, null, imageZ)) continue;
      const ww = weights[li] * rho;
      s += ww * RR[0] * RR[0]; w += ww;
    }
  }
  return w > 0 ? Math.sqrt(s / w) : Infinity;
}

/**
 * Geometric on-axis MTF summed over frequencies `nus` (cycles/mm) for an image plane: a ring of pupil rays landing
 * at radius h contributes J0(2πνh). Polychromatic, rings equally spaced in pupil area.
 */
export function axialMTF(L, d, imageZ, lambdas, weights, p, nus) {
  p = p || paraxial(L);
  const obj = objectPoint(L, 0, 0, d, p.epZ);
  let s = 0, w = 0;
  const nR = 16;
  for (let li = 0; li < lambdas.length; li++) {
    const nIdx = mediaIndices(L, lambdas[li]);
    for (let i = 0; i < nR; i++) {
      const rho = Math.sqrt((i + 0.5) / nR);
      aimRay(RR, obj, rho * p.epR, 0, p.epZ);
      if (!traceToImage(L, RR, nIdx, null, imageZ)) continue;
      const h = Math.abs(RR[0]);
      for (const nu of nus) s += weights[li] * besselJ0(2 * Math.PI * nu * h);
      w += weights[li] * nus.length;
    }
  }
  return w > 0 ? s / w : 0;
}
function besselJ0(x) {
  const ax = Math.abs(x);
  if (ax < 8) {
    const y = x * x;
    return (57568490574.0 + y * (-13362590354.0 + y * (651619640.7 + y * (-11214424.18 + y * (77392.33017 + y * -184.9052456))))) /
      (57568490411.0 + y * (1029532985.0 + y * (9494680.718 + y * (59272.64853 + y * (267.8532712 + y)))));
  }
  const z = 8 / ax, y = z * z, xx = ax - 0.785398164;
  const a = 1 + y * (-0.1098628627e-2 + y * (0.2734510407e-4 + y * (-0.2073370639e-5 + y * 0.2093887211e-6)));
  const b = -0.1562499995e-1 + y * (0.1430488765e-3 + y * (-0.6911147651e-5 + y * (0.7621095161e-6 - y * 0.934935152e-7)));
  return Math.sqrt(0.636619772 / ax) * (Math.cos(xx) * a - z * Math.sin(xx) * b);
}

/**
 * Focus the way contrast-detect autofocus does: move the sensor to the plane of highest polychromatic contrast at
 * fine detail (nus, cycles/mm: AF works at ~0.1-0.25 cycles per pixel). With no frequencies given, falls back to
 * the smallest RMS spot. A coarse scan first, so a lens with strong spherical aberration finds its sharp core.
 */
export function focusBest(L, d, nus = null, lambdas = [470, 550, 630], weights = [0.6, 1, 0.6]) {
  focusAt(L, d);
  const p = paraxial(L);
  const z0 = L.imageZ;
  const span = Math.max(0.01, Math.abs(p.efl) * 0.03);
  const cost = nus ? (z) => -axialMTF(L, d, z, lambdas, weights, p, nus) : (z) => axialRms(L, d, z, lambdas, weights, p);
  // coarse scan
  const nS = 48;
  let bestZ = z0, bestF = cost(z0);
  for (let i = 0; i <= nS; i++) { const z = z0 - span + (2 * span * i) / nS; const f = cost(z); if (f < bestF) { bestF = f; bestZ = z; } }
  let a = bestZ - (2 * span) / nS, b = bestZ + (2 * span) / nS;
  const gr = (Math.sqrt(5) - 1) / 2;
  let c = b - gr * (b - a), e = a + gr * (b - a);
  let fc = cost(c), fe = cost(e);
  for (let it = 0; it < 30; it++) {
    if (fc < fe) { b = e; e = c; fe = fc; c = b - gr * (b - a); fc = cost(c); }
    else { a = c; c = e; fc = fe; e = a + gr * (b - a); fe = cost(e); }
  }
  L.imageZ = 0.5 * (a + b);
  return L.imageZ;
}

/** Chief-ray image height for a field (tan) at depth d. Returns null if blocked. */
export function chiefHeight(L, tanY, d, nm, p) {
  const nIdx = mediaIndices(L, nm);
  p = p || paraxial(L, nm);
  const obj = objectPoint(L, 0, tanY, d, p.epZ);
  const ch = findChief(L, obj, nIdx, p.epZ);
  aimRay(RR, obj, ch[0], ch[1], p.epZ);
  const iris = L.irisTest; L.irisTest = null;
  const ok = traceToImage(L, RR, nIdx, null);
  L.irisTest = iris;
  return ok ? RR[1] : null;
}

/**
 * Paraxial image magnification (image height per unit tan(field)) at sensor for depth d.
 * i.e. ideal image height = -m * tan(θ) * ... we return k such that y_img_ideal = k * tanθ (sign kept positive for upright display)
 */
export function idealScale(L, d, nm = LAMBDA_D) {
  const nIdx = mediaIndices(L, nm);
  const p = paraxial(L, nm);
  // paraxial chief ray with tan = 1e-4 through EP centre
  const tan = 1e-4;
  let y, u;
  if (!isFinite(d) || d > 1e8) { u = tan; y = -p.epZ * tan; /* at first vertex: y = 0 + u*(0 - epZ) */ y = (L.z[0] - p.epZ) * tan; }
  else { u = tan; y = (L.z[0] - p.epZ) * tan; }
  const r = parax(L, nIdx, y, u);
  const yi = r.y + r.u * (L.imageZ - L.lastZ);
  return Math.abs(yi / tan);
}

// ---------------- Coatings (normal incidence thin-film transfer matrix) ----------------
const COAT_LAYERS = {
  none: [],
  single: [[1.38, 550 / 4 / 1.38]], // MgF2 quarter-wave
  multi: [[1.70, 550 / 4 / 1.70], [2.10, 550 / 2 / 2.10], [1.38, 550 / 4 / 1.38]], // QHQ broadband
};
/** Reflectance of a coated interface from medium n1 into n2 at wavelength nm. Coating faces medium of lower index. */
export function coatingReflectance(type, n1, n2, nm) {
  if (Math.abs(n1 - n2) < 1e-6) return 0;
  // measured / computed reflectance spectrum (e.g. a display stack) sampled on LAMBDA
  if (type && type.table) {
    const t = type.table, x = (nm - LAMBDA[0]) / (LAMBDA[1] - LAMBDA[0]);
    const i = Math.max(0, Math.min(t.length - 2, Math.floor(x))), f = Math.max(0, Math.min(1, x - i));
    return t[i] * (1 - f) + t[i + 1] * f;
  }
  if (type === 'nano') {
    const base = ((n1 - n2) / (n1 + n2)) ** 2;
    return Math.min(base, 0.0004 + 0.0012 * ((nm - 540) / 220) ** 2);
  }
  const layers = (Math.min(n1, n2) < 1.01 ? COAT_LAYERS[type] : null) || [];
  // characteristic matrix from the incident (low index / air) side
  const nIn = Math.min(n1, n2), nSub = Math.max(n1, n2);
  let m11r = 1, m11i = 0, m12r = 0, m12i = 0, m21r = 0, m21i = 0, m22r = 1, m22i = 0;
  for (let li = layers.length - 1; li >= 0; li--) {
    const [nl, d] = layers[li];
    const delta = (2 * Math.PI * nl * d) / nm;
    const cd = Math.cos(delta), sd = Math.sin(delta);
    // layer matrix [[cos, i sin/n],[i n sin, cos]]
    const a11r = cd, a12i = sd / nl, a21i = nl * sd, a22r = cd;
    // M = M * A
    const n11r = m11r * a11r - m12i * a21i, n11i = m11i * a11r + m12r * a21i;
    const n12r = -m11i * a12i + m12r * a22r, n12i = m11r * a12i + m12i * a22r;
    const n21r = m21r * a11r - m22i * a21i, n21i = m21i * a11r + m22r * a21i;
    const n22r = -m21i * a12i + m22r * a22r, n22i = m21r * a12i + m22i * a22r;
    m11r = n11r; m11i = n11i; m12r = n12r; m12i = n12i; m21r = n21r; m21i = n21i; m22r = n22r; m22i = n22i;
  }
  // B = m11 + m12*nSub, C = m21 + m22*nSub ; r = (nIn*B - C)/(nIn*B + C)
  const Br = m11r + m12r * nSub, Bi = m11i + m12i * nSub;
  const Cr = m21r + m22r * nSub, Ci = m21i + m22i * nSub;
  const nr = nIn * Br - Cr, ni = nIn * Bi - Ci, dr = nIn * Br + Cr, di = nIn * Bi + Ci;
  return (nr * nr + ni * ni) / (dr * dr + di * di);
}

/** Total lens transmission (product of (1-R) over surfaces) at wavelength nm */
export function lensTransmission(L, nm) {
  const nIdx = mediaIndices(L, nm);
  let T = 1;
  // (a display panel's own losses are in its stack transmission)
  for (let i = 0; i < L.n; i++) if (!L.ideal[i] && !L.spec.surfaces[i].panel) T *= 1 - coatingReflectance(L.coat[i], nIdx[i], nIdx[i + 1], nm);
  // bulk absorption ~0.2%/cm of glass
  let glassPath = 0;
  for (let i = 0; i < L.n - 1; i++) if (nIdx[i + 1] > 1.01 && !L.spec.surfaces[i].panel) glassPath += L.z[i + 1] - L.z[i];
  return T * Math.exp(-0.002 * glassPath / 10);
}

/** Total track length (first vertex to image) and maximum element diameter */
export function lensSize(L) {
  let maxSd = 0;
  for (let i = 0; i < L.n; i++) maxSd = Math.max(maxSd, L.sd[i]);
  return { length: L.imageZ - L.z[0], diameter: 2 * maxSd };
}
