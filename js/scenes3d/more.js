// More 3D worlds: night street, desk with screens, selfie, teleprompter, mirrors, park, fairy lights.
// Everything is physical geometry, materials and calibrated light sources (lumens, candela, cd/m², lux);
// glare, ghosts, moiré, bokeh and mirror tints are left to the ray tracer and the lens model.
import { Scene3D, noiseTex, brickTex, facadeTex, woodTex, hex, rng } from './kit3d.js';
import { drawUI, drawPhoto, drawText } from '../scenes/art.js';
import { makeCanvas } from '../scenes/kit.js';
import { sample, planck } from '../engine/spectra.js';
import { BIN_LAMBDA } from '../engine/bins.js';

const R2D = 180 / Math.PI;
/** rotation [yaw, pitch, 0] whose front (-Z of a quad) faces along direction n */
const facingDir = (n) => { const l = Math.hypot(...n); const x = n[0] / l, y = n[1] / l, z = n[2] / l; return [Math.atan2(-x, -z) * R2D, Math.asin(y) * R2D, 0]; };
/** rotation that makes a quad at `from` face toward point `to` */
const facing = (from, to) => facingDir([to[0] - from[0], to[1] - from[1], to[2] - from[2]]);
/** view yaw/pitch (degrees) looking from a to b */
const lookAt = (a, b) => { const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]; const h = Math.hypot(d[0], d[2]); return [Math.atan2(d[0], d[2]) * R2D, Math.atan2(d[1], h) * R2D]; };
/** cylinder between two points */
function seg(S, p0, p1, r, mat, extra) {
  const d = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]], L = Math.hypot(...d);
  return S.cyl([(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, (p0[2] + p1[2]) / 2], r, L, mat, [Math.atan2(d[0], d[2]) * R2D, -Math.asin(d[1] / L) * R2D, 0], extra);
}
const FACE_UP = [0, 90, 0], FACE_DOWN = [0, -90, 0];
/** emissive (non-light) material: seen directly and by indirect light, too small or numerous to be sampled as lamps */
const glow = (S, spd, nits, albedo = [0.6, 0.6, 0.6]) => S.mat({ kind: 'emit', emit: S.emitBins(spd, nits), albedo });
/** per-bin values from a function of wavelength (nm) */
const binsOf = (fn) => Array.from(BIN_LAMBDA, (l) => fn(l));
const candleSpd = sample((l) => planck(l, 1900));

/** an uploaded photo (RGBA texture) drawn to fill a canvas (cover) */
function drawUpload(img) {
  return (c, w, h) => {
    if (!img) { drawPhoto(c, w, h); return; }
    const cv = makeCanvas(img.w, img.h);
    cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.data), img.w, img.h), 0, 0);
    const s = Math.max(w / img.w, h / img.h);
    c.fillStyle = '#000'; c.fillRect(0, 0, w, h);
    c.drawImage(cv, (w - img.w * s) / 2, (h - img.h * s) / 2, img.w * s, img.h * s);
  };
}
export function screenContent(kind, img) {
  return (c, w, h) => {
    if (kind === 'upload') return drawUpload(img)(c, w, h);
    if (kind === 'ui') return drawUI(c, w, h);
    if (kind === 'text') return drawText(c, w, h);
    if (kind === 'white') { c.fillStyle = '#fff'; c.fillRect(0, 0, w, h); return; }
    if (kind === 'grid') { c.fillStyle = '#000'; c.fillRect(0, 0, w, h); c.fillStyle = '#fff'; for (let x = 0; x < w; x += 2) c.fillRect(x, 0, 1, h); return; }
    drawPhoto(c, w, h);
  };
}

/** a simple mannequin bust facing -Z; (x, hy, z) is the centre of the head */
function mannequin(S, x, hy, z, opts = {}) {
  const skin = S.mat({ albedo: opts.skin || '#c48c6a', coat: { ior: 1.4, rough: 0.45 } });
  const hair = S.mat({ albedo: opts.hair || '#2a1d16', coat: { ior: 1.55, rough: 0.35 } });
  const sh = hex(opts.shirt || '#2f4a6b');
  const shirt = S.mat({ albedo: sh, albedo2: sh.map((v) => v * 0.75), pattern: { type: 'weave', pitch: 0.8, wire: 0.4 } });
  S.sphere([x, hy, z], [78, 102, 92], skin);
  S.sphere([x, hy + 26, z + 16], [84, 90, 90], hair);
  for (const s of [-1, 1]) {
    S.sphere([x + s * 31, hy + 10, z - 73], 13, S.mat({ albedo: '#e6e0d6', coat: { ior: 1.37, rough: 0.02 } }));
    S.sphere([x + s * 31, hy + 10, z - 82.5], 5.5, S.mat({ albedo: '#3b2a1e', coat: { ior: 1.37, rough: 0.0 } }));
    S.sphere([x + s * 79, hy - 2, z + 2], [12, 28, 18], skin);
  }
  S.sphere([x, hy - 12, z - 88], [13, 22, 16], skin);
  S.sphere([x, hy - 50, z - 78], [25, 7, 8], S.mat({ albedo: '#a65a52', coat: { ior: 1.4, rough: 0.25 } }));
  S.post(x, hy - 190, z + 6, 50, 110, skin);
  S.sphere([x, hy - 255, z + 18], [215, 115, 110], shirt);
  S.box([x, hy - 470, z + 18], [400, 420, 215], shirt);
}

function car(S, x, z, color, dir = 1, opts = {}) {
  const paint = S.mat({ albedo: color, coat: { ior: 1.5, rough: 0.04 } });
  const glassDark = S.mat({ albedo: '#0b0d10', coat: { ior: 1.52, rough: 0.0 } });
  const tyre = S.mat({ albedo: '#151515', coat: { ior: 1.5, rough: 0.6 } });
  S.box([x, 560, z], [1800, 640, 4400], paint);
  S.box([x, 1110, z - 150 * dir], [1600, 520, 2300], glassDark);
  S.box([x, 1385, z - 150 * dir], [1500, 40, 2100], paint);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) S.cyl([x + sx * 860, 330, z + sz * 1400], 330, 220, tyre, [90, 0, 0]);
  // lamps: front at z - 2205*dir (car points toward -Z when dir = 1)
  if (opts.headlights) for (const sx of [-1, 1]) S.lamp([x + sx * 640, 680, z - 2215 * dir], 55, { candela: 22000, spd: 'LED5000', prof: { dir: [0, -0.04, -dir], inner: 9, outer: 32, back: 0.003, cut: { deg: -0.6, soft: 0.6, leak: 0.025 } } });
  if (opts.taillights) for (const sx of [-1, 1]) S.lamp([x + sx * 700, 760, z + 2215 * dir], 40, { candela: 80, spd: 'REDLED', prof: { dir: [0, 0, dir], inner: 30, outer: 70, back: 0.05 } });
}

