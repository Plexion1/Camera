// Drawings for the analysis panels: lens cross-section with traced rays, spectral sensitivities, PSF, MTF,
// iris thumbnails and the luminance map. All canvases are drawn at device pixel size.
import { mediaIndices, _step, aimRay, findChief, objectPoint } from '../engine/lens.js';
import { makeIris } from '../engine/aperture.js';
import { LAMBDA, wavelengthColor } from '../engine/spectra.js';
import { CHANNEL_COLORS } from '../engine/sensor.js';
import { GLASSES } from '../engine/glass.js';

export function fitCanvas(cv, cssH) {
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const w = Math.max(10, cv.clientWidth), h = cssH || Math.max(10, cv.clientHeight);
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  return { g, w, h };
}
// resolve a CSS custom property to a canvas-usable colour (light-dark() only resolves on a real `color`)
let probe = null;
const css = (name) => {
  if (!probe) { probe = document.createElement('span'); probe.style.display = 'none'; document.body.append(probe); }
  probe.style.color = `var(${name}, #888)`;
  return getComputedStyle(probe).color || '#888';
};

function sag(s, r) {
  const c = s.r && isFinite(s.r) ? 1 / s.r : 0, k = s.k || 0;
  let z = 0;
  if (c) { const q = 1 - (1 + k) * c * c * r * r; z = (c * r * r) / (1 + Math.sqrt(Math.max(q, 1e-9))); }
  if (s.asph) { let p = r ** 4; for (const a of s.asph) { z += (a || 0) * p; p *= r * r; } }
  return z;
}

