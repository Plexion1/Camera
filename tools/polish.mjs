import { optimize, autoSemiDiameters } from '../js/engine/optimize.js';
import * as Ln from '../js/engine/lens.js';
import fs from 'fs';
const [,, file, fNum, fieldDeg, efl, out, distW, maxTTL] = process.argv;
let spec = JSON.parse(fs.readFileSync(file, 'utf8'), (k, v) => v === 'Infinity' ? Infinity : v);
const base = { fNumber: +fNum, fieldTan: Math.tan(+fieldDeg * Math.PI / 180), fields: [0, 0.4, 0.7, 0.9, 1.0], fieldWeights: [1.5, 1, 1, 0.8, 0.6], targetEFL: +efl, eflWeight: +(process.env.EFLW||200), minCT: +(process.env.MINCT||0.22), minET: +(process.env.MINET||0.18), minAir: 0.03, maxTTL: +(maxTTL||1e9), minBFL: +(process.env.MINBFL||0.35), spotScale: +(process.env.SPOT||0.002), normR: 1.5, distWeight: +(distW||0.5), asphReg: 2, cw: +(process.env.CW||3000) };
const vars = [];
spec.surfaces.forEach((s, i) => { if (!s.stop && isFinite(s.r) && s.r) vars.push({ s: i, p: 'c' }); if (s.asph) for (const p of ['a4','a6','a8','a10']) vars.push({ s: i, p }); if (i < spec.surfaces.length - 1 && !s.stop) vars.push({ s: i, p: 't' }); });
vars.push({ s: spec.surfaces.length - 1, p: 't' });
const res = optimize(spec, vars, base, 200);
console.log('merit', res.merit.toFixed(2), res.iterations);
const fin = autoSemiDiameters(res.spec, base.fNumber, base.fieldTan);
const L = Ln.buildLens(fin); const p = Ln.paraxial(L); Ln.focusBest(L, Infinity);
console.log('EFL', p.efl.toFixed(3), 'F#', p.fNumber.toFixed(2), 'TTL', L.imageZ.toFixed(3));
for (const fr of [0, 0.5, 0.7, 0.85, 1]) { const tan = fr*base.fieldTan; const g = Ln.pupilGrid(L, Ln.objectPoint(L,0,tan,Infinity,p.epZ), 550, 32, {parax:p}); console.log(fr, 'rms um', (Ln.rmsSpot(g)*1000).toFixed(2), 'pass', g.passFrac.toFixed(2), 'dist %', fr? ((g.cy/(p.efl*tan)-1)*100).toFixed(2):'-'); }
fs.writeFileSync(out, JSON.stringify(fin, null, 1));
