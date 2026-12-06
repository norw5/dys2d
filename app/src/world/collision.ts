/**
 * Projection-agnostic XZ solid collision resolver & ground height query.
 *
 * Operates strictly in Godot world metres `(x, y, z)` (AGENTS.md §3.9).
 * Supports both upright cylinders (`circle`) and yaw-oriented rectangular boxes
 * (`obb`), matching `dysnomia-game/scripts/world/solid.gd`.
 */

import { HALF_M, JuliaHeightfield, clamp } from "./heightfield";
import { territoryGroundHeightAt, type TerritorySites } from "./sites";

export const PLAYER_CAPSULE_RADIUS = 0.3;
export const WORLD_BOUNDARY_MARGIN = 5.0; // player_controller.gd:39
export const WORLD_WALKABLE_HALF_M = HALF_M - WORLD_BOUNDARY_MARGIN; // 357.0 m

export interface Vec2XZ {
  readonly x: number;
  readonly z: number;
}

export interface CircleSolid {
  readonly kind: "circle";
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly radius: number;
}

/**
 * Oriented 2D bounding box in XZ plane.
 * Local axes:
 * - `right = (rx, rz)` with half-extent `halfW`
 * - `fwd   = (fx, fz)` with half-extent `halfD`
 */
export interface ObbSolid {
  readonly kind: "obb";
  readonly id: string;
  readonly cx: number;
  readonly cz: number;
  readonly halfW: number;
  readonly halfD: number;
  readonly rx: number;
  readonly rz: number;
  readonly fx: number;
  readonly fz: number;
}

export type SolidShape = CircleSolid | ObbSolid;

export interface MovementResolution {
  readonly x: number;
  readonly z: number;
  readonly collided: boolean;
  readonly hitIds: readonly string[];
}

/**
 * Constructs an `ObbSolid` given a center `(cx, cz)`, full width & depth, and a
 * local `+Z` forward vector `(fwdX, fwdZ)`. Automatically computes unit
 * right-handed `right = cross(UP, fwd) = (fz, -fx)`.
 */
export function makeObbFromForward(
  id: string,
  cx: number,
  cz: number,
  width: number,
  depth: number,
  fwdX: number,
  fwdZ: number,
): ObbSolid {
  const len = Math.hypot(fwdX, fwdZ);
  const fx = len > 1e-8 ? fwdX / len : 0;
  const fz = len > 1e-8 ? fwdZ / len : 1;
  // Right-handed Y-up: cross((0,1,0), (fx,0,fz)) = (fz, 0, -fx)
  const rx = fz;
  const rz = -fx;
  return {
    kind: "obb",
    id,
    cx,
    cz,
    halfW: width * 0.5,
    halfD: depth * 0.5,
    rx,
    rz,
    fx,
    fz,
  };
}

/**
 * Constructs an `ObbSolid` rotated by Godot Y-axis rotation `rotY` (radians),
 * where local `+Z` is `(sin(rotY), cos(rotY))` and local `+X` is `(cos(rotY), -sin(rotY))`.
 */
export function makeObbFromYaw(
  id: string,
  cx: number,
  cz: number,
  width: number,
  depth: number,
  rotY: number,
): ObbSolid {
  return makeObbFromForward(id, cx, cz, width, depth, Math.sin(rotY), Math.cos(rotY));
}

function pushOutCircle(
  px: number,
  pz: number,
  actorRadius: number,
  solid: CircleSolid,
): { x: number; z: number; hit: boolean } {
  const dx = px - solid.x;
  const dz = pz - solid.z;
  const minDist = actorRadius + solid.radius;
  const distSq = dx * dx + dz * dz;
  if (distSq >= minDist * minDist) {
    return { x: px, z: pz, hit: false };
  }
  const dist = Math.sqrt(distSq);
  if (dist < 1e-6) {
    // Degenerate overlap at exact center: push South (+Z)
    return { x: solid.x, z: solid.z + minDist, hit: true };
  }
  const push = (minDist - dist) / dist;
  return { x: px + dx * push, z: pz + dz * push, hit: true };
}

function pushOutObb(
  px: number,
  pz: number,
  actorRadius: number,
  obb: ObbSolid,
): { x: number; z: number; hit: boolean } {
  const relX = px - obb.cx;
  const relZ = pz - obb.cz;

  // Project onto OBB local axes
  const localX = relX * obb.rx + relZ * obb.rz;
  const localZ = relX * obb.fx + relZ * obb.fz;

  const clampedX = clamp(localX, -obb.halfW, obb.halfW);
  const clampedZ = clamp(localZ, -obb.halfD, obb.halfD);

  const diffX = localX - clampedX;
  const diffZ = localZ - clampedZ;
  const distSq = diffX * diffX + diffZ * diffZ;

  if (distSq >= actorRadius * actorRadius) {
    return { x: px, z: pz, hit: false };
  }

  let newLocalX = localX;
  let newLocalZ = localZ;

  if (distSq > 1e-12) {
    // Center is outside the OBB; push out along shortest vector from closest point
    const dist = Math.sqrt(distSq);
    const scale = actorRadius / dist;
    newLocalX = clampedX + diffX * scale;
    newLocalZ = clampedZ + diffZ * scale;
  } else {
    // Center is inside the OBB; push out through nearest face
    const penX = obb.halfW - Math.abs(localX);
    const penZ = obb.halfD - Math.abs(localZ);
    if (penX < penZ) {
      newLocalX = (localX >= 0 ? 1 : -1) * (obb.halfW + actorRadius);
    } else {
      newLocalZ = (localZ >= 0 ? 1 : -1) * (obb.halfD + actorRadius);
    }
  }

  return {
    x: obb.cx + newLocalX * obb.rx + newLocalZ * obb.fx,
    z: obb.cz + newLocalX * obb.rz + newLocalZ * obb.fz,
    hit: true,
  };
}

