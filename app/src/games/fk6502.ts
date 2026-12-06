/**
 * The Folklore CPU (`FK6502`) — exact TypeScript port of
 * `dysnomia-game/scripts/arcade/fk6502.gd` (all 151 official NMOS 6502 opcodes,
 * flags, stack, BCD decimal mode, IND page-wrap bug, and `.fkc` cartridge format).
 *
 * Cartridge conventions (`strict = false` default):
 *  - Bare `RTS` with `depth <= 0` ends the cartridge (sprite loaders end with bare RTS).
 *  - `BRK` ends the cartridge.
 *  - Unofficial opcodes halt execution and set `bad = true`.
 * `strict = true` gives plain hardware `BRK` and `RTS`.
 */

export const FK_FB_W = 64;
export const FK_FB_H = 64;
export const FK_FB_BYTES = 512; // (64 / 8) * 64
export const FK_FB_BASE = 0xe000;
export const FK_DEFAULT_COLOR = "#00f2fe";

// Addressing modes (`imp = 0` takes no operand address)
const ACC = 1;
const IMM = 2;
const ZP = 3;
const ZPX = 4;
const ZPY = 5;
const ABS = 6;
const ABX = 7;
const ABY = 8;
const IND = 9;
const IZX = 10;
const IZY = 11;
const REL = 12;

const MODE_NAMES = [
  "imp",
  "acc",
  "imm",
  "zp",
  "zpx",
  "zpy",
  "abs",
  "abx",
  "aby",
  "ind",
  "izx",
  "izy",
  "rel",
] as const;

// Mnemonic IDs (ordered by execution frequency)
const LDA = 0;
const STA = 1;
const BNE = 2;
const DEY = 3;
const DEX = 4;
const BPL = 5;
const CLC = 6;
const ADC = 7;
const JMP = 8;
const JSR = 9;
const RTS = 10;
const LDY = 11;
const LDX = 12;
const CMP = 13;
const BEQ = 14;
const INC = 15;
const EOR = 16;
const ORA = 17;
const AND = 18;
const LSR = 19;
const ASL = 20;
const ROR = 21;
const ROL = 22;
const BCC = 23;
const BCS = 24;
const TAX = 25;
const INX = 26;
const INY = 27;
const SEC = 28;
const SBC = 29;
const STX = 30;
const STY = 31;
const CPX = 32;
const CPY = 33;
const BMI = 34;
const BVC = 35;
const BVS = 36;
const DEC = 37;
const BIT = 38;
const TAY = 39;
const TXA = 40;
const TYA = 41;
const TSX = 42;
const TXS = 43;
const PHA = 44;
const PLA = 45;
const PHP = 46;
const PLP = 47;
const CLD = 48;
const SED = 49;
const CLI = 50;
const SEI = 51;
const CLV = 52;
const NOP = 53;
const RTI = 54;
const BRK = 55;

const MNEMONICS = [
  "LDA", "STA", "BNE", "DEY", "DEX", "BPL", "CLC", "ADC", "JMP", "JSR", "RTS", "LDY", "LDX", "CMP",
  "BEQ", "INC", "EOR", "ORA", "AND", "LSR", "ASL", "ROR", "ROL", "BCC", "BCS", "TAX", "INX", "INY",
  "SEC", "SBC", "STX", "STY", "CPX", "CPY", "BMI", "BVC", "BVS", "DEC", "BIT", "TAY", "TXA", "TYA",
  "TSX", "TXS", "PHA", "PLA", "PHP", "PLP", "CLD", "SED", "CLI", "SEI", "CLV", "NOP", "RTI", "BRK",
] as const;

