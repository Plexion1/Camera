// Scene library. Each scene: { id, name, desc, params: [...], build(params, ctx, assets) -> scene }
// ctx = { hTan, vTan } half-field tangents of the current camera (scenes frame themselves with these).
// World units: mm. X right, Y up, depth d = distance in front of the camera.
import { SceneBuilder, draw, imageCard, displayContent, rng, ILLUMINANTS } from './kit.js';
import { buildChart } from './chart.js';
import { drawPerson, drawBuildings, drawTree, drawPhoto, drawText, drawBars, drawUI, drawRoom, roundRect } from './art.js';
import { LAYOUTS, PANEL_TECH } from '../engine/display.js';

const opt = (o) => Object.entries(o).map(([value, label]) => ({ value, label }));
const memo = new Map();
const cached = (key, fn) => { if (!memo.has(key)) memo.set(key, fn()); return memo.get(key); };

// ------------------------------------------------------------------------------------------ night street
function buildNight(p, ctx) {
  const sb = new SceneBuilder('night', p);
  const lamp = p.lamp || 'LED4000';
  const fl = p.flicker ? { hz: 100, duty: 0.55 } : null;
  // sky: dark zenith, orange city glow near the horizon
  const skyD = sb.emitter('MOON', 'MOON', 1), glow = sb.emitter('HPS', 'HPS', 1);
  const far = 400000;
  sb.add(far, { type: 'gradient', stops: [[far * 0.5, { [skyD]: 0.004, [glow]: 0.002 }], [far * 0.05, { [skyD]: 0.01, [glow]: 0.08 }], [0, { [skyD]: 0.02, [glow]: 0.25 }], [-far, { [skyD]: 0.02, [glow]: 0.25 }]] });
  sb.add(far * 0.99, { type: 'lights', list: [{ X: -far * 0.32, Y: far * 0.16, r: far * 0.0045, comp: sb.emitter('MOON', 'MOON', 1), L: 2500, opaque: true }] });
  // buildings with lit windows
  const bt = cached('buildings', () => draw(2048, 512, (g, w, h) => drawBuildings(g, w, h)));
  const win = sb.reflect('LED2700', 70, ':win');
  sb.add(150000, imageCard(bt, 0, -1500 + 150000 * 0.12 / 2 - 1500, 150000 * 1.2, win, { H: 150000 * 0.3 }));
  // road surface lit by the lamps (drawn as a receding plane in the texture)
  const road = cached('road', () => draw(1024, 256, (g, w, h) => {
    g.fillStyle = '#2a2a2c'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#d8d8d0'; g.lineWidth = 3;
    for (let k = 0; k < 12; k++) { const y = h * (k / 12) ** 1.6; g.beginPath(); g.moveTo(w / 2, y); g.lineTo(w / 2, y + 2 + k * 2); g.stroke(); }
    g.fillStyle = '#4a4a4a'; g.beginPath(); g.moveTo(0, h); g.lineTo(w * 0.45, 0); g.lineTo(w * 0.42, 0); g.lineTo(0, h * 0.7); g.fill();
  }));
  const roadC = sb.reflect(lamp, 15, ':road');
  sb.add(12000, imageCard(road, 0, -1500 - 12000 * 0.06, 12000 * 2.6, roadC, { H: 12000 * 0.14 }));
  // the near road below that, down past the bottom of the frame (14°–35° below the horizon at 5 m)
  const near = cached('roadNear', () => draw(512, 256, (g, w, h) => {
    g.fillStyle = '#2a2a2c'; g.fillRect(0, 0, w, h);
    const rr = ((s) => () => ((s = (s * 16807) % 2147483647) / 2147483647))(7);
    for (let k = 0; k < 2500; k++) { const v = 30 + rr() * 26; g.fillStyle = `rgb(${v},${v},${v + 1})`; g.fillRect(rr() * w, rr() * h, 2, 2); }
    // the lane dash, foreshortened: narrow at the top, wider toward the camera
    g.fillStyle = '#c8c8c0'; g.beginPath(); g.moveTo(w / 2 - 2, 0); g.lineTo(w / 2 + 2, 0); g.lineTo(w / 2 + 5, h * 0.22); g.lineTo(w / 2 - 5, h * 0.22); g.fill();
    g.fillStyle = '#4a4a4a'; g.beginPath(); g.moveTo(0, h * 0.25); g.lineTo(w * 0.08, 0); g.lineTo(0, 0); g.fill();
  }));
  sb.add(5000, imageCard(near, 0, -5000 * (Math.tan(0.244) + Math.tan(0.611)) / 2, 5000 * 2.8, roadC, { H: 5000 * (Math.tan(0.611) - Math.tan(0.244)) }));
  // street lamps on both sides
  const lc = sb.emitter(lamp, lamp, 1);
  // luminaire luminance toward a pedestrian camera: a cobra-head / LED head seen ~65–75° off nadir sends
  // ~2–3 kcd our way, spread over its ~0.08 m² optic → 25–40 kcd/m² (bare LED dies inside are brighter, but the
  // refractor averages them)
  const Llamp = lamp === 'HPS' ? 3.0e4 : lamp === 'MERCURY' ? 2.5e4 : 4.0e4;
  for (const [d, side] of [[9000, 1], [16000, -1], [24000, 1], [34000, -1], [48000, 1], [70000, -1], [100000, 1]]) {
    sb.add(d, { type: 'lights', list: [{ X: side * 5500, Y: 4200, r: 160, comp: lc, L: Llamp, flicker: fl, opaque: true }] });
  }
  // traffic light, car head/tail lights, neon sign
  const red = sb.emitter('REDLED', 'REDLED', 1), grn = sb.emitter('GREENLED', 'GREENLED', 1), car = sb.emitter('LED5000', 'LED5000', 1);
  // 200 mm LED signal ≈ 300 cd on axis; low-beam headlights seen from above their cut-off ≈ 600 cd (ECE R112 zone III
  // limit 625 cd); tail lamps ≈ 12 cd
  sb.add(26000, { type: 'lights', list: [{ X: -3800, Y: 2200, r: 100, comp: p.signal === 'green' ? grn : red, L: 1e4, opaque: true }] });
  sb.add(30000, { type: 'lights', list: [{ X: -2300, Y: -800, r: 80, comp: car, L: 3e4, opaque: true }, { X: -900, Y: -800, r: 80, comp: car, L: 3e4, opaque: true }] });
  sb.add(45000, { type: 'lights', list: [{ X: 1400, Y: -700, r: 70, comp: red, L: 800, flicker: p.flicker ? { hz: 200, duty: 0.3 } : null, opaque: true }, { X: 2900, Y: -700, r: 70, comp: red, L: 800, flicker: p.flicker ? { hz: 200, duty: 0.3 } : null, opaque: true }] });
  const neonTex = cached('neon', () => draw(512, 160, (g, w, h) => {
    g.clearRect(0, 0, w, h); g.strokeStyle = '#ffffff'; g.lineWidth = 9; g.font = 'bold 110px sans-serif'; g.strokeText('OPEN', 40, 125);
  }));
  const neon = sb.emitter('NEON', 'NEON', 1);
  sb.add(20000, { type: 'image', X0: 2500, Y0: 1800, W: 2400, H: 750, tex: neonTex, mode: 'emit', compIdx: [neon, neon, neon], gain: 900 });
  sb.illum = ILLUMINANTS[lamp].spd;
  sb.focusDist = 30000;
  return sb.build();
}

