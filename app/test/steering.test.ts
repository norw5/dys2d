import { describe, expect, it, vi } from "vitest";
import { LocalPlayerSim } from "@/sim/localPlayer";
import {
  SteeringController,
  findNearestWalkableSpot,
  planPathXZ,
  type SteeringNavContext,
} from "@/sim/steering";
import {
  PLAYER_CAPSULE_RADIUS,
  isWalkablePoint,
  makeObbFromForward,
  type SolidShape,
} from "@/world/collision";
import {
  FLAT_INTERIOR_GROUND,
  PUB_ORDER_X,
  PUB_ORDER_Z,
  PUB_SPAWN,
  buildSunnyPubSpec,
  buildVoidPlaceSpec,
} from "@/world/interiors";
import { DeepField } from "@/world/deepField";
import { JuliaHeightfield } from "@/world/heightfield";
import { buildCoreLayout } from "@/world/coreLayout";
import { ILLINOIS_QING, type TerritoryDevelopment, type TerritoryRecord } from "@/world/registry";

const TEST_TERRITORY: TerritoryRecord = {
  address: ILLINOIS_QING,
  asset: "0x0000000000000000000000000000000000000001",
  block: 22_900_000,
  bouncer_divisor: "100",
  cover_charge: "0",
  creator: "0x0000000000000000000000000000000000000002",
  entropy: "1000",
  gwat: false,
  lat: 0,
  lat_word: "0".repeat(64),
  lon: 0,
  lon_word: "0".repeat(64),
  name: "Illinois Coin",
  symbol: "ILC",
  waat: "123456789",
};

const TEST_DEV: TerritoryDevelopment = {
  tier: 3,
  tierName: "Town",
  tierRoman: "III",
  energy: 0.45,
  hypo: 100_000n,
  epi: 50_000n,
  reactors: 5,
  block: 22_900_000,
  source: "snapshot",
};

