/**
 * Deterministic Julia Heightfield v4 — exact port of
 * `dysnomia-game/scripts/deepfield/heightfield.gd`.
 *
 * Precision law (AGENTS.md §3.7):
 * Pass 1 arrays (`sv`, `av`, `interiorS`), chamfer `inlandDistance`, and Pass 2
 * heights MUST be stored in `Float32Array` *before* `_smooth(2)`,
 * `_flattenCore()`, and `_easeBorder()` to match Godot's `PackedFloat32Array`
 * rounding and exact pinned fingerprints (`-5627870978467576679n` for Illinois
 * Coin QING at n=33).
 *
 * Projection-agnostic & DOM-free: runs identically in Node/Vitest, main thread,
 * and module Web Workers.
 */

import { DeepField, TAU, type ComplexTuple, type DeepFieldParams } from "./deepField";

export const SIZE_M = 724.0;
export const HALF_M = SIZE_M * 0.5;
export const SAMPLES = 725; // 1 m grid spacing (SIZE_M / (SAMPLES - 1) = 1.0)
export const MAX_ITER = 140;
export const PLATEAU_M = 22.0;
export const CREST_W_M = 3.0;
export const FALLOFF_W_M = 46.0;
export const COAST_W_M = 34.0;
export const CORE_RADIUS_M = 24.0;
export const CORE_BLEND_M = 14.0;
export const PLAIN_IN_M = 120.0;
export const PLAIN_OUT_M = 190.0;
export const EDGE_BLEND_M = 40.0;
export const HEIGHTFIELD_VERSION = 4;
export const PASS1_SHARE = 0.86;

export interface ReliefParams {
  readonly relief: number;
  readonly mesaW: number;
  readonly mesa: number;
  readonly dome: number;
  readonly sharp: number;
  readonly terrace: number;
  readonly crater: number;
  readonly craterDepth: number;
  readonly crest: number;
  readonly canyon: number;
  readonly rays: number;
}

export interface ProbeResult {
  readonly inside: boolean;
  readonly trap: number;
  readonly de: number;
  readonly nu: number;
  readonly iters: number;
  readonly logR: number;
}

export interface SlopeStats {
  readonly p50: number;
  readonly p95: number;
  readonly max: number;
  readonly steepPct: number;
}

export interface SerializedHeightfield {
  readonly version: number;
  readonly address: string;
  readonly n: number;
  readonly coreHeight: number;
  readonly heights: Float32Array;
  readonly inside: Uint8Array;
}

export type ProgressCallback = (progress: number) => void;

