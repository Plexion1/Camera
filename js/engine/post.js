// Post-optics pipeline (runs in a worker):
//   field warp (distortion, lateral colour, relative illumination)  ->  + lens-flare ghosts + UDC display veil
//   -> sensor (OLPF, photosite integration, colour filter mosaic, crosstalk, shot/read/dark noise, PRNU,
//      full-well clipping & blooming, ISO gain, ADC)  ->  ISP (demosaic, white balance, colour matrix,
//      lens corrections, noise reduction, sharpening, tone curve)  ->  8-bit sRGB.
import { mulberry32, gaussRand, poisson } from './rng.js';
import { srgbEncode, srgbDecode } from './spectra.js';

// ------------------------------------------------------------------------------------------ helpers
function bilinear(img, w, h, fx, fy) {
  // fx, fy in pixel units where pixel centres are at i + 0.5
  const x = fx - 0.5, y = fy - 0.5;
  const x0 = Math.floor(x), y0 = Math.floor(y);
  if (x0 < -1 || y0 < -1 || x0 >= w || y0 >= h) return 0;
  const tx = x - x0, ty = y - y0;
  const xa = Math.max(0, x0), xb = Math.min(w - 1, x0 + 1), ya = Math.max(0, y0), yb = Math.min(h - 1, y0 + 1);
  return (img[ya * w + xa] * (1 - tx) + img[ya * w + xb] * tx) * (1 - ty) + (img[yb * w + xa] * (1 - tx) + img[yb * w + xb] * tx) * ty;
}

function tableAt(tab, rho) {
  const t = Math.min(tab.nR - 1.000001, Math.max(0, (rho / tab.rhoMax) * (tab.nR - 1)));
  const a = Math.floor(t), f = t - a;
  return [tab.scale[a] * (1 - f) + tab.scale[a + 1] * f, tab.factor[a] * (1 - f) + tab.factor[a + 1] * f];
}

/** Separable Gaussian blur (in place), sigma in pixels */
export function gaussBlur(img, w, h, sigma) {
  if (sigma < 0.2) return img;
  const r = Math.ceil(sigma * 3);
  const k = new Float32Array(2 * r + 1);
  let s = 0;
  for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-0.5 * (i / sigma) ** 2); s += k[i + r]; }
  for (let i = 0; i < k.length; i++) k[i] /= s;
  const tmp = new Float32Array(Math.max(w, h));
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) { let a = 0; for (let i = -r; i <= r; i++) a += k[i + r] * img[o + Math.min(w - 1, Math.max(0, x + i))]; tmp[x] = a; }
    img.set(tmp.subarray(0, w), o);
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) { let a = 0; for (let i = -r; i <= r; i++) a += k[i + r] * img[Math.min(h - 1, Math.max(0, y + i)) * w + x]; tmp[y] = a; }
    for (let y = 0; y < h; y++) img[y * w + x] = tmp[y];
  }
  return img;
}

