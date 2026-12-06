import { describe, expect, it } from "vitest";
import { wireYawFromVelocity } from "@/net/proto";
import {
  ELEV_SCALE,
  TILE_HALF_H,
  TILE_HALF_W,
  screenDirToWorldXZ,
  screenToTerrainXZ,
  screenToWorldXZ,
  wireYawToIsoFacing,
  worldDepth,
  worldToScreen,
} from "@/render/projection";

describe("2:1 Isometric Projection Seam", () => {
  it("round-trips worldToScreen ↔ screenToWorldXZ accurately across elevations", () => {
    const refY = 22.0;
    const points: Array<[number, number, number]> = [
      [0, 22, 0],
      [16, 22, 16],
      [-26, 21.8, 18],
      [26, 24.5, 18],
      [0, 35.25, -36],
      [-145.75, 12.4, 210.25],
    ];

    for (const [x, y, z] of points) {
      const s = worldToScreen(x, y, z, refY);
      const back = screenToWorldXZ(s.sx, s.sy, y, refY);
      expect(back.x).toBeCloseTo(x, 9);
      expect(back.z).toBeCloseTo(z, 9);
      expect(s.depth).toBeCloseTo(x + z, 9);
    }

    // Exact 2:1 horizontal ratio
    const east = worldToScreen(1, 0, 0);
    expect(east.sx).toBe(TILE_HALF_W);
    expect(east.sy).toBe(TILE_HALF_H);
    expect(TILE_HALF_W / TILE_HALF_H).toBe(2);

    // Elevation moves straight up
    const up = worldToScreen(0, 1, 0);
    expect(up.sx).toBe(0);
    expect(up.sy).toBe(-ELEV_SCALE);
  });

  it("orders depth back-to-front for SE camera looking NW (depth = x + z)", () => {
    // North (-Z) and West (-X) are further back (smaller depth)
    expect(worldDepth(0, -36)).toBeLessThan(worldDepth(0, 0));
    expect(worldDepth(-26, 0)).toBeLessThan(worldDepth(0, 0));
    // South (+Z) and East (+X) are closer to the camera (larger depth)
    expect(worldDepth(0, 16)).toBeGreaterThan(worldDepth(0, 0));
    expect(worldDepth(26, 18)).toBeGreaterThan(worldDepth(0, 16));
  });

  it("maps screen-aligned WASD inputs to exact isometric directions and wire yaw", () => {
    // W (up on screen: 0, -1) -> world NW -> moves straight UP (sx = 0, sy < 0)
    const w = screenDirToWorldXZ(0, -1);
    const wScreen = worldToScreen(w.dx, 0, w.dz);
    expect(wScreen.sx).toBeCloseTo(0, 9);
    expect(wScreen.sy).toBeLessThan(0);

    // D (right on screen: +1, 0) -> world NE -> moves straight RIGHT (sx > 0, sy = 0)
    const d = screenDirToWorldXZ(1, 0);
    const dScreen = worldToScreen(d.dx, 0, d.dz);
    expect(dScreen.sx).toBeGreaterThan(0);
    expect(dScreen.sy).toBeCloseTo(0, 9);

    // S (down on screen: 0, +1) -> world SE -> moves straight DOWN (sx = 0, sy > 0)
    const s = screenDirToWorldXZ(0, 1);
    const sScreen = worldToScreen(s.dx, 0, s.dz);
    expect(sScreen.sx).toBeCloseTo(0, 9);
    expect(sScreen.sy).toBeGreaterThan(0);

    // A (left on screen: -1, 0) -> world SW -> moves straight LEFT (sx < 0, sy = 0)
    const a = screenDirToWorldXZ(-1, 0);
    const aScreen = worldToScreen(a.dx, 0, a.dz);
    expect(aScreen.sx).toBeLessThan(0);
    expect(aScreen.sy).toBeCloseTo(0, 9);

    // W + D (+1, -1) -> pure World North (0, -1) -> wire yaw = ±π
    const wd = screenDirToWorldXZ(1, -1);
    expect(wd.dx).toBeCloseTo(0, 9);
    expect(wd.dz).toBeCloseTo(-1, 9);
    expect(Math.abs(wireYawFromVelocity(wd.dx, wd.dz))).toBeCloseTo(Math.PI, 9);

    // Zero input returns zero
    expect(screenDirToWorldXZ(0, 0)).toEqual({ dx: 0, dz: 0 });
  });

  it("maps wire yaw to the exact isometric sprite facing quadrant", () => {
    expect(wireYawToIsoFacing(0)).toBe("front-left"); // South (+Z) -> down-left
    expect(wireYawToIsoFacing(Math.PI * 0.5)).toBe("front-right"); // East (+X) -> down-right
    expect(wireYawToIsoFacing(Math.PI)).toBe("back-right"); // North (-Z) -> up-right
    expect(wireYawToIsoFacing(-Math.PI * 0.5)).toBe("back-left"); // West (-X) -> up-left
  });

  it("converges screenToTerrainXZ on a sloped heightfield", () => {
    const slopeFn = (x: number, z: number) => 20.0 + 0.12 * x - 0.08 * z;
    const targetX = 14.5;
    const targetZ = -22.0;
    const targetY = slopeFn(targetX, targetZ);
    const screen = worldToScreen(targetX, targetY, targetZ, 20.0);
    const picked = screenToTerrainXZ(screen.sx, screen.sy, slopeFn, 20.0, 20.0);
    expect(picked.x).toBeCloseTo(targetX, 2);
    expect(picked.z).toBeCloseTo(targetZ, 2);
  });
});
