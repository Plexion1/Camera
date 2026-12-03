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
  const stats = { pairs: pairs.length, traced: 0, skipPre: 0, skipPost: 0, filled: 0 };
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
      // veil tiles: skip paths whose ghost stays below the visible level even if it were 4.5× minified
      const minRate = src.kind === 'veil' ? job.ghost.minRate || 0 : 0;
      if (minRate && src.ext && any / (0.05 * Math.max(1, ((p.efl * src.ext[0]) / q) * ((p.efl * src.ext[1]) / q))) < minRate) { stats.skipPre++; continue; }
      stats.traced++;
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
      // extended source (a tile of sky / window / screen, a lamp globe, the sun disc): the ghost is the point-source
      // ghost convolved with the source's image through this ghost path. Its size follows from the ghost's
      // angular magnification J (sensor mm per unit tan), estimated by tracing a few rays at shifted angles.
      let bwx = 0, bwy = 0;
      if (src.ext) {
        const dT = 2e-3, P5 = [[0, 0], [0.4, 0], [-0.4, 0], [0, 0.4], [0, -0.4]];
        const land = (o) => P5.map(([u, v]) => { aimRay(RR, o, ch[0] + u * ext, ch[1] + v * ext, p.epZ); return traceGhost(L, RR, nIdx, pr.a, pr.b) ? [RR[0], RR[1]] : null; });
        const l0 = land(obj), lx = land(objectPoint(L, src.tanX + dT, src.tanY, Infinity, p.epZ)), ly = land(objectPoint(L, src.tanX, src.tanY + dT, Infinity, p.epZ));
        const J = [0, 0, 0, 0]; let nx = 0, ny = 0;
        for (let k = 0; k < P5.length; k++) {
          if (l0[k] && lx[k]) { J[0] += (lx[k][0] - l0[k][0]) / dT; J[2] += (lx[k][1] - l0[k][1]) / dT; nx++; }
          if (l0[k] && ly[k]) { J[1] += (ly[k][0] - l0[k][0]) / dT; J[3] += (ly[k][1] - l0[k][1]) / dT; ny++; }
        }
        if (nx) { J[0] /= nx; J[2] /= nx; } if (ny) { J[1] /= ny; J[3] /= ny; }
        bwx = (Math.abs(J[0]) * src.ext[0] + Math.abs(J[1]) * src.ext[1]) / q;
        bwy = (Math.abs(J[2]) * src.ext[0] + Math.abs(J[3]) * src.ext[1]) / q;
      }
      const spread = bwx > 1.5 || bwy > 1.5;
      // pixel coordinates of the traced grid (traced positions are inverted; the displayed image is rotated 180°)
      let bx0 = Infinity, bx1 = -Infinity, by0 = Infinity, by1 = -Infinity;
      for (let k = 0; k < n1 * n1; k++) {
        if (!ok[k]) continue;
        const X = (-pts[2 * k] - x0) / q - i0, Y = (y0 + pts[2 * k + 1]) / q - j0;
        bx0 = Math.min(bx0, X); bx1 = Math.max(bx1, X); by0 = Math.min(by0, Y); by1 = Math.max(by1, Y);
      }
      // …and those that, now that their size is known, spread too thin to matter
      if (minRate && any / (Math.max(1, bwx + bx1 - bx0) * Math.max(1, bwy + by1 - by0)) < minRate) { stats.skipPost++; continue; }
      stats.filled++;
      let tgt = imgs, ox = 0, oy = 0, tw = fw, th = fh;
      if (spread) {
        const mg = src.kind === 'veil' ? 1 : src.kind === 'light' ? 0.8 : 0.5; // the kernels' reach (see below)
        ox = Math.floor(bx0 - bwx * mg - 2); oy = Math.floor(by0 - bwy * mg - 2);
        tw = Math.ceil(bx1 + bwx * mg + 3) - ox; th = Math.ceil(by1 + bwy * mg + 3) - oy;
        if (tw * th > 8e6) { tw = fw; th = fh; ox = 0; oy = 0; }
        tgt = Array.from({ length: C }, () => new Float32Array(tw * th));
      }
      // each cell carries (cell area / EP area) of the source flux
      const cellFrac = ((2 * ext) / g) ** 2 / (Math.PI * p.epR * p.epR);
      let energy = 0;
      for (let j = 0; j < g; j++) for (let i = 0; i < g; i++) {
        const a = j * n1 + i, b = a + 1, c2 = a + n1, d = c2 + 1;
        if (!(ok[a] && ok[b] && ok[c2] && ok[d])) continue;
        const X = [pts[2 * a], pts[2 * b], pts[2 * d], pts[2 * c2]].map((v) => (-v - x0) / q - i0 - ox);
        const Y = [pts[2 * a + 1], pts[2 * b + 1], pts[2 * d + 1], pts[2 * c2 + 1]].map((v) => (y0 + v) / q - j0 - oy);
        const area = Math.abs((X[0] * Y[1] - X[1] * Y[0]) + (X[1] * Y[2] - X[2] * Y[1]) + (X[2] * Y[3] - X[3] * Y[2]) + (X[3] * Y[0] - X[0] * Y[3])) / 2;
        const e = cellFrac;
        energy += e;
        fillQuad(tgt, amp, e / Math.max(area, 0.25), X, Y, tw, th);
      }
      if (spread) {
        for (let c = 0; c < C; c++) {
          if (src.kind === 'light') {
            // a lamp's image is a round disc, not a square: three box passes of half its width give a round blob
            // with the disc's second moment (σ² = D²/16)
            const hx = Math.max(1, Math.round(bwx / 2)), hy = Math.max(1, Math.round(bwy / 2));
            for (let r = 0; r < 3; r++) boxBlur(tgt[c], tw, th, hx, hy);
          } else {
            boxBlur(tgt[c], tw, th, Math.max(1, Math.round(bwx)), Math.max(1, Math.round(bwy)));
            // veil tiles tile the frame: a second pass (triangle kernel) reconstructs the scene's ghost image
            // linearly between tile centres instead of as a mosaic of tile-sized blocks
            if (src.kind === 'veil') boxBlur(tgt[c], tw, th, Math.max(1, Math.round(bwx)), Math.max(1, Math.round(bwy)));
          }
          const t = tgt[c], im = imgs[c];
          for (let y = Math.max(0, oy); y < Math.min(fh, oy + th); y++) {
            const ro = (y - oy) * tw - ox, wo = y * fw;
            for (let x = Math.max(0, ox); x < Math.min(fw, ox + tw); x++) im[wo + x] += t[ro + x];
          }
        }
      }
      list.push({ a: pr.a, b: pr.b, strength: energy * pr.mx });
    }
  }
  list.sort((u, v) => v.strength - u.strength);
  return { imgs, list: list.slice(0, 40), stats };
}