/** Lens cross-section: elements (glass tinted by index), stop, sensor, and ray fans for three field angles */
export function drawLens(cv, cam, sel = -1) {
  const { g, w, h } = fitCanvas(cv);
  const L = cam.L, S = cam.spec.surfaces, n = L.n;
  const zMin = L.z[0] - 0.08 * (L.imageZ - L.z[0]) - 1, zMax = L.imageZ + 0.04 * (L.imageZ - L.z[0]) + 0.5;
  const yMax = Math.max(...Array.from(L.sd), cam.body.h / 2 * 1.15, L.stopR * 1.3);
  const sc = Math.min((w - 20) / (zMax - zMin), (h - 20) / (2 * yMax));
  const X = (z) => 10 + (z - zMin) * sc, Y = (y) => h / 2 - y * sc;
  const ink = css('--ink'), mute = css('--mute');
  // axis
  g.strokeStyle = mute; g.lineWidth = 1; g.setLineDash([4, 4]);
  g.beginPath(); g.moveTo(0, h / 2); g.lineTo(w, h / 2); g.stroke(); g.setLineDash([]);
  // glass bodies
  for (let i = 0; i < n - 1; i++) {
    const gl = S[i].glass || 'AIR';
    if (gl === 'AIR' || S[i].ideal) continue;
    const sd = Math.min(L.sd[i], L.sd[i + 1]) * 1.0;
    const nd = (GLASSES[gl] || [1.5])[0];
    const a = Math.min(0.55, 0.12 + (nd - 1.4) * 0.9);
    g.fillStyle = S[i].protector ? `rgba(150,200,230,${a})` : `rgba(120,170,220,${a})`;
    g.strokeStyle = i === sel || i + 1 === sel ? css('--accent') : ink;
    g.lineWidth = i === sel || i + 1 === sel ? 2 : 1;
    g.beginPath();
    for (let k = 0; k <= 40; k++) { const y = -sd + (2 * sd * k) / 40; g.lineTo(X(L.z[i] + sag(S[i], y)), Y(y)); }
    for (let k = 40; k >= 0; k--) { const y = -sd + (2 * sd * k) / 40; g.lineTo(X(L.z[i + 1] + sag(S[i + 1], y)), Y(y)); }
    g.closePath(); g.fill(); g.stroke();
  }
  // ideal (thin) lenses and stop
  for (let i = 0; i < n; i++) {
    if (S[i].ideal && !(S[i].f > 1e9)) {
      g.strokeStyle = ink; g.lineWidth = 2;
      const y0 = L.sd[i];
      g.beginPath(); g.moveTo(X(L.z[i]), Y(y0)); g.lineTo(X(L.z[i]), Y(-y0)); g.stroke();
      for (const s of [1, -1]) { g.beginPath(); g.moveTo(X(L.z[i]) - 5, Y(s * y0) + s * 5); g.lineTo(X(L.z[i]), Y(s * y0)); g.lineTo(X(L.z[i]) + 5, Y(s * y0) + s * 5); g.stroke(); }
    }
    if (i === L.stop) {
      g.strokeStyle = css('--accent'); g.lineWidth = 3;
      const r = L.stopR, out = Math.max(r * 1.35, r + 1.5);
      g.beginPath(); g.moveTo(X(L.z[i]), Y(r)); g.lineTo(X(L.z[i]), Y(out)); g.moveTo(X(L.z[i]), Y(-r)); g.lineTo(X(L.z[i]), Y(-out)); g.stroke();
    }
  }
  // sensor
  g.fillStyle = ink; g.fillRect(X(L.imageZ) - 1.5, Y(cam.body.h / 2), 3, cam.body.h * sc);
  // rays
  const nIdx = mediaIndices(L, 550);
  const R = new Float64Array(6);
  const fields = [0, 0.7, 1].map((f) => (f * cam.body.h) / 2 / cam.k);
  const cols = ['#3d9df5', '#2fbf71', '#e8533a'];
  fields.forEach((ty, fi) => {
    const obj = objectPoint(L, 0, ty, cam.focusDist, cam.p.epZ);
    let ch;
    try { ch = findChief(L, obj, nIdx, cam.p.epZ); } catch { ch = [0, 0]; }
    g.strokeStyle = cols[fi]; g.lineWidth = 1; g.globalAlpha = 0.85;
    for (let k = -3; k <= 3; k++) {
      aimRay(R, obj, ch[0], ch[1] + (k / 3) * cam.p.epR * 0.98, cam.p.epZ);
      if (!obj.inf || true) {
        // start the drawing a little in front of the first surface
        const z0 = L.z[0] - 0.06 * (L.imageZ - L.z[0]) - 0.5;
        const t = (z0 - R[2]) / R[5]; R[0] += t * R[3]; R[1] += t * R[4]; R[2] = z0;
      }
      g.beginPath(); g.moveTo(X(R[2]), Y(R[1]));
      let ok = true;
      for (let i = 0; i < n; i++) {
        if (!_step(L, i, R, nIdx)) { ok = false; break; }
        g.lineTo(X(R[2]), Y(R[1]));
        if (Math.abs(R[1]) > L.sd[i] * 1.001 || (i === L.stop && Math.abs(R[1]) > L.stopR * 1.001)) { ok = false; break; }
      }
      if (ok && R[5] > 0) { const t = (L.imageZ - R[2]) / R[5]; g.lineTo(X(L.imageZ), Y(R[1] + t * R[4])); }
      g.stroke();
    }
    g.globalAlpha = 1;
  });
  return { X, Y, sc };
}