// --- Godot-compatible scalar helpers ----------------------------------------

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(from: number, to: number, x: number): number {
  if (from === to) {
    return x >= to ? 1.0 : 0.0;
  }
  const t = clamp((x - from) / (to - from), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

/** Godot's `fposmod(x, y)`: always returns a value with the sign of `y` (for y > 0, in [0, y)). */
export function fposmod(x: number, y: number): number {
  let value = x % y;
  if ((value < 0 && y > 0) || (value > 0 && y < 0)) {
    value += y;
  }
  return value === 0 ? 0 : value;
}

/** C++ `round` (half away from zero) matching GDScript `roundf`. */
function roundHalfAwayFromZero(x: number): number {
  return x >= 0 ? Math.floor(x + 0.5) : Math.ceil(x - 0.5);
}

// --- Pure math functions -----------------------------------------------------

export function sampleSpacing(samples: number): number {
  return SIZE_M / (samples - 1);
}

/** World position `(x, z)` in metres (centred on territory) → complex plane `z`. */
export function worldToZ(p: DeepFieldParams, x: number, zw: number): ComplexTuple {
  const ux = (x / HALF_M) * p.extent;
  const uy = (zw / HALF_M) * p.extent;
  const ca = Math.cos(p.rotation);
  const sa = Math.sin(p.rotation);
  return [ux * ca - uy * sa, ux * sa + uy * ca];
}

/** Escape data at one complex point `(zx, zy)`. */
export function probe(
  p: DeepFieldParams,
  zxIn: number,
  zyIn: number,
  maxIter: number = MAX_ITER,
): ProbeResult {
  const c0 = p.c[0];
  const c1 = p.c[1];
  const d = p.power;
  let zx = zxIn;
  let zy = zyIn;
  let dx = 1.0;
  let dy = 0.0;
  let m = 0.0;
  let trap = 1e9;
  let i = 0;

  while (i < maxIter) {
    let px1 = 1.0;
    let py1 = 0.0;
    for (let e = 1; e < d; e++) {
      const t1 = px1 * zx - py1 * zy;
      py1 = px1 * zy + py1 * zx;
      px1 = t1;
    }
    const ndx = d * (px1 * dx - py1 * dy);
    dy = d * (px1 * dy + py1 * dx);
    dx = ndx;

    const nzx = px1 * zx - py1 * zy + c0;
    zy = px1 * zy + py1 * zx + c1;
    zx = nzx;
    m = zx * zx + zy * zy;
    if (m < trap) {
      trap = m;
    }
    if (m > 1e4) {
      break;
    }
    i += 1;
  }

  if (i >= maxIter) {
    return { inside: true, trap, de: 0.0, nu: maxIter, iters: 0, logR: 0.0 };
  }
  const rr = Math.sqrt(m);
  const logR = Math.log(rr);
  const de = (0.5 * rr * logR) / Math.max(1e-300, Math.sqrt(dx * dx + dy * dy));
  const nu = i + 1 - Math.log(logR) / Math.log(d);
  return { inside: false, trap, de, nu, iters: i + 1, logR };
}

/** Boundary point along `angle` from the origin (bisection on escape; for power > 2 dives). */
export function boundaryPoint(p: DeepFieldParams, angle: number): ComplexTuple {
  let lo = 0.0;
  let hi = p.extent * 1.2;
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  if (probe(p, dx * hi, dy * hi, 96).inside) {
    return [dx * hi, dy * hi];
  }
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) * 0.5;
    if (probe(p, dx * mid, dy * mid, 96).inside) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return [dx * hi, dy * hi];
}

export function reliefParams(p: DeepFieldParams): ReliefParams {
  const relief = 10.0 + 12.0 * p.depth + (p.tier === "Legendary" || p.tier === "Mythic" ? 5.0 : 0.0);
  const mesaW = 18.0 + 60.0 * clamp(p.frame - 0.8, 0.0, 0.4);
  let mesa = 1.0;
  let dome = 0.35;
  let sharp = 1.0;
  const terraceStep = 2.0 + 0.5 * ((p.arms + p.turn) % 4);
  const crater = 0.08 + 0.12 * p.hue;
  let craterDepthFactor = 0.4;
  let crest = 3.0 + 3.0 * (1.0 - p.depth);
  const canyon = 5.0 + 5.0 * p.depth;

  if (p.family.startsWith("period")) {
    mesa = 0.7;
    dome = 0.7;
    sharp = 1.4;
    craterDepthFactor = 0.7;
  } else if (p.family === "star") {
    mesa = 0.55;
    dome = 1.0;
    sharp = 1.8;
    crest += 2.0;
  }

  return {
    relief,
    mesaW,
    mesa,
    dome,
    sharp,
    terrace: terraceStep,
    crater,
    craterDepth: relief * craterDepthFactor,
    crest,
    canyon,
    rays: p.arms >= 3 ? p.arms : 2 * p.power + 1,
  };
}

/** Soft terraces: flat treads, rising over the top `riser` fraction of each step. */
export function terrace(h: number, step: number, riser: number = 0.35): number {
  if (step <= 0.0) {
    return h;
  }
  const k = Math.floor(h / step);
  const f = h / step - k;
  return step * (k + smoothstep(1.0 - riser, 1.0, f));
}

export function interiorRelief(t: number, coastM: number, rp: ReliefParams): number {
  const inland = smoothstep(0.0, COAST_W_M, coastM);
  const mesa = rp.mesa * rp.relief * (1.0 - Math.exp(-coastM / rp.mesaW));
  const dome = rp.dome * rp.relief * Math.pow(clamp(1.0 - t, 0.0, 1.0), rp.sharp) * inland;
  let h = terrace(mesa + dome, rp.terrace);
  const tc = rp.crater;
  if (t < tc) {
    const u = t / tc;
    const oneMinusU2 = 1.0 - u * u;
    h -= rp.craterDepth * oneMinusU2 * oneMinusU2 * inland;
  }
  const rim = (t - tc) / (0.45 * tc);
  return h + rp.relief * 0.15 * Math.exp(-rim * rim) * inland;
}

export function flank(deM: number, rp: ReliefParams): number {
  return PLATEAU_M * Math.exp(-deM / FALLOFF_W_M) + rp.crest * Math.exp(-deM / CREST_W_M);
}

/** External angle (turns × 2π, Böttcher coordinate) of an escaping point after `n` iterations. */
export function externalAngle(
  p: DeepFieldParams,
  zxIn: number,
  zyIn: number,
  n: number,
): number {
  const c0 = p.c[0];
  const c1 = p.c[1];
  const d = p.power;
  let zx = zxIn;
  let zy = zyIn;
  let th = Math.atan2(zy, zx);
  let scale = 1.0;

  for (let k = 0; k < n; k++) {
    let wx = 1.0;
    let wy = 0.0;
    for (let e = 0; e < d; e++) {
      const t1 = wx * zx - wy * zy;
      wy = wx * zy + wy * zx;
      wx = t1;
    }
    const nx = wx + c0;
    const ny = wy + c1;
    th = d * th + Math.atan2(wx * ny - wy * nx, wx * nx + wy * ny);
    scale *= d;
    zx = nx;
    zy = ny;
  }
  return th / scale;
}

export function rayOffsetM(
  angle: number,
  n: number,
  d: number,
  logR: number,
  deM: number,
  rays: number,
): number {
  const a = fposmod(angle * rays + Math.PI, TAU) - Math.PI;
  return ((Math.abs(a) / rays) * Math.pow(d, n) * 2.0 * deM) / Math.max(1e-6, logR);
}

export function exteriorHeight(deM: number, rayM: number, rp: ReliefParams): number {
  let h = flank(deM, rp);
  h = lerp(h, terrace(h, rp.terrace, 0.3), 0.75);
  const w = 4.0 + 0.07 * deM;
  return h - rp.canyon * Math.exp(-(rayM * rayM) / (w * w)) * smoothstep(4.0, 22.0, deM);
}

/** Two-pass Chamfer inland distance transform (metres), stored in Float32Array to match Godot. */
export function inlandDistance(ins: Uint8Array, n: number, spacing: number): Float32Array {
  const count = n * n;
  const d = new Float32Array(count);
  for (let k = 0; k < count; k++) {
    d[k] = ins[k] === 1 ? 1e4 : 0.0;
  }
  const a = spacing;
  const b = spacing * 1.41421356;

  // Forward pass
  for (let r = 0; r < n; r++) {
    const rowOff = r * n;
    for (let c = 0; c < n; c++) {
      const k = rowOff + c;
      let v = d[k]!;
      if (v === 0.0) continue;
      if (c > 0) {
        const cand = d[k - 1]! + a;
        if (cand < v) v = cand;
      }
      if (r > 0) {
        const up = k - n;
        let cand = d[up]! + a;
        if (cand < v) v = cand;
        if (c > 0) {
          cand = d[up - 1]! + b;
          if (cand < v) v = cand;
        }
        if (c < n - 1) {
          cand = d[up + 1]! + b;
          if (cand < v) v = cand;
        }
      }
      d[k] = v;
    }
  }

  // Backward pass
  for (let r = n - 1; r >= 0; r--) {
    const rowOff = r * n;
    for (let c = n - 1; c >= 0; c--) {
      const k = rowOff + c;
      let v = d[k]!;
      if (v === 0.0) continue;
      if (c < n - 1) {
        const cand = d[k + 1]! + a;
        if (cand < v) v = cand;
      }
      if (r < n - 1) {
        const dn = k + n;
        let cand = d[dn]! + a;
        if (cand < v) v = cand;
        if (c < n - 1) {
          cand = d[dn + 1]! + b;
          if (cand < v) v = cand;
        }
        if (c > 0) {
          cand = d[dn - 1]! + b;
          if (cand < v) v = cand;
        }
      }
      d[k] = v;
    }
  }

  return d;
}

export function heightfieldCacheKey(address: string, samples: number = SAMPLES): string {
  return `v${HEIGHTFIELD_VERSION}_${address.trim().toLowerCase()}_${samples}`;
}

// --- JuliaHeightfield class --------------------------------------------------

export class JuliaHeightfield {
  readonly n: number;
  readonly heights: Float32Array;
  readonly inside: Uint8Array;
  readonly coreHeight: number;
  readonly params: DeepFieldParams;
  readonly address: string;

  constructor(init: {
    n: number;
    heights: Float32Array;
    inside: Uint8Array;
    coreHeight: number;
    params: DeepFieldParams;
    address: string;
  }) {
    this.n = init.n;
    this.heights = init.heights;
    this.inside = init.inside;
    this.coreHeight = init.coreHeight;
    this.params = init.params;
    this.address = init.address.toLowerCase();
  }

  /**
   * Computes a territory's JuliaHeightfield v4 deterministically.
   * Default `samples = 725` gives exact 1 m spacing matching `dysnomia-game`.
   */
  static compute(
    p: DeepFieldParams,
    address: string,
    samples: number = SAMPLES,
    onProgress?: ProgressCallback,
  ): JuliaHeightfield {
    const spacing = sampleSpacing(samples);
    const rp = reliefParams(p);
    const count = samples * samples;
    const mpu = HALF_M / p.extent; // metres per complex unit
    const rays = rp.rays;
    const power = p.power;

    // Pass 1: escape pass (Float32Array buffers match Godot's PackedFloat32Array!)
    const ins = new Uint8Array(count);
    const sv = new Float32Array(count);
    const av = new Float32Array(count);
    const interiorSList: number[] = [];

    onProgress?.(0.0);

    const ca = Math.cos(p.rotation);
    const sa = Math.sin(p.rotation);
    const invHalfExt = p.extent / HALF_M;

    for (let row = 0; row < samples; row++) {
      const zw = -HALF_M + row * spacing;
      const uy = zw * invHalfExt;
      const rowOff = row * samples;
      for (let col = 0; col < samples; col++) {
        const x = -HALF_M + col * spacing;
        const ux = x * invHalfExt;
        const zx = ux * ca - uy * sa;
        const zy = ux * sa + uy * ca;
        const pr = probe(p, zx, zy);
        const k = rowOff + col;
        if (pr.inside) {
          ins[k] = 1;
          const s = Math.fround(Math.sqrt(pr.trap));
          sv[k] = s;
          interiorSList.push(s);
        } else {
          const deM = Math.fround(pr.de * mpu);
          sv[k] = deM;
          av[k] = 1e6;
          if (deM > 4.0) {
            const ang = externalAngle(p, zx, zy, pr.iters);
            av[k] = rayOffsetM(ang, pr.iters, power, pr.logR, deM, rays);
          }
        }
      }
      if (onProgress && (row & 15) === 15) {
        onProgress(Math.min(PASS1_SHARE, (PASS1_SHARE * (row + 1)) / samples));
      }
    }

    // 98th percentile of interior sqrt(trap), sorted in Float32Array just like Godot
    let sMax = 1.0;
    if (interiorSList.length > 8) {
      const interiorS = Float32Array.from(interiorSList);
      interiorS.sort();
      const idx = Math.trunc((interiorS.length - 1) * 0.98);
      sMax = Math.max(1e-6, interiorS[idx]!);
    }

    onProgress?.(PASS1_SHARE);
    const coast = inlandDistance(ins, samples, spacing);
    onProgress?.(PASS1_SHARE + 0.05);

    // Pass 2: relief -> stored into Float32Array BEFORE smooth/flatten/ease!
    let hs: Float32Array<ArrayBufferLike> = new Float32Array(count);
    const crest = rp.crest;
    for (let row = 0; row < samples; row++) {
      const zw = -HALF_M + row * spacing;
      const rowOff = row * samples;
      for (let col = 0; col < samples; col++) {
        const x = -HALF_M + col * spacing;
        const k = rowOff + col;
        const plain = smoothstep(PLAIN_IN_M, PLAIN_OUT_M, Math.sqrt(x * x + zw * zw));
        if (ins[k] === 1) {
          const t = clamp(sv[k]! / sMax, 0.0, 1.0);
          const ck = coast[k]!;
          hs[k] =
            PLATEAU_M + crest * Math.exp(-ck / CREST_W_M) + interiorRelief(t, ck, rp) * plain;
        } else {
          const deM = sv[k]!;
          hs[k] = lerp(flank(deM, rp), exteriorHeight(deM, av[k]!, rp), plain);
        }
      }
    }

    onProgress?.(PASS1_SHARE + 0.1);

    // 2 box-blur passes on Float32Array
    hs = smoothPasses(hs, samples, 2);

    // Flatten Core disc (r <= 24 m flat at coreHeight, smooth blend to 38 m)
    const coreHeight = flattenCore(hs, samples);

    // Ease borders to 0 m over outer 40 m
    easeBorder(hs, samples);

    onProgress?.(1.0);

    return new JuliaHeightfield({
      n: samples,
      heights: hs,
      inside: ins,
      coreHeight,
      params: p,
      address,
    });
  }

  static forTerritory(
    q: { readonly address: string; readonly entropy: string | number | bigint },
    samples: number = SAMPLES,
    onProgress?: ProgressCallback,
  ): JuliaHeightfield {
    const p = DeepField.forTerritory(q);
    return JuliaHeightfield.compute(p, q.address, samples, onProgress);
  }

  static fromSerialized(data: SerializedHeightfield, params: DeepFieldParams): JuliaHeightfield {
    return new JuliaHeightfield({
      n: data.n,
      heights: data.heights,
      inside: data.inside,
      coreHeight: data.coreHeight,
      params,
      address: data.address,
    });
  }

  toSerialized(): SerializedHeightfield {
    return {
      version: HEIGHTFIELD_VERSION,
      address: this.address,
      n: this.n,
      coreHeight: this.coreHeight,
      heights: this.heights,
      inside: this.inside,
    };
  }

  /** Bilinear height at world position `(x, z)` in metres. */
  heightAt(x: number, zw: number): number {
    const n = this.n;
    const sp = sampleSpacing(n);
    const fx = clamp((x + HALF_M) / sp, 0.0, n - 1.001);
    const fz = clamp((zw + HALF_M) / sp, 0.0, n - 1.001);
    const x0 = Math.trunc(fx);
    const z0 = Math.trunc(fz);
    const tx = fx - x0;
    const tz = fz - z0;
    const row0 = z0 * n;
    const row1 = row0 + n;
    const h00 = this.heights[row0 + x0]!;
    const h10 = this.heights[row0 + x0 + 1]!;
    const h01 = this.heights[row1 + x0]!;
    const h11 = this.heights[row1 + x0 + 1]!;
    return lerp(lerp(h00, h10, tx), lerp(h01, h11, tx), tz);
  }

  /** Nearest-sample check for whether `(x, z)` lies inside the filled Julia set. */
  isInsideAt(x: number, zw: number): boolean {
    const n = this.n;
    const sp = sampleSpacing(n);
    const col = Math.round(clamp((x + HALF_M) / sp, 0, n - 1));
    const row = Math.round(clamp((zw + HALF_M) / sp, 0, n - 1));
    return this.inside[row * n + col] === 1;
  }

  /**
   * Signed 64-bit FNV-1a fingerprint over rounded millimetre heights.
   * Bit-exact with GDScript `JuliaHeightfield.fingerprint()`.
   */
  fingerprint(): bigint {
    const FNV_OFFSET = 1469598103934665603n;
    const FNV_PRIME = 1099511628211n;
    let h = FNV_OFFSET;
    const hs = this.heights;
    for (let i = 0; i < hs.length; i++) {
      const mm = BigInt(roundHalfAwayFromZero(hs[i]! * 1000.0));
      h = BigInt.asIntN(64, (h ^ mm) * FNV_PRIME);
    }
    return h;
  }

  /** Slope statistics in degrees matching GDScript `slope_stats()`. */
  slopeStats(): SlopeStats {
    const n = this.n;
    const sp = sampleSpacing(n);
    const hs = this.heights;
    const inner = (n - 2) * (n - 2);
    const angles = new Float32Array(inner);
    let idx = 0;
    let steep = 0;
    const radToDeg = 180.0 / Math.PI;
    for (let r = 1; r < n - 1; r++) {
      const rowOff = r * n;
      for (let c = 1; c < n - 1; c++) {
        const gx = (hs[rowOff + c + 1]! - hs[rowOff + c - 1]!) / (2.0 * sp);
        const gz = (hs[rowOff + n + c]! - hs[rowOff - n + c]!) / (2.0 * sp);
        const deg = Math.atan(Math.sqrt(gx * gx + gz * gz)) * radToDeg;
        angles[idx++] = deg;
        if (deg > 40.0) {
          steep++;
        }
      }
    }
    angles.sort();
    return {
      p50: angles[Math.trunc(angles.length / 2)] ?? 0,
      p95: angles[Math.trunc(angles.length * 0.95)] ?? 0,
      max: angles[angles.length - 1] ?? 0,
      steepPct: angles.length > 0 ? (100.0 * steep) / angles.length : 0,
    };
  }
}

// --- Post-processing passes (Float32Array parity) ----------------------------

function smoothPasses(heights: Float32Array, n: number, passes: number): Float32Array {
  let src = heights;
  for (let pass = 0; pass < passes; pass++) {
    const out = new Float32Array(src);
    for (let r = 1; r < n - 1; r++) {
      const rPrev = (r - 1) * n;
      const rCur = r * n;
      const rNext = (r + 1) * n;
      for (let c = 1; c < n - 1; c++) {
        const s =
          src[rPrev + c - 1]! +
          src[rPrev + c]! +
          src[rPrev + c + 1]! +
          src[rCur + c - 1]! +
          src[rCur + c]! +
          src[rCur + c + 1]! +
          src[rNext + c - 1]! +
          src[rNext + c]! +
          src[rNext + c + 1]!;
        out[rCur + c] = s / 9.0;
      }
    }
    src = out;
  }
  return src;
}

function flattenCore(hs: Float32Array, n: number): number {
  const spacing = sampleSpacing(n);
  const ci = Math.trunc((n - 1) / 2);
  const coreHeight = hs[ci * n + ci]!;
  const reach = CORE_RADIUS_M + CORE_BLEND_M;
  const rad = Math.ceil(reach / spacing);
  const rMin = Math.max(0, ci - rad);
  const rMax = Math.min(n, ci + rad + 1);
  const cMin = Math.max(0, ci - rad);
  const cMax = Math.min(n, ci + rad + 1);

  for (let r = rMin; r < rMax; r++) {
    const dy = (r - ci) * spacing;
    const rowOff = r * n;
    for (let c = cMin; c < cMax; c++) {
      const dx = (c - ci) * spacing;
      // Godot Vector2.length() computes float32 hypot
      const d = Math.fround(Math.sqrt(Math.fround(dx * dx + dy * dy)));
      if (d <= CORE_RADIUS_M) {
        hs[rowOff + c] = coreHeight;
      } else if (d < reach) {
        const t = smoothstep(0.0, 1.0, (d - CORE_RADIUS_M) / CORE_BLEND_M);
        hs[rowOff + c] = lerp(coreHeight, hs[rowOff + c]!, t);
      }
    }
  }
  return coreHeight;
}

function easeBorder(hs: Float32Array, n: number): void {
  const spacing = sampleSpacing(n);
  const reach = Math.ceil(EDGE_BLEND_M / spacing);
  for (let r = 0; r < n; r++) {
    const dz = HALF_M - Math.abs(-HALF_M + r * spacing);
    const rowOff = r * n;
    const rowInterior = r > reach && r < n - 1 - reach;
    for (let c = 0; c < n; c++) {
      if (rowInterior && c > reach && c < n - 1 - reach) {
        continue;
      }
      const dx = HALF_M - Math.abs(-HALF_M + c * spacing);
      hs[rowOff + c] = hs[rowOff + c]! * smoothstep(0.0, EDGE_BLEND_M, Math.min(dx, dz));
    }
  }
}
