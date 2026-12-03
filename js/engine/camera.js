// Derive everything the renderer needs from a camera configuration: compiled lens (with protector),
// focus, pupils, spectral channels in electrons, transmission, field tables (distortion, lateral colour,
// relative illumination, residual field blur) and handy readouts.
import { buildLens, setFNumber, focusBest, focusAt, paraxial, idealScale, chiefHeight, pupilGrid, objectPoint, rmsSpot, lensTransmission, mediaIndices, coatingReflectance, cloneSpec } from './lens.js';
import { withProtector, withPanel, pinholeSpec } from './lenses.js';
import { panelOptics } from './stack.js';
import { lensScatter } from './scatter.js';
import { makeIris, irisAreaFraction, udcTransmission, udcPadFraction, UDC_PANELS } from './aperture.js';
import { buildChannels, pitchOf, isoGain, readNoiseAt } from './sensor.js';
import { LAMBDA, NL, DL, H_PLANCK, C_LIGHT, sample } from './spectra.js';
import { SPOT_LAMBDAS, spotWeights } from './optics.js';

/**
 * cam = {
 *   body: {...},
 *   lens: { spec, fNumber, focusDist (mm from entrance pupil; Infinity ok), pinhole: {D, f} | null },
 *   iris: { shape, blades, roundness, rotation, custom },
 *   protector: { type, gap, thickness, dirt: {smudge, smudgeAngle, scratches, dust, seed} },
 *   udc: { panel: key|null, displayOn, nits, pwmHz, pwmDuty, leak },
 * }
 */
export function deriveCamera(cam) {
  const body = cam.body;
  const pinhole = !!cam.lens.pinhole;
  const baseSpec = pinhole ? pinholeSpec(cam.lens.pinhole.D, cam.lens.pinhole.f) : cam.lens.spec;
  // under-display camera: the panel's layer stack sets its colour, loss and reflections
  const udc = !pinhole && cam.udc?.panel ? { ...UDC_PANELS[cam.udc.panel] } : null;
  const panel = udc ? panelOptics(udc, udcTransmission(udc)) : null;
  const withP = withPanel(baseSpec, panel);
  const prot = withProtector(withP.spec, pinhole ? null : cam.protector);
  const spec = prot.spec;
  const L = buildLens(spec);
  if (!pinhole) setFNumber(L, cam.lens.fNumber);
  const iris = pinhole ? { shape: 'circle' } : (cam.iris || { shape: 'circle' });
  const irisFn = makeIris(iris);
  const focusDist = cam.lens.focusDist ?? Infinity;
  const isIdeal = spec.surfaces.every((s) => s.ideal || (!isFinite(s.r) && (s.glass || 'AIR') === 'AIR') || s.protector);
  if (pinhole) L.imageZ = L.z[L.n - 1] + cam.lens.pinhole.f;
  else if (isIdeal) focusAt(L, focusDist);
  else {
    // autofocus maximises contrast at fine detail on this sensor: ~0.12 and 0.25 cycles per pixel
    const pitch = body.w / body.resX;
    focusBest(L, focusDist, [0.12 / pitch, 0.25 / pitch]);
  }
  const imageZ = L.imageZ;
  const p = paraxial(L);
  const k = idealScale(L, focusDist);
  const fw = Math.abs(imageZ - p.xpZ) * (p.epR / Math.max(1e-9, p.xpR));
  const tanImg = p.epR / fw;
  const sin2 = (tanImg * tanImg) / (1 + tanImg * tanImg);
  const irisArea = irisAreaFraction(irisFn, 120); // iris shapes may not exactly match the circle area
  // working f-number (effective, incl. close focus)
  const Nw = 1 / (2 * Math.sqrt(sin2));
  // spectral transmission of optics (+ UDC panel tint)
  const trans = sample((l) => lensTransmission(L, l));
  if (panel) for (let i = 0; i < NL; i++) trans[i] *= panel.T[i];
  // channels and photon conversion (electrons per second per photosite, per unit spectral radiance)
  const ch = buildChannels(body);
  const pitch = pitchOf(body) * 1e-3; // mm
  const Apix = (pitch * 1e-3) ** 2 * (body.fill ?? 1); // m²
  const unit = Float64Array.from(LAMBDA, (l) => Math.PI * sin2 * irisArea * Apix * DL * (l * 1e-9) / (H_PLANCK * C_LIGHT));
  const channels = ch.names.map((n, c) => ({ name: n, S: ch.S[c], unit, key: `${body.cfa}|${body.irCut}|${body.bsi}|${n}|${unit[20].toExponential(5)}` }));
  // veiling glare from surface microroughness and dust (scene-dependent glare comes from the ghost tracer)
  const diag = Math.hypot(body.w, body.h);
  const sc = pinhole ? null : lensScatter(L, spec, diag / 2);
  const glare = sc ? { eta: sc.eta550, tab: sc.tab, lr0: sc.lr0, dlr: sc.dlr, parts: sc.parts.length } : { eta: 0, tab: null };
  const dirt = !pinhole && cam.protector?.type && cam.protector.type !== 'none' && cam.protector.dirt ? cam.protector.dirt : null;
  const diff = { M: 1024, epR: p.epR, iris, udc, dirt };
  const field = computeField(L, p, k, focusDist, body, channels, irisFn, pinhole);
  const out = {
    L, spec, specOffset: prot.offset + withP.offset, pinhole, panel, imageZ, p, k, fw, Nw, sin2, trans, channels, cfa: ch, glare, diff, field, focusDist, irisFn, irisArea,
    pitch, body, udc, isIdeal,
  };
  out.info = cameraInfo(out, cam);
  return out;
}

