/**
 * Pure Bump & Stumble Physics Maths — exact port of
 * `dysnomia-game/scripts/world/physics/bump_math.gd` & `scripts/net/net_bump.gd`.
 *
 * Projection-agnostic (AGENTS.md §3.9): operates strictly in Godot world metres
 * `(x, y, z)`. Note the deliberate wire-direction convention in `bump_math.gd`:
 *   - `bumpDirFromYaw(yaw) = (-sin(yaw), 0, -cos(yaw))`  (`0` = North `-Z`)
 *   - `bumpYawFromDir(dx, dz) = atan2(-dx, -dz)`
 * This matches 3D Godot's `BumpMath.yaw_of` / `BumpMath.dir_of` so bumps
 * exchanged between 2D web and 3D Godot players push in the exact same world direction!
 */

import {
  BUMP_CLIENT_COOLDOWN_S,
  BUMP_FALL,
  BUMP_NONE,
  BUMP_NUDGE,
  BUMP_STUMBLE,
  type Vec3,
} from "./proto";
import { clamp } from "@/world/heightfield";

export const BUMP_FEATURE = "bump";
export const BUMP_MAX_DIST = 3.5; // m between server's last known positions
export const BUMP_TARGET_COOLDOWN_S = 1.5; // a player is bumped at most this often
export const BUMP_NUDGE_SPEED = 1.0; // m/s closing speed for NUDGE
export const BUMP_STUMBLE_SPEED = 7.0; // m/s closing speed for STUMBLE
export const BUMP_FALL_SPEED = 9.5; // m/s closing speed for FALL (NPCs only; players cap at STUMBLE)
export const BUMP_PERSON_KG = 80.0;
export const BUMP_STAGGER_MAX_S = 0.6;
export const BUMP_CHAR_RADIUS = 0.42;
export const BUMP_CHAR_HEIGHT = 1.8;

export interface BumpXZ {
  readonly x: number;
  readonly z: number;
}

/** Horizontal unit normal from `from` → `to`; falls back to `fallback`, or `+X`. */
export function flatNormal(
  from: { readonly x: number; readonly z: number },
  to: { readonly x: number; readonly z: number },
  fallback: { readonly x: number; readonly z: number } = { x: 0, z: 0 },
): BumpXZ {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const lenSq = dx * dx + dz * dz;
  if (lenSq > 1e-6) {
    const inv = 1 / Math.sqrt(lenSq);
    return { x: dx * inv, z: dz * inv };
  }
  const fSq = fallback.x * fallback.x + fallback.z * fallback.z;
  if (fSq > 1e-6) {
    const inv = 1 / Math.sqrt(fSq);
    return { x: fallback.x * inv, z: fallback.z * inv };
  }
  return { x: 1, z: 0 };
}

/** Closing speed scaled by bumper mass (`BumpMath.effective_speed`). */
export function effectiveSpeed(closing: number, massKg: number = BUMP_PERSON_KG): number {
  const scale = clamp(Math.sqrt(Math.max(massKg, 0) / BUMP_PERSON_KG), 0.4, 3.0);
  return Math.max(closing, 0) * scale;
}

/** Reaction severity (`NONE`, `NUDGE`, `STUMBLE`, or `FALL`). Another player never falls (`canFall = false`). */
export function bumpReaction(effSpeed: number, canFall: boolean = false): number {
  if (effSpeed >= BUMP_FALL_SPEED && canFall) return BUMP_FALL;
  if (effSpeed >= BUMP_STUMBLE_SPEED) return BUMP_STUMBLE;
  if (effSpeed >= BUMP_NUDGE_SPEED) return BUMP_NUDGE;
  return BUMP_NONE;
}

