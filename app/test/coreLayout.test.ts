import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DeepField } from "@/world/deepField";
import { JuliaHeightfield } from "@/world/heightfield";
import {
  Development,
  ILLINOIS_QING,
  RATKING_QING,
  SUNFLOWER_QING,
  TerritoryRegistry,
  isSunnyPubTerritory,
  type DevelopmentSnapshotFile,
  type PlayersSnapshotFile,
  type TerritoriesSnapshotFile,
} from "@/world/registry";
import {
  ARCADE_FRONT_XZ,
  ARRIVAL_XZ,
  BAR_FLOOR_M,
  BAR_RINGS,
  PYLON_GAP_M,
  ROOM_RADIUS_M,
  STEWARD_XZ,
  VOID_MONOLITH_XZ,
  WELL_RADIUS_M,
  WORLD_PLINTH_XZ,
  arcadeDoorXZ,
  barFloorsFor,
  barHeightFor,
  buildBarColumns,
  buildCoreLayout,
  pylonHeightForEntropy,
  zoneAt,
} from "@/world/coreLayout";
import {
  PLAYER_CAPSULE_RADIUS,
  WORLD_WALKABLE_HALF_M,
  isWalkablePoint,
  makeObbFromForward,
  resolveMovement,
} from "@/world/collision";

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(here, "../public/data");

const territoriesJson = JSON.parse(
  fs.readFileSync(path.join(dataDir, "territories.json"), "utf8"),
) as TerritoriesSnapshotFile;
const developmentJson = JSON.parse(
  fs.readFileSync(path.join(dataDir, "development.json"), "utf8"),
) as DevelopmentSnapshotFile;
const playersJson = JSON.parse(
  fs.readFileSync(path.join(dataDir, "players.json"), "utf8"),
) as PlayersSnapshotFile;

const registry = new TerritoryRegistry(territoriesJson, developmentJson, playersJson);

describe("TerritoryRegistry & Development tiers", () => {
  it("loads all 942 territories, 55 players, and featured QINGs", () => {
    expect(registry.count).toBe(942);
    expect(registry.players.length).toBe(55);
    expect(registry.get(ILLINOIS_QING)?.name).toBe("Illinois Coin QING");
    expect(registry.get(RATKING_QING)?.name).toBe("RatKing QING");
    expect(registry.get(SUNFLOWER_QING)?.name).toBe("TehSunFlowrScioety QING");
    expect(registry.featured().length).toBeGreaterThanOrEqual(3);
    expect(isSunnyPubTerritory(SUNFLOWER_QING)).toBe(true);
    expect(isSunnyPubTerritory(ILLINOIS_QING)).toBe(false);
  });

  it("matches exact Development.TIERS thresholds (0 Wild .. 5 Capital)", () => {
    expect(Development.tierOf(0n)).toBe(0);
    expect(Development.tierName(0)).toBe("Wild");
    expect(Development.tierOf(1n)).toBe(1);
    expect(Development.tierOf(9_999n)).toBe(1);
    expect(Development.tierOf(10_000n)).toBe(2);
    expect(Development.tierOf(1_000_000n)).toBe(3);
    expect(Development.tierOf(100_000_000n)).toBe(4);
    expect(Development.tierOf(1_000_000_000n)).toBe(5);
    expect(Development.tierName(5)).toBe("Capital");

    expect(registry.getDevelopment(ILLINOIS_QING).tier).toBe(1); // Outpost (hypo 2704)
    expect(registry.getDevelopment(RATKING_QING).tier).toBe(5); // Capital (hypo 1.14B)
    expect(registry.getDevelopment(SUNFLOWER_QING).tier).toBe(4); // City (hypo 153M)
    expect(Development.energyOf(0n)).toBe(0);
    expect(Development.energyOf(10n ** 10n)).toBeCloseTo(1.0, 6);
  });
});