const DEFS: Readonly<Record<string, string>> = {
  ADC: "69:imm 65:zp 75:zpx 6D:abs 7D:abx 79:aby 61:izx 71:izy",
  AND: "29:imm 25:zp 35:zpx 2D:abs 3D:abx 39:aby 21:izx 31:izy",
  ASL: "0A:acc 06:zp 16:zpx 0E:abs 1E:abx",
  BCC: "90:rel",
  BCS: "B0:rel",
  BEQ: "F0:rel",
  BMI: "30:rel",
  BNE: "D0:rel",
  BPL: "10:rel",
  BVC: "50:rel",
  BVS: "70:rel",
  BIT: "24:zp 2C:abs",
  BRK: "00:imp",
  CLC: "18:imp",
  CLD: "D8:imp",
  CLI: "58:imp",
  CLV: "B8:imp",
  CMP: "C9:imm C5:zp D5:zpx CD:abs DD:abx D9:aby C1:izx D1:izy",
  CPX: "E0:imm E4:zp EC:abs",
  CPY: "C0:imm C4:zp CC:abs",
  DEC: "C6:zp D6:zpx CE:abs DE:abx",
  DEX: "CA:imp",
  DEY: "88:imp",
  EOR: "49:imm 45:zp 55:zpx 4D:abs 5D:abx 59:aby 41:izx 51:izy",
  INC: "E6:zp F6:zpx EE:abs FE:abx",
  INX: "E8:imp",
  INY: "C8:imp",
  JMP: "4C:abs 6C:ind",
  JSR: "20:abs",
  LDA: "A9:imm A5:zp B5:zpx AD:abs BD:abx B9:aby A1:izx B1:izy",
  LDX: "A2:imm A6:zp B6:zpy AE:abs BE:aby",
  LDY: "A0:imm A4:zp B4:zpx AC:abs BC:abx",
  LSR: "4A:acc 46:zp 56:zpx 4E:abs 5E:abx",
  NOP: "EA:imp",
  ORA: "09:imm 05:zp 15:zpx 0D:abs 1D:abx 19:aby 01:izx 11:izy",
  PHA: "48:imp",
  PHP: "08:imp",
  PLA: "68:imp",
  PLP: "28:imp",
  ROL: "2A:acc 26:zp 36:zpx 2E:abs 3E:abx",
  ROR: "6A:acc 66:zp 76:zpx 6E:abs 7E:abx",
  RTI: "40:imp",
  RTS: "60:imp",
  SBC: "E9:imm E5:zp F5:zpx ED:abs FD:abx F9:aby E1:izx F1:izy",
  SEC: "38:imp",
  SED: "F8:imp",
  SEI: "78:imp",
  STA: "85:zp 95:zpx 8D:abs 9D:abx 99:aby 81:izx 91:izy",
  STX: "86:zp 96:zpy 8E:abs",
  STY: "84:zp 94:zpx 8C:abs",
  TAX: "AA:imp",
  TAY: "A8:imp",
  TSX: "BA:imp",
  TXA: "8A:imp",
  TXS: "9A:imp",
  TYA: "98:imp",
};

const MN_TABLE = new Int32Array(256).fill(-1);
const MODE_TABLE = new Int32Array(256);
const POPCOUNT = new Uint8Array(256);
const L8_TABLE = new Uint8Array(256 * 8);

for (const [name, spec] of Object.entries(DEFS)) {
  const id = (MNEMONICS as readonly string[]).indexOf(name);
  for (const part of spec.split(" ")) {
    const [hex, modeName] = part.split(":");
    if (!hex || !modeName) continue;
    const op = Number.parseInt(hex, 16);
    MN_TABLE[op] = id;
    MODE_TABLE[op] = (MODE_NAMES as readonly string[]).indexOf(modeName);
  }
}

for (let b = 0; b < 256; b++) {
  let c = 0;
  for (let k = 0; k < 8; k++) {
    c += (b >> k) & 1;
    L8_TABLE[b * 8 + k] = (b & (1 << (7 - k))) !== 0 ? 255 : 0;
  }
  POPCOUNT[b] = c;
}

export interface ParsedFolkloreCartridge {
  readonly hasHeader: boolean;
  readonly ver: number;
  readonly type: number; // 1 = sprite art, 2 = interactive game
  readonly origin: number;
  readonly entry: number;
  readonly codeLen: number;
  readonly fbBase: number;
  readonly fbFormat: number;
  readonly flags: number;
  readonly code: Uint8Array;
}

