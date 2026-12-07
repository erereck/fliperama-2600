// TIA: video objects, playfield, collisions, HMOVE, frame timing and audio.
// The TIA runs lazily: it catches up to the CPU (3 color clocks per CPU cycle)
// whenever the CPU touches it, so register writes land on the exact color clock.

export const H_CLOCKS = 228;
export const HBLANK = 68;
export const MAX_LINES = 320;          // framebuffer height (PAL frames are 312)
const FORCE_FRAME_LINES = 400;         // frame ends on its own if VSYNC never comes
const MIN_FRAME_LINES = 100;

// ----- lookup tables -----
const REV = new Uint8Array(256);
for (let i = 0; i < 256; i++) { let r = 0; for (let b = 0; b < 8; b++) if (i & (1 << b)) r |= 0x80 >> b; REV[i] = r; }

const COPY_OFFSETS = [[0], [0, 16], [0, 32], [0, 16, 32], [0, 64], [0], [0, 32, 64], [0]];
function makeDecode(base) {
  return COPY_OFFSETS.map(offs => {
    const t = new Uint8Array(160);
    for (const o of offs) t[(base + o) % 160] = 1;
    return t;
  });
}
const DECODE_P = makeDecode(154);
const DECODE_M = makeDecode(155);
const DECODE_BL = makeDecode(155)[0];

// object bits in the pixel mask
const P0 = 1, M0 = 2, P1 = 4, M1 = 8, BL = 16, PF = 32;
// collision word: register r bit7 -> bit 2r+1, bit6 -> bit 2r
const CX = new Uint16Array(64);
for (let m = 0; m < 64; m++) {
  let c = 0;
  const has = b => (m & b) !== 0;
  if (has(M0) && has(P1)) c |= 1 << 1; if (has(M0) && has(P0)) c |= 1 << 0;   // CXM0P
  if (has(M1) && has(P0)) c |= 1 << 3; if (has(M1) && has(P1)) c |= 1 << 2;   // CXM1P
  if (has(P0) && has(PF)) c |= 1 << 5; if (has(P0) && has(BL)) c |= 1 << 4;   // CXP0FB
  if (has(P1) && has(PF)) c |= 1 << 7; if (has(P1) && has(BL)) c |= 1 << 6;   // CXP1FB
  if (has(M0) && has(PF)) c |= 1 << 9; if (has(M0) && has(BL)) c |= 1 << 8;   // CXM0FB
  if (has(M1) && has(PF)) c |= 1 << 11; if (has(M1) && has(BL)) c |= 1 << 10; // CXM1FB
  if (has(BL) && has(PF)) c |= 1 << 13;                                        // CXBLPF
  if (has(P0) && has(P1)) c |= 1 << 15; if (has(M0) && has(M1)) c |= 1 << 14; // CXPPMM
  CX[m] = c;
}
// colour source per pixel mask: 0 BK, 1 COLUP0, 2 COLUP1, 3 COLUPF, 4 PF in score mode
const SRC_NORMAL = new Uint8Array(64), SRC_SCORE = new Uint8Array(64), SRC_PFP = new Uint8Array(64);
for (let m = 0; m < 64; m++) {
  const p0 = m & (P0 | M0), p1 = m & (P1 | M1), bl = m & BL, pf = m & PF;
  SRC_NORMAL[m] = p0 ? 1 : p1 ? 2 : (bl || pf) ? 3 : 0;
  SRC_SCORE[m] = p0 ? 1 : pf ? 4 : p1 ? 2 : bl ? 3 : 0;
  SRC_PFP[m] = (bl || pf) ? 3 : p0 ? 1 : p1 ? 2 : 0;
}

