/**
 * Deterministic Deep Field fractal parameters — exact port of
 * `dysnomia-game/scripts/deepfield/deep_field.gd` (and the Entropy site's
 * `lib/deep-field.js`).
 *
 * Verified 1:1 against `dysnomia-game/tests/golden/deepfield.json` (942
 * territories, 60 identities, 60 dive points).
 *
 * Projection-agnostic: operates strictly in pure math (IEEE-754 float64 +
 * BigInt), zero rendering or DOM dependencies.
 */

export const MOTZKIN_PRIME = 953467954114363n;
export const SPREAD = 369n; // PulseChain chain id
export const TAU = Math.PI * 2;

export const DEEP_FIELD_STYLES = ["glow", "duo", "bands", "ember"] as const;

export const CUT_MYTHIC = 416911265256012n;
export const CUT_LEGENDARY = 394373502855546n;
export const CUT_EPIC = 321073793475702n;
export const CUT_RARE = 206402677688564n;

const BULB2: readonly [number, number, number] = [-1.0, 0.0, 0.25];
const BULB3: readonly [number, number, number] = [-0.1225611668766536, 0.7448617666197442, 0.0945];

export type DeepFieldTier = "Common" | "Rare" | "Epic" | "Legendary" | "Mythic";
export type DeepFieldFamily = "spiral" | "period-2" | "period-3" | "star";
export type DeepFieldStyle = (typeof DEEP_FIELD_STYLES)[number] | "gilded" | "prism";
export type RgbTuple = readonly [number, number, number];
export type ComplexTuple = readonly [number, number];

export interface DeepFieldParams {
  readonly c: ComplexTuple;
  readonly family: DeepFieldFamily;
  readonly arms: number;
  readonly turn: number;
  readonly depth: number;
  readonly power: number;
  readonly tier: DeepFieldTier;
  readonly style: DeepFieldStyle;
  readonly rotation: number;
  readonly hue: number;
  readonly color: RgbTuple;
  readonly color2: RgbTuple;
  readonly extent: number;
  readonly frame: number;
}

export interface DivePoint {
  readonly z: ComplexTuple;
  readonly mag: number;
  readonly arg: number;
  readonly period: number;
  readonly score?: number;
}

export interface TerritoryLike {
  readonly address: string;
  readonly entropy: string | number | bigint;
}

// --- BigInt & 32-bit hashing (bit-exact with lib/deep-field.js & GDScript) ---

export function imul32(a: number, b: number): number {
  return Math.imul(a >>> 0, b >>> 0) >>> 0;
}

export function parseHexBigInt(hex: string): bigint {
  let s = hex.trim().toLowerCase();
  if (s.startsWith("0x")) {
    s = s.slice(2);
  }
  if (s.length === 0) {
    return 0n;
  }
  return BigInt(`0x${s}`);
}

export function coerceBigInt(value: string | number | bigint): bigint {
  if (typeof value === "bigint") {
    if (value < 0n) {
      throw new RangeError("DeepField expects a non-negative BigInt");
    }
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0 || !Number.isInteger(value)) {
      throw new RangeError(`DeepField expects a non-negative integer, got ${value}`);
    }
    return BigInt(value);
  }
  const s = value.trim();
  if (s.length === 0) {
    return 0n;
  }
  if (s.toLowerCase().startsWith("0x")) {
    return parseHexBigInt(s);
  }
  return BigInt(s);
}

/**
 * FNV-1a over the BigInt's lowercase hex string (no 0x prefix, no leading
 * zeros, "0" for 0n), followed by a Murmur3 fmix32 finalizer.
 */
export function mix(b: bigint, salt: number): number {
  let h = (2166136261 ^ (salt >>> 0)) >>> 0;
  const hex = b.toString(16);
  for (let i = 0; i < hex.length; i++) {
    h = (h ^ hex.charCodeAt(i)) >>> 0;
    h = Math.imul(h, 16777619) >>> 0;
  }
  h = (h ^ (h >>> 15)) >>> 0;
  h = Math.imul(h, 2246822507) >>> 0;
  h = (h ^ (h >>> 13)) >>> 0;
  h = Math.imul(h, 3266489909) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h >>> 0;
}

export function unit(b: bigint, salt: number): number {
  return mix(b, salt) / 4294967296.0;
}

// --- Inputs & helpers --------------------------------------------------------

export function tierOf(n: bigint): DeepFieldTier {
  if (n >= CUT_MYTHIC) return "Mythic";
  if (n >= CUT_LEGENDARY) return "Legendary";
  if (n >= CUT_EPIC) return "Epic";
  if (n >= CUT_RARE) return "Rare";
  return "Common";
}

/** Contract or wallet Aura: uint160(address) % MotzkinPrime as a decimal string. */
export function aura(address: string): string {
  return (parseHexBigInt(address) % MOTZKIN_PRIME).toString();
}

