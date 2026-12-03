// Optical multilayer stacks at normal incidence: coherent thin films (transfer matrices with complex indices) between
// thick, incoherent layers (glass, plastic films, polyimide) that only attenuate. Used for the under-display camera
// panel: its colour cast, light loss and the reflections that bounce between the panel and the lens all follow from
// the layer materials and thicknesses instead of being set by hand.
import { LAMBDA, NL } from './spectra.js';

// ------------------------------------------------------------------------------------------ materials
// n(λ) = A + B/λ² (λ in µm) plus extinction k(λ). Values are representative literature figures for display-grade
// films (approximate; panel makers do not publish their exact stacks).
const cauchy = (A, B, k = 0) => (nm) => [A + B / ((nm / 1000) ** 2), typeof k === 'function' ? k(nm) : k];
/** Urbach absorption edge: α = α0·exp((E − Eg)/Eu) in 1/µm (E photon energy, eV) -> k = αλ/4π */
const urbach = (alpha0, Eg, Eu, floor = 0) => (nm) => {
  const E = 1239.84 / nm;
  const a = alpha0 * Math.exp(Math.min(0, E - Eg) / Eu) + floor; // 1/µm
  return (a * (nm / 1000)) / (4 * Math.PI);
};
/** Tabulated metal (nm, n, k), linear interpolation */
const table = (rows) => (nm) => {
  if (nm <= rows[0][0]) return [rows[0][1], rows[0][2]];
  for (let i = 1; i < rows.length; i++) if (nm <= rows[i][0]) {
    const [l0, n0, k0] = rows[i - 1], [l1, n1, k1] = rows[i], f = (nm - l0) / (l1 - l0);
    return [n0 + f * (n1 - n0), k0 + f * (k1 - k0)];
  }
  const r = rows[rows.length - 1]; return [r[1], r[2]];
};
// silver (Johnson & Christy-like), magnesium (Drude-like); an Mg:Ag cathode is mostly Mg with ~10 % Ag
const AG = table([[380, 0.05, 1.8], [400, 0.05, 2.1], [450, 0.04, 2.65], [500, 0.05, 3.1], [550, 0.06, 3.6], [600, 0.06, 4.0], [650, 0.07, 4.4], [700, 0.08, 4.8], [780, 0.09, 5.3]]);
// molybdenum (TFT gate metal / bottom light-shield under the pixel circuits)
const MO = table([[380, 2.9, 3.3], [400, 3.0, 3.4], [450, 3.3, 3.5], [500, 3.6, 3.6], [550, 3.7, 3.6], [600, 3.8, 3.6], [650, 3.75, 3.65], [700, 3.6, 3.7], [780, 3.4, 3.9]]);
const MG = table([[380, 0.29, 3.0], [400, 0.31, 3.2], [450, 0.36, 3.6], [500, 0.42, 4.0], [550, 0.48, 4.4], [600, 0.55, 4.8], [650, 0.62, 5.2], [700, 0.70, 5.6], [780, 0.83, 6.2]]);
const mix = (a, b, f) => (nm) => {
  // linear mix of permittivities (ε = (n + ik)²)
  const [n1, k1] = a(nm), [n2, k2] = b(nm);
  const er = (1 - f) * (n1 * n1 - k1 * k1) + f * (n2 * n2 - k2 * k2), ei = (1 - f) * 2 * n1 * k1 + f * 2 * n2 * k2;
  const m = Math.hypot(er, ei);
  return [Math.sqrt((m + er) / 2), Math.sqrt(Math.max(0, (m - er) / 2))];
};

export const MATERIALS = {
  air: () => [1, 0],
  pet: cauchy(1.600, 0.0153, urbach(0.5, 3.9, 0.12)), // protective film
  oca: cauchy(1.465, 0.0040), // optically clear adhesive
  utg: cauchy(1.510, 0.0042), // ultra-thin glass (aluminosilicate)
  cover: cauchy(1.500, 0.0042), // ordinary cover glass
  sio2: cauchy(1.450, 0.0036),
  sinx: cauchy(1.870, 0.0120, 0.0005),
  organic: cauchy(1.750, 0.0200, urbach(2, 3.0, 0.08)), // OLED transport layers (absorb in the near UV)
  ito: cauchy(1.840, 0.0400, 0.006),
  mgag: mix(MG, AG, 0.1),
  ag: AG,
  mo: MO,
  // polyimide substrates: classic "yellow" PI absorbs blue (a 10 µm film passes ≈ 30 % at 450 nm, ≈ 85 % at 550 nm);
  // colourless PI moves the edge into the near UV
  pi: cauchy(1.680, 0.0200, urbach(1.12, 3.1, 0.15, 0.005)),
  cpi: cauchy(1.620, 0.0150, urbach(1.0, 3.5, 0.12, 0.002)),
};
export function nk(mat, nm) { return (MATERIALS[mat] || MATERIALS.air)(nm); }