export class FK6502 {
  readonly mem = new Uint8Array(0x10000);
  strict = false;
  A = 0;
  X = 0;
  Y = 0;
  SP = 0xfd;
  C = 0;
  Z = 0;
  I = 1;
  D = 0;
  V = 0;
  N = 0;
  PC = 0x0200;
  halted = false;
  bad = false;
  steps = 0;
  depth = 0;

  constructor() {
    this.reset(0x0200);
  }

  static officialOpcodes(): number[] {
    const out: number[] = [];
    for (let op = 0; op < 256; op++) {
      if (MN_TABLE[op]! >= 0) out.push(op);
    }
    return out;
  }

  static isOfficial(op: number): boolean {
    return MN_TABLE[op & 0xff]! >= 0;
  }

  /** Parses `.fkc` bytes: 16-byte FKC header when present, else legacy bare-opcode sprite. */
  static parseCartridge(bytes: Uint8Array): ParsedFolkloreCartridge {
    if (
      bytes.length >= 16 &&
      bytes[0] === 0x46 &&
      bytes[1] === 0x4b &&
      bytes[2] === 0x43
    ) {
      const codeLen = bytes[10]! | (bytes[11]! << 8);
      return {
        hasHeader: true,
        ver: bytes[4]!,
        type: bytes[5]!,
        origin: bytes[6]! | (bytes[7]! << 8),
        entry: bytes[8]! | (bytes[9]! << 8),
        codeLen,
        fbBase: bytes[12]! | (bytes[13]! << 8),
        fbFormat: bytes[14]!,
        flags: bytes[15]!,
        code: bytes.slice(16, Math.min(16 + codeLen, bytes.length)),
      };
    }
    return {
      hasHeader: false,
      ver: 1,
      type: 1,
      origin: 0x0200,
      entry: 0x0200,
      codeLen: bytes.length,
      fbBase: FK_FB_BASE,
      fbFormat: 1,
      flags: 1,
      code: bytes.slice(),
    };
  }

  /** Parse, load, and execute a cartridge to completion (or `maxSteps`). */
  static execute(bytes: Uint8Array, maxSteps: number = 200_000): FK6502 {
    const cpu = new FK6502();
    cpu.loadCartridge(FK6502.parseCartridge(bytes));
    cpu.run(maxSteps);
    return cpu;
  }

  /** Expands 512-byte 1bpp framebuffer into 64×64 L8 pixel bytes (0 / 255). */
  static toL8(fb: Uint8Array): Uint8Array {
    const px = new Uint8Array(fb.length * 8);
    for (let i = 0; i < fb.length; i++) {
      const off = fb[i]! * 8;
      px.set(L8_TABLE.subarray(off, off + 8), i * 8);
    }
    return px;
  }

  reset(pc: number): void {
    this.A = 0;
    this.X = 0;
    this.Y = 0;
    this.SP = 0xfd;
    this.C = 0;
    this.Z = 0;
    this.I = 1;
    this.D = 0;
    this.V = 0;
    this.N = 0;
    this.PC = pc & 0xffff;
    this.halted = false;
    this.steps = 0;
    this.bad = false;
    this.depth = 0;
  }

  getP(): number {
    return (
      (this.N << 7) |
      (this.V << 6) |
      0x20 |
      (this.D << 3) |
      (this.I << 2) |
      (this.Z << 1) |
      this.C
    );
  }

  setP(p: number): void {
    this.N = (p >> 7) & 1;
    this.V = (p >> 6) & 1;
    this.D = (p >> 3) & 1;
    this.I = (p >> 2) & 1;
    this.Z = (p >> 1) & 1;
    this.C = p & 1;
  }

