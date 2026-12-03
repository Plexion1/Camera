// Lens-flare ghosts: double reflections between every pair of surfaces (including a lens protector
// and the sensor itself), ray-traced per bright light source and splatted as energy-conserving quads.
import { buildLens, setFNumber, mediaIndices, paraxial, aimRay, traceGhost, coatingReflectance, objectPoint, findChief } from './lens.js';
import { makeIris } from './aperture.js';
import { LAMBDA, NL } from './spectra.js';

const RR = new Float64Array(6);

/** Per-surface reflectance spectra (sampled on LAMBDA). Index L.n = sensor. */
function reflectances(L, sensorR) {
  const out = [];
  const nIdxAt = Array.from(LAMBDA, (l) => mediaIndices(L, l));
  for (let i = 0; i < L.n; i++) {
    const r = new Float64Array(NL);
    for (let k = 0; k < NL; k++) {
      const n1 = nIdxAt[k][i], n2 = nIdxAt[k][i + 1];
      r[k] = L.ideal[i] || Math.abs(n1 - n2) < 1e-4 ? 0 : coatingReflectance(L.coat[i], n1, n2, LAMBDA[k]);
    }
    out.push(r);
  }
  out.push(Float64Array.from(LAMBDA, (l) => sensorR * (0.7 + 0.6 * Math.exp(-0.5 * ((l - 620) / 60) ** 2))));
  return out;
}

/**
 * job: { lensSpec, fNumber, imageZ, pinhole, diff.iris, channels, comps, trans, grid, frameMap, ghost: {sensorR, maxSources, grid} }
 * sources: [{ tanX, tanY, coef: [per comp, in fine-pixel-area units] }]
 * returns { imgs: [Float32Array(frame) per channel], list: [{a, b, strength}] }
 */
export function computeGhosts(job, sources) {
  const [i0, i1, j0, j1] = job.grid.frame;
  const fw = i1 - i0, fh = j1 - j0;
  const C = job.channels.length;
  const imgs = Array.from({ length: C }, () => new Float32Array(fw * fh));
  if (!sources.length || job.pinhole) return { imgs, list: [] };
  const L = buildLens(job.lensSpec);
  setFNumber(L, job.fNumber);
  L.imageZ = job.imageZ;
  L.irisTest = makeIris(job.diff.iris);
  const p = paraxial(L);
  const nIdx = mediaIndices(L, 550);
  const R = reflectances(L, job.ghost.sensorR ?? 0.03);
  // spectral weight per (pair, channel, component): Σ_λ W_ck(λ) Ra(λ) Rb(λ)
  const Wck = [];
  for (let c = 0; c < C; c++) {
    Wck.push((job.comps || []).map((cp) => {
      const w = new Float64Array(NL);
      for (let i = 0; i < NL; i++) w[i] = job.channels[c].S[i] * cp.spd[i] * job.trans[i] * job.channels[c].unit[i];
      return w;
    }));
  }
  const pairs = [];
  const isRefl = (i) => i === L.n || R[i].some((v) => v > 1e-7);
  for (let b = 1; b <= L.n; b++) for (let a = 0; a < b; a++) {
    if (!isRefl(a) || !isRefl(b)) continue;
    let mx = 0;
    for (let k = 0; k < NL; k++) mx = Math.max(mx, R[a][k] * R[b][k]);
    if (mx < 2e-7) continue;
    pairs.push({ a, b, mx });
  }
  pairs.sort((u, v) => v.mx - u.mx);
  if (pairs.length > (job.ghost.maxPairs || 80)) pairs.length = job.ghost.maxPairs || 80;
  const g = job.ghost.grid || 16;
  const n1 = g + 1;
  const pts = new Float64Array(2 * n1 * n1), ok = new Uint8Array(n1 * n1);
  const q = job.grid.q, x0 = job.grid.x0, y0 = job.grid.y0;
  const list = [];
  for (const src of sources) {
    const obj = objectPoint(L, src.tanX, src.tanY, Infinity, p.epZ);
    const ch = findChief(L, obj, nIdx, p.epZ);
    const ext = p.epR * 1.02;
    // flux of this source per channel for each pair
    for (const pr of pairs) {
      const amp = new Float64Array(C);
      let any = 0;
      for (let c = 0; c < C; c++) {
        let s = 0;
        if (src.spd) {
          const S = job.channels[c].S, U = job.channels[c].unit, T = job.trans, Ra = R[pr.a], Rb = R[pr.b];
          for (let i = 0; i < NL; i++) s += S[i] * T[i] * U[i] * src.spd[i] * Ra[i] * Rb[i];
          amp[c] = s; any = Math.max(any, s);
          continue;
        }
        for (let k = 0; k < job.comps.length; k++) {
          const cf = src.coef[k];
          if (!cf) continue;
          const w = Wck[c][k];
          let t = 0;
          for (let i = 0; i < NL; i++) t += w[i] * R[pr.a][i] * R[pr.b][i];
          s += cf * t;
        }
        amp[c] = s; any = Math.max(any, s);
      }
      if (any <= 0) continue;
      // trace the ghost ray grid
      let nok = 0;
      for (let j = 0; j <= g; j++) for (let i = 0; i <= g; i++) {
        const ax = ch[0] - ext + (2 * ext * i) / g, ay = ch[1] - ext + (2 * ext * j) / g;
        const idx = j * n1 + i;
        if ((ax - ch[0]) ** 2 + (ay - ch[1]) ** 2 > ext * ext * 1.1) { ok[idx] = 0; continue; }
        aimRay(RR, obj, ax, ay, p.epZ);
        const good = traceGhost(L, RR, nIdx, pr.a, pr.b);
        ok[idx] = good ? 1 : 0;
        if (good) { pts[2 * idx] = RR[0]; pts[2 * idx + 1] = RR[1]; nok++; }
      }
      if (nok < 4) continue;
      // each cell carries (cell area / EP area) of the source flux
      const cellFrac = ((2 * ext) / g) ** 2 / (Math.PI * p.epR * p.epR);
      let energy = 0;
      for (let j = 0; j < g; j++) for (let i = 0; i < g; i++) {
        const a = j * n1 + i, b = a + 1, c2 = a + n1, d = c2 + 1;
        if (!(ok[a] && ok[b] && ok[c2] && ok[d])) continue;
        // traced positions are inverted; the displayed image is rotated 180°
        const X = [pts[2 * a], pts[2 * b], pts[2 * d], pts[2 * c2]].map((v) => (-v - x0) / q - i0);
        const Y = [pts[2 * a + 1], pts[2 * b + 1], pts[2 * d + 1], pts[2 * c2 + 1]].map((v) => (y0 + v) / q - j0);
        const area = Math.abs((X[0] * Y[1] - X[1] * Y[0]) + (X[1] * Y[2] - X[2] * Y[1]) + (X[2] * Y[3] - X[3] * Y[2]) + (X[3] * Y[0] - X[0] * Y[3])) / 2;
        const e = cellFrac;
        energy += e;
        fillQuad(imgs, amp, e / Math.max(area, 0.25), X, Y, fw, fh);
      }
      list.push({ a: pr.a, b: pr.b, strength: energy * pr.mx });
    }
  }
  list.sort((u, v) => v.strength - u.strength);
  return { imgs, list: list.slice(0, 40) };
}

