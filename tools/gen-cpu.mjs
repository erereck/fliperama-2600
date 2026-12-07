// Generates src/cpu.js: a cycle-exact 6502 core where every bus access is one cycle.
import { OPTABLE } from '../src/optable.js';
import { writeFileSync } from 'node:fs';

const NZ = r => `this.z = ${r} === 0; this.n = ${r} > 0x7F;`;

const READ_OPS = {
  LDA: `this.a = v; ${NZ('v')}`,
  LDX: `this.x = v; ${NZ('v')}`,
  LDY: `this.y = v; ${NZ('v')}`,
  LAX: `this.a = this.x = v; ${NZ('v')}`,
  AND: `this.a &= v; ${NZ('this.a')}`,
  ORA: `this.a |= v; ${NZ('this.a')}`,
  EOR: `this.a ^= v; ${NZ('this.a')}`,
  ADC: `this.adc(v);`,
  SBC: `this.sbc(v);`,
  CMP: `this.cmp(this.a, v);`,
  CPX: `this.cmp(this.x, v);`,
  CPY: `this.cmp(this.y, v);`,
  BIT: `this.z = (this.a & v) === 0; this.n = v > 0x7F; this.v = (v & 0x40) !== 0;`,
  NOP: ``,
  ANC: `this.a &= v; ${NZ('this.a')} this.c = this.a >> 7;`,
  ALR: `this.a &= v; this.c = this.a & 1; this.a >>= 1; ${NZ('this.a')}`,
  ARR: `this.arr(v);`,
  XAA: `this.a = (this.a | 0xEE) & this.x & v; ${NZ('this.a')}`,
  LXA: `this.a = this.x = (this.a | 0xEE) & v; ${NZ('this.a')}`,
  SBX: `{ const t = (this.a & this.x) - v; this.c = t >= 0 ? 1 : 0; this.x = t & 0xFF; ${NZ('this.x')} }`,
  LAS: `this.a = this.x = this.s = v & this.s; ${NZ('this.a')}`,
};

// RMW: v = old value, must set r = new value
const RMW_OPS = {
  ASL: `this.c = v >> 7; r = (v << 1) & 0xFF; ${NZ('r')}`,
  LSR: `this.c = v & 1; r = v >> 1; ${NZ('r')}`,
  ROL: `r = ((v << 1) | this.c) & 0xFF; this.c = v >> 7; ${NZ('r')}`,
  ROR: `r = (v >> 1) | (this.c << 7); this.c = v & 1; ${NZ('r')}`,
  INC: `r = (v + 1) & 0xFF; ${NZ('r')}`,
  DEC: `r = (v - 1) & 0xFF; ${NZ('r')}`,
  SLO: `this.c = v >> 7; r = (v << 1) & 0xFF; this.a |= r; ${NZ('this.a')}`,
  RLA: `r = ((v << 1) | this.c) & 0xFF; this.c = v >> 7; this.a &= r; ${NZ('this.a')}`,
  SRE: `this.c = v & 1; r = v >> 1; this.a ^= r; ${NZ('this.a')}`,
  RRA: `r = (v >> 1) | (this.c << 7); this.c = v & 1; this.adc(r);`,
  DCP: `r = (v - 1) & 0xFF; this.cmp(this.a, r);`,
  ISC: `r = (v + 1) & 0xFF; this.sbc(r);`,
};

const WRITE_OPS = {
  STA: `this.a`, STX: `this.x`, STY: `this.y`, SAX: `this.a & this.x`,
};
// "unstable" stores: value & (H+1); address high byte replaced on page cross
const SH_OPS = {
  SHA: `this.a & this.x`, SHX: `this.x`, SHY: `this.y`, TAS: `(this.s = this.a & this.x)`,
};