/**
 * Resolves desired movement from `pos` to `nextPos` against all solid circles
 * and OBBs plus the territory border boundary.
 *
 * Uses sub-stepped iterative push-out so fast sprints (14 m/s) cannot tunnel
 * through thin walls (e.g., 0.5 m Void Monolith or 0.9 m Room ring panels) and
 * actors slide cleanly along angled surfaces.
 */
export function resolveMovement(
  pos: Vec2XZ,
  nextPos: Vec2XZ,
  actorRadius: number = PLAYER_CAPSULE_RADIUS,
  solids: readonly SolidShape[] = [],
  halfBound: number = WORLD_WALKABLE_HALF_M,
  circleBoundRadius?: number,
): MovementResolution {
  const dx = nextPos.x - pos.x;
  const dz = nextPos.z - pos.z;
  const moveDist = Math.hypot(dx, dz);
  const maxStep = Math.min(0.2, Math.max(0.1, actorRadius * 0.65));
  const subSteps = Math.max(1, Math.min(32, Math.ceil(moveDist / maxStep)));
  const stepDx = dx / subSteps;
  const stepDz = dz / subSteps;

  let curX = pos.x;
  let curZ = pos.z;
  let collided = false;
  const hitSet = new Set<string>();

  for (let step = 1; step <= subSteps; step++) {
    curX += stepDx;
    curZ += stepDz;

    // 4 relaxation iterations per substep resolve corner wedges smoothly
    for (let iter = 0; iter < 4; iter++) {
      let anyHit = false;
      for (let i = 0; i < solids.length; i++) {
        const s = solids[i]!;
        const res =
          s.kind === "circle"
            ? pushOutCircle(curX, curZ, actorRadius, s)
            : pushOutObb(curX, curZ, actorRadius, s);
        if (res.hit) {
          curX = res.x;
          curZ = res.z;
          collided = true;
          anyHit = true;
          hitSet.add(s.id);
        }
      }
      // Clamp within circular boundary when specified (e.g. The Void r = 9.0 m disc)
      if (circleBoundRadius !== undefined && circleBoundRadius > actorRadius) {
        const maxR = circleBoundRadius - actorRadius;
        const dist = Math.hypot(curX, curZ);
        if (dist > maxR) {
          const scale = maxR / dist;
          curX *= scale;
          curZ *= scale;
          collided = true;
          anyHit = true;
          hitSet.add("circle_border");
        }
      } else {
        // Clamp within square territory/room bounds
        const clampedX = clamp(curX, -halfBound, halfBound);
        const clampedZ = clamp(curZ, -halfBound, halfBound);
        if (clampedX !== curX || clampedZ !== curZ) {
          curX = clampedX;
          curZ = clampedZ;
          collided = true;
          anyHit = true;
          hitSet.add("territory_border");
        }
      }
      if (!anyHit) break;
    }
  }

  return {
    x: curX,
    z: curZ,
    collided,
    hitIds: Array.from(hitSet),
  };
}

/** True when point `(x, z)` is clear of every solid for an actor of `actorRadius`. */
export function isWalkablePoint(
  x: number,
  z: number,
  solids: readonly SolidShape[],
  actorRadius: number = PLAYER_CAPSULE_RADIUS,
  halfBound: number = WORLD_WALKABLE_HALF_M,
  circleBoundRadius?: number,
): boolean {
  if (circleBoundRadius !== undefined) {
    if (Math.hypot(x, z) > circleBoundRadius - actorRadius) {
      return false;
    }
  } else if (Math.abs(x) > halfBound || Math.abs(z) > halfBound) {
    return false;
  }
  const res = resolveMovement(
    { x, z },
    { x, z },
    actorRadius,
    solids,
    halfBound,
    circleBoundRadius,
  );
  return !res.collided;
}

/**
 * Exact ground elevation in Godot world metres at `(x, z)`.
 * Returns `coreHeight + site.top + 0.12` on built outer-site terraces, smoothly
 * blending down their embankments to `heightfield.heightAt(x, z)` outdoors
 * (AGENTS.md §3.5).
 */
export function groundHeightAt(
  x: number,
  z: number,
  heightfield: JuliaHeightfield,
  sites?: TerritorySites | null,
): number {
  return territoryGroundHeightAt(x, z, heightfield, sites);
}
