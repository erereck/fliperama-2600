import { readFileSync } from 'node:fs';
import { Atari, encodeState, decodeState } from '../src/atari.js';
import { applyScript } from './run.mjs';
for (const rom of ['adventure.a26', 'survival.bin']) {
  const sys = new Atari();
  sys.load(new Uint8Array(readFileSync('test/roms/' + rom)));
  const script = [[30,'reset'],[40,'-reset'],[100,'fire'],[110,'-fire'],[150,'up'],[400,'-up'],[200,'left'],[260,'-left']];
  for (let f = 0; f < 120; f++) { applyScript(sys, f, script); sys.runFrame(); }
  const st = decodeState(encodeState(sys.saveState()));
  const run = () => { sys.input.swcha = 0xFF; sys.input.swchb = 0x0B; sys.input.fire[0] = false; for (let f = 120; f < 400; f++) { applyScript(sys, f, script); sys.runFrame(); } return Buffer.from(sys.tia.front).toString('base64') + sys.ram.join(); };
  const a = run();
  sys.loadState(st);
  const b = run();
  console.log(rom, a === b ? 'state round-trip OK' : 'MISMATCH', encodeState(st).length, 'bytes json');
}