// write delays in color clocks (relative to the end of the CPU write cycle)
const DELAY = new Uint8Array(64);
DELAY[0x0D] = DELAY[0x0E] = DELAY[0x0F] = 2;           // PF0-2
DELAY[0x1B] = DELAY[0x1C] = 1;                          // GRP0/1
DELAY[0x1D] = DELAY[0x1E] = DELAY[0x1F] = 1;            // ENAM0/1 ENABL
DELAY[0x0B] = DELAY[0x0C] = 1;                          // REFP0/1
DELAY[0x20] = DELAY[0x21] = DELAY[0x22] = DELAY[0x23] = DELAY[0x24] = 2; // HMxx
DELAY[0x2B] = 2;                                        // HMCLR
DELAY[0x2A] = 6;                                        // HMOVE
DELAY[0x01] = 1;                                        // VBLANK

// ----- objects -----
class Player {
  constructor() {
    this.counter = 0; this.rendering = false; this.rc = 0;
    this.nusiz = 0; this.shift = 0; this.len = 8; this.start = -5; this.decode = DECODE_P[0];
    this.grpNew = 0; this.grpOld = 0; this.vdel = false; this.refl = false; this.pattern = 0;
    this.hmm = 8; this.moving = false;
  }
  setNusiz(v) {
    const m = v & 7; this.nusiz = v;
    this.decode = DECODE_P[m];
    this.shift = m === 5 ? 1 : m === 7 ? 2 : 0;
    this.len = 8 << this.shift;
    this.start = this.shift ? -6 : -5;
  }
  update() { const g = this.vdel ? this.grpOld : this.grpNew; this.pattern = this.refl ? REV[g] : g; }
  resp(cv) {
    this.counter = cv;
    if (this.rendering && this.rc < 0) this.rc = this.start + (cv - 155);
  }
  tick() {
    const c = this.counter;
    if (this.decode[c] === 1) { this.rendering = true; this.rc = this.start; }
    else if (this.rendering && ++this.rc >= this.len) this.rendering = false;
    this.counter = c === 159 ? 0 : c + 1;
  }
}
class Missile {
  constructor() {
    this.counter = 0; this.rendering = false; this.rc = 0; this.width = 1; this.decode = DECODE_M[0];
    this.enam = false; this.resmp = false; this.enabled = false; this.hmm = 8; this.moving = false;
  }
  setNusiz(v) { this.decode = DECODE_M[v & 7]; this.width = 1 << ((v >> 4) & 3); }
  resm(cv) { this.counter = cv; if (this.rendering && this.rc < 0) this.rc = -4 + (cv - 156); }
  tick() {
    const c = this.counter;
    if (this.decode[c] === 1) { this.rendering = true; this.rc = -4; }
    else if (this.rendering && ++this.rc >= this.width) this.rendering = false;
    this.counter = c === 159 ? 0 : c + 1;
  }
}
class Ball {
  constructor() {
    this.counter = 0; this.rendering = false; this.rc = 0; this.width = 1;
    this.enNew = false; this.enOld = false; this.vdel = false; this.enabled = false; this.hmm = 8; this.moving = false;
  }
  update() { this.enabled = this.vdel ? this.enOld : this.enNew; }
  resbl(cv) { this.counter = cv; this.rendering = true; this.rc = -4 + (cv - 156); }
  tick() {
    const c = this.counter;
    if (DECODE_BL[c] === 1) { this.rendering = true; this.rc = -4; }
    else if (this.rendering && ++this.rc >= this.width) this.rendering = false;
    this.counter = c === 159 ? 0 : c + 1;
  }
}

