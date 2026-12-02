import * as S from '../js/engine/spectra.js';
const xyz = S.toXYZ(S.ILLUMINANTS.D65.spd);
console.log('D65 xy', (xyz[0]/(xyz[0]+xyz[1]+xyz[2])).toFixed(4), (xyz[1]/(xyz[0]+xyz[1]+xyz[2])).toFixed(4), '(expect 0.3127, 0.3290)');
console.log('BASIS_TO_SRGB', S.BASIS_TO_SRGB.map(r=>r.map(v=>v.toFixed(3))));
console.log('white basis -> sRGB', S.mat3mul(S.BASIS_TO_SRGB,[1,1,1]).map(v=>v.toFixed(3)));
for (const k of Object.keys(S.ILLUMINANTS)) { const x = S.toXYZ(S.ILLUMINANTS[k].spd); const s=x[0]+x[1]+x[2]; console.log(k, (x[0]/s).toFixed(3),(x[1]/s).toFixed(3)); }
const r = S.reflectanceFromSRGB8(175,54,60); console.log('red refl', Array.from(r).filter((_,i)=>i%4==0).map(v=>v.toFixed(2)).join(' '));
