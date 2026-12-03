// Scene "cards": planar elements perpendicular to the optical axis at a given depth.
// Each card writes spectral-component coefficients (premultiplied, painter's order) and coverage.
// Card types:
//  uniform  { comps: {idx: value} }                       infinite backdrop
//  gradient { X0? , stops: [[Y, {idx: v}], ...] }          vertical gradient (sky), infinite
//  image    { X0, Y0 (top-left world mm, Y up), W, H, tex: {w, h, data: Uint8ClampedArray RGBA}, mode: 'albedo'|'emit',
//             compIdx: [r,g,b] component indices, gain, alphaFromTex }
//  display  (see display.js)
//  lights   { list: [{X, Y, r, comp, L, flicker}] }        small bright discs (lamps, LEDs, sun)
import { renderDisplay } from './display.js';
import { srgbDecode } from './spectra.js';

const LIN = new Float32Array(256).map((_, i) => srgbDecode(i / 255));

/** Build a mip chain for an RGBA8 texture -> array of {w, h, data(Float32 RGBA linear)} */
export function buildMips(tex, linear = true) {
  const levels = [];
  let w = tex.w, h = tex.h;
  let d = new Float32Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const a = tex.data[i * 4 + 3] / 255;
    d[i * 4] = (linear ? LIN[tex.data[i * 4]] : tex.data[i * 4] / 255) * a;
    d[i * 4 + 1] = (linear ? LIN[tex.data[i * 4 + 1]] : tex.data[i * 4 + 1] / 255) * a;
    d[i * 4 + 2] = (linear ? LIN[tex.data[i * 4 + 2]] : tex.data[i * 4 + 2] / 255) * a;
    d[i * 4 + 3] = a;
  }
  levels.push({ w, h, d });
  while (w > 1 || h > 1) {
    const nw = Math.max(1, w >> 1), nh = Math.max(1, h >> 1);
    const nd = new Float32Array(nw * nh * 4);
    for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
      for (let c = 0; c < 4; c++) {
        let s = 0, n = 0;
        for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
          const sx = Math.min(w - 1, 2 * x + dx), sy = Math.min(h - 1, 2 * y + dy);
          s += d[(sy * w + sx) * 4 + c]; n++;
        }
        nd[(y * nw + x) * 4 + c] = s / n;
      }
    }
    levels.push({ w: nw, h: nh, d: nd });
    w = nw; h = nh; d = nd;
  }
  return levels;
}

// bilinear fetch (premultiplied RGBA) from a mip level, u, v in texel units
function bilerp(L, u, v, out) {
  const w = L.w, h = L.h, d = L.d;
  u -= 0.5; v -= 0.5;
  let x0 = Math.floor(u), y0 = Math.floor(v);
  const fx = u - x0, fy = v - y0;
  let x1 = x0 + 1, y1 = y0 + 1;
  if (x0 < 0) x0 = 0; if (y0 < 0) y0 = 0; if (x1 >= w) x1 = w - 1; if (y1 >= h) y1 = h - 1; if (x0 >= w) x0 = w - 1; if (y0 >= h) y0 = h - 1;
  const a = (y0 * w + x0) * 4, b = (y0 * w + x1) * 4, c = (y1 * w + x0) * 4, e = (y1 * w + x1) * 4;
  const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
  for (let k = 0; k < 4; k++) out[k] = d[a + k] * w00 + d[b + k] * w10 + d[c + k] * w01 + d[e + k] * w11;
}

/**
 * Render a list of cards (sorted far -> near) into the target buffers.
 * target: { N, x0, y0, q, k, comps: Float32Array[], alpha: Float32Array, cols:[i0,i1], rows:[j0,j1], d, rowFactor(j, flicker) }
 */
export function renderCards(cards, target) {
  for (const card of cards) {
    if (card.type === 'uniform') renderUniform(card, target);
    else if (card.type === 'gradient') renderGradient(card, target);
    else if (card.type === 'image') renderImage(card, target);
    else if (card.type === 'display') {
      const disp = { ...card, flickerRow: card.flicker ? (j) => target.rowFactor(j, card.flicker) : null };
      // occlusion: attenuate what is behind the panel
      occlude(card, target);
      renderDisplay(disp, target);
    } else if (card.type === 'lights') renderLights(card, target);
  }
}

