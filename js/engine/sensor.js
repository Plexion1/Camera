// Image sensors: colour filter array (CFA) layouts, spectral sensitivities and electrical models.
import { sample, siAlpha, NL, LAMBDA } from './spectra.js';

const sig = (x) => 1 / (1 + Math.exp(-x));
const gss = (l, m, s) => Math.exp(-0.5 * ((l - m) / s) ** 2);

// Dye transmissions (typical pigment CFA). All dyes become transparent in the near-IR.
const NIR = (l, at) => sig((l - at) / 18);
export const DYES = {
  R: (l) => 0.03 + 0.9 * sig((l - 588) / 11) * (1 - 0.0 * l) + 0.05 * gss(l, 420, 15),
  G: (l) => Math.min(0.95, 0.9 * gss(l, 535, 40) + 0.85 * NIR(l, 735) + 0.02),
  B: (l) => Math.min(0.95, 0.88 * gss(l, 455, 34) + 0.85 * NIR(l, 770) + 0.02),
  Y: (l) => 0.03 + 0.9 * sig((l - 498) / 12),
  W: () => 0.96,
  C: (l) => Math.min(0.95, 0.9 * (1 - sig((l - 585) / 13)) * sig((l - 410) / 10) + 0.85 * NIR(l, 740)),
  M: (l) => Math.min(0.95, 0.9 * (1 - 0.95 * gss(l, 545, 32)) * sig((l - 405) / 10)),
  E: (l) => Math.min(0.95, 0.88 * gss(l, 510, 32) + 0.85 * NIR(l, 760)), // "emerald"
};

/** Silicon photodiode QE (no filters). bsi: back-side illuminated. */
export function siliconQE(l, { bsi = true, depth = 3.0 } = {}) {
  const a = siAlpha(l); // 1/µm
  let qe = 0.86 * (1 - Math.exp(-a * depth));
  if (!bsi) qe *= 0.62 + 0.38 * sig((l - 470) / 25); // FSI: wiring/gate losses, worse in blue
  return qe;
}

export function irCut(l, type = 'standard') {
  if (type === 'none') return 1;
  if (type === 'phone') return 0.94 * (1 - sig((l - 640) / 12)) * sig((l - 395) / 6);
  if (type === 'weak') return 0.95 * (1 - 0.85 * sig((l - 690) / 10));
  return 0.95 * (1 - sig((l - 655) / 8)) * sig((l - 395) / 6); // hot mirror + UV cut
}

/** Foveon-style stacked photodiode layer responses */
function foveonLayer(l, d0, d1) {
  const a = siAlpha(l);
  return 0.9 * (Math.exp(-a * d0) - Math.exp(-a * d1));
}

// CFA layouts: tile is rows of channel letters. Each letter maps to a channel.
export const CFA_LAYOUTS = {
  'bayer': { name: 'Bayer RGGB', tile: ['RG', 'GB'] },
  'bayer-bggr': { name: 'Bayer BGGR', tile: ['BG', 'GR'] },
  'quad': { name: 'Quad Bayer (Tetracell / 2x2)', tile: ['RRGG', 'RRGG', 'GGBB', 'GGBB'] },
  'nona': { name: 'Nonacell (3x3)', tile: ['RRRGGG', 'RRRGGG', 'RRRGGG', 'GGGBBB', 'GGGBBB', 'GGGBBB'] },
  'xtrans': { name: 'Fujifilm X-Trans 6x6', tile: ['GGRGGB', 'GGBGGR', 'BRGRBG', 'GGBGGR', 'GGRGGB', 'RBGBRG'] },
  'ryyb': { name: 'RYYB (Huawei style)', tile: ['RY', 'YB'] },
  'rgbw': { name: 'RGBW (Sony/Kodak style)', tile: ['WBWG', 'BWGW', 'WGWR', 'GWRW'] },
  'cygm': { name: 'CYGM (old compacts)', tile: ['CY', 'GM'] },
  'rgbe': { name: 'RGBE (Sony emerald)', tile: ['RG', 'EB'] },
  'foveon': { name: 'Foveon stacked (3 layers per site)', tile: null, stacked: ['FT', 'FM', 'FB'] },
  'mono': { name: 'Monochrome (no colour filters)', tile: ['W'] },
};