// hash -> [0,1) for fixed-pattern noise
function hash2(x, y, s) {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(s, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
function hashGauss(x, y, s) {
  const u = Math.max(1e-9, hash2(x, y, s)), v = hash2(x, y, s + 7919);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// ------------------------------------------------------------------------------------------ optics -> sensor plane
/**
 * Warp ideal-coordinate channel images to real sensor coordinates and add ghosts/veil.
 * Returns per-channel Float32Array(ow*oh) electron *rates* (e-/s per photosite).
 */
function sensorPlane(P) {
  const g = P.geo;
  const C = P.chans.length;
  const out = [];
  for (let c = 0; c < C; c++) {
    const src = P.chans[c], tab = P.warp[c];
    const o = new Float32Array(g.ow * g.oh);
    for (let j = 0; j < g.oh; j++) {
      const y = g.oy0 - (j + 0.5) * g.q;
      for (let i = 0; i < g.ow; i++) {
        const x = g.ox0 + (i + 0.5) * g.q;
        const rho = Math.hypot(x, y);
        const [s, f] = tableAt(tab, rho);
        const X = x * s, Y = y * s;
        const fx = (X - g.rx0) / g.q, fy = (g.ry0 - Y) / g.q;
        o[j * g.ow + i] = bilinear(src, g.rw, g.rh, fx, fy) * f;
      }
    }
    if (P.ghosts && P.ghosts[c]) { const gh = P.ghosts[c]; for (let k = 0; k < o.length; k++) o[k] += gh[k]; }
    if (P.veil && P.veil[c]) {
      const v = P.veil[c];
      for (let j = 0; j < g.oh; j++) {
        const fl = P.veilRow ? P.veilRow[j] : 1;
        const vv = v * fl;
        for (let i = 0; i < g.ow; i++) o[j * g.ow + i] += vv;
      }
    }
    out.push(o);
  }
  return out;
}

/** Birefringent optical low-pass filter: 4-spot split by d pixels (fractional shifts, bilinear) */
function olpf(img, w, h, d) {
  if (d <= 0.01) return img;
  const out = new Float32Array(w * h);
  const shifts = [[0, 0], [d, 0], [0, d], [d, d]];
  for (const [sx, sy] of shifts) {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) out[j * w + i] += 0.25 * bilinear(img, w, h, i + 0.5 - sx + d / 2, j + 0.5 - sy + d / 2);
  }
  return out;
}

// ------------------------------------------------------------------------------------------ sensor
/** saturation level of the readout, as a fraction of the ISO white level (full well may bind first at low gain) */
function satLevel(S) { return 0.985 * Math.min(1, S.gain); }
function adcParams(S) {
  const clipE = S.fullWell / S.gain; // electrons at white level for this ISO
  const maxDN = 2 ** S.adcBits - 1;
  const bl = Math.round(maxDN / 64); // black level offset
  const ePerDN = clipE / (maxDN - bl);
  return { clipE, maxDN, bl, ePerDN };
}

/**
 * Native photosite simulation. rates: per-channel fine images (s x s samples per photosite).
 * Returns { raw: Float32Array (photosites, normalised 0..1 of white level), chanIdx: Uint8Array, pw, ph }
 */
function simulateNative(P, rates) {
  const g = P.geo, S = P.sensor, t = P.exposure.t;
  const s = g.s, pw = g.ow / s, ph = g.oh / s;
  const C = rates.length;
  // OLPF on the fine grid (split distance in fine samples)
  const r2 = rates.map((r) => olpf(r, g.ow, g.oh, S.olpf * s));
  const n = pw * ph;
  const chanIdx = new Uint8Array(n);
  const elec = new Float32Array(S.stacked ? n * C : n);
  // photosite integration (box average over s x s fine samples)
  const avg = (img, u, v) => {
    let a = 0;
    for (let b = 0; b < s; b++) for (let c = 0; c < s; c++) a += img[(v * s + b) * g.ow + u * s + c];
    return a / (s * s);
  };
  for (let v = 0; v < ph; v++) for (let u = 0; u < pw; u++) {
    const k = v * pw + u;
    const gx = g.px0 + u, gy = g.py0 + v;
    if (S.stacked) { for (let c = 0; c < C; c++) elec[k * C + c] = avg(r2[c], u, v) * t; chanIdx[k] = 255; }
    else {
      const ci = S.tile[(((gy % S.tileH) + S.tileH) % S.tileH) * S.tileW + (((gx % S.tileW) + S.tileW) % S.tileW)];
      chanIdx[k] = ci;
      elec[k] = avg(r2[ci], u, v) * t;
    }
  }
  // crosstalk: share of each photosite's (filtered) light lands in its 4 neighbours
  if (S.crosstalk > 0 && !S.stacked) {
    const x = S.crosstalk, src = Float32Array.from(elec);
    for (let v = 0; v < ph; v++) for (let u = 0; u < pw; u++) {
      const k = v * pw + u;
      let nb = 0, cnt = 0;
      if (u > 0) { nb += src[k - 1]; cnt++; } if (u < pw - 1) { nb += src[k + 1]; cnt++; }
      if (v > 0) { nb += src[k - pw]; cnt++; } if (v < ph - 1) { nb += src[k + pw]; cnt++; }
      elec[k] = (1 - x) * src[k] + (x * nb) / Math.max(1, cnt);
    }
  }
  const { clipE, maxDN, bl, ePerDN } = adcParams(S);
  const rng = mulberry32(P.seed || 1);
  const out = new Float32Array(elec.length);
  const fwE = S.fullWell; // physical well (electrons)
  const dark = S.dark * t;
  let clipped = 0;
  const L = S.stacked ? C : 1;
  // shot noise, PRNU, dark current, full well with blooming
  const sig = new Float32Array(elec.length);
  for (let k = 0; k < n; k++) {
    const u = k % pw, v = (k / pw) | 0;
    for (let l = 0; l < L; l++) {
      const idx = k * L + l;
      const prnu = 1 + S.prnu * hashGauss(g.px0 + u, g.py0 + v, 11 + l);
      const mean = Math.max(0, elec[idx] * prnu + dark);
      sig[idx] = P.noise ? poisson(rng, mean) : mean;
    }
  }
  // blooming: charge above the well spills vertically into neighbours (column direction)
  if (S.bloom > 0) {
    for (let pass = 0; pass < 3; pass++) {
      for (let k = 0; k < n; k++) for (let l = 0; l < L; l++) {
        const idx = k * L + l;
        const ex = sig[idx] - fwE;
        if (ex <= 0) continue;
        sig[idx] = fwE;
        const sp = ex * S.bloom * 0.5;
        if (k - pw >= 0) sig[(k - pw) * L + l] += sp;
        if (k + pw < n) sig[(k + pw) * L + l] += sp;
      }
    }
  }
  const rn = S.readNoise;
  for (let idx = 0; idx < sig.length; idx++) {
    let e = Math.min(sig[idx], fwE);
    let dn = bl + e / ePerDN;
    if (P.noise) dn += (rn / ePerDN) * gaussRand(rng);
    dn = Math.round(Math.min(maxDN, Math.max(0, dn)));
    if (dn >= maxDN) clipped++;
    out[idx] = (dn - bl - dark / ePerDN * (P.noise ? 1 : 1)) / (maxDN - bl); // black-level and dark-frame subtraction
  }
  return { raw: out, chanIdx, pw, ph, clipFrac: clipped / sig.length, clipE };
}

/**
 * Preview ("fit") simulation: each output pixel averages B x B photosites of every channel,
 * so we apply the *statistics* of that average rather than simulating every photosite.
 */
function simulateBinned(P, rates) {
  const g = P.geo, S = P.sensor, t = P.exposure.t;
  const C = rates.length;
  const w = g.ow, h = g.oh, n = w * h;
  const B = g.B; // photosites per output pixel (linear)
  const r2 = rates.map((r) => olpf(r, w, h, S.olpf / B));
  // crosstalk as channel mixing using CFA neighbour statistics
  let mixed = r2;
  if (S.crosstalk > 0 && S.mix) {
    mixed = r2.map((_, c) => {
      const o = new Float32Array(n);
      for (let k = 0; k < n; k++) { let v = 0; for (let d = 0; d < C; d++) v += S.mix[c][d] * r2[d][k]; o[k] = v; }
      return o;
    });
  }
  const { clipE, maxDN, bl, ePerDN } = adcParams(S);
  const rng = mulberry32(P.seed || 1);
  const fwE = S.fullWell, dark = S.dark * t, rn = S.readNoise;
  let clipped = 0;
  const out = mixed.map((img, c) => {
    const nc = Math.max(1, B * B * (S.frac ? S.frac[c] : 1));
    const o = new Float32Array(n);
    for (let k = 0; k < n; k++) {
      let e = img[k] * t + dark;
      let v = e;
      if (P.noise) {
        const varE = (Math.max(0, e) + rn * rn + (S.prnu * e) ** 2 + ePerDN * ePerDN / 12) / nc;
        v = e + Math.sqrt(varE) * gaussRand(rng);
      }
      v = Math.min(v, fwE, clipE);
      if (v >= clipE * 0.999) clipped++;
      o[k] = Math.max(-0.05, (v - dark) / clipE);
    }
    return o;
  });
  return { chans: out, clipFrac: clipped / (n * C), clipE };
}

// ------------------------------------------------------------------------------------------ demosaic
function demosaic(res, S, method, C) {
  const { raw, chanIdx, pw, ph } = res;
  const n = pw * ph;
  if (S.stacked) {
    return Array.from({ length: C }, (_, c) => { const o = new Float32Array(n); for (let k = 0; k < n; k++) o[k] = raw[k * C + c]; return o; });
  }
  const out = Array.from({ length: C }, () => new Float32Array(n));
  if (method === 'none') {
    // show only the measured channel at each site (others zero) -> visualises the mosaic
    for (let k = 0; k < n; k++) out[chanIdx[k]][k] = raw[k];
    return out;
  }
  const isBayer = S.tileW === 2 && S.tileH === 2 && C === 3 && S.names.join('') === 'RGB';
  if (method === 'mhc' && isBayer) return mhc(raw, chanIdx, pw, ph);
  // generic normalised convolution (bilinear on Bayer); window grows with the tile size
  const R = Math.max(1, Math.ceil(Math.max(S.tileW, S.tileH) / 2));
  const sig2 = 2 * (0.75 * R) ** 2;
  const wts = [];
  for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
    const w = method === 'bilinear' && R === 1 ? (2 - Math.abs(dx)) * (2 - Math.abs(dy)) : Math.exp(-(dx * dx + dy * dy) / sig2);
    wts.push([dx, dy, w]);
  }
  const acc = new Float64Array(C), wsum = new Float64Array(C);
  for (let v = 0; v < ph; v++) for (let u = 0; u < pw; u++) {
    acc.fill(0); wsum.fill(0);
    const k = v * pw + u;
    for (const [dx, dy, w] of wts) {
      const x = u + dx, y = v + dy;
      if (x < 0 || y < 0 || x >= pw || y >= ph) continue;
      const kk = y * pw + x;
      const c = chanIdx[kk];
      acc[c] += w * raw[kk]; wsum[c] += w;
    }
    for (let c = 0; c < C; c++) out[c][k] = c === chanIdx[k] ? raw[k] : wsum[c] > 0 ? acc[c] / wsum[c] : 0;
  }
  return out;
}

// Malvar-He-Cutler high-quality linear demosaic (5x5 kernels), for 2x2 Bayer layouts
function mhc(raw, ci, w, h) {
  const R = new Float32Array(w * h), G = new Float32Array(w * h), B = new Float32Array(w * h);
  const at = (x, y) => raw[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const k = y * w + x, c = ci[k], v = raw[k];
    const cross = at(x - 1, y) + at(x + 1, y) + at(x, y - 1) + at(x, y + 1);
    const far = at(x - 2, y) + at(x + 2, y) + at(x, y - 2) + at(x, y + 2);
    const diag = at(x - 1, y - 1) + at(x + 1, y - 1) + at(x - 1, y + 1) + at(x + 1, y + 1);
    const hor2 = at(x - 2, y) + at(x + 2, y), ver2 = at(x, y - 2) + at(x, y + 2);
    const horN = at(x - 1, y) + at(x + 1, y), verN = at(x, y - 1) + at(x, y + 1);
    if (c === 1) {
      // green site: which neighbours are red?
      const rowHasR = ci[y * w + Math.min(w - 1, x + 1)] === 0 || ci[y * w + Math.max(0, x - 1)] === 0;
      const a = (5 * v - diag - hor2 + 0.5 * ver2 + 4 * horN) / 8; // value of colour in the same row
      const b = (5 * v - diag - ver2 + 0.5 * hor2 + 4 * verN) / 8; // colour in the same column
      G[k] = v;
      if (rowHasR) { R[k] = a; B[k] = b; } else { B[k] = a; R[k] = b; }
    } else {
      const gv = (4 * v + 2 * cross - far) / 8;
      const other = (6 * v + 2 * diag - 1.5 * far) / 8;
      G[k] = gv;
      if (c === 0) { R[k] = v; B[k] = other; } else { B[k] = v; R[k] = other; }
    }
  }
  return [R, G, B];
}

// ------------------------------------------------------------------------------------------ ISP
const TONES = {
  standard: (x) => { const a = x * 1.0; return srgbEncode(Math.min(1, (a * (1 + a / 2.56)) / (1 + a))); },
  filmic: (x) => { const a = x * 0.8; return srgbEncode(Math.min(1, (a * (2.51 * a + 0.03)) / (a * (2.43 * a + 0.59) + 0.14))); },
  linear: (x) => srgbEncode(Math.min(1, Math.max(0, x))),
  log: (x) => Math.min(1, Math.max(0, (Math.log2(Math.max(x, 1e-6) / 0.18) + 7) / 13.5)),
  raw: (x) => Math.min(1, Math.max(0, x)),
};
/** Linear-output LUT of a display tone curve (for hue-preserving tone mapping) */
function toneLinLUT(name) {
  const f = TONES[name] || TONES.standard;
  const n = 4096, lut = new Float32Array(n + 1);
  for (let i = 0; i <= n; i++) lut[i] = srgbDecode(f((i / n) * 16));
  return (x) => { if (x <= 0) return 0; const t = (x / 16) * n; if (t >= n) return lut[n]; const a = t | 0; return lut[a] + (lut[a + 1] - lut[a]) * (t - a); };
}
function toneLUT(name) {
  const f = TONES[name] || TONES.standard;
  const n = 4096, lut = new Float32Array(n + 1);
  for (let i = 0; i <= n; i++) lut[i] = f((i / n) * 4);
  return (x) => { if (x <= 0) return f === TONES.log ? lut[0] : 0; const t = (x / 4) * n; if (t >= n) return lut[n]; const a = t | 0; return lut[a] + (lut[a + 1] - lut[a]) * (t - a); };
}

/** Apply WB + CCM -> linear sRGB planes */
function colorize(chans, isp, n, clip = 1) {
  const C = chans.length;
  const R = new Float32Array(n), G = new Float32Array(n), B = new Float32Array(n);
  const M = isp.ccm, wb = isp.wb;
  const gain = 2 ** (isp.ev || 0) * (isp.brightness ?? 1.5);
  for (let k = 0; k < n; k++) {
    let r = 0, g = 0, b = 0;
    for (let c = 0; c < C; c++) {
      const v = Math.min(clip, chans[c][k] * wb[c]);
      r += M[0][c] * v; g += M[1][c] * v; b += M[2][c] * v;
    }
    R[k] = r * gain; G[k] = g * gain; B[k] = b * gain;
  }
  return [R, G, B];
}

function saturate(rgb, n, s) {
  if (Math.abs(s - 1) < 1e-3) return;
  const [R, G, B] = rgb;
  for (let k = 0; k < n; k++) {
    const y = 0.2126 * R[k] + 0.7152 * G[k] + 0.0722 * B[k];
    R[k] = y + (R[k] - y) * s; G[k] = y + (G[k] - y) * s; B[k] = y + (B[k] - y) * s;
  }
}

/** Inverse-warp lens correction on linear RGB (distortion + lateral colour + vignetting) */
function lensCorrect(rgb, w, h, P, opts) {
  const g = P.geo, corr = P.correction;
  if (!corr) return rgb;
  const pitch = g.mode === 'native' ? g.q * g.s : g.q;
  const x0 = g.ox0, y0 = g.oy0; // where the simulated photosites are
  const dx0 = g.dox0 ?? x0, dy0 = g.doy0 ?? y0; // where the corrected picture is
  const out = rgb.map(() => new Float32Array(w * h));
  for (let c = 0; c < 3; c++) {
    const tab = corr.inv[c];
    const src = rgb[c];
    for (let j = 0; j < h; j++) {
      const y = dy0 - (j + 0.5) * pitch;
      for (let i = 0; i < w; i++) {
        const x = dx0 + (i + 0.5) * pitch;
        const r = Math.hypot(x, y) * corr.alpha; // ideal radius shown at this pixel
        const tt = Math.min(tab.n - 1.000001, (r / tab.rMax) * (tab.n - 1));
        const a = Math.floor(tt), f = tt - a;
        const s = opts.distortion ? (tab.s[a] * (1 - f) + tab.s[a + 1] * f) * corr.alpha : 1; // real/display radius ratio
        const vg = opts.vignetting ? tab.v[a] * (1 - f) + tab.v[a + 1] * f : 1;
        const fx = ((x * s) - x0) / pitch, fy = (y0 - y * s) / pitch;
        out[c][j * w + i] = bilinear(src, w, h, fx, fy) * vg;
      }
    }
  }
  return out;
}

function boxBlur3(src, w, h) {
  const o = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let a = 0, n = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      const wt = (dx === 0 ? 2 : 1) * (dy === 0 ? 2 : 1);
      a += wt * src[yy * w + xx]; n += wt;
    }
    o[y * w + x] = a / n;
  }
  return o;
}

