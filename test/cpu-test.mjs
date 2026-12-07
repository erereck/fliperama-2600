import { CPU } from '../src/cpu.js';
import { OPTABLE } from '../src/optable.js';

const CYC = [
7,6,0,8,3,3,5,5,3,2,2,2,4,4,6,6, 2,5,0,8,4,4,6,6,2,4,2,7,4,4,7,7,
6,6,0,8,3,3,5,5,4,2,2,2,4,4,6,6, 2,5,0,8,4,4,6,6,2,4,2,7,4,4,7,7,
6,6,0,8,3,3,5,5,3,2,2,2,3,4,6,6, 2,5,0,8,4,4,6,6,2,4,2,7,4,4,7,7,
6,6,0,8,3,3,5,5,4,2,2,2,5,4,6,6, 2,5,0,8,4,4,6,6,2,4,2,7,4,4,7,7,
2,6,2,6,3,3,3,3,2,2,2,2,4,4,4,4, 2,6,0,6,4,4,4,4,2,5,2,5,5,5,5,5,
2,6,2,6,3,3,3,3,2,2,2,2,4,4,4,4, 2,5,0,5,4,4,4,4,2,4,2,4,4,4,4,4,
2,6,2,8,3,3,5,5,2,2,2,2,4,4,6,6, 2,5,0,8,4,4,6,6,2,4,2,7,4,4,7,7,
2,6,2,8,3,3,5,5,2,2,2,2,4,4,6,6, 2,5,0,8,4,4,6,6,2,4,2,7,4,4,7,7];

class Bus {
  constructor() { this.mem = new Uint8Array(65536); this.cyc = 0; }
  read(a) { this.cyc++; return this.mem[a]; }
  write(a, v) { this.cyc++; this.mem[a] = v; }
  idle(n) { this.cyc += n; }
}

let fails = 0;
const check = (cond, msg) => { if (!cond) { fails++; if (fails < 30) console.log('FAIL', msg); } };

// cycle counts
for (let op = 0; op < 256; op++) {
  if (OPTABLE[op][0] === 'JAM') continue;
  const bus = new Bus(); const cpu = new CPU(bus);
  bus.mem[0x0200] = op; cpu.pc = 0x0200; cpu.s = 0xFD;
  const m = OPTABLE[op][0];
  // make branches not taken
  cpu.n = m === 'BPL'; cpu.v = m === 'BVC'; cpu.c = m === 'BCC' ? 1 : 0; cpu.z = m === 'BNE';
  if (m === 'BMI') cpu.n = false; if (m === 'BVS') cpu.v = false; if (m === 'BCS') cpu.c = 0; if (m === 'BEQ') cpu.z = false;
  cpu.step();
  check(bus.cyc === CYC[op], `op ${op.toString(16)} ${OPTABLE[op].join(' ')} cycles ${bus.cyc} expected ${CYC[op]}`);
}

// page-cross and branch-taken extra cycles
{
  const bus = new Bus(); const cpu = new CPU(bus);
  bus.mem.set([0xBD, 0xFF, 0x10], 0x200); cpu.pc = 0x200; cpu.x = 1; cpu.step(); // LDA $10FF,X crosses
  check(bus.cyc === 5, 'LDA abx page cross = 5, got ' + bus.cyc);
  bus.cyc = 0; bus.mem.set([0xD0, 0x10], 0x300); cpu.pc = 0x300; cpu.z = false; cpu.step();
  check(bus.cyc === 3 && cpu.pc === 0x312, 'BNE taken = 3 cycles, pc ' + cpu.pc.toString(16));
  bus.cyc = 0; bus.mem.set([0xD0, 0x7F], 0x3F0); cpu.pc = 0x3F0; cpu.step();
  check(bus.cyc === 4 && cpu.pc === 0x471, 'BNE taken cross = 4 cycles, pc ' + cpu.pc.toString(16));
}

// decimal mode ADC / SBC against BCD arithmetic
const toBcd = n => ((Math.floor(n / 10) % 10) << 4) | (n % 10);
for (let a = 0; a < 100; a++) for (let b = 0; b < 100; b++) for (let c = 0; c < 2; c++) {
  const bus = new Bus(); const cpu = new CPU(bus);
  cpu.d = true; cpu.a = toBcd(a); cpu.c = c; cpu.adc(toBcd(b));
  const s = a + b + c;
  check(cpu.a === toBcd(s % 100) && cpu.c === (s >= 100 ? 1 : 0), `ADC ${a}+${b}+${c}`);
  cpu.a = toBcd(a); cpu.c = c; cpu.sbc(toBcd(b));
  const d = a - b - (1 - c);
  check(cpu.a === toBcd((d + 100) % 100) && cpu.c === (d >= 0 ? 1 : 0), `SBC ${a}-${b}-${1 - c} -> ${cpu.a.toString(16)}`);
}

// binary ADC overflow flag
{
  const bus = new Bus(); const cpu = new CPU(bus);
  cpu.a = 0x50; cpu.c = 0; cpu.adc(0x50); check(cpu.a === 0xA0 && cpu.v && !cpu.c, 'ADC V');
  cpu.a = 0x50; cpu.c = 1; cpu.sbc(0xB0); check(cpu.a === 0xA0 && cpu.v && !cpu.c, 'SBC V ' + cpu.a.toString(16));
}

// small program: sum 1..10 with a loop, JSR/RTS, stack
{
  const bus = new Bus(); const cpu = new CPU(bus);
  const prog = [0xA2, 0x0A, 0xA9, 0x00, 0x18, 0x20, 0x10, 0x02, 0xCA, 0xD0, 0xF9, 0x85, 0x80, 0x02, 0, 0,
    /* 0x210: */ 0x86, 0x81, 0x65, 0x81, 0x60];
  bus.mem.set(prog, 0x200); cpu.pc = 0x200;
  for (let i = 0; i < 200 && !cpu.jammed; i++) cpu.step();
  check(bus.mem[0x80] === 55, 'sum program = ' + bus.mem[0x80]);
}

console.log(fails ? `${fails} failures` : 'CPU tests OK');
