// Video: palette conversion, phosphor blending and a WebGL post-process
// (sharp, smooth, CRT, curved CRT, LCD). Falls back to canvas 2D.
const VS = `attribute vec2 p; varying vec2 uv; void main(){ uv = p * 0.5 + 0.5; uv.y = 1.0 - uv.y; gl_Position = vec4(p, 0.0, 1.0); }`;
const FS = `
precision mediump float;
varying vec2 uv;
uniform sampler2D tex;
uniform vec2 texSize;
uniform vec2 outSize;
uniform int mode;      // 0 sharp, 1 smooth, 2 crt, 3 crt curved, 4 lcd
uniform float scan;    // scanline strength 0..1
uniform float mask;    // shadow mask strength 0..1

vec3 sharp(vec2 c) {
  vec2 t = c * texSize;
  vec2 scale = max(outSize / texSize, vec2(1.0));
  vec2 i = floor(t), f = t - i;
  vec2 r = 0.5 - 0.5 / scale;
  vec2 d = f - 0.5;
  f = (d - clamp(d, -r, r)) * scale + 0.5;
  return texture2D(tex, (i + f) / texSize).rgb;
}
vec2 curve(vec2 c) {
  c = c * 2.0 - 1.0;
  vec2 o = abs(c.yx) / vec2(5.5, 4.2);
  c = c + c * o * o;
  return c * 0.5 + 0.5;
}
vec3 crt(vec2 c) {
  vec2 t = c * texSize;
  float ty = t.y;
  float line = floor(ty) + 0.5;
  // horizontal: soft beam (blend of neighbours)
  float dx = 1.0 / texSize.x;
  float yv = line / texSize.y;
  float x = c.x;
  vec3 a = texture2D(tex, vec2(x - dx * 0.5, yv)).rgb;
  vec3 b = texture2D(tex, vec2(x, yv)).rgb;
  vec3 d = texture2D(tex, vec2(x + dx * 0.5, yv)).rgb;
  vec3 col = (a + b * 2.0 + d) * 0.25;
  // glow from neighbouring lines
  vec3 up = texture2D(tex, vec2(x, (line - 1.0) / texSize.y)).rgb;
  vec3 dn = texture2D(tex, vec2(x, (line + 1.0) / texSize.y)).rgb;
  // scanline beam profile, wider for bright pixels
  float dist = ty - line;
  float lum = dot(col, vec3(0.3, 0.6, 0.1));
  float w = mix(0.28, 0.5, lum);
  float beam = exp(-dist * dist / (2.0 * w * w));
  col = col * mix(1.0, beam * 1.45, scan) + (up + dn) * 0.06 * scan;
  // aperture grille
  float m = mod(gl_FragCoord.x, 3.0);
  vec3 g = m < 1.0 ? vec3(1.0, 0.72, 0.72) : m < 2.0 ? vec3(0.72, 1.0, 0.72) : vec3(0.72, 0.72, 1.0);
  col *= mix(vec3(1.0), g * 1.18, mask);
  return col;
}
void main() {
  vec2 c = uv;
  vec3 col;
  if (mode == 3) {
    c = curve(uv);
    if (c.x < 0.0 || c.x > 1.0 || c.y < 0.0 || c.y > 1.0) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
  }
  if (mode == 0) col = sharp(c);
  else if (mode == 1) col = texture2D(tex, c).rgb;
  else if (mode == 4) {
    col = sharp(c);
    vec2 f = fract(c * texSize);
    vec2 px = texSize / outSize;
    float gx = smoothstep(0.0, px.x * 1.6, f.x) * smoothstep(0.0, px.x * 1.6, 1.0 - f.x);
    float gy = smoothstep(0.0, px.y * 1.6, f.y) * smoothstep(0.0, px.y * 1.6, 1.0 - f.y);
    col *= mix(1.0, 0.55 + 0.45 * gx * gy, scan);
  } else col = crt(c);
  if (mode >= 2 && mode <= 3) {
    vec2 v = c * (1.0 - c.yx);
    float vig = pow(v.x * v.y * 15.0, 0.18);
    col *= vig;
  }
  gl_FragColor = vec4(col, 1.0);
}`;

export class Video {
  constructor(canvas) {
    this.canvas = canvas;
    this.w = 160; this.h = 210;
    this.pix = new Uint32Array(160 * 320);
    this.prevOut = new Uint32Array(160 * 320);
    this.prevIn = new Uint32Array(160 * 320);
    this.u8 = new Uint8Array(this.pix.buffer);
    this.mode = 0; this.scan = 0.55; this.mask = 0.35; this.phosphor = 1;
    this.gl = null;
    try {
      const gl = canvas.getContext('webgl', { alpha: false, antialias: false, preserveDrawingBuffer: true, powerPreference: 'low-power' });
      if (gl) this.initGL(gl);
    } catch (e) { this.gl = null; }
    if (!this.gl) { this.ctx2d = canvas.getContext('2d'); this.tmp = document.createElement('canvas'); this.tmp.width = 160; this.tmp.height = 320; this.tctx = this.tmp.getContext('2d'); }
  }

