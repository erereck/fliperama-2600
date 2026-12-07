// Cartridges and bank-switching schemes.
// read/write receive the 12-bit offset inside the $1000-$1FFF window.
// Carts with `snoop = true` also see every bus access via snoop(addr13, value, isWrite).

const rnd = n => { const a = new Uint8Array(n); for (let i = 0; i < n; i++) a[i] = (Math.random() * 256) | 0; return a; };

class Cart {
  constructor(rom, sys) {
    this.rom = rom; this.sys = sys; this.needsSnoop = false; this.ram = null;
  }
  reset() {}
  read(off) { return this.rom[off % this.rom.length]; }
  write(off, v) {}
  peek(off) { return this.read(off); }
  bankInfo() { return ''; }
  saveState() { return { ram: this.ram ? this.ram.slice() : null, ...this.extraState() }; }
  loadState(o) { if (this.ram && o.ram) this.ram.set(o.ram); this.loadExtra(o); }
  extraState() { return {}; }
  loadExtra(o) {}
}

// 2K / 4K, mirrored
class CartPlain extends Cart {
  constructor(rom, sys) { super(rom, sys); this.mask = rom.length - 1; }
  read(off) { return this.rom[off & this.mask]; }
  peek(off) { return this.rom[off & this.mask]; }
}

// 4K + Superchip (homebrew "4KSC")
// F8 / F6 / F4 / EF (+SC): hotspots at the top of the 4K window
class CartF extends Cart {
  constructor(rom, sys, hsLo, banks, sc, start) {
    super(rom, sys);
    this.hsLo = hsLo; this.hsHi = hsLo + banks - 1; this.banks = banks; this.sc = sc;
    this.start = start; this.bank = start;
    if (sc) this.ram = rnd(128);
  }
  reset() { this.bank = this.start; }
  read(off) {
    if (this.sc && off < 0x100) {
      if (off >= 0x80) return this.ram[off & 0x7F];
      const v = this.sys.dataBus; this.ram[off] = v; return v; // read from write port
    }
    if (off >= this.hsLo && off <= this.hsHi) this.bank = off - this.hsLo;
    return this.rom[(this.bank << 12) | off];
  }
  peek(off) {
    if (this.sc && off < 0x100) return off >= 0x80 ? this.ram[off & 0x7F] : 0;
    return this.rom[(this.bank << 12) | off];
  }
  write(off, v) {
    if (this.sc && off < 0x80) { this.ram[off] = v; return; }
    if (off >= this.hsLo && off <= this.hsHi) this.bank = off - this.hsLo;
  }
  bankInfo() { return `banco ${this.bank}/${this.banks}`; }
  extraState() { return { bank: this.bank }; }
  loadExtra(o) { this.bank = o.bank; }
}

// FA: CBS RAM Plus (12K + 256 bytes)
class CartFA extends Cart {
  constructor(rom, sys) { super(rom, sys); this.ram = rnd(256); this.bank = 2; }
  reset() { this.bank = 2; }
  read(off) {
    if (off < 0x200) {
      if (off >= 0x100) return this.ram[off & 0xFF];
      const v = this.sys.dataBus; this.ram[off] = v; return v;
    }
    if (off >= 0xFF8 && off <= 0xFFA) this.bank = off - 0xFF8;
    return this.rom[(this.bank << 12) | off];
  }
  peek(off) { return off < 0x200 ? (off >= 0x100 ? this.ram[off & 0xFF] : 0) : this.rom[(this.bank << 12) | off]; }
  write(off, v) {
    if (off < 0x100) { this.ram[off] = v; return; }
    if (off >= 0xFF8 && off <= 0xFFA) this.bank = off - 0xFF8;
  }
  bankInfo() { return `banco ${this.bank}/3`; }
  extraState() { return { bank: this.bank }; }
  loadExtra(o) { this.bank = o.bank; }
}

// F0: Dynacom Megaboy, 64K, $1FF0 advances the bank
class CartF0 extends Cart {
  constructor(rom, sys) { super(rom, sys); this.bank = 15; }
  reset() { this.bank = 15; }
  read(off) { if (off === 0xFF0) this.bank = (this.bank + 1) & 15; return this.rom[(this.bank << 12) | off]; }
  peek(off) { return this.rom[(this.bank << 12) | off]; }
  write(off) { if (off === 0xFF0) this.bank = (this.bank + 1) & 15; }
  bankInfo() { return `banco ${this.bank}/16`; }
  extraState() { return { bank: this.bank }; }
  loadExtra(o) { this.bank = o.bank; }
}

