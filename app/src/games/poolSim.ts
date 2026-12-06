/**
 * Deterministic 8-Ball Pool Physics Engine (`PoolSim`) — exact bit-for-bit port
 * of `dysnomia-game/scripts/games/pool_sim.gd`.
 *
 * Pure integer maths (`bigint` / 64-bit signed ints): zero floats touch the
 * simulation state so every 2D web client and 3D Godot client replays any shot
 * `[dx, dy, power]` to the exact same micrometre position and SHA-256 digest.
 *
 * Units:
 *  - Position: micrometres (µm), table x ∈ [0, 2_540_000], y ∈ [0, 1_270_000].
 *  - Velocity: micrometres per tick (µm/tick), tick = 1/480 s.
 *  - Ball 0 = cue ball, 1–7 = solids, 8 = eight ball, 9–15 = stripes.
 */

import { sha256 } from "viem";

export const POOL_W = 2_540_000n;
export const POOL_H = 1_270_000n;
export const POOL_R = 28_600n;
export const POOL_TICK_HZ = 480;
export const POOL_MAX_TICKS = 480 * 25; // 12_000
export const POOL_DECEL = 2n;
export const POOL_VMAX = 10_400n;
export const POOL_BALL_REST = 95n;
export const POOL_RAIL_REST = 75n;
export const POOL_CORNER_CAPTURE = 62_000n;
export const POOL_SIDE_CAPTURE = 46_000n;

export const POOL_RACK: ReadonlyArray<readonly number[]> = [
  [1],
  [9, 2],
  [10, 8, 3],
  [11, 7, 14, 4],
  [5, 13, 15, 6, 12],
];

export interface PoolPocket {
  readonly x: bigint;
  readonly y: bigint;
  readonly capture: bigint;
}

export const POOL_POCKETS: readonly PoolPocket[] = Object.freeze([
  { x: 0n, y: 0n, capture: POOL_CORNER_CAPTURE },
  { x: POOL_W / 2n, y: 0n, capture: POOL_SIDE_CAPTURE },
  { x: POOL_W, y: 0n, capture: POOL_CORNER_CAPTURE },
  { x: 0n, y: POOL_H, capture: POOL_CORNER_CAPTURE },
  { x: POOL_W / 2n, y: POOL_H, capture: POOL_SIDE_CAPTURE },
  { x: POOL_W, y: POOL_H, capture: POOL_CORNER_CAPTURE },
]);

export interface PoolShotResult {
  readonly firstContact: number;
  readonly pocketed: number[];
  readonly ticks: number;
  readonly frames?: BigInt64Array[];
}

export interface PoolPreviewResult {
  readonly cuePath: ReadonlyArray<{ readonly x: number; readonly y: number }>;
  readonly hitBall: number;
  readonly hitBallPath: ReadonlyArray<{ readonly x: number; readonly y: number }>;
}

const utf8Encoder = new TextEncoder();

/** Exact integer floor square root matching `PoolSim.isqrt(n)` (`pool_sim.gd:36`). */
export function isqrt(n: bigint): bigint {
  if (n <= 0n) return 0n;
  // Seed from IEEE-754 sqrt for fast convergence when within safe integer range,
  // or bit-length half-shift for arbitrarily large BigInts.
  let r: bigint;
  if (n <= 9_007_199_254_740_991n) {
    r = BigInt(Math.floor(Math.sqrt(Number(n))));
  } else {
    const bits = n.toString(2).length;
    r = 1n << BigInt((bits + 1) >> 1);
    while (true) {
      const next = (r + n / r) >> 1n;
      if (next >= r) break;
      r = next;
    }
  }
  while (r * r > n) {
    r -= 1n;
  }
  while ((r + 1n) * (r + 1n) <= n) {
    r += 1n;
  }
  return r;
}

function clampBig(v: bigint, lo: bigint, hi: bigint): bigint {
  return v < lo ? lo : v > hi ? hi : v;
}

export function sha256HexLower(text: string): string {
  const hex = sha256(utf8Encoder.encode(text));
  return hex.startsWith("0x") ? hex.slice(2).toLowerCase() : hex.toLowerCase();
}