export function colorOf(t: number): RgbTuple {
  return [
    0.55 + 0.45 * Math.cos(TAU * (t + 0.0)),
    0.55 + 0.45 * Math.cos(TAU * (t + 0.33)),
    0.55 + 0.45 * Math.cos(TAU * (t + 0.67)),
  ];
}

export function rgbToUint24(rgb: RgbTuple): number {
  const r = Math.max(0, Math.min(255, Math.round(rgb[0] * 255)));
  const g = Math.max(0, Math.min(255, Math.round(rgb[1] * 255)));
  const b = Math.max(0, Math.min(255, Math.round(rgb[2] * 255)));
  return (r << 16) | (g << 8) | b;
}

export function rgbToHex(rgb: RgbTuple): string {
  return `#${rgbToUint24(rgb).toString(16).padStart(6, "0")}`;
}

function gcd(x: number, y: number): number {
  let a = x;
  let b = y;
  while (b !== 0) {
    const t = b;
    b = a % b;
    a = t;
  }
  return a;
}

function coprimes(q: number): number[] {
  const ps: number[] = [];
  for (let k = 1; k < q; k++) {
    if (gcd(k, q) === 1) {
      ps.push(k);
    }
  }
  return ps;
}

function cpow(x: number, y: number, d: number): ComplexTuple {
  let rx = 1.0;
  let ry = 0.0;
  for (let k = 0; k < d; k++) {
    const t = rx * x - ry * y;
    ry = rx * y + ry * x;
    rx = t;
  }
  return [rx, ry];
}

function multibrotC(d: number, phi: number, rho: number): ComplexTuple {
  const lr = (rho * Math.cos(phi)) / d;
  const li = (rho * Math.sin(phi)) / d;
  const md = Math.pow(Math.sqrt(lr * lr + li * li), 1.0 / (d - 1));
  const ang = Math.atan2(li, lr) / (d - 1);
  const zx = md * Math.cos(ang);
  const zy = md * Math.sin(ang);
  const [zdx, zdy] = cpow(zx, zy, d);
  return [zx - zdx, zy - zdy];
}

function escapeRadius(c: ComplexTuple): number {
  return (1.0 + Math.sqrt(1.0 + 4.0 * Math.sqrt(c[0] * c[0] + c[1] * c[1]))) / 2.0;
}

function csqrt(x: number, y: number): ComplexTuple {
  const r = Math.sqrt(x * x + y * y);
  const u = Math.sqrt((r + x) / 2.0);
  const v = Math.sqrt(Math.max(0.0, (r - x) / 2.0));
  return [u, y < 0.0 ? -v : v];
}

// --- params ------------------------------------------------------------------

/**
 * Deterministic Deep Field parameters for a territory (`entropy`, `qingAddress`)
 * or identity (`aura(wallet)`, `wallet`).
 */
export function params(number: string | number | bigint, address: string): DeepFieldParams {
  const n = coerceBigInt(number);
  const a = parseHexBigInt(address);
  const u = Number((n * SPREAD) % MOTZKIN_PRIME) / Number(MOTZKIN_PRIME);
  const pick = mix(a, 1) % 10;
  const depth = unit(n ^ a, 2);

  let c: ComplexTuple;
  let family: DeepFieldFamily;
  let arms = 0;
  let turn = 0;

  if (pick < 6) {
    family = "spiral";
    arms = 2 + (mix(n, 5) % 8);
    const ps = coprimes(arms);
    turn = ps[mix(a, 6) % ps.length] ?? 1;
    const theta = TAU * (turn / arms + ((u - 0.5) * 0.8) / (arms * arms));
    const shrink = 1.0 - (0.008 + 0.11 * depth * depth) / arms;
    c = [
      (0.5 * Math.cos(theta) - 0.25 * Math.cos(2.0 * theta)) * shrink,
      (0.5 * Math.sin(theta) - 0.25 * Math.sin(2.0 * theta)) * shrink,
    ];
  } else {
    const b = pick < 8 ? BULB2 : BULB3;
    family = pick < 8 ? "period-2" : "period-3";
    const flip = pick < 8 || (mix(a, 7) & 1) !== 0 ? 1.0 : -1.0;
    const rr = b[2] * (0.25 + 0.65 * depth);
    const th = TAU * u;
    c = [b[0] + rr * Math.cos(th), flip * b[1] + rr * Math.sin(th)];
  }

  const rotation = TAU * unit(a, 3);
  const hue = unit(n ^ (a >> 7n), 4);
  const frame = 0.8 + 0.4 * unit(n + a, 11);
  const tier = tierOf(n);

  let power = 2;
  let style: DeepFieldStyle = DEEP_FIELD_STYLES[mix(a, 12) % DEEP_FIELD_STYLES.length] ?? "glow";
  const roll = unit(a ^ n, 13);

  if (tier === "Epic" && roll < 0.5) {
    power = 3;
  }
  if (tier === "Legendary") {
    power = roll < 0.5 ? 3 : 4;
    style = "gilded";
  }
  if (tier === "Mythic") {
    power = 4 + (mix(n, 14) % 3);
    style = "prism";
  }

  if (power > 2) {
    family = "star";
    arms = 2 + (mix(n, 15) % 6);
    const ps2 = coprimes(arms);
    turn = ps2[mix(a, 16) % ps2.length] ?? 1;
    const phi = TAU * (turn / arms + ((u - 0.5) * 0.6) / (arms * arms));
    c = multibrotC(power, phi, 0.993 - 0.05 * depth * depth);
  }

  const extent = (power > 2 ? 1.18 : escapeRadius(c) * 0.92) * frame;

  return {
    c,
    family,
    arms,
    turn,
    depth,
    power,
    tier,
    style,
    rotation,
    hue,
    color: colorOf(hue),
    color2: colorOf(hue + 0.21 + 0.5 * unit(a, 17)),
    extent,
    frame,
  };
}

