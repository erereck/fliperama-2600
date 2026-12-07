// Headless runner: node test/run.mjs <rom> [frames] [out.png] [script]
// script: comma list like "60:reset,61:-reset,200:fire,210:-fire,300:right"
import { readFileSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { Atari } from '../src/atari.js';
import { buildPalette } from '../src/palettes.js';

export function png(w, h, rgba) {
  const crcT = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c; });
  const crc = b => { let c = -1; for (const x of b) c = crcT[(c ^ x) & 0xFF] ^ (c >>> 8); return (c ^ -1) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; Buffer.from(rgba.buffer, rgba.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

export function frameToPng(sys, palName = 'NTSC', lines) {
  const pal = buildPalette(palName);
  const H = lines || Math.min(sys.tia.frameLines, 320);
  const w = 320, out = new Uint8Array(w * H * 4);
  const dv = new DataView(out.buffer);
  for (let y = 0; y < H; y++) for (let x = 0; x < 160; x++) {
    const c = pal[sys.tia.front[y * 160 + x]];
    dv.setUint32((y * w + x * 2) * 4, c, true); dv.setUint32((y * w + x * 2 + 1) * 4, c, true);
  }
  return png(w, H, out);
}

const JOY = { up: 0x10, down: 0x20, left: 0x40, right: 0x80 };
export function applyScript(sys, frame, script) {
  for (const [f, act] of script) {
    if (f !== frame) continue;
    const off = act.startsWith('-'); const name = off ? act.slice(1) : act;
    if (name === 'reset') sys.input.swchb = off ? sys.input.swchb | 1 : sys.input.swchb & ~1;
    else if (name === 'select') sys.input.swchb = off ? sys.input.swchb | 2 : sys.input.swchb & ~2;
    else if (name === 'fire') sys.input.fire[0] = !off;
    else if (JOY[name]) sys.input.swcha = off ? sys.input.swcha | JOY[name] : sys.input.swcha & ~JOY[name];
  }
}

if (process.argv[1].endsWith('run.mjs')) {
  const [, , romPath, framesStr = '120', out = 'out.png', scriptStr = '', type] = process.argv;
  const sys = new Atari();
  sys.load(new Uint8Array(readFileSync(romPath)), type);
  const script = scriptStr ? scriptStr.split(',').map(s => { const [f, a] = s.split(':'); return [+f, a]; }) : [];
  const frames = +framesStr;
  const t0 = performance.now();
  let audio = 0;
  for (let f = 0; f < frames; f++) { applyScript(sys, f, script); sys.runFrame(); audio += sys.tia.audioLen; }
  const dt = performance.now() - t0;
  const lines = sys.tia.frameLines;
  console.log(`cart ${sys.cart.type} ${sys.cart.bankInfo()} | lines ${lines} vis ${sys.tia.lastVisMin}-${sys.tia.lastVisMax} | ${frames} frames in ${dt.toFixed(0)}ms (${(frames / dt * 1000).toFixed(0)} fps) | audio/frame ${(audio / frames).toFixed(0)} | pc ${sys.cpu.pc.toString(16)} jam ${sys.cpu.jammed}`);
  writeFileSync(out, frameToPng(sys, lines > 287 ? 'PAL' : 'NTSC'));
}
