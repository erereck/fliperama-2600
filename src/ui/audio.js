// Audio output: resamples TIA samples (~31.4 kHz) to the device rate with dynamic
// rate control so audio never drifts, and plays them through an AudioWorklet
// (ScriptProcessor fallback).
const WORKLET = `
class TiaOut extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(32768); this.mask = 32767; this.r = 0; this.w = 0; this.n = 0; this.last = 0; this.tick = 0;
    this.port.onmessage = e => {
      const d = e.data;
      if (d === 'clear') { this.r = this.w = this.n = 0; return; }
      for (let i = 0; i < d.length; i++) {
        if (this.n >= this.mask) break;
        this.buf[this.w] = d[i]; this.w = (this.w + 1) & this.mask; this.n++;
      }
    };
  }
  process(inp, outs) {
    const out = outs[0][0];
    for (let i = 0; i < out.length; i++) {
      if (this.n > 0) { this.last = this.buf[this.r]; this.r = (this.r + 1) & this.mask; this.n--; }
      else this.last *= 0.995;
      out[i] = this.last;
    }
    for (let c = 1; c < outs[0].length; c++) outs[0][c].set(out);
    if ((++this.tick & 3) === 0) this.port.postMessage(this.n);
    return true;
  }
}
registerProcessor('tia-out', TiaOut);
`;

export class AudioOut {
  constructor() {
    this.ctx = null; this.node = null; this.gain = null;
    this.level = 0; this.rate = 48000;
    this.volume = 0.7; this.muted = false; this.smooth = true;
    this.pos = 0; this.prev = 0;       // resampler state
    this.hp = 0; this.hpPrev = 0; this.lp = 0;
    this.targetMs = 50;
    this.out = new Float32Array(4096);
    this.ready = false;
    this.spBuf = null;
  }

  async start() {
    if (this.ctx) { if (this.ctx.state !== 'running') try { await this.ctx.resume(); } catch {} return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try { this.ctx = new AC({ latencyHint: 'interactive' }); } catch { this.ctx = new AC(); }
    this.rate = this.ctx.sampleRate;
    this.gain = this.ctx.createGain();
    this.gain.connect(this.ctx.destination);
    this.applyVolume();
    let ok = false;
    if (this.ctx.audioWorklet && window.AudioWorkletNode) {
      try {
        const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
        await this.ctx.audioWorklet.addModule(url);
        this.node = new AudioWorkletNode(this.ctx, 'tia-out', { outputChannelCount: [2] });
        this.node.port.onmessage = e => { this.level = e.data; };
        this.node.connect(this.gain);
        ok = true;
      } catch (e) { ok = false; }
    }
    if (!ok) this.startScriptProcessor();
    try { await this.ctx.resume(); } catch {}
    this.ready = true;
  }

  startScriptProcessor() {
    const sp = this.ctx.createScriptProcessor(1024, 0, 2);
    const buf = new Float32Array(32768); let r = 0, w = 0, n = 0, last = 0;
    this.spBuf = {
      push: d => { for (let i = 0; i < d.length && n < 32767; i++) { buf[w] = d[i]; w = (w + 1) & 32767; n++; } this.level = n; },
      clear: () => { r = w = n = 0; },
    };
    sp.onaudioprocess = e => {
      const L = e.outputBuffer.getChannelData(0), R = e.outputBuffer.getChannelData(1);
      for (let i = 0; i < L.length; i++) {
        if (n > 0) { last = buf[r]; r = (r + 1) & 32767; n--; } else last *= 0.995;
        L[i] = R[i] = last;
      }
      this.level = n;
    };
    sp.connect(this.gain);
    this.node = sp;
  }

  applyVolume() {
    if (!this.gain) return;
    const v = this.muted ? 0 : this.volume * this.volume;
    this.gain.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
  }

  clear() {
    if (this.node && this.node.port) this.node.port.postMessage('clear');
    if (this.spBuf) this.spBuf.clear();
    this.level = 0;
  }

  // samples: Float32Array (0..1 range from TIA mixer), n samples at srcRate
  push(samples, n, srcRate) {
    if (!this.ready || !this.ctx || this.ctx.state !== 'running' || n === 0) return;
    const target = this.rate * this.targetMs / 1000;
    if (this.level > target * 4) { this.clear(); }
    // dynamic rate control: nudge the ratio by up to ±0.6% to hold the buffer at target
    const err = Math.max(-1, Math.min(1, (target - this.level) / target));
    const ratio = (srcRate / this.rate) * (1 - err * 0.006);
    const outMax = Math.ceil(n / ratio) + 4;
    if (this.out.length < outMax) this.out = new Float32Array(outMax * 2);
    const out = this.out;
    let pos = this.pos, prev = this.prev, k = 0;
    let hp = this.hp, hpPrev = this.hpPrev, lp = this.lp;
    const lpA = this.smooth ? 0.45 : 1;
    while (pos < n) {
      const i = pos | 0, f = pos - i;
      const a = i === 0 ? prev : samples[i - 1];
      const b = samples[i];
      let s = a + (b - a) * f;
      // DC blocker
      const y = s - hpPrev + 0.997 * hp; hpPrev = s; hp = y;
      lp += (y - lp) * lpA;
      out[k++] = lp * 0.9;
      pos += ratio;
    }
    this.pos = pos - n; this.prev = samples[n - 1];
    this.hp = hp; this.hpPrev = hpPrev; this.lp = lp;
    const chunk = out.slice(0, k);
    if (this.node && this.node.port) this.node.port.postMessage(chunk, [chunk.buffer]);
    else if (this.spBuf) this.spBuf.push(chunk);
    this.level += k;
  }

  // a MediaStream of the game audio (for video recording)
  stream() {
    if (!this.ctx || !this.ctx.createMediaStreamDestination) return null;
    if (!this.dest) { this.dest = this.ctx.createMediaStreamDestination(); this.gain.connect(this.dest); }
    return this.dest.stream;
  }
}