/** separable box blur (widths in pixels), energy-conserving inside the buffer */
function boxBlur(a, w, h, bx, by) {
  const tmp = new Float32Array(Math.max(w, h));
  if (bx > 1) for (let y = 0; y < h; y++) {
    const o = y * w; let s = 0;
    const r0 = Math.floor((bx - 1) / 2), r1 = bx - 1 - r0;
    for (let x = -r0; x <= r1 - 1 && x < w; x++) if (x >= 0) s += a[o + x];
    for (let x = 0; x < w; x++) { const add = x + r1, rem = x - r0 - 1; if (add < w) s += a[o + add]; if (rem >= 0) s -= a[o + rem]; tmp[x] = s / bx; }
    for (let x = 0; x < w; x++) a[o + x] = tmp[x];
  }
  if (by > 1) for (let x = 0; x < w; x++) {
    let s = 0;
    const r0 = Math.floor((by - 1) / 2), r1 = by - 1 - r0;
    for (let y = -r0; y <= r1 - 1 && y < h; y++) if (y >= 0) s += a[y * w + x];
    for (let y = 0; y < h; y++) { const add = y + r1, rem = y - r0 - 1; if (add < h) s += a[add * w + x]; if (rem >= 0) s -= a[rem * w + x]; tmp[y] = s / by; }
    for (let y = 0; y < h; y++) a[y * w + x] = tmp[y];
  }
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
