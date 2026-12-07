// The console: bus, RAM, timing and save states.
import { CPU } from './cpu.js';
import { TIA, H_CLOCKS } from './tia.js';
import { RIOT } from './riot.js';
import { createCart } from './cart.js';

export const NTSC_CPU_HZ = 3579545 / 3;
export const PAL_CPU_HZ = 3546894 / 3;

export class Input {
  constructor() {
    this.swcha = 0xFF;   // joysticks (active low): P0 R L D U in bits 7-4, P1 in bits 3-0
    this.swchb = 0x0B;   // console switches: color, no select/reset, difficulty B/B
    this.fire = [false, false];
    this.paddle = [-1, -1, -1, -1];
    this.paddleMaxCycles = 19000;
  }
}

export class Atari {
  constructor() {
    this.cyc = 0;
    this.dataBus = 0;
    this.distinct = 0; this.lastAddr = -1;
    this.ram = new Uint8Array(128);
    this.input = new Input();
    this.cpu = new CPU(this);
    this.tia = new TIA(this);
    this.riot = new RIOT(this);
    this.tia.input = this.input; this.riot.input = this.input;
    this.cart = null;
    this.snoop = false;
    this.randomRam = true;
    this.breakpoints = null; // Set of PCs, used by the debugger
    this.hitBreak = false;
  }

  load(rom, type) {
    this.rom = rom;
    this.cart = createCart(rom, this, type);
    this.snoop = !!this.cart.needsSnoop;
    this.powerOn();
  }

  powerOn() {
    this.cyc = 0; this.dataBus = 0; this.distinct = 0; this.lastAddr = -1;
    if (this.randomRam) for (let i = 0; i < 128; i++) this.ram[i] = (Math.random() * 256) | 0;
    else this.ram.fill(0);
    this.tia.reset(); this.riot.reset(); this.cart.reset();
    this.cpu.a = this.cpu.x = this.cpu.y = 0; this.cpu.setP(0x24);
    this.cpu.reset();
  }

  // ---- bus ----
  read(a) {
    this.cyc++;
    if (a !== this.lastAddr) { this.distinct++; this.lastAddr = a; }
    a &= 0x1FFF;
    let v;
    if (a & 0x1000) v = this.cart.read(a & 0xFFF);
    else if (a & 0x80) v = (a & 0x200) ? this.riot.read(a) : this.ram[a & 0x7F];
    else v = this.tia.read(a);
    if (this.snoop) this.cart.snoop(a, v, false);
    this.dataBus = v;
    return v;
  }
  write(a, v) {
    this.cyc++;
    if (a !== this.lastAddr) { this.distinct++; this.lastAddr = a; }
    a &= 0x1FFF;
    if (a & 0x1000) this.cart.write(a & 0xFFF, v);
    else if (a & 0x80) { if (a & 0x200) this.riot.write(a, v); else this.ram[a & 0x7F] = v; }
    else this.tia.write(a, v);
    if (this.snoop) this.cart.snoop(a, v, true);
    this.dataBus = v;
  }
  idle(n) { this.cyc += n; }
  // side-effect free read for the debugger
  peek(a) {
    a &= 0x1FFF;
    if (a & 0x1000) return this.cart.peek(a & 0xFFF);
    if (a & 0x80) return (a & 0x200) ? this.riot.peek(a) : this.ram[a & 0x7F];
    return 0;
  }

  // run until the TIA completes a frame (or a safety limit)
  runFrame() {
    const tia = this.tia, cpu = this.cpu;
    const limit = this.cyc + 76 * 420;
    tia.frameDone = false;
    tia.audioLen = 0;
    const bp = this.breakpoints;
    this.hitBreak = false;
    while (!tia.frameDone) {
      cpu.step();
      if (tia.wsync) {
        tia.wsync = false;
        tia.sync();
        const rem = (H_CLOCKS - tia.h) % H_CLOCKS;
        if (rem) this.cyc += Math.ceil(rem / 3);
      }
      if (this.cyc >= limit) { tia.sync(); if (!tia.frameDone) tia.endFrame(true); break; }
      if (bp !== null && bp.has(cpu.pc)) { tia.sync(); this.hitBreak = true; break; }
    }
    tia.sync();
  }

  // single instruction (debugger)
  stepInstruction() {
    this.cpu.step();
    if (this.tia.wsync) {
      this.tia.wsync = false; this.tia.sync();
      const rem = (H_CLOCKS - this.tia.h) % H_CLOCKS;
      if (rem) this.cyc += Math.ceil(rem / 3);
    }
    this.tia.sync();
  }

  // ---- save states ----
  saveState() {
    const c = this.cpu;
    return {
      v: 1,
      cyc: this.cyc, dataBus: this.dataBus, distinct: this.distinct, lastAddr: this.lastAddr,
      ram: this.ram.slice(),
      cpu: { pc: c.pc, a: c.a, x: c.x, y: c.y, s: c.s, p: c.getP(), jammed: c.jammed },
      tia: this.tia.saveState(),
      riot: this.riot.saveState(),
      cart: this.cart.saveState(),
    };
  }
  loadState(st) {
    this.cyc = st.cyc; this.dataBus = st.dataBus; this.distinct = st.distinct; this.lastAddr = st.lastAddr;
    this.ram.set(st.ram);
    const c = this.cpu;
    c.pc = st.cpu.pc; c.a = st.cpu.a; c.x = st.cpu.x; c.y = st.cpu.y; c.s = st.cpu.s; c.setP(st.cpu.p); c.jammed = st.cpu.jammed;
    this.tia.loadState(st.tia);
    this.riot.loadState(st.riot);
    this.cart.loadState(st.cart);
  }
}

// JSON-safe encoding of a save state (typed arrays become base64)
const b64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = s => { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };
export function encodeState(st) {
  return JSON.stringify(st, (k, v) => {
    if (v instanceof Uint8Array) return { $u8: b64(v) };
    if (v instanceof Uint16Array) return { $u16: Array.from(v) };
    return v;
  });
}
export function decodeState(json) {
  return JSON.parse(json, (k, v) => {
    if (v && typeof v === 'object' && '$u8' in v) return unb64(v.$u8);
    if (v && typeof v === 'object' && '$u16' in v) return Uint16Array.from(v.$u16);
    return v;
  });
}