/** Spectral sensitivity of each channel (incl. lens/IR-cut/UDC transmission), normalised to the peak */
export function drawSpectra(cv, cam, hoverX = null) {
  const { g, w, h } = fitCanvas(cv);
  const pad = { l: 34, r: 8, t: 8, b: 22 };
  const curves = cam.channels.map((ch) => Float64Array.from(LAMBDA, (_, i) => ch.S[i] * cam.trans[i]));
  const mx = Math.max(...curves.map((c) => Math.max(...c)), 1e-9);
  const X = (l) => pad.l + ((l - 380) / 400) * (w - pad.l - pad.r), Y = (v) => h - pad.b - v * (h - pad.t - pad.b);
  // wavelength strip
  for (let l = 380; l < 780; l += 2) { g.fillStyle = `rgb(${wavelengthColor(l).join(",")})`; g.fillRect(X(l), h - pad.b + 3, X(l + 2) - X(l) + 0.5, 5); }
  g.strokeStyle = css('--grid'); g.lineWidth = 1; g.fillStyle = css('--mute'); g.font = '11px "Barlow Semi Condensed", system-ui';
  for (let v = 0; v <= 1; v += 0.25) { g.beginPath(); g.moveTo(pad.l, Y(v)); g.lineTo(w - pad.r, Y(v)); g.stroke(); g.fillText(`${Math.round(v * 100)}%`, 2, Y(v) + 4); }
  for (const l of [400, 500, 600, 700]) g.fillText(`${l}`, X(l) - 10, h - 2);
  cam.channels.forEach((ch, c) => {
    g.strokeStyle = CHANNEL_COLORS[ch.name] || '#ccc'; g.lineWidth = 2;
    g.beginPath(); curves[c].forEach((v, i) => g.lineTo(X(LAMBDA[i]), Y(v / mx))); g.stroke();
  });
  if (hoverX != null) {
    const l = Math.round((380 + ((hoverX - pad.l) / (w - pad.l - pad.r)) * 400) / 10) * 10;
    if (l >= 380 && l <= 780) {
      const i = (l - 380) / 10;
      g.strokeStyle = css('--mute'); g.beginPath(); g.moveTo(X(l), pad.t); g.lineTo(X(l), h - pad.b); g.stroke();
      return `${l} nm: ` + cam.channels.map((ch, c) => `${ch.name} ${Math.round((curves[c][i] / mx) * 100)}%`).join(' · ');
    }
  }
  return null;
}

/** PSF (log intensity) */
export function drawPSF(cv, img, n) {
  const { g, w, h } = fitCanvas(cv);
  let mx = 0; for (const v of img) mx = Math.max(mx, v);
  const id = new ImageData(n, n);
  for (let i = 0; i < n * n; i++) {
    const v = Math.max(0, Math.min(1, (Math.log10(Math.max(img[i] / mx, 1e-6)) + 5) / 5));
    const a = Math.pow(v, 1.4);
    id.data[i * 4] = 255 * Math.min(1, a * 1.25); id.data[i * 4 + 1] = 255 * Math.min(1, a * 1.05); id.data[i * 4 + 2] = 255 * a * 0.85; id.data[i * 4 + 3] = 255;
  }
  const tmp = document.createElement('canvas'); tmp.width = n; tmp.height = n; tmp.getContext('2d').putImageData(id, 0, 0);
  const s = Math.min(w, h);
  g.imageSmoothingEnabled = false;
  g.drawImage(tmp, (w - s) / 2, (h - s) / 2, s, s);
}