const IMPLIED = {
  CLC: `this.c = 0;`, SEC: `this.c = 1;`, CLI: `this.i = false;`, SEI: `this.i = true;`,
  CLV: `this.v = false;`, CLD: `this.d = false;`, SED: `this.d = true;`,
  TAX: `this.x = this.a; ${NZ('this.x')}`, TXA: `this.a = this.x; ${NZ('this.a')}`,
  TAY: `this.y = this.a; ${NZ('this.y')}`, TYA: `this.a = this.y; ${NZ('this.a')}`,
  TSX: `this.x = this.s; ${NZ('this.x')}`, TXS: `this.s = this.x;`,
  INX: `this.x = (this.x + 1) & 0xFF; ${NZ('this.x')}`, INY: `this.y = (this.y + 1) & 0xFF; ${NZ('this.y')}`,
  DEX: `this.x = (this.x - 1) & 0xFF; ${NZ('this.x')}`, DEY: `this.y = (this.y - 1) & 0xFF; ${NZ('this.y')}`,
  NOP: ``,
};

const BRANCH = {
  BPL: '!this.n', BMI: 'this.n', BVC: '!this.v', BVS: 'this.v',
  BCC: 'this.c === 0', BCS: 'this.c !== 0', BNE: '!this.z', BEQ: 'this.z',
};

// Effective address computation. kind: 'r' (read), 'w' (write/rmw: always fix-up cycle)
function ea(mode, kind) {
  switch (mode) {
    case 'zp': return `ea = this.fetch();`;
    case 'zpx': return `t = this.fetch(); this.read(t); ea = (t + this.x) & 0xFF;`;
    case 'zpy': return `t = this.fetch(); this.read(t); ea = (t + this.y) & 0xFF;`;
    case 'abs': return `ea = this.fetch(); ea |= this.fetch() << 8;`;
    case 'abx':
    case 'aby': {
      const r = mode === 'abx' ? 'this.x' : 'this.y';
      const fix = kind === 'r'
        ? `if ((t ^ ea) & 0x100) this.read((t & 0xFF00) | (ea & 0xFF));`
        : `this.read((t & 0xFF00) | (ea & 0xFF));`;
      return `t = this.fetch(); t |= this.fetch() << 8; ea = (t + ${r}) & 0xFFFF; ${fix}`;
    }
    case 'izx': return `t = this.fetch(); this.read(t); t = (t + this.x) & 0xFF; ea = this.read(t); ea |= this.read((t + 1) & 0xFF) << 8;`;
    case 'izy': {
      const fix = kind === 'r'
        ? `if ((t ^ ea) & 0x100) this.read((t & 0xFF00) | (ea & 0xFF));`
        : `this.read((t & 0xFF00) | (ea & 0xFF));`;
      return `t = this.fetch(); ea = this.read(t); t = ea | (this.read((t + 1) & 0xFF) << 8); ea = (t + this.y) & 0xFFFF; ${fix}`;
    }
  }
  throw new Error('bad mode ' + mode);
}

