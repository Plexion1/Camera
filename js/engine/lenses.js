// Lens library: preset designs, scaling, lens protector (cover glass) and pinhole "lenses".
import { cloneSpec, buildLens, paraxial } from './lens.js';
import phone5p from './data/phone5p.js';
import dg50 from './data/dg50.js';

const fix = (s) => cloneSpec({ ...s, surfaces: s.surfaces.map((x) => ({ ...x, r: x.r === null ? Infinity : x.r })) });

export const LENS_DESIGNS = {
  phone5p: { name: 'Phone 5-element plastic aspheric (f/2, 76°)', spec: fix(phone5p), fNumber: 2.0, halfField: 38, note: 'Designed in this app with its optimiser: 5 aspheric plastic elements (E48R / OKP4), front stop.' },
  dg50: { name: 'Double-Gauss "fifty" (f/1.8, ±23°)', spec: fix(dg50), fNumber: 1.8, halfField: 23, note: 'Classic 6-element Double-Gauss textbook prescription (N-SK2 / N-SK16 / F5).' },
  cooke: {
    name: 'Cooke triplet (f/4)', fNumber: 4, halfField: 20, note: 'H. Dennis Taylor 1893 layout: crown / flint / crown.',
    spec: fix({ name: 'Cooke triplet', surfaces: [
      { r: 22.01359, t: 3.25896, glass: 'N-SK16', sd: 7.6 }, { r: -435.7604, t: 6.00755, sd: 7.4 },
      { r: -22.21328, t: 0.99997, glass: 'F2', sd: 5.4 }, { r: 20.29192, t: 2.4, sd: 5.2 }, { r: Infinity, t: 2.35, stop: true, sd: 4.9 },
      { r: 79.6836, t: 2.95208, glass: 'N-SK16', sd: 6.4 }, { r: -18.39533, t: 42.20778, sd: 6.7 }] }),
  },
  achromat: {
    name: 'Cemented achromat doublet (f/4)', fNumber: 4, halfField: 8, note: 'Thorlabs AC254-100-A prescription (N-BK7 / N-SF5).',
    spec: fix({ name: 'Achromat 100 mm', surfaces: [{ r: 62.75, t: 4.0, glass: 'N-BK7', sd: 12.7, stop: true }, { r: -45.71, t: 2.5, glass: 'N-SF5', sd: 12.7 }, { r: -128.23, t: 97, sd: 12.7 }] }),
  },
  singlet: {
    name: 'Simple plano-convex singlet (f/5)', fNumber: 5, halfField: 10, note: 'A single N-BK7 element: strong spherical and chromatic aberration.',
    spec: fix({ name: 'Singlet', surfaces: [{ r: Infinity, t: 3, stop: true, sd: 8 }, { r: 51.68, t: 4, glass: 'N-BK7', sd: 10 }, { r: Infinity, t: 97.3, sd: 10 }] }),
  },
  ideal: {
    name: 'Perfect (aberration-free) lens', fNumber: 2, halfField: 40, note: 'A mathematically perfect thin lens: only diffraction and defocus.',
    spec: fix({ name: 'Ideal lens', surfaces: [{ r: Infinity, t: 50, stop: true, ideal: true, f: 50, sd: 25 }] }),
  },
};

/** Scale a lens design uniformly (all lengths x s). Even-asphere coefficient of ρ^p scales by s^(1-p). */
export function scaleSpec(spec, s) {
  const out = cloneSpec(spec);
  for (const surf of out.surfaces) {
    if (surf.r && isFinite(surf.r)) surf.r *= s;
    surf.t *= s; surf.sd *= s;
    if (surf.f) surf.f *= s;
    if (surf.asph) surf.asph = surf.asph.map((a, i) => a * Math.pow(s, 1 - (4 + 2 * i)));
  }
  return out;
}

