// Minimal ZIP reader: returns the first ROM-looking entry (uses DecompressionStream)
const ROM_EXT = /\.(a26|bin|rom|2600)$/i;

export function isZip(u8) { return u8.length > 4 && u8[0] === 0x50 && u8[1] === 0x4B && u8[2] === 0x03 && u8[3] === 0x04; }

export async function unzipRom(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054B50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('ZIP inválido');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014B50) break;
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const usize = dv.getUint32(p + 24, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nlen));
    entries.push({ name, method, csize, usize, local });
    p += 46 + nlen + xlen + clen;
  }
  const files = entries.filter(e => !e.name.endsWith('/'));
  const pick = files.find(e => ROM_EXT.test(e.name)) || files.find(e => e.usize >= 2048 && e.usize <= 524288) || files[0];
  if (!pick) throw new Error('ZIP vazio');
  const lp = pick.local;
  const start = lp + 30 + dv.getUint16(lp + 26, true) + dv.getUint16(lp + 28, true);
  const data = u8.subarray(start, start + pick.csize);
  let out;
  if (pick.method === 0) out = data.slice();
  else if (pick.method === 8) {
    if (typeof DecompressionStream === 'undefined') throw new Error('Este navegador não abre ZIP; extraia a ROM primeiro');
    const ds = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    out = new Uint8Array(await new Response(ds).arrayBuffer());
  } else throw new Error('Compressão de ZIP não suportada');
  return { name: pick.name.split('/').pop(), data: out };
}
