// Dump lens surface profiles + traced ray paths as JSON for plotting
import * as Ln from '../js/engine/lens.js';
import fs from 'fs';
const [,, file, fNum, fieldDeg, out] = process.argv;
const spec = JSON.parse(fs.readFileSync(file, 'utf8'), (k, v) => v === 'Infinity' ? Infinity : v);
const L = Ln.buildLens(spec); Ln.setFNumber(L, +fNum); const p = Ln.paraxial(L); Ln.focusBest(L, Infinity);
const surfs = spec.surfaces.map((s, i) => {
  const pts = []; const sd = L.sd[i];
  for (let k = -20; k <= 20; k++) { const y = sd * k / 20; const R = new Float64Array([0, y, L.z[i] - 5, 0, 0, 1]); Ln._step(L, i, R, Ln.mediaIndices(L, 550)); pts.push([R[2], y]); }
  return { pts, glass: s.glass || 'AIR', stop: !!s.stop };
});
const rays = [];
for (const [fr, col] of [[0, 'b'], [0.7, 'g'], [1, 'r']]) {
  const tan = fr * Math.tan(+fieldDeg * Math.PI / 180);
  const obj = Ln.objectPoint(L, 0, tan, Infinity, p.epZ);
  const nIdx = Ln.mediaIndices(L, 550);
  const ch = Ln.findChief(L, obj, nIdx, p.epZ);
  for (const a of [-0.95, -0.5, 0, 0.5, 0.95]) {
    const R = new Float64Array(6); Ln.aimRay(R, obj, 0, ch[1] + a * p.epR, p.epZ);
    const path = [[R[2] < -10 ? -Math.max(10, L.imageZ * 0.15) : R[2], R[1] + (R[2] < -10 ? (-Math.max(10, L.imageZ*0.15) - R[2]) * R[4] / R[5] : 0)]];
    let ok = true;
    for (let i = 0; i < L.n && ok; i++) { ok = Ln._step(L, i, R, nIdx); if (ok) { if (Math.abs(R[1]) > L.sd[i] * 1.001) { ok = false; break; } path.push([R[2], R[1]]); } }
    if (ok) { const t = (L.imageZ - R[2]) / R[5]; path.push([L.imageZ, R[1] + t * R[4]]); rays.push({ path, col }); }
  }
}
fs.writeFileSync(out, JSON.stringify({ surfs, rays, imageZ: L.imageZ, efl: p.efl, f: +fNum, name: spec.name }));