/** Radial field tables (computed in real image coordinates) */
export function computeField(L, p, k, d, body, channels, irisFn, pinhole) {
  const halfDiag = Math.hypot(body.w, body.h) / 2;
  const n = 24;
  const rMax = halfDiag * 1.3; // ideal radius range
  const thetas = [], hs = SPOT_LAMBDAS.map(() => []);
  L.irisTest = irisFn;
  const pl = SPOT_LAMBDAS.map((lam) => paraxial(L, lam));
  for (let j = 0; j < n; j++) {
    const rI = (rMax * j) / (n - 1);
    const tan = rI / k;
    thetas.push(tan);
    SPOT_LAMBDAS.forEach((lam, li) => {
      if (j === 0) { hs[li].push(0); return; }
      let h = pinhole ? rI : chiefHeight(L, tan, d, lam, pl[li]);
      if (h === null || !isFinite(h)) h = NaN;
      hs[li].push(Math.abs(h));
    });
  }
  // fill blocked entries by linear extrapolation
  for (const arr of hs) for (let j = 1; j < n; j++) if (!isFinite(arr[j])) arr[j] = arr[j - 1] + (arr[j - 1] - (arr[j - 2] ?? 0));
  // channel-weighted real heights
  const chanH = channels.map((c) => {
    const w = spotWeights(c.S, null);
    return thetas.map((_, j) => SPOT_LAMBDAS.reduce((s, _, li) => s + w[li] * hs[li][j], 0));
  });
  // relative illumination and residual RMS blur at a few fields (555 nm)
  const nRI = 9;
  const ri = [], blur = [], riR = [];
  let pass0 = 1, rms0 = 0;
  for (let j = 0; j < nRI; j++) {
    const rI = (rMax * j) / (nRI - 1);
    const tan = rI / k;
    const obj = objectPoint(L, 0, tan, d, p.epZ);
    const gr = pupilGrid(L, obj, 555, 14, { parax: p });
    const pf = gr.passFrac;
    const rs = gr.total > 0 ? rmsSpot(gr) : 0;
    if (j === 0) { pass0 = pf || 1; rms0 = rs; }
    ri.push(pf / pass0);
    blur.push(Math.sqrt(Math.max(0, rs * rs - rms0 * rms0)));
    riR.push(rI);
  }
  // distortion (green-ish channel) at the sensor corner
  const g = Math.min(channels.length - 1, 1);
  const cornerTan = invertTable(chanH[g], thetas, halfDiag);
  const distortion = cornerTan ? halfDiag / (k * cornerTan) - 1 : 0;
  return { thetas, chanH, ri, riR, blur, k, halfDiag, rMax, distortion };
}