export class PoolSim {
  readonly px = new BigInt64Array(16);
  readonly py = new BigInt64Array(16);
  readonly vx = new BigInt64Array(16);
  readonly vy = new BigInt64Array(16);
  readonly down = new Uint8Array(16); // 1 = pocketed

  constructor() {
    this.rack();
  }

  /** Opening position: cue ball on head spot, 15-ball triangle on foot spot. */
  rack(): void {
    for (let i = 0; i < 16; i++) {
      this.vx[i] = 0n;
      this.vy[i] = 0n;
      this.down[i] = 0;
    }
    this.px[0] = POOL_W / 4n;
    this.py[0] = POOL_H / 2n;
    const step = 2n * POOL_R + 20n;
    const rowDx = isqrt((3n * step * step) / 4n);
    for (let k = 0; k < POOL_RACK.length; k++) {
      const row = POOL_RACK[k]!;
      for (let j = 0; j < row.length; j++) {
        const b = row[j]!;
        this.px[b] = (POOL_W * 3n) / 4n + BigInt(k) * rowDx;
        this.py[b] = POOL_H / 2n + (BigInt(2 * j - k) * step) / 2n;
      }
    }
  }

  onTable(b: number): boolean {
    return this.down[b] === 0;
  }

  /** Returns the cue ball to the head spot (shifted left toward head rail if occupied). */
  spotCue(): void {
    this.down[0] = 0;
    this.vx[0] = 0n;
    this.vy[0] = 0n;
    let x = POOL_W / 4n;
    while (x > POOL_R && this.occupied(x, POOL_H / 2n)) {
      x -= POOL_R;
    }
    this.px[0] = x;
    this.py[0] = POOL_H / 2n;
  }

