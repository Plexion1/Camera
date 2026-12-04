// Library of 3D scenes. Each scene: { name, params (UI schema), build(params) -> Scene3D.build() }.
// Units: mm. Light levels are physical (lumens, candela, lux, cd/m²) so exposure and HDR range emerge.
import { Scene3D, woodTex, noiseTex, brickTex, facadeTex, hex, draw, rng, dirYP } from './kit3d.js';
import { chartTexture } from '../scenes/chart.js';
import { addColorChecker } from '../scenes/testchart.js';
import { LAB_SCENES } from './lab.js';
import { drawUI, drawPhoto, drawText } from '../scenes/art.js';
import { MORE_SCENES, screenContent } from './more.js';
import { SPEC, addTree, addBush, addHedge, addHouse, grassTex, patchTex, pavingTex, plasterTex, sprayCards, natureMats } from './nature.js';

// ------------------------------------------------------------------------------------------ helpers
function chartMat(S) { return S.mat({ albedo: [1, 1, 1], tex: S.tex(chartTexture()), coat: { ior: 1.5, rough: 0.35 } }); }
function colorChecker(S, pos, width) { addColorChecker(S, pos, width); }
function tvContent(kind) {
  return (c, w, h) => {
    if (kind === 'ui') { drawUI(c, w, h); return; }
    if (kind === 'text') { c.fillStyle = '#fff'; c.fillRect(0, 0, w, h); drawText(c, w, h); return; }
    if (kind === 'white') { c.fillStyle = '#fff'; c.fillRect(0, 0, w, h); return; }
    if (kind === 'bars') {
      const cols = ['#c0c0c0', '#c0c000', '#00c0c0', '#00c000', '#c000c0', '#c00000', '#0000c0'];
      cols.forEach((col, i) => { c.fillStyle = col; c.fillRect((i * w) / 7, 0, w / 7 + 1, h * 0.7); });
      const g = c.createLinearGradient(0, 0, w, 0); g.addColorStop(0, '#000'); g.addColorStop(1, '#fff');
      c.fillStyle = g; c.fillRect(0, h * 0.7, w, h * 0.3); return;
    }
    drawPhoto(c, w, h);
  };
}
function tree(S, x, z, y0, h, R, leafMat, barkMat) {
  S.post(x, y0, z, R * 0.12, h * 0.55, barkMat);
  const r = rng(Math.round(x * 7 + z));
  for (let k = 0; k < 7; k++) {
    const a = r() * Math.PI * 2, d = r() * R * 0.45;
    S.sphere([x + Math.cos(a) * d, y0 + h * (0.55 + r() * 0.3), z + Math.sin(a) * d], R * (0.45 + r() * 0.25), leafMat);
  }
}
function seg3(S, p0, p1, r, mat) {
  const d = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]], L = Math.hypot(...d);
  return S.cyl([(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, (p0[2] + p1[2]) / 2], r, L, mat, [Math.atan2(d[0], d[2]) * 180 / Math.PI, -Math.asin(d[1] / L) * 180 / Math.PI, 0]);
}
function leafTex(S) {
  return S.tex((c, w, h) => {
    c.clearRect(0, 0, w, h);
    const r = rng(9);
    for (let k = 0; k < 900; k++) {
      const g = 70 + r() * 80;
      c.fillStyle = `rgba(${g * 0.45},${g},${g * 0.3},1)`;
      c.beginPath(); c.ellipse(r() * w, r() * h, 3 + r() * 5, 2 + r() * 3, r() * 3, 0, 7); c.fill();
    }
  }, 256, 256);
}

