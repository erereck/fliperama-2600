// 6502/6507 opcode table (official + undocumented). Each entry: "MNEMONIC mode".
// Modes: imp acc imm zp zpx zpy abs abx aby ind izx izy rel
export const OPTABLE = [
  'BRK imp','ORA izx','JAM imp','SLO izx','NOP zp','ORA zp','ASL zp','SLO zp','PHP imp','ORA imm','ASL acc','ANC imm','NOP abs','ORA abs','ASL abs','SLO abs',
  'BPL rel','ORA izy','JAM imp','SLO izy','NOP zpx','ORA zpx','ASL zpx','SLO zpx','CLC imp','ORA aby','NOP imp','SLO aby','NOP abx','ORA abx','ASL abx','SLO abx',
  'JSR abs','AND izx','JAM imp','RLA izx','BIT zp','AND zp','ROL zp','RLA zp','PLP imp','AND imm','ROL acc','ANC imm','BIT abs','AND abs','ROL abs','RLA abs',
  'BMI rel','AND izy','JAM imp','RLA izy','NOP zpx','AND zpx','ROL zpx','RLA zpx','SEC imp','AND aby','NOP imp','RLA aby','NOP abx','AND abx','ROL abx','RLA abx',
  'RTI imp','EOR izx','JAM imp','SRE izx','NOP zp','EOR zp','LSR zp','SRE zp','PHA imp','EOR imm','LSR acc','ALR imm','JMP abs','EOR abs','LSR abs','SRE abs',
  'BVC rel','EOR izy','JAM imp','SRE izy','NOP zpx','EOR zpx','LSR zpx','SRE zpx','CLI imp','EOR aby','NOP imp','SRE aby','NOP abx','EOR abx','LSR abx','SRE abx',
  'RTS imp','ADC izx','JAM imp','RRA izx','NOP zp','ADC zp','ROR zp','RRA zp','PLA imp','ADC imm','ROR acc','ARR imm','JMP ind','ADC abs','ROR abs','RRA abs',
  'BVS rel','ADC izy','JAM imp','RRA izy','NOP zpx','ADC zpx','ROR zpx','RRA zpx','SEI imp','ADC aby','NOP imp','RRA aby','NOP abx','ADC abx','ROR abx','RRA abx',
  'NOP imm','STA izx','NOP imm','SAX izx','STY zp','STA zp','STX zp','SAX zp','DEY imp','NOP imm','TXA imp','XAA imm','STY abs','STA abs','STX abs','SAX abs',
  'BCC rel','STA izy','JAM imp','SHA izy','STY zpx','STA zpx','STX zpy','SAX zpy','TYA imp','STA aby','TXS imp','TAS aby','SHY abx','STA abx','SHX aby','SHA aby',
  'LDY imm','LDA izx','LDX imm','LAX izx','LDY zp','LDA zp','LDX zp','LAX zp','TAY imp','LDA imm','TAX imp','LXA imm','LDY abs','LDA abs','LDX abs','LAX abs',
  'BCS rel','LDA izy','JAM imp','LAX izy','LDY zpx','LDA zpx','LDX zpy','LAX zpy','CLV imp','LDA aby','TSX imp','LAS aby','LDY abx','LDA abx','LDX aby','LAX aby',
  'CPY imm','CMP izx','NOP imm','DCP izx','CPY zp','CMP zp','DEC zp','DCP zp','INY imp','CMP imm','DEX imp','SBX imm','CPY abs','CMP abs','DEC abs','DCP abs',
  'BNE rel','CMP izy','JAM imp','DCP izy','NOP zpx','CMP zpx','DEC zpx','DCP zpx','CLD imp','CMP aby','NOP imp','DCP aby','NOP abx','CMP abx','DEC abx','DCP abx',
  'CPX imm','SBC izx','NOP imm','ISC izx','CPX zp','SBC zp','INC zp','ISC zp','INX imp','SBC imm','NOP imp','SBC imm','CPX abs','SBC abs','INC abs','ISC abs',
  'BEQ rel','SBC izy','JAM imp','ISC izy','NOP zpx','SBC zpx','INC zpx','ISC zpx','SED imp','SBC aby','NOP imp','ISC aby','NOP abx','SBC abx','INC abx','ISC abx',
].map(s => s.split(' '));

const OPLEN = { imp: 1, acc: 1, imm: 2, zp: 2, zpx: 2, zpy: 2, abs: 3, abx: 3, aby: 3, ind: 3, izx: 2, izy: 2, rel: 2 };

const hex2 = v => v.toString(16).toUpperCase().padStart(2, '0');
const hex4 = v => v.toString(16).toUpperCase().padStart(4, '0');

// Disassemble one instruction. peek(addr) must not have side effects.
export function disasm(peek, pc) {
  const op = peek(pc);
  const [m, mode] = OPTABLE[op];
  const len = OPLEN[mode];
  const b1 = len > 1 ? peek((pc + 1) & 0xFFFF) : 0;
  const b2 = len > 2 ? peek((pc + 2) & 0xFFFF) : 0;
  const w = b1 | (b2 << 8);
  let arg = '';
  switch (mode) {
    case 'acc': arg = 'A'; break;
    case 'imm': arg = '#$' + hex2(b1); break;
    case 'zp': arg = '$' + hex2(b1); break;
    case 'zpx': arg = '$' + hex2(b1) + ',X'; break;
    case 'zpy': arg = '$' + hex2(b1) + ',Y'; break;
    case 'abs': arg = '$' + hex4(w); break;
    case 'abx': arg = '$' + hex4(w) + ',X'; break;
    case 'aby': arg = '$' + hex4(w) + ',Y'; break;
    case 'ind': arg = '($' + hex4(w) + ')'; break;
    case 'izx': arg = '($' + hex2(b1) + ',X)'; break;
    case 'izy': arg = '($' + hex2(b1) + '),Y'; break;
    case 'rel': arg = '$' + hex4((pc + 2 + ((b1 ^ 0x80) - 0x80)) & 0xFFFF); break;
  }
  const bytes = [op, b1, b2].slice(0, len).map(hex2).join(' ');
  return { len, text: (m + ' ' + arg).trim(), bytes };
}
