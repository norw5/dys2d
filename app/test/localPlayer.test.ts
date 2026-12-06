import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { F_CROUCH, F_ON_FLOOR, wireForwardFromYaw } from "@/net/proto";
import { DeepField } from "@/world/deepField";
import { JuliaHeightfield } from "@/world/heightfield";
import {
  ILLINOIS_QING,
  TerritoryRegistry,
  type DevelopmentSnapshotFile,
  type TerritoriesSnapshotFile,
} from "@/world/registry";
import { ARRIVAL_XZ, buildCoreLayout } from "@/world/coreLayout";
import {
  CROUCH_SPEED_MPS,
  LocalPlayerSim,
  SPRINT_SPEED_MPS,
  WALK_SPEED_MPS,
} from "@/sim/localPlayer";

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(here, "../public/data");

const registry = new TerritoryRegistry(
  JSON.parse(fs.readFileSync(path.join(dataDir, "territories.json"), "utf8")) as TerritoriesSnapshotFile,
  JSON.parse(fs.readFileSync(path.join(dataDir, "development.json"), "utf8")) as DevelopmentSnapshotFile,
);

const illinois = registry.get(ILLINOIS_QING)!;
const hf = JuliaHeightfield.forTerritory(illinois, 65);
const layout = buildCoreLayout(
  illinois,
  DeepField.forTerritory(illinois),
  hf,
  registry.getDevelopment(ILLINOIS_QING),
);

const IDLE_INPUT = {
  moveDirX: 0,
  moveDirZ: 0,
  sprint: false,
  crouch: false,
  jumpPressed: false,
};

describe("LocalPlayerSim (projection-agnostic movement & wire parity)", () => {
  it("spawns at Arrival (0, coreHeight, 16) facing North (-Z, wireYaw = π)", () => {
    const sim = new LocalPlayerSim();
    sim.spawnAtArrival(hf);

    expect(sim.x).toBe(ARRIVAL_XZ.x);
    expect(sim.z).toBe(ARRIVAL_XZ.z);
    expect(sim.y).toBeCloseTo(hf.coreHeight, 4);
    expect(sim.wireYaw).toBeCloseTo(Math.PI, 9);
    const fwd = wireForwardFromYaw(sim.wireYaw);
    expect(fwd.x).toBeCloseTo(0, 6);
    expect(fwd.z).toBeCloseTo(-1, 6);
  });

  it("enforces exact walk/sprint/crouch speeds, wire yaw = atan2(dx, dz), and ground elevation", () => {
    const sim = new LocalPlayerSim();
    sim.spawnAtArrival(hf);

    // Walk East (+X) for 1 second
    let snap = sim.step(0.016, IDLE_INPUT, hf, layout.solids);
    for (let i = 0; i < 60; i++) {
      snap = sim.step(1 / 60, { ...IDLE_INPUT, moveDirX: 1, moveDirZ: 0 }, hf, layout.solids);
    }
    expect(snap.speed).toBeGreaterThan(WALK_SPEED_MPS * 0.9);
    expect(snap.speed).toBeLessThanOrEqual(WALK_SPEED_MPS + 0.1);
    expect(snap.wireYaw).toBeCloseTo(Math.PI * 0.5, 4); // East = +π/2
    expect(snap.y).toBeCloseTo(hf.heightAt(snap.x, snap.z), 5);
    expect(snap.flags & F_ON_FLOOR).toBe(F_ON_FLOOR);

    // Sprint South (+Z)
    for (let i = 0; i < 60; i++) {
      snap = sim.step(1 / 60, { ...IDLE_INPUT, moveDirX: 0, moveDirZ: 1, sprint: true }, hf, layout.solids);
    }
    expect(snap.speed).toBeGreaterThan(SPRINT_SPEED_MPS * 0.9);
    expect(snap.wireYaw).toBeCloseTo(0, 4); // South = 0

    // Crouch West (-X)
    for (let i = 0; i < 60; i++) {
      snap = sim.step(1 / 60, { ...IDLE_INPUT, moveDirX: -1, moveDirZ: 0, crouch: true }, hf, layout.solids);
    }
    expect(snap.speed).toBeLessThanOrEqual(CROUCH_SPEED_MPS + 0.25);
    expect(snap.flags & F_CROUCH).toBe(F_CROUCH);
    expect(snap.pose).toBe("crouch");
  });

  it("walks smoothly to a click-to-walk target, hops above ground, and toggles Dance", () => {
    const sim = new LocalPlayerSim();
    sim.spawnAtArrival(hf);

    // Click to walk straight North through the open Room doorway to the Heart (0, 0)
    sim.setMoveTarget(0, 0);
    let snap = sim.step(0.016, IDLE_INPUT, hf, layout.solids);
    for (let i = 0; i < 240; i++) {
      snap = sim.step(1 / 60, IDLE_INPUT, hf, layout.solids);
      if (snap.moveTarget === null) break;
    }
    expect(Math.hypot(snap.x, snap.z)).toBeLessThan(0.5);
    expect(snap.moveTarget).toBeNull();

    // Jump lifts y above groundY and lands cleanly back on groundY
    snap = sim.step(1 / 60, { ...IDLE_INPUT, jumpPressed: true }, hf, layout.solids);
    expect(snap.onFloor).toBe(false);
    expect(snap.y).toBeGreaterThan(snap.groundY);
    expect(snap.pose).toBe("hop");

    for (let i = 0; i < 180; i++) {
      snap = sim.step(1 / 60, IDLE_INPUT, hf, layout.solids);
      if (snap.onFloor) break;
    }
    expect(snap.onFloor).toBe(true);
    expect(snap.y).toBeCloseTo(snap.groundY, 5);

    // Toggle Dance sets anim = 5 ("Dance") and clears when moving
    expect(sim.toggleDance()).toBe(true);
    snap = sim.step(1 / 60, IDLE_INPUT, hf, layout.solids);
    expect(snap.pose).toBe("dance");
    expect(sim.toWireState().anim).toBe(5);

    snap = sim.step(1 / 60, { ...IDLE_INPUT, moveDirX: 1 }, hf, layout.solids);
    expect(snap.dancing).toBe(false);
  });
});
