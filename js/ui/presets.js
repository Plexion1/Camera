// Friendly camera presets (body + lens + extras) and UI option lists.
import { BODIES } from '../engine/sensor.js';

const diag = (b) => Math.hypot(b.w, b.h);
/** focal length (mm) giving a 35 mm-equivalent focal length on a body */
export const eflFor = (bodyId, eq) => (eq * diag(BODIES[bodyId])) / 43.267;

export const CAMERA_PRESETS = [
  { id: 'phone', group: 'Phones', name: 'Phone — main camera', body: 'phoneMain', design: 'phone5p', eq: 27, N: 1.8, protector: 'none' },
  { id: 'phoneProt', group: 'Phones', name: 'Phone + cheap glass lens protector', body: 'phoneMain', design: 'phone5p', eq: 27, N: 1.8, protector: 'tempered', dirt: { smudge: 0.35, scratches: 0.15, dust: 0.2, seed: 3 } },
  { id: 'selfie', group: 'Phones', name: 'Phone — selfie (punch-hole)', body: 'phoneSelfie', design: 'phone5p', eq: 27, N: 2.2, protector: 'none' },
  { id: 'fold5', group: 'Under-display cameras', name: 'Galaxy Z Fold 5 — under-display camera', body: 'fold5udc', design: 'phone5p', eq: 27, N: 1.8, udc: 'fold5' },
  { id: 'duo', group: 'Under-display cameras', name: 'iPhone Duo — under-display camera (4 MP, est.)', body: 'iphoneDuoUdc', design: 'phone5p', eq: 27, N: 1.8, udc: 'iphoneduo' },
  { id: 'axon', group: 'Under-display cameras', name: 'ZTE Axon 40 Ultra — under-display camera', body: 'axonUdc', design: 'phone5p', eq: 27, N: 2.0, udc: 'axon' },
  { id: 'compact', group: 'Compacts & DSLRs', name: '1-inch compact', body: 'compact1in', design: 'phone5p', eq: 28, N: 2.8 },
  { id: 'dslr', group: 'Compacts & DSLRs', name: 'APS-C DSLR + 35 mm Double-Gauss', body: 'apscDslr', design: 'dg50', eq: 52, N: 2.8 },
  { id: 'xtrans', group: 'Compacts & DSLRs', name: 'APS-C X-Trans mirrorless', body: 'xtrans', design: 'dg50', eq: 52, N: 2.8 },
  { id: 'foveon', group: 'Compacts & DSLRs', name: 'APS-C Foveon (stacked colour layers)', body: 'foveon', design: 'dg50', eq: 45, N: 2.8 },
  { id: 'ff', group: 'Full frame & medium format', name: 'Full-frame mirrorless + 50 mm f/1.8', body: 'ffMirrorless', design: 'dg50', eq: 50, N: 1.8, iris: { blades: 9, roundness: 0.6 } },
  { id: 'fflow', group: 'Full frame & medium format', name: 'Full-frame low-light (big pixels)', body: 'ffLowLight', design: 'dg50', eq: 50, N: 1.8, iris: { blades: 9, roundness: 0.6 } },
  { id: 'global', group: 'Full frame & medium format', name: 'Global-shutter sports body', body: 'globalShutter', design: 'dg50', eq: 50, N: 2.8 },
  { id: 'mono', group: 'Full frame & medium format', name: 'Monochrome (no colour filters)', body: 'monochrom', design: 'dg50', eq: 50, N: 2 },
  { id: 'mf', group: 'Full frame & medium format', name: 'Medium format 100 MP', body: 'mediumFormat', design: 'dg50', eq: 50, N: 2.8, iris: { blades: 9, roundness: 0.5 } },
  { id: 'cine35', group: 'Cinema', name: 'Super 35 cinema camera', body: 'alexa35', design: 'dg50', eq: 40, N: 2, iris: { blades: 11, roundness: 0.8 } },
  { id: 'vv', group: 'Cinema', name: 'VistaVision 8K cinema camera', body: 'vv8k', design: 'dg50', eq: 40, N: 2, iris: { blades: 11, roundness: 0.8 } },
  { id: 'cine65', group: 'Cinema', name: '65 mm large-format cinema (~$100k class)', body: 'alexa65', design: 'dg50', eq: 35, N: 2.8, iris: { blades: 14, roundness: 0.9 } },
  { id: 'pinhole', group: 'Odd ones', name: 'Pinhole camera (no lens)', body: 'pinholeFF', design: 'ideal', eq: 50, N: 2, pinhole: true },
  { id: 'singlet', group: 'Odd ones', name: 'Full frame + a single plain lens', body: 'ffMirrorless', design: 'singlet', eq: 50, N: 5 },
  { id: 'triplet', group: 'Odd ones', name: 'Full frame + vintage Cooke triplet', body: 'ffMirrorless', design: 'cooke', eq: 50, N: 4, iris: { blades: 6, roundness: 0 } },
  { id: 'perfect', group: 'Odd ones', name: 'Full frame + perfect lens (diffraction only)', body: 'ffMirrorless', design: 'ideal', eq: 50, N: 2.8 },
];

export const SENSOR_SIZES = {
  '1/2.55': { name: '1/2.55" (small phone)', w: 5.6, h: 4.2 },
  '1/3': { name: '1/3" (UDC / selfie)', w: 4.8, h: 3.6 },
  '1/1.3': { name: '1/1.3" (flagship phone)', w: 9.84, h: 7.38 },
  '1in': { name: '1" (premium compact)', w: 13.2, h: 8.8 },
  m43: { name: 'Micro Four Thirds', w: 17.3, h: 13 },
  apsc: { name: 'APS-C', w: 23.5, h: 15.6 },
  s35: { name: 'Super 35 (cinema)', w: 27.99, h: 19.22 },
  ff: { name: 'Full frame 36×24', w: 35.9, h: 23.9 },
  mf44: { name: 'Medium format 44×33', w: 43.8, h: 32.9 },
  mf54: { name: 'Medium format 54×40', w: 53.4, h: 40 },
  lf65: { name: '65 mm cinema', w: 54.12, h: 25.58 },
};

export const SHUTTERS = [1 / 32000, 1 / 16000, 1 / 8000, 1 / 4000, 1 / 2000, 1 / 1000, 1 / 500, 1 / 250, 1 / 125, 1 / 60, 1 / 30, 1 / 15, 1 / 8, 1 / 4, 1 / 2, 1, 2, 4, 8, 15, 30];
export const ISOS = [25, 50, 64, 100, 125, 160, 200, 400, 800, 1600, 3200, 6400, 12800, 25600, 51200, 102400];
export const fmtShutter = (t) => (t >= 1 ? `${+t.toFixed(t < 10 ? 1 : 0)} s` : `1/${Math.round(1 / t)}`);
