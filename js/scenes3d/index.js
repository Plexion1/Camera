// Library of 3D scenes. Each scene: { name, params (UI schema), build(params) -> Scene3D.build() }.
// Units: mm. Light levels are physical (lumens, candela, lux, cd/m²) so exposure and HDR range emerge.
import { Scene3D, woodTex, noiseTex, brickTex, facadeTex, hex, draw, rng, dirYP } from './kit3d.js';
import { chartTexture } from '../scenes/chart.js';
import { COLORCHECKER } from '../scenes/kit.js';
import { drawUI, drawPhoto, drawText } from '../scenes/art.js';
import { MORE_SCENES, screenContent } from './more.js';

// ------------------------------------------------------------------------------------------ helpers
function chartMat(S) { return S.mat({ albedo: [1, 1, 1], tex: S.tex(chartTexture()), coat: { ior: 1.5, rough: 0.35 } }); }
function colorChecker(S, pos, width, rot) {
  const tex = S.tex((c, w, h) => {
    c.fillStyle = '#111'; c.fillRect(0, 0, w, h);
    const cw = w / 6, ch = h / 4;
    COLORCHECKER.forEach((rgb, i) => { c.fillStyle = `rgb(${rgb})`; c.fillRect((i % 6) * cw + cw * 0.08, Math.floor(i / 6) * ch + ch * 0.08, cw * 0.84, ch * 0.84); });
  }, 600, 400);
  S.quad(pos, [width, width / 1.5], S.mat({ albedo: [1, 1, 1], tex }), rot);
}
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
      S.sky(skyN[0], skyN[1], { sunLux, groundAlbedo: 0.18, spd: p.time === 'dusk' ? 'D65' : 'SKY', horSpd: p.time === 'dusk' ? 'HALOGEN' : 'SKY' });
      // materials
      const wall = S.mat({ albedo: '#d9d4c8', tex: S.tex(noiseTex(256, 256, '#ffffff', 10, 4)), tint: true, rep: [6, 3] });
      const ceil = S.mat({ albedo: '#f2f0ea' });
      const wood = S.mat({ albedo: [1, 1, 1], tex: S.tex(woodTex(1024, 1024, '#9a6a40', 2)), rep: [3, 3], coat: { ior: 1.5, rough: 0.12 } });
      // shell
      S.floor([0, 0, 0], [RW, RD], wood);
      S.quad([0, RH, 0], [RW, RD], ceil, [0, 90, 0]);
      S.quad([-RW / 2, RH / 2, 0], [RD, RH], wall, [-90, 0, 0]);
      S.quad([RW / 2, RH / 2, 0], [RD, RH], wall, [90, 0, 0]);
      S.quad([0, RH / 2, -RD / 2], [RW, RH], wall, [180, 0, 0]);
      // back wall with a window opening (x -2600..-600, y 800..2300)
      const wx0 = -2600, wx1 = -600, wy0 = 800, wy1 = 2300;
      S.box([(-RW / 2 + wx0) / 2, RH / 2, zB + 60], [wx0 + RW / 2, RH, 120], wall);
      S.box([(wx1 + RW / 2) / 2, RH / 2, zB + 60], [RW / 2 - wx1, RH, 120], wall);
      S.box([(wx0 + wx1) / 2, wy0 / 2, zB + 60], [wx1 - wx0, wy0, 120], wall);
      S.box([(wx0 + wx1) / 2, (RH + wy1) / 2, zB + 60], [wx1 - wx0, RH - wy1, 120], wall);
      const glass = S.mat({ kind: 'glass', ior: 1.52, shadowT: 0.84 });
      S.box([(wx0 + wx1) / 2, (wy0 + wy1) / 2, zB + 60], [wx1 - wx0, wy1 - wy0, 6], glass);
      const frame = S.mat({ albedo: '#eeeeee', coat: { ior: 1.5, rough: 0.3 } });
      S.box([(wx0 + wx1) / 2, (wy0 + wy1) / 2, zB + 50], [40, wy1 - wy0, 50], frame);
      // outside: lawn, trees, houses
      const grass = S.mat({ albedo: '#4d6e2c', tex: S.tex(noiseTex(256, 256, '#ffffff', 60, 3, 2)), tint: true, rep: [40, 40] });
      S.floor([0, -10, zB + 25000], [80000, 50000], grass);
      const leaf = S.mat({ albedo: '#3d6a2a' }), bark = S.mat({ albedo: '#5a4330' });
      tree(S, -6000, zB + 9000, 0, 7000, 2600, leaf, bark);
      tree(S, 3000, zB + 16000, 0, 9000, 3200, leaf, bark);
      const house = S.mat({ albedo: [1, 1, 1], tex: S.tex(brickTex()), rep: [6, 3] });
      S.box([-1500, 3000, zB + 22000], [9000, 6000, 6000], house);
      S.box([-1500, 6600, zB + 22000], [9400, 1200, 6400], S.mat({ albedo: '#5b3a32' }), [0, 0, 0]);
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
      // sofa (fabric with a fine weave)
      const fabric = S.mat({ albedo: '#4a5d78', albedo2: '#36465c', pattern: { type: 'weave', pitch: 1.2, wire: 0.6 } });
      S.box([-700, 220, -1700], [2200, 440, 900], fabric, [180, 0, 0]);
      S.box([-700, 600, -2050], [2200, 800, 220], fabric, [180, 0, 0]);
      // coffee table, objects
      S.box([-400, 400, 600], [1200, 40, 700], S.mat({ albedo: '#1a1a1a', coat: { ior: 1.5, rough: 0.02 } }));
      for (const [x, z] of [[-950, 300], [150, 300], [-950, 900], [150, 900]]) S.post(x, 0, z, 25, 380, S.mat({ kind: 'metal', metal: 'steel', rough: 0.2 }));
      S.sphere([-650, 520, 600], 100, S.mat({ albedo: '#b0151a', coat: { ior: 1.5, rough: 0.0 } }));
      S.sphere([-300, 500, 700], 80, S.mat({ kind: 'metal', metal: 'chrome' }));
      S.post(-50, 420, 500, 45, 100, S.mat({ albedo: '#f4f4f0', coat: { ior: 1.5, rough: 0.05 } }));
      // plant
      S.post(-2400, 0, 2900, 220, 450, S.mat({ albedo: '#7a4a2a' }));
      const lt = leafTex(S);
      for (let k = 0; k < 6; k++) S.sphere([-2400 + Math.cos(k) * 160, 750 + (k % 3) * 160, 2900 + Math.sin(k) * 160], 260, S.mat({ albedo: [1, 1, 1], tex: lt, alphaTex: true, rep: [3, 2] }));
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

Object.assign(SCENES3D, MORE_SCENES);

/** extra: { image } — the user's uploaded photo (RGBA texture) for screens/prints that show it */
export function buildScene3D(id, params, extra = {}) {
  const sc = SCENES3D[id];
  const p = {};
  for (const [k, d] of Object.entries(sc.params)) p[k] = params?.[k] ?? d.value;
  p._image = extra.image || null;
  return sc.build(p);
}
export { hex, dirYP };