describe("Spatial Steering & Obstacle-Avoiding A* Motor", () => {
  it("plans a collision-free A* path around Core Plaza buildings from South to North", () => {
    const params = DeepField.params(TEST_TERRITORY.entropy, TEST_TERRITORY.address);
    const hf = JuliaHeightfield.forTerritory(TEST_TERRITORY, 33);
    const layout = buildCoreLayout(TEST_TERRITORY, params, hf, TEST_DEV);

    const nav: SteeringNavContext = {
      solids: layout.solids,
      halfBound: 357,
      isInterior: false,
    };

    // Direct line from (0, 16) to (0, -14) passes right through the Room ring walls
    const planned = planPathXZ({ x: 0, z: 16 }, { x: 0, z: -14 }, nav);
    expect(planned.reachable).toBe(true);
    expect(planned.waypoints.length).toBeGreaterThan(1);

    // Every planned waypoint must be strictly clear of Core Plaza solids
    for (const wp of planned.waypoints) {
      expect(isWalkablePoint(wp.x, wp.z, layout.solids, PLAYER_CAPSULE_RADIUS, 357)).toBe(true);
    }
    const last = planned.waypoints[planned.waypoints.length - 1]!;
    expect(Math.hypot(last.x - 0, last.z - -14)).toBeLessThan(1.5);
  });

  it("threads Sunny's Pub doorway and avoids furniture from street spawn to bar order spot", () => {
    const pub = buildSunnyPubSpec();
    const nav: SteeringNavContext = {
      solids: pub.solids,
      halfBound: pub.halfBound,
      isInterior: true,
    };

    const planned = planPathXZ(
      { x: PUB_SPAWN.x, z: PUB_SPAWN.z },
      { x: PUB_ORDER_X, z: PUB_ORDER_Z },
      nav,
    );
    expect(planned.reachable).toBe(true);
    expect(planned.waypoints.length).toBeGreaterThan(0);

    for (const wp of planned.waypoints) {
      expect(isWalkablePoint(wp.x, wp.z, pub.solids, PLAYER_CAPSULE_RADIUS, pub.halfBound)).toBe(
        true,
      );
    }

    // Drive LocalPlayerSim using SteeringController at 60 fps until arrival
    const sim = new LocalPlayerSim();
    sim.spawnAt(PUB_SPAWN.x, PUB_SPAWN.z, FLAT_INTERIOR_GROUND, PUB_SPAWN.wireYaw);
    const steering = new SteeringController();

    let resolvedStatus = "";
    const promise = steering
      .walkTo({ x: sim.x, z: sim.z }, { x: PUB_ORDER_X, z: PUB_ORDER_Z }, nav, {
        label: "Sunny's Bar",
        arrivalRadius: 0.9,
      })
      .then((out) => {
        resolvedStatus = out.status;
        return out;
      });

    for (let tick = 0; tick < 600; tick++) {
      const out = steering.step(1 / 60, { x: sim.x, z: sim.z }, nav, false);
      sim.step(
        1 / 60,
        {
          moveDirX: out.moveDirX,
          moveDirZ: out.moveDirZ,
          sprint: out.sprint,
          crouch: false,
          jumpPressed: false,
        },
        FLAT_INTERIOR_GROUND,
        pub.solids,
        pub.halfBound,
      );
      if (!steering.isActive()) break;
    }

    return promise.then((outcome) => {
      expect(resolvedStatus).toBe("arrived");
      expect(outcome.status).toBe("arrived");
      expect(Math.hypot(sim.x - PUB_ORDER_X, sim.z - PUB_ORDER_Z)).toBeLessThan(1.2);
    });
  });

  it("strictly respects circular glass-disc bounds & monolith obstacle in The Void", () => {
    const voidSpec = buildVoidPlaceSpec("Illinois Coin");
    const nav: SteeringNavContext = {
      solids: voidSpec.solids,
      halfBound: voidSpec.halfBound,
      circleBoundRadius: voidSpec.circleBoundRadius,
      isInterior: true,
    };

    // Walk across the disc past the central obsidian monolith toward an outer target
    const planned = planPathXZ({ x: 0, z: 6.8 }, { x: 0, z: -12.0 }, nav);
    expect(planned.reachable).toBe(true);
    expect(planned.waypoints.length).toBeGreaterThan(0);

    for (const wp of planned.waypoints) {
      const r = Math.hypot(wp.x, wp.z);
      expect(r).toBeLessThanOrEqual(voidSpec.circleBoundRadius - PLAYER_CAPSULE_RADIUS + 0.05);
      expect(
        isWalkablePoint(
          wp.x,
          wp.z,
          voidSpec.solids,
          PLAYER_CAPSULE_RADIUS,
          voidSpec.halfBound,
          voidSpec.circleBoundRadius,
        ),
      ).toBe(true);
    }
  });

  it("snaps solid-center targets to the nearest walkable perimeter spot", () => {
    const wall: SolidShape[] = [makeObbFromForward("block", 5, 5, 4, 4, 0, 1)];
    const nav: SteeringNavContext = { solids: wall, halfBound: 30, isInterior: true };
    const snapped = findNearestWalkableSpot({ x: 5, z: 5 }, nav);
    expect(snapped).not.toBeNull();
    expect(isWalkablePoint(snapped!.x, snapped!.z, wall, PLAYER_CAPSULE_RADIUS, 30)).toBe(true);
  });

  it("immediately yields steering when human manual input occurs", async () => {
    const nav: SteeringNavContext = { solids: [], halfBound: 50, isInterior: false };
    const steering = new SteeringController();
    const onYield = vi.fn();
    steering.setOnManualYield(onYield);

    const walkPromise = steering.walkTo({ x: 0, z: 0 }, { x: 30, z: 0 }, nav, {
      label: "Swap Hall",
    });

    // Step 10 ticks autonomously
    let px = 0;
    for (let i = 0; i < 10; i++) {
      const s = steering.step(1 / 60, { x: px, z: 0 }, nav, false);
      expect(s.active).toBe(true);
      px += s.moveDirX * 0.1;
    }

    // Human touches WASD -> immediate yield on the exact same tick!
    const yielded = steering.step(1 / 60, { x: px, z: 0 }, nav, true);
    expect(yielded.active).toBe(false);
    expect(yielded.moveDirX).toBe(0);
    expect(yielded.waypoints).toHaveLength(0);
    expect(onYield).toHaveBeenCalledTimes(1);
    expect(onYield).toHaveBeenCalledWith("Swap Hall");

    const outcome = await walkPromise;
    expect(outcome.status).toBe("manual-yield");
  });

  it("tracks a moving peer at polite stand-off distance in follow_peer mode", () => {
    const nav: SteeringNavContext = { solids: [], halfBound: 100, isInterior: false };
    const steering = new SteeringController();
    steering.followPeer({ x: 0, z: 0 }, 42, nav, { peerName: "enteh", standOffMetres: 2.5 });

    const sim = new LocalPlayerSim();
    sim.spawnAt(0, 0, FLAT_INTERIOR_GROUND, 0);

    for (let tick = 0; tick < 360; tick++) {
      const out = steering.step(1 / 60, { x: sim.x, z: sim.z }, nav, false, (id) =>
        id === 42 ? { id: 42, x: 10, z: 0, displayName: "enteh" } : null,
      );
      sim.step(
        1 / 60,
        { moveDirX: out.moveDirX, moveDirZ: out.moveDirZ, sprint: out.sprint, crouch: false, jumpPressed: false },
        FLAT_INTERIOR_GROUND,
        [],
        100,
      );
    }

    const dist = Math.hypot(10 - sim.x, 0 - sim.z);
    expect(dist).toBeGreaterThanOrEqual(2.0);
    expect(dist).toBeLessThanOrEqual(3.2);
  });
});
