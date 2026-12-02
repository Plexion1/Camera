import { fft1, fft2c, rfft2, irfft2 } from '../js/engine/fft.js';
// 1D check vs naive DFT
const n = 16, re = new Float64Array(n), im = new Float64Array(n);
for (let i = 0; i < n; i++) { re[i] = Math.sin(i * 0.7) + i * 0.1; im[i] = Math.cos(i * 1.3); }
const r0 = Float64Array.from(re), i0 = Float64Array.from(im);
fft1(re, im, n);
let err = 0;
for (let k = 0; k < n; k++) { let sr = 0, si = 0; for (let t = 0; t < n; t++) { const a = -2*Math.PI*k*t/n; sr += r0[t]*Math.cos(a) - i0[t]*Math.sin(a); si += r0[t]*Math.sin(a) + i0[t]*Math.cos(a); } err = Math.max(err, Math.abs(sr-re[k]), Math.abs(si-im[k])); }
console.log('fft1 max err', err);
// rfft2 vs fft2c
const N = 64; const src = new Float32Array(N*N); for (let i=0;i<N*N;i++) src[i]=Math.random();
const sp = rfft2(src, N);
const R = new Float64Array(N*N), I = new Float64Array(N*N); for (let i=0;i<N*N;i++) R[i]=src[i];
fft2c(R, I, N);
let e2 = 0; for (let y=0;y<N;y++) for (let x=0;x<=N/2;x++) { e2 = Math.max(e2, Math.abs(R[y*N+x]-sp.re[y*sp.W+x]), Math.abs(I[y*N+x]-sp.im[y*sp.W+x])); }
console.log('rfft2 vs fft2c max err', e2);
const back = irfft2(sp, N);
let e3 = 0; for (let i=0;i<N*N;i++) e3 = Math.max(e3, Math.abs(back[i]-src[i]));
console.log('roundtrip err', e3);
// bench
for (const NN of [512, 1024, 2048]) {
  const s = new Float32Array(NN*NN); for (let i=0;i<s.length;i++) s[i]=Math.random();
  let t = performance.now(); const spec = rfft2(s, NN); const t1 = performance.now()-t;
  t = performance.now(); irfft2(spec, NN); const t2 = performance.now()-t;
  const cr = new Float32Array(NN*NN), ci = new Float32Array(NN*NN); cr.set(s);
  t = performance.now(); fft2c(cr, ci, NN); const t3 = performance.now()-t;
  console.log(NN, 'rfft2', t1.toFixed(1), 'ms irfft2', t2.toFixed(1), 'ms fft2c', t3.toFixed(1), 'ms');
}