// E0: Parker Brothers, four 1K slices, last fixed to bank 7
class CartE0 extends Cart {
  constructor(rom, sys) { super(rom, sys); this.seg = [4, 5, 6, 7]; }
  reset() { this.seg = [4, 5, 6, 7]; }
  hot(off) { if (off >= 0xFE0 && off <= 0xFF7) this.seg[(off - 0xFE0) >> 3] = off & 7; }
  read(off) { this.hot(off); return this.rom[(this.seg[off >> 10] << 10) | (off & 0x3FF)]; }
  peek(off) { return this.rom[(this.seg[off >> 10] << 10) | (off & 0x3FF)]; }
  write(off) { this.hot(off); }
  bankInfo() { return `fatias ${this.seg.join(',')}`; }
  extraState() { return { seg: this.seg.slice() }; }
  loadExtra(o) { this.seg = o.seg.slice(); }
}

// FE: Activision, bank chosen by the data of the access after $01FE
class CartFE extends Cart {
  constructor(rom, sys) { super(rom, sys); this.needsSnoop = true; this.bank = 0; this.lastFE = false; }
  reset() { this.bank = 0; this.lastFE = false; }
  read(off) { return this.rom[(this.bank << 12) | off]; }
  peek(off) { return this.rom[(this.bank << 12) | off]; }
  snoop(a, v) {
    if (this.lastFE) { this.bank = (v & 0x20) ? 0 : 1; this.lastFE = false; return; }
    this.lastFE = a === 0x01FE;
  }
  bankInfo() { return `banco ${this.bank}/2`; }
  extraState() { return { bank: this.bank, lastFE: this.lastFE }; }
  loadExtra(o) { this.bank = o.bank; this.lastFE = o.lastFE; }
}

// 3F (Tigervision) and 3E (with RAM): 2K banks in $1000-$17FF, last 2K fixed
class Cart3F extends Cart {
  constructor(rom, sys, withRam) {
    super(rom, sys); this.needsSnoop = true; this.n = rom.length >> 11; this.bank = 0; this.withRam = withRam;
    this.ramMode = false; this.ramBank = 0;
    if (withRam) this.ram = rnd(32768);
  }
  reset() { this.bank = 0; this.ramMode = false; }
  read(off) {
    if (off < 0x800) {
      if (this.ramMode) {
        if (off < 0x400) return this.ram[(this.ramBank << 10) | off];
        const v = this.sys.dataBus; this.ram[(this.ramBank << 10) | (off & 0x3FF)] = v; return v;
      }
      return this.rom[(this.bank << 11) | off];
    }
    return this.rom[((this.n - 1) << 11) | (off & 0x7FF)];
  }
  peek(off) {
    if (off < 0x800) return this.ramMode ? (off < 0x400 ? this.ram[(this.ramBank << 10) | off] : 0) : this.rom[(this.bank << 11) | off];
    return this.rom[((this.n - 1) << 11) | (off & 0x7FF)];
  }
  write(off, v) {
    if (this.ramMode && off >= 0x400 && off < 0x800) this.ram[(this.ramBank << 10) | (off & 0x3FF)] = v;
  }
  snoop(a, v, w) {
    if (!w || a > 0x3F) return;
    if (this.withRam) {
      if (a === 0x3F) { this.bank = v % this.n; this.ramMode = false; }
      else if (a === 0x3E) { this.ramBank = v & 31; this.ramMode = true; }
    } else this.bank = v % this.n;
  }
  bankInfo() { return this.ramMode ? `RAM ${this.ramBank}` : `banco ${this.bank}/${this.n}`; }
  extraState() { return { bank: this.bank, ramMode: this.ramMode, ramBank: this.ramBank }; }
  loadExtra(o) { this.bank = o.bank; this.ramMode = o.ramMode; this.ramBank = o.ramBank; }
}