/** Stagger duration in seconds, strictly capped at `BUMP_STAGGER_MAX_S` (`0.6 s`). */
export function staggerSeconds(level: number, impulse: number = 0): number {
  let s = 0;
  if (level === BUMP_FALL) s = 0.45;
  else if (level === BUMP_STUMBLE) s = 0.3;
  else if (level === BUMP_NUDGE) s = 0.16;
  if (impulse > 300.0) {
    s = Math.max(s, clamp(impulse / 1600.0, 0.2, BUMP_STAGGER_MAX_S));
  }
  return Math.min(s, BUMP_STAGGER_MAX_S);
}

/** Exact `BumpMath.dir_of(yaw)` (`0` = `-Z` North). */
export function bumpDirFromYaw(yaw: number): BumpXZ {
  return { x: -Math.sin(yaw), z: -Math.cos(yaw) };
}

/** Exact `BumpMath.yaw_of(dir)` (`0` = `-Z` North). */
export function bumpYawFromDir(dx: number, dz: number): number {
  return Math.atan2(-dx, -dz);
}

/** Capsule-to-capsule overlap test matching `BumpMath.touches`. */
export function capsulesTouch(
  aPos: Vec3,
  aRadius: number,
  aHeight: number,
  bCenter: Vec3,
  bRadius: number,
  bHalfHeight: number,
): boolean {
  const dx = bCenter.x - aPos.x;
  const dz = bCenter.z - aPos.z;
  const r = aRadius + bRadius;
  if (dx * dx + dz * dz > r * r) return false;
  return bCenter.y + bHalfHeight >= aPos.y && bCenter.y - bHalfHeight <= aPos.y + aHeight;
}

export interface PeerBumpCandidate {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly seated?: boolean;
}

export interface DetectedPeerBump {
  readonly targetId: number;
  readonly yaw: number;
  readonly level: number;
  readonly dir: BumpXZ;
}

/**
 * Pure close-range player-to-peer bump contact detector matching `KnockWorld`
 * & `NetPresence._on_character_bumped`. Respects `BUMP_CLIENT_COOLDOWN_S` per
 * target so walking near someone never spams `C_BUMP`.
 */
export function detectPeerBumpContact(
  playerPos: Vec3,
  playerVelXZ: BumpXZ,
  peers: readonly PeerBumpCandidate[],
  cooldownByPeerMs: Map<number, number>,
  nowMs: number,
): DetectedPeerBump | null {
  const speed = Math.hypot(playerVelXZ.x, playerVelXZ.z);
  if (speed < BUMP_NUDGE_SPEED) return null;

  const cooldownMs = BUMP_CLIENT_COOLDOWN_S * 1000;
  for (const peer of peers) {
    const prevMs = cooldownByPeerMs.get(peer.id) ?? -100_000;
    if (nowMs - prevMs < cooldownMs) continue;

    const peerCenter: Vec3 = {
      x: peer.x,
      y: peer.y + BUMP_CHAR_HEIGHT * 0.5,
      z: peer.z,
    };
    if (
      !capsulesTouch(
        playerPos,
        BUMP_CHAR_RADIUS,
        BUMP_CHAR_HEIGHT,
        peerCenter,
        BUMP_CHAR_RADIUS,
        BUMP_CHAR_HEIGHT * 0.5,
      )
    ) {
      continue;
    }

    const n = flatNormal(playerPos, peer, playerVelXZ);
    const closing = playerVelXZ.x * n.x + playerVelXZ.z * n.z;
    const eff = effectiveSpeed(closing, BUMP_PERSON_KG);
    const level = bumpReaction(eff, false); // players never fall over the net
    if (level === BUMP_NONE) continue;

    cooldownByPeerMs.set(peer.id, nowMs);
    return {
      targetId: peer.id,
      yaw: bumpYawFromDir(n.x, n.z),
      level: Math.min(level, BUMP_STUMBLE),
      dir: n,
    };
  }
  return null;
}

export {
  BUMP_CLIENT_COOLDOWN_S,
  BUMP_FALL,
  BUMP_NONE,
  BUMP_NUDGE,
  BUMP_STUMBLE,
};
