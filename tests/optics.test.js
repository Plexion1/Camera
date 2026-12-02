import { diffractionPattern, accumulateDiffraction } from '../js/engine/optics.js';
import { UDC_PANELS } from '../js/engine/aperture.js';
const N = 512;
// Circle: epR = 1 mm, fw = 10 mm => N# = 5 ; Airy zero radius = 1.22*λ*N = 3.355 µm
let D = diffractionPattern({ M: 512, epR: 1, iris: { shape: 'circle' } });
let out = new Float32Array(N * N);
let r = accumulateDiffraction(D, 550, 10, 0.00025, N, 1, out);
console.log('kept energy', r.kept.toFixed(4), 'trans', D.trans.toFixed(3));
// radial profile along x
let prof = []; for (let i = 0; i < 30; i++) prof.push(out[i]);
let minI = 1; for (let i = 5; i < 25; i++) if (prof[i] < prof[i-1] && prof[i] <= prof[i+1]) { minI = i; break; }
console.log('first min at', (minI * 0.25).toFixed(2), 'um (expect 3.36)');
// encircled energy within Airy radius ~ 0.838
let ee = 0; for (let y = -20; y <= 20; y++) for (let x = -20; x <= 20; x++) if (Math.hypot(x, y) * 0.25 <= 3.355) ee += out[((y + N) % N) * N + ((x + N) % N)];
console.log('EE in Airy disk', ee.toFixed(3), '(expect ~0.84)');
// UDC: fold5 pitch 70 µm, epR = 0.95 mm (phone), fw = 3.43 mm; first order at λ f/Λ = 0.55e-3*3.43/0.070 = 26.95 µm
D = diffractionPattern({ M: 1024, epR: 0.95, iris: { shape: 'circle' }, udc: UDC_PANELS.fold5 });
out = new Float32Array(N * N);
r = accumulateDiffraction(D, 550, 3.43, 0.001, N, 1, out);
console.log('UDC trans', D.trans.toFixed(3), 'kept', r.kept.toFixed(3));
let peaks = []; for (let x = 15; x < 40; x++) peaks.push([x, out[x]]);
peaks.sort((a, b) => b[1] - a[1]); console.log('brightest pixel 15..40 µm along x at', peaks[0][0], 'um (expect ~27)', 'ratio to centre', (peaks[0][1] / out[0]).toExponential(2));
