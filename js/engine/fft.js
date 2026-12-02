// Fast Fourier transforms on typed arrays.
// - fft1: in-place radix-2 complex FFT on Float64Array (re, im)
// - fft2c: in-place 2D complex FFT on Float32Array/Float64Array (row-major N x N)
// - rfft2 / irfft2: real <-> half-spectrum 2D FFT (stores kx = 0..N/2), half the cost and memory.
// Convention: forward uses exp(-2πi k n / N); inverse is unnormalised by default and
// irfft2 applies the 1/N² normalisation so that irfft2(rfft2(x)) == x.

const tables = new Map();

function getTables(n) {
  let t = tables.get(n);
  if (t) return t;
  const bits = Math.log2(n);
  if (!Number.isInteger(bits)) throw new Error('FFT size must be a power of two: ' + n);
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    rev[i] = r;
  }
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / n);
    sin[i] = Math.sin((2 * Math.PI * i) / n);
  }
  t = { rev, cos, sin, bits };
  tables.set(n, t);
  return t;
}

/** In-place complex FFT of length n on Float64Arrays. inverse => +i exponent, no scaling. */
export function fft1(re, im, n, inverse = false) {
  const { rev, cos, sin } = getTables(n);
  for (let i = 0; i < n; i++) {
    const j = rev[i];
    if (j > i) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  const sgn = inverse ? 1 : -1;
  // size-2 butterflies
  for (let i = 0; i < n; i += 2) {
    const ar = re[i], ai = im[i], br = re[i + 1], bi = im[i + 1];
    re[i] = ar + br; im[i] = ai + bi; re[i + 1] = ar - br; im[i + 1] = ai - bi;
  }
  for (let size = 4; size <= n; size <<= 1) {
    const half = size >> 1, step = n / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0, tw = 0; k < half; k++, tw += step) {
        const wr = cos[tw], wi = sgn * sin[tw];
        const a = start + k, b = a + half;
        const xr = re[b] * wr - im[b] * wi;
        const xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
      }
    }
  }
}

const scratch = new Map();
function getScratch(n, count) {
  const key = n * 16 + count;
  let s = scratch.get(key);
  if (!s) {
    s = [];
    for (let i = 0; i < count; i++) s.push(new Float64Array(n));
    scratch.set(key, s);
  }
  return s;
}

/** In-place 2D complex FFT on N x N row-major arrays. */
export function fft2c(re, im, N, inverse = false) {
  const [r, i_] = getScratch(N, 2);
  for (let y = 0; y < N; y++) {
    const o = y * N;
    for (let x = 0; x < N; x++) { r[x] = re[o + x]; i_[x] = im[o + x]; }
    fft1(r, i_, N, inverse);
    for (let x = 0; x < N; x++) { re[o + x] = r[x]; im[o + x] = i_[x]; }
  }
  colPass(re, im, N, N, inverse);
}

// Column FFTs over an array with `W` columns and N rows (row-major, row stride W).
// Processes blocks of columns for cache efficiency.
function colPass(re, im, W, N, inverse) {
  const B = 8;
  const bufs = getScratch(N, 2 * B);
  for (let x0 = 0; x0 < W; x0 += B) {
    const nb = Math.min(B, W - x0);
    for (let y = 0; y < N; y++) {
      const o = y * W + x0;
      for (let b = 0; b < nb; b++) { bufs[2 * b][y] = re[o + b]; bufs[2 * b + 1][y] = im[o + b]; }
    }
    for (let b = 0; b < nb; b++) fft1(bufs[2 * b], bufs[2 * b + 1], N, inverse);
    for (let y = 0; y < N; y++) {
      const o = y * W + x0;
      for (let b = 0; b < nb; b++) { re[o + b] = bufs[2 * b][y]; im[o + b] = bufs[2 * b + 1][y]; }
    }
  }
}

/**
 * Real 2D FFT. src: N*N real (row-major). Returns half spectrum {re, im, W} with W = N/2+1 columns
 * (kx = 0..N/2) and N rows (ky = 0..N-1), stored as Float32Array.
 */