/** Given monotonic table ys(xs), find x where y = v (linear interp). */
export function invertTable(ys, xs, v) {
  for (let j = 1; j < ys.length; j++) {
    if ((ys[j - 1] <= v && ys[j] >= v) || (ys[j - 1] >= v && ys[j] <= v)) {
      const t = ys[j] === ys[j - 1] ? 0 : (v - ys[j - 1]) / (ys[j] - ys[j - 1]);
      return xs[j - 1] + t * (xs[j] - xs[j - 1]);
    }
  }
  return null;
}

/**
 * Lookup tables for warping output (real) radius ρ -> ideal radius, per channel, plus the radiometric
 * factor (relative illumination x area Jacobian). Returned as Float32Arrays over nR samples of ρ.
 */
export function warpTables(field, rhoMax, nR = 256) {
  const { thetas, chanH, ri, riR, k } = field;
  const riAt = (rI) => {
    const t = Math.min(riR.length - 1.0001, (rI / riR[riR.length - 1]) * (riR.length - 1));
    const a = Math.floor(t), f = t - a;
    return ri[a] * (1 - f) + ri[a + 1] * f;
  };
  return chanH.map((H) => {
    const scale = new Float32Array(nR), factor = new Float32Array(nR);
    const rIdeal = new Float64Array(nR);
    for (let m = 0; m < nR; m++) {
      const rho = (rhoMax * m) / (nR - 1);
      let tan = m === 0 ? 0 : invertTable(H, thetas, rho);
      if (tan === null) tan = thetas[thetas.length - 1] * (rho / H[H.length - 1]);
      rIdeal[m] = k * tan;
    }
    // derivative of ideal r w.r.t. ρ near the axis
    const d0 = nR > 2 ? (rIdeal[1] - rIdeal[0]) / (rhoMax / (nR - 1)) : 1;
    for (let m = 0; m < nR; m++) {
      const rho = (rhoMax * m) / (nR - 1);
      scale[m] = m === 0 ? d0 : rIdeal[m] / rho;
      const a = Math.max(0, m - 1), b = Math.min(nR - 1, m + 1);
      const deriv = (rIdeal[b] - rIdeal[a]) / ((rhoMax * (b - a)) / (nR - 1));
      factor[m] = riAt(rIdeal[m]) * scale[m] * deriv / (d0 * d0);
    }
    return { scale, factor, rhoMax, nR };
  });
}

function cameraInfo(c, cam) {
  const b = c.body, p = c.p;
  const diag = Math.hypot(b.w, b.h);
  const efl = c.pinhole ? cam.lens.pinhole.f : p.efl;
  const N = c.pinhole ? cam.lens.pinhole.f / cam.lens.pinhole.D : cam.lens.fNumber;
  const Tavg = c.trans.reduce((s, v, i) => s + v * (LAMBDA[i] > 450 && LAMBDA[i] < 650 ? 1 : 0), 0) / c.trans.reduce((s, _, i) => s + (LAMBDA[i] > 450 && LAMBDA[i] < 650 ? 1 : 0), 0);
  const udcT = c.udc ? udcTransmission(c.udc) : 1;
  const tStop = N / Math.sqrt(Tavg * udcT * c.irisArea);
  const crop = 43.267 / diag;
  const hfov = 2 * Math.atan(b.w / 2 / c.k) * 180 / Math.PI;
  const dfov = 2 * Math.atan(diag / 2 / c.k) * 180 / Math.PI;
  const coc = diag / 1500;
  const H = (efl * efl) / (N * coc) + efl;
  const s = c.focusDist;
  const near = isFinite(s) ? (s * (H - efl)) / (H + s - 2 * efl) : H;
  const far = isFinite(s) && s < H ? (s * (H - efl)) / (H - s) : Infinity;
  const pitchUm = pitchOf(b);
  const airy = 2.44 * 0.55 * c.Nw; // µm
  return {
    efl, N, Nw: c.Nw, tStop, eq35: efl * crop, crop, hfov, dfov, hyperfocal: H, near, far, coc,
    pitchUm, airyUm: airy, airyPx: airy / pitchUm, mp: (b.resX * b.resY) / 1e6, epD: 2 * p.epR, length: c.L.imageZ - c.L.z[0],
    distortion: c.field.distortion * 100, udcT, tAvg: Tavg,
    cornerRI: c.field.ri[Math.min(c.field.ri.length - 1, Math.round((c.field.halfDiag / c.field.rMax) * (c.field.ri.length - 1)))],
  };
}

export { isoGain, readNoiseAt, udcPadFraction };
