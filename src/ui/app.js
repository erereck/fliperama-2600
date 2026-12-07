import { Atari, NTSC_CPU_HZ, PAL_CPU_HZ, encodeState, decodeState } from '../atari.js';
import { CART_TYPES } from '../cart.js';
import { buildPalette } from '../palettes.js';
import { disasm } from '../optable.js';
import { Video } from './video.js';
import { AudioOut } from './audio.js';
import { Controls, ACTIONS, DEFAULT_PAD_MAP, PAD_NAMES } from './input.js';
import * as store from './store.js';
import { isZip, unzipRom } from './zip.js';
import { DEMO_ROM } from './demo.js';

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hex2 = v => v.toString(16).toUpperCase().padStart(2, '0');
const hex4 = v => v.toString(16).toUpperCase().padStart(4, '0');

const ICONS = {
  open: '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5z"/>',
  save: '<path d="M5 4h11l3 3v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1z"/><path d="M8 4v5h7V4M8 20v-6h8v6"/>',
  load: '<path d="M12 19V8m-4.5 4.5L12 8l4.5 4.5M5 4.5h14"/>',
  pause: '<path d="M9 5v14M15 5v14"/>',
  play: '<path d="M8 5.5v13l10.5-6.5z"/>',
  full: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  unfull: '<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  rewind: '<path d="M11 6.5 4.5 12l6.5 5.5zM19.5 6.5 13 12l6.5 5.5z"/>',
  ff: '<path d="M4.5 6.5 11 12l-6.5 5.5zM13 6.5l6.5 5.5-6.5 5.5z"/>',
  cam: '<path d="M4 8.5h3l2-3h6l2 3h3V19H4z"/><circle cx="12" cy="13" r="3.4"/>',
  rec: '<circle cx="12" cy="12" r="6.5"/>',
  step: '<path d="M6 5.5v13l9-6.5zM18 5.5v13"/>',
  power: '<path d="M12 3.5v8M7 6.5a7 7 0 1 0 10 0"/>',
};
const svg = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ''}</svg>`;

const DEFAULTS = {
  filter: 2, scan: 0.5, phosphor: 1, palette: 'auto', aspect: 'tv', crop: 'auto', showFps: false,
  volume: 0.7, muted: false, smoothAudio: true, latency: 50,
  touchShow: 'auto', touchSize: 1, touchOpacity: 0.92, stickMode: 'fixed', haptics: true, turboHz: 10,
  paddleSens: 1, paddleInvert: false, padMap: null, swapPads: false,
  speed: 1, ffSpeed: 4, rewind: true, rewindSecs: 30, slot: 1, autoResume: true, randomRam: true, tab: 'games',
};
const TABS = [['games', 'Jogos'], ['states', 'Estados'], ['video', 'Imagem'], ['audio', 'Som'], ['controls', 'Controles'],
  ['console', 'Console'], ['tools', 'Ferramentas'], ['debug', 'Depurar'], ['help', 'Ajuda']];

class App {
  constructor() {
    this.s = store.loadSettings(DEFAULTS);
    if (!this.s.padMap) this.s.padMap = JSON.parse(JSON.stringify(DEFAULT_PAD_MAP));
    this.video = new Video($('screen'));
    this.audio = new AudioOut();
    this.ctl = new Controls();
    this.sys = null; this.rec = null;
    this.paused = false; this.blocked = false; // blocked = waiting on an overlay
    this.acc = 0; this.last = 0; this.frameNo = 0;
    this.region = 'NTSC'; this.palName = ''; this.pal = buildPalette('NTSC');
    this.win = { y0: 30, h: 210, min: 999, max: -1, pmin: -2, pmax: -2 };
    this.aspectKey = '';
    this.rw = []; this.rewinding = false;
    this.fpsT = 0; this.fpsN = 0;
    this.urls = new Map();
    this.ramPrev = new Uint8Array(128); this.ramSel = -1;
    this.embedded = (() => { try { return window.self !== window.top; } catch { return true; } })();
    this.dl = (window.claude && window.claude.use) ? window.claude.use('downloads').catch(() => null) : Promise.resolve(null);
    this.applyAll();
    this.buildUI();
    this.bind();
    this.layout();
    this.refreshRecent();
    requestAnimationFrame(t => this.loop(t));
    store.persistent();
    if ('serviceWorker' in navigator && !this.embedded && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
    this.hotRestore();
  }

  // ---------- settings ----------
  save() { store.saveSettings(this.s); }
  applyAll() {
    const s = this.s;
    this.video.mode = s.filter; this.video.scan = s.scan; this.video.phosphor = s.phosphor;
    this.audio.volume = s.volume; this.audio.muted = s.muted; this.audio.smooth = s.smoothAudio; this.audio.targetMs = s.latency; this.audio.applyVolume();
    this.ctl.padMap = s.padMap; this.ctl.paddleSens = s.paddleSens; this.ctl.paddleInvert = s.paddleInvert;
    const root = document.documentElement;
    root.style.setProperty('--ts', s.touchSize); root.style.setProperty('--to', s.touchOpacity);
    $('fps').classList.toggle('hide', !s.showFps);
    this.updateTouchVisibility();
    this.video.draw();
  }
  get opts() { return this.rec ? (this.rec.opts || (this.rec.opts = {})) : {}; }
  saveRec() { if (this.rec && !this.rec.demo) store.put('roms', this.rec); }

  // ---------- UI construction ----------
  buildUI() {
    document.querySelectorAll('[data-i]').forEach(b => { if (!b.querySelector('svg')) b.insertAdjacentHTML('afterbegin', svg(b.dataset.i)); });
    $('tabs').innerHTML = TABS.map(([k, n]) => `<button class="tab" role="tab" data-tab="${k}" aria-selected="false">${n}</button>`).join('');
    $('panes').innerHTML = TABS.map(([k]) => `<section class="pane" data-pane="${k}"></section>`).join('');
    if (!DEMO_ROM) $('sDemo').classList.add('hide');
    this.isTouch = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
    this.updateTouchVisibility();
    this.updateSwitches();
    this.showSplash(true);
  }

  updateTouchVisibility() {
    const root = document.documentElement;
    const show = this.s.touchShow === 'always' || (this.s.touchShow === 'auto' && this.isTouch);
    root.classList.toggle('touch', !!show);
    const padRecently = this.ctl.lastPadUse && performance.now() - this.ctl.lastPadUse < 15000 && this.ctl.lastPadUse > this.ctl.lastTouchUse;
    root.classList.toggle('hidepad', this.s.touchShow === 'auto' && !!padRecently);
    const pd = this.sys && this.opts.ctrl === 'paddle';
    $('tStick').classList.toggle('paddle', !!pd);
  }

  // ---------- events ----------
  bind() {
    const on = (id, ev, fn) => $(id).addEventListener(ev, fn);
    on('bOpen', 'click', () => this.openFile());
    on('sOpen', 'click', () => this.openFile());
    on('sDemo', 'click', () => this.loadDemo());
    on('bSave', 'click', () => this.saveSlot(this.s.slot));
    on('bLoad', 'click', () => this.loadSlot(this.s.slot));
    on('bPause', 'click', () => this.togglePause());
    on('bFull', 'click', () => this.toggleFull());
    on('bMenu', 'click', () => this.toggleSheet());
    on('bLogo', 'click', () => this.toggleSheet());
    on('bClose', 'click', () => this.toggleSheet(false));
    on('file', 'change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) this.loadFile(f); });
    on('stateFile', 'change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) this.importState(f); });
    on('rYes', 'click', () => this.resumeChoice(true));
    on('rNo', 'click', () => this.resumeChoice(false));
    on('tapBtn', 'click', async () => { await this.audio.start(); $('tapToPlay').classList.remove('on'); this.blocked = false; });
    on('tabs', 'click', e => { const t = e.target.closest('[data-tab]'); if (t) this.showTab(t.dataset.tab); });
    on('panes', 'click', e => this.onPaneClick(e));
    on('panes', 'input', e => this.onPaneInput(e));
    on('panes', 'change', e => this.onPaneInput(e));
    on('modal', 'click', e => { if (e.target.id === 'modal' || e.target.closest('[data-close]')) this.closeModal(); });
    on('screen', 'dblclick', () => this.toggleFull());
    on('screen', 'click', () => { if (this.sys && this.opts.ctrl === 'paddle' && !this.isTouch && $('screen').requestPointerLock) try { $('screen').requestPointerLock(); } catch {} });

    // console switches
    const sw = (id, fn) => on(id, 'click', fn);
    sw('swColor', () => this.setSwitch('color', !this.sw('color')));
    sw('swLeft', () => this.setSwitch('diffL', !this.sw('diffL')));
    sw('swRight', () => this.setSwitch('diffR', !this.sw('diffR')));
    this.ctl.bindHold($('swSelect'), v => { this.ctl.touchHold.select = v; }, () => this.s.haptics);
    this.ctl.bindHold($('swReset'), v => { this.ctl.touchHold.reset = v; }, () => this.s.haptics);

    // touch controls
    this.ctl.bindStick($('tStick'), $('tKnob'), { float: () => this.s.stickMode === 'float', paddle: () => !!this.sys && this.opts.ctrl === 'paddle', haptic: () => this.s.haptics });
    this.ctl.bindHold($('tFire'), v => { this.ctl.touchJoy.fire = v; }, () => this.s.haptics);
    this.ctl.bindHold($('tRew'), v => { this.ctl.touchHold.rewind = v; });
    on('tFF', 'click', () => { const p = $('tFF').getAttribute('aria-pressed') !== 'true'; $('tFF').setAttribute('aria-pressed', p); this.ctl.touchHold.ff = p; });
    on('tSave', 'click', () => this.saveSlot(this.s.slot));
    on('tLoad', 'click', () => this.loadSlot(this.s.slot));
    this.ctl.onAction = a => this.action(a);

    // keyboard
    const GAME_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Tab', 'Enter', 'Backspace', 'F1', 'F2', 'F3', 'F4', 'F6', 'F7', 'F8', 'F9']);
    window.addEventListener('keydown', e => {
      if (e.target.closest && e.target.closest('input,select,textarea')) return;
      this.firstGesture();
      if (e.code === 'Escape') { if ($('modal').classList.contains('on')) this.closeModal(); else this.toggleSheet(false); return; }
      if (this.sheetOpen() && !GAME_KEYS.has(e.code) && !/^Key[WASDZX]$/.test(e.code)) return;
      if (GAME_KEYS.has(e.code)) e.preventDefault();
      if (e.ctrlKey || e.metaKey || e.altKey) { if (e.code === 'Enter' && e.altKey) this.toggleFull(); return; }
      if (!e.repeat) {
        switch (e.code) {
          case 'KeyP': this.togglePause(); break;
          case 'KeyN': this.frameAdvance(); break;
          case 'F7': this.saveSlot(this.s.slot); break;
          case 'F9': this.loadSlot(this.s.slot); break;
          case 'F8': this.s.slot = this.s.slot % 6 + 1; this.save(); this.toast(`Slot ${this.s.slot}`); this.renderPane('states'); break;
          case 'F3': this.setSwitch('color', !this.sw('color')); break;
          case 'F4': this.setSwitch('diffL', !this.sw('diffL')); break;
          case 'F6': this.setSwitch('diffR', !this.sw('diffR')); break;
          case 'KeyM': this.setOpt('g', 'muted', !this.s.muted); this.toast(this.s.muted ? 'Som desligado' : 'Som ligado'); break;
        }
      }
      this.ctl.keyDown(e.code);
    });
    window.addEventListener('keyup', e => this.ctl.keyUp(e.code));
    window.addEventListener('blur', () => this.ctl.clearKeys());

    // first gesture unlocks audio
    const fg = () => this.firstGesture();
    window.addEventListener('pointerdown', fg, { capture: true });
    window.addEventListener('touchend', fg, { capture: true });

    // mouse paddles via pointer lock
    document.addEventListener('mousemove', e => {
      if (document.pointerLockElement === $('screen')) this.ctl.paddleDrag(e.movementX / 600);
    });
    $('screen').addEventListener('mousedown', e => { if (document.pointerLockElement === $('screen')) this.ctl.mouseFire = true; });
    window.addEventListener('mouseup', () => { this.ctl.mouseFire = false; });

    // drag and drop
    let dragN = 0;
    window.addEventListener('dragenter', e => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { dragN++; $('drop').classList.add('on'); e.preventDefault(); } });
    window.addEventListener('dragleave', () => { if (--dragN <= 0) { dragN = 0; $('drop').classList.remove('on'); } });
    window.addEventListener('dragover', e => e.preventDefault());
    window.addEventListener('drop', e => {
      e.preventDefault(); dragN = 0; $('drop').classList.remove('on');
      const f = e.dataTransfer?.files?.[0];
      if (f) { if (/\.json$/i.test(f.name)) this.importState(f); else this.loadFile(f); }
    });

    // lifecycle
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { this.autoSave(); this.audio.clear(); this.keepAwake(false); }
      else { this.last = 0; if (this.running()) this.keepAwake(true); }
    });
    window.addEventListener('pagehide', () => this.autoSave());
    setInterval(() => { if (this.running()) this.autoSave(); }, 30000);
    new ResizeObserver(() => this.layout()).observe($('stage'));
    window.addEventListener('orientationchange', () => setTimeout(() => this.layout(), 200));
    const fsChange = () => {
      const fs = !!(document.fullscreenElement || document.webkitFullscreenElement);
      $('bFull').innerHTML = svg(fs ? 'unfull' : 'full');
      setTimeout(() => this.layout(), 60);
    };
    document.addEventListener('fullscreenchange', fsChange);
    document.addEventListener('webkitfullscreenchange', fsChange);
    window.addEventListener('gamepadconnected', e => { this.toast(`Controle conectado: ${(e.gamepad.id || '').split('(')[0].trim().slice(0, 32) || 'gamepad'}`); this.renderPane('controls'); });
    window.addEventListener('gamepaddisconnected', () => { this.toast('Controle desconectado'); this.renderPane('controls'); });
  }

  firstGesture() {
    if (this.audio.ctx && this.audio.ctx.state === 'running') return;
    this.audio.start().then(() => {
      if (this.audio.ctx && this.audio.ctx.state === 'running' && $('tapToPlay').classList.contains('on')) { $('tapToPlay').classList.remove('on'); this.blocked = false; }
    });
  }

  action(a) {
    if (a === 'save') this.saveSlot(this.s.slot);
    else if (a === 'load') this.loadSlot(this.s.slot);
    else if (a === 'pause') this.togglePause();
    else if (a === 'menu') this.toggleSheet();
  }

  running() { return !!this.sys && !this.paused && !this.blocked && !document.hidden; }

  // ---------- console switches ----------
  sw(name) { const o = this.opts; return name === 'color' ? o.color !== false : !!o[name]; }
  setSwitch(name, v) {
    if (!this.rec) { this.toast('Abra um jogo primeiro'); return; }
    this.opts[name] = v; this.saveRec();
    this.updateSwitches();
    const label = name === 'color' ? (v ? 'TV em cores' : 'TV preto e branco') : `Dificuldade ${name === 'diffL' ? 'esquerda' : 'direita'}: ${v ? 'A (difícil)' : 'B (fácil)'}`;
    this.toast(label);
    this.renderPane('console');
  }
  updateSwitches() {
    const set = (id, on, val) => { $(id).setAttribute('aria-pressed', on); $(id).querySelector('.val').textContent = val; };
    set('swColor', this.sw('color'), this.sw('color') ? 'Cor' : 'P&B');
    set('swLeft', this.sw('diffL'), this.sw('diffL') ? 'A' : 'B');
    set('swRight', this.sw('diffR'), this.sw('diffR') ? 'A' : 'B');
  }

  // ---------- ROM loading ----------
  openFile() { $('file').click(); }
  async loadFile(f) {
    try {
      if (f.size > 1 << 20) throw new Error('Arquivo grande demais para uma ROM de 2600');
      const buf = new Uint8Array(await f.arrayBuffer());
      await this.loadBytes(buf, f.name);
    } catch (e) { this.toast(e.message || 'Não deu para abrir esse arquivo'); }
  }
  async loadBytes(bytes, name) {
    if (isZip(bytes)) { const z = await unzipRom(bytes); bytes = z.data; name = z.name; }
    if (bytes.length < 512 || bytes.length > 524288) throw new Error('Isso não parece uma ROM de Atari 2600');
    const hash = await store.sha1(bytes);
    let rec = await store.get('roms', hash);
    if (!rec) rec = { hash, name: cleanName(name), file: name, data: bytes, size: bytes.length, added: Date.now(), opts: {} };
    rec.played = Date.now();
    await store.put('roms', rec);
    await this.start(rec);
    this.refreshRecent();
  }
  async loadDemo() {
    const bytes = Uint8Array.from(atob(DEMO_ROM), c => c.charCodeAt(0));
    const rec = { hash: 'demo', name: 'Teste de controles', file: 'teste.a26', data: bytes, size: bytes.length, opts: {}, demo: true };
    await this.start(rec);
  }

  async start(rec, { resume = true } = {}) {
    if (this.sys && this.rec && this.rec !== rec) await this.autoSave();
    this.stopRecording();
    const sys = new Atari();
    sys.randomRam = this.s.randomRam;
    try { sys.load(rec.data, rec.opts?.cart || 'auto'); }
    catch (e) { this.toast('Erro ao iniciar a ROM'); console.error(e); return; }
    this.sys = sys; this.rec = rec;
    this.rw = []; this.frameNo = 0; this.acc = 0; this.last = 0;
    this.region = rec.opts?.region && rec.opts.region !== 'auto' ? rec.opts.region : 'NTSC';
    this.detectFrames = 0;
    this.win = { y0: 30, h: 210, min: 999, max: -1, pmin: -2, pmax: -2 };
    this.paused = false; this.blocked = false;
    this.ramPrev.set(sys.ram); this.ramSel = -1;
    this.audio.clear();
    $('gName').textContent = rec.name;
    this.updateInfo();
    this.updateSwitches();
    this.updateTouchVisibility();
    this.showSplash(false);
    this.updatePauseBtn();
    this.toggleSheet(false);
    await this.audio.start().catch(() => {});
    if (!this.audio.ctx || this.audio.ctx.state !== 'running') { this.blocked = true; $('tapToPlay').classList.add('on'); }
    const auto = resume && !rec.demo && this.s.autoResume ? await store.get('states', rec.hash + ':auto') : null;
    if (auto) {
      this.blocked = true;
      $('tapToPlay').classList.remove('on');
      $('resumeInfo').textContent = `Salvo automaticamente ${timeAgo(auto.time)}.`;
      $('resume').classList.add('on');
      this.pendingResume = auto;
    }
    this.keepAwake(true);
    ['games', 'states', 'console', 'controls', 'debug', 'tools'].forEach(p => this.renderPane(p));
  }
  async resumeChoice(yes) {
    $('resume').classList.remove('on');
    await this.audio.start().catch(() => {});
    if (yes && this.pendingResume) { try { this.sys.loadState(this.pendingResume.state); this.toast('Continuando de onde parou'); } catch { this.toast('Estado incompatível'); } }
    this.pendingResume = null;
    this.blocked = false; this.last = 0;
  }
  updateInfo() {
    if (!this.sys) return;
    const c = this.sys.cart;
    $('gInfo').textContent = `${c.type} · ${(this.rec.size / 1024).toFixed(this.rec.size % 1024 ? 1 : 0)} KB · ${this.region}${this.opts.ctrl === 'paddle' ? ' · paddles' : ''}`;
  }
  showSplash(on) {
    $('splash').classList.toggle('on', on);
    if (on) { $('resume').classList.remove('on'); $('tapToPlay').classList.remove('on'); }
  }

  // ---------- main loop ----------
  loop(t) {
    requestAnimationFrame(tt => this.loop(tt));
    if (!this.sys) {
      if (t - (this.noiseT || 0) > 45) { this.noiseT = t; this.video.noise(210); }
      return;
    }
    const dt = this.last ? Math.min(t - this.last, 100) : 16.7;
    this.last = t;
    this.pollInput();
    if (!this.running()) { this.updateBadges(); return; }
    if (this.rewinding) { this.rewindStep(); this.updateBadges(); return; }
    const ff = this.holdFF;
    const speed = ff ? this.s.ffSpeed : this.s.speed;
    const cpuHz = this.region === 'PAL' || this.region === 'SECAM' ? PAL_CPU_HZ : NTSC_CPU_HZ;
    const frameMs = 1000 * (this.lastFrameCycles || 19912) / cpuHz;
    this.acc += dt * (speed >= 10 ? 1 : speed);
    let n = 0;
    const max = speed >= 10 ? 12 : Math.max(2, Math.ceil(speed) + 1);
    if (speed >= 10) { n = 10; this.acc = 0; for (let i = 0; i < n; i++) this.runOne(false); }
    else {
      while (this.acc >= frameMs && n < max) { this.runOne(speed === 1 && !ff); this.acc -= frameMs; n++; }
      if (n === max) this.acc = 0;
    }
    if (n) this.present();
    this.updateBadges();
    this.fpsN += n;
    if (t - this.fpsT > 500) {
      if (this.s.showFps) $('fps').textContent = `${Math.round(this.fpsN * 1000 / (t - this.fpsT))} fps · ${this.sys.tia.frameLines} linhas`;
      this.fpsT = t; this.fpsN = 0;
      this.updateTouchVisibility();
    }
    if ((this.frameNo & 7) === 0 && this.sheetOpen() && this.tab === 'debug') this.updateDebug();
  }

  runOne(withAudio) {
    const sys = this.sys;
    this.applyInput();
    const c0 = sys.cyc;
    sys.runFrame();
    this.lastFrameCycles = Math.max(10000, Math.min(40000, sys.cyc - c0));
    this.frameNo++;
    if (withAudio) {
      const pal = this.region !== 'NTSC';
      this.audio.push(sys.tia.audioBuf, sys.tia.audioLen, 2 * (pal ? 3546894 : 3579545) / 228);
    }
    const ch = this.opts.cheats;
    if (ch) for (const c of ch) if (c.on) sys.ram[c.a & 0x7F] = c.v;
    if (this.s.rewind && (this.frameNo & 1) === 0) {
      this.rw.push(sys.saveState());
      const cap = this.s.rewindSecs * 30;
      if (this.rw.length > cap) this.rw.splice(0, this.rw.length - cap);
    }
    if (this.detectFrames < 90 && ++this.detectFrames >= 20) this.detectRegion();
    if (sys.hitBreak) { this.paused = true; this.updatePauseBtn(); this.toast(`Breakpoint em $${hex4(sys.cpu.pc)}`); this.showTab('debug'); this.toggleSheet(true); }
  }

  detectRegion() {
    if (this.opts.region && this.opts.region !== 'auto') return;
    const lines = this.sys.tia.frameLines;
    const r = lines >= 290 ? 'PAL' : 'NTSC';
    if (r !== this.region) { this.region = r; this.updateInfo(); this.win.min = 999; this.win.max = -1; }
  }

  present() {
    const tia = this.sys.tia;
    const palName = this.s.palette === 'auto' ? (this.region === 'SECAM' ? 'SECAM' : this.region === 'PAL' ? 'PAL' : 'NTSC') : this.s.palette;
    if (palName !== this.palName) { this.palName = palName; this.pal = buildPalette(palName); }
    const pal = this.region !== 'NTSC';
    const baseH = pal ? 250 : 210, maxH = pal ? 290 : 250;
    const w = this.win;
    let y0, h;
    if (this.s.crop === 'all') { h = Math.min(320, Math.max(200, tia.frameLines)); y0 = 0; }
    else {
      const vmin = tia.lastVisMin, vmax = tia.lastVisMax;
      if (!tia.lastForced && tia.frameLines < 400 && vmax > vmin + 40 && vmax - vmin < tia.frameLines - 8 && vmin === w.pmin && vmax === w.pmax) {
        if (vmin < w.min) w.min = vmin; if (vmax > w.max) w.max = vmax;
      }
      w.pmin = vmin; w.pmax = vmax;
      if (w.max > w.min) {
        h = Math.min(maxH, Math.max(baseH, w.max - w.min + 5));
        h += h & 1;
        y0 = Math.round((w.min + w.max) / 2 - h / 2);
      } else { h = baseH; y0 = pal ? 40 : 30; }
      y0 = Math.max(0, Math.min(320 - h, y0));
    }
    w.y0 = y0;
    if (h !== w.h) { w.h = h; this.layout(); }
    this.video.frame(tia.front, y0, h, this.pal);
  }

  // ---------- input ----------
  pollInput() {
    const pads = this.ctl.readPads();
    this.pads = pads;
    const k = this.ctl;
    const kc = c => k.keys.has(c);
    this.holdFF = kc('KeyF') || k.touchHold.ff || pads.hold.ff;
    const rw = (kc('Backspace') || kc('KeyR') || k.touchHold.rewind || pads.hold.rewind) && this.s.rewind;
    if (rw && !this.rewinding && this.sys) { this.rewinding = true; this.audio.clear(); }
    if (!rw && this.rewinding) { this.rewinding = false; this.last = 0; this.acc = 0; }
  }

  applyInput() {
    const sys = this.sys, k = this.ctl, pads = this.pads || { joy: [{}, {}], hold: {}, axisX: [0, 0] };
    const kb = (p, a) => k.kb(p, a);
    const pj = this.s.swapPads ? [pads.joy[1], pads.joy[0]] : pads.joy;
    const t = k.touchJoy;
    const j0 = {
      up: kb('p0', 'up') || t.up || pj[0].up, down: kb('p0', 'down') || t.down || pj[0].down,
      left: kb('p0', 'left') || t.left || pj[0].left, right: kb('p0', 'right') || t.right || pj[0].right,
      fire: kb('p0', 'fire') || t.fire || pj[0].fire, turbo: k.keys.has('KeyC') || pj[0].turbo,
    };
    const j1 = { up: kb('p1', 'up') || pj[1].up, down: kb('p1', 'down') || pj[1].down, left: kb('p1', 'left') || pj[1].left,
      right: kb('p1', 'right') || pj[1].right, fire: kb('p1', 'fire') || pj[1].fire, turbo: pj[1].turbo };
    const period = Math.max(2, Math.round(60 / this.s.turboHz));
    const phase = (this.frameNo % period) < period / 2;
    const fire0 = j0.fire || (j0.turbo && phase), fire1 = j1.fire || (j1.turbo && phase);
    const inp = sys.input;
    if (this.opts.ctrl === 'paddle') {
      // keyboard / gamepad steer the paddle
      const ax = pads.axisX[this.s.swapPads ? 1 : 0];
      if (Math.abs(ax) > 0.12) k.paddle[0] = Math.max(0, Math.min(1, 0.5 + (k.paddleInvert ? 1 : -1) * ax * 0.5 * Math.min(2, k.paddleSens)));
      else if (j0.left || j0.right) k.paddleDrag((j0.right ? 1 : -1) * 0.012);
      const ax1 = pads.axisX[this.s.swapPads ? 0 : 1];
      if (Math.abs(ax1) > 0.12) k.paddle[1] = Math.max(0, Math.min(1, 0.5 - ax1 * 0.5));
      else if (j1.left || j1.right) k.paddle[1] = Math.max(0, Math.min(1, k.paddle[1] + (j1.right ? -0.012 : 0.012)));
      inp.paddle[0] = k.paddle[0]; inp.paddle[1] = k.paddle[1]; inp.paddle[2] = inp.paddle[3] = -1;
      inp.paddleMaxCycles = this.region === 'NTSC' ? 19000 : 22600;
      let a = 0xFF;
      if (fire0 || k.mouseFire) a &= ~0x80;
      if (fire1) a &= ~0x40;
      inp.swcha = a; inp.fire[0] = false; inp.fire[1] = false;
    } else {
      let a = 0xFF;
      if (j0.right) a &= ~0x80; if (j0.left) a &= ~0x40; if (j0.down) a &= ~0x20; if (j0.up) a &= ~0x10;
      if (j1.right) a &= ~0x08; if (j1.left) a &= ~0x04; if (j1.down) a &= ~0x02; if (j1.up) a &= ~0x01;
      inp.swcha = a;
      if (fire0 && !inp.fire[0] && (sys.tia.vblankReg & 0x40)) sys.tia.latch4 = false;
      if (fire1 && !inp.fire[1] && (sys.tia.vblankReg & 0x40)) sys.tia.latch5 = false;
      inp.fire[0] = fire0; inp.fire[1] = fire1;
      inp.paddle.fill(-1);
    }
    const sel = k.keys.has('F1') || k.keys.has('Tab') || k.touchHold.select || pads.hold.select;
    const rst = k.keys.has('F2') || k.keys.has('Enter') || k.touchHold.reset || pads.hold.reset;
    let b = 0x34;
    if (!rst) b |= 1; if (!sel) b |= 2;
    if (this.sw('color')) b |= 8;
    if (this.sw('diffL')) b |= 0x40;
    if (this.sw('diffR')) b |= 0x80;
    inp.swchb = b;
    $('swSelect').classList.toggle('down', !!sel);
    $('swReset').classList.toggle('down', !!rst);
    $('tFire').classList.toggle('turbo', !!j0.turbo);
  }

  // ---------- rewind ----------
  rewindStep() {
    const st = this.rw.pop();
    if (!st) { this.toast('Início do rebobinamento'); this.rewinding = false; return; }
    this.sys.loadState(st);
    this.sys.runFrame();
    this.sys.loadState(st);
    this.present();
  }

  updateBadges() {
    const b = $('bdg');
    let txt = '', cls = '';
    if (this.rewinding) { txt = '◀◀ rebobinando'; cls = 'rw'; }
    else if (this.paused && this.sys) { txt = 'Pausado'; }
    else if (this.holdFF) { txt = `▶▶ ${this.s.ffSpeed >= 10 ? 'máx' : this.s.ffSpeed + 'x'}`; cls = 'ff'; }
    else if (this.s.speed !== 1) { txt = `${this.s.speed}x`; cls = 'ff'; }
    if (b.textContent !== txt) b.textContent = txt;
    b.className = 'badge ' + cls + (txt ? ' on' : '');
  }

  togglePause(force) {
    if (!this.sys) return;
    this.paused = force !== undefined ? force : !this.paused;
    this.updatePauseBtn();
    this.audio.clear();
    this.last = 0;
    this.keepAwake(!this.paused);
    if (this.paused) this.updateDebug();
  }
  updatePauseBtn() { $('bPause').innerHTML = svg(this.paused ? 'play' : 'pause'); $('bPause').title = this.paused ? 'Continuar (P)' : 'Pausar (P)'; }
  frameAdvance() {
    if (!this.sys) return;
    if (!this.paused) this.togglePause(true);
    this.pollInput(); this.runOne(false); this.present(); this.updateDebug();
  }

  // ---------- save states ----------
  thumb() {
    const src = this.video.snapshot(1, 1);
    const c = document.createElement('canvas'); c.width = 160; c.height = 120;
    const x = c.getContext('2d'); x.imageSmoothingEnabled = false;
    x.drawImage(src, 0, 0, 160, 120);
    return new Promise(r => c.toBlob(b => r(b), 'image/png'));
  }
  async saveSlot(slot) {
    if (!this.sys) { this.toast('Abra um jogo primeiro'); return; }
    const state = this.sys.saveState();
    const thumb = await this.thumb();
    await store.put('states', { key: `${this.rec.hash}:${slot}`, hash: this.rec.hash, slot, time: Date.now(), state, thumb });
    this.rec.thumb = thumb; this.saveRec();
    this.toast(slot === 'auto' ? 'Salvo' : `Estado salvo no slot ${slot}`);
    this.ctl.rumble(40);
    this.renderPane('states'); this.refreshRecent();
  }
  async loadSlot(slot) {
    if (!this.sys) { this.toast('Abra um jogo primeiro'); return; }
    const st = await store.get('states', `${this.rec.hash}:${slot}`);
    if (!st) { this.toast(`Slot ${slot} está vazio`); return; }
    try { this.rw.push(this.sys.saveState()); this.sys.loadState(st.state); this.audio.clear(); this.present(); this.toast(`Slot ${slot} carregado`); this.ctl.rumble(40); }
    catch (e) { this.toast('Não deu para carregar esse estado'); }
  }
  async autoSave() {
    if (!this.sys || !this.rec || this.rec.demo || this.frameNo < 60) return;
    try {
      const state = this.sys.saveState();
      const thumb = await this.thumb();
      await store.put('states', { key: `${this.rec.hash}:auto`, hash: this.rec.hash, slot: 'auto', time: Date.now(), state, thumb });
      this.rec.thumb = thumb; this.rec.played = Date.now(); this.saveRec();
    } catch {}
  }
  async exportState() {
    if (!this.sys) return;
    const json = encodeState({ rom: this.rec.hash, name: this.rec.name, state: this.sys.saveState() });
    await this.saveFile(`${this.rec.name.replace(/[^\w\- ]+/g, '').trim() || 'estado'}.json`, json, 'application/json');
  }
  async importState(f) {
    try {
      const o = decodeState(await f.text());
      if (!this.sys || o.rom !== this.rec.hash) { this.toast('Esse estado é de outro jogo' + (o.name ? `: ${o.name}` : '')); return; }
      this.rw.push(this.sys.saveState());
      this.sys.loadState(o.state); this.present(); this.toast('Estado importado');
    } catch { this.toast('Arquivo de estado inválido'); }
  }

  // ---------- files / media ----------
  async saveFile(name, data, type) {
    const blob = data instanceof Blob ? data : new Blob([data], { type: type || 'application/octet-stream' });
    const dl = await Promise.race([this.dl, new Promise(r => setTimeout(() => r(null), 1500))]);
    if (dl) {
      try { await dl.save({ filename: name, data: blob }); this.toast('Arquivo salvo'); }
      catch (e) { if (e && e.code !== 'declined') this.toast('Não foi possível salvar aqui'); }
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
  canDownload() { return !this.embedded || !!this.dlReady; }

  async screenshot() {
    if (!this.sys) return;
    const cv = this.video.snapshot(7, 4);
    const blob = await new Promise(r => cv.toBlob(r, 'image/png'));
    const url = URL.createObjectURL(blob);
    const name = `${this.rec.name} ${new Date().toLocaleString('pt-BR').replace(/[/:]/g, '-')}.png`;
    this.dlReady = !!(await Promise.race([this.dl, new Promise(r => setTimeout(() => r(null), 800))]));
    this.modal(`<img src="${url}" alt="Captura de tela"><p class="note">${this.canDownload() ? '' : 'Toque e segure (ou clique com o botão direito) na imagem para salvar.'}</p>
      <div class="row">${this.canDownload() ? '<button class="btn primary" id="mDl">Baixar PNG</button>' : ''}<button class="btn" data-close>Fechar</button></div>`);
    const b = $('mDl'); if (b) b.onclick = () => this.saveFile(name, blob, 'image/png');
  }

  startRecording() {
    if (!this.sys || this.recorder) return;
    if (!window.MediaRecorder || !$('screen').captureStream) { this.toast('Gravação não suportada neste navegador'); return; }
    const vs = $('screen').captureStream(60);
    const as = this.audio.stream(); if (as) as.getAudioTracks().forEach(t => vs.addTrack(t));
    const mime = ['video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].find(m => MediaRecorder.isTypeSupported(m)) || '';
    const chunks = [];
    const rec = new MediaRecorder(vs, mime ? { mimeType: mime, videoBitsPerSecond: 8e6 } : undefined);
    rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = async () => {
      const type = rec.mimeType || mime || 'video/webm';
      const blob = new Blob(chunks, { type });
      const ext = type.includes('mp4') ? 'mp4' : 'webm';
      const url = URL.createObjectURL(blob);
      this.dlReady = !!(await Promise.race([this.dl, new Promise(r => setTimeout(() => r(null), 800))]));
      this.modal(`<video src="${url}" controls playsinline></video>
        <div class="row">${this.canDownload() ? '<button class="btn primary" id="mDl">Baixar vídeo</button>' : ''}<button class="btn" data-close>Fechar</button></div>`);
      const b = $('mDl'); if (b) b.onclick = () => this.saveFile(`${this.rec ? this.rec.name : 'gameplay'}.${ext}`, blob, type);
    };
    rec.start(1000);
    this.recorder = rec;
    $('bdgRec').classList.add('on');
    this.toast('Gravando vídeo');
    this.renderPane('tools');
  }
  stopRecording() {
    if (!this.recorder) return;
    this.recorder.stop(); this.recorder = null;
    $('bdgRec').classList.remove('on');
    this.renderPane('tools');
  }

  modal(html) { $('modalBox').innerHTML = html; $('modal').classList.add('on'); }
  closeModal() { $('modal').classList.remove('on'); const m = $('modalBox'); m.querySelectorAll('video').forEach(v => v.pause()); m.innerHTML = ''; }

  // ---------- fullscreen / wake lock ----------
  toggleFull() {
    const el = $('app');
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (fsEl) { (document.exitFullscreen || document.webkitExitFullscreen).call(document); return; }
    if (el.classList.contains('fs')) { el.classList.remove('fs'); $('top').classList.remove('hide'); $('deck').classList.remove('hide'); this.layout(); return; }
    const req = el.requestFullscreen || el.webkitRequestFullscreen;
    const fallback = () => {
      el.classList.add('fs'); $('top').classList.add('hide'); if (!document.documentElement.classList.contains('touch')) $('deck').classList.add('hide'); this.layout();
      this.toast('Toque duas vezes na tela para sair');
      if (/iPhone|iPod/.test(navigator.userAgent)) setTimeout(() => this.toast('Dica: Compartilhar → Adicionar à Tela de Início'), 2600);
    };
    if (!req) { fallback(); return; }
    try {
      const p = req.call(el, { navigationUI: 'hide' });
      const lock = () => { try { const o = screen.orientation; if (o && o.lock && this.isTouch) o.lock('landscape').catch(() => {}); } catch {} };
      if (p && p.then) p.then(lock).catch(fallback); else lock();
    } catch { fallback(); }
  }
  async keepAwake(on) {
    try {
      if (on && !this.wl && navigator.wakeLock && !document.hidden) { this.wl = await navigator.wakeLock.request('screen'); this.wl.addEventListener('release', () => { this.wl = null; }); }
      else if (!on && this.wl) { const w = this.wl; this.wl = null; await w.release(); }
    } catch { this.wl = null; }
  }

  // ---------- layout ----------
  aspect() {
    const h = this.win.h || 210;
    const pal = this.region !== 'NTSC';
    if (this.s.aspect === 'pixel') return 320 / h;
    return (4 / 3) * ((pal ? 250 : 210) / h);
  }
  layout() {
    const st = $('stage');
    const cs = getComputedStyle(st);
    const availW = st.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    let availH = st.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    const root = document.documentElement;
    if (root.classList.contains('touch') && !root.classList.contains('hidepad') && innerHeight > innerWidth && !document.fullscreenElement && !$('app').classList.contains('fs')) {
      // portrait phone: the stage row is auto-sized, so budget the height ourselves
      const app = $('app'), acs = getComputedStyle(app);
      const used = $('top').offsetHeight + $('deck').offsetHeight + 150 * this.s.touchSize + 40;
      availH = app.clientHeight - parseFloat(acs.paddingTop) - parseFloat(acs.paddingBottom) - used - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    }
    const tv = $('tv');
    const fs = document.fullscreenElement || $('app').classList.contains('fs');
    tv.style.padding = fs ? '0' : '';
    tv.style.background = fs ? 'none' : '';
    tv.style.boxShadow = fs ? 'none' : '';
    const pad = fs ? 0 : parseFloat(getComputedStyle(tv).paddingLeft) || 0;
    const aw = Math.max(50, availW - pad * 2), ah = Math.max(50, availH - pad * 2);
    let w, h;
    if (this.s.aspect === 'stretch') { w = aw; h = ah; }
    else {
      const a = this.aspect();
      w = Math.min(aw, ah * a); h = w / a;
      if (h > ah) { h = ah; w = h * a; }
    }
    w = Math.floor(w); h = Math.floor(h);
    const box = $('screenBox');
    box.style.width = w + 'px'; box.style.height = h + 'px';
    this.video.resize(w, h);
  }

  // ---------- sheet / panes ----------
  sheetOpen() { return $('sheet').classList.contains('on'); }
  toggleSheet(force) {
    const on = force !== undefined ? force : !this.sheetOpen();
    $('sheet').classList.toggle('on', on);
    $('sheet').setAttribute('aria-hidden', !on);
    $('app').classList.toggle('sheet-open', on);
    if (on) { this.showTab(this.tab || this.s.tab || 'games'); }
  }
  showTab(k) {
    this.tab = k; this.s.tab = k; this.save();
    document.querySelectorAll('.tab').forEach(t => t.setAttribute('aria-selected', t.dataset.tab === k));
    document.querySelectorAll('.pane').forEach(p => p.classList.toggle('on', p.dataset.pane === k));
    this.renderPane(k);
    const t = document.querySelector(`.tab[data-tab="${k}"]`); if (t) t.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  renderPane(k) {
    const el = document.querySelector(`.pane[data-pane="${k}"]`);
    if (!el || (k !== this.tab && k !== 'games')) return;
    const fn = this['pane_' + k];
    if (fn) el.innerHTML = fn.call(this);
    if (k === 'games') this.fillLibrary();
    if (k === 'states') this.fillStates();
    if (k === 'debug') this.updateDebug(true);
  }

  seg(scope, key, options, cur) {
    return `<div class="seg" role="group">${options.map(([v, l]) => `<button data-scope="${scope}" data-key="${key}" data-val="${esc(JSON.stringify(v))}" aria-pressed="${JSON.stringify(cur) === JSON.stringify(v)}">${l}</button>`).join('')}</div>`;
  }
  field(label, inner, hint) { return `<div class="field"><div class="lbl">${label}${hint ? `<small>${hint}</small>` : ''}</div>${inner}</div>`; }
  toggle(scope, key, label, cur) { return `<label class="tog">${label}<input type="checkbox" data-scope="${scope}" data-key="${key}" ${cur ? 'checked' : ''}></label>`; }
  range(scope, key, min, max, step, cur) { return `<input type="range" min="${min}" max="${max}" step="${step}" value="${cur}" data-scope="${scope}" data-key="${key}">`; }

  pane_games() {
    return `<div class="row" style="justify-content:flex-start"><button class="btn primary" data-act="open">${svg('open')}Abrir ROM</button>${DEMO_ROM ? '<button class="btn" data-act="demo">Testar controles</button>' : ''}</div>
      <p class="note">Arraste arquivos .a26, .bin ou .zip para cá também. Os jogos ficam guardados só neste navegador.</p>
      <div class="lib" id="lib"></div>`;
  }
  async fillLibrary() {
    const lib = $('lib'); if (!lib) return;
    const roms = (await store.all('roms') || []).sort((a, b) => (b.played || 0) - (a.played || 0));
    if (!roms.length) { lib.innerHTML = '<div class="empty">Nenhum jogo ainda. Abra uma ROM para ela aparecer aqui.</div>'; return; }
    lib.innerHTML = roms.map(r => `<div class="gcard"><button class="play" data-play="${esc(r.hash)}">${this.thumbTag(r.hash, r.thumb, 'img')}<b>${esc(r.name)}</b><small>${(r.size / 1024).toFixed(r.size % 1024 ? 1 : 0)} KB${r.played ? ' · ' + timeAgo(r.played) : ''}</small></button><button class="x" data-del="${esc(r.hash)}" title="Remover" aria-label="Remover ${esc(r.name)}">×</button></div>`).join('');
  }
  thumbTag(key, blob) {
    if (!blob) return '<span class="ph">2600</span>';
    let u = this.urls.get(key);
    if (!u || u.blob !== blob) { if (u) URL.revokeObjectURL(u.url); u = { blob, url: URL.createObjectURL(blob) }; this.urls.set(key, u); }
    return `<img src="${u.url}" alt="">`;
  }
  async refreshRecent() {
    const roms = (await store.all('roms') || []).sort((a, b) => (b.played || 0) - (a.played || 0)).slice(0, 10);
    $('recent').innerHTML = roms.map(r => `<button data-play="${esc(r.hash)}">${this.thumbTag(r.hash, r.thumb)}<span>${esc(r.name)}</span></button>`).join('');
    $('recent').onclick = e => { const b = e.target.closest('[data-play]'); if (b) this.playHash(b.dataset.play); };
    if (this.tab === 'games') this.fillLibrary();
  }
  async playHash(h) {
    const r = await store.get('roms', h);
    if (r) { r.played = Date.now(); await store.put('roms', r); await this.start(r); this.refreshRecent(); }
  }

  pane_states() {
    if (!this.sys) return '<div class="empty">Abra um jogo para salvar e carregar estados.</div>';
    return `<p class="note">Atalhos: F7 salva, F9 carrega, F8 troca o slot. No controle: RT salva, LT carrega.</p>
      <div class="slots" id="slots"></div>
      <div class="row" style="justify-content:flex-start"><button class="btn sm" data-act="export">Exportar estado</button><button class="btn sm" data-act="import">Importar estado</button></div>
      <p class="note">Rebobinar: segure Backspace, R, o botão ◀◀ ou LB. Guarda os últimos ${this.s.rewindSecs} segundos.</p>`;
  }
  async fillStates() {
    const el = $('slots'); if (!el || !this.rec) return;
    const items = [];
    for (const slot of ['auto', 1, 2, 3, 4, 5, 6]) {
      const st = await store.get('states', `${this.rec.hash}:${slot}`);
      const cur = slot === this.s.slot;
      items.push(`<div class="slotc${cur ? ' cur' : ''}">${this.thumbTag('st' + slot + this.rec.hash, st && st.thumb)}<div class="info"><b>${slot === 'auto' ? 'Automático' : 'Slot ' + slot}${cur ? ' · atual' : ''}</b><small>${st ? timeAgo(st.time) : 'vazio'}</small>
        <div class="inl">${slot === 'auto' ? '' : `<button class="btn sm" data-save="${slot}">Salvar</button>`}${st ? `<button class="btn sm" data-load="${slot}">Carregar</button>` : ''}${slot !== 'auto' && !cur ? `<button class="btn sm" data-slot="${slot}">Usar</button>` : ''}</div></div></div>`);
    }
    el.innerHTML = items.join('');
  }

  pane_video() {
    const s = this.s;
    return this.field('Filtro', this.seg('g', 'filter', [[0, 'Nítido'], [1, 'Suave'], [2, 'CRT'], [3, 'CRT curvo'], [4, 'LCD']], s.filter)) +
      this.field('Intensidade das linhas', this.range('g', 'scan', 0, 1, 0.05, s.scan), 'CRT e LCD') +
      this.field('Fósforo', this.seg('g', 'phosphor', [[0, 'Desligado'], [1, 'Mistura'], [2, 'Rastro']], s.phosphor), 'acaba com a piscada') +
      this.field('Paleta', this.seg('g', 'palette', [['auto', 'Automática'], ['NTSC', 'NTSC'], ['PAL', 'PAL'], ['SECAM', 'SECAM']], s.palette)) +
      this.field('Proporção', this.seg('g', 'aspect', [['tv', 'TV 4:3'], ['pixel', 'Pixel 2:1'], ['stretch', 'Esticar']], s.aspect)) +
      this.field('Área da imagem', this.seg('g', 'crop', [['auto', 'Automática'], ['all', 'Quadro inteiro']], s.crop)) +
      this.toggle('g', 'showFps', 'Mostrar FPS e linhas', s.showFps);
  }
  pane_audio() {
    const s = this.s;
    return this.field('Volume', this.range('g', 'volume', 0, 1, 0.05, s.volume)) +
      this.toggle('g', 'muted', 'Sem som (M)', s.muted) +
      this.toggle('g', 'smoothAudio', 'Suavizar o som', s.smoothAudio) +
      this.field('Latência', this.seg('g', 'latency', [[30, 'Baixa'], [50, 'Normal'], [90, 'Alta']], s.latency), 'aumente se o som picotar');
  }
  pane_controls() {
    const s = this.s, o = this.opts;
    let pads = [];
    try { pads = [...navigator.getGamepads()].filter(Boolean); } catch {}
    const map = s.padMap;
    return (this.sys ? this.field('Controle deste jogo', this.seg('r', 'ctrl', [['joy', 'Joystick'], ['paddle', 'Paddles']], o.ctrl || 'joy'), 'paddles: Breakout, Kaboom!…') : '') +
      `<h3>Na tela</h3>` +
      this.field('Mostrar controles de toque', this.seg('g', 'touchShow', [['auto', 'Automático'], ['always', 'Sempre'], ['never', 'Nunca']], s.touchShow)) +
      this.field('Tamanho', this.range('g', 'touchSize', 0.7, 1.4, 0.05, s.touchSize)) +
      this.field('Opacidade', this.range('g', 'touchOpacity', 0.3, 1, 0.05, s.touchOpacity)) +
      this.field('Direcional', this.seg('g', 'stickMode', [['fixed', 'Fixo'], ['float', 'Onde tocar']], s.stickMode)) +
      this.toggle('g', 'haptics', 'Vibrar ao tocar', s.haptics) +
      this.field('Tiro automático', this.seg('g', 'turboHz', [[5, '5/s'], [10, '10/s'], [15, '15/s']], s.turboHz), 'Y no controle, C no teclado') +
      `<h3>Paddles</h3>` +
      this.field('Sensibilidade', this.range('g', 'paddleSens', 0.3, 2.5, 0.05, s.paddleSens)) +
      this.toggle('g', 'paddleInvert', 'Inverter direção', s.paddleInvert) +
      `<p class="note">No computador, clique na tela para usar o mouse como paddle (Esc solta).</p>` +
      `<h3>Gamepad</h3><p class="note">${pads.length ? pads.map((p, i) => `Jogador ${i + 1}: ${esc((p.id || 'controle').split('(')[0].trim().slice(0, 40))}`).join('<br>') : 'Nenhum controle detectado. Conecte e aperte um botão.'}</p>` +
      this.toggle('g', 'swapPads', 'Trocar jogador 1 e 2', s.swapPads) +
      `<div class="maptbl">${ACTIONS.map(([a, n]) => `<div class="maprow"><span>${n}</span><button class="btn sm" data-remap="${a}">${(map[a] || []).map(i => PAD_NAMES[i] || 'B' + i).join(' · ') || '—'}</button></div>`).join('')}</div>
      <div class="row" style="justify-content:flex-start"><button class="btn sm" data-act="padreset">Restaurar padrão</button></div>
      <h3>Teclado</h3>
      <div class="keys"><span><kbd>Setas</kbd> <kbd>WASD</kbd></span><span>Mover (jogador 1)</span><span><kbd>Espaço</kbd> <kbd>Z</kbd> <kbd>X</kbd></span><span>Tiro · <kbd>C</kbd> tiro automático</span>
      <span><kbd>IJKL</kbd> <kbd>U</kbd></span><span>Jogador 2</span><span><kbd>F1</kbd> <kbd>Tab</kbd></span><span>Select</span><span><kbd>F2</kbd> <kbd>Enter</kbd></span><span>Reset</span>
      <span><kbd>F3</kbd> <kbd>F4</kbd> <kbd>F6</kbd></span><span>Cor/P&amp;B, dificuldade E, dificuldade D</span><span><kbd>R</kbd> <kbd>⌫</kbd></span><span>Rebobinar (segure)</span>
      <span><kbd>F</kbd></span><span>Acelerar (segure)</span><span><kbd>P</kbd> <kbd>N</kbd></span><span>Pausar, avançar um quadro</span><span><kbd>F7</kbd> <kbd>F9</kbd> <kbd>F8</kbd></span><span>Salvar, carregar, trocar slot</span>
      <span><kbd>M</kbd></span><span>Som liga/desliga</span><span><kbd>Alt</kbd>+<kbd>Enter</kbd></span><span>Tela cheia</span></div>`;
  }
  pane_console() {
    if (!this.sys) return '<div class="empty">Abra um jogo para mexer no console.</div>';
    const o = this.opts, c = this.sys.cart, r = this.rec;
    return this.field('Tipo de TV', this.seg('sw', 'color', [[true, 'Colorida'], [false, 'Preto e branco']], this.sw('color'))) +
      this.field('Dificuldade esquerda', this.seg('sw', 'diffL', [[true, 'A (difícil)'], [false, 'B (fácil)']], this.sw('diffL'))) +
      this.field('Dificuldade direita', this.seg('sw', 'diffR', [[true, 'A (difícil)'], [false, 'B (fácil)']], this.sw('diffR'))) +
      this.field('Região', this.seg('r', 'region', [['auto', 'Automática'], ['NTSC', 'NTSC 60 Hz'], ['PAL', 'PAL 50 Hz'], ['SECAM', 'SECAM']], o.region || 'auto')) +
      this.field('Tipo de cartucho', `<select data-scope="r" data-key="cart"><option value="auto">Automático (${esc(c.type)})</option>${CART_TYPES.map(t => `<option ${o.cart === t ? 'selected' : ''}>${t}</option>`).join('')}</select>`, 'reinicia o jogo') +
      this.toggle('g', 'randomRam', 'RAM aleatória ao ligar', this.s.randomRam) +
      `<div class="row" style="justify-content:flex-start"><button class="btn" data-act="power">${svg('power')}Desligar e ligar</button></div>
      <h3>Cartucho</h3><dl class="kv"><dt>Nome</dt><dd>${esc(r.name)}</dd><dt>Arquivo</dt><dd>${esc(r.file || '')}</dd><dt>Tamanho</dt><dd>${r.size} bytes</dd>
      <dt>Esquema</dt><dd>${esc(c.type)} · ${esc(c.bankInfo())}</dd><dt>Linhas</dt><dd>${this.sys.tia.frameLines} por quadro (${esc(this.region)})</dd>
      <dt>CRC32</dt><dd>${store.crc32(r.data)}</dd><dt>SHA-1</dt><dd>${esc(r.hash)}</dd></dl>`;
  }
  pane_tools() {
    const s = this.s, o = this.opts;
    const cheats = o.cheats || [];
    return this.field('Velocidade normal', this.seg('g', 'speed', [[0.25, '¼x'], [0.5, '½x'], [1, '1x'], [2, '2x'], [4, '4x']], s.speed)) +
      this.field('Acelerar (segurando)', this.seg('g', 'ffSpeed', [[2, '2x'], [4, '4x'], [8, '8x'], [10, 'Máx']], s.ffSpeed)) +
      this.toggle('g', 'rewind', 'Rebobinar ligado', s.rewind) +
      this.field('Tempo de rebobinar', this.seg('g', 'rewindSecs', [[10, '10 s'], [30, '30 s'], [60, '60 s']], s.rewindSecs)) +
      this.toggle('g', 'autoResume', 'Perguntar para continuar de onde parou', s.autoResume) +
      `<div class="row" style="justify-content:flex-start">
        <button class="btn" data-act="shot">${svg('cam')}Captura de tela</button>
        <button class="btn${this.recorder ? ' danger' : ''}" data-act="rec">${svg('rec')}${this.recorder ? 'Parar gravação' : 'Gravar vídeo'}</button>
        <button class="btn" data-act="step">${svg('step')}Avançar 1 quadro</button></div>
      <h3>Trapaças</h3>
      <p class="note">Congela um endereço da RAM ($80–$FF) num valor. Use a aba Depurar para achar o endereço.</p>
      <div class="cheats">${cheats.length ? cheats.map((c, i) => `<div class="cheat"><span>$${hex2(c.a)} = $${hex2(c.v)}</span><label class="tog" style="min-height:0"><input type="checkbox" data-cheat="${i}" ${c.on ? 'checked' : ''}></label><button class="btn sm" data-cheatdel="${i}">Remover</button></div>`).join('') : '<div class="note">Nenhuma ainda.</div>'}</div>
      <div class="inl"><input id="chA" placeholder="Endereço (hex)" maxlength="4" inputmode="text"><input id="chV" placeholder="Valor (hex)" maxlength="2" inputmode="text"><button class="btn sm" data-act="cheatadd">Adicionar</button></div>`;
  }
  pane_debug() {
    if (!this.sys) return '<div class="empty">Abra um jogo para ver as entranhas.</div>';
    return `<div class="row" style="justify-content:flex-start"><button class="btn sm" data-act="pause">${this.paused ? 'Continuar' : 'Pausar'}</button><button class="btn sm" data-act="step">Próximo quadro</button><button class="btn sm" data-act="stepi">Próxima instrução</button></div>
      <div class="regs" id="dRegs"></div>
      <h3>RAM</h3><div class="ram" id="dRam"></div>
      <div class="inl" id="dRamEd"></div>
      <h3>Código</h3><div class="dis" id="dDis"></div>
      <div class="inl"><input id="bpA" placeholder="Breakpoint (hex)" maxlength="4"><button class="btn sm" data-act="bp">Parar em</button>${this.sys.breakpoints && this.sys.breakpoints.size ? `<button class="btn sm" data-act="bpclear">Limpar (${this.sys.breakpoints.size})</button>` : ''}</div>`;
  }
  updateDebug(full) {
    if (!this.sys || this.tab !== 'debug' || !this.sheetOpen()) return;
    const sys = this.sys, c = sys.cpu, t = sys.tia;
    const regs = $('dRegs'); if (!regs) return;
    const P = c.getP();
    regs.textContent = `PC=$${hex4(c.pc)} A=$${hex2(c.a)} X=$${hex2(c.x)} Y=$${hex2(c.y)} S=$${hex2(c.s)} P=${'NV-BDIZC'.split('').map((f, i) => (P & (0x80 >> i)) ? f : '·').join('')} · linha ${t.y} ciclo ${(t.h / 3) | 0} · ${sys.cart.type} ${sys.cart.bankInfo()}`;
    const ram = $('dRam');
    if (full || !ram.children.length) {
      let h = '';
      for (let r = 0; r < 16; r++) { h += `<span>${hex2(0x80 + r * 8)}</span>`; for (let i = 0; i < 8; i++) h += `<button data-ram="${r * 8 + i}"></button>`; }
      ram.innerHTML = h;
    }
    const frozen = new Set((this.opts.cheats || []).filter(x => x.on).map(x => x.a & 0x7F));
    const btns = ram.querySelectorAll('button');
    for (let i = 0; i < 128; i++) {
      const v = sys.ram[i], b = btns[i];
      const txt = hex2(v);
      if (b.textContent !== txt) b.textContent = txt;
      b.className = (frozen.has(i) ? 'frz' : (v !== this.ramPrev[i] ? 'chg' : ''));
    }
    this.ramPrev.set(sys.ram);
    let pc = c.pc, lines = [];
    for (let i = 0; i < 14; i++) {
      const d = disasm(a => sys.peek(a), pc);
      lines.push(`<span class="${i === 0 ? 'pc' : ''}">${hex4(pc)}  ${d.bytes.padEnd(9)} ${esc(d.text)}</span>`);
      pc = (pc + d.len) & 0xFFFF;
    }
    $('dDis').innerHTML = lines.join('\n');
  }

  onPaneClick(e) {
    const b = e.target.closest('button,[data-play]');
    if (!b) return;
    const d = b.dataset;
    if (d.scope && d.key && b.closest('.seg')) {
      const v = JSON.parse(d.val);
      b.parentElement.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b));
      if (d.scope === 'sw') this.setSwitch(d.key, v); else this.setOpt(d.scope, d.key, v);
      return;
    }
    if (d.play) { this.playHash(d.play); return; }
    if (d.del) {
      if (!b.classList.contains('sure')) { b.classList.add('sure'); b.textContent = 'Remover?'; setTimeout(() => { if (b.isConnected) { b.classList.remove('sure'); b.textContent = '×'; } }, 3000); return; }
      this.removeRom(d.del); return;
    }
    if (d.save) { this.saveSlot(+d.save); return; }
    if (d.load) { this.loadSlot(d.load === 'auto' ? 'auto' : +d.load); return; }
    if (d.slot) { this.s.slot = +d.slot; this.save(); this.renderPane('states'); return; }
    if (d.remap) {
      b.textContent = 'Aperte um botão…';
      this.ctl.capture = i => {
        const m = this.s.padMap;
        for (const k of Object.keys(m)) if (k !== d.remap) m[k] = (m[k] || []).filter(x => x !== i);
        m[d.remap] = [i]; this.save(); this.renderPane('controls');
      };
      return;
    }
    if (d.ram !== undefined) { this.ramSel = +d.ram; this.ramEditor(); return; }
    if (d.cheatdel !== undefined) { this.opts.cheats.splice(+d.cheatdel, 1); this.saveRec(); this.renderPane('tools'); return; }
    switch (d.act) {
      case 'open': this.openFile(); break;
      case 'demo': this.loadDemo(); break;
      case 'export': this.exportState(); break;
      case 'import': $('stateFile').click(); break;
      case 'power': this.start(this.rec, { resume: false }); this.toast('Console reiniciado'); break;
      case 'shot': this.screenshot(); break;
      case 'rec': if (this.recorder) this.stopRecording(); else this.startRecording(); break;
      case 'step': this.frameAdvance(); break;
      case 'stepi': if (!this.paused) this.togglePause(true); this.sys.stepInstruction(); this.updateDebug(); break;
      case 'pause': this.togglePause(); this.renderPane('debug'); break;
      case 'padreset': this.s.padMap = JSON.parse(JSON.stringify(DEFAULT_PAD_MAP)); this.ctl.padMap = this.s.padMap; this.save(); this.renderPane('controls'); break;
      case 'cheatadd': {
        const a = parseInt($('chA').value.replace(/^\$/, ''), 16), v = parseInt($('chV').value.replace(/^\$/, ''), 16);
        if (!(a >= 0x80 && a <= 0xFF) || !(v >= 0 && v <= 255)) { this.toast('Use endereço $80–$FF e valor $00–$FF'); return; }
        (this.opts.cheats || (this.opts.cheats = [])).push({ a, v, on: true }); this.saveRec(); this.renderPane('tools'); break;
      }
      case 'bp': {
        const a = parseInt($('bpA').value.replace(/^\$/, ''), 16);
        if (!(a >= 0 && a <= 0xFFFF)) return;
        (this.sys.breakpoints || (this.sys.breakpoints = new Set())).add(a); this.toast(`Breakpoint em $${hex4(a)}`); this.renderPane('debug'); break;
      }
      case 'bpclear': this.sys.breakpoints = null; this.renderPane('debug'); break;
      case 'ramw': case 'ramf': {
        const v = parseInt($('ramV').value.replace(/^\$/, ''), 16);
        if (!(v >= 0 && v <= 255) || this.ramSel < 0) return;
        if (d.act === 'ramw') { this.sys.ram[this.ramSel] = v; this.toast(`$${hex2(0x80 + this.ramSel)} = $${hex2(v)}`); }
        else { (this.opts.cheats || (this.opts.cheats = [])).push({ a: 0x80 + this.ramSel, v, on: true }); this.saveRec(); this.toast('Congelado'); }
        this.updateDebug(); break;
      }
    }
  }
  ramEditor() {
    const a = this.ramSel;
    $('dRamEd').innerHTML = `<span style="align-self:center">$${hex2(0x80 + a)}</span><input id="ramV" value="${hex2(this.sys.ram[a])}" maxlength="2"><button class="btn sm" data-act="ramw">Escrever</button><button class="btn sm" data-act="ramf">Congelar</button>`;
  }
  onPaneInput(e) {
    const el = e.target, d = el.dataset;
    if (d.cheat !== undefined) { this.opts.cheats[+d.cheat].on = el.checked; this.saveRec(); return; }
    if (!d.key) return;
    if (el.type === 'range' && e.type === 'change') return;
    const v = el.type === 'checkbox' ? el.checked : el.type === 'range' ? parseFloat(el.value) : el.value;
    this.setOpt(d.scope, d.key, v);
  }
  setOpt(scope, key, v) {
    if (scope === 'g') {
      this.s[key] = v; this.save(); this.applyAll();
      if (key === 'aspect' || key === 'crop') { this.win.min = 999; this.win.max = -1; this.layout(); }
      if (key === 'palette') this.palName = '';
      if (key === 'rewind' && !v) this.rw = [];
      if (this.sys && this.paused) this.present();
      if (['showFps', 'muted'].includes(key)) this.renderPane(this.tab);
    } else if (scope === 'r' && this.rec) {
      this.opts[key] = v; this.saveRec();
      if (key === 'cart') { this.start(this.rec, { resume: false }); return; }
      if (key === 'region') { this.region = v === 'auto' ? this.region : v; this.detectFrames = 0; this.palName = ''; this.win.min = 999; this.win.max = -1; this.updateInfo(); this.layout(); }
      if (key === 'ctrl') { this.updateTouchVisibility(); this.updateInfo(); }
    }
  }
  async removeRom(hash) {
    await store.del('roms', hash);
    for (const slot of ['auto', 1, 2, 3, 4, 5, 6]) await store.del('states', `${hash}:${slot}`);
    this.toast('Jogo removido');
    this.refreshRecent(); this.fillLibrary();
  }

  pane_help() {
    return `<h3>Como jogar no celular</h3>
      <p class="note">Abra a ROM, gire o celular e toque em tela cheia. Direcional à esquerda, botão de tiro à direita. Select e Reset ficam nas chavinhas do console. Para tela cheia de verdade no iPhone, use Compartilhar → Adicionar à Tela de Início (quando o app estiver hospedado num site seu).</p>
      <h3>Adventure</h3>
      <p class="note">Select escolhe o jogo (1, 2 ou 3) e Reset começa. A Dificuldade esquerda em A faz os dragões morderem mais rápido; a direita em A faz eles fugirem da espada. Ligue o fósforo em Imagem para os objetos pararem de piscar.</p>
      <h3>Gamepad padrão</h3>
      <div class="keys"><span><kbd>A</kbd> <kbd>B</kbd> <kbd>X</kbd></span><span>Tiro</span><span><kbd>Y</kbd></span><span>Tiro automático</span><span><kbd>Back</kbd> <kbd>Start</kbd></span><span>Select, Reset</span>
      <span><kbd>LB</kbd> <kbd>RB</kbd></span><span>Rebobinar, acelerar (segure)</span><span><kbd>LT</kbd> <kbd>RT</kbd></span><span>Carregar, salvar estado</span><span><kbd>Home</kbd></span><span>Menu</span></div>
      <h3>Compatibilidade</h3>
      <p class="note">CPU 6507 com todos os opcodes e tempo exato por ciclo, TIA com HMOVE, atrasos de registradores e som com o modelo de portas lógicas, RIOT, e os cartuchos 2K, 4K, F8, F6, F4 (com Superchip), FA, F0, EF, E0, E7, FE, 3F, 3E, UA, CV, 0840, SB, DPC (Pitfall II) e Supercharger (AR, com várias cargas).</p>`;
  }

  toast(msg) {
    const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg;
    const o = $('osd'); o.appendChild(t);
    while (o.children.length > 3) o.firstChild.remove();
    setTimeout(() => t.remove(), 2500);
  }

  // ---------- hot reload (artifact republish) ----------
  hotRestore() {
    const hot = window.claude && window.claude.hot;
    if (!hot) return;
    try {
      hot.snapshot && hot.snapshot(() => (this.sys && this.rec && !this.rec.demo ? { hash: this.rec.hash, state: encodeState(this.sys.saveState()) } : {}));
      const go = async data => {
        if (!data || !data.hash) return;
        const r = await store.get('roms', data.hash);
        if (!r) return;
        await this.start(r, { resume: false });
        try { this.sys.loadState(decodeState(data.state)); } catch {}
      };
      if (hot.ready) hot.ready(go); else go(hot.data);
    } catch {}
  }
}

function cleanName(n) {
  return (n || 'Jogo').replace(/\.(a26|bin|rom|zip|2600)$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Jogo';
}
function timeAgo(t) {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'agora há pouco';
  if (s < 3600) return `há ${Math.round(s / 60)} min`;
  if (s < 86400) return `há ${Math.round(s / 3600)} h`;
  const d = Math.round(s / 86400);
  return d === 1 ? 'ontem' : `há ${d} dias`;
}

{
  const boot = () => { try { window.app = new App(); } catch (e) { console.error(e); document.body.insertAdjacentHTML('beforeend', `<p style="position:fixed;bottom:0;left:0;right:0;background:#400;color:#fff;padding:8px;margin:0">Erro ao iniciar: ${esc(e.message)}</p>`); } };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
}