function fillQuad(imgs, amp, dens, X, Y, fw, fh) {
  fillTri(imgs, amp, dens, X[0], Y[0], X[1], Y[1], X[2], Y[2], fw, fh);
  fillTri(imgs, amp, dens, X[0], Y[0], X[2], Y[2], X[3], Y[3], fw, fh);
}
function fillTri(imgs, amp, dens, ax, ay, bx, by, cx, cy, fw, fh) {
  const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx))), maxX = Math.min(fw - 1, Math.ceil(Math.max(ax, bx, cx)));
  const minY = Math.max(0, Math.floor(Math.min(ay, by, cy))), maxY = Math.min(fh - 1, Math.ceil(Math.max(ay, by, cy)));
  if (minX > maxX || minY > maxY) return;
  const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
  if (Math.abs(area) < 1e-9) {
    // degenerate (collapsed) triangle: deposit energy at the centroid
    const x = Math.round((ax + bx + cx) / 3), y = Math.round((ay + by + cy) / 3);
    if (x >= 0 && y >= 0 && x < fw && y < fh) for (let c = 0; c < imgs.length; c++) imgs[c][y * fw + x] += amp[c] * dens * 0.125;
    return;
  }
  const C = imgs.length;
  for (let y = minY; y <= maxY; y++) {
    const py = y + 0.5;
    for (let x = minX; x <= maxX; x++) {
      const px = x + 0.5;
      const w0 = (bx - px) * (cy - py) - (cx - px) * (by - py);
      const w1 = (cx - px) * (ay - py) - (ax - px) * (cy - py);
      const w2 = (ax - px) * (by - py) - (bx - px) * (ay - py);
      if ((w0 >= 0 && w1 >= 0 && w2 >= 0) || (w0 <= 0 && w1 <= 0 && w2 <= 0)) {
        const o = y * fw + x;
        for (let c = 0; c < C; c++) imgs[c][o] += amp[c] * dens;
      }
    }
  }
}