function occlude(card, target) {
  const { N, x0, y0, q, k } = target;
  const sc = target.d / k;
  const W = card.wPx * card.pitch, H = card.hPx * card.pitch;
  const [i0, i1] = target.cols, [j0, j1] = target.rows;
  const pixArea = (q * sc) ** 2;
  for (let j = j0; j < j1; j++) {
    const Yt = card.Y0 - (y0 - j * q) * sc, Yb = card.Y0 - (y0 - (j + 1) * q) * sc;
    const cy = Math.min(Yb, H) - Math.max(Yt, 0);
    if (cy <= 0) continue;
    for (let i = i0; i < i1; i++) {
      const Xl = (x0 + i * q) * sc - card.X0, Xr = (x0 + (i + 1) * q) * sc - card.X0;
      const cx = Math.min(Xr, W) - Math.max(Xl, 0);
      if (cx <= 0) continue;
      const cov = Math.min(1, (cx * cy) / pixArea);
      const idx = j * N + i;
      for (const c of target.comps) if (c) c[idx] *= 1 - cov;
      // the black matrix / panel itself may reflect a little ambient light (added by the scene as an image card)
    }
  }
}

function renderUniform(card, target) {
  const { N } = target;
  const [i0, i1] = target.cols, [j0, j1] = target.rows;
  const entries = Object.entries(card.comps).map(([k, v]) => [target.comps[+k], v]);
  for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) {
    const idx = j * N + i;
    for (const c of target.comps) if (c) c[idx] = 0;
    for (const [buf, v] of entries) buf[idx] = v;
    if (target.alpha) target.alpha[idx] = 1;
  }
}

function renderGradient(card, target) {
  const { N, y0, q, k } = target;
  const sc = target.d / k;
  const [i0, i1] = target.cols, [j0, j1] = target.rows;
  const stops = card.stops; // [[Y, {idx: v}], ...] sorted by Y descending (top first)
  const keys = [...new Set(stops.flatMap((s) => Object.keys(s[1])))].map(Number);
  for (let j = j0; j < j1; j++) {
    const Y = (y0 - (j + 0.5) * q) * sc;
    let a = 0;
    while (a < stops.length - 2 && Y < stops[a + 1][0]) a++;
    const [Ya, va] = stops[a], [Yb, vb] = stops[Math.min(a + 1, stops.length - 1)];
    const t = Yb === Ya ? 0 : Math.min(1, Math.max(0, (Y - Ya) / (Yb - Ya)));
    const vals = keys.map((kk) => (va[kk] || 0) * (1 - t) + (vb[kk] || 0) * t);
    for (let i = i0; i < i1; i++) {
      const idx = j * N + i;
      for (const c of target.comps) if (c) c[idx] = 0;
      keys.forEach((kk, n) => { target.comps[kk][idx] = vals[n]; });
      if (target.alpha) target.alpha[idx] = 1;
    }
  }
}