export const CHANNEL_COLORS = { R: '#ff4a3d', G: '#36c95a', B: '#3d7bff', Y: '#f2d21b', W: '#e8e8e8', C: '#20c6d8', M: '#d93fd2', E: '#2fbf9a', FT: '#4d7dff', FM: '#3fc46a', FB: '#ff5a4a' };

/**
 * Build the sensor's spectral channel set.
 * Returns { names: ['R','G','B'], S: [Float64Array(NL) electrons per photon], tile, tileW, tileH, stacked }
 */
export function buildChannels(body) {
  const lay = CFA_LAYOUTS[body.cfa] || CFA_LAYOUTS.bayer;
  const ir = (l) => irCut(l, body.irCut || 'standard');
  const bsi = body.bsi !== false;
  const qe = (l) => siliconQE(l, { bsi, depth: body.siDepth || 3 }) * (body.qeScale || 1);
  let names;
  if (lay.stacked) names = lay.stacked;
  else names = [...new Set(lay.tile.join('').split(''))].sort((a, b) => 'RYGECBMW'.indexOf(a) - 'RYGECBMW'.indexOf(b));
  const S = names.map((n) => sample((l) => {
    let t;
    if (n === 'FT') t = foveonLayer(l, 0, 0.25);
    else if (n === 'FM') t = foveonLayer(l, 0.25, 0.85);
    else if (n === 'FB') t = foveonLayer(l, 0.85, 4.0);
    else t = DYES[n](l) * qe(l);
    return t * ir(l);
  }));
  let tileIdx = null, tw = 1, th = 1;
  if (lay.tile) {
    th = lay.tile.length; tw = lay.tile[0].length;
    tileIdx = new Uint8Array(tw * th);
    for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) tileIdx[y * tw + x] = names.indexOf(lay.tile[y][x]);
  }
  return { names, S, tile: tileIdx, tileW: tw, tileH: th, stacked: !!lay.stacked, layoutName: lay.name };
}