/** MTF from the PSF's line-spread function (horizontal), up to the sensor's Nyquist and beyond */
export function mtfFromPSF(img, n, qmm) {
  const lsf = new Float64Array(n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) lsf[i] += img[j * n + i];
  let s = 0; for (const v of lsf) s += v;
  const out = [];
  for (let k = 0; k <= n / 2; k++) {
    let re = 0, im = 0;
    for (let i = 0; i < n; i++) { const a = (-2 * Math.PI * k * i) / n; re += lsf[i] * Math.cos(a); im += lsf[i] * Math.sin(a); }
    out.push([k / (n * qmm), Math.hypot(re, im) / s]);
  }
  return out;
}
export function drawMTF(cv, mtf, nyq, hoverX = null) {
  const { g, w, h } = fitCanvas(cv);
  const pad = { l: 34, r: 8, t: 8, b: 22 };
  const fMax = Math.min(mtf[mtf.length - 1][0], nyq * 1.5);
  const X = (f) => pad.l + (f / fMax) * (w - pad.l - pad.r), Y = (v) => h - pad.b - v * (h - pad.t - pad.b);
  g.strokeStyle = css('--grid'); g.fillStyle = css('--mute'); g.lineWidth = 1; g.font = '11px "Barlow Semi Condensed", system-ui';
  for (let v = 0; v <= 1; v += 0.25) { g.beginPath(); g.moveTo(pad.l, Y(v)); g.lineTo(w - pad.r, Y(v)); g.stroke(); g.fillText(`${Math.round(v * 100)}%`, 2, Y(v) + 4); }
  const step = fMax > 300 ? 100 : fMax > 120 ? 50 : 20;
  for (let f = step; f < fMax; f += step) if (X(f) < w - pad.r - 84) g.fillText(`${f}`, X(f) - 8, h - 6);
  g.textAlign = 'right'; g.fillText('line pairs/mm', w - pad.r, h - 6); g.textAlign = 'left';
  // Nyquist marker
  g.strokeStyle = css('--accent'); g.setLineDash([3, 3]); g.beginPath(); g.moveTo(X(nyq), pad.t); g.lineTo(X(nyq), h - pad.b); g.stroke(); g.setLineDash([]);
  g.fillStyle = css('--accent'); g.fillText('sensor limit', Math.min(w - 70, X(nyq) + 4), pad.t + 10);
  g.strokeStyle = css('--ink'); g.lineWidth = 2; g.beginPath();
  for (const [f, v] of mtf) { if (f > fMax) break; g.lineTo(X(f), Y(v)); }
  g.stroke();
  if (hoverX != null) {
    const f = ((hoverX - pad.l) / (w - pad.l - pad.r)) * fMax;
    if (f >= 0 && f <= fMax) {
      let best = mtf[0]; for (const p of mtf) if (Math.abs(p[0] - f) < Math.abs(best[0] - f)) best = p;
      g.strokeStyle = css('--mute'); g.lineWidth = 1; g.beginPath(); g.moveTo(X(best[0]), pad.t); g.lineTo(X(best[0]), h - pad.b); g.stroke();
      return `${best[0].toFixed(0)} line pairs/mm: contrast ${Math.round(best[1] * 100)}%`;
    }
  }
  return null;
}

/** Small picture of an aperture shape */
export function drawIris(cv, iris, size = 56) {
  cv.width = size * 2; cv.height = size * 2;
  const g = cv.getContext('2d');
  const id = g.createImageData(size * 2, size * 2);
  const fn = makeIris(iris);
  const fg = [235, 235, 230];
  for (let j = 0; j < size * 2; j++) for (let i = 0; i < size * 2; i++) {
    const u = ((i + 0.5) / (size * 2)) * 2.6 - 1.3, v = 1.3 - ((j + 0.5) / (size * 2)) * 2.6;
    const o = (j * size * 2 + i) * 4;
    const on = fn(u, v);
    id.data[o] = on ? fg[0] : 22; id.data[o + 1] = on ? fg[1] : 23; id.data[o + 2] = on ? fg[2] : 26; id.data[o + 3] = 255;
  }
  g.putImageData(id, 0, 0);
}

/** Luminance map (log scale, one-hue sequential ramp) as RGBA; returns { data, ticks } */
export function luminanceMap(Y, w, h) {
  let lo = Infinity, hi = -Infinity;
  const L = new Float32Array(Y.length);
  for (let i = 0; i < Y.length; i++) { L[i] = Math.log10(Math.max(1e-4, Y[i])); }
  const s = Float32Array.from(L).sort();
  lo = Math.floor(s[Math.floor(s.length * 0.01)]); hi = Math.ceil(s[Math.floor(s.length * 0.999)]);
  if (hi - lo < 2) hi = lo + 2;
  const out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < Y.length; i++) {
    const t = Math.max(0, Math.min(1, (L[i] - lo) / (hi - lo)));
    const c = ramp(t);
    out[i * 4] = c[0]; out[i * 4 + 1] = c[1]; out[i * 4 + 2] = c[2]; out[i * 4 + 3] = 255;
  }
  return { data: out, lo, hi };
}
/** one-hue (amber) sequential ramp, dark -> light */
export function ramp(t) {
  const a = [18, 14, 10], b = [150, 70, 10], c = [255, 196, 90], d = [255, 250, 235];
  const mix = (p, q, f) => p.map((v, i) => v + (q[i] - v) * f);
  return t < 0.4 ? mix(a, b, t / 0.4) : t < 0.8 ? mix(b, c, (t - 0.4) / 0.4) : mix(c, d, (t - 0.8) / 0.2);
}