function genCase(op) {
  const [m, mode] = OPTABLE[op];
  let body;
  if (m === 'JAM') body = `this.jammed = true; this.pc = (this.pc - 1) & 0xFFFF;`;
  else if (BRANCH[m]) {
    body = `t = this.fetch(); if (${BRANCH[m]}) { this.read(this.pc); ea = (this.pc + ((t ^ 0x80) - 0x80)) & 0xFFFF; if ((ea ^ this.pc) & 0xFF00) this.read((this.pc & 0xFF00) | (ea & 0xFF)); this.pc = ea; }`;
  } else if (m === 'BRK') {
    body = `this.fetch(); this.push(this.pc >> 8); this.push(this.pc & 0xFF); this.push(this.getP() | 0x30); this.i = true; ea = this.read(0xFFFE); ea |= this.read(0xFFFF) << 8; this.pc = ea;`;
  } else if (m === 'JSR') {
    body = `t = this.fetch(); this.read(0x100 | this.s); this.push(this.pc >> 8); this.push(this.pc & 0xFF); t |= this.read(this.pc) << 8; this.pc = t;`;
  } else if (m === 'RTS') {
    body = `this.read(this.pc); this.read(0x100 | this.s); this.s = (this.s + 1) & 0xFF; t = this.read(0x100 | this.s); this.s = (this.s + 1) & 0xFF; t |= this.read(0x100 | this.s) << 8; this.read(t); this.pc = (t + 1) & 0xFFFF;`;
  } else if (m === 'RTI') {
    body = `this.read(this.pc); this.read(0x100 | this.s); this.s = (this.s + 1) & 0xFF; this.setP(this.read(0x100 | this.s)); this.s = (this.s + 1) & 0xFF; t = this.read(0x100 | this.s); this.s = (this.s + 1) & 0xFF; t |= this.read(0x100 | this.s) << 8; this.pc = t;`;
  } else if (m === 'JMP' && mode === 'abs') {
    body = `t = this.fetch(); t |= this.read(this.pc) << 8; this.pc = t;`;
  } else if (m === 'JMP' && mode === 'ind') {
    body = `t = this.fetch(); t |= this.fetch() << 8; ea = this.read(t); ea |= this.read((t & 0xFF00) | ((t + 1) & 0xFF)) << 8; this.pc = ea;`;
  } else if (m === 'PHA') body = `this.read(this.pc); this.push(this.a);`;
  else if (m === 'PHP') body = `this.read(this.pc); this.push(this.getP() | 0x30);`;
  else if (m === 'PLA') body = `this.read(this.pc); this.read(0x100 | this.s); this.s = (this.s + 1) & 0xFF; this.a = this.read(0x100 | this.s); ${NZ('this.a')}`;
  else if (m === 'PLP') body = `this.read(this.pc); this.read(0x100 | this.s); this.s = (this.s + 1) & 0xFF; this.setP(this.read(0x100 | this.s));`;
  else if (mode === 'imp') {
    if (!(m in IMPLIED)) throw new Error('implied ' + m);
    body = `this.read(this.pc); ${IMPLIED[m]}`;
  } else if (mode === 'acc') {
    body = `this.read(this.pc); v = this.a; ${RMW_OPS[m]} this.a = r;`;
  } else if (mode === 'imm') {
    if (!(m in READ_OPS)) throw new Error('imm ' + m);
    body = `v = this.fetch(); ${READ_OPS[m]}`;
  } else if (m in READ_OPS) {
    body = `${ea(mode, 'r')} v = this.read(ea); ${READ_OPS[m]}`;
  } else if (m in WRITE_OPS) {
    body = `${ea(mode, 'w')} this.write(ea, ${WRITE_OPS[m]});`;
  } else if (m in SH_OPS) {
    body = `${ea(mode, 'w')} v = ${SH_OPS[m]} & (((t >> 8) + 1) & 0xFF); if ((t ^ ea) & 0x100) ea = (ea & 0xFF) | (v << 8); this.write(ea, v);`;
  } else if (m in RMW_OPS) {
    body = `${ea(mode, 'w')} v = this.read(ea); this.write(ea, v); ${RMW_OPS[m]} this.write(ea, r);`;
  } else throw new Error('unhandled ' + m + ' ' + mode);
  return `      case 0x${op.toString(16).padStart(2, '0')}: /* ${m} ${mode} */ ${body} break;`;
}

const cases = [];
for (let op = 0; op < 256; op++) cases.push(genCase(op));

