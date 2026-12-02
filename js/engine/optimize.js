// Damped-least-squares (Levenberg–Marquardt) lens optimiser.
// Minimises polychromatic RMS spot size over several field points, with soft constraints on
// focal length, element thicknesses and total length. Used both to build the preset designs and
// by the "Optimise" button in the lens editor.
import { buildLens, paraxial, mediaIndices, aimRay, traceToImage, traceSoft, objectPoint, findChief, cloneSpec } from './lens.js';

const RR = new Float64Array(6);

function sagOf(s, r) {
  const c = s.r && isFinite(s.r) ? 1 / s.r : 0;
  const k = s.k || 0;
  let z = 0;
  if (c) { const q = 1 - (1 + k) * c * c * r * r; z = (c * r * r) / (1 + Math.sqrt(Math.max(q, 1e-9))); }
  if (s.asph) { let p = r ** 4; for (const a of s.asph) { z += (a || 0) * p; p *= r * r; } }
  return z;
}

/** Variable accessors: {s, p} where p in 'c' (curvature), 't', 'k', 'a4'..'a14' */
function getVar(spec, v) {
  const s = spec.surfaces[v.s];
  if (v.p === 'c') return s.r && isFinite(s.r) ? 1 / s.r : 0;
  if (v.p === 't') return s.t;
  if (v.p === 'k') return s.k || 0;
  const j = (parseInt(v.p.slice(1)) - 4) / 2;
  return (s.asph && s.asph[j]) || 0;
}
function setVar(spec, v, val) {
  const s = spec.surfaces[v.s];
  if (v.p === 'c') { s.r = Math.abs(val) < 1e-9 ? Infinity : 1 / val; return; }
  if (v.p === 't') { s.t = val; return; }
  if (v.p === 'k') { s.k = val; return; }
  const j = (parseInt(v.p.slice(1)) - 4) / 2;
  if (!s.asph) s.asph = [];
  while (s.asph.length <= j) s.asph.push(0);
  s.asph[j] = val;
}

/**
 * Build residual vector for a spec.
 * opts: { fNumber, fieldTan (max), fields:[fractions], lambdas, lw, targetEFL, minCT, minET, maxTTL, maxSd: number }
 */