/** Final rendering of linear RGB planes to RGBA8 with NR + sharpening in a luma/chroma space */
function finish(rgb, w, h, isp) {
  const n = w * h;
  const tname = isp.tone || 'standard';
  const [R, G, B] = rgb;
  let Y = new Float32Array(n), Cb = new Float32Array(n), Cr = new Float32Array(n);
  if (isp.toneMode === 'rgb' || tname === 'log' || tname === 'raw' || tname === 'linear') {
    // classic per-channel curve (hue shifts toward the primaries / secondaries in highlights)
    const tone = toneLUT(tname);
    for (let k = 0; k < n; k++) {
      const r = tone(R[k]), g = tone(G[k]), b = tone(B[k]);
      const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      Y[k] = y; Cb[k] = b - y; Cr[k] = r - y;
    }
  } else {
    // hue-preserving: the curve acts on luminance; colours that leave the display gamut are desaturated
    // toward white at constant luminance (bright saturated lights burn to white like they do on film/phones)
    const tl = toneLinLUT(tname);
    for (let k = 0; k < n; k++) {
      let r = Math.max(0, R[k]), g = Math.max(0, G[k]), b = Math.max(0, B[k]);
      const yl = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      if (yl <= 1e-9) { Y[k] = 0; Cb[k] = 0; Cr[k] = 0; continue; }
      const yt = Math.min(1, tl(yl)), sc = yt / yl;
      r *= sc; g *= sc; b *= sc;
      const mx = Math.max(r, g, b);
      if (mx > 1) { const a = (1 - yt) / Math.max(1e-9, mx - yt); r = yt + (r - yt) * a; g = yt + (g - yt) * a; b = yt + (b - yt) * a; }
      r = srgbEncode(Math.max(0, r)); g = srgbEncode(Math.max(0, g)); b = srgbEncode(Math.max(0, b));
      const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      Y[k] = y; Cb[k] = b - y; Cr[k] = r - y;
    }
  }
  const nr = isp.nr || 0;
  if (nr > 0) {
    gaussBlur(Cb, w, h, 0.6 + nr * 2.5); gaussBlur(Cr, w, h, 0.6 + nr * 2.5);
    // luma NR: blend toward a blurred copy where local differences are small (edge-aware)
    const bl = gaussBlur(Float32Array.from(Y), w, h, 0.8 + nr * 1.2);
    const th = 0.02 + nr * 0.06;
    for (let k = 0; k < n; k++) { const d = Math.abs(Y[k] - bl[k]); const a = nr * Math.max(0, 1 - d / th); Y[k] = Y[k] * (1 - a) + bl[k] * a; }
  }
  const sh = isp.sharpen || 0;
  if (sh > 0) {
    const bl = boxBlur3(Y, w, h);
    for (let k = 0; k < n; k++) Y[k] += sh * 1.5 * (Y[k] - bl[k]);
  }
  const out = new Uint8ClampedArray(n * 4);
  for (let k = 0; k < n; k++) {
    const y = Y[k];
    const r = y + Cr[k], b = y + Cb[k];
    const g = (y - 0.2126 * r - 0.0722 * b) / 0.7152;
    out[4 * k] = r * 255 + 0.5; out[4 * k + 1] = g * 255 + 0.5; out[4 * k + 2] = b * 255 + 0.5; out[4 * k + 3] = 255;
  }
  return out;
}