// ----- audio (gate-level channel model) -----
class AudioChannel {
  constructor() {
    this.audc = 0; this.audf = 0; this.audv = 0;
    this.clockEnable = false; this.noiseFeedback = false; this.noiseCounterBit4 = false;
    this.pulseCounterHold = false; this.divCounter = 0; this.pulseCounter = 0; this.noiseCounter = 0;
  }
  phase0() {
    if (this.clockEnable) {
      const nc = this.noiseCounter, pc = this.pulseCounter, audc = this.audc;
      this.noiseCounterBit4 = (nc & 0x01) !== 0;
      switch (audc & 0x03) {
        case 0: case 1: this.pulseCounterHold = false; break;
        case 2: this.pulseCounterHold = (nc & 0x1E) !== 0x02; break;
        case 3: this.pulseCounterHold = !this.noiseCounterBit4; break;
      }
      if ((audc & 0x03) === 0) {
        this.noiseFeedback = ((pc ^ nc) & 0x01) !== 0 || !(nc !== 0 || pc !== 0x0A) || (audc & 0x0C) === 0;
      } else {
        this.noiseFeedback = (((nc & 0x04) ? 1 : 0) ^ (nc & 0x01)) !== 0 || nc === 0;
      }
    }
    this.clockEnable = this.divCounter === this.audf;
    if (this.divCounter === this.audf || this.divCounter === 0x1F) this.divCounter = 0;
    else this.divCounter++;
  }
  phase1() {
    if (this.clockEnable) {
      const pc = this.pulseCounter, audc = this.audc;
      let fb;
      switch (audc >> 2) {
        case 0: fb = ((((pc & 0x02) ? 1 : 0) ^ (pc & 0x01)) !== 0) && pc !== 0x0A && (audc & 0x03) !== 0; break;
        case 1: fb = (pc & 0x08) === 0; break;
        case 2: fb = !this.noiseCounterBit4; break;
        default: fb = !((pc & 0x02) !== 0 || (pc & 0x0E) === 0); break;
      }
      this.noiseCounter >>= 1;
      if (this.noiseFeedback) this.noiseCounter |= 0x10;
      if (!this.pulseCounterHold) {
        this.pulseCounter = ~(pc >> 1) & 0x07;
        if (fb) this.pulseCounter |= 0x08;
      }
    }
    return (this.pulseCounter & 0x01) * this.audv;
  }
}
const AUDIO_FIELDS = ['audc', 'audf', 'audv', 'clockEnable', 'noiseFeedback', 'noiseCounterBit4', 'pulseCounterHold', 'divCounter', 'pulseCounter', 'noiseCounter'];

// Non-linear DAC mix of both channels (sum of volumes 0..30)
const MIX = new Float32Array(31);
for (let v = 0; v <= 30; v++) MIX[v] = (v / 30) * (30 + 30) / (30 + v);

export class TIA {
  constructor(sys) {
    this.sys = sys;
    this.fbA = new Uint8Array(160 * MAX_LINES);
    this.fbB = new Uint8Array(160 * MAX_LINES);
    this.back = this.fbA;   // being drawn
    this.front = this.fbB;  // last complete frame
    this.audioBuf = new Float32Array(2048);
    this.audioLen = 0;
    this.p0 = new Player(); this.p1 = new Player();
    this.m0 = new Missile(); this.m1 = new Missile();
    this.bl = new Ball();
    this.objs = [this.p0, this.p1, this.m0, this.m1, this.bl];
    this.a0 = new AudioChannel(); this.a1 = new AudioChannel();
    this.dq = [];     // delayed writes [reg, value, remaining]
    this.frameCount = 0;
    this.input = null; // set by system
    this.reset();
  }

