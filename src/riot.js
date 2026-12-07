// RIOT (6532): I/O ports and interval timer. RAM lives in the system object.
// The timer is evaluated lazily from the CPU cycle counter.
const SHIFTS = [0, 3, 6, 10];

export class RIOT {
  constructor(sys) {
    this.sys = sys;
    this.input = null;
    this.reset();
  }
  reset() {
    this.ora = 0; this.ddra = 0; this.orb = 0; this.ddrb = 0;
    this.tStart = 0; this.tValue = (Math.random() * 256) | 0; this.tShift = 10;
    this.tFlagCleared = false;
  }
  // timer clocks remaining (negative once expired)
  timerClocks() { return ((this.tValue << this.tShift) - 1) - (this.sys.cyc - this.tStart); }
  intim() {
    const t = this.timerClocks();
    return t >= 0 ? (t >> this.tShift) & 0xFF : t & 0xFF;
  }
  read(a) {
    if ((a & 0x04) === 0) {
      switch (a & 3) {
        case 0: return (this.input.swcha & ~this.ddra) | (this.ora & this.ddra);
        case 1: return this.ddra;
        case 2: return (this.input.swchb & ~this.ddrb) | (this.orb & this.ddrb);
        default: return this.ddrb;
      }
    }
    if ((a & 1) === 0) { // INTIM
      const t = this.timerClocks();
      if (t < -1) this.tFlagCleared = true;
      return t >= 0 ? (t >> this.tShift) & 0xFF : t & 0xFF;
    }
    // TIMINT
    const t = this.timerClocks();
    return (t < 0 && !this.tFlagCleared) ? 0x80 : 0;
  }
  peek(a) { // side-effect free (debugger)
    if ((a & 0x04) === 0) return this.read(a);
    if ((a & 1) === 0) return this.intim();
    return (this.timerClocks() < 0 && !this.tFlagCleared) ? 0x80 : 0;
  }
  write(a, v) {
    if ((a & 0x04) === 0) {
      switch (a & 3) {
        case 0: this.ora = v; break;
        case 1: this.ddra = v; break;
        case 2: this.orb = v; break;
        default: this.ddrb = v; break;
      }
      return;
    }
    if (a & 0x10) { // timer
      this.tShift = SHIFTS[a & 3];
      this.tValue = v;
      this.tStart = this.sys.cyc;
      this.tFlagCleared = false;
    }
    // edge-detect control: not used by 2600 software, ignored
  }
  saveState() {
    return { ora: this.ora, ddra: this.ddra, orb: this.orb, ddrb: this.ddrb, tStart: this.tStart, tValue: this.tValue, tShift: this.tShift, tFlagCleared: this.tFlagCleared };
  }
  loadState(o) { Object.assign(this, o); }
}