// ------------------------------------------------------------------------------------------ scenes
export const SCENES3D = {
  room: {
    name: 'Living room (window, lamps, chart, TV, mirror)',
    upload: true,
    params: {
      time: { type: 'select', label: 'Time of day', options: { day: 'Sunny day', overcast: 'Overcast', dusk: 'Dusk', night: 'Night (lamps only)' }, value: 'day' },
      lamps: { type: 'bool', label: 'Lamps on', value: true },
      tv: { type: 'select', label: 'TV shows', options: { photo: 'Photo', upload: 'Your photo', ui: 'App UI', bars: 'Colour bars', text: 'Text', off: 'Off' }, value: 'photo' },
      tvTech: { type: 'select', label: 'TV panel', options: { qdoled: 'QD-OLED', woled: 'WOLED (WRGB)', lcd: 'LCD' }, value: 'qdoled' },
    },
    build(p) {
      const S = new Scene3D('room', p);
      const RW = 6000, RH = 2700, RD = 7000; // x: -3000..3000, z: -3500..3500
      const zB = RD / 2;
      const day = p.time !== 'night';
      const sunLux = { day: 95000, overcast: 0, dusk: 9000, night: 0 }[p.time] ?? 0;
      const skyN = { day: [5000, 9000], overcast: [6000, 4000], dusk: [250, 900], night: [0.002, 0.02] }[p.time] || [0, 0];
      if (sunLux) S.sun(p.time === 'dusk' ? 6 : 38, -35, sunLux, p.time === 'dusk' ? 'HALOGEN' : 'SUN');
      const clouds = { day: { cover: 0.28, seed: 11 }, overcast: { cover: 0.97, seed: 12, tau: 60 }, dusk: { cover: 0.35, seed: 13 } }[p.time] || null;
      S.sky(skyN[0], skyN[1], { sunLux, groundAlbedo: 0.18, spd: p.time === 'dusk' ? 'D65' : 'SKY', horSpd: p.time === 'dusk' ? 'HALOGEN' : 'SKY', clouds });
      // materials: emulsion-painted walls (titanium white, faintly tinted), skirting, oak floor
      const wall = S.mat({ albedo: [1, 1, 1], tex: S.tex(plasterTex(4, 0.05)), tint: true, reflectance: (l) => SPEC.whitePaint(l) * (0.93 + 0.05 * Math.min(1, Math.max(0, (l - 450) / 200))), rep: [6, 3] });
      const ceil = S.mat({ reflectance: SPEC.whitePaint });
      const skirting = S.mat({ reflectance: SPEC.whitePaint, coat: { ior: 1.5, rough: 0.25 } });
      const wood = S.mat({ albedo: [1, 1, 1], tex: S.tex(woodTex(1024, 1024, '#9a6a40', 2)), rep: [3, 3], coat: { ior: 1.5, rough: 0.12 } });
      // shell
      S.floor([0, 0, 0], [RW, RD], wood);
      S.quad([0, RH, 0], [RW, RD], ceil, [0, 90, 0]);
      S.quad([-RW / 2, RH / 2, 0], [RD, RH], wall, [-90, 0, 0]);
      S.quad([RW / 2, RH / 2, 0], [RD, RH], wall, [90, 0, 0]);
      S.quad([0, RH / 2, -RD / 2], [RW, RH], wall, [180, 0, 0]);
      for (const s of [-1, 1]) S.box([s * (RW / 2 - 8), 50, 0], [16, 100, RD], skirting);
      S.box([0, 50, -RD / 2 + 8], [RW, 100, 16], skirting);
      // back wall with a window opening (x -2600..-600, y 800..2300)
      const wx0 = -2600, wx1 = -600, wy0 = 800, wy1 = 2300;
      S.box([(-RW / 2 + wx0) / 2, RH / 2, zB + 60], [wx0 + RW / 2, RH, 120], wall);
      S.box([(wx1 + RW / 2) / 2, RH / 2, zB + 60], [RW / 2 - wx1, RH, 120], wall);
      S.box([(wx0 + wx1) / 2, wy0 / 2, zB + 60], [wx1 - wx0, wy0, 120], wall);
      S.box([(wx0 + wx1) / 2, (RH + wy1) / 2, zB + 60], [wx1 - wx0, RH - wy1, 120], wall);
      S.box([(-RW / 2 + wx0) / 2, 50, zB - 8], [wx0 + RW / 2, 100, 16], skirting); S.box([(wx1 + RW / 2) / 2, 50, zB - 8], [RW / 2 - wx1, 100, 16], skirting); S.box([(wx0 + wx1) / 2, 50, zB - 8], [wx1 - wx0, 100, 16], skirting);
      const glass = S.mat({ kind: 'glass', ior: 1.52, shadowT: 0.84 });
      S.portal([(wx0 + wx1) / 2, (wy0 + wy1) / 2, zB], [(wx1 - wx0) / 2, 0, 0], [0, (wy1 - wy0) / 2, 0], [0, 0, -1]);
      S.box([(wx0 + wx1) / 2, (wy0 + wy1) / 2, zB + 60], [wx1 - wx0, wy1 - wy0, 6], glass);
      // window frame: perimeter, mullion, transom, and a stone sill inside
      const frame = S.mat({ reflectance: SPEC.whitePaint, coat: { ior: 1.5, rough: 0.3 } });
      const fw = 60, fd = 70, cxw = (wx0 + wx1) / 2;
      S.box([cxw, wy0 + fw / 2, zB + 50], [wx1 - wx0, fw, fd], frame); S.box([cxw, wy1 - fw / 2, zB + 50], [wx1 - wx0, fw, fd], frame);
      S.box([wx0 + fw / 2, (wy0 + wy1) / 2, zB + 50], [fw, wy1 - wy0, fd], frame); S.box([wx1 - fw / 2, (wy0 + wy1) / 2, zB + 50], [fw, wy1 - wy0, fd], frame);
      S.box([cxw, (wy0 + wy1) / 2, zB + 50], [45, wy1 - wy0, 55], frame);
      S.box([cxw, wy0 + (wy1 - wy0) * 0.72, zB + 50], [wx1 - wx0, 45, 55], frame);
      S.box([cxw, wy0 - 15, zB - 40], [wx1 - wx0 + 160, 30, 200], S.mat({ reflectance: SPEC.stone, coat: { ior: 1.5, rough: 0.2 } }));
      // curtains: pleated linen on both sides (light passes through: spectral diffuse transmittance)
      const linen = S.mat({ reflectance: (l) => 0.62 + 0.12 * Math.min(1, Math.max(0, (l - 420) / 200)), transmittance: (l) => 0.22 + 0.06 * Math.min(1, Math.max(0, (l - 420) / 200)), pattern: { type: 'weave', pitch: 0.9, wire: 0.5 }, albedo2: '#c9bda6' });
      for (const [xa, xb] of [[wx0 - 520, wx0 + 80], [wx1 - 80, wx1 + 520]]) {
        const nP = 8, pw = (xb - xa) / nP;
        // a continuous zig-zag: each panel runs between alternating front/back folds
        for (let i = 0; i < nP; i++) S.box([xa + pw * (i + 0.5), (wy0 - 250 + RH - 40) / 2, zB - 130], [pw / Math.cos(0.5) + 3, RH - 40 - (wy0 - 250), 4], linen, [i % 2 ? 28.6 : -28.6, 0, 0]);
      }
      S.post(-1600, RH - 70, zB - 130, 12, 3, S.mat({ kind: 'metal', metal: 'steel', rough: 0.3 }));
      seg3(S, [wx0 - 600, RH - 60, zB - 130], [wx1 + 600, RH - 60, zB - 130], 12, S.mat({ kind: 'metal', metal: 'steel', rough: 0.3 }));
      // outside: patio, lawn, a garden with trees, a hedge and the neighbours' house
      const lawnTex = S.tex(grassTex(2)), patch = S.tex(patchTex(3, { lo: 0.65, warm: 0.3 }));
      S.floor([0, -10, zB + 28000], [90000, 49000], S.mat({ albedo: [1, 1, 1], tex: lawnTex, tint: true, reflectance: SPEC.grass, rep: [90000 / 600, 49000 / 600], tex2: patch, rep2: [3, 2] }));
      S.floor([-1000, -5, zB + 2000], [9000, 4000], S.mat({ albedo: [1, 1, 1], tex: S.tex(pavingTex(7, 4)), tint: true, reflectance: SPEC.concrete, rep: [9000 / 1800, 4000 / 1800] }));
      addTree(S, -5200, zB + 9500, { h: 9500, R: 3400, seed: 7 });
      addTree(S, 2600, zB + 7500, { kind: 'birch', h: 8500, R: 1900, seed: 8 });
      addTree(S, -12000, zB + 17000, { kind: 'conifer', h: 12000, R: 2600, seed: 9 });
      addTree(S, 9000, zB + 30000, { h: 12000, R: 4200, seed: 10, cards: 220 });
      addTree(S, -16000, zB + 34000, { h: 13000, R: 4500, seed: 11, cards: 220 });
      for (const [x, z, r] of [[-2500, 6200, 700], [-800, 6800, 550], [4200, 6500, 800], [-8000, 7200, 900]]) addBush(S, x, zB + z, r);
      addHedge(S, -14000, 7000, zB + 14000, 1700, 900);
      addHouse(S, -1500, zB + 24000, { w: 10000, d: 7500, h: 5800, seed: 5, lit: p.time === 'night' || p.time === 'dusk' ? 60 : 0 });
      addHouse(S, 13500, zB + 22000, { w: 8000, d: 7000, h: 5600, seed: 6, brick: brickTex(512, 512, '#9b4a32', '#bdb5a6', 6), roofSpec: SPEC.slate, chimney: false, door: '#5a2b22', lit: p.time === 'night' ? 40 : 0 });
      // chart + colour checker on the back wall
      S.quad([1100, 1500, zB - 2], [1500, 1000], chartMat(S), null);
      colorChecker(S, [2350, 1200, zB - 2], 600);
      // TV on a cabinet (right side), slightly angled
      S.box([1400, 250, zB - 450], [2000, 500, 500], S.mat({ albedo: '#2c2622', coat: { ior: 1.5, rough: 0.2 } }));
      if (p.tv !== 'off') {
        S.display([1400, 900, zB - 600], [-8, 0, 0], {
          width: 1210, res: [3840, 2160], tech: p.tvTech || 'qdoled', layout: p.tvTech === 'woled' ? 'woled' : p.tvTech === 'lcd' ? 'rgb-stripe' : 'qdoled',
          nits: 300, r: 6, draw: p.tv === 'upload' ? screenContent('upload', p._image) : tvContent(p.tv || 'photo'),
        });
      } else S.box([1400, 900, zB - 597], [1240, 712, 6], S.mat({ albedo: '#050505', coat: { ior: 1.5, rough: 0.02 } }), [-8, 0, 0]);
      // mirror on the left wall
      S.box([-RW / 2 + 15, 1500, 1000], [20, 1600, 1100], S.mat({ albedo: '#3a2a1c' }));
      S.quad([-RW / 2 + 27, 1500, 1000], [950, 1450], S.mat({ kind: 'metal', metal: 'silver' }), [-90, 0, 0]);
      // sofa (fabric with a fine weave): seat, back, arms, cushions
      const fabric = S.mat({ albedo: '#4a5d78', albedo2: '#36465c', pattern: { type: 'weave', pitch: 1.2, wire: 0.6 } });
      S.box([-700, 220, -1700], [2200, 440, 900], fabric, [180, 0, 0]);
      S.box([-700, 600, -2050], [2200, 800, 220], fabric, [180, 0, 0]);
      for (const s of [-1, 1]) S.box([-700 + s * 1180, 330, -1700], [200, 660, 940], fabric);
      for (const [x, col] of [[-1350, '#c9a24a'], [-700, '#d8d2c4'], [-60, '#9a4b3c']]) S.sphere([x, 650, -1850], [230, 200, 80], S.mat({ albedo: col, albedo2: col, pattern: { type: 'weave', pitch: 1.5, wire: 0.7 } }), [0, -12, (x % 3) * 4]);
      // rug under the coffee table
      const rug = S.tex((c, w, h) => {
        c.fillStyle = '#8b3b2e'; c.fillRect(0, 0, w, h);
        c.strokeStyle = '#e2d3b5'; c.lineWidth = 10; c.strokeRect(20, 20, w - 40, h - 40); c.lineWidth = 4; c.strokeRect(46, 46, w - 92, h - 92);
        c.fillStyle = '#29405e'; for (let i = 0; i < 6; i++) for (let j = 0; j < 4; j++) { c.save(); c.translate(80 + i * (w - 160) / 5, 80 + j * (h - 160) / 3); c.rotate(Math.PI / 4); c.fillRect(-22, -22, 44, 44); c.restore(); }
        c.fillStyle = '#d8b55a'; c.beginPath(); c.ellipse(w / 2, h / 2, w * 0.2, h * 0.22, 0, 0, 7); c.fill();
      }, 768, 512);
      S.box([-450, 6, 650], [2400, 12, 1700], S.mat({ albedo: [1, 1, 1], tex: rug, pattern: { type: 'weave', pitch: 2.5, wire: 1.2 }, albedo2: '#5a2a22' }));
      // bookshelf on the right wall
      const shelfM = S.mat({ albedo: [1, 1, 1], tex: S.tex(woodTex(512, 512, '#b08a60', 9)), coat: { ior: 1.5, rough: 0.3 } });
      const bx = RW / 2 - 170, bz0 = -300, bz1 = 1100;
      S.box([bx, 1000, (bz0 + bz1) / 2], [320, 2000, 30], shelfM, [90, 0, 0]);
      for (const z of [bz0, bz1]) S.box([bx, 1000, z], [320, 2000, 25], shelfM);
      S.box([bx + 150, 1000, (bz0 + bz1) / 2], [12, 2000, bz1 - bz0], shelfM);
      const rb = rng(31), cols = ['#7a1f1f', '#1f3d5c', '#2f5a3a', '#c9b48a', '#3b2b4f', '#d4d0c4', '#8a5a2a', '#141414', '#a83a2a', '#4f6d7a'];
      for (let sh = 0; sh < 5; sh++) {
        const y = 60 + sh * 390;
        S.box([bx, y, (bz0 + bz1) / 2], [300, 22, bz1 - bz0], shelfM);
        let z = bz0 + 30;
        while (z < bz1 - 60) {
          const t = 25 + rb() * 40, hh = 210 + rb() * 120, d = 160 + rb() * 70;
          if (rb() < 0.08) { z += 80 + rb() * 120; continue; }
          S.box([bx + 140 - d / 2, y + 11 + hh / 2, z + t / 2], [d, hh, t - 2], S.mat({ albedo: cols[Math.floor(rb() * cols.length)], coat: { ior: 1.5, rough: 0.4 } }), [0, 0, 0]);
          z += t;
        }
      }
      // framed print on the left wall
      S.box([-RW / 2 + 15, 1500, -900], [20, 700, 950], S.mat({ albedo: '#1c1c1c' }));
      S.quad([-RW / 2 + 27, 1500, -900], [850, 600], S.mat({ albedo: [1, 1, 1], tex: S.tex((c, w, h) => drawPhoto(c, w, h, 5), 600, 420), coat: { ior: 1.5, rough: 0.05 } }), [-90, 0, 0]);
      // coffee table, objects
      S.box([-400, 400, 600], [1200, 40, 700], S.mat({ albedo: '#1a1a1a', coat: { ior: 1.5, rough: 0.02 } }));
      for (const [x, z] of [[-950, 300], [150, 300], [-950, 900], [150, 900]]) S.post(x, 0, z, 25, 380, S.mat({ kind: 'metal', metal: 'steel', rough: 0.2 }));
      S.sphere([-650, 520, 600], 100, S.mat({ albedo: '#b0151a', coat: { ior: 1.5, rough: 0.0 } }));
      S.sphere([-300, 500, 700], 80, S.mat({ kind: 'metal', metal: 'chrome' }));
      S.post(-50, 420, 500, 45, 100, S.mat({ albedo: '#f4f4f0', coat: { ior: 1.5, rough: 0.05 } }));
      // potted plant by the window
      S.post(-2400, 0, 2900, 220, 450, S.mat({ albedo: '#7a4a2a', coat: { ior: 1.5, rough: 0.4 } }));
      S.disk([-2400, 449, 2900], 210, S.mat({ reflectance: (l) => SPEC.soil(l) * 0.5 }), [0, 90, 0]);
      for (let k = 0; k < 4; k++) seg3(S, [-2400, 450, 2900], [-2400 + Math.cos(k * 1.7) * 220, 900 + k * 60, 2900 + Math.sin(k * 1.7) * 220], 8, natureMats(S).bark);
      sprayCards(S, [-2400, 1000, 2900], [480, 420, 480], 48, 420, natureMats(S).sprays, rng(5), 0.3);
      // lamps (warm LED bulbs): pendant globe + floor lamp with an open-top shade
      if (p.lamps) {
        S.post(0, 2300, 800, 4, 400, S.mat({ albedo: '#222' }));
        S.lamp([0, 2150, 800], 150, { lumens: 1600, spd: 'LED2700' });
        S.post(2600, 0, -1800, 15, 1500, S.mat({ kind: 'metal', metal: 'steel', rough: 0.3 }));
        S.cyl([2600, 1600, -1800], [230, 230], 300, S.mat({ albedo: '#efe6d2' }), [0, 90, 0], { caps: false });
        S.lamp([2600, 1580, -1800], 40, { lumens: 900, spd: 'LED2700' });
      }
      S.views.length = 0;
      S.view('Whole room', [0, 1450, -3100], 0, -6);
      S.view('Test chart', [1100, 1500, 600], 0, 0, { focus: zB - 600 });
      S.view('TV close-up', [1400, 950, 2300], 0, -6);
      S.view('Window (HDR)', [-1200, 1300, 1500], -20, 8);
      S.view('Mirror', [-1500, 1450, -600], -60, 0);
      S.notes.push('Sunlight through the window is ~100× brighter than the room — try HDR mode, or the Window view.');
      return S.build();
    },
  },
};

Object.assign(SCENES3D, LAB_SCENES, MORE_SCENES);

/** extra: { image } — the user's uploaded photo (RGBA texture) for screens/prints that show it */
export function buildScene3D(id, params, extra = {}) {
  const sc = SCENES3D[id];
  const p = {};
  for (const [k, d] of Object.entries(sc.params)) p[k] = params?.[k] ?? d.value;
  p._image = extra.image || null;
  return sc.build(p);
}
export { hex, dirYP };