/** Raw visualisation: each photosite drawn in its filter colour */
function rawVis(res, S, colors, C) {
  const { raw, chanIdx, pw, ph } = res;
  const out = new Uint8ClampedArray(pw * ph * 4);
  for (let k = 0; k < pw * ph; k++) {
    if (S.stacked) {
      let r = 0, g = 0, b = 0;
      for (let c = 0; c < C; c++) { const v = Math.max(0, raw[k * C + c]); r += colors[c][0] * v; g += colors[c][1] * v; b += colors[c][2] * v; }
      out[4 * k] = 255 * srgbEncode(Math.min(1, r)); out[4 * k + 1] = 255 * srgbEncode(Math.min(1, g)); out[4 * k + 2] = 255 * srgbEncode(Math.min(1, b));
    } else {
      const v = srgbEncode(Math.min(1, Math.max(0, raw[k]) * 2.5));
      const col = colors[chanIdx[k]];
      out[4 * k] = 255 * v * col[0]; out[4 * k + 1] = 255 * v * col[1]; out[4 * k + 2] = 255 * v * col[2];
    }
    out[4 * k + 3] = 255;
  }
  return out;
}

function histogram(chans, n, bins = 128) {
  return chans.map((ch) => {
    const hst = new Uint32Array(bins);
    const step = Math.max(1, Math.floor(n / 200000));
    for (let k = 0; k < n; k += step) { const v = ch[k]; const b = Math.min(bins - 1, Math.max(0, Math.floor(v * bins))); hst[b]++; }
    return hst;
  });
}


