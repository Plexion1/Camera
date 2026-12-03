// Test chart on a grey wall: colour checker, Siemens star, zone plate, slanted edges, resolution bars.
import { SceneBuilder, draw, imageCard, COLORCHECKER } from './kit.js';

let chartTex = null;
export function chartTexture() {
  if (chartTex) return chartTex;
  const W = 2400, H = 1600;
  chartTex = draw(W, H, (g) => {
    g.fillStyle = 'rgb(118,118,118)'; g.fillRect(0, 0, W, H);
    g.fillStyle = 'rgb(20,20,20)'; g.fillRect(0, 0, W, 8); g.fillRect(0, H - 8, W, 8); g.fillRect(0, 0, 8, H); g.fillRect(W - 8, 0, 8, H);
    // colour checker
    const P = 140, gap = 18, ox = 60, oy = 60;
    g.fillStyle = 'rgb(25,25,25)'; g.fillRect(ox - 20, oy - 20, 6 * (P + gap) + 22, 4 * (P + gap) + 22);
    COLORCHECKER.forEach(([r, gg, b], i) => { g.fillStyle = `rgb(${r},${gg},${b})`; g.fillRect(ox + (i % 6) * (P + gap), oy + Math.floor(i / 6) * (P + gap), P, P); });
    // Siemens star
    const cx = 1500, cy = 360, R = 300, n = 72;
    g.fillStyle = 'rgb(245,245,245)'; g.beginPath(); g.arc(cx, cy, R + 12, 0, 2 * Math.PI); g.fill();
    g.fillStyle = 'rgb(15,15,15)';
    for (let i = 0; i < n; i++) { const a0 = (2 * Math.PI * i) / n, a1 = (2 * Math.PI * (i + 0.5)) / n; g.beginPath(); g.moveTo(cx, cy); g.arc(cx, cy, R, a0, a1); g.closePath(); g.fill(); }
    // slanted edges
    g.fillStyle = 'rgb(245,245,245)'; g.fillRect(1900, 80, 440, 560);
    g.save(); g.translate(2120, 360); g.rotate((5 * Math.PI) / 180); g.fillStyle = 'rgb(15,15,15)'; g.fillRect(-120, -160, 240, 320); g.restore();
    // resolution bars: groups with decreasing period
    let x = 60; const y0 = 760;
    g.fillStyle = 'rgb(245,245,245)'; g.fillRect(40, y0 - 20, 1100, 300);
    for (const p of [32, 24, 16, 12, 8, 6, 4, 3, 2]) {
      g.fillStyle = 'rgb(15,15,15)';
      for (let k = 0; k < 5; k++) g.fillRect(x + k * p * 2, y0, p, 120);
      for (let k = 0; k < 5; k++) g.fillRect(x, y0 + 140 + k * p * 2, p * 10, p);
      x += p * 10 + 24;
    }
    // grey ramp and text
    for (let i = 0; i < 1100; i++) { const v = Math.round((i / 1099) * 255); g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(40 + i, 1080, 1, 120); }
    g.fillStyle = 'rgb(245,245,245)'; g.fillRect(40, 1230, 1100, 330);
    g.fillStyle = 'rgb(15,15,15)';
    g.font = 'bold 64px sans-serif'; g.fillText('Camera Lab test chart', 70, 1310);
    g.font = '36px sans-serif'; g.fillText('The quick brown fox jumps over the lazy dog 0123456789', 70, 1380);
    g.font = '22px sans-serif'; g.fillText('Small text: sharpness, demosaic artefacts, noise and moire all show up here.', 70, 1430);
    g.font = '14px sans-serif'; g.fillText('Tiny text 14px - can your camera resolve this line of fine print? abcdefghijklmnopqrstuvwxyz', 70, 1470);
    g.font = '10px sans-serif'; g.fillText('Micro text 10px - only sharp lenses + dense sensors can read this one.', 70, 1500);
    // zone plate
    const zc = [1660, 1150], zr = 400;
    const img = g.getImageData(zc[0] - zr, zc[1] - zr, 2 * zr, 2 * zr);
    for (let j = 0; j < 2 * zr; j++) for (let i = 0; i < 2 * zr; i++) {
      const dx = i - zr, dy = j - zr, r2 = dx * dx + dy * dy;
      const o = (j * 2 * zr + i) * 4;
      if (r2 > zr * zr) continue;
      const v = 0.5 + 0.5 * Math.cos((Math.PI * r2) / (2 * zr));
      const s = Math.round(255 * Math.pow(0.04 + 0.92 * v, 1 / 2.2));
      img.data[o] = img.data[o + 1] = img.data[o + 2] = s;
    }
    g.putImageData(img, zc[0] - zr, zc[1] - zr);
  });
  return chartTex;
}

export function buildChart(p, ctx) {
  const sb = new SceneBuilder('chart', p);
  const d = (p.distance ?? 2) * 1000;
  const refl = sb.reflect(p.illum || 'D65', p.lux ?? 500);
  const wall = 0.18;
  sb.add(d + 600, { type: 'uniform', comps: { [refl[0]]: wall, [refl[1]]: wall, [refl[2]]: wall } });
  const tex = chartTexture();
  const frameW = 2 * d * ctx.hTan;
  sb.add(d, imageCard(tex, 0, 0, frameW * (p.fill ?? 0.9), refl));
  sb.focusDist = d;
  return sb.build();
}
