// Input: keyboard, gamepads (remappable), touch stick/buttons, mouse paddles.
export const ACTIONS = [
  ['up', 'Cima'], ['down', 'Baixo'], ['left', 'Esquerda'], ['right', 'Direita'],
  ['fire', 'Tiro'], ['turbo', 'Tiro automático'], ['select', 'Select'], ['reset', 'Reset'],
  ['rewind', 'Rebobinar (segurar)'], ['ff', 'Acelerar (segurar)'], ['save', 'Salvar estado'], ['load', 'Carregar estado'],
  ['pause', 'Pausar'], ['menu', 'Menu'],
];
export const DEFAULT_PAD_MAP = {
  up: [12], down: [13], left: [14], right: [15], fire: [0, 1, 2], turbo: [3],
  select: [8], reset: [9], rewind: [4], ff: [5], load: [6], save: [7], pause: [], menu: [16],
};
export const KEYMAP = {
  p0: { up: ['ArrowUp', 'KeyW'], down: ['ArrowDown', 'KeyS'], left: ['ArrowLeft', 'KeyA'], right: ['ArrowRight', 'KeyD'], fire: ['Space', 'KeyZ', 'KeyX'] },
  p1: { up: ['KeyI'], down: ['KeyK'], left: ['KeyJ'], right: ['KeyL'], fire: ['KeyU', 'KeyO'] },
};
export const PAD_NAMES = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Back', 'Start', 'L3', 'R3', '↑', '↓', '←', '→', 'Home'];

const blankJoy = () => ({ up: false, down: false, left: false, right: false, fire: false, turbo: false });

export class Controls {
  constructor() {
    this.keys = new Set();
    this.touchJoy = blankJoy();
    this.touchHold = { select: false, reset: false, rewind: false, ff: false };
    this.padMap = DEFAULT_PAD_MAP;
    this.padPrev = [];       // previous button states per pad for edge detection
    this.onAction = () => {}; // edge-triggered actions (save/load/pause/menu)
    this.capture = null;      // callback while remapping
    this.paddle = [0.5, 0.5, 0.5, 0.5];
    this.paddleFire = [false, false, false, false];
    this.mouseFire = false;
    this.deadzone = 0.45;
    this.lastPadUse = 0; this.lastTouchUse = 0;
    this.padsConnected = 0;
  }

  // ---- keyboard ----
  keyDown(code) { this.keys.add(code); }
  keyUp(code) { this.keys.delete(code); }
  clearKeys() { this.keys.clear(); }
  kb(port, act) { for (const c of KEYMAP[port][act]) if (this.keys.has(c)) return true; return false; }

  // ---- gamepads ----
  readPads() {
    const out = [blankJoy(), blankJoy()];
    const hold = { select: false, reset: false, rewind: false, ff: false };
    const axisX = [0, 0];
    let pads = [];
    try { pads = navigator.getGamepads ? [...navigator.getGamepads()].filter(Boolean) : []; } catch { pads = []; }
    this.padsConnected = pads.length;
    pads.slice(0, 2).forEach((gp, pi) => {
      const pressed = i => { const b = gp.buttons[i]; return !!b && (b.pressed || b.value > 0.5); };
      const prev = this.padPrev[pi] || [];
      const now = gp.buttons.map((_, i) => pressed(i));
      if (prev.length && now.some((v, i) => v !== prev[i])) this.lastPadUse = performance.now();
      if (this.capture) {
        const i = now.findIndex((v, k) => v && !prev[k]);
        if (i >= 0) { const cb = this.capture; this.capture = null; cb(i); }
        this.padPrev[pi] = now; return;
      }
      const act = name => (this.padMap[name] || []).some(i => now[i]);
      const edge = name => (this.padMap[name] || []).some(i => now[i] && !prev[i]);
      const j = out[pi];
      j.up = act('up'); j.down = act('down'); j.left = act('left'); j.right = act('right');
      j.fire = act('fire'); j.turbo = act('turbo');
      const ax = gp.axes[0] || 0, ay = gp.axes[1] || 0;
      if (Math.abs(ax) > 0.5 || Math.abs(ay) > 0.5) this.lastPadUse = performance.now();
      if (ax < -this.deadzone) j.left = true; if (ax > this.deadzone) j.right = true;
      if (ay < -this.deadzone) j.up = true; if (ay > this.deadzone) j.down = true;
      axisX[pi] = ax;
      if (pi === 0 || true) {
        if (act('select')) hold.select = true;
        if (act('reset')) hold.reset = true;
        if (act('rewind')) hold.rewind = true;
        if (act('ff')) hold.ff = true;
        for (const a of ['save', 'load', 'pause', 'menu']) if (edge(a)) this.onAction(a);
      }
      this.padPrev[pi] = now;
    });
    return { joy: out, hold, axisX, count: pads.length };
  }
  rumble(ms = 60) {
    try {
      const gp = [...navigator.getGamepads()].find(Boolean);
      if (gp && gp.vibrationActuator) gp.vibrationActuator.playEffect('dual-rumble', { duration: ms, strongMagnitude: 0.4, weakMagnitude: 0.6 });
    } catch {}
  }