  reset() {
    this.clock = 0;           // color clocks processed
    this.h = 0; this.y = 0;
    this.audioCounter = 0;
    this.vsync = false; this.vblank = false; this.vblankReg = 0;
    this.extHblank = false; this.hblankEnd = HBLANK;
    this.colup0 = 0; this.colup1 = 0; this.colupf = 0; this.colubk = 0;
    this.ctrlpf = 0; this.pfReflect = false; this.prio = 0; this.pf0 = 0; this.pf1 = 0; this.pf2 = 0;
    this.pfPattern = 0; this.pfBit = 0; this.pfReflLatched = false;
    this.collisions = 0;
    this.moving = false; this.movementClock = 0;
    this.dq.length = 0;
    this.lineHasPicture = false;
    this.visMin = 999; this.visMax = -1;
    this.frameLines = 262; this.lastVisMin = 0; this.lastVisMax = 0;
    this.frameDone = false;
    this.wsync = false;
    this.latch4 = true; this.latch5 = true;
    this.dumpCycle = 0;
    for (const o of [this.p0, this.p1]) { o.counter = 0; o.rendering = false; o.setNusiz(0); o.grpNew = o.grpOld = 0; o.vdel = o.refl = false; o.update(); o.hmm = 8; o.moving = false; }
    for (const o of [this.m0, this.m1]) { o.counter = 0; o.rendering = false; o.setNusiz(0); o.enam = o.resmp = o.enabled = false; o.hmm = 8; o.moving = false; }
    const b = this.bl; b.counter = 0; b.rendering = false; b.width = 1; b.enNew = b.enOld = b.vdel = b.enabled = false; b.hmm = 8; b.moving = false;
    for (const a of [this.a0, this.a1]) for (const k of AUDIO_FIELDS) a[k] = typeof a[k] === 'boolean' ? false : 0;
  }

  // catch up to the CPU
  sync() { const target = this.sys.cyc * 3; if (this.clock < target) this.run(target); }

  run(target) {
    const p0 = this.p0, p1 = this.p1, m0 = this.m0, m1 = this.m1, bl = this.bl;
    let h = this.h;
    let fb = this.back, row = this.y * 160;
    while (this.clock < target) {
      if (this.dq.length !== 0) { this.h = h; this.runDelayQueue(); }
      if (h === 0) { this.extHblank = false; this.hblankEnd = HBLANK; }
      if (this.moving && (h & 3) === 0) this.tickMovement(h < this.hblankEnd);
      // audio: two samples per scanline
      const ac = this.audioCounter;
      if (ac === 9 || ac === 81) { this.a0.phase0(); this.a1.phase0(); }
      else if (ac === 37 || ac === 149) {
        const s = this.a0.phase1() + this.a1.phase1();
        if (this.audioLen < this.audioBuf.length) this.audioBuf[this.audioLen++] = MIX[s];
      }
      this.audioCounter = ac === 227 ? 0 : ac + 1;

      if (h >= HBLANK) {
        const x = h - HBLANK;
        // playfield latch every 4 pixels
        if ((x & 3) === 0) {
          if (x === 0 || x === 80) this.pfReflLatched = this.pfReflect;
          const blk = x >> 2;
          const idx = blk < 20 ? blk : (this.pfReflLatched ? 39 - blk : blk - 20);
          this.pfBit = (this.pfPattern >> idx) & 1;
        }
        if (h < this.hblankEnd) {
          // HMOVE "comb": extended blank
          if (row < fb.length) fb[row + x] = 0;
        } else {
          let mask = 0;
          if (p0.rendering && p0.rc >= 0) mask |= (p0.pattern >> (7 - (p0.rc >> p0.shift))) & 1;
          if (m0.enabled && m0.rendering && m0.rc >= 0) mask |= M0;
          if (p1.rendering && p1.rc >= 0) mask |= ((p1.pattern >> (7 - (p1.rc >> p1.shift))) & 1) << 2;
          if (m1.enabled && m1.rendering && m1.rc >= 0) mask |= M1;
          if (bl.enabled && bl.rendering && bl.rc >= 0) mask |= BL;
          if (this.pfBit) mask |= PF;
          let color = 0;
          if (!this.vblank) {
            this.lineHasPicture = true;
            if (mask !== 0) {
              this.collisions |= CX[mask];
              const src = this.prio === 0 ? SRC_NORMAL[mask] : this.prio === 1 ? SRC_SCORE[mask] : SRC_PFP[mask];
              color = src === 1 ? this.colup0 : src === 2 ? this.colup1 : src === 3 ? this.colupf
                : src === 4 ? (x < 80 ? this.colup0 : this.colup1) : this.colubk;
            } else color = this.colubk;
          }
          if (row < fb.length) fb[row + x] = color;
          p0.tick(); p1.tick(); m0.tick(); m1.tick(); bl.tick();
        }
      }
      this.clock++;
      if (++h === H_CLOCKS) {
        h = 0;
        if (this.lineHasPicture) {
          if (this.y < this.visMin) this.visMin = this.y;
          if (this.y > this.visMax) this.visMax = this.y;
          this.lineHasPicture = false;
        }
        this.y++;
        if (this.y >= FORCE_FRAME_LINES) this.endFrame(true);
        fb = this.back; row = this.y * 160;
        this.h = h;
      }
    }
    this.h = h;
  }