// ------------------------------------------------------------------------------------------ screen close-up
const DEVICES = {
  phone: { name: 'Phone (6.1", 460 ppi)', w: 70.6, h: 152.9, px: [1170, 2532], content: [390, 844] },
  tablet: { name: 'Tablet (11", 264 ppi)', w: 160, h: 230, px: [1668, 2388], content: [556, 796] },
  monitor: { name: 'Monitor (27" 4K, 163 ppi)', w: 597, h: 336, px: [3840, 2160], content: [960, 540] },
  tv: { name: 'TV (65" 4K, 68 ppi)', w: 1439, h: 809, px: [3840, 2160], content: [960, 540] },
};
function contentDraw(kind) {
  return { photo: drawPhoto, text: (g, w, h) => drawText(g, w, h), bars: drawBars, white: (g, w, h) => { g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); }, ui: drawUI, dark: (g, w, h) => drawText(g, w, h, { bg: '#000', fg: '#ddd' }) }[kind] || drawPhoto;
}
function buildScreen(p, ctx) {
  const sb = new SceneBuilder('screen', p);
  const dev = DEVICES[p.device || 'monitor'];
  const [pxW, pxH] = dev.px;
  const fill = p.fill ?? 0.8;
  const d = (dev.w / fill) / (2 * ctx.hTan);
  const amb = sb.reflect('TRI', p.ambient ?? 150, ':room');
  const room = cached('room', () => draw(1024, 640, drawRoom));
  sb.add(d + 1500, imageCard(room, 0, 0, 2 * (d + 1500) * ctx.hTan * 1.4, amb));
  // bezel
  const bez = cached('bezel', () => draw(16, 16, (g) => { g.fillStyle = '#0b0b0c'; g.fillRect(0, 0, 16, 16); }));
  const bw = dev.w * 1.04 + 6, bh = dev.h * 1.04 + 6;
  sb.add(d, imageCard(bez, 0, 0, bw, amb, { H: bh }));
  const comp = sb.display(p.tech || 'oled', p.layout || 'diamond', p.nits ?? 300);
  const [cw, ch] = dev.content;
  const content = cached(`content:${p.content}:${cw}x${ch}`, () => displayContent(cw, ch, contentDraw(p.content || 'photo')));
  sb.add(d, {
    type: 'display', wPx: pxW, hPx: pxH, pitch: dev.w / pxW, layout: p.layout || 'diamond', content, cw, ch,
    X0: -dev.w / 2, Y0: dev.h / 2, compIndex: comp, flicker: p.pwmHz > 0 ? { hz: p.pwmHz, duty: p.pwmDuty ?? 0.5 } : null,
  });
  sb.focusDist = d;
  sb.illum = ILLUMINANTS.D65.spd;
  sb.notes.push(`${dev.name} at ${(d / 1000).toFixed(2)} m, pixel pitch ${(dev.w / pxW * 1000).toFixed(0)} µm.`);
  return sb.build();
}