const tmp4 = new Float32Array(4), acc4 = new Float32Array(4);
function renderImage(card, target) {
  const { N, x0, y0, q, k } = target;
  const sc = target.d / k;
  const mips = card._mips || (card._mips = buildMips(card.tex, card.linear !== false));
  const tw = card.tex.w, th = card.tex.h;
  const texPerMm = tw / card.W;
  const footTex = q * sc * texPerMm; // fine pixel footprint in texels (level 0)
  const lod = Math.max(0, Math.log2(Math.max(footTex, 1e-9)) - 0.5);
  const l0 = Math.min(mips.length - 1, Math.floor(lod)), l1 = Math.min(mips.length - 1, l0 + 1), lt = Math.min(1, lod - Math.floor(lod));
  const [i0, i1] = target.cols, [j0, j1] = target.rows;
  const ci = card.compIdx;
  const bufs = ci.map((c) => target.comps[c]);
  const gain = card.gain ?? 1;
  const SS = footTex < 1.5 ? 2 : 1; // supersample when magnified less than ~1.5 texels per pixel
  const L0 = mips[l0], L1 = mips[l1];
  const s0 = L0.w / tw, s1 = L1.w / tw;
  for (let j = j0; j < j1; j++) {
    for (let i = i0; i < i1; i++) {
      acc4[0] = acc4[1] = acc4[2] = acc4[3] = 0;
      let any = false;
      for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
        const X = (x0 + (i + (sx + 0.5) / SS) * q) * sc - card.X0;
        const Y = card.Y0 - (y0 - (j + (sy + 0.5) / SS) * q) * sc;
        if (X < 0 || Y < 0 || X >= card.W || Y >= card.H) continue;
        any = true;
        const u = X * texPerMm, v = Y * texPerMm;
        bilerp(L0, u * s0, v * s0, tmp4);
        if (lt > 0 && l1 !== l0) {
          const a0 = tmp4[0], a1 = tmp4[1], a2 = tmp4[2], a3 = tmp4[3];
          bilerp(L1, u * s1, v * s1, tmp4);
          tmp4[0] = a0 * (1 - lt) + tmp4[0] * lt; tmp4[1] = a1 * (1 - lt) + tmp4[1] * lt; tmp4[2] = a2 * (1 - lt) + tmp4[2] * lt; tmp4[3] = a3 * (1 - lt) + tmp4[3] * lt;
        }
        acc4[0] += tmp4[0]; acc4[1] += tmp4[1]; acc4[2] += tmp4[2]; acc4[3] += tmp4[3];
      }
      if (!any) continue;
      const inv = 1 / (SS * SS);
      const a = acc4[3] * inv;
      if (a <= 0) continue;
      const idx = j * N + i;
      if (!card.additive) for (const c of target.comps) if (c) c[idx] *= 1 - a;
      if (card.mode === 'albedo') {
        // basis weights from linear albedo (computed by the scene into compIdx order r,g,b via its matrix)
        const r = acc4[0] * inv, g = acc4[1] * inv, b = acc4[2] * inv;
        const M = card.basisM; // 3x3 albedo->basis
        const w0 = Math.max(0, M[0][0] * r + M[0][1] * g + M[0][2] * b), w1 = Math.max(0, M[1][0] * r + M[1][1] * g + M[1][2] * b), w2 = Math.max(0, M[2][0] * r + M[2][1] * g + M[2][2] * b);
        bufs[0][idx] += w0 * gain; bufs[1][idx] += w1 * gain; bufs[2][idx] += w2 * gain;
      } else {
        bufs[0][idx] += acc4[0] * inv * gain; bufs[1][idx] += acc4[1] * inv * gain; bufs[2][idx] += acc4[2] * inv * gain;
      }
      if (target.alpha && !card.additive) target.alpha[idx] = Math.min(1, target.alpha[idx] * (1 - a) + a);
    }
  }
}

function renderLights(card, target) {
  const { N, x0, y0, q, k } = target;
  const sc = target.d / k;
  const [i0, i1] = target.cols, [j0, j1] = target.rows;
  for (const L of card.list) {
    const buf = target.comps[L.comp];
    if (!buf) continue;
    // centre in fine-pixel coordinates
    const fx = ((L.X / sc) - x0) / q, fy = (y0 - L.Y / sc) / q;
    const rpx = L.r / sc / q;
    if (fx < i0 - rpx - 2 || fx > i1 + rpx + 2 || fy < j0 - rpx - 2 || fy > j1 + rpx + 2) continue;
    const fl = L.flicker ? target.rowFactor(Math.round(fy), L.flicker) : 1;
    if (rpx < 0.7) {
      // unresolved: deposit total flux (radiance x disc area in pixel units) with a bilinear splat
      const tot = L.L * Math.PI * rpx * rpx * fl;
      const xa = Math.floor(fx - 0.5), ya = Math.floor(fy - 0.5);
      const tx = fx - 0.5 - xa, ty = fy - 0.5 - ya;
      const put = (x, y, w) => { if (x >= i0 && x < i1 && y >= j0 && y < j1) buf[y * N + x] += tot * w; };
      put(xa, ya, (1 - tx) * (1 - ty)); put(xa + 1, ya, tx * (1 - ty)); put(xa, ya + 1, (1 - tx) * ty); put(xa + 1, ya + 1, tx * ty);
    } else {
      const SS = rpx < 4 ? 6 : 3;
      const xa = Math.max(i0, Math.floor(fx - rpx - 1)), xb = Math.min(i1, Math.ceil(fx + rpx + 1));
      const ya = Math.max(j0, Math.floor(fy - rpx - 1)), yb = Math.min(j1, Math.ceil(fy + rpx + 1));
      const r2 = rpx * rpx;
      for (let y = ya; y < yb; y++) for (let x = xa; x < xb; x++) {
        let c = 0;
        for (let b = 0; b < SS; b++) for (let a = 0; a < SS; a++) {
          const dx = x + (a + 0.5) / SS - fx, dy = y + (b + 0.5) / SS - fy;
          if (dx * dx + dy * dy <= r2) c++;
        }
        if (!c) continue;
        const cov = c / (SS * SS);
        const idx = y * N + x;
        if (L.opaque) { for (const cc of target.comps) if (cc) cc[idx] *= 1 - cov; }
        buf[idx] += L.L * cov * fl;
      }
    }
  }
}