// E7: M-Network, 2K banks + 2K RAM
class CartE7 extends Cart {
  constructor(rom, sys) {
    super(rom, sys); this.n = rom.length >> 11; this.ram = rnd(2048);
    this.bank = 0; this.ramLow = false; this.ramBank = 0;
  }
  reset() { this.bank = 0; this.ramLow = false; this.ramBank = 0; }
  hot(off) {
    if (off >= 0xFE0 && off <= 0xFE7) {
      const b = off & 7;
      if (b === 7) this.ramLow = true; else { this.ramLow = false; this.bank = b % (this.n - 1); }
    } else if (off >= 0xFE8 && off <= 0xFEB) this.ramBank = off & 3;
  }
  read(off) {
    this.hot(off);
    if (off < 0x800) {
      if (this.ramLow) {
        if (off >= 0x400) return this.ram[off & 0x3FF];
        const v = this.sys.dataBus; this.ram[off] = v; return v;
      }
      return this.rom[(this.bank << 11) | off];
    }
    if (off < 0xA00) {
      if (off >= 0x900) return this.ram[0x400 | (this.ramBank << 8) | (off & 0xFF)];
      const v = this.sys.dataBus; this.ram[0x400 | (this.ramBank << 8) | (off & 0xFF)] = v; return v;
    }
    return this.rom[((this.n - 1) << 11) | (off & 0x7FF)];
  }
  peek(off) {
    if (off < 0x800) return this.ramLow ? (off >= 0x400 ? this.ram[off & 0x3FF] : 0) : this.rom[(this.bank << 11) | off];
    if (off < 0xA00) return off >= 0x900 ? this.ram[0x400 | (this.ramBank << 8) | (off & 0xFF)] : 0;
    return this.rom[((this.n - 1) << 11) | (off & 0x7FF)];
  }
  write(off, v) {
    this.hot(off);
    if (off < 0x400 && this.ramLow) this.ram[off] = v;
    else if (off >= 0x800 && off < 0x900) this.ram[0x400 | (this.ramBank << 8) | (off & 0xFF)] = v;
  }
  bankInfo() { return (this.ramLow ? 'RAM' : `banco ${this.bank}`) + ` · RAM ${this.ramBank}`; }
  extraState() { return { bank: this.bank, ramLow: this.ramLow, ramBank: this.ramBank }; }
  loadExtra(o) { this.bank = o.bank; this.ramLow = o.ramLow; this.ramBank = o.ramBank; }
}

// UA (UA Ltd): accesses to $220 / $240 select the bank
class CartUA extends Cart {
  constructor(rom, sys) { super(rom, sys); this.needsSnoop = true; this.bank = 0; }
  reset() { this.bank = 0; }
  read(off) { return this.rom[(this.bank << 12) | off]; }
  peek(off) { return this.rom[(this.bank << 12) | off]; }
  snoop(a) {
    const m = a & 0x1260;
    if (m === 0x220) this.bank = 0; else if (m === 0x240) this.bank = 1;
  }
  bankInfo() { return `banco ${this.bank}/2`; }
  extraState() { return { bank: this.bank }; }
  loadExtra(o) { this.bank = o.bank; }
}

// 0840 (Econobanking) and SB (SuperBanking)
class CartLowHot extends Cart {
  constructor(rom, sys, kind) { super(rom, sys); this.needsSnoop = true; this.kind = kind; this.n = rom.length >> 12; this.bank = kind === 'SB' ? this.n - 1 : 0; }
  reset() { this.bank = this.kind === 'SB' ? this.n - 1 : 0; }
  read(off) { return this.rom[(this.bank << 12) | off]; }
  peek(off) { return this.rom[(this.bank << 12) | off]; }
  snoop(a) {
    if (this.kind === '0840') {
      const m = a & 0x1840;
      if (m === 0x0800) this.bank = 0; else if (m === 0x0840) this.bank = 1;
    } else if ((a & 0x1800) === 0x0800) this.bank = (a & 0xFF) % this.n;
  }
  bankInfo() { return `banco ${this.bank}/${this.n}`; }
  extraState() { return { bank: this.bank }; }
  loadExtra(o) { this.bank = o.bank; }
}

// CV: Commavid, 2K ROM + 1K RAM
class CartCV extends Cart {
  constructor(rom, sys) { super(rom, sys); this.ram = rnd(1024); this.r = rom.length >= 4096 ? rom.subarray(rom.length - 2048) : rom; }
  read(off) {
    if (off < 0x400) return this.ram[off];
    if (off < 0x800) { const v = this.sys.dataBus; this.ram[off & 0x3FF] = v; return v; }
    return this.r[off & 0x7FF];
  }
  peek(off) { return off < 0x400 ? this.ram[off] : off < 0x800 ? 0 : this.r[off & 0x7FF]; }
  write(off, v) { if (off >= 0x400 && off < 0x800) this.ram[off & 0x3FF] = v; }
}

