// More 3D worlds: night street, desk with screens, selfie, teleprompter, mirrors, park, fairy lights.
// Everything is physical geometry, materials and calibrated light sources (lumens, candela, cd/m², lux);
// glare, ghosts, moiré, bokeh and mirror tints are left to the ray tracer and the lens model.
import { Scene3D, noiseTex, brickTex, facadeTex, woodTex, hex, rng } from './kit3d.js';
import { SPEC, addTree, addBush, addHedge, addHouse, addPerson, sprayCards, natureMats, grassTex, patchTex, gravelTex, plasterTex, pavingTex, fbm, pixTex, facadeTex2 } from './nature.js';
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

/** a head-and-shoulders figure facing -Z; (x, hy, z) is the centre of the head */
function mannequin(S, x, hy, z, opts = {}) { addPerson(S, x, hy, z, opts); }

function car(S, x, z, color, dir = 1, opts = {}) {
  // a hatchback/saloon: lower body, sloping bonnet, glass cabin with pillars and roof, wheels with alloy rims
  const paint = S.mat({ albedo: color, coat: { ior: 1.5, rough: 0.03 } });
  const glassDark = S.mat({ albedo: '#090b0d', coat: { ior: 1.52, rough: 0.0 } });
  const tyre = S.mat({ albedo: '#141414', coat: { ior: 1.5, rough: 0.7 } });
  const trim = S.mat({ albedo: '#1a1b1c', coat: { ior: 1.5, rough: 0.45 } });
  const alloy = S.mat({ kind: 'metal', metal: 'aluminium', rough: 0.25 });
  const zf = z - 2200 * dir, zr = z + 2200 * dir; // front, rear
  S.box([x, 560, z], [1800, 520, 4400], paint);                                     // lower body (sills to waist)
  S.box([x, 845, z - 1450 * dir], [1760, 70, 1500], paint, [0, -4 * dir, 0]);       // bonnet, sloping to the nose
  S.box([x, 850, z + 1650 * dir], [1760, 80, 900], paint);                          // boot lid
  S.box([x, 1070, z + 50 * dir], [1600, 420, 2250], glassDark);                     // greenhouse (glass)
  S.box([x, 1300, z + 120 * dir], [1520, 50, 1800], paint);                         // roof
  for (const sx of [-1, 1]) {
    S.box([x + sx * 790, 1070, z - 1020 * dir], [30, 440, 120], paint, [0, 30 * dir, 0]); // A-pillar
    S.box([x + sx * 790, 1070, z + 100 * dir], [30, 440, 110], paint);                    // B-pillar
    S.box([x + sx * 790, 1070, z + 1120 * dir], [30, 440, 200], paint, [0, -28 * dir, 0]); // C-pillar
    S.box([x + sx * 940, 930, z - 900 * dir], [90, 70, 160], paint);                  // mirror
  }
  for (const sz of [-1, 1]) {
    S.box([x, 420, z + sz * 2220], [1820, 200, 110], trim);                           // bumpers
    S.quad([x, 430, z + sz * 2280], [520, 115], S.mat({ albedo: '#e8e6dc' }), sz * dir < 0 ? null : [180, 0, 0]); // plate
  }
  for (const sx of [-1, 1]) {
    S.box([x + sx * 640, 720, zf - 20 * dir], [380, 110, 40], S.mat({ albedo: '#c9ccd0', coat: { ior: 1.5, rough: 0.0 } })); // headlamp lens
    S.box([x + sx * 700, 760, zr + 20 * dir], [300, 120, 40], S.mat({ albedo: '#5a0a0a', coat: { ior: 1.5, rough: 0.02 } }));  // tail lamp lens
    for (const sz of [-1, 1]) {
      const wz = z + sz * 1350;
      S.cyl([x + sx * 830, 330, wz], 330, 210, tyre, [90, 0, 0]);
      S.disk([x + sx * 937, 330, wz], 210, alloy, [sx * 90, 0, 0]);
      S.box([x + sx * 860, 600, wz], [140, 80, 900], trim);                           // arch lip
    }
  }
  // lamps: front at z − 2215·dir (car points toward −Z when dir = 1)
  if (opts.headlights) for (const sx of [-1, 1]) S.lamp([x + sx * 640, 720, zf - 45 * dir], 55, { candela: 22000, spd: 'LED5000', prof: { dir: [0, -0.04, -dir], inner: 9, outer: 32, back: 0.003, cut: { deg: -0.6, soft: 0.6, leak: 0.025 } } });
  if (opts.taillights) for (const sx of [-1, 1]) S.lamp([x + sx * 700, 760, zr + 45 * dir], 40, { candela: 80, spd: 'REDLED', prof: { dir: [0, 0, dir], inner: 30, outer: 70, back: 0.05 } });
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
      // road: asphalt (aggregate, patches, cracks) with lane markings; tyres polish/darken the wheel tracks
      const af = fbm(256, 11, [[4, 1], [16, 0.5], [64, 0.35]]), ar = rng(12);
      const roadTex = S.tex((c, w, h) => {
        const base = pixTex(w, h, (x, y) => { const v = 0.075 * (0.8 + 0.35 * af[(y % 256) * 256 + (x % 256)]) * (0.75 + 0.5 * ar()); return [v, v, v * 1.02]; });
        c.putImageData(new ImageData(new Uint8ClampedArray(base.data), w, h), 0, 0);
        c.fillStyle = 'rgba(28,28,28,0.5)'; for (let k = 0; k < 4; k++) c.fillRect(ar() * w * 0.8, ar() * h, 30 + ar() * 60, 40 + ar() * 120);
        c.strokeStyle = 'rgba(10,10,10,0.7)'; c.lineWidth = 1; for (let k = 0; k < 6; k++) { let x = ar() * w, y = ar() * h; c.beginPath(); c.moveTo(x, y); for (let q = 0; q < 10; q++) { x += (ar() - 0.5) * 20; y += ar() * 30; c.lineTo(x, y); } c.stroke(); }
        c.fillStyle = '#c9c7bd';
        c.fillRect(w * 0.03, 0, w * 0.015, h); c.fillRect(w * 0.955, 0, w * 0.015, h);
        c.fillRect(w * 0.4925, 0, w * 0.015, h / 3);
      }, 512, 1152);
      const tracks = S.tex(pixTex(64, 4, (x) => { const u = x / 64, lane = (v) => Math.exp(-0.5 * ((u - v) / 0.035) ** 2); const k = 1 - 0.22 * (lane(0.16) + lane(0.36) + lane(0.64) + lane(0.84)); return [k, k, k]; }));
      const road = S.mat({ albedo: [1, 1, 1], tex: roadTex, rep: [1, 170000 / 18000], tex2: tracks, rep2: [1, 1], ...(p.wet ? { coat: { ior: 1.33, rough: 0.035 } } : { coat: { ior: 1.5, rough: 0.6 } }) });
      S.floor([0, 0, 65000], [8000, 170000], road);
      if (p.wet) {
        const pud = S.mat({ albedo: '#1d1d1f', coat: { ior: 1.33, rough: 0.002 } });
        const r = rng(4);
        for (let k = 0; k < 9; k++) S.floor([(r() - 0.5) * 6500, 2, 6000 + k * 7000 + r() * 3000], [900 + r() * 1800, 600 + r() * 2200], pud);
      }
      const walk = S.mat({ albedo: [1, 1, 1], tex: S.tex(pavingTex(7, 4)), tint: true, reflectance: SPEC.concrete, rep: [3000 / 1200, 170000 / 1200], tex2: S.tex(patchTex(14, { lo: 0.7, warm: 0 })), rep2: [1, 20], ...(p.wet ? { coat: { ior: 1.33, rough: 0.12 } } : {}) });
      const kerb = S.mat({ albedo: [1, 1, 1], tex: S.tex(plasterTex(15, 0.25)), tint: true, reflectance: SPEC.stone, rep: [1, 400], ...(p.wet ? { coat: { ior: 1.33, rough: 0.1 } } : {}) });
      for (const s of [-1, 1]) { S.box([s * 5600, 75, 65000], [2800, 150, 170000], walk); S.box([s * 4100, 75, 65000], [200, 150, 170000], kerb); }
      // buildings: framed windows (some lit, some with curtains), floor ledges and a cornice
      const r = rng(21);
      const walls = ['#6d665e', '#7b5d4c', '#5d6168', '#8c8172', '#4f4a46', '#9a8a74'];
      for (const s of [-1, 1]) {
        let z = -12000;
        while (z < 145000) {
          const w = 12000 + r() * 14000, h = 9000 + r() * 16000;
          const cols = Math.max(2, Math.round(w / 3400)), rows = Math.max(2, Math.round(h / 3300)), fl = h / rows;
          const fz = facadeTex2(cols, rows, Math.round(r() * 1e4), p.time === 'blue' ? 0.45 : 0.4, walls[Math.floor(r() * walls.length)]);
          const m = S.mat({ albedo: [1, 1, 1], tex: S.tex(fz.albedo), emit: S.emitBins('LED2700', 45), emitTex: S.tex(fz.emit) });
          const fx = s * 7000;
          S.box([s * (7000 + 6000), h / 2, z + w / 2], [12000, h, w - 600], m);
          const ledge = S.mat({ albedo: '#a59c8c' });
          for (let k = 1; k < rows; k++) S.box([fx - s * 50, k * fl, z + w / 2], [100, 120, w - 600], ledge);
          S.box([fx - s * 180, h - 200, z + w / 2], [360, 400, w - 400], ledge);
          z += w;
        }
      }
      S.box([0, 10000, 152000], [30000, 20000, 6000], S.mat({ albedo: [1, 1, 1], tex: S.tex(facadeTex(9, 6, 77, 0.5).albedo), emit: S.emitBins('LED4000', 40), emitTex: S.tex(facadeTex(9, 6, 77, 0.5).emit) }));
      // street trees in pits along the kerb, between the lamps
      for (const [s, zt] of [[1, 15000], [-1, 31000], [1, 46000], [-1, 61000], [1, 76000], [-1, 91000]]) {
        addTree(S, s * 4800, zt, { h: 7000, R: 2200, y0: 150, seed: Math.round(zt / 100), cards: 110, card: 900 });
        S.box([s * 4800, 152, zt], [1200, 4, 1200], S.mat({ albedo: '#202020', pattern: { type: 'mesh', pitch: 40, wire: 8 }, albedo2: '#3a3836' }));
      }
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
      const wall = S.mat({ albedo: [1, 1, 1], tex: S.tex(plasterTex(21, 0.05)), tint: true, reflectance: (l) => SPEC.whitePaint(l) * (0.92 - 0.06 * Math.max(0, (560 - l) / 160)), rep: [4, 3] });
      const RW = 4000, RD = 4000, RH = 2600, zB = 2500;
      S.floor([0, 0, 500], [RW, RD], S.mat({ albedo: [1, 1, 1], tex: S.tex(woodTex(1024, 1024, '#a27650', 7)), rep: [3, 3], coat: { ior: 1.5, rough: 0.25 } }));
      S.quad([0, RH, 500], [RW, RD], S.mat({ albedo: '#f1efe9' }), FACE_DOWN);
      S.quad([-RW / 2, RH / 2, 500], [RD, RH], wall, [-90, 0, 0]);
      S.quad([RW / 2, RH / 2, 500], [RD, RH], wall, [90, 0, 0]);
      S.quad([0, RH / 2, -1500], [RW, RH], wall, [180, 0, 0]);
      // back wall with a window (x -1800..-400, y 900..2200) and horizontal blinds
      const wx0 = -1800, wx1 = -400, wy0 = 900, wy1 = 2200;
      S.portal([(wx0 + wx1) / 2, (wy0 + wy1) / 2, zB], [(wx1 - wx0) / 2, 0, 0], [0, (wy1 - wy0) / 2, 0], [0, 0, -1]);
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
      // desk things: a potted plant, books, a pen pot, a notebook and pen, a framed print on the wall
      S.cyl([-680, 800, 1380], [70, 70], 120, S.mat({ albedo: '#e8e4dc', coat: { ior: 1.5, rough: 0.15 } }), [0, 90, 0]);
      S.disk([-680, 859, 1380], 66, S.mat({ reflectance: (l) => SPEC.soil(l) * 0.5 }), FACE_UP);
      sprayCards(S, [-680, 990, 1380], [170, 150, 170], 26, 190, natureMats(S).sprays, rng(9), 0.2);
      const bookC = ['#7a1f1f', '#1f3d5c', '#d4c9a8', '#2f5a3a'];
      bookC.forEach((c, i) => S.box([620, 752 + i * 30 + 15, 1420], [240 - i * 12, 28, 170 - i * 8], S.mat({ albedo: c, coat: { ior: 1.5, rough: 0.4 } }), [i * 7 - 10, 0, 0]));
      S.cyl([700, 800, 1230], [38, 38], 110, S.mat({ kind: 'metal', metal: 'aluminium', rough: 0.35 }), [0, 90, 0], { caps: false });
      for (let k = 0; k < 5; k++) seg(S, [700 + (k - 2) * 10, 760, 1230 + (k % 2) * 12], [700 + (k - 2) * 22, 900 + k * 6, 1225 + (k % 3) * 15], 4, S.mat({ albedo: ['#1d3f8f', '#111', '#b51e1e', '#e0b21c', '#111'][k], coat: { ior: 1.5, rough: 0.2 } }));
      S.box([-200, 744, 900], [210, 8, 297], S.mat({ albedo: '#f4f1ea', pattern: { type: 'lines', pitch: 8, wire: 0.5 }, albedo2: '#a8b8d0' }), [12, 0, 0]);
      seg(S, [-160, 752, 830], [-110, 752, 980], 4, S.mat({ albedo: '#202020', coat: { ior: 1.5, rough: 0.1 } }));
      S.box([1000, 1500, zB - 8], [700, 520, 16], S.mat({ albedo: '#1b1b1b' }));
      S.quad([1000, 1500, zB - 17], [640, 460], S.mat({ albedo: [1, 1, 1], tex: S.tex((c, w, h) => drawPhoto(c, w, h, 7), 640, 460), coat: { ior: 1.5, rough: 0.05 } }));
      // office chair back: fine mesh fabric (2.2 mm pitch)
      S.quad([250, 980, 380], [460, 520], S.mat({ albedo: '#2b2c2e', pattern: { type: 'mesh', pitch: 2.2, wire: 0.55, see: true } }));
      S.box([250, 700, 380], [480, 40, 40], plast);
      for (const s of [-1, 1]) S.box([250 + s * 245, 980, 380], [30, 560, 40], plast);
      S.box([250, 1255, 380], [520, 34, 40], plast);
      // lights
      S.panel([0, RH - 5, 700], [600, 600], FACE_DOWN, { lumens: day ? 2500 : 3500, spd: 'LED4000', flicker: p.flicker ? { hz: 100, duty: 0.5 } : null });
      if (!day) { S.post(650, 740, 1350, 10, 380, plast); S.lamp([650, 1120, 1300], 25, { lumens: 400, spd: 'LED2700', prof: { dir: [-0.3, -1, -0.2], inner: 40, outer: 65, back: 0.02 } }); }
      S.view('Desk', [-650, 1350, -150], 22, -16, { focus: 1450 });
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
      clouds: { type: 'select', label: 'Clouds', options: { none: 'Clear sky', few: 'A few clouds', some: 'Scattered clouds', many: 'Mostly cloudy' }, value: 'some' },
      fence: { type: 'bool', label: 'Chain-link fence', value: true },
    },
    build(p) {
      const S = new Scene3D('park', p);
      const sp = { high: [55, 170, 100000, 'SUN', [5500, 9500, 'SKY']], low: [14, 8, 70000, 'SUN', [3500, 9000, 'SKY']], golden: [5, 70, 25000, 'HALOGEN', [1500, 4500, 'D65']] }[p.sun] || [14, 8, 70000, 'SUN', [3500, 9000, 'SKY']];
      S.sun(sp[0], sp[1], sp[2], sp[3]);
      const cover = { none: 0, few: 0.12, some: 0.3, many: 0.6 }[p.clouds] ?? 0.3;
      S.sky(sp[4][0], sp[4][1], { sunLux: sp[2], groundAlbedo: 0.15, spd: sp[4][2], horSpd: p.sun === 'golden' ? 'HALOGEN' : sp[4][2], clouds: cover ? { cover, seed: 5, height: 1.5e6 } : null });
      // lawn: blades (0.6 m tile) × large patches (30 m tile) × the spectral reflectance of grass
      const lawnTex = S.tex(grassTex(2)), lawnPatch = S.tex(patchTex(3, { lo: 0.62, warm: 0.35 }));
      const lawn = (x0, x1, z0, z1) => S.floor([(x0 + x1) / 2, 0, (z0 + z1) / 2], [x1 - x0, z1 - z0], S.mat({ albedo: [1, 1, 1], tex: lawnTex, tint: true, reflectance: SPEC.grass, rep: [(x1 - x0) / 600, (z1 - z0) / 600], tex2: lawnPatch, rep2: [(x1 - x0) / 30000, (z1 - z0) / 30000] }));
      // the pond is a hole in the lawn (x −15…−3 m, z 25.5…34.5 m)
      const PX0 = -15000, PX1 = -3000, PZ0 = 25500, PZ1 = 34500;
      lawn(-150000, PX0, -90000, 210000); lawn(PX1, 150000, -90000, 210000); lawn(PX0, PX1, -90000, PZ0); lawn(PX0, PX1, PZ1, 210000);
      // gravel path with soil edges
      S.floor([2500, 3, 40000], [2600, 120000], S.mat({ albedo: [1, 1, 1], tex: S.tex(gravelTex(5)), tint: true, reflectance: SPEC.gravel, rep: [2600 / 700, 120000 / 700], tex2: S.tex(patchTex(8, { lo: 0.8, warm: 0 })), rep2: [1, 12] }));
      for (const s of [-1, 1]) S.floor([2500 + s * 1350, 2, 40000], [120, 120000], S.mat({ reflectance: SPEC.soil }));
      // pond: muddy bed 0.7 m down, water to just below the bank, a rim of stones, reeds
      const mud = S.mat({ albedo: [1, 1, 1], tex: S.tex(patchTex(12, { lo: 0.5, warm: 0 })), tint: true, reflectance: (l) => SPEC.soil(l) * 0.6, rep: [3, 3] });
      S.floor([(PX0 + PX1) / 2, -700, (PZ0 + PZ1) / 2], [PX1 - PX0, PZ1 - PZ0], mud);
      S.box([PX0 - 50, -350, (PZ0 + PZ1) / 2], [100, 700, PZ1 - PZ0], mud); S.box([PX1 + 50, -350, (PZ0 + PZ1) / 2], [100, 700, PZ1 - PZ0], mud);
      S.box([(PX0 + PX1) / 2, -350, PZ0 - 50], [PX1 - PX0 + 200, 700, 100], mud); S.box([(PX0 + PX1) / 2, -350, PZ1 + 50], [PX1 - PX0 + 200, 700, 100], mud);
      const water = binsOf((l) => Math.exp(-(0.0012 + 0.006 * Math.max(0, (l - 560) / 200) + 0.004 * Math.max(0, (480 - l) / 100))));
      S.box([(PX0 + PX1) / 2, -380, (PZ0 + PZ1) / 2], [PX1 - PX0, 640, PZ1 - PZ0], S.mat({ kind: 'glass', ior: 1.333, absorb: water, shadowT: 0.95 }));
      const rr = rng(23), stoneM = [0.8, 1, 1.2].map((k) => S.mat({ albedo: [1, 1, 1], tex: S.tex(plasterTex(40 + k * 10, 0.3)), tint: true, reflectance: (l) => SPEC.stone(l) * k, coat: { ior: 1.5, rough: 0.5 } }));
      const rim = (x, z) => { const r = 180 + rr() * 220; S.sphere([x, r * 0.25, z], [r, r * 0.55, r * (0.8 + rr() * 0.4)], stoneM[Math.floor(rr() * 3)], [rr() * 360, 0, 0]); };
      for (let x = PX0; x <= PX1; x += 420 + rr() * 200) { rim(x, PZ0 - 60); rim(x, PZ1 + 60); }
      for (let z = PZ0; z <= PZ1; z += 420 + rr() * 200) { rim(PX0 - 60, z); rim(PX1 + 60, z); }
      const reed = S.mat({ reflectance: (l) => SPEC.leaf(l) * 0.8 + SPEC.dryGrass(l) * 0.4 });
      for (let k = 0; k < 70; k++) { const x = PX0 + 300 + rr() * 2200, z = PZ1 - 300 - rr() * 3000, hh = 900 + rr() * 900; seg(S, [x, -600, z], [x + (rr() - 0.5) * 300, hh, z + (rr() - 0.5) * 300], 6, reed); }
      // trees: broadleaf, a few conifers and birches; bushes; a hedge and a far tree line
      const r = rng(17);
      const clear = (x, z) => Math.abs(x - 2500) < 3500 || (x > PX0 - 3000 && x < PX1 + 3000 && z > PZ0 - 3000 && z < PZ1 + 3000) || (Math.abs(x) < 7000 && z < 6000);
      let placed = 0;
      for (let k = 0; placed < 14 && k < 200; k++) {
        const x = (r() - 0.5) * 50000, z = 9000 + r() * 70000;
        if (clear(x, z)) continue;
        const kind = placed % 5 === 3 ? 'conifer' : placed % 5 === 4 ? 'birch' : 'broad';
        const hh = kind === 'conifer' ? 11000 + r() * 6000 : kind === 'birch' ? 9000 + r() * 4000 : 8000 + r() * 6000;
        addTree(S, x, z, { kind, h: hh, R: kind === 'conifer' ? 2400 + r() * 800 : kind === 'birch' ? hh * 0.22 : hh * (0.3 + r() * 0.1), seed: 100 + k });
        placed++;
      }
      for (let k = 0; k < 9; k++) addTree(S, -70000 + k * 17000 + r() * 6000, 115000 + r() * 15000, { h: 12000 + r() * 6000, R: 4000 + r() * 1500, seed: 300 + k, cards: 160, card: 2200 });
      for (let k = 0; k < 10; k++) { const x = (r() < 0.5 ? -1 : 1) * (5000 + r() * 9000) + 2500, z = 6000 + r() * 45000; if (!clear(x, z)) addBush(S, x, z, 600 + r() * 700); }
      addHedge(S, 9000, 30000, 62000, 1500, 900);
      // benches (slatted seats, cast-iron ends), a bin, park lamps
      const wood = S.mat({ albedo: [1, 1, 1], tex: S.tex(woodTex(512, 512, '#8a5a36', 21)), coat: { ior: 1.5, rough: 0.35 } }), iron = S.mat({ albedo: '#1b1c1d', coat: { ior: 1.5, rough: 0.3 } });
      for (const z of [14000, 26000]) {
        for (let i = 0; i < 4; i++) S.box([4330 + i * 120, 450, z], [100, 35, 1800], wood);
        for (let i = 0; i < 3; i++) S.box([4680, 640 + i * 130, z], [30, 95, 1800], wood, [0, 0, 8]);
        for (const dz of [-800, 800]) { S.box([4450, 225, z + dz], [480, 450, 50], iron); S.box([4660, 650, z + dz], [50, 450, 50], iron); }
      }
      S.post(4300, 0, 20000, 260, 900, S.mat({ albedo: '#24402c', coat: { ior: 1.5, rough: 0.4 } }));
      for (const z of [10000, 30000, 50000]) { S.post(4000, 0, z, 55, 3600, iron); S.box([4000, 3750, z], [320, 400, 320], S.mat({ albedo: '#dad6c8', coat: { ior: 1.5, rough: 0.1 } })); S.box([4000, 3980, z], [420, 60, 420], iron); }
      S.sphere([500, 110, 9000], 110, S.mat({ albedo: '#c8202a', coat: { ior: 1.5, rough: 0.15 } }));
      // distant city: glass curtain walls (mullion grid) catch the sun and the clouds; stone towers with windows
      const mull = { type: 'mesh', pitch: 1500, wire: 90 };
      for (let k = 0; k < 7; k++) {
        const h = 30000 + r() * 70000, x = -75000 + k * 24000 + r() * 8000, zz = 160000 + r() * 30000, w = 12000 + r() * 6000;
        const m = k % 2 ? S.mat({ albedo: '#2a3846', albedo2: '#8d9399', pattern: { ...mull, pitch: 1500 + 300 * (k % 3) }, coat: { ior: 1.6, rough: 0.01 } })
          : S.mat({ albedo: [1, 1, 1], tex: S.tex(facadeTex(Math.round(w / 3000), Math.round(h / 3500), k + 3, 0, '#c9c0b0').albedo), tint: true, reflectance: SPEC.concrete, texGain: 1.3, coat: { ior: 1.5, rough: 0.6 } });
        S.box([x, h / 2, zz], [w, h, w], m);
      }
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
      // a close look at the nearest broadleaf tree
      const tr = S.trees.filter((t) => t.kind === 'broad' && t.z < 60000).sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z))[0];
      if (tr) { const cam = [tr.x + 0.3 * tr.R, 1600, tr.z - 1.9 * tr.h]; S.view('A tree', cam, ...lookAt(cam, [tr.x, tr.y0 + tr.h * 0.5, tr.z]), { focus: Math.hypot(cam[0] - tr.x, cam[2] - tr.z) }); }
      S.notes.push('The sun disc is about a billion cd/m²: with it in the frame, the starburst comes from the aperture blades and the coloured flare dots from reflections between the lens elements.');
      S.notes.push('Leaves and grass use measured-style spectra: they reflect ~12% of green light but ~45% beyond 700 nm, and leaves let light through, so backlit foliage glows. Clouds are lit by the sun\'s own spectrum and direction.');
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