  tickMovement(hblank) {
    const mc = this.movementClock > 15 ? 0 : this.movementClock;
    let any = false;
    for (const o of this.objs) {
      if (!o.moving) continue;
      if (mc === o.hmm) o.moving = false;
      else { any = true; if (hblank) o.tick(); }
    }
    this.moving = any;
    this.movementClock++;
  }

  endFrame(forced = false) {
    this.lastForced = forced;
    if (this.lineHasPicture) {
      if (this.y < this.visMin) this.visMin = this.y;
      if (this.y > this.visMax) this.visMax = this.y;
      this.lineHasPicture = false;
    }
    this.frameLines = this.y;
    this.lastVisMin = this.visMin; this.lastVisMax = this.visMax;
    this.visMin = 999; this.visMax = -1;
    const t = this.front; this.front = this.back; this.back = t;
    this.y = 0;
    this.frameDone = true;
    this.frameCount++;
  }

  runDelayQueue() {
    const q = this.dq;
    for (let i = 0; i < q.length; i++) {
      const e = q[i];
      if (e[2]-- === 0) { this.apply(e[0], e[1]); q.splice(i, 1); i--; }
    }
  }

  // CPU write
  write(a, v) {
    this.sync();
    const r = a & 0x3F;
    const d = DELAY[r];
    if (d) { this.dq.push([r, v, d - 1]); return; }
    this.apply(r, v);
  }

