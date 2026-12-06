/**
 * Remote peer snapshot jitter buffer & interpolation — exact port of
 * `dysnomia-game/scripts/net/net_interp.gd`.
 *
 * Pure & clock-injected: caller passes `nowMs`, making unit tests completely
 * deterministic.
 */

import { TAU } from "@/world/deepField";
import { VEC3_ZERO, type Vec3 } from "./proto";

export const INTERP_DELAY_MS = 150.0;
export const INTERP_MAX_EXTRAP_MS = 250.0;
export const INTERP_KEEP = 24;
export const INTERP_TELEPORT_M = 25.0;
export const INTERP_STALE_RESYNC = 3;

export interface InterpSample {
  readonly pos: Vec3;
  readonly yaw: number;
  readonly vel: Vec3;
  readonly flags: number;
  readonly anim: number;
}

interface Snapshot {
  readonly t: number; // local ms
  readonly pos: Vec3;
  readonly yaw: number;
  readonly flags: number;
  readonly anim: number;
}

/** Shortest-arc signed angle difference in `[-π, π]` (matches Godot `angle_difference`). */
export function angleDifference(from: number, to: number): number {
  const diff = (to - from) % TAU;
  return ((2.0 * diff) % TAU) - diff;
}

/** Shortest-arc angular interpolation (matches Godot `lerp_angle`). */
export function lerpAngle(from: number, to: number, weight: number): number {
  return from + angleDifference(from, to) * weight;
}

function vec3Dist(a: Vec3, b: Vec3): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function vec3Lerp(a: Vec3, b: Vec3, u: number): Vec3 {
  return {
    x: a.x + (b.x - a.x) * u,
    y: a.y + (b.y - a.y) * u,
    z: a.z + (b.z - a.z) * u,
  };
}

export class NetInterp {
  static readonly DELAY_MS = INTERP_DELAY_MS;
  static readonly MAX_EXTRAP_MS = INTERP_MAX_EXTRAP_MS;
  static readonly KEEP = INTERP_KEEP;
  static readonly TELEPORT_M = INTERP_TELEPORT_M;
  static readonly STALE_RESYNC = INTERP_STALE_RESYNC;

  private snaps: Snapshot[] = [];
  private lastRaw = -1;
  private unwrapped = 0;
  private offset = Number.POSITIVE_INFINITY;
  private offsetAt = 0.0;
  private stale = 0;

  /** Push one wire snapshot (`t16` = sender u16 ms) received at local `nowMs`. */
  push(
    t16: number,
    pos: Vec3,
    yaw: number,
    flags: number,
    anim: number,
    nowMs: number,
  ): void {
    const raw = Math.trunc(t16) & 0xffff;
    if (this.lastRaw < 0) {
      this.unwrapped = raw;
    } else {
      const d = (raw - this.lastRaw) & 0xffff;
      if (d >= 0x8000) {
        this.stale += 1;
        if (this.stale < INTERP_STALE_RESYNC) {
          return; // out-of-order / stale packet: drop
        }
        // Sender u16 clock stalled >= 33 s (more than half a wrap): resync cleanly
        this.snaps = [];
        this.offset = Number.POSITIVE_INFINITY;
        this.unwrapped = raw;
      } else {
        this.unwrapped += d;
      }
    }
    this.stale = 0;
    this.lastRaw = raw;

    const off = nowMs - this.unwrapped;
    if (off < this.offset) {
      this.offset = off;
      this.offsetAt = nowMs;
    } else if (nowMs - this.offsetAt > 1000.0) {
      this.offset += 2.0; // relax 2 ms per second
      this.offsetAt = nowMs;
    }

    const t = this.unwrapped + this.offset;
    const newest = this.snaps[this.snaps.length - 1];
    if (newest !== undefined && vec3Dist(pos, newest.pos) > INTERP_TELEPORT_M) {
      this.snaps = []; // border crossing or respawn: snap instead of sliding
    }

    this.snaps.push({ t, pos, yaw, flags, anim });
    while (this.snaps.length > INTERP_KEEP) {
      this.snaps.shift();
    }
  }

  hasData(): boolean {
    return this.snaps.length > 0;
  }

  clear(): void {
    this.snaps = [];
    this.lastRaw = -1;
    this.unwrapped = 0;
    this.offset = Number.POSITIVE_INFINITY;
    this.offsetAt = 0.0;
    this.stale = 0;
  }

  /** Sample interpolated pose at local time `nowMs` (`null` before first snapshot). */
  sample(nowMs: number): InterpSample | null {
    if (this.snaps.length === 0) {
      return null;
    }
    const rt = nowMs - INTERP_DELAY_MS;
    const first = this.snaps[0]!;
    if (rt <= first.t || this.snaps.length === 1) {
      return {
        pos: first.pos,
        yaw: first.yaw,
        vel: VEC3_ZERO,
        flags: first.flags,
        anim: first.anim,
      };
    }

    for (let i = this.snaps.length - 1; i > 0; i--) {
      const a = this.snaps[i - 1]!;
      const b = this.snaps[i]!;
      if (rt >= a.t) {
        const span = Math.max(1.0, b.t - a.t);
        const spanS = span / 1000.0;
        const vel: Vec3 = {
          x: (b.pos.x - a.pos.x) / spanS,
          y: (b.pos.y - a.pos.y) / spanS,
          z: (b.pos.z - a.pos.z) / spanS,
        };
        const u = (rt - a.t) / span;
        if (u > 1.0) {
          const past = rt - b.t;
          const extra = Math.min(past, INTERP_MAX_EXTRAP_MS) / 1000.0;
          const moving = past <= INTERP_MAX_EXTRAP_MS;
          return {
            pos: {
              x: b.pos.x + vel.x * extra,
              y: b.pos.y + vel.y * extra,
              z: b.pos.z + vel.z * extra,
            },
            yaw: b.yaw,
            vel: moving ? vel : VEC3_ZERO,
            flags: b.flags,
            anim: b.anim,
          };
        }
        return {
          pos: vec3Lerp(a.pos, b.pos, u),
          yaw: lerpAngle(a.yaw, b.yaw, u),
          vel,
          flags: u > 0.5 ? b.flags : a.flags,
          anim: u > 0.5 ? b.anim : a.anim,
        };
      }
    }
    return null;
  }
}