  private occupied(x: bigint, y: bigint): boolean {
    const minDist2 = 4n * POOL_R * POOL_R;
    for (let b = 1; b < 16; b++) {
      if (this.down[b] === 0) {
        const dx = this.px[b]! - x;
        const dy = this.py[b]! - y;
        if (dx * dx + dy * dy < minDist2) {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Strikes the cue ball along `(dx, dy)` with power `1..1000` and advances the
   * integer simulation until rest or `maxTicks`.
   */
  shoot(
    dxIn: number | bigint,
    dyIn: number | bigint,
    powerIn: number | bigint,
    frameEvery: number = 0,
    maxTicks: number = POOL_MAX_TICKS,
    stopAfterContact: number = -1,
  ): PoolShotResult {
    const dx = typeof dxIn === "bigint" ? dxIn : BigInt(Math.trunc(dxIn));
    const dy = typeof dyIn === "bigint" ? dyIn : BigInt(Math.trunc(dyIn));
    const power = clampBig(
      typeof powerIn === "bigint" ? powerIn : BigInt(Math.trunc(powerIn)),
      1n,
      1000n,
    );
    const mag = isqrt(dx * dx + dy * dy);
    const pocketed: number[] = [];
    let firstContact = -1;
    const frames: BigInt64Array[] = [];

    if (mag === 0n || this.down[0] === 1) {
      return { firstContact: -1, pocketed, ticks: 0 };
    }

    const speed = (POOL_VMAX * power) / 1000n;
    this.vx[0] = (dx * speed) / mag;
    this.vy[0] = (dy * speed) / mag;

    const minDist2 = 4n * POOL_R * POOL_R;
    const twoR = 2n * POOL_R;
    const maxX = POOL_W - POOL_R;
    const maxY = POOL_H - POOL_R;

    let t = 0;
    let contactT = -1;

    while (t < maxTicks) {
      t += 1;
      if (contactT >= 0 && stopAfterContact >= 0 && t - contactT > stopAfterContact) {
        break;
      }

      let moving = false;
      for (let i = 0; i < 16; i++) {
        if (this.down[i] === 0 && (this.vx[i] !== 0n || this.vy[i] !== 0n)) {
          moving = true;
          this.px[i] = this.px[i]! + this.vx[i]!;
          this.py[i] = this.py[i]! + this.vy[i]!;
        }
      }
      if (!moving) {
        break;
      }

      // Pockets first, so a ball entering the jaws drops cleanly instead of bouncing.
      for (let i = 0; i < 16; i++) {
        if (this.down[i] === 1 || (this.vx[i] === 0n && this.vy[i] === 0n)) {
          continue;
        }
        const bx = this.px[i]!;
        const by = this.py[i]!;
        for (let p = 0; p < 6; p++) {
          const q = POOL_POCKETS[p]!;
          const ex = bx - q.x;
          const ey = by - q.y;
          if (ex * ex + ey * ey < q.capture * q.capture) {
            this.down[i] = 1;
            this.vx[i] = 0n;
            this.vy[i] = 0n;
            pocketed.push(i);
            break;
          }
        }
      }

      // Cushions
      for (let i = 0; i < 16; i++) {
        if (this.down[i] === 1) continue;
        if (this.px[i]! < POOL_R && this.vx[i]! < 0n) {
          this.px[i] = twoR - this.px[i]!;
          this.vx[i] = (-this.vx[i]! * POOL_RAIL_REST) / 100n;
        } else if (this.px[i]! > maxX && this.vx[i]! > 0n) {
          this.px[i] = 2n * maxX - this.px[i]!;
          this.vx[i] = (-this.vx[i]! * POOL_RAIL_REST) / 100n;
        }
        if (this.py[i]! < POOL_R && this.vy[i]! < 0n) {
          this.py[i] = twoR - this.py[i]!;
          this.vy[i] = (-this.vy[i]! * POOL_RAIL_REST) / 100n;
        } else if (this.py[i]! > maxY && this.vy[i]! > 0n) {
          this.py[i] = 2n * maxY - this.py[i]!;
          this.vy[i] = (-this.vy[i]! * POOL_RAIL_REST) / 100n;
        }
      }

      // Ball-on-ball collisions (equal mass impulse along line of centres)
      for (let i = 0; i < 16; i++) {
        if (this.down[i] === 1) continue;
        for (let j = i + 1; j < 16; j++) {
          if (this.down[j] === 1) continue;
          if (
            this.vx[i] === 0n &&
            this.vy[i] === 0n &&
            this.vx[j] === 0n &&
            this.vy[j] === 0n
          ) {
            continue;
          }
          let nx = this.px[j]! - this.px[i]!;
          const ny = this.py[j]! - this.py[i]!;
          let d2 = nx * nx + ny * ny;
          if (d2 >= minDist2) continue;
          if (d2 === 0n) {
            nx = 1n;
            d2 = 1n;
          }
          const rel = (this.vx[i]! - this.vx[j]!) * nx + (this.vy[i]! - this.vy[j]!) * ny;
          if (rel > 0n) {
            const k = (rel * POOL_BALL_REST) / 100n;
            const dvx = (nx * k) / d2;
            const dvy = (ny * k) / d2;
            this.vx[i] = this.vx[i]! - dvx;
            this.vy[i] = this.vy[i]! - dvy;
            this.vx[j] = this.vx[j]! + dvx;
            this.vy[j] = this.vy[j]! + dvy;
            if (firstContact === -1 && (i === 0 || j === 0)) {
              firstContact = i === 0 ? j : i;
              contactT = t;
            }
          }
          const d = isqrt(d2);
          const denom = d > 1n ? d : 1n;
          const push = (twoR - d) / 2n + 1n;
          const ox = (nx * push) / denom;
          const oy = (ny * push) / denom;
          this.px[i] = this.px[i]! - ox;
          this.py[i] = this.py[i]! - oy;
          this.px[j] = this.px[j]! + ox;
          this.py[j] = this.py[j]! + oy;
        }
      }

      // Cloth friction
      for (let i = 0; i < 16; i++) {
        const bvx = this.vx[i]!;
        const bvy = this.vy[i]!;
        if (bvx === 0n && bvy === 0n) continue;
        const s = isqrt(bvx * bvx + bvy * bvy);
        if (s <= POOL_DECEL) {
          this.vx[i] = 0n;
          this.vy[i] = 0n;
        } else {
          this.vx[i] = (bvx * (s - POOL_DECEL)) / s;
          this.vy[i] = (bvy * (s - POOL_DECEL)) / s;
        }
      }

      if (frameEvery > 0 && t % frameEvery === 0) {
        frames.push(this.snapshot());
      }
    }

    for (let i = 0; i < 16; i++) {
      this.vx[i] = 0n;
      this.vy[i] = 0n;
    }

    if (frameEvery > 0) {
      frames.push(this.snapshot());
      return { firstContact, pocketed, ticks: t, frames };
    }
    return { firstContact, pocketed, ticks: t };
  }

  /** `[x0, y0, down0, x1, y1, down1, ...]` (length 48). */
  snapshot(): BigInt64Array {
    const s = new BigInt64Array(48);
    for (let i = 0; i < 16; i++) {
      s[i * 3] = this.px[i]!;
      s[i * 3 + 1] = this.py[i]!;
      s[i * 3 + 2] = BigInt(this.down[i]!);
    }
    return s;
  }

  applySnapshot(s: BigInt64Array): void {
    for (let i = 0; i < 16; i++) {
      this.px[i] = s[i * 3] ?? 0n;
      this.py[i] = s[i * 3 + 1] ?? 0n;
      this.down[i] = Number(s[i * 3 + 2] ?? 0n) & 1;
      this.vx[i] = 0n;
      this.vy[i] = 0n;
    }
  }

  clone(): PoolSim {
    const copy = new PoolSim();
    copy.applySnapshot(this.snapshot());
    return copy;
  }

  /**
   * Exact parity with `PoolSim.digest()`:
   * `snapshot().to_byte_array().hex_encode().sha256_text()` (little-endian int64s).
   */
  digest(): string {
    const snap = this.snapshot();
    const buf = new ArrayBuffer(snap.length * 8);
    const view = new DataView(buf);
    for (let i = 0; i < snap.length; i++) {
      view.setBigInt64(i * 8, snap[i]!, true);
    }
    const bytes = new Uint8Array(buf);
    let hexStr = "";
    for (let i = 0; i < bytes.length; i++) {
      hexStr += bytes[i]!.toString(16).padStart(2, "0");
    }
    return sha256HexLower(hexStr);
  }

  /** Non-mutating ghost aim preview matching Godot's short-horizon preview. */
  preview(dx: number, dy: number, power: number): PoolPreviewResult {
    const ghost = this.clone();
    const cuePath: Array<{ readonly x: number; readonly y: number }> = [
      { x: Number(ghost.px[0]!), y: Number(ghost.py[0]!) },
    ];
    const r = ghost.shoot(dx, dy, power, 12, 900, 72);
    const frames = r.frames ?? [];
    for (const f of frames) {
      if (f[2] === 0n) {
        cuePath.push({ x: Number(f[0]!), y: Number(f[1]!) });
      }
    }
    const hitBall = r.firstContact;
    const hitBallPath: Array<{ readonly x: number; readonly y: number }> = [];
    if (hitBall >= 1 && hitBall <= 15) {
      hitBallPath.push({ x: Number(this.px[hitBall]!), y: Number(this.py[hitBall]!) });
      for (const f of frames) {
        const bx = Number(f[hitBall * 3]!);
        const by = Number(f[hitBall * 3 + 1]!);
        const prev = hitBallPath[hitBallPath.length - 1]!;
        if (Math.abs(bx - prev.x) > 500 || Math.abs(by - prev.y) > 500) {
          hitBallPath.push({ x: bx, y: by });
        }
      }
    }
    return { cuePath, hitBall, hitBallPath };
  }
}

/** Exact Godot `str(Array(sim.snapshot()))` formatting (`"[635000, 635000, 0, ...]"`). */
export function formatPoolSnapshotGodot(snap: BigInt64Array): string {
  const parts: string[] = [];
  for (let i = 0; i < snap.length; i++) {
    parts.push(snap[i]!.toString(10));
  }
  return `[${parts.join(", ")}]`;
}