export function forTerritory(q: TerritoryLike): DeepFieldParams {
  return params(q.entropy, q.address);
}

export function forIdentity(wallet: string): DeepFieldParams {
  return params(aura(wallet), wallet);
}

// --- Endless dive & description ---------------------------------------------

/**
 * Repelling periodic point of the Julia set and its multiplier for a looping
 * dive. Returns `null` for `power > 2`.
 */
export function divePoint(p: DeepFieldParams, address: string): DivePoint | null {
  if (p.power !== 2) {
    return null;
  }
  const a = parseHexBigInt(address);
  const [c0, c1] = p.c;
  let best: (DivePoint & { readonly score: number }) | null = null;

  for (let period = 2; period < 6; period++) {
    const bits = mix(a, 10 + period);
    let zx = 0.3;
    let zy = 0.1;
    for (let it = 0; it < 120; it++) {
      for (let j = period - 1; j >= 0; j--) {
        const [sx, sy] = csqrt(zx - c0, zy - c1);
        if (((bits >>> j) & 1) !== 0) {
          zx = -sx;
          zy = -sy;
        } else {
          zx = sx;
          zy = sy;
        }
      }
    }

    let wx = zx;
    let wy = zy;
    let lr = 1.0;
    let li = 0.0;
    for (let m = 0; m < period; m++) {
      const dr = 2.0 * wx;
      const di = 2.0 * wy;
      const nr = lr * dr - li * di;
      li = lr * di + li * dr;
      lr = nr;
      const nwx = wx * wx - wy * wy + c0;
      wy = 2.0 * wx * wy + c1;
      wx = nwx;
    }

    const ok = Math.hypot(wx - zx, wy - zy) <= 1e-6;
    const mag = Math.hypot(lr, li);
    if (!ok || !(mag > 1.6)) {
      continue;
    }
    const arg = Math.atan2(li, lr);
    const score = Math.abs(Math.log(mag) - Math.log(6.0)) - 0.4 * Math.abs(Math.sin(arg));
    if (best === null || score < best.score) {
      best = { z: [zx, zy], mag, arg, period, score };
    }
  }

  if (best === null) {
    const [s1x, s1y] = csqrt(1.0 - 4.0 * c0, -4.0 * c1);
    const bzx = (1.0 + s1x) / 2.0;
    const bzy = s1y / 2.0;
    return {
      z: [bzx, bzy],
      mag: Math.max(1.6, Math.sqrt(4.0 * bzx * bzx + 4.0 * bzy * bzy)),
      arg: Math.atan2(bzy, bzx),
      period: 1,
    };
  }
  return best;
}

export function describe(
  p: DeepFieldParams,
  numberLabel: string,
  number: string,
  address: string,
): string {
  const [c0, c1] = p.c;
  const sign = c1 >= 0 ? "+" : "-";
  const deg = (p.rotation * 180) / Math.PI;
  return (
    `Julia set of z ↦ z^${p.power} + c, c = ${c0.toFixed(6)} ${sign}${Math.abs(c1).toFixed(6)}i\n` +
    `${numberLabel} ${number} × 369 mod 953,467,954,114,363 and address ${address}\n` +
    `family ${p.family} · style ${p.style} · rarity ${p.tier} · rotation ${deg.toFixed(1)}°`
  );
}

export const DeepField = {
  MOTZKIN_PRIME,
  SPREAD,
  STYLES: DEEP_FIELD_STYLES,
  CUT_MYTHIC,
  CUT_LEGENDARY,
  CUT_EPIC,
  CUT_RARE,
  imul32,
  mix,
  unit,
  tierOf,
  aura,
  colorOf,
  rgbToUint24,
  rgbToHex,
  params,
  forTerritory,
  forIdentity,
  divePoint,
  describe,
} as const;