  apply(r, v) {
    const h = this.h;
    switch (r) {
      case 0x00: { // VSYNC
        const on = (v & 2) !== 0;
        if (on && !this.vsync && this.y >= MIN_FRAME_LINES) this.endFrame();
        this.vsync = on; break;
      }
      case 0x01: // VBLANK
        if ((this.vblankReg & 0x80) && !(v & 0x80)) this.dumpCycle = this.sys.cyc;
        if ((v & 0x40) && !(this.vblankReg & 0x40)) { this.latch4 = true; this.latch5 = true; }
        this.vblankReg = v; this.vblank = (v & 2) !== 0; break;
      case 0x02: this.wsync = true; break; // WSYNC
      case 0x03: break; // RSYNC (not emulated)
      case 0x04: this.p0.setNusiz(v); this.m0.setNusiz(v); break;
      case 0x05: this.p1.setNusiz(v); this.m1.setNusiz(v); break;
      case 0x06: this.colup0 = v & 0xFE; break;
      case 0x07: this.colup1 = v & 0xFE; break;
      case 0x08: this.colupf = v & 0xFE; break;
      case 0x09: this.colubk = v & 0xFE; break;
      case 0x0A:
        this.ctrlpf = v; this.pfReflect = (v & 1) !== 0;
        this.prio = (v & 4) ? 2 : (v & 2) ? 1 : 0;
        this.bl.width = 1 << ((v >> 4) & 3); break;
      case 0x0B: this.p0.refl = (v & 8) !== 0; this.p0.update(); break;
      case 0x0C: this.p1.refl = (v & 8) !== 0; this.p1.update(); break;
      case 0x0D: this.pf0 = v; this.updatePF(); break;
      case 0x0E: this.pf1 = v; this.updatePF(); break;
      case 0x0F: this.pf2 = v; this.updatePF(); break;
      case 0x10: this.p0.resp(this.resCounter(155, h)); break;
      case 0x11: this.p1.resp(this.resCounter(155, h)); break;
      case 0x12: this.m0.resm(this.resCounter(156, h)); break;
      case 0x13: this.m1.resm(this.resCounter(156, h)); break;
      case 0x14: this.bl.resbl(this.resCounter(156, h)); break;
      case 0x15: this.a0.audc = v & 0x0F; break;
      case 0x16: this.a1.audc = v & 0x0F; break;
      case 0x17: this.a0.audf = v & 0x1F; break;
      case 0x18: this.a1.audf = v & 0x1F; break;
      case 0x19: this.a0.audv = v & 0x0F; break;
      case 0x1A: this.a1.audv = v & 0x0F; break;
      case 0x1B: // GRP0 (also shuffles GRP1)
        this.p0.grpNew = v; this.p1.grpOld = this.p1.grpNew; this.p0.update(); this.p1.update(); break;
      case 0x1C: // GRP1 (also shuffles GRP0 and ENABL)
        this.p1.grpNew = v; this.p0.grpOld = this.p0.grpNew; this.bl.enOld = this.bl.enNew;
        this.p0.update(); this.p1.update(); this.bl.update(); break;
      case 0x1D: this.m0.enam = (v & 2) !== 0; this.m0.enabled = this.m0.enam && !this.m0.resmp; break;
      case 0x1E: this.m1.enam = (v & 2) !== 0; this.m1.enabled = this.m1.enam && !this.m1.resmp; break;
      case 0x1F: this.bl.enNew = (v & 2) !== 0; this.bl.update(); break;
      case 0x20: this.p0.hmm = (v >> 4) ^ 8; break;
      case 0x21: this.p1.hmm = (v >> 4) ^ 8; break;
      case 0x22: this.m0.hmm = (v >> 4) ^ 8; break;
      case 0x23: this.m1.hmm = (v >> 4) ^ 8; break;
      case 0x24: this.bl.hmm = (v >> 4) ^ 8; break;
      case 0x25: this.p0.vdel = (v & 1) !== 0; this.p0.update(); break;
      case 0x26: this.p1.vdel = (v & 1) !== 0; this.p1.update(); break;
      case 0x27: this.bl.vdel = (v & 1) !== 0; this.bl.update(); break;
      case 0x28: this.resmp(this.m0, this.p0, v); break;
      case 0x29: this.resmp(this.m1, this.p1, v); break;
      case 0x2A: // HMOVE
        this.movementClock = 0; this.moving = true;
        if (h > 0 && h < HBLANK && !this.extHblank) { this.extHblank = true; this.hblankEnd = HBLANK + 8; }
        else if (h >= HBLANK) { /* late HMOVE: no comb on this line */ }
        this.p0.moving = this.p1.moving = this.m0.moving = this.m1.moving = this.bl.moving = true;
        break;
      case 0x2B: this.p0.hmm = this.p1.hmm = this.m0.hmm = this.m1.hmm = this.bl.hmm = 8; break; // HMCLR
      case 0x2C: this.collisions = 0; break; // CXCLR
    }
  }

  // counter value an object gets when reset at the current clock.
  // base = value in the visible area; +2 during HBLANK, +1 during the HMOVE extension.
  resCounter(base, h) {
    if (h < HBLANK) return base + 2;
    if (h < this.hblankEnd) return base + 1;
    return base;
  }

  resmp(m, p, v) {
    const on = (v & 2) !== 0;
    if (m.resmp && !on) {
      const off = p.shift === 0 ? 4 : p.shift === 1 ? 8 : 16;
      m.counter = (p.counter - off + 160) % 160;
    }
    m.resmp = on; m.enabled = m.enam && !on;
  }

  updatePF() {
    // bit i = playfield block i (0..19) of the left half
    const p = ((this.pf0 >> 4) & 0x0F) | (REV[this.pf1] << 4) | (this.pf2 << 12);
    this.pfPattern = p;
  }