// ------------------------------------------------------------------------------------------ HDR
/**
 * Exposure plan for multi-frame capture, as ratios to the EV0 frame.
 *  bracket: DSLR-style AEB, symmetric around EV0 (…, -s, 0, +s, …)
 *  smart:   phone "Smart HDR": EV0 plus progressively shorter frames to hold highlights (0, -s, -2s, …)
 *  night:   burst of equal frames (noise averaging; HDR+/night-mode style)
 */
export function hdrPlan(h) {
  if (!h || !h.mode || h.mode === 'off') return [1];
  const N = Math.max(1, Math.min(9, Math.round(h.frames || 3)));
  const s = h.stops ?? 2;
  if (h.mode === 'night') return Array(N).fill(1);
  if (h.mode === 'smart') return Array.from({ length: N }, (_, i) => 2 ** (-s * i));
  return Array.from({ length: N }, (_, i) => 2 ** (s * (i - (N - 1) / 2)));
}

/**
 * Inverse-variance merge of independently-noised frames in the raw domain (per photosite / per channel).
 * vals[i]: frame i normalised to the white level; r[i]: exposure ratio; L: interleave (stacked sensors);
 * a sample is rejected when anything in its 3x3 neighbourhood hit the saturation level (avoids colour fringes
 * where one CFA colour clipped and its neighbours did not).
 */