  initGL(gl) {
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('link');
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.uni = {};
    for (const n of ['tex', 'texSize', 'outSize', 'mode', 'scan', 'mask']) this.uni[n] = gl.getUniformLocation(prog, n);
    gl.uniform1i(this.uni.tex, 0);
    this.gl = gl;
  }

  resize(cssW, cssH) {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const w = Math.max(1, Math.round(cssW * dpr)), h = Math.max(1, Math.round(cssH * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    this.canvas.style.width = cssW + 'px'; this.canvas.style.height = cssH + 'px';
    this.draw();
  }

  // fb: Uint8 colour registers (160 per line); y0: first line; h: lines; pal: Uint32 ABGR[256]
  frame(fb, y0, h, pal) {
    const n = 160 * h;
    const pix = this.pix, prevIn = this.prevIn, prevOut = this.prevOut;
    const base = y0 * 160;
    const ph = this.phosphor;
    const maxIdx = fb.length;
    for (let i = 0; i < n; i++) {
      const j = base + i;
      const c = j >= 0 && j < maxIdx ? pal[fb[j]] : 0xFF000000;
      if (ph === 0) pix[i] = c;
      else if (ph === 1) {
        // average with the previous input frame: flicker becomes steady translucency
        const p = prevIn[i];
        pix[i] = c === p ? c : (0xFF000000 | ((((c >>> 1) & 0x7F7F7F) + ((p >>> 1) & 0x7F7F7F)) & 0xFFFFFF));
        prevIn[i] = c;
      } else {
        // CRT persistence: max(current, previous * 0.72)
        const p = prevOut[i];
        const r = Math.max(c & 0xFF, ((p & 0xFF) * 0.72) | 0);
        const g = Math.max((c >> 8) & 0xFF, (((p >> 8) & 0xFF) * 0.72) | 0);
        const b = Math.max((c >> 16) & 0xFF, (((p >> 16) & 0xFF) * 0.72) | 0);
        pix[i] = prevOut[i] = 0xFF000000 | (b << 16) | (g << 8) | r;
      }
    }
    if (ph !== 1) prevIn.set(pix.subarray(0, n));
    this.h = h;
    this.upload();
    this.draw();
  }

  // static noise for the empty TV
  noise(h) {
    const n = 160 * h, pix = this.pix;
    for (let i = 0; i < n; i++) { const v = (Math.random() * 150) | 0; pix[i] = 0xFF000000 | (v << 16) | (v << 8) | v; }
    this.h = h; this.upload(); this.draw();
  }

  upload() {
    const gl = this.gl;
    if (gl) {
      gl.bindTexture(gl.TEXTURE_2D, this.tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 160, this.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.u8.subarray(0, 160 * this.h * 4));
    } else if (this.tctx) {
      const img = new ImageData(new Uint8ClampedArray(this.pix.buffer, 0, 160 * this.h * 4), 160, this.h);
      this.tctx.putImageData(img, 0, 0);
    }
  }

  draw() {
    const gl = this.gl, c = this.canvas;
    if (gl) {
      gl.viewport(0, 0, c.width, c.height);
      gl.uniform2f(this.uni.texSize, 160, this.h);
      gl.uniform2f(this.uni.outSize, c.width, c.height);
      gl.uniform1i(this.uni.mode, this.mode);
      gl.uniform1f(this.uni.scan, this.scan);
      gl.uniform1f(this.uni.mask, this.mode === 2 || this.mode === 3 ? this.mask : 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    } else if (this.ctx2d) {
      this.ctx2d.imageSmoothingEnabled = this.mode === 1;
      this.ctx2d.drawImage(this.tmp, 0, 0, 160, this.h, 0, 0, c.width, c.height);
    }
  }

  // clean picture (no filter) scaled 7x4 per pixel = 1.75 pixel aspect
  snapshot(scaleX = 7, scaleY = 4) {
    const cv = document.createElement('canvas');
    cv.width = 160 * scaleX; cv.height = this.h * scaleY;
    const small = document.createElement('canvas'); small.width = 160; small.height = this.h;
    small.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(this.pix.slice(0, 160 * this.h).buffer), 160, this.h), 0, 0);
    const x = cv.getContext('2d'); x.imageSmoothingEnabled = false;
    x.drawImage(small, 0, 0, cv.width, cv.height);
    return cv;
  }
  thumbnail() { return this.snapshot(1, 1); }
}
