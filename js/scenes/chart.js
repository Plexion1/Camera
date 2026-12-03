// Test chart on a grey wall (2D scene): the Camera Lab resolution & colour chart (see testchart.js).
import { SceneBuilder, imageCard } from './kit.js';
import { testChartTexture, CHART_W, CHART_H } from './testchart.js';

/** the chart drawing used where a chart hangs in other scenes */
export function chartTexture(w = 1600) { return testChartTexture(w); }

export function buildChart(p, ctx) {
  const sb = new SceneBuilder('chart', p);
  const d = (p.distance ?? 2) * 1000;
  const refl = sb.reflect(p.illum || 'D65', p.lux ?? 500);
  const wall = 0.18;
  sb.add(d + 600, { type: 'uniform', comps: { [refl[0]]: wall, [refl[1]]: wall, [refl[2]]: wall } });
  const tex = testChartTexture(2400);
  // fill the frame's width or height, whichever limits
  const fill = p.fill ?? 0.9;
  const W = Math.min(2 * d * ctx.hTan * fill, 2 * d * ctx.vTan * fill * (CHART_W / CHART_H));
  sb.add(d, imageCard(tex, 0, 0, W, refl, { H: (W * CHART_H) / CHART_W }));
  sb.focusDist = d;
  const s = W / CHART_W;
  const out = sb.build();
  // where the chart is, for the measurement panel (camera at the origin looking +Z)
  out.chart = { center: [0, 0, d], right: [s, 0, 0], up: [0, s, 0], W: CHART_W, H: CHART_H, texLimited: (CHART_W / tex.w) };
  return out;
}