const src = `// GENERATED by tools/gen-cpu.mjs — do not edit by hand.
// Cycle-exact NMOS 6502 core (6507 in the 2600). Every bus access costs exactly one
// cycle, including the dummy reads/writes the real chip performs, so bank-switch
// hotspots and TIA write timing behave like hardware.
export class CPU {
  constructor(bus) {
    this.bus = bus;
    this.pc = 0; this.a = 0; this.x = 0; this.y = 0; this.s = 0xFD;
    this.c = 0; this.z = false; this.n = false; this.v = false; this.d = false; this.i = true;
    this.jammed = false;
  }
  read(a) { return this.bus.read(a); }
  write(a, v) { this.bus.write(a, v); }
  fetch() { const v = this.bus.read(this.pc); this.pc = (this.pc + 1) & 0xFFFF; return v; }
  push(v) { this.bus.write(0x100 | this.s, v); this.s = (this.s - 1) & 0xFF; }
  getP() {
    return (this.n ? 0x80 : 0) | (this.v ? 0x40 : 0) | 0x20 | (this.d ? 0x08 : 0) |
      (this.i ? 0x04 : 0) | (this.z ? 0x02 : 0) | this.c;
  }
  setP(p) {
    this.n = (p & 0x80) !== 0; this.v = (p & 0x40) !== 0; this.d = (p & 0x08) !== 0;
    this.i = (p & 0x04) !== 0; this.z = (p & 0x02) !== 0; this.c = p & 1;
  }
  reset() {
    this.s = 0xFD; this.i = true; this.d = false; this.jammed = false;
    let lo = this.bus.read(0xFFFC);
    this.pc = lo | (this.bus.read(0xFFFD) << 8);
  }
  cmp(r, v) { const t = r - v; this.c = t >= 0 ? 1 : 0; this.z = (t & 0xFF) === 0; this.n = (t & 0x80) !== 0; }
  adc(v) {
    const a = this.a, c = this.c;
    if (!this.d) {
      const t = a + v + c;
      this.v = ((~(a ^ v) & (a ^ t)) & 0x80) !== 0;
      this.c = t > 0xFF ? 1 : 0;
      this.a = t & 0xFF; this.z = this.a === 0; this.n = this.a > 0x7F;
      return;
    }
    // NMOS decimal mode (flags as the real chip produces them)
    let t = (a & 0x0F) + (v & 0x0F) + c;
    if (t > 0x09) t += 6;
    if (t <= 0x0F) t = (t & 0x0F) + (a & 0xF0) + (v & 0xF0);
    else t = (t & 0x0F) + (a & 0xF0) + (v & 0xF0) + 0x10;
    this.z = ((a + v + c) & 0xFF) === 0;
    this.n = (t & 0x80) !== 0;
    this.v = ((a ^ t) & 0x80) !== 0 && ((a ^ v) & 0x80) === 0;
    if ((t & 0x1F0) > 0x90) t += 0x60;
    this.c = (t & 0xFF0) > 0xF0 ? 1 : 0;
    this.a = t & 0xFF;
  }
  sbc(v) {
    const a = this.a, b = 1 - this.c;
    const t = a - v - b;
    this.v = ((a ^ v) & (a ^ t) & 0x80) !== 0;
    this.c = t >= 0 ? 1 : 0;
    this.z = (t & 0xFF) === 0; this.n = (t & 0x80) !== 0;
    if (!this.d) { this.a = t & 0xFF; return; }
    let lo = (a & 0x0F) - (v & 0x0F) - b;
    let r;
    if (lo & 0x10) r = ((lo - 6) & 0x0F) | ((a & 0xF0) - (v & 0xF0) - 0x10);
    else r = (lo & 0x0F) | ((a & 0xF0) - (v & 0xF0));
    if (r & 0x100) r -= 0x60;
    this.a = r & 0xFF;
  }
  arr(v) {
    const t = this.a & v;
    let r = (t >> 1) | (this.c << 7);
    if (!this.d) {
      this.a = r; this.z = r === 0; this.n = r > 0x7F;
      this.c = (r >> 6) & 1; this.v = (((r >> 6) ^ (r >> 5)) & 1) !== 0;
      return;
    }
    this.n = this.c !== 0; this.z = r === 0; this.v = ((t ^ r) & 0x40) !== 0;
    if ((t & 0x0F) + (t & 0x01) > 5) r = (r & 0xF0) | ((r + 6) & 0x0F);
    if ((t & 0xF0) + (t & 0x10) > 0x50) { r = (r + 0x60) & 0xFF; this.c = 1; } else this.c = 0;
    this.a = r;
  }
  // Execute one instruction.
  step() {
    if (this.jammed) { this.bus.idle(1); return; }
    let t = 0, ea = 0, v = 0, r = 0;
    const op = this.fetch();
    switch (op) {
${cases.join('\n')}
    }
  }
}
`;
writeFileSync(new URL('../src/cpu.js', import.meta.url), src);
console.log('cpu.js generated', src.length, 'bytes');