// DPC: Pitfall II (data fetchers, RNG, 3-voice music)
class CartDPC extends Cart {
  constructor(rom, sys) {
    super(rom, sys);
    this.prog = rom.subarray(0, 8192); this.disp = rom.subarray(8192, 8192 + 2048);
    this.reset();
  }
  reset() {
    this.bank = 1;
    this.tops = new Uint8Array(8); this.bottoms = new Uint8Array(8); this.counters = new Uint16Array(8);
    this.flags = new Uint8Array(8); this.musicMode = [false, false, false];
    this.rng = 1; this.audioCycles = this.sys.cyc; this.frac = 0;
  }
  clockRng() {
    const f = [1, 0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1, 0, 0, 1];
    const r = this.rng;
    const bit = f[((r >> 3) & 7) | ((r & 0x80) ? 8 : 0)];
    this.rng = ((r << 1) | bit) & 0xFF;
  }
  updateMusic() {
    const cycles = this.sys.cyc - this.audioCycles;
    this.audioCycles = this.sys.cyc;
    const clocks = (20000 * cycles) / 1193191.66666667 + this.frac;
    const whole = Math.floor(clocks); this.frac = clocks - whole;
    if (whole <= 0) return;
    for (let x = 5; x <= 7; x++) {
      if (!this.musicMode[x - 5]) continue;
      const top = this.tops[x] + 1;
      let low = this.counters[x] & 0xFF;
      if (this.tops[x] !== 0) { low -= whole % top; if (low < 0) low += top; } else low = 0;
      if (low <= this.bottoms[x]) this.flags[x] = 0; else if (low <= this.tops[x]) this.flags[x] = 0xFF;
      this.counters[x] = (this.counters[x] & 0x700) | low;
    }
  }
  read(off) {
    this.clockRng();
    if (off < 0x40) {
      const i = off & 7, fn = (off >> 3) & 7;
      if ((this.counters[i] & 0xFF) === this.tops[i]) this.flags[i] = 0xFF;
      else if ((this.counters[i] & 0xFF) === this.bottoms[i]) this.flags[i] = 0;
      let r = 0;
      switch (fn) {
        case 0:
          if (i < 4) r = this.rng;
          else {
            const amp = [0x00, 0x04, 0x05, 0x09, 0x06, 0x0A, 0x0B, 0x0F];
            this.updateMusic();
            let k = 0;
            if (this.musicMode[0] && this.flags[5]) k |= 1;
            if (this.musicMode[1] && this.flags[6]) k |= 2;
            if (this.musicMode[2] && this.flags[7]) k |= 4;
            r = amp[k];
          }
          break;
        case 1: r = this.disp[2047 - this.counters[i]]; break;
        case 2: r = this.disp[2047 - this.counters[i]] & this.flags[i]; break;
        case 7: r = this.flags[i]; break;
      }
      if (i < 5 || !this.musicMode[i - 5]) this.counters[i] = (this.counters[i] - 1) & 0x7FF;
      return r;
    }
    if (off === 0xFF8) this.bank = 0; else if (off === 0xFF9) this.bank = 1;
    return this.prog[(this.bank << 12) | off];
  }
  peek(off) { return off < 0x80 ? 0 : this.prog[(this.bank << 12) | off]; }
  write(off, v) {
    this.clockRng();
    if (off >= 0x40 && off < 0x80) {
      const i = off & 7, fn = (off >> 3) & 7;
      switch (fn) {
        case 0: this.tops[i] = v; this.flags[i] = 0; break;
        case 1: this.bottoms[i] = v; break;
        case 2:
          if (i >= 5 && this.musicMode[i - 5]) this.counters[i] = (this.counters[i] & 0x700) | this.tops[i];
          else this.counters[i] = (this.counters[i] & 0x700) | v;
          break;
        case 3:
          this.counters[i] = ((v & 7) << 8) | (this.counters[i] & 0xFF);
          if (i >= 5) this.musicMode[i - 5] = (v & 0x10) !== 0;
          break;
        case 6: this.rng = 1; break;
      }
      return;
    }
    if (off === 0xFF8) this.bank = 0; else if (off === 0xFF9) this.bank = 1;
  }
  bankInfo() { return `banco ${this.bank}/2 · DPC`; }
  extraState() {
    return { bank: this.bank, tops: this.tops.slice(), bottoms: this.bottoms.slice(), counters: this.counters.slice(),
      flags: this.flags.slice(), musicMode: this.musicMode.slice(), rng: this.rng, audioCycles: this.audioCycles, frac: this.frac };
  }
  loadExtra(o) {
    this.bank = o.bank; this.tops.set(o.tops); this.bottoms.set(o.bottoms); this.counters.set(o.counters);
    this.flags.set(o.flags); this.musicMode = o.musicMode.slice(); this.rng = o.rng; this.audioCycles = o.audioCycles; this.frac = o.frac;
  }
}


