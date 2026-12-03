// Test lab: the Camera Lab chart in a dark room, lit by two lights at 45° (the standard copy-stand geometry that
// keeps reflections of the lights out of the lens). Illuminance on the chart is set in lux; everything else follows.
import { Scene3D } from './kit3d.js';
import { addTestChart, CHART_W, CHART_H } from '../scenes/testchart.js';

const LIGHTS = { D50: 'D50 daylight simulator', LED5000: 'Cool LED 5000 K', TRI: 'Fluorescent tubes', HALOGEN: 'Halogen 3200 K', A: 'Tungsten 2856 K', LED2700: 'Warm LED 2700 K' };

export const LAB_SCENES = {
  lab: {
    name: 'Test lab (resolution & colour chart)',
    params: {
      light: { type: 'select', label: 'Lights', options: LIGHTS, value: 'D50' },
      lux: { type: 'select', label: 'Light on the chart', options: { 2000: '2000 lux (bright studio)', 1000: '1000 lux (test lab)', 300: '300 lux (office)', 50: '50 lux (dim living room)', 5: '5 lux (very dark)' }, value: '1000' },
    },
    build(p) {
      const S = new Scene3D('lab', p);
      const lux = +p.lux || 1000;
      const C = [0, 1300, 0];
      // dark, matte room so stray light stays low (black velvet walls, grey floor)
      const velvet = S.mat({ reflectance: 0.025 }), floorM = S.mat({ reflectance: 0.07 }), ceilM = S.mat({ reflectance: 0.05 });
      const X0 = 3200, Z0 = -6500, Z1 = 1200, HH = 3200;
      S.floor([0, 0, (Z0 + Z1) / 2], [2 * X0, Z1 - Z0], floorM);
      S.quad([0, HH, (Z0 + Z1) / 2], [2 * X0, Z1 - Z0], ceilM, [0, 90, 0]);
      S.quad([0, HH / 2, Z1], [2 * X0, HH], velvet);
      S.quad([-X0, HH / 2, (Z0 + Z1) / 2], [Z1 - Z0, HH], velvet, [-90, 0, 0]);
      S.quad([X0, HH / 2, (Z0 + Z1) / 2], [Z1 - Z0, HH], velvet, [90, 0, 0]);
      S.quad([0, HH / 2, Z0], [2 * X0, HH], velvet, [180, 0, 0]);
      // chart on a black mounting board and a stand
      const board = S.mat({ reflectance: 0.03 });
      S.box([C[0], C[1], C[2] + 12], [CHART_W + 120, CHART_H + 120, 20], board);
      const steel = S.mat({ kind: 'metal', metal: 'steel', rough: 0.35 });
      S.post(-250, 0, 40, 18, C[1] - CHART_H / 2 - 60, steel);
      S.post(250, 0, 40, 18, C[1] - CHART_H / 2 - 60, steel);
      S.chart = addTestChart(S, C);
      // two lights at 45°, 2.2 m from the chart centre, aimed at it
      const D = 2200, A = 900;
      const nits = (lux * (D / 1000) ** 2) / (2 * (A / 1000) ** 2 * Math.SQRT1_2);
      for (const s of [-1, 1]) {
        const pos = [C[0] + s * D * Math.SQRT1_2, C[1], C[2] - D * Math.SQRT1_2];
        S.panel(pos, [A, A], [s * 135, 0, 0], { nits, spd: p.light || 'D50' });
        // light housing behind the diffuser
        S.box([pos[0] + s * 180 * Math.SQRT1_2, pos[1], pos[2] - 180 * Math.SQRT1_2], [A + 60, A + 60, 300], board, [s * 135, 0, 0]);
        S.post(pos[0] + s * 250 * Math.SQRT1_2, 0, pos[2] - 250 * Math.SQRT1_2, 15, C[1] - A / 2 - 40, steel);
      }
      S.view('Chart, filling the frame', [0, C[1], -2000], 0, 0, { fit: { center: C, w: CHART_W, h: CHART_H, margin: 1.05 } });
      S.view('Centre star, close up', [0, C[1], -800], 0, 0, { fit: { center: [C[0], C[1] + 165, C[2]], w: 240, h: 160, margin: 1.0 } });
      S.view('Bottom-right corner', [0, C[1], -2000], 0, 0, { fit: { center: [C[0] + 330, C[1] - 210, C[2]], w: 300, h: 200, margin: 1.0 } });
      S.view('Lab set-up', [-1600, 1700, -4300], 20, -4, { focus: 4500 });
      S.notes.push(`${lux} lux on the chart from two ${LIGHTS[p.light] || p.light} panels at 45°. The colour patches use the measured reflectance spectra of a real ColorChecker, so colour errors come from the camera, not the chart. Open "Chart measurements" for sharpness (MTF), colour (ΔE) and noise.`);
      return S.build();
    },
  },
};