function mergeFrames(vals, r, w, h, L, sat, clipE, rn) {
  const F = vals.length, n = w * h;
  const out = new Float32Array(n * L);
  const ok = vals.map((v) => {
    const m = new Uint8Array(n);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let hit = 0;
      for (let dy = -1; dy <= 1 && !hit; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const kk = (yy * w + xx) * L;
        for (let l = 0; l < L; l++) if (v[kk + l] >= sat) { hit = 1; break; }
        if (hit) break;
      }
      m[y * w + x] = hit ? 0 : 1;
    }
    return m;
  });
  // frames ordered by exposure (longest first) for the reference estimate
  const order = r.map((v, i) => i).sort((a, b) => r[b] - r[a]);
  let clipped = 0;
  for (let k = 0; k < n; k++) {
    let ref = -1;
    for (const i of order) if (ok[i][k]) { ref = i; break; }
    for (let l = 0; l < L; l++) {
      const idx = k * L + l;
      if (ref < 0) { // clipped in every frame: the shortest frame's (clipped) value
        const i = order[F - 1]; out[idx] = vals[i][idx] / r[i]; clipped++; continue;
      }
      const xh = Math.max(0, vals[ref][idx] / r[ref]); // EV0-normalised estimate
      let sw = 0, sv = 0;
      for (let i = 0; i < F; i++) {
        if (!ok[i][k]) continue;
        const e = clipE * r[i];
        const wgt = (e * e) / (xh * e + rn * rn + 1); // inverse variance of vals/r (shot + read noise)
        sw += wgt; sv += wgt * (vals[i][idx] / r[i]);
      }
      out[idx] = sv / sw;
    }
  }
  return { merged: out, clipFrac: clipped / (n * L) };
}

/** O(n) box mean with radius rad (integral image), edges clamped */
function boxMean(src, w, h, rad) {
  const S = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) { row += src[y * w + x]; S[(y + 1) * (w + 1) + x + 1] = S[y * (w + 1) + x + 1] + row; }
  }
  const o = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - rad), y1 = Math.min(h, y + rad + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - rad), x1 = Math.min(w, x + rad + 1);
      o[y * w + x] = (S[y1 * (w + 1) + x1] - S[y0 * (w + 1) + x1] - S[y1 * (w + 1) + x0] + S[y0 * (w + 1) + x0]) / ((x1 - x0) * (y1 - y0));
    }
  }
  return o;
}

