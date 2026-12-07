// Tiny two-pass 6502 assembler (enough for test carts).
// Syntax: "NAME = expr", "label:", ".org expr", ".byte ...", ".word ...", "MNEM operand", ";" comments.
import { OPTABLE } from '../src/optable.js';

const OPC = {};
OPTABLE.forEach(([m, mode], op) => { const k = m + ' ' + mode; if (!(k in OPC)) OPC[k] = op; });
OPC['NOP imp'] = 0xEA; OPC['SBC imm'] = 0xE9;

export function assemble(src, size = 4096) {
  const lines = src.split(/\r?\n/);
  const sym = {};
  const decided = new Map(); // line index -> mode
  let out, org, pc;
  const evalExpr = (e, pass) => {
    e = e.trim();
    let total = 0, sign = 1, known = true;
    const parts = e.match(/[+-]|[^+-]+/g) || [];
    for (let p of parts) {
      p = p.trim();
      if (p === '+') { sign = 1; continue; }
      if (p === '-') { sign = -1; continue; }
      let lo = false, hi = false;
      if (p[0] === '<') { lo = true; p = p.slice(1); }
      else if (p[0] === '>') { hi = true; p = p.slice(1); }
      let v;
      if (p === '*') v = pc;
      else if (p[0] === '$') v = parseInt(p.slice(1), 16);
      else if (p[0] === '%') v = parseInt(p.slice(1), 2);
      else if (/^\d+$/.test(p)) v = parseInt(p, 10);
      else if (p in sym) v = sym[p];
      else { if (pass === 2) throw new Error('undefined symbol ' + p); known = false; v = 0; }
      if (lo) v &= 0xFF; if (hi) v = (v >> 8) & 0xFF;
      total += sign * v; sign = 1;
    }
    return { v: total, known };
  };
  for (const pass of [1, 2]) {
    out = new Uint8Array(size).fill(0xFF);
    org = 0xF000; pc = org; let orgSet = false;
    const emit = b => { out[(pc - org) & (size - 1)] = b & 0xFF; pc++; };
    lines.forEach((raw, li) => {
      let line = raw.replace(/;.*$/, '').trim();
      if (!line) return;
      let m;
      if ((m = line.match(/^([A-Za-z_][\w.]*):\s*(.*)$/))) { sym[m[1]] = pc; line = m[2].trim(); if (!line) return; }
      if ((m = line.match(/^([A-Za-z_]\w*)\s*=\s*(.+)$/))) { sym[m[1]] = evalExpr(m[2], pass).v; return; }
      if ((m = line.match(/^\.org\s+(.+)$/i))) { pc = evalExpr(m[1], pass).v; if (!orgSet) { org = pc; orgSet = true; } return; }
      if ((m = line.match(/^\.byte\s+(.+)$/i))) { m[1].split(',').forEach(x => emit(evalExpr(x, pass).v)); return; }
      if ((m = line.match(/^\.word\s+(.+)$/i))) { m[1].split(',').forEach(x => { const v = evalExpr(x, pass).v; emit(v); emit(v >> 8); }); return; }
      m = line.match(/^([A-Za-z]{3})\s*(.*)$/);
      if (!m) throw new Error(`line ${li + 1}: cannot parse "${raw}"`);
      const mn = m[1].toUpperCase(), arg = m[2].trim();
      let mode, expr = '';
      if (!arg) mode = OPC[mn + ' imp'] !== undefined ? 'imp' : 'acc';
      else if (/^a$/i.test(arg)) mode = 'acc';
      else if (arg[0] === '#') { mode = 'imm'; expr = arg.slice(1); }
      else if ((m = arg.match(/^\((.+),\s*x\)$/i))) { mode = 'izx'; expr = m[1]; }
      else if ((m = arg.match(/^\((.+)\),\s*y$/i))) { mode = 'izy'; expr = m[1]; }
      else if ((m = arg.match(/^\((.+)\)$/))) { mode = 'ind'; expr = m[1]; }
      else if ((m = arg.match(/^(.+),\s*([xy])$/i))) {
        expr = m[1]; const r = m[2].toLowerCase();
        if (pass === 1) { const e = evalExpr(expr, 1); decided.set(li, e.known && e.v < 256 && OPC[`${mn} zp${r}`] !== undefined ? 'zp' + r : 'ab' + r); }
        mode = decided.get(li);
      } else {
        expr = arg;
        if (OPC[mn + ' rel'] !== undefined) mode = 'rel';
        else {
          if (pass === 1) { const e = evalExpr(expr, 1); decided.set(li, e.known && e.v < 256 && OPC[mn + ' zp'] !== undefined ? 'zp' : 'abs'); }
          mode = decided.get(li);
        }
      }
      const op = OPC[mn + ' ' + mode];
      if (op === undefined) throw new Error(`line ${li + 1}: no ${mn} ${mode}`);
      const here = pc;
      emit(op);
      const val = expr ? evalExpr(expr, pass).v : 0;
      if (['imm', 'zp', 'zpx', 'zpy', 'izx', 'izy'].includes(mode)) emit(val);
      else if (['abs', 'abx', 'aby', 'ind'].includes(mode)) { emit(val); emit(val >> 8); }
      else if (mode === 'rel') {
        const d = val - (here + 2);
        if (pass === 2 && (d < -128 || d > 127)) throw new Error(`line ${li + 1}: branch out of range`);
        emit(d);
      }
    });
  }
  return { bin: out, sym };
}