  // CPU read: collision and input registers (bits 7-6 driven, rest is open bus)
  read(a) {
    this.sync();
    const r = a & 0x0F;
    let v = 0;
    if (r < 8) v = ((this.collisions >> (r * 2)) & 3) << 6;
    else {
      const inp = this.input;
      switch (r) {
        case 8: case 9: case 10: case 11: v = this.paddleBit(r - 8); break;
        case 12: {
          const pressed = inp.fire[0];
          if (this.vblankReg & 0x40) { if (pressed) this.latch4 = false; v = this.latch4 ? 0x80 : 0; }
          else v = pressed ? 0 : 0x80;
          break;
        }
        case 13: {
          const pressed = inp.fire[1];
          if (this.vblankReg & 0x40) { if (pressed) this.latch5 = false; v = this.latch5 ? 0x80 : 0; }
          else v = pressed ? 0 : 0x80;
          break;
        }
        default: v = 0;
      }
    }
    return v | (this.sys.dataBus & 0x3F);
  }

  paddleBit(i) {
    if (this.vblankReg & 0x80) return 0; // capacitors dumped
    const pos = this.input.paddle[i]; // 0..1 (resistance fraction), <0 = not connected
    if (pos < 0) return 0x80;
    const needed = pos * this.input.paddleMaxCycles;
    return (this.sys.cyc - this.dumpCycle) > needed ? 0x80 : 0;
  }

  // ----- state -----
  saveState() {
    const o = {};
    for (const k of TIA_FIELDS) o[k] = this[k];
    o.dq = this.dq.map(e => e.slice());
    for (const [name] of OBJS) o[name] = pick(this[name], OBJ_FIELDS[name]);
    o.a0 = pick(this.a0, AUDIO_FIELDS); o.a1 = pick(this.a1, AUDIO_FIELDS);
    return o;
  }
  loadState(o) {
    for (const k of TIA_FIELDS) if (k in o) this[k] = o[k];
    this.dq = (o.dq || []).map(e => e.slice());
    for (const [name] of OBJS) Object.assign(this[name], o[name]);
    this.p0.setNusiz(this.p0.nusiz); this.p1.setNusiz(this.p1.nusiz);
    this.m0.decode = DECODE_M[this.p0.nusiz & 7]; this.m1.decode = DECODE_M[this.p1.nusiz & 7];
    this.p0.update(); this.p1.update(); this.bl.update();
    Object.assign(this.a0, o.a0); Object.assign(this.a1, o.a1);
    this.audioLen = 0;
  }
}

const TIA_FIELDS = ['clock', 'h', 'y', 'audioCounter', 'vsync', 'vblank', 'vblankReg', 'extHblank', 'hblankEnd',
  'colup0', 'colup1', 'colupf', 'colubk', 'ctrlpf', 'pfReflect', 'prio', 'pf0', 'pf1', 'pf2', 'pfPattern', 'pfBit',
  'pfReflLatched', 'collisions', 'moving', 'movementClock', 'lineHasPicture', 'visMin', 'visMax', 'wsync',
  'latch4', 'latch5', 'dumpCycle'];
const OBJS = [['p0'], ['p1'], ['m0'], ['m1'], ['bl']];
const OBJ_FIELDS = {
  p0: ['counter', 'rendering', 'rc', 'nusiz', 'grpNew', 'grpOld', 'vdel', 'refl', 'hmm', 'moving'],
  m0: ['counter', 'rendering', 'rc', 'width', 'enam', 'resmp', 'enabled', 'hmm', 'moving'],
  bl: ['counter', 'rendering', 'rc', 'width', 'enNew', 'enOld', 'vdel', 'enabled', 'hmm', 'moving'],
};
OBJ_FIELDS.p1 = OBJ_FIELDS.p0; OBJ_FIELDS.m1 = OBJ_FIELDS.m0;
function pick(obj, keys) { const o = {}; for (const k of keys) o[k] = obj[k]; return o; }