/** Guided filter (He et al. 2010), self-guided: edge-preserving smoothing */
function guidedSelf(I, w, h, rad, eps) {
  const n = w * h;
  const mI = boxMean(I, w, h, rad);
  const I2 = new Float32Array(n);
  for (let k = 0; k < n; k++) I2[k] = I[k] * I[k];
  const mII = boxMean(I2, w, h, rad);
  const a = new Float32Array(n), b = new Float32Array(n);
  for (let k = 0; k < n; k++) { const v = Math.max(0, mII[k] - mI[k] * mI[k]); a[k] = v / (v + eps); b[k] = mI[k] - a[k] * mI[k]; }
  const ma = boxMean(a, w, h, rad), mb = boxMean(b, w, h, rad);
  const q = new Float32Array(n);
  for (let k = 0; k < n; k++) q[k] = ma[k] * I[k] + mb[k];
  return q;
}

/**
 * Local tone mapping on linear RGB (in place): the log-luminance is split into an edge-aware base layer and
 * detail; the base is compressed toward the scene key so that a wide scene range fits the display, detail is
 * kept (or boosted). strength 0..1, detail 0..1.
 */
export function localTone(rgb, w, h, opts) {
  const strength = opts.strength ?? 0.6, boost = opts.detail ?? 0.2;
  if (strength <= 0) return null;
  const n = w * h, [R, G, B] = rgb;
  const Lg = new Float32Array(n);
  for (let k = 0; k < n; k++) Lg[k] = Math.log2(Math.max(1e-5, 0.2126 * R[k] + 0.7152 * G[k] + 0.0722 * B[k]));
  // work at reduced resolution for the base layer (it is smooth by construction)
  const f = Math.max(1, Math.floor(Math.max(w, h) / 384));
  const sw = Math.ceil(w / f), sh = Math.ceil(h / f);
  const small = new Float32Array(sw * sh);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    let a = 0, c = 0;
    for (let dy = 0; dy < f; dy++) for (let dx = 0; dx < f; dx++) { const xx = x * f + dx, yy = y * f + dy; if (xx < w && yy < h) { a += Lg[yy * w + xx]; c++; } }
    small[y * sw + x] = a / c;
  }
  const rad = Math.max(2, Math.round(0.04 * Math.hypot(sw, sh)));
  const base = guidedSelf(small, sw, sh, rad, 0.35);
  const sorted = Float32Array.from(base).sort();
  const pLo = sorted[Math.floor(sorted.length * 0.01)], pHi = sorted[Math.floor(sorted.length * 0.995)];
  const key = sorted[Math.floor(sorted.length * 0.5)];
  // two-sided compression around the scene key (auto-exposure already placed it): highlights are pulled
  // down until the brightest regions sit just under display white, shadows are lifted to within loSpan stops
  const hiT = Math.log2(opts.white ?? 1.3), loSpan = opts.shadowSpan ?? 4.5;
  const cHi = pHi > hiT && pHi > key + 0.5 ? 1 - strength * (1 - Math.max(0.15, (hiT - key) / (pHi - key))) : 1;
  const cLo = key - pLo > loSpan ? 1 - strength * (1 - loSpan / (key - pLo)) : 1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    // bilinear upsample of the base layer
    const fx = Math.min(sw - 1.001, Math.max(0, (x + 0.5) / f - 0.5)), fy = Math.min(sh - 1.001, Math.max(0, (y + 0.5) / f - 0.5));
    const x0 = fx | 0, y0 = fy | 0, tx = fx - x0, ty = fy - y0;
    const bse = (base[y0 * sw + x0] * (1 - tx) + base[y0 * sw + x0 + 1] * tx) * (1 - ty) + (base[(y0 + 1) * sw + x0] * (1 - tx) + base[(y0 + 1) * sw + x0 + 1] * tx) * ty;
    const k = y * w + x;
    const det = Lg[k] - bse;
    const nb = key + (bse - key) * (bse > key ? cHi : cLo);
    const s = 2 ** (nb + det * (1 + boost * strength) - Lg[k]);
    R[k] *= s; G[k] *= s; B[k] *= s;
  }
  return { range: pHi - pLo, key, cHi, cLo };
}

/**
 * Main entry. P = { geo, chans, warp, ghosts, veil, veilRow, sensor, exposure:{t}, isp, colors, seed, noise, correction }
 * Returns { final, optical, raw: RGBA8, w, h, stats }
 */