function tree(S, x, z, h, R, leafMat, barkMat) {
  S.post(x, 0, z, R * 0.12, h * 0.55, barkMat);
  const r = rng(Math.round(x * 7 + z));
  for (let k = 0; k < 6; k++) {
    const a = r() * Math.PI * 2, d = r() * R * 0.45;
    S.sphere([x + Math.cos(a) * d, h * (0.55 + r() * 0.3), z + Math.sin(a) * d], R * (0.45 + r() * 0.25), leafMat);
  }
}

// ------------------------------------------------------------------------------------------ scenes
export const MORE_SCENES = {
  street: {
    name: 'Night street (street lamps, wet road, neon, headlights)',
    params: {
      time: { type: 'select', label: 'Time', options: { night: 'Night', blue: 'Blue hour (just after sunset)' }, value: 'night' },
      lamps: { type: 'select', label: 'Street lamps', options: { hps: 'Sodium (orange)', led: 'LED (white)', mixed: 'Mixed' }, value: 'mixed' },
      wet: { type: 'bool', label: 'Wet road after rain', value: true },
      car: { type: 'bool', label: 'Oncoming car with headlights', value: true },
      flicker: { type: 'bool', label: 'LED lamps flicker at 100 Hz (cheap drivers)', value: false },
    },
    build(p) {
      const S = new Scene3D('street', p);
      if (p.time === 'blue') S.sky(9, 22, { spd: 'SKY', horSpd: 'D65', groundAlbedo: 0.08 });
      else S.sky(0.0015, 0.03, { spd: 'MOON', horSpd: 'HPS', groundAlbedo: 0.05 });
      // road with lane markings: texture covers 8 m × 18 m
      const roadTex = S.tex((c, w, h) => {
        const n = noiseTex(w, h, '#57544f', 26, 11, 1);
        const id = new ImageData(new Uint8ClampedArray(n.data), w, h); c.putImageData(id, 0, 0);
        c.fillStyle = '#d9d8d0';
        c.fillRect(w * 0.03, 0, w * 0.015, h); c.fillRect(w * 0.955, 0, w * 0.015, h);
        c.fillRect(w * 0.4925, 0, w * 0.015, h / 3);
      }, 256, 576);
      const road = S.mat({ albedo: [1, 1, 1], tex: roadTex, rep: [1, 170000 / 18000], ...(p.wet ? { coat: { ior: 1.33, rough: 0.035 } } : {}) });
      S.floor([0, 0, 65000], [8000, 170000], road);
      if (p.wet) {
        const pud = S.mat({ albedo: '#1d1d1f', coat: { ior: 1.33, rough: 0.002 } });
        const r = rng(4);
        for (let k = 0; k < 9; k++) S.floor([(r() - 0.5) * 6500, 2, 6000 + k * 7000 + r() * 3000], [900 + r() * 1800, 600 + r() * 2200], pud);
      }
      const walk = S.mat({ albedo: [1, 1, 1], tex: S.tex(noiseTex(256, 256, '#8a8780', 22, 5, 2)), rep: [3, 60], ...(p.wet ? { coat: { ior: 1.33, rough: 0.12 } } : {}) });
      for (const s of [-1, 1]) S.box([s * 5500, 75, 65000], [3000, 150, 170000], walk);
      // buildings: facade boxes with lit windows
      const r = rng(21);
      const walls = ['#6d665e', '#7b5d4c', '#5d6168', '#8c8172', '#4f4a46'];
      for (const s of [-1, 1]) {
        let z = -12000;
        while (z < 145000) {
          const w = 12000 + r() * 14000, h = 9000 + r() * 16000;
          const fz = facadeTex(Math.max(2, Math.round(w / 3400)), Math.max(2, Math.round(h / 3300)), Math.round(r() * 1e4), p.time === 'blue' ? 0.45 : 0.4, walls[Math.floor(r() * walls.length)]);
          const m = S.mat({ albedo: [1, 1, 1], tex: S.tex(fz.albedo), emit: S.emitBins('LED2700', 45), emitTex: S.tex(fz.emit) });
          S.box([s * (7000 + 6000), h / 2, z + w / 2], [12000, h, w - 600], m);
          z += w;
        }
      }
      S.box([0, 10000, 152000], [30000, 20000, 6000], S.mat({ albedo: [1, 1, 1], tex: S.tex(facadeTex(9, 6, 77, 0.5).albedo), emit: S.emitBins('LED4000', 40), emitTex: S.tex(facadeTex(9, 6, 77, 0.5).emit) }));
      // shop fronts (backlit interiors)
      const shop = S.tex((c, w, h) => {
        c.fillStyle = '#c9b48f'; c.fillRect(0, 0, w, h);
        c.fillStyle = '#7d5a3c'; for (let y = 0.25; y < 1; y += 0.25) c.fillRect(0, h * y, w, h * 0.03);
        const rr = rng(8); for (let k = 0; k < 80; k++) { c.fillStyle = `hsl(${rr() * 360},55%,${40 + rr() * 30}%)`; c.fillRect(rr() * w, (Math.floor(rr() * 3) * 0.25 + 0.13) * h, w * 0.03, h * 0.1); }
        c.fillStyle = '#1b1b1b'; c.fillRect(0, 0, w, h * 0.04); c.fillRect(0, 0, w * 0.02, h); c.fillRect(w * 0.98, 0, w * 0.02, h); c.fillRect(w * 0.49, 0, w * 0.02, h);
      }, 512, 256);
      for (const [s, z] of [[1, 9000], [-1, 26000], [1, 47000]]) S.quad([s * 6990, 1700, z], [5000, 2600], S.mat({ albedo: [0.05, 0.05, 0.05], emit: S.emitBins('LED4000', 260), emitTex: shop }), [s * 90, 0, 0]);
      // street lamps: candela-rated heads with cut-off optics
      const steel = S.mat({ albedo: '#3a3d40', coat: { ior: 1.5, rough: 0.4 } });
      [8000, 23000, 38000, 53000, 68000, 83000, 98000].forEach((z, i) => {
        const s = i % 2 ? 1 : -1;
        S.post(s * 4400, 150, z, 70, 7900, steel);
        S.box([s * 3650, 7950, z], [1500, 90, 140], steel);
        const led = p.lamps === 'led' || (p.lamps === 'mixed' && i % 2 === 1);
        S.box([s * 3000, 8030, z], [600, 60, 300], steel);
        if (led) S.panel([s * 3000, 7990, z], [500, 220], FACE_DOWN, { nits: 35000, spd: 'LED4000', flicker: p.flicker ? { hz: 100, duty: 0.55 } : null });
        else S.lamp([s * 3000, 7900, z], 110, { candela: 4500, spd: 'HPS', prof: { dir: [0, -1, 0], inner: 55, outer: 80, back: 0.03 } });
      });
      // neon sign on the right-hand facade at z ≈ 30 m
      const board = S.mat({ albedo: '#111214', coat: { ior: 1.5, rough: 0.3 } });
      S.box([6930, 4300, 31000], [60, 1500, 2600], board);
      const red = glow(S, 'NEON', 1600, [0.8, 0.5, 0.5]), blue = glow(S, 'BLUELED', 900, [0.5, 0.6, 0.8]);
      const ring = []; for (let k = 0; k <= 20; k++) { const a = (k / 20) * Math.PI * 2; ring.push([6880, 4300 + 520 * Math.sin(a), 31000 + 520 * Math.cos(a)]); }
      for (let k = 0; k < 20; k++) seg(S, ring[k], ring[k + 1], 9, red);
      const zig = [[-700, 3700], [-350, 4050], [0, 3700], [350, 4050], [700, 3700]].map(([dz, y]) => [6880, y + 300, 31000 + dz]);
      for (let k = 0; k < zig.length - 1; k++) seg(S, zig[k], zig[k + 1], 8, blue);
      // traffic light (red showing)
      S.post(4300, 150, 45000, 60, 3600, steel);
      S.box([4300, 3300, 45000], [320, 900, 260], S.mat({ albedo: '#16181a' }));
      S.lamp([4300, 3580, 44860], 95, { nits: 12000, spd: 'REDLED', prof: { dir: [0, -0.05, -1], inner: 12, outer: 35, back: 0 } });
      for (const y of [3300, 3020]) S.sphere([4300, y, 44890], 92, S.mat({ albedo: '#1d1a12', coat: { ior: 1.5, rough: 0.02 } }));
      // cars
      car(S, 3000, 15000, '#1f4f8f'); car(S, 3000, 21500, '#d8d8d4'); car(S, -3000, 36000, '#9b1b1b', -1);
      car(S, 1900, 30000, '#3a3a3a', -1, { taillights: true });
      if (p.car) car(S, -1900, 62000, '#5a6066', 1, { headlights: true });
      S.view('Down the street', [-5300, 1650, 0], 4, 1.5);
      S.view('Oncoming headlights', [-1300, 1400, 22000], 0, 0);
      S.view('Neon sign', [2500, 1700, 25000], ...lookAt([2500, 1700, 25000], [6900, 4300, 31000]));
      S.view('Wet road reflections', [0, 1100, 4000], 2, -4);
      S.notes.push('Lamps are rated in candela (sodium ≈ 4500 cd; low-beam headlights ≈ 22 000 cd on the road but only ≈ 550 cd above their cut-off, toward oncoming eyes and cameras): the camera has to cope with a 10 000 000 : 1 range between the lamps and the dark sidewalk.');
      return S.build();
    },
  },

  desk: {
    name: 'Desk with screens (monitor, laptop, phone, blinds) — moiré',
    upload: true,
    params: {
      time: { type: 'select', label: 'Time', options: { day: 'Daytime (window)', night: 'Evening (lamps)' }, value: 'day' },
      monitor: { type: 'select', label: 'Monitor shows', options: { photo: 'Photo', text: 'Text', ui: 'App UI', grid: 'Fine line pattern', white: 'White page', upload: 'Your photo' }, value: 'text' },
      phone: { type: 'select', label: 'Phone on the desk shows', options: { ui: 'Home screen', white: 'White', photo: 'Photo', off: 'Off' }, value: 'ui' },
      flicker: { type: 'bool', label: 'Ceiling LED flickers at 100 Hz', value: false },
    },
    build(p) {
      const S = new Scene3D('desk', p);
      const day = p.time === 'day';
      if (day) { S.sun(30, 200, 80000, 'SUN'); S.sky(4000, 8000, { sunLux: 80000, groundAlbedo: 0.2 }); } else S.sky(0.01, 0.05, { spd: 'MOON', horSpd: 'HPS' });
      const wall = S.mat({ albedo: '#e3dfd6' });
      const RW = 4000, RD = 4000, RH = 2600, zB = 2500;
      S.floor([0, 0, 500], [RW, RD], S.mat({ albedo: [1, 1, 1], tex: S.tex(woodTex(1024, 1024, '#a27650', 7)), rep: [3, 3], coat: { ior: 1.5, rough: 0.25 } }));
      S.quad([0, RH, 500], [RW, RD], S.mat({ albedo: '#f1efe9' }), FACE_DOWN);
      S.quad([-RW / 2, RH / 2, 500], [RD, RH], wall, [-90, 0, 0]);
      S.quad([RW / 2, RH / 2, 500], [RD, RH], wall, [90, 0, 0]);
      S.quad([0, RH / 2, -1500], [RW, RH], wall, [180, 0, 0]);
      // back wall with a window (x -1800..-400, y 900..2200) and horizontal blinds
      const wx0 = -1800, wx1 = -400, wy0 = 900, wy1 = 2200;
      S.box([(-RW / 2 + wx0) / 2, RH / 2, zB + 50], [wx0 + RW / 2, RH, 100], wall);
      S.box([(wx1 + RW / 2) / 2, RH / 2, zB + 50], [RW / 2 - wx1, RH, 100], wall);
      S.box([(wx0 + wx1) / 2, wy0 / 2, zB + 50], [wx1 - wx0, wy0, 100], wall);
      S.box([(wx0 + wx1) / 2, (RH + wy1) / 2, zB + 50], [wx1 - wx0, RH - wy1, 100], wall);
      S.box([(wx0 + wx1) / 2, (wy0 + wy1) / 2, zB + 60], [wx1 - wx0, wy1 - wy0, 6], S.mat({ kind: 'glass', ior: 1.52, shadowT: 0.84 }));
      S.quad([(wx0 + wx1) / 2, (wy0 + wy1) / 2, zB - 40], [wx1 - wx0, wy1 - wy0], S.mat({ albedo: '#eeede8', pattern: { type: 'lines', pitch: 25, wire: 17, angle: Math.PI / 2, see: true } }));
      // outside: building across the street
      const fz = facadeTex(10, 8, 12, day ? 0 : 0.5, '#9a8f80');
      S.box([-1000, 8000, zB + 18000], [30000, 16000, 4000], S.mat({ albedo: [1, 1, 1], tex: S.tex(fz.albedo), emit: S.emitBins('LED2700', 40), emitTex: S.tex(fz.emit) }));
      S.floor([0, -3000, zB + 10000], [40000, 20000], S.mat({ albedo: '#55534f' }));
      // desk
      const deskM = S.mat({ albedo: '#e9e6df', coat: { ior: 1.5, rough: 0.3 } });
      S.box([0, 725, 1100], [1600, 30, 800], deskM);
      for (const [x, z] of [[-760, 740], [760, 740], [-760, 1460], [760, 1460]]) S.post(x, 0, z, 18, 710, S.mat({ kind: 'metal', metal: 'aluminium', rough: 0.3 }));
      // monitor: 27" 4K LCD, RGB stripe (155 µm pixels)
      const plast = S.mat({ albedo: '#1c1d1f', coat: { ior: 1.5, rough: 0.35 } });
      S.post(0, 740, 1400, 25, 220, plast); S.box([0, 745, 1400], [260, 10, 200], plast);
      S.display([0, 1110, 1360], [0, 0, 0], { width: 597, res: [3840, 2160], tech: 'lcd', layout: 'rgb-stripe', nits: 220, r: 4, draw: screenContent(p.monitor, p._image), bezel: 6, depth: 25 });
      // laptop (left, turned toward the chair): 14" 2880×1800 LCD
      S.box([-600, 748, 1130], [320, 15, 220], S.mat({ kind: 'metal', metal: 'aluminium', rough: 0.25 }), [-18, 0, 0]);
      S.display([-640, 850, 1255], [-18, 14, 0], { width: 302, res: [2880, 1800], tech: 'lcd', layout: 'rgb-stripe', nits: 350, r: 4, draw: drawUI, bezel: 5, depth: 5, body: S.mat({ kind: 'metal', metal: 'aluminium', rough: 0.25 }) });
      // keyboard, mug
      S.box([0, 752, 960], [440, 22, 140], S.mat({ albedo: '#2a2a2c', pattern: { type: 'mesh', pitch: 19, wire: 2.5 }, albedo2: '#111', coat: { ior: 1.5, rough: 0.5 } }));
      S.cyl([470, 788, 1180], 42, 95, S.mat({ albedo: '#f3f1ec', coat: { ior: 1.5, rough: 0.04 } }), [0, 90, 0]);
      // phone lying face-up: 6.1" OLED, diamond PenTile (≈55 µm pixels)
      if (p.phone !== 'off') S.display([300, 745, 920], [18, 90, 0], { width: 71.5, res: [1179, 2556], tech: 'oled', layout: 'diamond', nits: 500, r: 2, draw: screenContent(p.phone), bezel: 2, depth: 7 });
      else S.box([300, 749, 920], [75, 7, 150], S.mat({ albedo: '#050506', coat: { ior: 1.5, rough: 0.01 } }), [18, 0, 0]);
      // office chair back: fine mesh fabric (2.2 mm pitch)
      S.quad([250, 980, 380], [460, 520], S.mat({ albedo: '#2b2c2e', pattern: { type: 'mesh', pitch: 2.2, wire: 0.55, see: true } }));
      S.box([250, 700, 380], [480, 40, 40], plast);
      for (const s of [-1, 1]) S.box([250 + s * 245, 980, 380], [30, 560, 40], plast);
      S.box([250, 1255, 380], [520, 34, 40], plast);
      // lights
      S.panel([0, RH - 5, 700], [600, 600], FACE_DOWN, { lumens: day ? 2500 : 3500, spd: 'LED4000', flicker: p.flicker ? { hz: 100, duty: 0.5 } : null });
      if (!day) { S.post(650, 740, 1350, 10, 380, plast); S.lamp([650, 1120, 1300], 25, { lumens: 400, spd: 'LED2700', prof: { dir: [-0.3, -1, -0.2], inner: 40, outer: 65, back: 0.02 } }); }
      S.view('Desk', [0, 1250, -250], 0, -14);
      S.view('Monitor close-up (moiré)', [0, 1110, 760], 0, 0, { focus: 600 });
      S.view('Phone screen (sub-pixels)', [300, 960, 880], 0, -80, { focus: 215 });
      S.view('Laptop', [-300, 1050, 500], ...lookAt([-300, 1050, 500], [-640, 850, 1255]));
      S.view('Window blinds', [-500, 1450, 900], -20, 3);
      S.view('Through the chair mesh', [250, 1000, 230], 0, 0, { focus: 1130 });
      S.notes.push('The monitor has 155 µm RGB stripes and the phone a 55 µm PenTile grid. Moiré bands appear when that grid lands near the camera\'s own pixel grid: walk closer or further (W/S) or zoom and watch them move.');
      return S.build();
    },
  },

  selfie: {
    name: 'Selfie (mannequin, lights behind — try the under-display cameras)',
    params: {
      bg: { type: 'select', label: 'Behind you', options: { ceiling: 'Ceiling downlights', window: 'Bright window', night: 'Night street lights through a window' }, value: 'ceiling' },
      ring: { type: 'bool', label: 'Ring light on your face', value: false },
    },
    build(p) {
      const S = new Scene3D('selfie', p);
      const RW = 5000, RH = 2700, z0 = -1200, z1 = 5000;
      const wall = S.mat({ albedo: '#d8d2c6' });
      S.floor([0, 0, (z0 + z1) / 2], [RW, z1 - z0], S.mat({ albedo: [1, 1, 1], tex: S.tex(woodTex(1024, 1024, '#8f6845', 4)), rep: [4, 4], coat: { ior: 1.5, rough: 0.2 } }));
      S.quad([0, RH, (z0 + z1) / 2], [RW, z1 - z0], S.mat({ albedo: '#f2f0ea' }), FACE_DOWN);
      S.quad([-RW / 2, RH / 2, (z0 + z1) / 2], [z1 - z0, RH], wall, [-90, 0, 0]);
      S.quad([RW / 2, RH / 2, (z0 + z1) / 2], [z1 - z0, RH], wall, [90, 0, 0]);
      S.quad([0, RH / 2, z0], [RW, RH], wall, [180, 0, 0]);
      const win = p.bg !== 'ceiling';
      if (win) {
        const wx0 = -1300, wx1 = 1300, wy0 = 700, wy1 = 2400;
        S.box([(-RW / 2 + wx0) / 2, RH / 2, z1 + 50], [wx0 + RW / 2, RH, 100], wall);
        S.box([(wx1 + RW / 2) / 2, RH / 2, z1 + 50], [RW / 2 - wx1, RH, 100], wall);
        S.box([0, wy0 / 2, z1 + 50], [wx1 - wx0, wy0, 100], wall);
        S.box([0, (RH + wy1) / 2, z1 + 50], [wx1 - wx0, RH - wy1, 100], wall);
        S.box([0, (wy0 + wy1) / 2, z1 + 60], [wx1 - wx0, wy1 - wy0, 6], S.mat({ kind: 'glass', ior: 1.52, shadowT: 0.84 }));
        S.box([0, (wy0 + wy1) / 2, z1 + 50], [40, wy1 - wy0, 50], S.mat({ albedo: '#f4f4f4' }));
        const night = p.bg === 'night';
        if (night) S.sky(0.002, 0.03, { spd: 'MOON', horSpd: 'HPS' }); else { S.sun(25, 170, 90000); S.sky(5000, 9000, { sunLux: 90000, groundAlbedo: 0.2 }); }
        const fz = facadeTex(12, 6, 31, night ? 0.45 : 0, '#8e8476');
        S.box([0, 9000, z1 + 30000], [60000, 18000, 4000], S.mat({ albedo: [1, 1, 1], tex: S.tex(fz.albedo), emit: S.emitBins('LED2700', 40), emitTex: S.tex(fz.emit) }));
        S.floor([0, -6000, z1 + 15000], [60000, 30000], S.mat({ albedo: '#4b4a46' }));
        if (night) for (const [x, y, z] of [[-2600, -800, z1 + 9000], [1500, -1200, z1 + 16000], [4500, -1500, z1 + 24000]]) S.lamp([x, y, z], 110, { candela: 7000, spd: 'HPS' });
      } else S.quad([0, RH / 2, z1], [RW, RH], wall);
      if (!win) S.sky(0.002, 0.02);
      if (!win || p.bg === 'night') {
        for (const x of [-1200, 1200]) for (const z of [-400, 1700, 3700]) S.panel([x, RH - 3, z], [140, 140], FACE_DOWN, { lumens: 700, spd: 'LED4000' });
      }
      // things behind: shelf with books, plant, sofa
      S.box([-1800, 1500, z1 - 200], [1000, 25, 300], S.mat({ albedo: '#6f4f35' }));
      const r = rng(5);
      for (let k = 0; k < 14; k++) S.box([-2250 + k * 65, 1512 + 110, z1 - 220], [55, 200 + r() * 60, 230], S.mat({ albedo: ['#8e2a2a', '#2a4e8e', '#d8b23a', '#2e6b3c', '#ddd8cc'][k % 5] }));
      S.box([1600, 230, z1 - 600], [1900, 460, 900], S.mat({ albedo: '#7c8b6a', albedo2: '#6c7a5c', pattern: { type: 'weave', pitch: 1.4, wire: 0.7 } }));
      S.box([1600, 650, z1 - 950], [1900, 700, 200], S.mat({ albedo: '#7c8b6a', albedo2: '#6c7a5c', pattern: { type: 'weave', pitch: 1.4, wire: 0.7 } }));
      // you
      mannequin(S, 0, 1570, 440, { shirt: '#9b3b3b' });
      if (p.ring) S.panel([0, 1700, -60], [320, 110], [180, 0, 0], { lumens: 1200, spd: 'LED5000' });
      S.view('Selfie (arm\'s length)', [0, 1590, 0], 0, -1, { focus: 360 });
      S.view('The room', [1900, 1650, -900], -28, -4);
      S.notes.push('Choose an under-display camera (Camera menu) to see the screen over the lens turn the lights behind you into halos and rainbow streaks, and the haze it puts over your face.');
      return S.build();
    },
  },

  prompter: {
    name: 'Teleprompter (beam-splitter glass in front of the lens)',
    params: {
      hood: { type: 'bool', label: 'Black hood behind the glass', value: true },
      text: { type: 'bool', label: 'Prompter screen on', value: true },
      split: { type: 'select', label: 'Glass', options: { s30: '30% beam-splitter coating', s50: '50% beam-splitter', plain: 'Plain window glass (≈4%)' }, value: 's30' },
    },
    build(p) {
      const S = new Scene3D('prompter', p);
      S.sky(0, 0);
      const RW = 8000, RH = 4000, z0 = -2000, z1 = 6000;
      const cyc = S.mat({ albedo: '#5f6266' });
      S.floor([0, 0, 2000], [RW, z1 - z0], S.mat({ albedo: '#3a3b3d', coat: { ior: 1.5, rough: 0.35 } }));
      S.quad([0, RH, 2000], [RW, z1 - z0], S.mat({ albedo: '#2a2a2c' }), FACE_DOWN);
      for (const s of [-1, 1]) S.quad([s * RW / 2, RH / 2, 2000], [z1 - z0, RH], cyc, [s * 90, 0, 0]);
      S.quad([0, RH / 2, z1], [RW, RH], S.mat({ albedo: '#55667f' }));
      S.quad([0, RH / 2, z0], [RW, RH], cyc, [180, 0, 0]);
      // presenter at a news desk
      mannequin(S, 0, 1600, 2600, { shirt: '#56677d' });
      S.box([0, 375, 2150], [1600, 750, 600], S.mat({ albedo: '#1b2a3d', coat: { ior: 1.5, rough: 0.08 } }));
      // lighting: key + fill softboxes, back light, a ceiling panel above the camera
      const key = [-1500, 2300, 1400], fill = [1600, 2000, 1300], head = [0, 1600, 2600];
      S.panel(key, [600, 900], facing(key, head), { lumens: 1800, spd: 'LED5000' });
      S.panel(fill, [600, 900], facing(fill, head), { lumens: 1100, spd: 'LED5000' });
      S.lamp([700, 3300, 3900], 60, { candela: 900, spd: 'HALOGEN', prof: { dir: [-0.5, -1.2, -1.0], inner: 15, outer: 30, back: 0 } });
      S.panel([0, RH - 5, 300], [600, 600], FACE_DOWN, { lumens: 3000, spd: 'LED4000' });
      for (const s of [-1, 1]) { const at = [s * 2600, 3600, 4300]; S.panel(at, [500, 500], facing(at, [s * 800, 1600, z1]), { lumens: 3500, spd: 'LED5000' }); }
      // teleprompter: monitor face-up under a 45° glass; the coated face points at the presenter and down
      const glassZ = 260, glassY = 1500;
      S.display([0, 1300, glassZ], [0, 90, 0], {
        width: 440, res: [1920, 1080], tech: 'lcd', layout: 'rgb-stripe', nits: p.text ? 900 : 0.0001, r: 4, bezel: 10, depth: 30,
        draw: (c, w, h) => { c.fillStyle = '#000'; c.fillRect(0, 0, w, h); c.save(); c.translate(w, 0); c.scale(-1, 1); drawText(c, w, h, { bg: '#000', fg: '#fff', size: Math.round(h / 9), text: 'Good evening. Tonight: how a sheet of glass lets you read the news while looking straight into the lens. ' }); c.restore(); },
      });
      const R = p.split === 's50' ? 0.5 : p.split === 'plain' ? undefined : 0.3;
      S.box([0, glassY, glassZ], [620, 520, 3], S.mat({ kind: 'glass', ior: 1.52, shadowT: 0.6, ...(R !== undefined ? { splitR: R, splitFace: 3 } : {}) }), [0, 45, 0]);
      const metal = S.mat({ albedo: '#202224', coat: { ior: 1.5, rough: 0.4 } });
      for (const s of [-1, 1]) S.box([s * 322, 1500, glassZ], [14, 400, 420], metal);
      if (p.hood) {
        const cloth = S.mat({ albedo: '#0b0b0c' });
        S.box([0, 1700, 60], [660, 8, 520], cloth);
        for (const s of [-1, 1]) S.box([s * 334, 1490, 60], [8, 430, 520], cloth);
        S.box([0, 1262, 60], [660, 8, 520], cloth);
        S.box([0, 1490, -205], [660, 430, 8], cloth);
      }
      S.view('Camera (through the glass)', [0, 1500, 40], 0, 0, { focus: 2510 });
      S.view('Presenter\'s view of the prompter', [0, 1610, 2380], 180, -2, { focus: 2120 });
      S.view('Prompter screen up close', [0, 1520, 1050], 180, 0, { focus: 790 });
      S.view('The rig', [1300, 1750, 1500], ...lookAt([1300, 1750, 1500], [0, 1450, 260]));
      S.notes.push('The glass is a real dielectric slab tilted 45°: its coated front reflects the screen to the presenter, and the camera looks through it. Take the hood off to see the studio ceiling reflected in the glass (a ghost over the shot).');
      return S.build();
    },
  },

  mirrors: {
    name: 'Mirrors (facing mirrors, glass-mirror tint, LED infinity mirror)',
    params: {
      type: { type: 'select', label: 'Wall mirrors', options: { glass: 'Ordinary mirror (silver behind 4 mm glass)', front: 'Front-surface mirror (bare silver)' }, value: 'glass' },
      lamp: { type: 'bool', label: 'Bulb between the mirrors', value: true },
    },
    build(p) {
      const S = new Scene3D('mirrors', p);
      S.depth = 12;
      S.sky(0, 0);
      const RW = 3000, RH = 2600, z0 = -2500, z1 = 3000;
      const wall = S.mat({ albedo: '#cfc8bb' });
      S.floor([0, 0, (z0 + z1) / 2], [RW, z1 - z0], S.mat({ albedo: [1, 1, 1], tex: S.tex(woodTex(1024, 1024, '#7d5636', 9)), rep: [2, 3], coat: { ior: 1.5, rough: 0.2 } }));
      S.quad([0, RH, (z0 + z1) / 2], [RW, z1 - z0], S.mat({ albedo: '#f2f0ea' }), FACE_DOWN);
      for (const s of [-1, 1]) S.quad([s * RW / 2, RH / 2, (z0 + z1) / 2], [z1 - z0, RH], wall, [s * 90, 0, 0]);
      S.quad([0, RH / 2, z1], [RW, RH], wall);
      S.quad([0, RH / 2, z0], [RW, RH], wall, [180, 0, 0]);
      // soda-lime float glass: weak iron absorption, strongest in the red (green edge tint)
      const sodaLime = binsOf((l) => Math.exp(-(0.0005 + 0.0028 * ((l - 530) / 250) ** 2 + 0.002 * Math.max(0, (l - 600) / 180))));
      const silver = S.mat({ kind: 'metal', metal: 'silver' });
      for (const s of [-1, 1]) {
        const x = s * (RW / 2 - 10);
        S.box([x, 1350, 0], [18, 1600, 2200], S.mat({ albedo: '#2a2622' }));
        S.quad([x - s * 10, 1350, 0], [2000, 1400], silver, [s * 90, 0, 0]);
        if (p.type === 'glass') S.box([x - s * 13, 1350, 0], [4, 1400, 2000], S.mat({ kind: 'glass', ior: 1.52, absorb: sodaLime, shadowT: 0.9 }));
      }
      // things between the mirrors
      S.box([0, 380, 0], [500, 760, 500], S.mat({ albedo: '#efece4', coat: { ior: 1.5, rough: 0.2 } }));
      S.sphere([-110, 860, -60], 100, S.mat({ albedo: '#b3171c', coat: { ior: 1.5, rough: 0.02 } }));
      S.box([120, 830, 80], [140, 140, 140], S.mat({ albedo: '#1d4f9a', coat: { ior: 1.5, rough: 0.05 } }), [30, 0, 0]);
      if (p.lamp) { S.post(0, 760, -150, 8, 600, S.mat({ kind: 'metal', metal: 'steel', rough: 0.2 })); S.lamp([0, 1400, -150], 35, { lumens: 450, spd: 'LED2700' }); }
      S.panel([0, RH - 3, -1500], [500, 500], FACE_DOWN, { lumens: 1800, spd: 'LED4000' });
      // LED infinity mirror on the back wall: full mirror + LED ring + half-silvered front (two-sided coating)
      const iz = z1 - 20, iy = 1450;
      const frameM = S.mat({ albedo: '#151515' });
      S.box([0, iy, iz - 5], [760, 760, 10], frameM);
      for (const s of [-1, 1]) { S.box([0, iy + s * 365, iz - 45], [760, 30, 80], frameM); S.box([s * 365, iy, iz - 45], [30, 760, 80], frameM); }
      S.quad([0, iy, iz - 12], [700, 700], silver);
      const leds = glow(S, 'LED5000', 12000);
      for (let k = 0; k < 40; k++) { const t = k / 40, side = Math.floor(t * 4), f = (t * 4) % 1; const q = [[-1 + 2 * f, 1], [1, 1 - 2 * f], [1 - 2 * f, -1], [-1, -1 + 2 * f]][side]; S.sphere([q[0] * 320, iy + q[1] * 320, iz - 45], 6, leds); }
      S.box([0, iy, iz - 80], [700, 700, 3], S.mat({ kind: 'glass', ior: 1.52, splitR: 0.7, splitBoth: true, splitFace: -3, shadowT: 0.3 }));
      S.view('Between the mirrors', [-950, 1350, -1600], ...lookAt([-950, 1350, -1600], [1500, 1150, 300]));
      S.view('Straight into a mirror', [-700, 1350, -700], 90, 0);
      S.view('Infinity mirror', [0, 1450, 1200], 0, 0, { focus: 1700 });
      S.notes.push('Each trip through an ordinary mirror crosses 8 mm of glass, which absorbs a little more red than green: deep reflections turn green and dim, exactly like a real mirror tunnel. The camera itself has no body here, so it is invisible in the mirrors.');
      return S.build();
    },
  },

  park: {
    name: 'Sunny park (trees, pond, chain-link fence, sun in frame)',
    params: {
      sun: { type: 'select', label: 'Sun', options: { high: 'High, behind you', low: 'Low, in front (in the frame)', golden: 'Golden hour, from the side' }, value: 'low' },
      fence: { type: 'bool', label: 'Chain-link fence', value: true },
    },
    build(p) {
      const S = new Scene3D('park', p);
      const sp = { high: [55, 170, 100000, 'SUN', [5500, 9500, 'SKY']], low: [14, 8, 70000, 'SUN', [3500, 9000, 'SKY']], golden: [5, 70, 25000, 'HALOGEN', [1500, 4500, 'D65']] }[p.sun] || [14, 8, 70000, 'SUN', [3500, 9000, 'SKY']];
      S.sun(sp[0], sp[1], sp[2], sp[3]);
      S.sky(sp[4][0], sp[4][1], { sunLux: sp[2], groundAlbedo: 0.15, spd: sp[4][2], horSpd: p.sun === 'golden' ? 'HALOGEN' : sp[4][2] });
      const grass = S.mat({ albedo: '#4f7a2e', tex: S.tex(noiseTex(256, 256, '#ffffff', 70, 3, 2)), tint: true, rep: [150, 150] });
      S.floor([0, 0, 60000], [300000, 300000], grass);
      S.floor([2500, 2, 40000], [2600, 120000], S.mat({ albedo: [1, 1, 1], tex: S.tex(noiseTex(256, 256, '#b3a58a', 50, 6, 1)), rep: [2, 90] }));
      // pond (water slab: refraction, Fresnel reflection, green-brown absorption)
      const water = binsOf((l) => Math.exp(-(0.0012 + 0.006 * Math.max(0, (l - 560) / 200) + 0.004 * Math.max(0, (480 - l) / 100))));
      S.box([-9000, -90, 30000], [12000, 200, 9000], S.mat({ kind: 'glass', ior: 1.333, absorb: water, shadowT: 0.95 }));
      const leaf = S.mat({ albedo: '#3a6a28' }), leaf2 = S.mat({ albedo: '#55792c' }), bark = S.mat({ albedo: '#5a4330' });
      const r = rng(17);
      for (let k = 0; k < 12; k++) { const x = (r() - 0.5) * 40000, z = 12000 + r() * 70000; if (Math.abs(x - 2500) < 3000 || (Math.abs(x + 9000) < 7000 && Math.abs(z - 30000) < 6000)) continue; tree(S, x, z, 7000 + r() * 6000, 2400 + r() * 1500, k % 2 ? leaf : leaf2, bark); }
      // benches
      const wood = S.mat({ albedo: '#8a5a36', coat: { ior: 1.5, rough: 0.35 } }), iron = S.mat({ albedo: '#202020', coat: { ior: 1.5, rough: 0.3 } });
      for (const z of [14000, 26000]) { S.box([4400, 450, z], [500, 40, 1800], wood); S.box([4650, 750, z], [40, 400, 1800], wood); for (const dz of [-800, 800]) S.box([4450, 225, z + dz], [450, 450, 40], iron); }
      S.sphere([500, 110, 9000], 110, S.mat({ albedo: '#c8202a', coat: { ior: 1.5, rough: 0.15 } }));
      // distant city: glass towers catch the sun
      const tower = S.mat({ albedo: '#3b4b5c', coat: { ior: 1.6, rough: 0.02 } });
      for (let k = 0; k < 6; k++) { const h = 30000 + r() * 60000, x = -60000 + k * 24000 + r() * 8000; S.box([x, h / 2, 160000 + r() * 30000], [14000, h, 14000], k % 2 ? tower : S.mat({ albedo: [1, 1, 1], tex: S.tex(facadeTex(8, 20, k + 3, 0, '#b8b0a2').albedo) })); }
      if (p.fence) {
        const zf = 3000;
        const wire = S.mat({ albedo: '#a2a5a8', coat: { ior: 1.5, rough: 0.35 }, pattern: { type: 'mesh', pitch: 50, wire: 3.5, angle: Math.PI / 4, see: true } });
        S.quad([0, 1000, zf], [12000, 2000], wire);
        const pole = S.mat({ kind: 'metal', metal: 'steel', rough: 0.35 });
        for (let x = -6000; x <= 6000; x += 2500) S.post(x, 0, zf + 30, 30, 2050, pole);
        seg(S, [-6000, 2000, zf + 30], [6000, 2000, zf + 30], 20, pole);
      }
      const [sy, spt] = [sp[1], sp[0]];
      S.view('Path through the park', [2500, 1600, -2000], 0, 2);
      S.view('Through the fence', [0, 1450, 2250], 0, 2, { focus: 30000 });
      S.view('Into the sun', [0, 1600, 500], sy, Math.min(35, Math.max(2, spt - 4)));
      S.view('Pond reflections', [-9000, 1600, 22000], 0, -12);
      S.notes.push('The sun disc is about a billion cd/m²: with it in the frame, the starburst comes from the aperture blades and the coloured flare dots from reflections between the lens elements.');
      return S.build();
    },
  },

  bokeh: {
    name: 'Fairy lights and a candle (bokeh)',
    params: {
      colors: { type: 'select', label: 'Fairy lights', options: { warm: 'Warm white', multi: 'Multicolour' }, value: 'warm' },
      candle: { type: 'bool', label: 'Candle lit', value: true },
    },
    build(p) {
      const S = new Scene3D('bokeh', p);
      S.sky(0, 0);
      const RW = 8000, RH = 3400, z0 = -1500, z1 = 6200;
      S.floor([0, 0, (z0 + z1) / 2], [RW, z1 - z0], S.mat({ albedo: [1, 1, 1], tex: S.tex(woodTex(1024, 1024, '#6b4a30', 12)), rep: [4, 4], coat: { ior: 1.5, rough: 0.25 } }));
      S.quad([0, RH, (z0 + z1) / 2], [RW, z1 - z0], S.mat({ albedo: '#2c2a28' }), FACE_DOWN);
      S.quad([0, RH / 2, z1], [RW, RH], S.mat({ albedo: [1, 1, 1], tex: S.tex(brickTex(512, 512, '#8c4430')), rep: [8, 3] }));
      for (const s of [-1, 1]) S.quad([s * RW / 2, RH / 2, (z0 + z1) / 2], [z1 - z0, RH], S.mat({ albedo: '#5b5048' }), [s * 90, 0, 0]);
      S.quad([0, RH / 2, z0], [RW, RH], S.mat({ albedo: '#5b5048' }), [180, 0, 0]);
      // table, mug, candle, book
      S.box([0, 735, 800], [900, 30, 700], S.mat({ albedo: [1, 1, 1], tex: S.tex(woodTex(512, 512, '#9c6b42', 3)), coat: { ior: 1.5, rough: 0.12 } }));
      for (const [x, z] of [[-400, 500], [400, 500], [-400, 1100], [400, 1100]]) S.post(x, 0, z, 22, 720, S.mat({ albedo: '#222' }));
      S.cyl([-80, 798, 660], 42, 96, S.mat({ albedo: '#f2efe8', coat: { ior: 1.5, rough: 0.03 } }), [0, 90, 0]);
      S.disk([-80, 840, 660], 37, S.mat({ albedo: '#2a160a', coat: { ior: 1.33, rough: 0.0 } }), FACE_UP);
      S.box([230, 762, 820], [210, 24, 150], S.mat({ albedo: '#2f4f6a' }), [12, 0, 0]);
      S.cyl([160, 790, 700], 30, 80, S.mat({ albedo: '#efe4cc', coat: { ior: 1.5, rough: 0.3 } }), [0, 90, 0]);
      if (p.candle) S.lamp([160, 846, 700], 6, { lumens: 12, spd: candleSpd });
      // fairy lights: three drooping strands across the back wall (each bulb ≈ 1 lm)
      // real light sources (sampled directly, so their light on the wall is noise-free)
      const cols = p.colors === 'multi' ? ['REDLED', 'GREENLED', 'BLUELED', 'AMBERLED'] : ['LED2700'];
      const cord = S.mat({ albedo: '#1a1a1a' });
      [[2900, 900, 5900], [2500, 700, 5500], [2700, 800, 5000]].forEach(([y0, sag, z], si) => {
        let prev = null;
        for (let k = 0; k <= 18; k++) {
          const t = k / 18, x = -3600 + 7200 * t, y = y0 - sag * 4 * t * (1 - t) - si * 120;
          const pt = [x, y, z - 250 * Math.sin(t * Math.PI)];
          S.lamp(pt, 5, { lumens: 0.6, spd: cols[(k + si) % cols.length], weight: 0 });
          if (prev) seg(S, prev, pt, 1.2, cord);
          prev = pt;
        }
      });
      // two dim wall sconces for some fill
      for (const x of [-3000, 3000]) S.lamp([x, 2000, z1 - 150], 60, { lumens: 400, spd: 'LED2700', prof: { dir: [0, 1, 0], inner: 50, outer: 90, back: 0.2 } });
      // low pendant over the table
      S.post(0, 1700, 800, 3, 1700, S.mat({ albedo: '#111' }));
      S.cyl([0, 1650, 800], [140, 140], 120, S.mat({ albedo: '#1d1d1d', coat: { ior: 1.5, rough: 0.3 } }), [0, 90, 0], { caps: false });
      S.lamp([0, 1640, 800], 30, { lumens: 350, spd: 'LED2700', prof: { dir: [0, -1, 0], inner: 35, outer: 60, back: 0.02 } });
      S.view('Mug, lights behind (focus near)', [-80, 870, 200], 0, 5, { focus: 460 });
      S.view('Lights in focus', [0, 1500, 1500], 0, 8, { focus: 4100 });
      S.view('Candle close-up', [160, 900, 380], 0, -8, { focus: 320 });
      S.notes.push('Out-of-focus lights spread into copies of the aperture. A phone\'s tiny lens keeps them small; a big sensor with a wide aperture (e.g. Full-frame + 50 mm f/1.8) makes big discs, and a heart drawn under Aperture & bokeh makes hearts.');
      return S.build();
    },
  },
};