export function residuals(spec, opts) {
  const L = buildLens(spec);
  for (let i = 0; i < L.n; i++) L.sd[i] = 1e3; // no clipping during optimisation
  const p = paraxial(L);
  // set stop for f-number
  L.stopR = Math.abs(p.efl / (2 * opts.fNumber)) * Math.abs(p.stopScale);
  L.sd[L.stop] = 1e3;
  const pp = paraxial(L);
  const res = [];
  const lambdas = opts.lambdas || [486.1, 587.6, 656.3];
  const lw = opts.lw || [0.7, 1, 0.7];
  const fields = opts.fields || [0, 0.5, 0.75, 1];
  const fw = opts.fieldWeights || fields.map(() => 1);
  const rings = [0.3, 0.6, 0.85, 1.0];
  const arms = 6;
  const scale = 1 / (opts.spotScale || 0.01);
  const nIdxs = lambdas.map((l) => mediaIndices(L, l));
  const hmax = new Float64Array(L.n);
  for (let fi = 0; fi < fields.length; fi++) {
    const tan = fields[fi] * opts.fieldTan;
    const obj = objectPoint(L, 0, tan, opts.objDist ?? Infinity, pp.epZ);
    const ch = findChief(L, obj, nIdxs[1], pp.epZ);
    const pts = [];
    for (let li = 0; li < lambdas.length; li++) {
      const nIdx = nIdxs[li];
      for (const rho of rings) for (let a = 0; a < arms; a++) {
        // half-pupil fan (meridional symmetry): angles 0..π
        const th = (Math.PI * (a + 0.5)) / arms;
        const ax = ch[0] + rho * pp.epR * Math.sin(th) * (opts.pupilScale || 1), ay = ch[1] + rho * pp.epR * Math.cos(th) * (opts.pupilScale || 1);
        aimRay(RR, obj, ax, ay, pp.epZ);
        const fail = traceSoft(L, RR, nIdx, L.imageZ, hmax);
        pts.push(!fail ? [RR[0], RR[1], lw[li]] : { fail });
      }
      // chief
      aimRay(RR, obj, ch[0], ch[1], pp.epZ);
      const fail = traceSoft(L, RR, nIdx);
      pts.push(!fail ? [RR[0], RR[1], lw[li] * 2] : { fail });
    }
    let cx = 0, cy = 0, w = 0;
    for (const q of pts) if (!q.fail) { cx += q[0] * q[2]; cy += q[1] * q[2]; w += q[2]; }
    cx /= w || 1; cy /= w || 1;
    for (const q of pts) {
      if (q.fail) { res.push(30 * q.fail * fw[fi], 0); continue; }
      const s = Math.sqrt(q[2]) * fw[fi] * scale;
      res.push(s * (q[0] - cx), s * (q[1] - cy));
    }
    // distortion control (optional): centroid vs ideal f*tan
    if (opts.distWeight) res.push(opts.distWeight * (cy - pp.efl * tan) / (pp.efl * opts.fieldTan + 1e-9));
  }
  // focal length constraint
  if (opts.targetEFL) res.push((opts.eflWeight || 30) * (pp.efl - opts.targetEFL) / opts.targetEFL);
  // thickness constraints (centre & edge), using an estimated semi-diameter
  const S = spec.surfaces;
  // edge thickness evaluated at the real traced ray heights (plus 3% margin) of both surfaces
  const sdEst = opts.sdEst || ((i) => Math.max(hmax[i], hmax[i + 1] || 0, 0.05) * 1.03);
  for (let i = 0; i < S.length - 1; i++) {
    const glassy = S[i].glass && S[i].glass !== 'AIR';
    const minC = glassy ? opts.minCT ?? 0.5 : opts.minAir ?? 0.05;
    res.push(S[i].t < minC ? (opts.cw ?? 3000) * (minC - S[i].t) : 0);
    const h = typeof sdEst === 'function' ? sdEst(i) : sdEst;
    // minimum separation across the whole aperture (not just the edge)
    let et = Infinity;
    for (let k = 1; k <= 8; k++) { const r = (h * k) / 8; et = Math.min(et, S[i].t + sagOf(S[i + 1], r) - sagOf(S[i], r)); }
    const minE = glassy ? opts.minET ?? 0.3 : opts.minAir ?? 0.02;
    res.push(et < minE ? (opts.cw ?? 3000) * (minE - et) : 0);
  }
  // keep aspheric departures moderate (manufacturable, and keeps rays well-behaved beyond the design field)
  if (opts.asphReg) {
    for (let i = 0; i < S.length; i++) {
      if (!S[i].asph) continue;
      const h = Math.max(hmax[i], 0.05) * 1.03;
      let dep = 0, p2 = h ** 4;
      for (const a of S[i].asph) { dep += (a || 0) * p2; p2 *= h * h; }
      res.push(opts.asphReg * Math.asinh(dep / 0.05) * 0.05);
    }
  }
  if (opts.maxTTL) {
    const ttl = L.imageZ - L.z[0];
    res.push(ttl > opts.maxTTL ? 20 * (ttl - opts.maxTTL) : 0);
  }
  if (opts.minBFL) {
    const bf = S[S.length - 1].t;
    res.push(bf < opts.minBFL ? 30 * (opts.minBFL - bf) : 0);
  }
  return res;
}

function solve(A, b) {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c];
    if (Math.abs(d) < 1e-18) continue;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / d;
      if (!f) continue;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => (Math.abs(r[i]) > 1e-18 ? r[n] / r[i] : 0));
}

const sumsq = (r) => r.reduce((a, v) => a + v * v, 0);

/**
 * Optimise. vars: [{s, p}]. Returns {spec, merit, iterations}.
 * onProgress(iter, merit) optional.
 */