export function runPost(P) {
  const g = P.geo;
  const C = P.chans.length;
  const rates = sensorPlane(P);
  const S = P.sensor;
  const isp = P.isp;
  const res = {};
  const plan = hdrPlan(isp.hdr);
  const hdrInfo = { plan, times: plan.map((r) => r * P.exposure.t) };
  const ltmOpts = isp.ltm || { strength: plan.length > 1 && isp.hdr.mode !== 'night' ? 0.9 : 0 };
  if (g.mode === 'native') {
    const frames = plan.map((ri, i) => simulateNative({ ...P, noise: P.noise !== false, exposure: { t: P.exposure.t * ri }, seed: (P.seed || 1) + 7919 * i }, rates));
    let sim = frames[0];
    const { pw, ph } = sim;
    const n = pw * ph;
    let clip = 1;
    if (frames.length > 1) {
      const L = S.stacked ? C : 1;
      const m = mergeFrames(frames.map((f) => f.raw), plan, pw, ph, L, satLevel(S), sim.clipE, S.readNoise);
      sim = { ...sim, raw: m.merged, clipFrac: m.clipFrac };
      clip = satLevel(S) / Math.min(...plan);
      hdrInfo.frameClip = frames.map((f) => f.clipFrac);
    }
    const dem = demosaic(sim, S, isp.demosaic || 'mhc', C);
    let rgb = colorize(dem, isp, n, clip);
    saturate(rgb, n, isp.saturation ?? 1);
    rgb = lensCorrect(rgb, pw, ph, P, isp.corrections || {});
    hdrInfo.ltm = localTone(rgb, pw, ph, ltmOpts);
    res.final = finish(rgb, pw, ph, isp);
    res.raw = rawVis(sim, S, P.colors, C);
    // optical (noise-free, continuous colour) at fine resolution
    const t = P.exposure.t, clipE = sim.clipE;
    const opt = rates.map((r) => { const o = new Float32Array(r.length); for (let k = 0; k < r.length; k++) o[k] = (r[k] * t) / clipE; return o; });
    let orgb = colorize(opt, isp, g.ow * g.oh);
    saturate(orgb, g.ow * g.oh, isp.saturation ?? 1);
    res.optical = finish(orgb, g.ow, g.oh, { ...isp, nr: 0, sharpen: 0 });
    res.w = pw; res.h = ph; res.ow = g.ow; res.oh = g.oh;
    res.stats = { clipFrac: sim.clipFrac, hist: histogram(dem, n), hdr: hdrInfo };
  } else {
    const n = g.ow * g.oh;
    const frames = plan.map((ri, i) => simulateBinned({ ...P, noise: P.noise !== false, exposure: { t: P.exposure.t * ri }, seed: (P.seed || 1) + 7919 * i }, rates));
    let sim = frames[0];
    let clip = 1;
    if (frames.length > 1) {
      // interleave channels so the merge sees all colours of a pixel together
      const inter = frames.map((f) => { const o = new Float32Array(n * C); for (let c = 0; c < C; c++) { const a = f.chans[c]; for (let k = 0; k < n; k++) o[k * C + c] = a[k]; } return o; });
      const nAvg = Math.max(1, g.B * g.B * Math.min(...(S.frac || [1])));
      const m = mergeFrames(inter, plan, g.ow, g.oh, C, satLevel(S), sim.clipE * nAvg, S.readNoise * Math.sqrt(nAvg));
      const chans = Array.from({ length: C }, (_, c) => { const o = new Float32Array(n); for (let k = 0; k < n; k++) o[k] = m.merged[k * C + c]; return o; });
      sim = { ...sim, chans, clipFrac: m.clipFrac };
      clip = satLevel(S) / Math.min(...plan);
      hdrInfo.frameClip = frames.map((f) => f.clipFrac);
    }
    let rgb = colorize(sim.chans, isp, n, clip);
    saturate(rgb, n, isp.saturation ?? 1);
    rgb = lensCorrect(rgb, g.ow, g.oh, P, isp.corrections || {});
    hdrInfo.ltm = localTone(rgb, g.ow, g.oh, ltmOpts);
    res.final = finish(rgb, g.ow, g.oh, isp);
    const t = P.exposure.t;
    const opt = rates.map((r) => { const o = new Float32Array(n); for (let k = 0; k < n; k++) o[k] = Math.min(1, (r[k] * t) / sim.clipE); return o; });
    let orgb = colorize(opt, isp, n);
    saturate(orgb, n, isp.saturation ?? 1);
    res.optical = finish(orgb, g.ow, g.oh, { ...isp, nr: 0, sharpen: 0 });
    // raw view in preview mode: linear camera channels without white balance or colour matrix
    const raw = new Uint8ClampedArray(n * 4);
    for (let k = 0; k < n; k++) {
      let r = 0, gg = 0, b = 0;
      for (let c = 0; c < C; c++) { const v = Math.max(0, sim.chans[c][k]); r += P.colors[c][0] * v; gg += P.colors[c][1] * v; b += P.colors[c][2] * v; }
      const m = C > 1 ? 1 : 1;
      raw[4 * k] = 255 * srgbEncode(Math.min(1, r * m)); raw[4 * k + 1] = 255 * srgbEncode(Math.min(1, gg * m)); raw[4 * k + 2] = 255 * srgbEncode(Math.min(1, b * m)); raw[4 * k + 3] = 255;
    }
    res.raw = raw;
    res.w = g.ow; res.h = g.oh; res.ow = g.ow; res.oh = g.oh;
    res.stats = { clipFrac: sim.clipFrac, hist: histogram(sim.chans, n), hdr: hdrInfo };
  }
  return res;
}