/** Scale a design to a target effective focal length (mm). */
export function specForFocal(designId, efl) {
  const d = LENS_DESIGNS[designId];
  const L = buildLens(d.spec);
  const p = paraxial(L);
  return scaleSpec(d.spec, efl / p.efl);
}

export const PROTECTORS = {
  none: { name: 'No protector' },
  tempered: { name: 'Tempered glass, uncoated (typical)', glass: 'N-K5', coat: 'none', thickness: 0.33 },
  tempered_ar: { name: 'Tempered glass, AR coated', glass: 'N-K5', coat: 'multi', thickness: 0.33 },
  sapphire: { name: 'Sapphire lens cover, uncoated', glass: 'SAPPHIRE', coat: 'none', thickness: 0.3 },
  sapphire_ar: { name: 'Sapphire lens cover, AR coated', glass: 'SAPPHIRE', coat: 'single', thickness: 0.3 },
  plastic: { name: 'Plastic film (PET), uncoated', glass: 'OKP4', coat: 'none', thickness: 0.15 },
  filter: { name: 'Screw-in UV/clear filter, multi-coated', glass: 'N-BK7', coat: 'multi', thickness: 2 },
  filter_cheap: { name: 'Cheap screw-in filter, uncoated', glass: 'N-BK7', coat: 'none', thickness: 2 },
};

/**
 * Prepend a flat protector / filter plate in front of the lens.
 * prot = { type, gap (mm air gap to the first lens vertex), thickness?, tilt? }
 * Returns { spec, offset } where offset = number of surfaces prepended.
 */
export function withProtector(spec, prot) {
  const P = PROTECTORS[prot?.type];
  if (!P || !P.glass) return { spec, offset: 0 };
  const out = cloneSpec(spec);
  const sd0 = Math.max(...out.surfaces.slice(0, 3).map((s) => s.sd || 1)) * 2.2 + 0.5;
  const th = prot.thickness || P.thickness;
  out.surfaces.unshift(
    { r: Infinity, t: th, glass: P.glass, sd: sd0, coat: P.coat, protector: true },
    { r: Infinity, t: Math.max(0.02, prot.gap ?? 0.3), glass: 'AIR', sd: sd0, coat: P.coat, protector: true },
  );
  out.name = `${spec.name} + ${P.name}`;
  return { spec: out, offset: 2 };
}

/**
 * Put an under-display panel in front of the lens: a plate of the panel's thickness whose two faces carry the
 * stack's own reflectance spectra (front: seen from outside; back: what the lens sees, incl. the patterned pads),
 * then an air gap. Marked `protector` (not editable, drawn as a cover) and `panel` (its transmission is the stack's).
 */
export function withPanel(spec, optics, gap = 0.4) {
  if (!optics) return { spec, offset: 0 };
  const out = cloneSpec(spec);
  const sd0 = Math.max(...out.surfaces.slice(0, 3).map((s) => s.sd || 1)) * 2.2 + 0.5;
  out.surfaces.unshift(
    { r: Infinity, t: optics.thickness, glass: 'N-BK7', sd: sd0, coat: { table: Array.from(optics.Rfront) }, protector: true, panel: true },
    { r: Infinity, t: gap, glass: 'AIR', sd: sd0, coat: { table: Array.from(optics.Rback) }, protector: true, panel: true },
  );
  out.name = `${spec.name} under a display`;
  return { spec: out, offset: 2 };
}

/** A pinhole "lens": an aperture of diameter D (mm) at distance f (mm) from the sensor. */
export function pinholeSpec(D, f) {
  return { name: `Pinhole ${D.toFixed(2)} mm @ ${f} mm`, surfaces: [{ r: Infinity, t: f, stop: true, ideal: true, f: 1e12, sd: D / 2, coat: 'none' }] };
}

/** Optimal pinhole diameter (Rayleigh): d = 1.9 sqrt(f λ) */
export const optimalPinhole = (f, lambdaNm = 550) => 1.9 * Math.sqrt(f * lambdaNm * 1e-6);