export function optimize(specIn, vars, opts, iterations = 60, onProgress) {
  let spec = cloneSpec(specIn);
  let x = vars.map((v) => getVar(spec, v));
  const apply = (sp, xx) => { vars.forEach((v, i) => setVar(sp, v, xx[i])); return sp; };
  let r = residuals(apply(spec, x), opts);
  let f = sumsq(r);
  let lambda = 1e-3;
  const steps = vars.map((v, i) => (v.p === 'c' ? 1e-6 + Math.abs(x[i]) * 1e-4 : v.p === 't' ? 1e-4 : v.p === 'k' ? 1e-4 : Math.max(1e-12, Math.abs(x[i]) * 1e-3) || 1e-9));
  // asphere steps scale with radius^-n so pick sensible absolute steps
  vars.forEach((v, i) => { if (v.p[0] === 'a') { const n = parseInt(v.p.slice(1)); steps[i] = Math.max(Math.abs(x[i]) * 1e-3, 1e-4 * Math.pow(opts.normR || 2, -n + 1)); } });
  let it = 0;
  for (; it < iterations; it++) {
    const J = [];
    for (let i = 0; i < x.length; i++) {
      const xx = x.slice(); xx[i] += steps[i];
      const rr = residuals(apply(cloneSpec(spec), xx), opts);
      const col = [];
      const m = Math.min(rr.length, r.length);
      for (let k = 0; k < r.length; k++) col.push(k < m ? (rr[k] - r[k]) / steps[i] : 0);
      J.push(col);
    }
    const n = x.length;
    const JTJ = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => { let s = 0; for (let k = 0; k < r.length; k++) s += J[i][k] * J[j][k]; return s; }));
    const JTr = Array.from({ length: n }, (_, i) => { let s = 0; for (let k = 0; k < r.length; k++) s += J[i][k] * r[k]; return s; });
    let improved = false;
    for (let tries = 0; tries < 8; tries++) {
      const A = JTJ.map((row, i) => row.map((v, j) => (i === j ? v * (1 + lambda) + 1e-12 : v)));
      const dx = solve(A, JTr.map((v) => -v));
      const xn = x.map((v, i) => v + dx[i]);
      const rn = residuals(apply(cloneSpec(spec), xn), opts);
      const fn = sumsq(rn);
      if (fn < f && rn.length === r.length) { x = xn; r = rn; f = fn; lambda = Math.max(lambda / 4, 1e-9); improved = true; break; }
      lambda *= 6;
    }
    if (onProgress) onProgress(it, f);
    if (!improved) break;
  }
  spec = apply(spec, x);
  return { spec, merit: f, iterations: it };
}

/** Set clear semi-diameters from traced marginal + chief rays at max aperture and full field. */
export function autoSemiDiameters(spec, fNumber, fieldTan, margin = 1.04, opts = {}) {
  const L = buildLens(spec);
  for (let i = 0; i < L.n; i++) L.sd[i] = 1e3;
  const p0 = paraxial(L);
  L.stopR = Math.abs(p0.efl / (2 * fNumber)) * Math.abs(p0.stopScale);
  L.sd[L.stop] = L.stopR;
  const p = paraxial(L);
  const nIdx = mediaIndices(L, 587.6);
  const maxH = new Float64Array(L.n);
  // Like real lenses, allow mechanical vignetting off-axis (smaller elements, cat's-eye bokeh in the corners):
  // full beam on axis, progressively narrower beams toward the field edge.
  const allowV = opts.vignette ?? 0.45;
  for (const fr of [0, 0.5, 0.8, 1]) {
    const obj = objectPoint(L, 0, fr * fieldTan, Infinity, p.epZ);
    const ch = findChief(L, obj, nIdx, p.epZ);
    const beam = 1 - allowV * fr * fr;
    for (let a = 0; a < 16; a++) {
      const th = (2 * Math.PI * a) / 16;
      aimRay(RR, obj, ch[0] + beam * p.epR * Math.cos(th), ch[1] + beam * p.epR * Math.sin(th), p.epZ);
      // trace recording heights
      const R = RR;
      let ok = true;
      for (let i = 0; i < L.n && ok; i++) {
        ok = traceStep(L, i, R, nIdx);
        if (ok) maxH[i] = Math.max(maxH[i], Math.hypot(R[0], R[1]));
      }
    }
  }
  const out = cloneSpec(spec);
  out.surfaces.forEach((s, i) => {
    if (s.stop) s.sd = +(L.stopR).toFixed(4);
    else s.sd = +(Math.max(maxH[i] * margin, 0.2)).toFixed(4);
  });
  return out;
}

// single-surface step used by autoSemiDiameters
import { _step } from './lens.js';
function traceStep(L, i, R, nIdx) { return _step(L, i, R, nIdx); }
