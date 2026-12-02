import * as Ln from '../js/engine/lens.js';
const dg = { name:'DG', surfaces: [
 {r:54.153246,t:8.746658,glass:'N-SK2',sd:29},{r:152.52192,t:0.5,sd:29},
 {r:35.950621,t:14,glass:'N-SK16',sd:24},{r:Infinity,t:3.776966,glass:'F5',sd:24},{r:22.27011,t:14.253059,sd:18},
 {r:Infinity,t:12.428129,stop:true,sd:17},
 {r:-25.685033,t:3.776966,glass:'F5',sd:18},{r:Infinity,t:10.833929,glass:'N-SK16',sd:21},{r:-36.980457,t:0.5,sd:21},
 {r:196.41713,t:6.858175,glass:'N-SK16',sd:23},{r:-67.147892,t:57.31454,sd:23}]};
const cooke = { name:'Cooke', surfaces:[
 {r:22.01359,t:3.25896,glass:'N-SK16',sd:10},{r:-435.7604,t:6.00755,sd:10},
 {r:-22.21328,t:0.99997,glass:'F2',sd:7},{r:20.29192,t:2.4,sd:7},{r:Infinity,t:2.35,stop:true,sd:5},
 {r:79.6836,t:2.95208,glass:'N-SK16',sd:8},{r:-18.39533,t:42.20778,sd:8}]};
const ach = { name:'AC254-100', surfaces:[{r:62.75,t:4.0,glass:'N-BK7',sd:12.7,stop:true},{r:-45.71,t:2.5,glass:'N-SF5',sd:12.7},{r:-128.23,t:97,sd:12.7}]};
for (const spec of [dg, cooke, ach]) {
  const L = Ln.buildLens(spec);
  const p = Ln.paraxial(L);
  console.log(spec.name, 'EFL', p.efl.toFixed(3), 'BFL', p.bfl.toFixed(3), 'EPz', p.epZ.toFixed(2), 'EPR', p.epR.toFixed(3), 'F/#', p.fNumber.toFixed(2), 'XPz', p.xpZ.toFixed(2));
  Ln.focusAt(L, Infinity);
  for (const fld of [0, 0.5, 1]) {
    const tan = fld * Math.tan(14*Math.PI/180);
    const gr = Ln.pupilGrid(L, Ln.objectPoint(L,0,tan,Infinity,p.epZ), 587.56, 32, {parax:p});
    console.log('  field', fld, 'rms um', (Ln.rmsSpot(gr)*1000).toFixed(2), 'pass', gr.passFrac.toFixed(3), 'cy', gr.cy.toFixed(4), 'ideal', (p.efl*tan).toFixed(4));
  }
  console.log('  T(550)', Ln.lensTransmission(L,550).toFixed(4), 'R multi BK7', Ln.coatingReflectance('multi',1,1.52,550).toFixed(5), Ln.coatingReflectance('single',1,1.52,550).toFixed(5), Ln.coatingReflectance('none',1,1.52,550).toFixed(5), Ln.coatingReflectance('single',1,1.52,420).toFixed(5));
}
