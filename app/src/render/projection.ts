/**
 * Clean 2:1 Isometric Projection Seam (AGENTS.md §3.9 & docs/DESIGN.md §2).
 *
 * This is the ONLY module in Dys2D that converts between Godot world metres
 * `(x, y, z)` and 2D screen coordinates `(sx, sy)`.
 *
 * Camera convention: Fixed 2:1 Isometric looking North-West (camera at SE
 * looking toward `-X, -Z`):
 *   - World `+X` (East)  → down-right  `(+TILE_HALF_W, +TILE_HALF_H)`
 *   - World `+Z` (South) → down-left   `(-TILE_HALF_W, +TILE_HALF_H)`
 *   - World `-X` (West)  → up-left     `(-TILE_HALF_W, -TILE_HALF_H)`
 *   - World `-Z` (North) → up-right    `(+TILE_HALF_W, -TILE_HALF_H)`
 *   - World `+Y` (Up)    → straight up `(0, -ELEV_SCALE)`
 *   - Back-to-front painter depth key: `depth = x + z` (larger draws on top).
 */

export const ART_PIXEL_SCALE = 2; // 1 art pixel = 2x2 logical world pixels at zoom 1x
export const TILE_HALF_W = 16; // px per metre on (x - z) axis (8 art px/m)
export const TILE_HALF_H = 8; // px per metre on (x + z) axis (4 art px/m -> exact 2:1)
export const ELEV_SCALE = 14; // px per metre on +Y elevation (7 art px/m)

export interface IsoScreenPoint {
  readonly sx: number;
  readonly sy: number;
  readonly depth: number;
}

export interface WorldXZ {
  readonly x: number;
  readonly z: number;
}

export interface WorldDirXZ {
  readonly dx: number;
  readonly dz: number;
}

/**
 * 4 isometric sprite quadrants:
 * - `"front-left"`  — facing down-left on screen (toward camera; world South `+Z`)
 * - `"front-right"` — facing down-right on screen (toward camera; world East `+X`, H-flip of front-left)
 * - `"back-left"`   — facing up-left on screen (away from camera; world West `-X`)
 * - `"back-right"`  — facing up-right on screen (away from camera; world North `-Z`, H-flip of back-left)
 */
export type IsoFacing = "front-left" | "front-right" | "back-left" | "back-right";

/**
 * Projects Godot world position `(x, y, z)` (metres) to isometric world-stage
 * pixel coordinates `(sx, sy)` relative to optional reference elevation `refY`
 * (typically `heightfield.coreHeight`).
 */
export function worldToScreen(
  x: number,
  y: number,
  z: number,
  refY: number = 0,
): IsoScreenPoint {
  return {
    sx: (x - z) * TILE_HALF_W,
    sy: (x + z) * TILE_HALF_H - (y - refY) * ELEV_SCALE,
    depth: x + z,
  };
}

/** Back-to-front painter's order key (`x + z`, larger draws closer to SE camera). */
export function worldDepth(x: number, z: number): number {
  return x + z;
}

/**
 * Exact inverse of `worldToScreen` at a known elevation `groundY`.
 * Guaranteed exact round-trip: `screenToWorldXZ(worldToScreen(x, y, z, refY), y, refY) === (x, z)`.
 */
export function screenToWorldXZ(
  sx: number,
  sy: number,
  groundY: number = 0,
  refY: number = 0,
): WorldXZ {
  const u = sx / TILE_HALF_W; // x - z
  const v = (sy + (groundY - refY) * ELEV_SCALE) / TILE_HALF_H; // x + z
  return {
    x: (u + v) * 0.5,
    z: (v - u) * 0.5,
  };
}

/**
 * Picks the exact `(x, z)` terrain point under isometric world-stage coordinates
 * `(sx, sy)` on a variable-elevation heightfield via fixed-point iteration.
 */
export function screenToTerrainXZ(
  sx: number,
  sy: number,
  heightAt: (x: number, z: number) => number,
  initialY: number = 0,
  refY: number = 0,
  iterations: number = 6,
): WorldXZ {
  let y = initialY;
  let pt = screenToWorldXZ(sx, sy, y, refY);
  for (let i = 0; i < iterations; i++) {
    const sampled = heightAt(pt.x, pt.z);
    if (Math.abs(sampled - y) < 1e-3) {
      break;
    }
    // Damped relaxation keeps steep cliffs convergent
    y = y + (sampled - y) * 0.7;
    pt = screenToWorldXZ(sx, sy, y, refY);
  }
  return pt;
}

/**
 * Converts a screen-space directional input `(screenDx, screenDy)` where
 * `+screenDx` is right and `+screenDy` is down into a normalized Godot world
 * XZ movement vector `(dx, dz)`:
 *   - `W` `(0, -1)` → NW `(-√2/2, -√2/2)` (straight UP on screen)
 *   - `D` `(+1, 0)` → NE `(+√2/2, -√2/2)` (straight RIGHT on screen)
 *   - `S` `(0, +1)` → SE `(+√2/2, +√2/2)` (straight DOWN on screen)
 *   - `A` `(-1, 0)` → SW `(-√2/2, +√2/2)` (straight LEFT on screen)
 *
 * Output feeds directly into `NetProto.wireYawFromVelocity(dx, dz)`.
 */
export function screenDirToWorldXZ(screenDx: number, screenDy: number): WorldDirXZ {
  const rawX = screenDx + screenDy;
  const rawZ = -screenDx + screenDy;
  const len = Math.hypot(rawX, rawZ);
  if (len < 1e-8) {
    return { dx: 0, dz: 0 };
  }
  return {
    dx: rawX / len,
    dz: rawZ / len,
  };
}

/**
 * Maps a Dysnomia wire `yaw` (where `yaw = 0` faces South `+Z` and forward is
 * `(sin(yaw), 0, cos(yaw))`) to the corresponding 2:1 isometric sprite facing.
 */
export function wireYawToIsoFacing(yaw: number): IsoFacing {
  const fx = Math.sin(yaw);
  const fz = Math.cos(yaw);
  const screenFx = fx - fz;
  const screenFy = fx + fz;
  if (screenFy >= -1e-6) {
    return screenFx >= 0 ? "front-right" : "front-left";
  }
  return screenFx >= 0 ? "back-right" : "back-left";
}