// ------------------------------------------------------------------------------------------ coherent films
/** R, T of a film group (thin layers between semi-infinite media Nin, Nout). Complex indices use the thin-film
 * convention N = n − ik with the characteristic matrix [[cos δ, i sin δ / N], [i N sin δ, cos δ]]. */
function filmGroup(Nin, films, Nout, nm) {
  // characteristic matrix product (complex 2x2), M = Π [[cos δ, i sin δ / N], [i N sin δ, cos δ]]
  let a = [1, 0], b = [0, 0], c = [0, 0], d = [1, 0];
  for (const f of films) {
    const N = f.N;
    const dr = (2 * Math.PI * N[0] * f.d) / nm, di = (2 * Math.PI * N[1] * f.d) / nm;
    // cos(δ), sin(δ) for complex δ
    const cs = [Math.cos(dr) * Math.cosh(di), -Math.sin(dr) * Math.sinh(di)];
    const sn = [Math.sin(dr) * Math.cosh(di), Math.cos(dr) * Math.sinh(di)];
    const iSinOverN = cmul([0, 1], cdiv(sn, N)), iNSin = cmul([0, 1], cmul(N, sn));
    const na = cadd(cmul(a, cs), cmul(b, iNSin)), nb = cadd(cmul(a, iSinOverN), cmul(b, cs));
    const nc = cadd(cmul(c, cs), cmul(d, iNSin)), nd = cadd(cmul(c, iSinOverN), cmul(d, cs));
    a = na; b = nb; c = nc; d = nd;
  }
  const B = cadd(a, cmul(b, Nout)), C = cadd(c, cmul(d, Nout));
  const den = cadd(cmul(Nin, B), C);
  const r = cdiv(csub(cmul(Nin, B), C), den);
  const t = cdiv([2 * Nin[0], 2 * Nin[1]], den);
  const R = r[0] * r[0] + r[1] * r[1];
  const T = (Nout[0] / Nin[0]) * (t[0] * t[0] + t[1] * t[1]);
  return { R, T };
}
const cadd = (x, y) => [x[0] + y[0], x[1] + y[1]], csub = (x, y) => [x[0] - y[0], x[1] - y[1]];
const cmul = (x, y) => [x[0] * y[0] - x[1] * y[1], x[0] * y[1] + x[1] * y[0]];
const cdiv = (x, y) => { const m = y[0] * y[0] + y[1] * y[1]; return [(x[0] * y[0] + x[1] * y[1]) / m, (x[1] * y[0] - x[0] * y[1]) / m]; };

/**
 * Spectral R/T of a stack at one wavelength. layers: [{ mat, d (nm) }], listed from the front (outside) to the back;
 * the stack sits in air on both sides unless `front` / `back` media are given. Layers thicker than `coh` (default 2 µm)
 * are treated as incoherent (thickness varies by more than a wavelength across the beam): they only attenuate.
 * Returns { Rf, Tf, Rb, Tb } (front-side reflectance, transmission front→back, back-side reflectance, back→front).
 */
export function stackRT(layers, nm, opts = {}) {
  const coh = opts.coh ?? 2000;
  const N = (m) => { const v = nk(m, nm); return [v[0], -v[1]]; };
  // split into incoherent "thick" layers and coherent interface groups between them
  const media = [opts.front || 'air'];
  const groups = [[]]; // films between media[i] and media[i+1]
  const thick = []; // attenuation of each thick medium (single pass)
  for (const l of layers) {
    if (l.d > coh) {
      media.push(l.mat); groups.push([]);
      const k = nk(l.mat, nm)[1];
      thick.push(Math.exp((-4 * Math.PI * k * l.d) / nm));
    } else groups[groups.length - 1].push({ N: N(l.mat), d: l.d });
  }
  media.push(opts.back || 'air');
  // each group: forward and backward R/T between its two media
  let acc = null;
  for (let g = 0; g < groups.length; g++) {
    const Nin = N(media[g]), Nout = N(media[g + 1]);
    const f = filmGroup(Nin, groups[g], Nout, nm);
    const b = filmGroup(Nout, [...groups[g]].reverse(), Nin, nm);
    const cur = { Rf: f.R, Tf: f.T, Rb: b.R, Tb: b.T };
    if (!acc) { acc = cur; continue; }
    // incoherent combination across the thick medium between acc and cur (attenuation a per pass)
    const a = thick[g - 1], a2 = a * a;
    const den = 1 - acc.Rb * a2 * cur.Rf;
    acc = {
      Tf: (acc.Tf * a * cur.Tf) / den,
      Rf: acc.Rf + (acc.Tf * a2 * cur.Rf * acc.Tb) / den,
      Tb: (cur.Tb * a * acc.Tb) / den,
      Rb: cur.Rb + (cur.Tb * a2 * acc.Rb * cur.Tf) / den,
    };
  }
  return acc;
}