export function rfft2(src, N, out) {
  const W = N / 2 + 1;
  const re = out ? out.re : new Float32Array(W * N);
  const im = out ? out.im : new Float32Array(W * N);
  const [zr, zi] = getScratch(N, 2);
  for (let y = 0; y < N; y += 2) {
    const o0 = y * N, o1 = (y + 1) * N;
    for (let x = 0; x < N; x++) { zr[x] = src[o0 + x]; zi[x] = src[o1 + x]; }
    fft1(zr, zi, N, false);
    const r0 = y * W, r1 = (y + 1) * W;
    for (let k = 0; k < W; k++) {
      const nk = (N - k) & (N - 1);
      const ar = zr[k], ai = zi[k], br = zr[nk], bi = -zi[nk]; // conj Z[N-k]
      re[r0 + k] = 0.5 * (ar + br); im[r0 + k] = 0.5 * (ai + bi);
      // Y = (Z - conj Z[-k]) / (2i) = -i/2 (Z - conjZ[-k])
      const dr = ar - br, di = ai - bi;
      re[r1 + k] = 0.5 * di; im[r1 + k] = -0.5 * dr;
    }
  }
  colPass(re, im, W, N, false);
  return { re, im, W, N };
}

/** Inverse of rfft2. Destroys the input spectrum. Writes N*N real into dst (normalised). */
export function irfft2(spec, N, dst) {
  const W = N / 2 + 1;
  const { re, im } = spec;
  colPass(re, im, W, N, true);
  const out = dst || new Float32Array(N * N);
  const [zr, zi] = getScratch(N, 2);
  const norm = 1 / (N * N);
  for (let y = 0; y < N; y += 2) {
    const r0 = y * W, r1 = (y + 1) * W;
    // Z[k] = X[k] + i Y[k], X/Y hermitian-extended
    for (let k = 0; k < W; k++) {
      const xr = re[r0 + k], xi = im[r0 + k], yr = re[r1 + k], yi = im[r1 + k];
      zr[k] = xr - yi; zi[k] = xi + yr;
      if (k > 0 && k < N / 2) {
        // X[N-k] = conj X[k], Y[N-k] = conj Y[k]
        zr[N - k] = xr + yi; zi[N - k] = -xi + yr;
      }
    }
    fft1(zr, zi, N, true);
    const o0 = y * N, o1 = (y + 1) * N;
    for (let x = 0; x < N; x++) { out[o0 + x] = zr[x] * norm; out[o1 + x] = zi[x] * norm; }
  }
  return out;
}

/** Allocate an empty half spectrum. */
export function halfSpec(N) {
  const W = N / 2 + 1;
  return { re: new Float32Array(W * N), im: new Float32Array(W * N), W, N };
}

/** acc += a * b (complex, half spectra) */
export function mulAcc(acc, a, b) {
  const n = acc.re.length;
  const ar = a.re, ai = a.im, br = b.re, bi = b.im, cr = acc.re, ci = acc.im;
  for (let i = 0; i < n; i++) {
    const xr = ar[i], xi = ai[i], yr = br[i], yi = bi[i];
    cr[i] += xr * yr - xi * yi;
    ci[i] += xr * yi + xi * yr;
  }
}

/** a *= b in place */
export function mulInPlace(a, b) {
  const n = a.re.length;
  const ar = a.re, ai = a.im, br = b.re, bi = b.im;
  for (let i = 0; i < n; i++) {
    const xr = ar[i], xi = ai[i], yr = br[i], yi = bi[i];
    ar[i] = xr * yr - xi * yi;
    ai[i] = xr * yi + xi * yr;
  }
}

/** Frequency (cycles per sample) for half-spectrum index. */
export function freqOf(i, N) { return i <= N / 2 ? i / N : (i - N) / N; }

/** Shift the origin of an N x N real image from (0,0) to centre (fftshift), in place copy. */
export function fftshiftReal(src, N, dst) {
  const out = dst || new Float32Array(N * N);
  const h = N / 2;
  for (let y = 0; y < N; y++) {
    const sy = (y + h) & (N - 1);
    for (let x = 0; x < N; x++) out[y * N + x] = src[sy * N + ((x + h) & (N - 1))];
  }
  return out;
}
