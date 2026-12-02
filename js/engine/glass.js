// Optical glass catalogue. Each glass is described by nd (refractive index at 587.6 nm),
// Vd (Abbe number) and optionally Sellmeier coefficients. Dispersion without Sellmeier data
// uses a 3-term Cauchy model fitted to nd/Vd (good to ~1e-4 over the visible).

// Sellmeier B1,B2,B3,C1,C2,C3 (λ in µm, C in µm²) from manufacturer data sheets.
const SELLMEIER = {
  'N-BK7': [1.03961212, 0.231792344, 1.01046945, 0.00600069867, 0.0200179144, 103.560653],
  'N-SF11': [1.73759695, 0.313747346, 1.89878101, 0.013188707, 0.0623068142, 155.23629],
  'F2': [1.34533359, 0.209073176, 0.937357162, 0.00997743871, 0.0470450767, 111.886764],
  'N-SK16': [1.34317774, 0.241144399, 0.994317969, 0.00704687339, 0.0229005, 92.7508526],
  'N-LAK9': [1.46231905, 0.344399589, 1.15508372, 0.00724270156, 0.0243353131, 85.4686868],
  'N-SF5': [1.52481889, 0.187085527, 1.42729015, 0.011254756, 0.0588995392, 129.141675],
  'FUSED-SILICA': [0.6961663, 0.4079426, 0.8974794, 0.0046791480, 0.0135120631, 97.9340025],
  'CAF2': [0.5675888, 0.4710914, 3.8484723, 0.00252643, 0.01007833, 1200.556],
};

// name: [nd, Vd, description]
export const GLASSES = {
  AIR: [1.0, Infinity, 'Air'],
  'N-BK7': [1.5168, 64.17, 'Borosilicate crown'],
  'N-K5': [1.5224, 59.48, 'Crown'],
  'N-SK16': [1.6204, 60.32, 'Dense crown'],
  'N-SK2': [1.6074, 56.65, 'Dense crown'],
  'N-SSK8': [1.6177, 49.83, 'Extra-dense crown'],
  'N-LAK9': [1.691, 54.71, 'Lanthanum crown'],
  'N-LAK22': [1.6511, 55.89, 'Lanthanum crown'],
  'N-LAF2': [1.7440, 44.85, 'Lanthanum flint'],
  'N-LASF9': [1.8503, 32.17, 'Dense lanthanum flint'],
  'N-LASF44': [1.8042, 46.5, 'Lanthanum dense flint'],
  'N-BAF10': [1.6700, 47.11, 'Barium flint'],
  'N-BAK4': [1.5688, 55.98, 'Barium crown'],
  'F2': [1.6200, 36.37, 'Flint'],
  'F5': [1.6034, 38.03, 'Flint'],
  'SF2': [1.6477, 33.85, 'Dense flint'],
  'N-SF5': [1.6727, 32.25, 'Dense flint'],
  'SF6': [1.8052, 25.43, 'Very dense flint'],
  'N-SF11': [1.7847, 25.68, 'Very dense flint'],
  'N-SF57': [1.8467, 23.78, 'Very dense flint'],
  'N-PK52A': [1.4970, 81.61, 'Phosphate crown (ED/low dispersion)'],
  'N-FK51A': [1.4866, 84.47, 'Fluor crown (ED glass)'],
  'CAF2': [1.4338, 94.99, 'Fluorite crystal'],
  'FUSED-SILICA': [1.4585, 67.82, 'Fused silica'],
  'PMMA': [1.4917, 57.44, 'Acrylic (plastic)'],
  'E48R': [1.5310, 56.04, 'Cyclo-olefin polymer (phone lens plastic)'],
  'PC': [1.5855, 29.91, 'Polycarbonate (phone lens plastic)'],
  'OKP4': [1.6070, 26.6, 'Polyester (high-index phone lens plastic)'],
  'EP-9000': [1.6700, 19.2, 'Ultra-high-index optical resin'],
  'SAPPHIRE': [1.7682, 72.2, 'Sapphire (cover window)'],
};

const cache = new Map();

/** Returns a function n(λ_nm) for a glass name or {nd, vd} object */
export function indexFn(glass) {
  if (!glass || glass === 'AIR') return () => 1.0;
  const key = typeof glass === 'string' ? glass : `${glass.nd}/${glass.vd}`;
  if (cache.has(key)) return cache.get(key);
  let fn;
  if (typeof glass === 'string' && SELLMEIER[glass]) {
    const [B1, B2, B3, C1, C2, C3] = SELLMEIER[glass];
    fn = (nm) => {
      const l2 = (nm / 1000) ** 2;
      return Math.sqrt(1 + (B1 * l2) / (l2 - C1) + (B2 * l2) / (l2 - C2) + (B3 * l2) / (l2 - C3));
    };
  } else {
    const [nd, vd] = typeof glass === 'string' ? GLASSES[glass] || [1.5168, 64.17] : [glass.nd, glass.vd];
    if (!isFinite(vd) || vd > 1e4) fn = () => nd;
    else {
      // Cauchy n = A + B/λ² (λ µm) fitted so that n(d)=nd and nF-nC = (nd-1)/Vd
      const lF = 0.4861327, lC = 0.6562725, ld = 0.5875618;
      const dn = (nd - 1) / vd;
      const B = dn / (1 / lF ** 2 - 1 / lC ** 2);
      const A = nd - B / ld ** 2;
      fn = (nm) => A + B / (nm / 1000) ** 2;
    }
  }
  cache.set(key, fn);
  return fn;
}

export function glassLabel(glass) {
  if (!glass || glass === 'AIR') return 'Air';
  if (typeof glass === 'string') return glass;
  return `n${glass.nd.toFixed(3)} V${glass.vd.toFixed(1)}`;
}

/** nd and Vd of a glass (computed from its dispersion function) */
export function ndVd(glass) {
  const n = indexFn(glass);
  const nd = n(587.56), nF = n(486.13), nC = n(656.27);
  return { nd, vd: nF - nC > 1e-9 ? (nd - 1) / (nF - nC) : Infinity };
}