// ------------------------------------------------------------------------------------------ chart measurements
const ROLE = { s1: '--s1', s2: '--s2' };
/**
 * MTF curves from slanted edges. series: [{ name, f: [cycles/pixel], mtf: [...], role: 's1'|'s2' }].
 * x axis in cycles per pixel to 1.0 with the Nyquist frequency (0.5) marked. Returns hover text.
 */
export function drawEdgeMTF(cv, series, hoverX = null) {
  const { g, w, h } = fitCanvas(cv);
  const pad = { l: 34, r: 8, t: 8, b: 22 };
  const fMax = 1, vMax = Math.max(1.05, Math.min(1.6, Math.max(1, ...series.flatMap((s) => s.mtf.filter((_, i) => s.f[i] <= fMax))) * 1.05));
  const X = (f) => pad.l + (f / fMax) * (w - pad.l - pad.r), Y = (v) => h - pad.b - (v / vMax) * (h - pad.t - pad.b);
  g.strokeStyle = css('--grid'); g.fillStyle = css('--mute'); g.lineWidth = 1; g.font = '11px "Barlow Semi Condensed", system-ui';
  for (let v = 0; v <= vMax + 1e-9; v += 0.25) { g.beginPath(); g.moveTo(pad.l, Y(v)); g.lineTo(w - pad.r, Y(v)); g.stroke(); g.fillText(`${Math.round(v * 100)}%`, 2, Y(v) + 4); }
  for (const f of [0.25, 0.75]) g.fillText(f.toFixed(2), X(f) - 10, h - 6);
  g.textAlign = 'right'; g.fillText('cycles per pixel', w - pad.r, h - 6); g.textAlign = 'left';
  g.strokeStyle = css('--accent'); g.setLineDash([3, 3]); g.beginPath(); g.moveTo(X(0.5), pad.t); g.lineTo(X(0.5), h - pad.b); g.stroke(); g.setLineDash([]);
  g.fillStyle = css('--accent'); g.fillText('Nyquist', X(0.5) + 4, pad.t + 10);
  // 50% reference
  g.strokeStyle = css('--mute'); g.setLineDash([1, 3]); g.beginPath(); g.moveTo(pad.l, Y(0.5)); g.lineTo(w - pad.r, Y(0.5)); g.stroke(); g.setLineDash([]);
  for (const s of series) {
    g.strokeStyle = css(ROLE[s.role] || '--ink'); g.lineWidth = 2; g.lineJoin = 'round'; g.beginPath();
    s.f.forEach((f, i) => { if (f <= fMax) g.lineTo(X(f), Y(s.mtf[i])); });
    g.stroke();
  }
  if (hoverX == null || !series.length) return null;
  const f = ((hoverX - pad.l) / (w - pad.l - pad.r)) * fMax;
  if (f < 0 || f > fMax) return null;
  g.strokeStyle = css('--mute'); g.lineWidth = 1; g.beginPath(); g.moveTo(X(f), pad.t); g.lineTo(X(f), h - pad.b); g.stroke();
  const parts = series.map((s) => {
    let k = 0; for (let i = 0; i < s.f.length; i++) if (Math.abs(s.f[i] - f) < Math.abs(s.f[k] - f)) k = i;
    g.fillStyle = css(ROLE[s.role] || '--ink'); g.strokeStyle = css('--panel'); g.lineWidth = 2;
    g.beginPath(); g.arc(X(s.f[k]), Y(s.mtf[k]), 4, 0, 7); g.fill(); g.stroke();
    return `${s.name} ${Math.round(s.mtf[k] * 100)}%`;
  });
  return `${f.toFixed(2)} cycles/pixel: ${parts.join(' · ')}`;
}
/** ColorChecker comparison: each patch split diagonally, true colour top-left, the photo's colour bottom-right */
export function drawPatchCompare(cv, patches, refCss, measCss, hover = null) {
  const { g, w, h } = fitCanvas(cv);
  const cols = 6, rows = 4, gap = 3;
  const cw = (w - gap * (cols - 1)) / cols, ch = (h - gap * (rows - 1)) / rows;
  let hit = null;
  patches.forEach((p, i) => {
    const x = (i % cols) * (cw + gap), y = Math.floor(i / cols) * (ch + gap);
    if (!p) { g.fillStyle = css('--grid'); g.fillRect(x, y, cw, ch); return; }
    g.fillStyle = refCss[i]; g.beginPath(); g.moveTo(x, y); g.lineTo(x + cw, y); g.lineTo(x, y + ch); g.closePath(); g.fill();
    g.fillStyle = measCss[i]; g.beginPath(); g.moveTo(x + cw, y); g.lineTo(x + cw, y + ch); g.lineTo(x, y + ch); g.closePath(); g.fill();
    g.font = '600 11px "Barlow Semi Condensed", system-ui'; g.textAlign = 'right';
    const light = p.meas[0] > 60;
    g.fillStyle = light ? '#111' : '#fff';
    g.fillText(p.dE.toFixed(1), x + cw - 4, y + ch - 5);
    if (hover && hover[0] >= x && hover[0] < x + cw && hover[1] >= y && hover[1] < y + ch) {
      hit = p; g.strokeStyle = css('--ink'); g.lineWidth = 2; g.strokeRect(x + 1, y + 1, cw - 2, ch - 2);
    }
  });
  g.textAlign = 'left';
  return hit ? `${hit.name}: ΔE ${hit.dE.toFixed(1)} (colour only ${hit.dC.toFixed(1)}) · true L*a*b* ${hit.ref.map((v) => v.toFixed(0)).join(' / ')} · photo ${hit.meas.map((v) => v.toFixed(0)).join(' / ')}` : null;
}
/** tone response: photo lightness against true lightness for the grey scale, with the 1:1 line */
export function drawTone(cv, greys, hoverX = null) {
  const { g, w, h } = fitCanvas(cv);
  const pad = { l: 34, r: 8, t: 8, b: 22 };
  const X = (v) => pad.l + (v / 100) * (w - pad.l - pad.r), Y = (v) => h - pad.b - (v / 100) * (h - pad.t - pad.b);
  g.strokeStyle = css('--grid'); g.fillStyle = css('--mute'); g.lineWidth = 1; g.font = '11px "Barlow Semi Condensed", system-ui';
  for (let v = 0; v <= 100; v += 25) { g.beginPath(); g.moveTo(pad.l, Y(v)); g.lineTo(w - pad.r, Y(v)); g.stroke(); g.fillText(String(v), 6, Y(v) + 4); if (v && v < 100) g.fillText(String(v), X(v) - 6, h - 6); }
  g.textAlign = 'right'; g.fillText('true lightness L*', w - pad.r, h - 6); g.textAlign = 'left';
  g.strokeStyle = css('--mute'); g.setLineDash([3, 3]); g.beginPath(); g.moveTo(X(0), Y(0)); g.lineTo(X(100), Y(100)); g.stroke(); g.setLineDash([]);
  const pts = greys.filter(Boolean);
  g.strokeStyle = css('--s1'); g.lineWidth = 2; g.beginPath();
  pts.forEach((p) => g.lineTo(X(p.Lref), Y(p.Lmeas))); g.stroke();
  let best = null;
  for (const p of pts) {
    g.fillStyle = css('--s1'); g.strokeStyle = css('--panel'); g.lineWidth = 2;
    g.beginPath(); g.arc(X(p.Lref), Y(p.Lmeas), 4, 0, 7); g.fill(); g.stroke();
    if (hoverX != null && (!best || Math.abs(X(p.Lref) - hoverX) < Math.abs(X(best.Lref) - hoverX))) best = p;
  }
  if (!best) return null;
  return `Grey step ${best.i + 1} (reflects ${(best.R * 100).toFixed(best.R < 0.1 ? 1 : 0)}%): true L* ${best.Lref.toFixed(0)}, photo L* ${best.Lmeas.toFixed(0)}, signal-to-noise ${isFinite(best.snr) ? `${(20 * Math.log10(best.snr)).toFixed(0)} dB` : '∞'}`;
}