/**
 * Sampled spectra (on LAMBDA) of a stack: { Rf, Tf, Rb, Tb } as Float64Array(NL). Thin coherent layers vary by a few
 * per cent in thickness across a camera-sized patch, which washes out part of their interference fringes: the
 * result is averaged over ±`jitter` (default 4 %) thickness scaling.
 */
export function stackSpectra(layers, opts = {}) {
  const out = { Rf: new Float64Array(NL), Tf: new Float64Array(NL), Rb: new Float64Array(NL), Tb: new Float64Array(NL) };
  const j = opts.jitter ?? 0.04, S = [-1, -0.5, 0, 0.5, 1];
  for (const s of S) {
    const ls = layers.map((l) => (l.d > (opts.coh ?? 2000) ? l : { ...l, d: l.d * (1 + s * j) }));
    for (let i = 0; i < NL; i++) {
      const r = stackRT(ls, LAMBDA[i], opts);
      out.Rf[i] += r.Rf / S.length; out.Tf[i] += r.Tf / S.length; out.Rb[i] += r.Rb / S.length; out.Tb[i] += r.Tb / S.length;
    }
  }
  return out;
}

// ------------------------------------------------------------------------------------------ display panels
/**
 * Under-display camera panel stacks, listed from the viewer's side (front) to the camera's side (back), thicknesses in
 * nm. Panel makers do not publish these; layer choices and thicknesses are typical published values for flexible
 * OLED (cover film / ultra-thin glass, thin-film encapsulation, semi-transparent Mg:Ag cathode, organic layers, TFT
 * dielectrics, polyimide substrate) and are estimates.
 */
const TFE = [{ mat: 'sinx', d: 700 }, { mat: 'oca', d: 8000 }, { mat: 'sinx', d: 700 }];
const OLED_OPEN = [{ mat: 'organic', d: 60 }, { mat: 'mgag', d: 12 }, { mat: 'organic', d: 150 }];
const BACKPLANE = (pi) => [{ mat: 'sinx', d: 300 }, { mat: 'sio2', d: 300 }, { mat: 'sio2', d: 500 }, { mat: pi, d: 10000 }, { mat: 'sio2', d: 500 }, { mat: pi, d: 10000 }];
export const PANEL_STACKS = {
  foldable: [{ mat: 'pet', d: 70000 }, { mat: 'oca', d: 25000 }, { mat: 'utg', d: 30000 }, { mat: 'oca', d: 50000 }, ...TFE, ...OLED_OPEN, ...BACKPLANE('pi')],
  foldableCPI: [{ mat: 'pet', d: 70000 }, { mat: 'oca', d: 25000 }, { mat: 'utg', d: 30000 }, { mat: 'oca', d: 50000 }, ...TFE, ...OLED_OPEN, ...BACKPLANE('cpi')],
  bar: [{ mat: 'cover', d: 550000 }, { mat: 'oca', d: 100000 }, ...TFE, ...OLED_OPEN, ...BACKPLANE('pi')],
};
/** What the camera side of an opaque pad looks like: through the substrate onto the metal light shield */
const SHIELD = (pi) => [{ mat: pi, d: 10000 }, { mat: 'sio2', d: 500 }, { mat: pi, d: 10000 }, { mat: 'sio2', d: 300 }].reverse();

/**
 * Optical summary of a UDC panel: spectral transmission of its open areas, and the reflectances the lens sees on
 * either side, for the ghost tracer. openFrac = geometric open-area fraction (from the pixel layout).
 * The pads reflect specularly only through the zero diffraction order: with random relative phase the specular
 * reflectance of the patterned back is f²·R_open + (1−f)²·R_pad; the rest is diffracted into a grid of wide angles.
 */
export function panelOptics(panel, openFrac) {
  const layers = PANEL_STACKS[panel.stack || 'foldable'];
  const sp = stackSpectra(layers);
  const pi = layers.some((l) => l.mat === 'cpi') ? 'cpi' : 'pi';
  const shield = stackSpectra(SHIELD(pi), { back: 'mo' });
  const f = openFrac;
  const Rback = new Float64Array(NL), Rfront = new Float64Array(NL);
  for (let i = 0; i < NL; i++) {
    Rback[i] = f * f * sp.Rb[i] + (1 - f) * (1 - f) * shield.Rf[i];
    Rfront[i] = sp.Rf[i]; // seen from outside, the front surfaces dominate (pads sit below the cover layers)
  }
  const thick = layers.reduce((s, l) => s + l.d, 0) * 1e-6; // mm
  return { T: sp.Tf, Rfront, Rback, thickness: thick };
}