// ------------------------------------------------------------------------------------------ UDC selfie
function buildSelfie(p, ctx) {
  const sb = new SceneBuilder('selfie', p);
  const d = p.distance ?? 450;
  const room = sb.reflect('LED4000', p.lux ?? 250, ':room');
  const wall = cached('room', () => draw(1024, 640, drawRoom));
  const dw = 3200;
  sb.add(dw, imageCard(wall, 0, 0, 2 * dw * ctx.hTan * 1.3, room));
  if (p.window !== false) {
    const sky = sb.emitter('D65', 'D65', 1);
    const wt = cached('win', () => draw(64, 64, (g) => { g.fillStyle = '#fff'; g.fillRect(0, 0, 64, 64); g.fillStyle = '#000'; g.fillRect(30, 0, 4, 64); g.fillRect(0, 30, 64, 4); }));
    sb.add(dw - 10, { type: 'image', X0: -dw * ctx.hTan * 0.95, Y0: dw * ctx.vTan * 0.5, W: 900, H: 1100, tex: wt, mode: 'emit', compIdx: [sky, sky, sky], gain: (p.windowNits ?? 4000) / 3 });
  }
  if (p.ceiling !== false) {
    const led = sb.emitter('LED4000', 'LED4000', 1);
    const L = p.lampNits ?? 2.5e4;
    sb.add(2600, { type: 'lights', list: [-1, 1].map((s) => ({ X: s * 2600 * ctx.hTan * 0.45, Y: 2600 * ctx.vTan * 0.75, r: 90, comp: led, L, opaque: true })) });
    sb.add(4200, { type: 'lights', list: [{ X: 4200 * ctx.hTan * 0.1, Y: 4200 * ctx.vTan * 0.8, r: 90, comp: led, L, opaque: true }] });
  }
  const person = cached('person', () => draw(900, 1100, (g, w, h) => drawPerson(g, w, h)));
  const face = sb.reflect('LED4000', p.lux ?? 250, ':room');
  const pw = 2 * d * ctx.hTan * 0.75;
  sb.add(d, imageCard(person, 0, -d * ctx.vTan * 0.12, pw, face));
  sb.focusDist = d;
  sb.illum = ILLUMINANTS.LED4000.spd;
  return sb.build();
}