  // ---- touch stick ----
  // zone: element; knob: element; mode 'fixed' | 'float'
  bindStick(zone, knob, opts) {
    let id = null, cx = 0, cy = 0;
    const set = (x, y) => {
      const r = zone.getBoundingClientRect();
      const rad = Math.min(r.width, r.height) * 0.42;
      let dx = x - cx, dy = y - cy;
      const d = Math.hypot(dx, dy);
      const j = this.touchJoy;
      if (opts.paddle()) {
        // relative trackpad for paddles
        this.paddleDrag(dx / (r.width * 0.9));
        cx = x; cy = y;
        knob.style.transform = `translate(${Math.max(-rad, Math.min(rad, (x - r.left - r.width / 2)))}px, 0)`;
        return;
      }
      const dead = Math.max(10, rad * 0.22);
      const prev = (j.up ? 1 : 0) | (j.down ? 2 : 0) | (j.left ? 4 : 0) | (j.right ? 8 : 0);
      if (d < dead) { j.up = j.down = j.left = j.right = false; }
      else {
        const nx = dx / d, ny = dy / d;
        j.right = nx > 0.38; j.left = nx < -0.38; j.down = ny > 0.38; j.up = ny < -0.38;
      }
      const cur = (j.up ? 1 : 0) | (j.down ? 2 : 0) | (j.left ? 4 : 0) | (j.right ? 8 : 0);
      if (cur !== prev && cur && opts.haptic()) try { navigator.vibrate(6); } catch {}
      const k = Math.min(d, rad) / (d || 1);
      knob.style.transform = `translate(${dx * k}px, ${dy * k}px)`;
    };
    zone.addEventListener('pointerdown', e => {
      if (id !== null) return;
      id = e.pointerId; try { zone.setPointerCapture(id); } catch {}
      const r = zone.getBoundingClientRect();
      if (opts.float() && !opts.paddle()) { cx = e.clientX; cy = e.clientY; zone.style.setProperty('--sx', (cx - r.left) + 'px'); zone.style.setProperty('--sy', (cy - r.top) + 'px'); zone.classList.add('floating'); }
      else { cx = opts.paddle() ? e.clientX : r.left + r.width / 2; cy = opts.paddle() ? e.clientY : r.top + r.height / 2; }
      zone.classList.add('active');
      this.lastTouchUse = performance.now();
      set(e.clientX, e.clientY);
      e.preventDefault();
    });
    zone.addEventListener('pointermove', e => { if (e.pointerId === id) { set(e.clientX, e.clientY); e.preventDefault(); } });
    const end = e => {
      if (e.pointerId !== id) return;
      id = null; const j = this.touchJoy; j.up = j.down = j.left = j.right = false;
      knob.style.transform = ''; zone.classList.remove('active', 'floating');
    };
    zone.addEventListener('pointerup', end); zone.addEventListener('pointercancel', end); zone.addEventListener('lostpointercapture', end);
  }

  // momentary button (fire, select, reset, rewind...)
  bindHold(el, onChange, haptic) {
    const ids = new Set();
    const down = e => {
      ids.add(e.pointerId); try { el.setPointerCapture(e.pointerId); } catch {} el.classList.add('down');
      this.lastTouchUse = performance.now();
      if (ids.size === 1) { onChange(true); if (haptic && haptic()) try { navigator.vibrate(12); } catch {} }
      e.preventDefault();
    };
    const up = e => {
      if (!ids.delete(e.pointerId)) return;
      if (ids.size === 0) { el.classList.remove('down'); onChange(false); }
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up); el.addEventListener('lostpointercapture', up);
    el.addEventListener('contextmenu', e => e.preventDefault());
  }

  paddleDrag(delta) {
    this.paddle[0] = Math.max(0, Math.min(1, this.paddle[0] + delta * this.paddleSens * (this.paddleInvert ? 1 : -1)));
  }
}
