// Procedural artwork for scenes (drawn with Canvas 2D; colours are sRGB albedos / display content).
import { rng } from './kit.js';

/** Stylised person, head-and-shoulders, centred. */
export function drawPerson(g, w, h, opts = {}) {
  const skin = opts.skin || '#c99a7c', hair = opts.hair || '#3a271c', shirt = opts.shirt || '#2f5f8f';
  const cx = w / 2;
  // shoulders / torso
  g.fillStyle = shirt;
  g.beginPath(); g.moveTo(cx - w * 0.46, h); g.quadraticCurveTo(cx - w * 0.44, h * 0.66, cx - w * 0.16, h * 0.62); g.lineTo(cx + w * 0.16, h * 0.62);
  g.quadraticCurveTo(cx + w * 0.44, h * 0.66, cx + w * 0.46, h); g.closePath(); g.fill();
  // collar shading
  g.fillStyle = 'rgba(0,0,0,0.25)'; g.beginPath(); g.moveTo(cx - w * 0.1, h * 0.62); g.lineTo(cx, h * 0.74); g.lineTo(cx + w * 0.1, h * 0.62); g.closePath(); g.fill();
  // neck
  g.fillStyle = skin; g.fillRect(cx - w * 0.07, h * 0.48, w * 0.14, h * 0.16);
  g.fillStyle = 'rgba(0,0,0,0.18)'; g.fillRect(cx - w * 0.07, h * 0.5, w * 0.14, h * 0.05);
  // head
  const hy = h * 0.34, hr = w * 0.17;
  g.fillStyle = hair; g.beginPath(); g.ellipse(cx, hy - hr * 0.12, hr * 1.12, hr * 1.25, 0, 0, Math.PI * 2); g.fill();
  const grd = g.createRadialGradient(cx - hr * 0.3, hy - hr * 0.3, hr * 0.2, cx, hy, hr * 1.3);
  grd.addColorStop(0, lighten(skin, 18)); grd.addColorStop(1, skin);
  g.fillStyle = grd; g.beginPath(); g.ellipse(cx, hy + hr * 0.08, hr * 0.92, hr * 1.12, 0, 0, Math.PI * 2); g.fill();
  // fringe
  g.fillStyle = hair; g.beginPath(); g.ellipse(cx - hr * 0.15, hy - hr * 0.75, hr * 0.95, hr * 0.45, -0.15, 0, Math.PI * 2); g.fill();
  // eyes
  for (const s of [-1, 1]) {
    const ex = cx + s * hr * 0.38, ey = hy + hr * 0.02;
    g.fillStyle = '#f4f1ec'; g.beginPath(); g.ellipse(ex, ey, hr * 0.17, hr * 0.09, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#4a3322'; g.beginPath(); g.arc(ex, ey, hr * 0.075, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#0a0a0a'; g.beginPath(); g.arc(ex, ey, hr * 0.035, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#ffffff'; g.beginPath(); g.arc(ex + hr * 0.025, ey - hr * 0.025, hr * 0.015, 0, Math.PI * 2); g.fill();
    g.strokeStyle = hair; g.lineWidth = hr * 0.05; g.beginPath(); g.moveTo(ex - hr * 0.2, ey - hr * 0.2); g.quadraticCurveTo(ex, ey - hr * 0.3, ex + hr * 0.2, ey - hr * 0.2); g.stroke();
  }
  // nose & mouth
  g.strokeStyle = 'rgba(90,50,40,0.6)'; g.lineWidth = hr * 0.04;
  g.beginPath(); g.moveTo(cx, hy + hr * 0.1); g.lineTo(cx - hr * 0.08, hy + hr * 0.42); g.lineTo(cx + hr * 0.05, hy + hr * 0.45); g.stroke();
  g.fillStyle = '#a4545a'; g.beginPath(); g.ellipse(cx, hy + hr * 0.68, hr * 0.24, hr * 0.07, 0, 0, Math.PI * 2); g.fill();
  // fine hair strands (high-frequency detail)
  const r = rng(5);
  g.strokeStyle = lighten(hair, 25); g.lineWidth = Math.max(1, w / 900);
  for (let i = 0; i < 160; i++) {
    const a = -Math.PI * (0.15 + 0.7 * r()), rr = hr * (0.9 + 0.3 * r());
    g.beginPath(); g.moveTo(cx + Math.cos(a) * rr * 0.4, hy - hr * 0.2 + Math.sin(a) * rr * 0.4);
    g.quadraticCurveTo(cx + Math.cos(a) * rr, hy - hr * 0.1 + Math.sin(a) * rr * 1.1, cx + Math.cos(a) * rr * 1.1, hy + Math.sin(a) * rr * 0.7); g.stroke();
  }
  // knit pattern on the shirt (fine texture -> moiré tests)
  g.strokeStyle = 'rgba(255,255,255,0.12)'; g.lineWidth = Math.max(1, w / 700);
  for (let y = h * 0.66; y < h; y += w / 160) { g.beginPath(); g.moveTo(cx - w * 0.45, y); g.lineTo(cx + w * 0.45, y); g.stroke(); }
}

function lighten(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const c = (s) => Math.min(255, ((n >> s) & 255) + amt);
  return `rgb(${c(16)},${c(8)},${c(0)})`;
}

/** City block facade with windows (albedo map; windows = bright) */
export function drawBuildings(g, w, h, seed = 3) {
  const r = rng(seed);
  g.clearRect(0, 0, w, h);
  let x = 0;
  while (x < w) {
    const bw = w * (0.08 + 0.12 * r()), bh = h * (0.35 + 0.6 * r());
    const shade = 12 + 18 * r();
    g.fillStyle = `rgb(${shade},${shade},${shade + 4})`;
    g.fillRect(x, h - bh, bw, bh);
    const ww = bw / (6 + Math.floor(r() * 6)), wh = ww * 1.4;
    for (let yy = h - bh + wh; yy < h - wh; yy += wh * 1.8) for (let xx = x + ww * 0.6; xx < x + bw - ww; xx += ww * 1.7) {
      if (r() < 0.45) continue;
      const warm = r();
      g.fillStyle = warm < 0.6 ? `rgb(255,${200 + r() * 40 | 0},${120 + r() * 60 | 0})` : warm < 0.85 ? 'rgb(230,240,255)' : `rgb(${120 + r() * 80 | 0},${150 + r() * 60 | 0},255)`;
      g.fillRect(xx, yy, ww, wh);
    }
    x += bw + w * 0.005;
  }
}

/** Tree silhouette with leafy canopy (alpha = coverage) */
export function drawTree(g, w, h, seed = 9) {
  const r = rng(seed);
  g.clearRect(0, 0, w, h);
  g.strokeStyle = '#2a1d14'; g.lineCap = 'round';
  const branch = (x, y, len, ang, wd, depth) => {
    const x2 = x + Math.cos(ang) * len, y2 = y + Math.sin(ang) * len;
    g.lineWidth = wd; g.beginPath(); g.moveTo(x, y); g.lineTo(x2, y2); g.stroke();
    if (depth <= 0) {
      for (let i = 0; i < 10; i++) {
        g.fillStyle = `rgb(${30 + r() * 30 | 0},${60 + r() * 50 | 0},${20 + r() * 20 | 0})`;
        g.beginPath(); g.ellipse(x2 + (r() - 0.5) * len, y2 + (r() - 0.5) * len, len * 0.16, len * 0.08, r() * 3, 0, Math.PI * 2); g.fill();
      }
      return;
    }
    const n = 2 + (r() < 0.4 ? 1 : 0);
    for (let i = 0; i < n; i++) branch(x2, y2, len * (0.62 + 0.2 * r()), ang + (r() - 0.5) * 1.3, wd * 0.68, depth - 1);
  };
  branch(w * 0.5, h, h * 0.28, -Math.PI / 2, w * 0.045, 7);
}

/** Landscape-ish photo for display content */
export function drawPhoto(g, w, h, seed = 2) {
  const r = rng(seed);
  const sky = g.createLinearGradient(0, 0, 0, h * 0.6);
  sky.addColorStop(0, '#2b6cc4'); sky.addColorStop(1, '#bcd8f0');
  g.fillStyle = sky; g.fillRect(0, 0, w, h);
  g.fillStyle = '#fff6d8'; g.beginPath(); g.arc(w * 0.78, h * 0.2, h * 0.07, 0, Math.PI * 2); g.fill();
  for (let k = 0; k < 3; k++) {
    g.fillStyle = ['#5a6f8a', '#3e5a48', '#2d4a2a'][k];
    g.beginPath(); g.moveTo(0, h);
    for (let x = 0; x <= w; x += w / 40) g.lineTo(x, h * (0.45 + 0.12 * k) - Math.sin(x / w * (5 + k * 3) + k) * h * 0.08 - r() * h * 0.02);
    g.lineTo(w, h); g.closePath(); g.fill();
  }
  g.fillStyle = '#d23b2e'; g.fillRect(w * 0.18, h * 0.62, w * 0.12, h * 0.1);
  g.fillStyle = '#f2f2f2'; g.fillRect(w * 0.2, h * 0.64, w * 0.03, h * 0.04);
  g.fillStyle = '#e7c22c'; g.beginPath(); g.moveTo(w * 0.16, h * 0.62); g.lineTo(w * 0.24, h * 0.54); g.lineTo(w * 0.32, h * 0.62); g.closePath(); g.fill();
}

/** Text page (black on white or white on black) */
export function drawText(g, w, h, opts = {}) {
  g.fillStyle = opts.bg || '#ffffff'; g.fillRect(0, 0, w, h);
  g.fillStyle = opts.fg || '#111111';
  const size = opts.size || Math.round(h / 28);
  g.font = `${size}px sans-serif`;
  const lines = (opts.text || 'Under-display cameras look through the screen. The pixels above the lens act like a diffraction grating, so bright lights grow halos and stars. Turning the pixels off over the camera reduces the veil but the wiring still scatters light. ').split(' ');
  let line = '', y = size * 1.6;
  for (const word of [...lines, ...lines, ...lines]) {
    if (g.measureText(line + word).width > w - size * 2) { g.fillText(line, size, y); line = ''; y += size * 1.35; if (y > h - size) break; }
    line += word + ' ';
  }
}

/** Colour bars + fine patterns for display tests */
export function drawBars(g, w, h) {
  const cols = ['#ffffff', '#ffff00', '#00ffff', '#00ff00', '#ff00ff', '#ff0000', '#0000ff', '#000000'];
  cols.forEach((c, i) => { g.fillStyle = c; g.fillRect((i * w) / 8, 0, w / 8 + 1, h * 0.6); });
  for (let x = 0; x < w; x++) { const v = Math.round((x / w) * 255); g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(x, h * 0.6, 1, h * 0.15); }
  for (let x = 0; x < w; x += 2) { g.fillStyle = '#fff'; g.fillRect(x, h * 0.75, 1, h * 0.12); }
  for (let y = h * 0.87; y < h; y += 2) { g.fillStyle = '#fff'; g.fillRect(0, y, w / 2, 1); }
  g.fillStyle = '#fff'; g.font = `${Math.round(h / 12)}px sans-serif`; g.fillText('Aa 123', w * 0.55, h * 0.97);
}

/** A phone-style UI (for the screen-on content above a UDC, or on a phone in the scene) */
export function drawUI(g, w, h) {
  const grd = g.createLinearGradient(0, 0, w, h);
  grd.addColorStop(0, '#22346b'); grd.addColorStop(1, '#7a2d6b');
  g.fillStyle = grd; g.fillRect(0, 0, w, h);
  const cols = ['#ff5e57', '#ffd32a', '#0be881', '#4bcffa', '#ffffff', '#f19066', '#3c40c6', '#05c46b'];
  const s = w / 5;
  for (let i = 0; i < 16; i++) { g.fillStyle = cols[i % cols.length]; const x = s * 0.6 + (i % 4) * s * 1.05, y = h * 0.2 + Math.floor(i / 4) * s * 1.3; roundRect(g, x, y, s * 0.75, s * 0.75, s * 0.18); g.fill(); }
  g.fillStyle = '#fff'; g.font = `${Math.round(w / 6)}px sans-serif`; g.fillText('12:45', w * 0.28, h * 0.12);
}
export function roundRect(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }

/** Interior back wall with a window, picture frame and shelf (albedo) */
export function drawRoom(g, w, h) {
  g.fillStyle = '#d9d2c5'; g.fillRect(0, 0, w, h);
  g.fillStyle = '#6b4b33'; g.fillRect(0, h * 0.82, w, h * 0.18);
  g.fillStyle = '#ffffff'; g.fillRect(w * 0.08, h * 0.18, w * 0.18, h * 0.3);
  g.fillStyle = '#334e6e'; g.fillRect(w * 0.095, h * 0.195, w * 0.15, h * 0.27);
  g.fillStyle = '#8a6a4a'; g.fillRect(w * 0.62, h * 0.5, w * 0.3, h * 0.03);
  const cols = ['#b03a2e', '#2e86c1', '#28b463', '#f1c40f', '#8e44ad'];
  for (let i = 0; i < 9; i++) { g.fillStyle = cols[i % 5]; g.fillRect(w * (0.63 + i * 0.03), h * (0.38 + (i % 3) * 0.01), w * 0.022, h * (0.12 - (i % 3) * 0.01)); }
}