  loadCartridge(cart: ParsedFolkloreCartridge): void {
    this.mem.fill(0);
    const maxCopy = Math.min(cart.code.length, 0x10000 - cart.origin);
    for (let i = 0; i < maxCopy; i++) {
      this.mem[cart.origin + i] = cart.code[i]!;
    }
    this.reset(cart.entry);
  }

  /** Executes one instruction. Returns PC executed from, or -1 if already halted. */
  step(): number {
    if (this.halted) return -1;
    const pc = this.PC;
    this.burst(1);
    return pc;
  }

  /** Runs until halted or `maxSteps` total instructions. */
  run(maxSteps: number = 200_000): number {
    if (this.steps < maxSteps) {
      this.burst(maxSteps - this.steps);
    }
    return this.steps;
  }

  /** Hot execution loop: runs up to `n` more instructions; returns how many ran. */
  burst(n: number): number {
    if (this.halted || n <= 0) return 0;
    const m = this.mem;
    const strict = this.strict;
    let a = this.A;
    let x = this.X;
    let y = this.Y;
    let sp = this.SP;
    let pc = this.PC;
    let c = this.C;
    let z = this.Z;
    let v = this.V;
    let nf = this.N;
    let d = this.D;
    let iFlag = this.I;
    let dep = this.depth;
    let ran = 0;

    while (ran < n) {
      const op = m[pc]!;
      pc = (pc + 1) & 0xffff;
      ran += 1;
      const mn = MN_TABLE[op]!;
      if (mn < 0) {
        this.halted = true;
        this.bad = true;
        break;
      }
      const mode = MODE_TABLE[op]!;
      let addr = 0;
      let b = 0;

      switch (mode) {
        case IMM:
          addr = pc;
          pc = (pc + 1) & 0xffff;
          break;
        case ABS:
          addr = m[pc]! | (m[(pc + 1) & 0xffff]! << 8);
          pc = (pc + 2) & 0xffff;
          break;
        case ZP:
          addr = m[pc]!;
          pc = (pc + 1) & 0xffff;
          break;
        case REL:
          b = m[pc]!;
          pc = (pc + 1) & 0xffff;
          addr = (pc + ((b & 0x80) !== 0 ? b - 256 : b)) & 0xffff;
          break;
        case IZY:
          b = m[pc]!;
          pc = (pc + 1) & 0xffff;
          addr = ((m[b]! | (m[(b + 1) & 0xff]! << 8)) + y) & 0xffff;
          break;
        case ABX:
          addr = ((m[pc]! | (m[(pc + 1) & 0xffff]! << 8)) + x) & 0xffff;
          pc = (pc + 2) & 0xffff;
          break;
        case ZPX:
          addr = (m[pc]! + x) & 0xff;
          pc = (pc + 1) & 0xffff;
          break;
        case ABY:
          addr = ((m[pc]! | (m[(pc + 1) & 0xffff]! << 8)) + y) & 0xffff;
          pc = (pc + 2) & 0xffff;
          break;
        case IND:
          b = m[pc]! | (m[(pc + 1) & 0xffff]! << 8);
          pc = (pc + 2) & 0xffff;
          // Preserve NMOS 6502 page-wrap bug
          addr = m[b]! | (m[(b & 0xff00) | ((b + 1) & 0xff)]! << 8);
          break;
        case IZX:
          b = (m[pc]! + x) & 0xff;
          pc = (pc + 1) & 0xffff;
          addr = m[b]! | (m[(b + 1) & 0xff]! << 8);
          break;
        case ZPY:
          addr = (m[pc]! + y) & 0xff;
          pc = (pc + 1) & 0xffff;
          break;
      }

      let t = 0;
      switch (mn) {
        case LDA:
          a = m[addr]!;
          z = a === 0 ? 1 : 0;
          nf = a >> 7;
          break;
        case STA:
          m[addr] = a;
          break;
        case BNE:
          if (z === 0) pc = addr;
          break;
        case DEY:
          y = (y - 1) & 0xff;
          z = y === 0 ? 1 : 0;
          nf = y >> 7;
          break;
        case DEX:
          x = (x - 1) & 0xff;
          z = x === 0 ? 1 : 0;
          nf = x >> 7;
          break;
        case BPL:
          if (nf === 0) pc = addr;
          break;
        case CLC:
          c = 0;
          break;
        case ADC:
          b = m[addr]!;
          if (d !== 0) {
            t = (a >> 4) * 10 + (a & 15) + (b >> 4) * 10 + (b & 15) + c;
            c = t > 99 ? 1 : 0;
            t %= 100;
            a = ((Math.trunc(t / 10) << 4) | (t % 10)) & 0xff;
          } else {
            t = a + b + c;
            v = (~(a ^ b) & (a ^ t) & 0x80) !== 0 ? 1 : 0;
            c = t > 0xff ? 1 : 0;
            a = t & 0xff;
          }
          z = a === 0 ? 1 : 0;
          nf = a >> 7;
          break;
        case JMP:
          pc = addr;
          break;
        case JSR:
          t = (pc - 1) & 0xffff;
          m[0x100 | sp] = t >> 8;
          sp = (sp - 1) & 0xff;
          m[0x100 | sp] = t & 0xff;
          sp = (sp - 1) & 0xff;
          pc = addr;
          dep += 1;
          break;
        case RTS:
          if (dep <= 0 && !strict) {
            this.halted = true;
            break;
          }
          sp = (sp + 1) & 0xff;
          t = m[0x100 | sp]!;
          sp = (sp + 1) & 0xff;
          t |= m[0x100 | sp]! << 8;
          pc = (t + 1) & 0xffff;
          dep -= 1;
          break;
        case LDY:
          y = m[addr]!;
          z = y === 0 ? 1 : 0;
          nf = y >> 7;
          break;
        case LDX:
          x = m[addr]!;
          z = x === 0 ? 1 : 0;
          nf = x >> 7;
          break;
        case CMP:
          b = m[addr]!;
          t = (a - b) & 0xff;
          c = a >= b ? 1 : 0;
          z = t === 0 ? 1 : 0;
          nf = t >> 7;
          break;
        case BEQ:
          if (z !== 0) pc = addr;
          break;
        case INC:
          t = (m[addr]! + 1) & 0xff;
          m[addr] = t;
          z = t === 0 ? 1 : 0;
          nf = t >> 7;
          break;
        case EOR:
          a = a ^ m[addr]!;
          z = a === 0 ? 1 : 0;
          nf = a >> 7;
          break;
        case ORA:
          a = a | m[addr]!;
          z = a === 0 ? 1 : 0;
          nf = a >> 7;
          break;
        case AND:
          a = a & m[addr]!;
          z = a === 0 ? 1 : 0;
          nf = a >> 7;
          break;
        case LSR:
          b = mode === ACC ? a : m[addr]!;
          c = b & 1;
          t = b >> 1;
          if (mode === ACC) a = t;
          else m[addr] = t;
          z = t === 0 ? 1 : 0;
          nf = 0;
          break;
        case ASL:
          b = mode === ACC ? a : m[addr]!;
          c = (b >> 7) & 1;
          t = (b << 1) & 0xff;
          if (mode === ACC) a = t;
          else m[addr] = t;
          z = t === 0 ? 1 : 0;
          nf = t >> 7;
          break;
        case ROR:
          b = mode === ACC ? a : m[addr]!;
          t = ((b >> 1) | (c << 7)) & 0xff;
          c = b & 1;
          if (mode === ACC) a = t;
          else m[addr] = t;
          z = t === 0 ? 1 : 0;
          nf = t >> 7;
          break;
        case ROL:
          b = mode === ACC ? a : m[addr]!;
          t = ((b << 1) | c) & 0xff;
          c = (b >> 7) & 1;
          if (mode === ACC) a = t;
          else m[addr] = t;
          z = t === 0 ? 1 : 0;
          nf = t >> 7;
          break;
        case BCC:
          if (c === 0) pc = addr;
          break;
        case BCS:
          if (c !== 0) pc = addr;
          break;
        case TAX:
          x = a;
          z = x === 0 ? 1 : 0;
          nf = x >> 7;
          break;
        case INX:
          x = (x + 1) & 0xff;
          z = x === 0 ? 1 : 0;
          nf = x >> 7;
          break;
        case INY:
          y = (y + 1) & 0xff;
          z = y === 0 ? 1 : 0;
          nf = y >> 7;
          break;
        case SEC:
          c = 1;
          break;
        case SBC:
          b = m[addr]!;
          if (d !== 0) {
            t = (a >> 4) * 10 + (a & 15) - ((b >> 4) * 10 + (b & 15)) - (1 - c);
            c = t >= 0 ? 1 : 0;
            if (t < 0) t += 100;
            a = ((Math.trunc(t / 10) << 4) | (t % 10)) & 0xff;
          } else {
            b = b ^ 0xff;
            t = a + b + c;
            v = (~(a ^ b) & (a ^ t) & 0x80) !== 0 ? 1 : 0;
            c = t > 0xff ? 1 : 0;
            a = t & 0xff;
          }
          z = a === 0 ? 1 : 0;
          nf = a >> 7;
          break;
        case STX:
          m[addr] = x;
          break;
        case STY:
          m[addr] = y;
          break;
        case CPX:
          b = m[addr]!;
          t = (x - b) & 0xff;
          c = x >= b ? 1 : 0;
          z = t === 0 ? 1 : 0;
          nf = t >> 7;
          break;
        case CPY:
          b = m[addr]!;
          t = (y - b) & 0xff;
          c = y >= b ? 1 : 0;
          z = t === 0 ? 1 : 0;
          nf = t >> 7;
          break;
        case BMI:
          if (nf !== 0) pc = addr;
          break;
        case BVC:
          if (v === 0) pc = addr;
          break;
        case BVS:
          if (v !== 0) pc = addr;
          break;
        case DEC:
          t = (m[addr]! - 1) & 0xff;
          m[addr] = t;
          z = t === 0 ? 1 : 0;
          nf = t >> 7;
          break;
        case BIT:
          b = m[addr]!;
          z = (a & b) === 0 ? 1 : 0;
          nf = (b >> 7) & 1;
          v = (b >> 6) & 1;
          break;
        case TAY:
          y = a;
          z = y === 0 ? 1 : 0;
          nf = y >> 7;
          break;
        case TXA:
          a = x;
          z = a === 0 ? 1 : 0;
          nf = a >> 7;
          break;
        case TYA:
          a = y;
          z = a === 0 ? 1 : 0;
          nf = a >> 7;
          break;
        case TSX:
          x = sp;
          z = x === 0 ? 1 : 0;
          nf = x >> 7;
          break;
        case TXS:
          sp = x;
          break;
        case PHA:
          m[0x100 | sp] = a;
          sp = (sp - 1) & 0xff;
          break;
        case PLA:
          sp = (sp + 1) & 0xff;
          a = m[0x100 | sp]!;
          z = a === 0 ? 1 : 0;
          nf = a >> 7;
          break;
        case PHP:
          m[0x100 | sp] =
            (nf << 7) | (v << 6) | 0x30 | (d << 3) | (iFlag << 2) | (z << 1) | c;
          sp = (sp - 1) & 0xff;
          break;
        case PLP:
          sp = (sp + 1) & 0xff;
          t = m[0x100 | sp]!;
          nf = (t >> 7) & 1;
          v = (t >> 6) & 1;
          d = (t >> 3) & 1;
          iFlag = (t >> 2) & 1;
          z = (t >> 1) & 1;
          c = t & 1;
          break;
        case CLD:
          d = 0;
          break;
        case SED:
          d = 1;
          break;
        case CLI:
          iFlag = 0;
          break;
        case SEI:
          iFlag = 1;
          break;
        case CLV:
          v = 0;
          break;
        case NOP:
          break;
        case RTI:
          sp = (sp + 1) & 0xff;
          t = m[0x100 | sp]!;
          nf = (t >> 7) & 1;
          v = (t >> 6) & 1;
          d = (t >> 3) & 1;
          iFlag = (t >> 2) & 1;
          z = (t >> 1) & 1;
          c = t & 1;
          sp = (sp + 1) & 0xff;
          t = m[0x100 | sp]!;
          sp = (sp + 1) & 0xff;
          pc = t | (m[0x100 | sp]! << 8);
          break;
        case BRK:
          if (!strict) {
            this.halted = true;
            break;
          }
          t = (pc + 1) & 0xffff;
          m[0x100 | sp] = t >> 8;
          sp = (sp - 1) & 0xff;
          m[0x100 | sp] = t & 0xff;
          sp = (sp - 1) & 0xff;
          m[0x100 | sp] =
            (nf << 7) | (v << 6) | 0x30 | (d << 3) | (iFlag << 2) | (z << 1) | c;
          sp = (sp - 1) & 0xff;
          iFlag = 1;
          pc = m[0xfffe]! | (m[0xffff]! << 8);
          break;
      }

      if (this.halted) break;
    }

    this.A = a;
    this.X = x;
    this.Y = y;
    this.SP = sp;
    this.PC = pc;
    this.C = c;
    this.Z = z;
    this.V = v;
    this.N = nf;
    this.D = d;
    this.I = iFlag;
    this.depth = dep;
    this.steps += ran;
    return ran;
  }

