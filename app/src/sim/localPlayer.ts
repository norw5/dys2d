/**
 * Projection-Agnostic Local Player Simulation (AGENTS.md §3.4, §3.5, §3.9).
 *
 * Operates strictly in Godot world metres `(x, y, z)` and Dysnomia wire yaw
 * (`wireYaw = Math.atan2(dx, dz)`, where `0` faces South `+Z` and `π` faces
 * North `-Z`). Zero PixiJS or DOM dependencies — fully testable in Vitest.
 */

import {
  F_CROUCH,
  F_ON_FLOOR,
  F_SPEAKING,
  wireYawFromVelocity,
  type WireState,
} from "@/net/proto";
import {
  BUMP_NUDGE,
  BUMP_STAGGER_MAX_S,
  BUMP_STUMBLE,
  BUMP_TARGET_COOLDOWN_S,
  staggerSeconds,
} from "@/net/bump";
import {
  PLAYER_CAPSULE_RADIUS,
  WORLD_WALKABLE_HALF_M,
  resolveMovement,
  type SolidShape,
} from "@/world/collision";
import { ARRIVAL_WIRE_YAW, ARRIVAL_XZ } from "@/world/coreLayout";
import type { AvatarPose } from "@/render/spriteFactory";

export interface GroundHeightQuery {
  heightAt(x: number, z: number): number;
}

export const WALK_SPEED_MPS = 6.0; // player_controller.gd:8
export const SPRINT_SPEED_MPS = 14.0; // player_controller.gd:9
export const CROUCH_SPEED_MPS = 3.0; // player_controller.gd:10
export const JUMP_VELOCITY_MPS = 6.6;
export const GRAVITY_MPS2 = 9.0;
export const MAX_JUMPS = 3; // triple-jump lunar thruster hops

export interface LocalPlayerInput {
  /** Desired normalized world-XZ direction from keyboard (`(0, 0)` when no keys held). */
  readonly moveDirX: number;
  readonly moveDirZ: number;
  readonly sprint: boolean;
  readonly crouch: boolean;
  /** Rising-edge jump request for this tick. */
  readonly jumpPressed: boolean;
  /** True while local voice transmission (`C_VOICE`) is active -> sets `F_SPEAKING`. */
  readonly speaking?: boolean;
}

export interface LocalPlayerSnapshot {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly groundY: number;
  readonly vx: number;
  readonly vz: number;
  readonly vy: number;
  readonly speed: number;
  readonly wireYaw: number;
  readonly onFloor: boolean;
  readonly crouching: boolean;
  readonly dancing: boolean;
  readonly speaking: boolean;
  readonly staggering: boolean;
  readonly pose: AvatarPose;
  readonly animFrame: number;
  readonly flags: number;
  readonly anim: number;
  readonly moveTarget: { readonly x: number; readonly z: number } | null;
}

export class LocalPlayerSim {
  x: number = ARRIVAL_XZ.x;
  y: number = 0;
  z: number = ARRIVAL_XZ.z;
  groundY: number = 0;
  vx: number = 0;
  vz: number = 0;
  vy: number = 0;
  wireYaw: number = ARRIVAL_WIRE_YAW;
  onFloor: boolean = true;
  crouching: boolean = false;
  dancing: boolean = false;

  private jumpsRemaining: number = MAX_JUMPS;
  private animClock: number = 0;
  private moveTarget: { readonly x: number; readonly z: number } | null = null;
  private stuckTime: number = 0;
  private staggerRemainingS: number = 0;
  private bumpVx: number = 0;
  private bumpVz: number = 0;
  private lastBumpedMs: number = -100_000;
  private lastSpeaking: boolean = false;

  spawnAtArrival(ground: GroundHeightQuery): void {
    this.spawnAt(ARRIVAL_XZ.x, ARRIVAL_XZ.z, ground, ARRIVAL_WIRE_YAW);
  }

  spawnAt(
    worldX: number,
    worldZ: number,
    ground: GroundHeightQuery,
    wireYaw: number = ARRIVAL_WIRE_YAW,
  ): void {
    this.x = worldX;
    this.z = worldZ;
    this.groundY = ground.heightAt(this.x, this.z);
    this.y = this.groundY;
    this.vx = 0;
    this.vz = 0;
    this.vy = 0;
    this.wireYaw = wireYaw;
    this.onFloor = true;
    this.crouching = false;
    this.dancing = false;
    this.jumpsRemaining = MAX_JUMPS;
    this.moveTarget = null;
    this.stuckTime = 0;
    this.staggerRemainingS = 0;
    this.bumpVx = 0;
    this.bumpVz = 0;
  }