// AR: Starpath Supercharger (6K RAM + 2K BIOS, tape loads of 8448 bytes).
// A tiny BIOS of our own replaces the real one; fetching $F850 with the BIOS
// mapped triggers loading the requested tape load straight into RAM.
const AR_BIOS = (() => {
  const b = new Uint8Array(2048).fill(0xEA);
  const put = (off, bytes) => b.set(bytes, off);
  put(0x000, [0xA5, 0xFA, 0x85, 0x80, 0x4C, 0x50, 0xF8]);                // multiload entry: $80 = $FA
  put(0x00A, [0x78, 0xD8, 0xA2, 0x00, 0x8A, 0x95, 0x00, 0xE8, 0xD0, 0xFB, // reset: clear TIA+RAM
    0xCA, 0x9A, 0x4C, 0x50, 0xF8]);
  put(0x050, [0xA2, 0xFF, 0x9A, 0xA9, 0x00, 0xA2, 0x2C, 0x95, 0x00, 0xCA, 0xE0, 0x03, 0xD0, 0xF9,
    0xA9, 0xCD, 0x85, 0xFA, 0xA9, 0xF8, 0x85, 0xFB, 0xA9, 0xFF, 0x85, 0xFC, 0xA9, 0x4C, 0x85, 0xFD,
    0xA6, 0x80, 0xDD, 0x00, 0xF0, 0x4C, 0xFA, 0x00]);
  put(0x7FC, [0x0A, 0xF8, 0x0A, 0xF8]);
  return b;
})();
class CartAR extends Cart {
  constructor(rom, sys) {
    super(rom, sys);
    this.loads = Math.floor(rom.length / 8448);
    this.image = new Uint8Array(8192);
    this.reset();
  }
  reset() {
    for (let i = 0; i < 6144; i++) this.image[i] = (Math.random() * 256) | 0;
    this.image.set(AR_BIOS, 6144);
    this.writeEnabled = false; this.hold = 0; this.pending = false; this.holdAt = 0;
    this.config(0);
    this.loaded = false;
  }
  config(c) {
    this.cfg = c & 0x1F;
    this.writeEnabled = (c & 2) !== 0;
    const map = [[2, 3], [0, 3], [2, 0], [0, 2], [2, 3], [1, 3], [2, 1], [1, 2]][(c >> 2) & 7];
    this.off0 = map[0] << 11; this.off1 = map[1] << 11;
  }
  loadIntoRAM(n) {
    const r = this.rom;
    let img = -1;
    for (let i = 0; i < this.loads; i++) if (r[i * 8448 + 8192 + 5] === n) { img = i; break; }
    if (img < 0 && !this.loaded) img = 0;
    if (img < 0) return;
    const base = img * 8448, hdr = base + 8192;
    const pages = r[hdr + 3];
    for (let j = 0; j < pages; j++) {
      const loc = r[hdr + 16 + j], bank = loc & 3, page = (loc >> 2) & 7;
      if (bank < 3) this.image.set(r.subarray(base + j * 256, base + j * 256 + 256), bank * 2048 + page * 256);
    }
    const ram = this.sys.ram;
    ram[0x7E] = r[hdr]; ram[0x7F] = r[hdr + 1]; ram[0x00] = r[hdr + 2];
    this.loaded = true;
    this.lastLoad = img;
  }
  access(off, isWrite) {
    const d = this.sys.distinct;
    if (this.pending && d > this.holdAt + 5) this.pending = false;
    if ((off & 0xF00) === 0 && (!this.writeEnabled || !this.pending)) {
      this.hold = off & 0xFF; this.holdAt = d; this.pending = true;
    } else if (off === 0xFF8) {
      this.pending = false; this.config(this.hold);
    } else if (this.writeEnabled && this.pending && d === this.holdAt + 5) {
      if (off < 0x800) this.image[this.off0 + (off & 0x7FF)] = this.hold;
      else if (this.off1 !== 3 << 11) this.image[this.off1 + (off & 0x7FF)] = this.hold;
      this.pending = false;
    }
  }
  read(off) {
    if (off === 0x850 && this.off1 === 3 << 11) {
      this.loadIntoRAM(this.sys.ram[0]);
      return this.image[this.off1 + 0x50];
    }
    this.access(off, false);
    return this.image[(off < 0x800 ? this.off0 : this.off1) + (off & 0x7FF)];
  }
  peek(off) { return this.image[(off < 0x800 ? this.off0 : this.off1) + (off & 0x7FF)]; }
  write(off) { this.access(off, true); }
  bankInfo() { return `config ${this.cfg.toString(16)} · carga ${(this.lastLoad ?? 0) + 1}/${this.loads}`; }
  extraState() {
    return { image: this.image.slice(), cfg: this.cfg, hold: this.hold, pending: this.pending, holdAt: this.holdAt, loaded: this.loaded, lastLoad: this.lastLoad };
  }
  loadExtra(o) {
    this.image.set(o.image); this.config(o.cfg); this.hold = o.hold; this.pending = o.pending; this.holdAt = o.holdAt;
    this.loaded = o.loaded; this.lastLoad = o.lastLoad;
  }
}