// ------------------------------------------------------------------------------------------ teleprompter
function buildPrompter(p, ctx) {
  const sb = new SceneBuilder('prompter', p);
  const R = p.reflect ?? 0.3, T = (1 - R) * 0.92; // beam-splitter glass
  const nits = p.nits ?? 1000;
  if ((p.view || 'camera') === 'camera') {
    // camera behind the glass sees the presenter through it
    const d = p.distance ?? 2500;
    const studio = sb.reflect('LED5000', 900, ':studio');
    const bg = cached('studioBg', () => draw(512, 320, (g, w, h) => { const gr = g.createRadialGradient(w / 2, h / 2, 10, w / 2, h / 2, w * 0.7); gr.addColorStop(0, '#3a4f6e'); gr.addColorStop(1, '#101824'); g.fillStyle = gr; g.fillRect(0, 0, w, h); }));
    sb.add(d + 2000, { ...imageCard(bg, 0, 0, 2 * (d + 2000) * ctx.hTan * 1.3, studio), gain: T });
    const person = cached('person', () => draw(900, 1100, (g, w, h) => drawPerson(g, w, h)));
    sb.add(d, { ...imageCard(person, 0, -d * ctx.vTan * 0.1, 2 * d * ctx.hTan * 0.7, studio), gain: T });
    // the glass also reflects the dark hood interior lit by the prompter monitor (faint veil)
    const veil = sb.emitter('LED5000', 'LED5000', 1);
    sb.add(300, { type: 'image', additive: true, X0: -1e5, Y0: 1e5, W: 2e5, H: 2e5, tex: { w: 1, h: 1, data: new Uint8ClampedArray([255, 255, 255, 255]) }, mode: 'emit', compIdx: [veil, veil, veil], gain: (R * nits * 0.004) / 3 });
    sb.focusDist = d;
    sb.notes.push(`Glass transmits ${(T * 100).toFixed(0)}% (beam splitter reflectance ${(R * 100).toFixed(0)}%).`);
  } else {
    // presenter's view: reflected (mirror-corrected) script + ghost from the glass back surface, hood + lens behind
    const dg = p.distance ?? 2500, dm = 350;
    const dv = dg + dm;
    const text = cached('prompt', () => draw(1600, 900, (g, w, h) => drawText(g, w, h, { bg: '#000', fg: '#fff', size: 72, text: 'Good evening and welcome. This is the presenter view of a teleprompter: the script on a monitor below is reflected by the angled glass, while the camera looks straight through it from behind. ' })));
    const tc = sb.emitter('LED5000', 'LED5000', 1);
    const tw = 2 * dv * ctx.hTan * 0.8;
    const hood = sb.reflect('LED5000', 40, ':hood');
    const hoodTex = cached('hood', () => draw(512, 512, (g, w, h) => { g.fillStyle = '#060606'; g.fillRect(0, 0, w, h); g.fillStyle = '#111'; g.beginPath(); g.arc(w / 2, h / 2, w * 0.2, 0, Math.PI * 2); g.fill(); g.fillStyle = '#1d2a44'; g.beginPath(); g.arc(w / 2, h / 2, w * 0.12, 0, Math.PI * 2); g.fill(); g.fillStyle = '#6a7fb0'; g.beginPath(); g.arc(w * 0.47, h * 0.47, w * 0.025, 0, Math.PI * 2); g.fill(); }));
    sb.add(dg + 300, { ...imageCard(hoodTex, 0, 0, 2 * (dg + 300) * ctx.hTan * 1.2, hood), gain: T });
    const tcard = { type: 'image', X0: -tw / 2, Y0: tw * 0.28, W: tw, H: tw * 0.5625, tex: text, mode: 'emit', compIdx: [tc, tc, tc] };
    sb.add(dv, { ...tcard, gain: (R * nits) / 3 });
    // second-surface reflection: weaker, offset by the glass thickness
    const thick = p.glass ?? 4, n = 1.52, th = Math.PI / 4;
    const off = 2 * thick * Math.tan(Math.asin(Math.sin(th) / n)) * Math.cos(th);
    const R2 = 0.04 * T * T;
    sb.add(dv + 2 * thick / n, { ...tcard, Y0: tcard.Y0 - off, gain: (R2 * nits) / 3 });
    sb.focusDist = dv;
    sb.notes.push(`Ghost offset ${off.toFixed(1)} mm from the glass back surface (${thick} mm thick).`);
  }
  sb.illum = ILLUMINANTS.LED5000.spd;
  return sb.build();
}

// ------------------------------------------------------------------------------------------ mirrors
function buildMirror(p, ctx) {
  const sb = new SceneBuilder('mirror', p);
  if ((p.mode || 'infinity') === 'infinity') {
    // LED ring between a half-silvered front mirror and a full back mirror: a tunnel of reflections
    const D = p.distance ?? 600, gap = p.gap ?? 40;
    const Rf = p.front ?? 0.7, Rb = 0.95, Tf = 1 - Rf - 0.03;
    const led = sb.emitter(p.color || 'cool', p.color === 'warm' ? 'LED2700' : p.color === 'blue' ? 'BLUELED' : 'LED5000', 1);
    const wallC = sb.reflect('LED2700', 30, ':wall');
    sb.add(D + 3000, { type: 'uniform', comps: { [wallC[0]]: 0.3, [wallC[1]]: 0.3, [wallC[2]]: 0.3 } });
    const ring = 2 * D * ctx.vTan * 0.38, nLed = 28;
    const nImg = p.images ?? 12;
    for (let m = nImg - 1; m >= 0; m--) {
      const I = Tf * Math.pow(Rb, Math.ceil(m / 2)) * Math.pow(Rf, Math.floor(m / 2));
      const depth = D + gap / 2 + m * gap;
      const list = [];
      for (let i = 0; i < nLed; i++) { const a = (2 * Math.PI * i) / nLed; list.push({ X: Math.cos(a) * ring, Y: Math.sin(a) * ring, r: 2.5, comp: led, L: 2e5 * I }); }
      sb.add(depth, { type: 'lights', list });
    }
    // mirror frame (dark) occluding the edge
    const frame = cached('frame', () => draw(512, 512, (g, w, h) => { g.fillStyle = '#151515'; g.fillRect(0, 0, w, h); g.clearRect(w * 0.12, h * 0.12, w * 0.76, h * 0.76); }));
    sb.add(D, imageCard(frame, 0, 0, ring * 2.6, wallC, { H: ring * 2.6 }));
    sb.focusDist = D + gap / 2;
    sb.notes.push('Each ring is a reflection one round-trip deeper: watch focus and depth of field.');
  } else {
    // night photo through a double-glazed window: street outside + 4 reflections of the room lamps behind you
    const D = p.distance ?? 1500;
    const outside = buildNight({ lamp: 'LED4000' }, ctx);
    const tOut = 0.85;
    outside.comps.forEach((c) => sb.comp(c.key, c.spd, c.label));
    for (const L of outside.layers) for (const card of L.cards) {
      const c = { ...card };
      if (c.type === 'lights') c.list = c.list.map((x) => ({ ...x, comp: sb.compKeys.get(outside.comps[x.comp].key), L: x.L * tOut }));
      else if (c.type === 'image') { c.compIdx = c.compIdx.map((k) => sb.compKeys.get(outside.comps[k].key)); c.gain = (c.gain ?? 1) * tOut; }
      else if (c.type === 'gradient') c.stops = c.stops.map(([y, o]) => [y, Object.fromEntries(Object.entries(o).map(([k, v]) => [sb.compKeys.get(outside.comps[+k].key), v * tOut]))]);
      sb.add(L.d, c);
    }
    // room lamps 2 m behind the camera: reflections appear at 2D + 2000 depth from four glass surfaces
    const lampC = sb.emitter('A', 'A', 1);
    const theta = ((p.angle ?? 12) * Math.PI) / 180, gapG = 16, tG = 4;
    const surfaces = [0, tG, tG + gapG, 2 * tG + gapG];
    const R = [0.04, 0.04 * 0.92 * 0.92, 0.04 * 0.85, 0.04 * 0.8];
    surfaces.forEach((z, i) => {
      const depth = 2 * (D + z) + 2000;
      const shift = 2 * z * Math.tan(theta);
      sb.add(depth, { type: 'lights', list: [[-600, 900], [700, 1100], [100, -300]].map(([x, y]) => ({ X: x + shift, Y: y, r: 45, comp: lampC, L: 3e5 * R[i] })) });
    });
    sb.focusDist = 30000;
    sb.illum = ILLUMINANTS.LED4000.spd;
    sb.notes.push('Each lamp behind you reflects from all 4 glass surfaces of the double-glazed window.');
  }
  return sb.build();
}

