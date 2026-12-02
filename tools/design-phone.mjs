import { optimize, residuals, autoSemiDiameters } from '../js/engine/optimize.js';
import * as Ln from '../js/engine/lens.js';
import fs from 'fs';
const a0 = () => [0, 0, 0, 0];
let spec = { name: 'phone', surfaces: [
  { r: Infinity, t: 0.0, stop: true, sd: 1 },
  { r: 1.75, t: 0.65, glass: 'E48R', asph: a0() }, { r: 8.0, t: 0.06, asph: a0() },
  { r: 4.5, t: 0.25, glass: 'OKP4', asph: a0() }, { r: 2.0, t: 0.42, asph: a0() },
  { r: 10, t: 0.42, glass: 'E48R', asph: a0() }, { r: -15, t: 0.32, asph: a0() },
  { r: -2.5, t: 0.6, glass: 'E48R', asph: a0() }, { r: -1.0, t: 0.12, asph: a0() },
  { r: 3.0, t: 0.38, glass: 'E48R', asph: a0() }, { r: 1.2, t: 0.35, asph: a0() },
  { r: Infinity, t: 0.21, glass: 'N-BK7' }, { r: Infinity, t: 0.55 } ]};
const FIELD = +(process.argv[2] || 38);
const base = { fNumber: 2.0, fieldTan: Math.tan(FIELD * Math.PI / 180), fields: [0, 0.4, 0.7, 0.9, 1.0], fieldWeights: [1.5, 1, 1, 0.8, 0.6], targetEFL: 4.0, eflWeight: 200, minCT: 0.22, minET: 0.18, minAir: 0.03, maxTTL: 5.4, minBFL: 0.35, spotScale: 0.002, normR: 1.5, distWeight: 0.5, asphReg: 2 };
const curv = [1,2,3,4,5,6,7,8,9,10].map(s => ({ s, p: 'c' }));
const th = [1,2,3,4,5,6,7,8,9,10,12].map(s => ({ s, p: 't' }));
const asph = []; for (const s of [1,2,3,4,5,6,7,8,9,10]) for (const p of ['a4','a6','a8']) asph.push({ s, p });
let cur = spec;
// field continuation with chief-ray-only pupil first
for (const ps of [0.02, 0.1, 0.25, 0.5, 0.75, 1.0]) {
  const opts = { ...base, pupilScale: ps, spotScale: 0.002 * Math.max(ps, 0.1) };
  const res = optimize(cur, ps < 0.3 ? [...curv, ...th] : [...curv, ...th, ...asph], opts, 50);
  cur = res.spec; console.log('pupil', ps, 'merit', res.merit.toFixed(2), 'its', res.iterations);
}
asph.length = 0; for (const s of [1,2,3,4,5,6,7,8,9,10]) for (const p of ['a4','a6','a8','a10']) asph.push({ s, p });
let res = optimize(cur, [...curv, ...th, ...asph], { ...base }, 250);
cur = res.spec; console.log('final merit', res.merit.toFixed(2), res.iterations);
const fin = autoSemiDiameters(cur, base.fNumber, base.fieldTan);
const L = Ln.buildLens(fin); const p = Ln.paraxial(L);
Ln.focusBest(L, Infinity);
console.log('EFL', p.efl.toFixed(3), 'F#', p.fNumber.toFixed(2), 'TTL', L.imageZ.toFixed(3));
for (const fr of [0, 0.5, 0.7, 0.85, 1]) { const tan = fr*base.fieldTan; const g = Ln.pupilGrid(L, Ln.objectPoint(L,0,tan,Infinity,p.epZ), 550, 32, {parax:p}); console.log(fr, 'rms um', (Ln.rmsSpot(g)*1000).toFixed(2), 'pass', g.passFrac.toFixed(2), 'dist %', fr? ((g.cy/(p.efl*tan)-1)*100).toFixed(2):'-'); }
fs.writeFileSync(`tools/phone-${FIELD}.json`, JSON.stringify(fin, null, 1));