  /** 512-byte 1bpp 64×64 framebuffer copy (row-major, MSB = leftmost pixel). */
  framebuffer(fbBase: number = FK_FB_BASE): Uint8Array {
    return this.mem.slice(fbBase, fbBase + FK_FB_BYTES);
  }

  /** Total lit pixels in the 64×64 framebuffer. */
  litCount(fbBase: number = FK_FB_BASE): number {
    let n = 0;
    for (let i = 0; i < FK_FB_BYTES; i++) {
      n += POPCOUNT[this.mem[(fbBase + i) & 0xffff]!]!;
    }
    return n;
  }

  /** Disassembles one instruction at `addr` (e.g. `"LDA #$80"`). */
  disassemble(addr: number): string {
    const a = addr & 0xffff;
    const op = this.mem[a]!;
    const mn = MN_TABLE[op]!;
    if (mn < 0) return `??? ($${op.toString(16).toUpperCase().padStart(2, "0")})`;
    const mode = MODE_TABLE[op]!;
    const b1 = this.mem[(a + 1) & 0xffff]!;
    const w = b1 | (this.mem[(a + 2) & 0xffff]! << 8);
    const h2 = (n: number) => n.toString(16).toUpperCase().padStart(2, "0");
    const h4 = (n: number) => n.toString(16).toUpperCase().padStart(4, "0");
    let arg = "";
    switch (mode) {
      case IMM:
        arg = `#$${h2(b1)}`;
        break;
      case ZP:
        arg = `$${h2(b1)}`;
        break;
      case ZPX:
        arg = `$${h2(b1)},X`;
        break;
      case ZPY:
        arg = `$${h2(b1)},Y`;
        break;
      case ABS:
        arg = `$${h4(w)}`;
        break;
      case ABX:
        arg = `$${h4(w)},X`;
        break;
      case ABY:
        arg = `$${h4(w)},Y`;
        break;
      case IND:
        arg = `($${h4(w)})`;
        break;
      case IZX:
        arg = `($${h2(b1)},X)`;
        break;
      case IZY:
        arg = `($${h2(b1)}),Y`;
        break;
      case REL:
        arg = `$${h4((a + 2 + ((b1 & 0x80) !== 0 ? b1 - 256 : b1)) & 0xffff)}`;
        break;
      case ACC:
        arg = "A";
        break;
    }
    return `${MNEMONICS[mn]!}${arg === "" ? "" : ` ${arg}`}`;
  }
}