// ------------------------------------------------------------------------------------------
// Camera bodies. Electrical values are representative of each class (not manufacturer data).
// pitch in µm; fullWell & readNoise in electrons per photosite at base ISO.
export const BODIES = {
  phoneMain: {
    name: 'Flagship phone main camera (48 MP Quad Bayer, 1/1.3")', klass: 'phone',
    w: 9.84, h: 7.38, resX: 8064, resY: 6048, cfa: 'quad', bsi: true, fill: 1.0, fullWell: 6000, readNoise: 1.6, darkCurrent: 3, adcBits: 12,
    baseISO: 50, prnu: 0.006, olpf: 0, irCut: 'phone', shutter: 'rolling', readoutMs: 16, crosstalk: 0.04, binning: 2,
  },
  phoneSelfie: {
    name: 'Phone selfie camera (12 MP, punch-hole)', klass: 'phone',
    w: 4.8, h: 3.6, resX: 4000, resY: 3000, cfa: 'bayer', bsi: true, fill: 1.0, fullWell: 4500, readNoise: 1.8, darkCurrent: 4, adcBits: 10,
    baseISO: 50, prnu: 0.008, olpf: 0, irCut: 'phone', shutter: 'rolling', readoutMs: 20, crosstalk: 0.05,
  },
  fold5udc: {
    name: 'Galaxy Z Fold 5 under-display camera (4 MP)', klass: 'udc',
    w: 4.61, h: 3.46, resX: 2304, resY: 1728, cfa: 'bayer', bsi: true, fill: 1.0, fullWell: 9000, readNoise: 1.8, darkCurrent: 4, adcBits: 10,
    baseISO: 50, prnu: 0.008, olpf: 0, irCut: 'phone', shutter: 'rolling', readoutMs: 18, crosstalk: 0.04,
    note: 'Samsung spec: 4 MP, 2.0 µm, f/1.8, 80° FOV. Electrical values estimated.',
  },
  iphoneDuoUdc: {
    name: 'iPhone Duo inner under-display camera (4 MP, est.)', klass: 'udc',
    w: 4.61, h: 3.46, resX: 2304, resY: 1728, cfa: 'bayer', bsi: true, fill: 1.0, fullWell: 9000, readNoise: 1.6, darkCurrent: 4, adcBits: 10,
    baseISO: 50, prnu: 0.007, olpf: 0, irCut: 'phone', shutter: 'rolling', readoutMs: 16, crosstalk: 0.04,
    note: '4 MP and f/1.8 per reports/Apple specs; pixel size, FOV and electronics are estimates.',
  },
  axonUdc: {
    name: 'ZTE Axon 40 Ultra under-display camera (16 MP, est.)', klass: 'udc',
    w: 4.61, h: 3.46, resX: 4608, resY: 3456, cfa: 'quad', bsi: true, fill: 1.0, fullWell: 4500, readNoise: 1.7, darkCurrent: 4, adcBits: 10,
    baseISO: 50, prnu: 0.008, olpf: 0, irCut: 'phone', shutter: 'rolling', readoutMs: 20, crosstalk: 0.05, binning: 2,
  },
  compact1in: {
    name: '1-inch compact (20 MP)', klass: 'compact',
    w: 13.2, h: 8.8, resX: 5472, resY: 3648, cfa: 'bayer', bsi: true, fill: 1.0, fullWell: 16000, readNoise: 2.0, darkCurrent: 2, adcBits: 12,
    baseISO: 125, prnu: 0.006, olpf: 0.3, irCut: 'standard', shutter: 'rolling', readoutMs: 30, crosstalk: 0.02,
  },
  apscDslr: {
    name: 'APS-C DSLR (24 MP, with low-pass filter)', klass: 'dslr',
    w: 23.5, h: 15.6, resX: 6000, resY: 4000, cfa: 'bayer', bsi: false, fill: 0.95, fullWell: 26000, readNoise: 2.8, darkCurrent: 1, adcBits: 14,
    baseISO: 100, prnu: 0.005, olpf: 0.75, irCut: 'standard', shutter: 'mechanical', readoutMs: 3.5, crosstalk: 0.015,
  },
  ffMirrorless: {
    name: 'Full-frame mirrorless (45 MP BSI, no low-pass)', klass: 'mirrorless',
    w: 35.9, h: 23.9, resX: 8256, resY: 5504, cfa: 'bayer', bsi: true, fill: 1.0, fullWell: 50000, readNoise: 2.2, darkCurrent: 0.6, adcBits: 14,
    baseISO: 64, prnu: 0.004, olpf: 0, irCut: 'standard', shutter: 'mechanical', readoutMs: 3.0, crosstalk: 0.01,
  },
  ffLowLight: {
    name: 'Full-frame low-light video (12 MP, 8.4 µm)', klass: 'mirrorless',
    w: 35.6, h: 23.8, resX: 4240, resY: 2832, cfa: 'bayer', bsi: true, fill: 1.0, fullWell: 150000, readNoise: 1.4, darkCurrent: 0.5, adcBits: 14,
    baseISO: 80, prnu: 0.004, olpf: 0.6, irCut: 'standard', shutter: 'rolling', readoutMs: 9, crosstalk: 0.01,
  },
  globalShutter: {
    name: 'Full-frame global-shutter sports body (24 MP)', klass: 'mirrorless',
    w: 35.6, h: 23.8, resX: 6000, resY: 4000, cfa: 'bayer', bsi: true, fill: 0.9, fullWell: 30000, readNoise: 3.5, darkCurrent: 1, adcBits: 14,
    baseISO: 250, prnu: 0.005, olpf: 0.5, irCut: 'standard', shutter: 'global', readoutMs: 0, crosstalk: 0.012,
  },
  xtrans: {
    name: 'APS-C X-Trans mirrorless (26 MP)', klass: 'mirrorless',
    w: 23.5, h: 15.6, resX: 6240, resY: 4160, cfa: 'xtrans', bsi: true, fill: 1.0, fullWell: 24000, readNoise: 2.5, darkCurrent: 1, adcBits: 14,
    baseISO: 160, prnu: 0.005, olpf: 0, irCut: 'standard', shutter: 'mechanical', readoutMs: 3.5, crosstalk: 0.015,
  },
  foveon: {
    name: 'APS-C Foveon stacked sensor (20 MP)', klass: 'mirrorless',
    w: 23.5, h: 15.5, resX: 5424, resY: 3616, cfa: 'foveon', bsi: false, fill: 0.9, fullWell: 22000, readNoise: 4.5, darkCurrent: 2, adcBits: 14,
    baseISO: 100, prnu: 0.008, olpf: 0, irCut: 'standard', shutter: 'mechanical', readoutMs: 4, crosstalk: 0.02,
  },
  monochrom: {
    name: 'Full-frame monochrome (60 MP, no colour filter)', klass: 'mirrorless',
    w: 35.9, h: 23.9, resX: 9520, resY: 6336, cfa: 'mono', bsi: true, fill: 1.0, fullWell: 40000, readNoise: 2.0, darkCurrent: 0.6, adcBits: 14,
    baseISO: 125, prnu: 0.004, olpf: 0, irCut: 'standard', shutter: 'mechanical', readoutMs: 3.5, crosstalk: 0.01,
  },
  mediumFormat: {
    name: 'Medium format 44x33 (100 MP)', klass: 'medium',
    w: 43.8, h: 32.9, resX: 11656, resY: 8742, cfa: 'bayer', bsi: true, fill: 1.0, fullWell: 38000, readNoise: 2.2, darkCurrent: 0.5, adcBits: 16,
    baseISO: 64, prnu: 0.004, olpf: 0, irCut: 'standard', shutter: 'mechanical', readoutMs: 4.5, crosstalk: 0.01,
  },
  alexa35: {
    name: 'Super 35 cinema camera (4.6K, dual-gain)', klass: 'cinema',
    w: 27.99, h: 19.22, resX: 4608, resY: 3164, cfa: 'bayer', bsi: false, fill: 0.95, fullWell: 110000, readNoise: 2.2, darkCurrent: 1, adcBits: 16,
    baseISO: 800, prnu: 0.003, olpf: 0.8, irCut: 'standard', shutter: 'rolling', readoutMs: 8, crosstalk: 0.01,
  },
  alexa65: {
    name: '65 mm large-format cinema camera (6.5K)', klass: 'cinema',
    w: 54.12, h: 25.58, resX: 6560, resY: 3100, cfa: 'bayer', bsi: false, fill: 0.95, fullWell: 130000, readNoise: 2.4, darkCurrent: 1, adcBits: 16,
    baseISO: 800, prnu: 0.003, olpf: 0.8, irCut: 'standard', shutter: 'rolling', readoutMs: 10, crosstalk: 0.01,
  },
  vv8k: {
    name: 'Vista-Vision 8K cinema camera (5 µm)', klass: 'cinema',
    w: 40.96, h: 21.6, resX: 8192, resY: 4320, cfa: 'bayer', bsi: true, fill: 1.0, fullWell: 42000, readNoise: 2.0, darkCurrent: 1, adcBits: 16,
    baseISO: 800, prnu: 0.004, olpf: 0.6, irCut: 'standard', shutter: 'rolling', readoutMs: 4, crosstalk: 0.01,
  },
  pinholeFF: {
    name: 'Full-frame body for a pinhole cap', klass: 'mirrorless',
    w: 35.9, h: 23.9, resX: 6000, resY: 4000, cfa: 'bayer', bsi: true, fill: 1.0, fullWell: 50000, readNoise: 2.2, darkCurrent: 0.6, adcBits: 14,
    baseISO: 100, prnu: 0.004, olpf: 0, irCut: 'standard', shutter: 'mechanical', readoutMs: 3, crosstalk: 0.01,
  },
};

export const pitchOf = (b) => (b.w / b.resX) * 1000; // µm

/** Electrons per photosite at the white clip for a given ISO (above base ISO gain lowers the clip). */
export function isoGain(body, iso) { return Math.max(1, iso / body.baseISO); }

/** Read noise (e-) at ISO: pre-amp part + post-amp part that shrinks with analog gain (ISO-invariance). */
export function readNoiseAt(body, iso) {
  const g = isoGain(body, iso);
  const pre = body.readNoise * 0.6, post = body.readNoise * 1.6;
  return Math.sqrt(pre * pre + (post / g) ** 2);
}

/** Dark current doubling every 6.5 °C from 25 °C */
export const darkAt = (body, tempC = 30) => body.darkCurrent * Math.pow(2, (tempC - 25) / 6.5);
