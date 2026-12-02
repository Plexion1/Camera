import fs from 'fs';
const spec = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'), (k, v) => v === 'Infinity' ? Infinity : v);
function sag(s, r) { r = Math.min(r, s.sd); const c = s.r && isFinite(s.r) ? 1 / s.r : 0, k = s.k || 0; let z = 0; if (c) { const q = 1 - (1 + k) * c * c * r * r; z = c * r * r / (1 + Math.sqrt(Math.max(q, 1e-9))); } if (s.asph) { let p = r ** 4; for (const a of s.asph) { z += (a || 0) * p; p *= r * r; } } return z; }
const S = spec.surfaces; let bad = 0;
for (let i = 0; i < S.length - 1; i++) {
  const h = Math.max(S[i].sd, S[i + 1].sd);
  let minGap = Infinity;
  for (let k = 0; k <= 50; k++) { const r = h * k / 50; const ri = Math.min(r, S[i].sd), rj = Math.min(r, S[i+1].sd); minGap = Math.min(minGap, S[i].t + sag(S[i + 1], rj) - sag(S[i], ri)); }
  const tag = (S[i].glass && S[i].glass !== 'AIR') ? 'glass' : 'air';
  if (minGap < 0) bad++;
  console.log(i, tag, 'ct', S[i].t.toFixed(3), 'min gap', minGap.toFixed(3), 'sd', S[i].sd);
}
console.log(bad ? 'INVALID' : 'valid');