// ------------------------------------------------------------------------------------------ sun & trees
function buildSun(p, ctx) {
  const sb = new SceneBuilder('sun', p);
  const far = 1e9;
  const sky = sb.emitter('SKY', 'SKY', 1), haze = sb.emitter('SUN', 'SUN', 1);
  sb.add(far, { type: 'gradient', stops: [[far * 2, { [sky]: 3000 }], [far * 0.2, { [sky]: 5000, [haze]: 1500 }], [0, { [sky]: 6000, [haze]: 3000 }], [-far, { [sky]: 6000, [haze]: 3000 }]] });
  const pos = { inframe: [0.45, 0.45], behind: [-0.1, 0.35], outside: [1.18, 0.75], corner: [0.85, 0.75] }[p.position || 'behind'] || [0.3, 0.4];
  const sx = pos[0] * ctx.hTan, sy = pos[1] * ctx.vTan;
  const sun = sb.emitter('SUN', 'SUN', 1);
  sb.add(far * 0.999, { type: 'lights', list: [{ X: sx * far * 0.999, Y: sy * far * 0.999, r: Math.tan((0.2665 * Math.PI) / 180) * far * 0.999, comp: sun, L: (p.sunNits ?? 1.6e9), opaque: true }] });
  // hills / field
  const land = sb.reflect('SUN', 100000, ':land');
  const hills = cached('hills', () => draw(2048, 512, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    const r = rng(4);
    for (let k = 0; k < 3; k++) {
      g.fillStyle = ['#56705f', '#3d6a33', '#2f5a24'][k];
      g.beginPath(); g.moveTo(0, h);
      for (let x = 0; x <= w; x += 16) g.lineTo(x, h * (0.25 + 0.2 * k) - Math.sin((x / w) * (4 + 3 * k) + k * 2) * h * 0.08 - r() * 4);
      g.lineTo(w, h); g.fill();
    }
    for (let i = 0; i < 4000; i++) { g.fillStyle = r() < 0.5 ? '#6f8d3c' : '#2c4a1e'; g.fillRect(r() * w, h * (0.6 + 0.4 * r()), 2, 3); }
  }));
  const dl = 400000;
  sb.add(dl, imageCard(hills, 0, -dl * ctx.vTan * 0.45, 2 * dl * ctx.hTan * 1.6, land, { H: dl * ctx.vTan * 1.1 }));
  if (p.tree !== false) {
    const tree = cached('tree', () => draw(1024, 1024, (g, w, h) => drawTree(g, w, h)));
    const dt = p.treeDist ?? 25000;
    sb.add(dt, imageCard(tree, sx * dt + dt * ctx.hTan * 0.12, sy * dt - dt * ctx.vTan * 0.7, dt * ctx.hTan * 2.2, land, { H: dt * ctx.hTan * 2.2 }));
  }
  sb.focusDist = 400000;
  sb.illum = ILLUMINANTS.SUN.spd;
  return sb.build();
}

