// Persistence: IndexedDB for ROMs and save states, localStorage for settings.
// Everything degrades to memory if storage is unavailable.
const DB_NAME = 'fliperama2600';
let dbp = null;
const mem = { roms: new Map(), states: new Map() };

function openDB() {
  if (dbp) return dbp;
  dbp = new Promise(resolve => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('roms')) db.createObjectStore('roms', { keyPath: 'hash' });
        if (!db.objectStoreNames.contains('states')) db.createObjectStore('states', { keyPath: 'key' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch { resolve(null); }
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const db = await openDB();
  if (!db) return fn(null, mem[store]);
  return new Promise((resolve) => {
    try {
      const t = db.transaction(store, mode);
      const s = t.objectStore(store);
      const r = fn(s, null);
      if (r && 'onsuccess' in r) { r.onsuccess = () => resolve(r.result); r.onerror = () => resolve(null); }
      else t.oncomplete = () => resolve(r);
      t.onerror = () => resolve(null);
    } catch { resolve(fn(null, mem[store])); }
  });
}
export const put = (store, val) => tx(store, 'readwrite', (s, m) => s ? s.put(val) : (m.set(val.hash || val.key, val), true));
export const get = (store, key) => tx(store, 'readonly', (s, m) => s ? s.get(key) : m.get(key));
export const del = (store, key) => tx(store, 'readwrite', (s, m) => s ? s.delete(key) : m.delete(key));
export const all = (store) => tx(store, 'readonly', (s, m) => s ? s.getAll() : [...m.values()]);

export async function persistent() {
  try { if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist(); } catch {}
  return false;
}

const SKEY = 'fliperama2600.settings';
export function loadSettings(defaults) {
  try { const s = JSON.parse(localStorage.getItem(SKEY) || '{}'); return { ...defaults, ...s }; } catch { return { ...defaults }; }
}
export function saveSettings(s) { try { localStorage.setItem(SKEY, JSON.stringify(s)); } catch {} }

// hashes
const CRC_T = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c; });
export function crc32(u8) { let c = -1; for (let i = 0; i < u8.length; i++) c = CRC_T[(c ^ u8[i]) & 0xFF] ^ (c >>> 8); return ((c ^ -1) >>> 0).toString(16).padStart(8, '0'); }
export async function sha1(u8) {
  try {
    const h = await crypto.subtle.digest('SHA-1', u8);
    return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
  } catch { return 'crc' + crc32(u8); }
}