  /**
   * Applies a bounded horizontal stumble knockback from an incoming `S_BUMP`
   * targeting the local player (`NetPresence._on_bump_received`).
   * Respects `BUMP_TARGET_COOLDOWN_S` (`1.5 s`) and caps duration at
   * `BUMP_STAGGER_MAX_S` (`0.6 s`). All resulting displacement flows through
   * `resolveMovement` so walls & The Void's circular floor are never breached.
   */
  applyBumpStagger(
    dirX: number,
    dirZ: number,
    level: number,
    nowMs: number = performance.now(),
  ): boolean {
    if (level < BUMP_NUDGE) return false;
    if (nowMs - this.lastBumpedMs < BUMP_TARGET_COOLDOWN_S * 1000) {
      return false;
    }
    const len = Math.hypot(dirX, dirZ);
    if (!Number.isFinite(len) || len < 1e-6) return false;
    const nx = dirX / len;
    const nz = dirZ / len;
    const cappedLevel = Math.min(Math.trunc(level), BUMP_STUMBLE);
    const dur = Math.min(
      BUMP_STAGGER_MAX_S,
      staggerSeconds(Math.max(cappedLevel, BUMP_STUMBLE)),
    );
    const impulseSpeed = cappedLevel >= BUMP_STUMBLE ? 4.4 : 2.1;

    this.lastBumpedMs = nowMs;
    this.staggerRemainingS = Math.max(this.staggerRemainingS, dur);
    this.bumpVx = nx * impulseSpeed;
    this.bumpVz = nz * impulseSpeed;
    this.moveTarget = null;
    this.dancing = false;
    return true;
  }

  setMoveTarget(worldX: number, worldZ: number): void {
    this.moveTarget = { x: worldX, z: worldZ };
    this.dancing = false;
    this.stuckTime = 0;
  }

  clearMoveTarget(): void {
    this.moveTarget = null;
    this.stuckTime = 0;
  }

  toggleDance(): boolean {
    if (!this.onFloor) return false;
    this.dancing = !this.dancing;
    if (this.dancing) {
      this.moveTarget = null;
      this.crouching = false;
    }
    return this.dancing;
  }