// ------------------------------------------------------------------------------------------ bokeh still life
function buildBokeh(p, ctx) {
  const sb = new SceneBuilder('bokeh', p);
  const ds = p.subject ?? 1200, dl = p.lightsDist ?? 6000;
  const lamp = sb.reflect('LED2700', 4, ':room');
  sb.add(dl + 3000, { type: 'uniform', comps: { [lamp[0]]: 0.35, [lamp[1]]: 0.3, [lamp[2]]: 0.25 } });
  const r = rng(7);
  const colors = p.colors === 'multi' ? ['REDLED', 'GREENLED', 'BLUELED', 'AMBERLED', 'LED2700'] : ['LED2700'];
  const comps = colors.map((c) => sb.emitter(c, c, 1));
  for (const [depth, n] of [[dl, 70], [dl * 1.5, 70]]) {
    const list = [];
    const Wd = 2 * depth * ctx.hTan * 1.1, Hd = 2 * depth * ctx.vTan;
    for (let s = 0; s < 3; s++) {
      const y0 = (r() - 0.2) * Hd * 0.5, sag = Hd * (0.1 + 0.15 * r());
      for (let i = 0; i < n / 3; i++) {
        const t = i / (n / 3 - 1), x = (t - 0.5) * Wd, y = y0 - sag * 4 * t * (1 - t);
        list.push({ X: x, Y: y, r: 2.5, comp: comps[Math.floor(r() * comps.length)], L: 2e5 * (0.6 + 0.8 * r()) });
      }
    }
    sb.add(depth, { type: 'lights', list });
  }
  // subject: a person or a still life on a table
  const key = sb.reflect('A', p.lux ?? 120, ':subject');
  if ((p.subjectKind || 'person') === 'person') {
    const person = cached('person', () => draw(900, 1100, (g, w, h) => drawPerson(g, w, h, { shirt: '#7a2e2e' })));
    sb.add(ds, imageCard(person, -ds * ctx.hTan * 0.25, -ds * ctx.vTan * 0.15, 2 * ds * ctx.hTan * 0.6, key));
  } else {
    const still = cached('still', () => draw(1024, 1024, (g, w, h) => {
      g.clearRect(0, 0, w, h);
      g.fillStyle = '#e8e2d6'; roundRect(g, w * 0.3, h * 0.45, w * 0.32, h * 0.45, 30); g.fill();
      g.strokeStyle = '#e8e2d6'; g.lineWidth = 34; g.beginPath(); g.arc(w * 0.64, h * 0.64, w * 0.08, -1.2, 1.2); g.stroke();
      g.fillStyle = '#c03b35'; g.beginPath(); g.arc(w * 0.46, h * 0.26, w * 0.1, 0, 7); g.fill();
      g.strokeStyle = '#3b6d2a'; g.lineWidth = 10; g.beginPath(); g.moveTo(w * 0.46, h * 0.34); g.lineTo(w * 0.46, h * 0.5); g.stroke();
      g.fillStyle = '#5c3a21'; g.fillRect(0, h * 0.9, w, h * 0.1);
    }));
    sb.add(ds, imageCard(still, -ds * ctx.hTan * 0.2, -ds * ctx.vTan * 0.1, 2 * ds * ctx.hTan * 0.7, key));
  }
  sb.focusDist = ds;
  sb.illum = ILLUMINANTS.A.spd;
  return sb.build();
}

// ------------------------------------------------------------------------------------------ uploaded photo
function buildUpload(p, ctx, assets) {
  const sb = new SceneBuilder('upload', p);
  const img = assets?.image || cached('defaultPhoto', () => draw(1200, 800, drawPhoto));
  const d = (p.distance ?? 2) * 1000;
  if ((p.mode || 'print') === 'print') {
    const refl = sb.reflect(p.illum || 'D65', p.lux ?? 1000);
    sb.add(d + 800, { type: 'uniform', comps: { [refl[0]]: 0.1, [refl[1]]: 0.1, [refl[2]]: 0.1 } });
    sb.add(d, imageCard(img, 0, 0, 2 * d * ctx.hTan * (p.fill ?? 0.9), refl));
  } else {
    // shown on a screen: full sub-pixel simulation
    const W = 2 * d * ctx.hTan * (p.fill ?? 0.9);
    const ppi = p.ppi ?? 110, pitch = 25.4 / ppi;
    const wPx = Math.round(W / pitch), hPx = Math.round((wPx * img.h) / img.w);
    const cw = Math.min(img.w, 1280), ch = Math.round((cw * img.h) / img.w);
    const content = displayContent(cw, ch, (g) => { const cv = new OffscreenCanvas(img.w, img.h); cv.getContext('2d').putImageData(new ImageData(img.data, img.w, img.h), 0, 0); g.drawImage(cv, 0, 0, cw, ch); });
    const comp = sb.display(p.tech || 'lcd', p.layout || 'rgb-stripe', p.nits ?? 250);
    sb.add(d, { type: 'display', wPx, hPx, pitch, layout: p.layout || 'rgb-stripe', content, cw, ch, X0: -W / 2, Y0: (hPx * pitch) / 2, compIndex: comp });
    sb.illum = ILLUMINANTS.D65.spd;
  }
  sb.focusDist = d;
  return sb.build();
}

