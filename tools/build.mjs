// Bundles the ES modules into one self-contained index.html (+ PWA files).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import path from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const ORDER = ['src/optable.js', 'src/cpu.js', 'src/tia.js', 'src/riot.js', 'src/cart.js', 'src/atari.js', 'src/palettes.js',
  'src/ui/zip.js', 'src/ui/store.js', 'src/ui/audio.js', 'src/ui/video.js', 'src/ui/input.js', 'src/ui/demo.js', 'src/ui/app.js'];

let js = 'const __m = {};\n';
for (const file of ORDER) {
  let src = readFileSync(path.join(ROOT, file), 'utf8');
  const dir = path.posix.dirname(file);
  const exportsList = [];
  src = src.replace(/^export (async function|function|class|const|let) (\w+)/gm, (m, kw, name) => { exportsList.push(name); return `${kw} ${name}`; });
  src = src.replace(/^import \{([^}]+)\} from '([^']+)';$/gm, (m, names, p) => `const {${names}} = __m['${path.posix.join(dir, p)}'];`);
  src = src.replace(/^import \* as (\w+) from '([^']+)';$/gm, (m, name, p) => `const ${name} = __m['${path.posix.join(dir, p)}'];`);
  if (/^\s*(import|export)\s/m.test(src)) throw new Error('unhandled import/export in ' + file);
  js += `// ---- ${file} ----\n__m['${file}'] = (() => {\n${src}\nreturn { ${exportsList.join(', ')} };\n})();\n`;
}
let html = readFileSync(path.join(ROOT, 'src/ui/index.html'), 'utf8');
if (js.includes('</script')) throw new Error('script terminator inside JS');
html = html.replace('/*JS*/', () => js);
const OUT = 'docs';
mkdirSync(path.join(ROOT, OUT), { recursive: true });
writeFileSync(path.join(ROOT, OUT + '/index.html'), html);

// PWA manifest + service worker
writeFileSync(path.join(ROOT, OUT + '/manifest.webmanifest'), JSON.stringify({
  name: 'Fliperama 2600', short_name: 'Fliperama', start_url: './', scope: './', display: 'fullscreen',
  orientation: 'any', background_color: '#0e0d0c', theme_color: '#0e0d0c',
  icons: [{ src: 'icon-192.png', sizes: '192x192', type: 'image/png' }, { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }],
}, null, 2));
const ver = Date.now().toString(36);
writeFileSync(path.join(ROOT, OUT + '/sw.js'), `const C='fliperama-${ver}';
self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(['./','index.html','manifest.webmanifest','icon-192.png','icon-512.png'])).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==C).map(k=>caches.delete(k)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{if(e.request.method!=='GET')return;e.respondWith(caches.open(C).then(async c=>{const hit=await c.match(e.request);const net=fetch(e.request).then(r=>{if(r&&(r.ok||r.type==='opaque'))c.put(e.request,r.clone());return r}).catch(()=>hit);return hit||net}))});
`);

// icons
function png(w, h, rgba) {
  const crcT = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c; });
  const crc = b => { let c = -1; for (const x of b) c = crcT[(c ^ x) & 0xFF] ^ (c >>> 8); return (c ^ -1) >>> 0; };
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function icon(S) {
  const buf = Buffer.alloc(S * S * 4);
  const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = x / S, v = y / S;
    let c = [20, 18, 16];
    if ((Math.floor(u * 64) & 1) === 0) c = [26, 23, 21];               // ribbed plastic
    if (v > 0.70 && v < 0.84) {                                          // walnut strip
      const g = Math.sin(u * 40 + Math.sin(v * 90) * 1.5) * 0.5 + 0.5;
      c = mix([86, 52, 26], [128, 80, 40], g);
    }
    const d = Math.hypot(u - 0.66, v - 0.42);                            // fire button
    if (d < 0.17) c = mix([255, 150, 110], [232, 70, 29], Math.min(1, d / 0.12));
    if (d < 0.17 && d > 0.155) c = [150, 40, 12];
    const sx = Math.abs(u - 0.3), sy = v;                                // joystick
    if (sx < 0.045 && sy > 0.2 && sy < 0.6) c = mix([210, 204, 194], [120, 114, 106], sx / 0.045);
    if (Math.hypot(u - 0.3, v - 0.2) < 0.075) c = [60, 55, 50];
    if (Math.abs(u - 0.3) < 0.14 && v > 0.58 && v < 0.66) c = [40, 37, 34];
    const i = (y * S + x) * 4;
    buf[i] = c[0]; buf[i + 1] = c[1]; buf[i + 2] = c[2]; buf[i + 3] = 255;
  }
  return png(S, S, buf);
}
writeFileSync(path.join(ROOT, OUT + '/icon-192.png'), icon(192));
writeFileSync(path.join(ROOT, OUT + '/icon-512.png'), icon(512));
console.log('built ' + OUT + '/index.html', (html.length / 1024).toFixed(0), 'KB');