  step(
    dtRaw: number,
    input: LocalPlayerInput,
    ground: GroundHeightQuery,
    solids: readonly SolidShape[],
    halfBound: number = WORLD_WALKABLE_HALF_M,
    circleBoundRadius?: number,
  ): LocalPlayerSnapshot {
    const dt = Math.min(0.05, Math.max(0, dtRaw));
    const hasKeyDir = Math.hypot(input.moveDirX, input.moveDirZ) > 1e-4;

    if (hasKeyDir) {
      this.moveTarget = null;
      this.dancing = false;
    }

    // Crouch state (disabled while airborne)
    this.crouching = input.crouch && this.onFloor;
    if (this.crouching) {
      this.dancing = false;
    }

    // Jump / lunar triple-hop
    if (input.jumpPressed && this.jumpsRemaining > 0) {
      this.vy = JUMP_VELOCITY_MPS;
      this.onFloor = false;
      this.crouching = false;
      this.dancing = false;
      this.jumpsRemaining -= 1;
    }

    // Determine desired horizontal velocity in Godot world metres
    const maxSpeed = this.crouching
      ? CROUCH_SPEED_MPS
      : input.sprint
        ? SPRINT_SPEED_MPS
        : WALK_SPEED_MPS;

    let wantVx = 0;
    let wantVz = 0;

    if (hasKeyDir) {
      const len = Math.hypot(input.moveDirX, input.moveDirZ);
      wantVx = (input.moveDirX / len) * maxSpeed;
      wantVz = (input.moveDirZ / len) * maxSpeed;
    } else if (this.moveTarget !== null) {
      const dx = this.moveTarget.x - this.x;
      const dz = this.moveTarget.z - this.z;
      const dist = Math.hypot(dx, dz);
      if (dist <= 0.35) {
        this.moveTarget = null;
      } else {
        const approachSpeed = dist < 1.1 ? Math.max(2.2, maxSpeed * (dist / 1.1)) : maxSpeed;
        wantVx = (dx / dist) * approachSpeed;
        wantVz = (dz / dist) * approachSpeed;
      }
    }

    // Decay active bump stagger impulse cleanly (never lasts past STAGGER_MAX_S)
    if (this.staggerRemainingS > 0) {
      this.staggerRemainingS = Math.max(0, this.staggerRemainingS - dt);
      const decay = Math.exp(-dt * 7.5);
      this.bumpVx *= decay;
      this.bumpVz *= decay;
      if (this.staggerRemainingS <= 0 || Math.hypot(this.bumpVx, this.bumpVz) < 0.05) {
        this.staggerRemainingS = 0;
        this.bumpVx = 0;
        this.bumpVz = 0;
      }
    }

    const staggering = this.staggerRemainingS > 0;
    const controlScale = staggering ? 0.35 : 1.0;

    // Smooth acceleration / deceleration
    const accel = hasKeyDir || this.moveTarget !== null ? (this.onFloor ? 15.0 : 6.0) : 14.0;
    const blend = 1 - Math.exp(-dt * accel);
    this.vx += (wantVx * controlScale - this.vx) * blend;
    this.vz += (wantVz * controlScale - this.vz) * blend;
    if (Math.hypot(this.vx, this.vz) < 0.04 && wantVx === 0 && wantVz === 0) {
      this.vx = 0;
      this.vz = 0;
    }

    // Resolve horizontal movement (including any bump knockback) against solid colliders + bounds
    const prevX = this.x;
    const prevZ = this.z;
    const nextX = prevX + (this.vx + this.bumpVx) * dt;
    const nextZ = prevZ + (this.vz + this.bumpVz) * dt;
    const resolved = resolveMovement(
      { x: prevX, z: prevZ },
      { x: nextX, z: nextZ },
      PLAYER_CAPSULE_RADIUS,
      solids,
      halfBound,
      circleBoundRadius,
    );
    this.x = resolved.x;
    this.z = resolved.z;
    if (resolved.collided && staggering) {
      // Bleed knockback velocity against solid walls cleanly
      this.bumpVx *= 0.4;
      this.bumpVz *= 0.4;
    }

    const moved = Math.hypot(this.x - prevX, this.z - prevZ);
    const actualSpeed = dt > 1e-6 ? moved / dt : 0;

    // Cancel click-to-walk cleanly if completely blocked by a solid wall
    if (this.moveTarget !== null) {
      if (resolved.collided && actualSpeed < 0.4) {
        this.stuckTime += dt;
        if (this.stuckTime > 0.45) {
          this.moveTarget = null;
          this.stuckTime = 0;
        }
      } else {
        this.stuckTime = 0;
      }
    }

    // Update exact Dysnomia wire yaw = atan2(dx, dz) (AGENTS.md §3.4)
    if (Math.hypot(wantVx, wantVz) > 0.1) {
      this.wireYaw = wireYawFromVelocity(wantVx, wantVz);
    } else if (actualSpeed > 0.25) {
      this.wireYaw = wireYawFromVelocity(this.x - prevX, this.z - prevZ);
    }

    // Exact ground elevation & vertical hop integration (AGENTS.md §3.5)
    this.groundY = ground.heightAt(this.x, this.z);
    if (this.onFloor) {
      this.y = this.groundY;
      this.vy = 0;
      this.jumpsRemaining = MAX_JUMPS;
    } else {
      this.vy -= GRAVITY_MPS2 * dt;
      this.y += this.vy * dt;
      if (this.y <= this.groundY) {
        this.y = this.groundY;
        this.vy = 0;
        this.onFloor = true;
        this.jumpsRemaining = MAX_JUMPS;
      }
    }

    // Pose & animation frame clock
    let pose: AvatarPose;
    if (!this.onFloor) {
      pose = "hop";
    } else if (this.crouching) {
      pose = "crouch";
    } else if (actualSpeed > 0.35) {
      pose = "walk";
      this.animClock += dt * (actualSpeed >= 10.0 ? 11.5 : 7.5);
    } else if (this.dancing) {
      pose = "dance";
      this.animClock += dt * 5.2;
    } else {
      pose = "idle";
      this.animClock += dt * 1.6;
    }

    const speaking = input.speaking === true;
    this.lastSpeaking = speaking;
    const animFrame = Math.floor(this.animClock);
    const flags =
      (this.onFloor ? F_ON_FLOOR : 0) |
      (this.crouching ? F_CROUCH : 0) |
      (speaking ? F_SPEAKING : 0);
    const anim = this.dancing ? 5 : 0;

    return {
      x: this.x,
      y: this.y,
      z: this.z,
      groundY: this.groundY,
      vx: this.vx + this.bumpVx,
      vz: this.vz + this.bumpVz,
      vy: this.vy,
      speed: actualSpeed,
      wireYaw: this.wireYaw,
      onFloor: this.onFloor,
      crouching: this.crouching,
      dancing: this.dancing,
      speaking,
      staggering,
      pose,
      animFrame,
      flags,
      anim,
      moveTarget: this.moveTarget,
    };
  }

  /** Produces a wire-ready `WireState` matching `C_STATE` (`NetProto.stateMsg`). */
  toWireState(speaking: boolean = this.lastSpeaking): WireState {
    return {
      pos: { x: this.x, y: this.y, z: this.z },
      yaw: this.wireYaw,
      flags:
        (this.onFloor ? F_ON_FLOOR : 0) |
        (this.crouching ? F_CROUCH : 0) |
        (speaking ? F_SPEAKING : 0),
      anim: this.dancing ? 5 : 0,
    };
  }
}