// ----- detection -----
function count(rom, sig) {
  let n = 0;
  outer: for (let i = 0; i <= rom.length - sig.length; i++) {
    for (let j = 0; j < sig.length; j++) if (rom[i + j] !== sig[j]) continue outer;
    n++;
  }
  return n;
}
const any = (rom, sigs, min = 1) => sigs.some(s => count(rom, s) >= min);

function isSC(rom) {
  for (let b = 0; b + 4096 <= rom.length; b += 4096)
    for (let i = 0; i < 128; i++) if (rom[b + i] !== rom[b + 128 + i]) return false;
  return true;
}
const SIG = {
  E0: [[0x8D, 0xE0, 0x1F], [0x8D, 0xE0, 0x5F], [0x8D, 0xE9, 0xFF], [0x0C, 0xE0, 0x1F], [0xAD, 0xE0, 0x1F], [0xAD, 0xE9, 0xFF], [0xAD, 0xED, 0xFF], [0xAD, 0xF3, 0xBF]],
  E7: [[0xAD, 0xE2, 0xFF], [0xAD, 0xE5, 0xFF], [0xAD, 0xE5, 0x1F], [0xAD, 0xE7, 0x1F], [0x0C, 0xE7, 0x1F], [0x8D, 0xE7, 0xFF], [0x8D, 0xE7, 0x1F]],
  FE: [[0x20, 0x00, 0xD0, 0xC6, 0xC5], [0x20, 0xC3, 0xF8, 0xA5, 0x82], [0xD0, 0xFB, 0x20, 0x73, 0xFE], [0x20, 0x00, 0xF0, 0x84, 0xD6]],
  UA: [[0x8D, 0x40, 0x02], [0xAD, 0x40, 0x02], [0xBD, 0x1F, 0x02], [0x2C, 0xC0, 0x02], [0x8D, 0xC0, 0x02], [0xAD, 0xC0, 0x02]],
  CV: [[0x9D, 0xFF, 0xF3], [0x99, 0x00, 0xF4]],
  '0840': [[0xAD, 0x00, 0x08], [0xAD, 0x40, 0x08], [0x2C, 0x00, 0x08]],
  EF: [[0x0C, 0xE0, 0xFF], [0xAD, 0xE0, 0xFF], [0x0C, 0xE0, 0x1F], [0xAD, 0xE0, 0x1F]],
};
const is3F = rom => count(rom, [0x85, 0x3F]) >= 2;
const is3E = rom => count(rom, [0x85, 0x3E, 0xA9, 0x00]) >= 1;

export const CART_TYPES = ['AR', '2K', '4K', '4KSC', 'F8', 'F8SC', 'F6', 'F6SC', 'F4', 'F4SC', 'EF', 'EFSC', 'FA', 'F0', 'E0', 'E7', 'FE', '3F', '3E', 'UA', 'CV', '0840', 'SB', 'DPC'];