// ------------------------------------------------------------------------------------------ registry
const ILLUM_OPTS = opt({ D65: 'Daylight 6500K', SUN: 'Sun 5000K', A: 'Tungsten', LED4000: 'LED 4000K', LED2700: 'Warm LED', TRI: 'Fluorescent', HPS: 'Sodium' });
export const SCENES = [
  {
    id: 'chart', name: 'Test chart', desc: 'Resolution & colour chart: slanted edges, Siemens stars, frequency sweeps, colour checker, grey scale and fine print on a grey wall. (The 3D Test lab version uses measured patch spectra.)', build: buildChart,
    params: [
      { key: 'distance', label: 'Distance (m)', type: 'range', min: 0.3, max: 10, step: 0.1, def: 2 },
      { key: 'fill', label: 'Chart size in frame', type: 'range', min: 0.2, max: 3, step: 0.05, def: 0.9 },
      { key: 'illum', label: 'Light', type: 'select', options: ILLUM_OPTS, def: 'D65' },
      { key: 'lux', label: 'Illuminance (lux)', type: 'log', min: 1, max: 100000, def: 500 },
    ],
  },
  {
    id: 'night', name: 'Night street', desc: 'Street lamps, car lights, neon and a moon: flare, starbursts, ghosts and noise.', build: buildNight,
    params: [
      { key: 'lamp', label: 'Street lamps', type: 'select', options: opt({ LED4000: 'LED 4000K', HPS: 'Sodium (orange)', MERCURY: 'Mercury vapour', LED2700: 'Warm LED' }), def: 'LED4000' },
      { key: 'signal', label: 'Traffic light', type: 'select', options: opt({ red: 'Red', green: 'Green' }), def: 'red' },
      { key: 'flicker', label: 'Lights flicker (100 Hz PWM)', type: 'bool', def: false },
    ],
  },
  {
    id: 'screen', name: 'Screen close-up', desc: 'A phone / monitor / TV simulated sub-pixel by sub-pixel: moiré, PWM banding, colour.', build: buildScreen,
    params: [
      { key: 'device', label: 'Device', type: 'select', options: Object.entries(DEVICES).map(([value, d]) => ({ value, label: d.name })), def: 'monitor' },
      { key: 'tech', label: 'Panel technology', type: 'select', options: Object.entries(PANEL_TECH).map(([value, d]) => ({ value, label: d.name })), def: 'oled' },
      { key: 'layout', label: 'Sub-pixel layout', type: 'select', options: Object.entries(LAYOUTS).map(([value, d]) => ({ value, label: d.name })), def: 'diamond' },
      { key: 'content', label: 'Showing', type: 'select', options: opt({ photo: 'Photo', text: 'Text', bars: 'Test bars', ui: 'Home screen', white: 'Full white', dark: 'Dark mode text' }), def: 'photo' },
      { key: 'fill', label: 'Screen size in frame', type: 'range', min: 0.1, max: 6, step: 0.05, def: 0.8 },
      { key: 'nits', label: 'Brightness (nits)', type: 'log', min: 5, max: 2000, def: 300 },
      { key: 'pwmHz', label: 'PWM dimming (Hz, 0 = DC)', type: 'range', min: 0, max: 2000, step: 10, def: 0 },
      { key: 'pwmDuty', label: 'PWM duty cycle', type: 'range', min: 0.05, max: 1, step: 0.05, def: 0.5 },
      { key: 'ambient', label: 'Room light (lux)', type: 'log', min: 1, max: 2000, def: 150 },
    ],
  },
  {
    id: 'selfie', name: 'Selfie / video call', desc: 'A person at arm\'s length with ceiling lights and a window - made for under-display cameras.', build: buildSelfie,
    params: [
      { key: 'distance', label: 'Face distance (mm)', type: 'range', min: 200, max: 1500, step: 10, def: 450 },
      { key: 'lux', label: 'Room light (lux)', type: 'log', min: 5, max: 2000, def: 250 },
      { key: 'ceiling', label: 'Ceiling lights in view', type: 'bool', def: true },
      { key: 'lampNits', label: 'Ceiling light brightness (nits)', type: 'log', min: 1000, max: 1e6, def: 25000 },
      { key: 'window', label: 'Bright window', type: 'bool', def: true },
    ],
  },
  {
    id: 'prompter', name: 'Teleprompter', desc: 'Presenter seen through a beam-splitter glass, or the presenter\'s view of the reflected script (with its ghost).', build: buildPrompter,
    params: [
      { key: 'view', label: 'Point of view', type: 'select', options: opt({ camera: 'Camera behind the glass', talent: 'Presenter reading the glass' }), def: 'camera' },
      { key: 'reflect', label: 'Glass reflectance', type: 'range', min: 0.04, max: 0.7, step: 0.01, def: 0.3 },
      { key: 'nits', label: 'Prompter monitor (nits)', type: 'log', min: 100, max: 3000, def: 1000 },
      { key: 'glass', label: 'Glass thickness (mm)', type: 'range', min: 1, max: 10, step: 0.5, def: 4 },
      { key: 'distance', label: 'Presenter distance (mm)', type: 'range', min: 800, max: 6000, step: 50, def: 2500 },
    ],
  },
  {
    id: 'mirror', name: 'Mirrors & glass', desc: 'Infinity mirror tunnel, or shooting through a double-glazed window at night (reflection ghosts).', build: buildMirror,
    params: [
      { key: 'mode', label: 'Setup', type: 'select', options: opt({ infinity: 'Infinity mirror', window: 'Through a window at night' }), def: 'infinity' },
      { key: 'distance', label: 'Distance (mm)', type: 'range', min: 200, max: 3000, step: 10, def: 600 },
      { key: 'gap', label: 'Mirror spacing (mm)', type: 'range', min: 10, max: 150, step: 1, def: 40 },
      { key: 'front', label: 'Front mirror reflectance', type: 'range', min: 0.3, max: 0.95, step: 0.01, def: 0.7 },
      { key: 'color', label: 'LED colour', type: 'select', options: opt({ cool: 'Cool white', warm: 'Warm white', blue: 'Blue' }), def: 'cool' },
      { key: 'angle', label: 'Window angle (deg)', type: 'range', min: 0, max: 40, step: 1, def: 12 },
    ],
  },
  {
    id: 'sun', name: 'Sun & trees', desc: 'The sun (1.6 billion nits) through branches: sunstars, ghosts, veiling glare, sensor clipping.', build: buildSun,
    params: [
      { key: 'position', label: 'Sun position', type: 'select', options: opt({ behind: 'Behind the tree', inframe: 'In frame, clear', corner: 'Near the corner', outside: 'Just outside the frame' }), def: 'behind' },
      { key: 'tree', label: 'Tree', type: 'bool', def: true },
      { key: 'treeDist', label: 'Tree distance (mm)', type: 'log', min: 2000, max: 100000, def: 25000 },
    ],
  },
  {
    id: 'bokeh', name: 'Bokeh & fairy lights', desc: 'Subject in front of strings of tiny LEDs: bokeh shapes from the aperture, onion rings from aspheres, colour fringes.', build: buildBokeh,
    params: [
      { key: 'subjectKind', label: 'Subject', type: 'select', options: opt({ person: 'Person', still: 'Still life' }), def: 'person' },
      { key: 'subject', label: 'Subject distance (mm)', type: 'range', min: 300, max: 5000, step: 10, def: 1200 },
      { key: 'lightsDist', label: 'Lights distance (mm)', type: 'range', min: 1500, max: 30000, step: 100, def: 6000 },
      { key: 'colors', label: 'Light colours', type: 'select', options: opt({ warm: 'Warm white', multi: 'Multicolour' }), def: 'warm' },
      { key: 'lux', label: 'Subject light (lux)', type: 'log', min: 5, max: 2000, def: 120 },
    ],
  },
  {
    id: 'upload', name: 'Your photo', desc: 'Upload a picture: as a print lit by a lamp, or shown on a screen with real sub-pixels.', build: buildUpload,
    params: [
      { key: 'mode', label: 'Show it as', type: 'select', options: opt({ print: 'Printed photo', screen: 'On a screen' }), def: 'print' },
      { key: 'distance', label: 'Distance (m)', type: 'range', min: 0.2, max: 10, step: 0.05, def: 2 },
      { key: 'fill', label: 'Size in frame', type: 'range', min: 0.2, max: 3, step: 0.05, def: 0.9 },
      { key: 'illum', label: 'Light (print)', type: 'select', options: ILLUM_OPTS, def: 'D65' },
      { key: 'lux', label: 'Illuminance (lux)', type: 'log', min: 1, max: 100000, def: 1000 },
      { key: 'ppi', label: 'Screen ppi', type: 'range', min: 40, max: 500, step: 1, def: 110 },
      { key: 'layout', label: 'Sub-pixels', type: 'select', options: Object.entries(LAYOUTS).map(([value, d]) => ({ value, label: d.name })), def: 'rgb-stripe' },
      { key: 'tech', label: 'Panel', type: 'select', options: Object.entries(PANEL_TECH).map(([value, d]) => ({ value, label: d.name })), def: 'lcd' },
    ],
  },
];

export function sceneDefaults(id) {
  const s = SCENES.find((x) => x.id === id);
  return Object.fromEntries(s.params.map((p) => [p.key, p.def]));
}
export function buildScene(id, params, ctx, assets) {
  const s = SCENES.find((x) => x.id === id);
  return s.build({ ...sceneDefaults(id), ...params }, ctx, assets);
}
