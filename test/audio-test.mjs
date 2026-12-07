import { TIA } from '../src/tia.js';
const t = new TIA({ cyc: 0 });
const Ch = t.a0.constructor;
const expected = {1:15,2:465,3:465,4:2,5:2,6:31,7:31,8:511,9:31,10:31,12:6,13:6,14:93,15:93};
for (let audc = 1; audc < 16; audc++) {
  if (audc === 11) continue;
  const c = new Ch(); c.audc = audc; c.audf = 0; c.audv = 1;
  const seq = [];
  for (let i = 0; i < 6000; i++) { c.phase0(); seq.push(c.phase1()); }
  const s = seq.slice(2000).join('');
  let period = 0;
  for (let p = 1; p < 1500; p++) { if (s.slice(0, 2000) === s.slice(p, p + 2000)) { period = p; break; } }
  console.log(`AUDC ${audc}: period ${period} expected ${expected[audc]} ${period === expected[audc] ? 'ok' : '<<'}`);
}