export function detectCart(rom) {
  const n = rom.length;
  if (n === 10240 || n === 10495) return 'DPC';
  if (n % 8448 === 0) return 'AR';
  if (n <= 2048) return any(rom, SIG.CV) ? 'CV' : '2K';
  if (n === 4096) return any(rom, SIG.CV) ? 'CV' : '4K';
  if (n === 8192) {
    if (isSC(rom)) return 'F8SC';
    if (any(rom, SIG.E0)) return 'E0';
    if (is3E(rom)) return '3E';
    if (is3F(rom)) return '3F';
    if (any(rom, SIG.UA)) return 'UA';
    if (any(rom, SIG.FE)) return 'FE';
    if (any(rom, SIG['0840'])) return '0840';
    if (any(rom, SIG.E7)) return 'E7';
    return 'F8';
  }
  if (n === 12288) return 'FA';
  if (n === 16384) {
    if (isSC(rom)) return 'F6SC';
    if (any(rom, SIG.E7)) return 'E7';
    if (is3E(rom)) return '3E';
    if (is3F(rom)) return '3F';
    return 'F6';
  }
  if (n === 32768) {
    if (isSC(rom)) return 'F4SC';
    if (is3E(rom)) return '3E';
    if (is3F(rom)) return '3F';
    return 'F4';
  }
  if (n === 65536) {
    if (is3E(rom)) return '3E';
    if (is3F(rom)) return '3F';
    if (any(rom, SIG.EF)) return isSC(rom) ? 'EFSC' : 'EF';
    return 'F0';
  }
  if (n === 131072 || n === 262144) {
    if (is3E(rom)) return '3E';
    if (is3F(rom)) return '3F';
    return 'SB';
  }
  if (is3E(rom)) return '3E';
  return n > 4096 ? '3F' : '4K';
}

// pad odd-sized images to a sensible power of two
function normalize(rom) {
  const n = rom.length;
  if (n === 10240 || n === 10495 || n === 12288 || n % 8448 === 0) return rom;
  let size = 2048;
  while (size < n) size <<= 1;
  if (size === n) return rom;
  const out = new Uint8Array(size);
  out.set(rom, size - n); // align to the end so vectors land in place
  return out;
}

export function createCart(romIn, sys, type) {
  const rom = normalize(romIn);
  type = type && type !== 'auto' ? type : detectCart(rom);
  let c;
  switch (type) {
    case '2K': case '4K': c = new CartPlain(rom.length >= 4096 ? rom.subarray(rom.length - 4096) : rom, sys); break;
    case '4KSC': c = new CartF(rom.length >= 4096 ? rom.subarray(rom.length - 4096) : rom, sys, 0x1000, 1, true, 0); break;
    case 'F8': c = new CartF(rom, sys, 0xFF8, 2, false, 1); break;
    case 'F8SC': c = new CartF(rom, sys, 0xFF8, 2, true, 1); break;
    case 'F6': c = new CartF(rom, sys, 0xFF6, 4, false, 0); break;
    case 'F6SC': c = new CartF(rom, sys, 0xFF6, 4, true, 0); break;
    case 'F4': c = new CartF(rom, sys, 0xFF4, 8, false, 0); break;
    case 'F4SC': c = new CartF(rom, sys, 0xFF4, 8, true, 0); break;
    case 'EF': c = new CartF(rom, sys, 0xFE0, 16, false, 15); break;
    case 'EFSC': c = new CartF(rom, sys, 0xFE0, 16, true, 15); break;
    case 'FA': c = new CartFA(rom, sys); break;
    case 'F0': c = new CartF0(rom, sys); break;
    case 'E0': c = new CartE0(rom, sys); break;
    case 'E7': c = new CartE7(rom, sys); break;
    case 'FE': c = new CartFE(rom, sys); break;
    case '3F': c = new Cart3F(rom, sys, false); break;
    case '3E': c = new Cart3F(rom, sys, true); break;
    case 'UA': c = new CartUA(rom, sys); break;
    case 'CV': c = new CartCV(rom, sys); break;
    case '0840': c = new CartLowHot(rom, sys, '0840'); break;
    case 'SB': c = new CartLowHot(rom, sys, 'SB'); break;
    case 'DPC': c = new CartDPC(rom, sys); break;
    case 'AR': c = new CartAR(rom, sys); break;
    default: c = new CartPlain(rom.subarray(0, 4096), sys); type = '4K';
  }
  c.type = type;
  return c;
}