describe("Core Cluster layout & BarColumns parity", () => {
  it("places all Core landmarks at exact dysnomia-game coordinates", () => {
    const illinois = registry.get(ILLINOIS_QING)!;
    const params = DeepField.forTerritory(illinois);
    const hf = JuliaHeightfield.forTerritory(illinois, 65);
    const dev = registry.getDevelopment(ILLINOIS_QING);
    const layout = buildCoreLayout(illinois, params, hf, dev);

    expect(layout.room.radius).toBe(ROOM_RADIUS_M);
    expect(layout.room.panels.length).toBe(9); // +Z panel open for door
    expect(layout.pylons[0].x).toBe(-PYLON_GAP_M);
    expect(layout.pylons[0].z).toBe(0);
    expect(layout.pylons[1].x).toBe(PYLON_GAP_M);
    expect(layout.pylons[1].z).toBe(0);
    expect(layout.pylons[0].height).toBeCloseTo(pylonHeightForEntropy(illinois.entropy), 6);
    expect(layout.pylons[0].cImag).toBeCloseTo(-layout.pylons[1].cImag, 12);

    expect(layout.heart.x).toBe(0);
    expect(layout.heart.z).toBe(0);
    expect(layout.heart.y).toBeCloseTo(hf.coreHeight + 11.0, 6);

    // 3 Wells at r = 17 m (210°, 270°, 330°)
    expect(layout.wells.length).toBe(3);
    for (const w of layout.wells) {
      expect(Math.hypot(w.x, w.z)).toBeCloseTo(WELL_RADIUS_M, 6);
    }
    expect(layout.wells[1]!.key).toBe("eris");
    expect(layout.wells[1]!.x).toBeCloseTo(0, 6);
    expect(layout.wells[1]!.z).toBeCloseTo(-17, 6);

    expect(layout.worldPlinth.x).toBe(WORLD_PLINTH_XZ.x);
    expect(layout.worldPlinth.z).toBe(WORLD_PLINTH_XZ.z);
    expect(layout.steward.x).toBe(STEWARD_XZ.x);
    expect(layout.steward.z).toBe(STEWARD_XZ.z);
    expect(layout.voidMonolith.x).toBe(VOID_MONOLITH_XZ.x);
    expect(layout.voidMonolith.z).toBe(VOID_MONOLITH_XZ.z);
    expect(layout.arcadeFront.frontX).toBe(ARCADE_FRONT_XZ.x);
    expect(layout.arcadeFront.frontZ).toBe(ARCADE_FRONT_XZ.z);
    expect(layout.arcadeFront.isPub).toBe(false);

    // Door spot matches PROTOCOL-PARITY.md (22.55, 15.61)
    const door = arcadeDoorXZ();
    expect(door.x).toBeCloseTo(22.5468, 3);
    expect(door.z).toBeCloseTo(15.6093, 3);

    // Dev landing pads appear only on Tier >= 2
    expect(layout.devPads.length).toBe(0); // Illinois is Tier 1
    const ratking = registry.get(RATKING_QING)!;
    const rkLayout = buildCoreLayout(
      ratking,
      DeepField.forTerritory(ratking),
      JuliaHeightfield.forTerritory(ratking, 33),
      registry.getDevelopment(RATKING_QING),
    );
    expect(rkLayout.devPads.length).toBe(2);
    expect(rkLayout.heart.hasCapitalHalo).toBe(true);
    expect(rkLayout.heart.ringCount).toBe(6);

    const sun = registry.get(SUNFLOWER_QING)!;
    const sunLayout = buildCoreLayout(
      sun,
      DeepField.forTerritory(sun),
      JuliaHeightfield.forTerritory(sun, 33),
      registry.getDevelopment(SUNFLOWER_QING),
    );
    expect(sunLayout.arcadeFront.isPub).toBe(true);
    expect(sunLayout.arcadeFront.title).toBe("SUNNY'S PUB");
  });

  it("computes exact BarColumns floor heights, rings, and leader placement at 270°", () => {
    expect(barFloorsFor(0n)).toBe(0);
    expect(barHeightFor(0n)).toBe(0.15);
    expect(barFloorsFor(10n)).toBe(2); // ceil(1.0 * 1.4) = 2
    expect(barHeightFor(10n)).toBe(2 * BAR_FLOOR_M);
    expect(barFloorsFor(10n ** 20n)).toBe(16); // clamped at 16 floors (48 m)

    const cols = buildBarColumns(
      [
        { wallet: "0x1111111111111111111111111111111111111111", hypobar: 1_000_000_000n },
        { wallet: "0x2222222222222222222222222222222222222222", hypobar: 100_000n },
        { wallet: "0x3333333333333333333333333333333333333333", hypobar: 1_000n },
        { wallet: "0x4444444444444444444444444444444444444444", hypobar: 10n },
      ],
      () => 22.0,
    );

    expect(cols.length).toBe(4);
    // Leader #1 stands straight behind Room at 270° (0, -36), width 5 m
    expect(cols[0]!.x).toBeCloseTo(0, 5);
    expect(cols[0]!.z).toBeCloseTo(-BAR_RINGS[0], 5);
    expect(cols[0]!.width).toBe(5.0);
    expect(cols[0]!.isLeader).toBe(true);
    expect(cols[0]!.floors).toBe(13); // ceil(9 * 1.4) = 13

    // #2 stands on outer ring r = 43 m (since n = 4 > 3 and i = 1 is odd), width 3.6 m
    expect(Math.hypot(cols[1]!.x, cols[1]!.z)).toBeCloseTo(BAR_RINGS[1], 5);
    expect(cols[1]!.width).toBe(3.6);
    expect(cols[2]!.width).toBe(3.6);
    expect(Math.hypot(cols[2]!.x, cols[2]!.z)).toBeCloseTo(BAR_RINGS[0], 5);
  });

  it("resolves circle & oriented-box collisions cleanly and keeps Arrival & Room doorway walkable", () => {
    const sun = registry.get(SUNFLOWER_QING)!;
    const hf = JuliaHeightfield.forTerritory(sun, 33);
    const layout = buildCoreLayout(
      sun,
      DeepField.forTerritory(sun),
      hf,
      registry.getDevelopment(SUNFLOWER_QING),
    );

    // Arrival point, Room doorway (+Z), and Heart center (0, 0) are all walkable
    expect(isWalkablePoint(ARRIVAL_XZ.x, ARRIVAL_XZ.z, layout.solids)).toBe(true);
    expect(isWalkablePoint(0, ROOM_RADIUS_M, layout.solids)).toBe(true);
    expect(isWalkablePoint(0, 0, layout.solids)).toBe(true);

    // Walking straight into Rod Pylon (-9, 0) gets pushed outside r = 0.95 + 0.3 = 1.25 m
    const hitPylon = resolveMovement(
      { x: -12, z: 0 },
      { x: -9, z: 0 },
      PLAYER_CAPSULE_RADIUS,
      layout.solids,
    );
    expect(hitPylon.collided).toBe(true);
    expect(hitPylon.hitIds).toContain("pylon_rod");
    expect(Math.hypot(hitPylon.x - -9, hitPylon.z)).toBeGreaterThanOrEqual(1.249);

    // Walking into angled OBB (Sunny's Pub solid block) cannot enter interior
    const hitPub = resolveMovement(
      { x: layout.arcadeFront.doorX, z: layout.arcadeFront.doorZ },
      { x: layout.arcadeFront.centerX, z: layout.arcadeFront.centerZ },
      PLAYER_CAPSULE_RADIUS,
      layout.solids,
    );
    expect(hitPub.collided).toBe(true);
    expect(hitPub.hitIds).toContain("arcade_front");

    // Border boundary clamps at ±WORLD_WALKABLE_HALF_M
    const hitBorder = resolveMovement(
      { x: 356, z: 0 },
      { x: 400, z: 0 },
      PLAYER_CAPSULE_RADIUS,
      [],
    );
    expect(hitBorder.collided).toBe(true);
    expect(hitBorder.x).toBe(WORLD_WALKABLE_HALF_M);

    // Rotated OBB slide test
    const box = makeObbFromForward("slab", 0, 0, 4, 1, Math.SQRT1_2, Math.SQRT1_2);
    const res = resolveMovement({ x: 3, z: 3 }, { x: 0, z: 0 }, 0.3, [box]);
    expect(res.collided).toBe(true);
    expect(isWalkablePoint(res.x, res.z, [box], 0.299)).toBe(true);

    // Interaction zones detect exact triggers
    expect(zoneAt(-9, 2, layout)?.kind).toBe("su");
    expect(zoneAt(0, 0, layout)?.kind).toBe("beat");
    expect(zoneAt(0, 6.2, layout)?.kind).toBe("room");
    expect(zoneAt(-25, 17, layout)?.kind).toBe("void");
    expect(zoneAt(0, -11, layout)?.kind).toBe("world");
    expect(zoneAt(layout.arcadeFront.doorX, layout.arcadeFront.doorZ, layout)?.kind).toBe("pub");
    expect(zoneAt(STEWARD_XZ.x, STEWARD_XZ.z + 1.5, layout)?.kind).toBe("steward");
    expect(zoneAt(ARRIVAL_XZ.x, ARRIVAL_XZ.z, layout)).toBeNull();
  });
});
