import { describe, expect, it } from "vitest";
import {
  ARCADE_CARD_XZ,
  ARCADE_DANCE_FLOOR,
  ARCADE_DJ_XZ,
  ARCADE_EXIT,
  ARCADE_HX,
  ARCADE_HZ,
  ARCADE_POOL_XZ,
  ARCADE_SPAWN,
  FLAT_INTERIOR_GROUND,
  HALL_BOARD_Z,
  HALL_CONSOLES,
  HALL_EMBLEM_SIZE,
  HALL_EXIT,
  HALL_HALF,
  HALL_SPAWN,
  PUB_COUNTER_Z,
  PUB_EXIT,
  PUB_FRONT_Z,
  PUB_ORDER_X,
  PUB_ORDER_Z,
  PUB_SPAWN,
  PUB_TG_TV,
  SUNNY_PUB_ROOM_KEY,
  VOID_CONTRACT_ADDRESS,
  VOID_EXIT,
  VOID_MONOLITH_SPEC,
  VOID_ORBIT_RINGS,
  VOID_PLATFORM_R,
  VOID_ROOM_KEY,
  VOID_SEAL_SPEC,
  VOID_SEVEN_SCENES,
  VOID_SPAWN,
  VOID_TERMINAL_SPEC,
  buildQingHallSpec,
  buildRaveArcadeSpec,
  buildRoomCipherPuzzle,
  buildSunnyPubSpec,
  buildVoidPlaceSpec,
  computeRaveStyle,
  interiorZoneAt,
  isInPubBarZone,
} from "@/world/interiors";
import { ILLINOIS_QING, RATKING_QING, type TerritoryRecord } from "@/world/registry";
import { isWalkablePoint, resolveMovement } from "@/world/collision";
import { LocalPlayerSim } from "@/sim/localPlayer";

const SAMPLE_ILLINOIS: TerritoryRecord = {
  address: ILLINOIS_QING,
  asset: "0x1111111111111111111111111111111111111111",
  block: 22900000,
  bouncer_divisor: "100",
  cover_charge: "0",
  creator: "0x2222222222222222222222222222222222222222",
  entropy: "953467954114363",
  gwat: false,
  lat: 40.0,
  lat_word: "0".repeat(64),
  lon: -89.0,
  lon_word: "0".repeat(64),
  name: "Illinois Coin QING",
  symbol: "qIL",
  waat: "12345678901234567890",
};

const SAMPLE_RATKING: TerritoryRecord = {
  ...SAMPLE_ILLINOIS,
  address: RATKING_QING,
  name: "RatKing QING",
  symbol: "qRK",
  entropy: "420691337953467954114363",
  cover_charge: "1000000000000000000",
};

describe("Sunny's Pub interior (interiors.ts)", () => {
  const pub = buildSunnyPubSpec();

  it("matches exact dysnomia-game room key, floor_y = 0.0, spawn, exit, and TV coordinates", () => {
    expect(pub.roomKey).toBe("0x2b78b345880807ac9be28c1309ab55d6fa8796de/pub");
    expect(SUNNY_PUB_ROOM_KEY).toBe(pub.roomKey);
    expect(pub.floorY).toBe(0.0);
    expect(FLAT_INTERIOR_GROUND.heightAt(3.5, -2.1)).toBe(0.0);

    expect(pub.bounds.roomMinX).toBe(-10.0);
    expect(pub.bounds.roomMaxX).toBe(10.0);
    expect(pub.bounds.roomMinZ).toBe(-8.0);
    expect(pub.bounds.roomMaxZ).toBe(8.0);
    expect(pub.bounds.streetMinX).toBe(-7.5);
    expect(pub.bounds.streetMaxX).toBe(7.5);
    expect(pub.bounds.streetMaxZ).toBe(17.6);
    expect(pub.bounds.doorGapHalfW).toBe(1.1);

    expect(pub.spawn).toEqual({ x: 0.0, y: 0.0, z: 14.0, wireYaw: Math.PI });
    expect(pub.exit).toEqual({ x: 0.0, z: 16.2, radius: 2.2 });
    expect(pub.telegramTv.x).toBeCloseTo(9.79, 2);
    expect(pub.telegramTv.z).toBeCloseTo(-4.9, 2);
    expect(PUB_TG_TV.x).toBeCloseTo(9.79, 2);
    expect(PUB_ORDER_X).toBe(-1.0);
    expect(PUB_ORDER_Z).toBeCloseTo(-4.25, 2);
  });

  it("allows walking cleanly from street spawn through the z = 8 doorway into the pub at exact y = 0.0", () => {
    const sim = new LocalPlayerSim();
    sim.spawnAt(PUB_SPAWN.x, PUB_SPAWN.z, FLAT_INTERIOR_GROUND, PUB_SPAWN.wireYaw);

    expect(sim.y).toBe(0.0);
    expect(sim.wireYaw).toBeCloseTo(Math.PI, 5);
    expect(isWalkablePoint(0, 14.0, pub.solids, 0.3, pub.halfBound)).toBe(true);
    expect(isWalkablePoint(0, PUB_FRONT_Z, pub.solids, 0.3, pub.halfBound)).toBe(true);
    expect(isWalkablePoint(PUB_ORDER_X, PUB_ORDER_Z, pub.solids, 0.3, pub.halfBound)).toBe(true);

    for (let i = 0; i < 120; i++) {
      sim.step(
        1 / 60,
        { moveDirX: 0, moveDirZ: -1, sprint: false, crouch: false, jumpPressed: false },
        FLAT_INTERIOR_GROUND,
        pub.solids,
        pub.halfBound,
      );
    }

    expect(sim.z).toBeLessThan(6.0);
    expect(Math.abs(sim.x)).toBeLessThan(0.5);
    expect(sim.y).toBe(0.0);
    expect(sim.toWireState().pos.y).toBe(0.0);
  });

  it("blocks walking through solid walls, facade wings, bar counter, pool table, and card table", () => {
    const hitFacade = resolveMovement(
      { x: 3.0, z: 9.0 },
      { x: 3.0, z: 7.0 },
      0.3,
      pub.solids,
      pub.halfBound,
    );
    expect(hitFacade.collided).toBe(true);
    expect(hitFacade.z).toBeGreaterThan(PUB_FRONT_Z);

    const hitBar = resolveMovement(
      { x: -1.0, z: -4.2 },
      { x: -1.0, z: -6.2 },
      0.3,
      pub.solids,
      pub.halfBound,
    );
    expect(hitBar.collided).toBe(true);
    expect(hitBar.z).toBeGreaterThan(PUB_COUNTER_Z);

    expect(isWalkablePoint(4.0, 1.8, pub.solids, 0.3, pub.halfBound)).toBe(false);
    expect(isWalkablePoint(-3.6, 3.2, pub.solids, 0.3, pub.halfBound)).toBe(false);

    const hitNorth = resolveMovement(
      { x: 0, z: -3.5 },
      { x: 0, z: -9.5 },
      0.3,
      pub.solids,
      pub.halfBound,
    );
    expect(hitNorth.collided).toBe(true);
    expect(hitNorth.z).toBeGreaterThan(-8.0);
  });

  it("triggers exact interactive zones for exit, bar menu, Telegram TV, tables, and cabinets", () => {
    expect(interiorZoneAt(PUB_EXIT.x, PUB_EXIT.z, pub)?.kind).toBe("place_exit");
    expect(interiorZoneAt(PUB_ORDER_X, PUB_ORDER_Z, pub)?.kind).toBe("bar_menu");
    expect(isInPubBarZone(PUB_ORDER_X, PUB_ORDER_Z)).toBe(true);
    expect(isInPubBarZone(0, 14.0)).toBe(false);
    expect(interiorZoneAt(PUB_TG_TV.x - 1.2, PUB_TG_TV.z, pub)?.kind).toBe("telegram_tv");
    expect(interiorZoneAt(4.0, 3.4, pub)?.kind).toBe("pub_pool");
    expect(interiorZoneAt(-3.6, 4.7, pub)?.kind).toBe("pub_cards");
    expect(interiorZoneAt(-8.0, -2.6, pub)?.kind).toBe("pub_cabinet");
  });

  it("places Sunny bartender behind the bar using head: 'sunny'", () => {
    const sunny = pub.npcs.find((n) => n.id === "sunny");
    expect(sunny).toBeDefined();
    expect(sunny?.head).toBe("sunny");
    expect(sunny?.z).toBeLessThan(PUB_COUNTER_Z);
    expect(sunny?.y).toBeCloseTo(0.3, 3);
  });
});

describe("QING Hall interior (<qing>/hall)", () => {
  const hall = buildQingHallSpec(SAMPLE_ILLINOIS);

  it("matches exact dysnomia-game bounds, spawn, exit, North board, Julia inlay, consoles & 6 echo pedestals", () => {
    expect(hall.placeKind).toBe("hall");
    expect(hall.roomKey).toBe(`${ILLINOIS_QING}/hall`);
    expect(hall.floorY).toBe(0.0);
    expect(hall.bounds.half).toBe(10.0);
    expect(HALL_HALF).toBe(10.0);
    expect(hall.spawn).toEqual({ x: 0.0, y: 0.0, z: 5.5, wireYaw: Math.PI });
    expect(HALL_SPAWN.z).toBeCloseTo(5.5, 4);
    expect(hall.exit).toEqual({ x: 0.0, z: 9.2, radius: 2.0 });
    expect(HALL_EXIT.z).toBeCloseTo(9.2, 4);
    expect(hall.board.z).toBeCloseTo(-9.25, 4);
    expect(HALL_BOARD_Z).toBeCloseTo(-9.25, 4);
    expect(hall.emblem.size).toBe(7.6);
    expect(HALL_EMBLEM_SIZE).toBe(7.6);
    expect(hall.consoles.cipher).toEqual({ x: -3.2, z: 8.6 });
    expect(hall.consoles.doorInfo).toEqual({ x: 3.2, z: 8.6 });
    expect(HALL_CONSOLES.cipher.x).toBe(-3.2);
    expect(hall.echoSpots).toHaveLength(6);

    for (const spot of hall.echoSpots) {
      const r = Math.hypot(spot.x, spot.z - 0.5);
      expect(r).toBeCloseTo(5.4, 2);
    }
  });

  it("keeps spawn, floor inlay, and console approach spots walkable while blocking walls & consoles", () => {
    expect(isWalkablePoint(hall.spawn.x, hall.spawn.z, hall.solids, 0.3, hall.halfBound)).toBe(true);
    expect(isWalkablePoint(0, 0, hall.solids, 0.3, hall.halfBound)).toBe(true);
    expect(isWalkablePoint(0, 9.2, hall.solids, 0.3, hall.halfBound)).toBe(true);
    expect(isWalkablePoint(-3.2, 7.6, hall.solids, 0.3, hall.halfBound)).toBe(true);
    expect(isWalkablePoint(3.2, 7.6, hall.solids, 0.3, hall.halfBound)).toBe(true);

    // Consoles are solid
    expect(isWalkablePoint(-3.2, 8.6, hall.solids, 0.3, hall.halfBound)).toBe(false);
    expect(isWalkablePoint(3.2, 8.6, hall.solids, 0.3, hall.halfBound)).toBe(false);

    // Board backing stops walking into the North wall at z = -9.1
    const hitNorth = resolveMovement({ x: 0, z: -7.5 }, { x: 0, z: -11.0 }, 0.3, hall.solids, hall.halfBound);
    expect(hitNorth.collided).toBe(true);
    expect(hitNorth.z).toBeGreaterThan(-9.2);

    // Interactive zones & deterministic Room Cipher puzzle
    expect(interiorZoneAt(0, 9.2, hall)?.kind).toBe("place_exit");
    expect(interiorZoneAt(0, -6.8, hall)?.kind).toBe("hall_board");
    expect(interiorZoneAt(-3.2, 7.6, hall)?.kind).toBe("hall_cipher");
    expect(interiorZoneAt(3.2, 7.6, hall)?.kind).toBe("hall_door_console");

    const puzzle = buildRoomCipherPuzzle(SAMPLE_ILLINOIS);
    expect(puzzle.options).toHaveLength(3);
    expect(puzzle.options[puzzle.answerIndex]).toBe(puzzle.exponent);
  });
});

describe("Rave Arcade interior (<qing>/arcade)", () => {
  const arcade = buildRaveArcadeSpec(SAMPLE_RATKING);

  it("matches exact bounds, spawn, exit, 10 West + 9 East cabinets, dance floor, DJ & tables", () => {
    expect(arcade.placeKind).toBe("arcade");
    expect(arcade.roomKey).toBe(`${RATKING_QING}/arcade`);
    expect(arcade.floorY).toBe(0.0);
    expect(arcade.bounds.hx).toBe(12.0);
    expect(arcade.bounds.hz).toBe(10.0);
    expect(ARCADE_HX).toBe(12.0);
    expect(ARCADE_HZ).toBe(10.0);
    expect(arcade.spawn).toEqual({ x: 0.0, y: 0.0, z: 7.4, wireYaw: Math.PI });
    expect(ARCADE_SPAWN.z).toBeCloseTo(7.4, 4);
    expect(arcade.exit).toEqual({ x: 0.0, z: 9.4, radius: 1.8 });
    expect(ARCADE_EXIT.z).toBeCloseTo(9.4, 4);

    expect(arcade.danceFloor).toEqual({ minX: -6.0, maxX: 6.0, minZ: -6.4, maxZ: 1.6 });
    expect(ARCADE_DANCE_FLOOR.minZ).toBeCloseTo(-6.4, 4);
    expect(arcade.stage.djX).toBe(0.0);
    expect(arcade.stage.djZ).toBeCloseTo(-8.2, 4);
    expect(ARCADE_DJ_XZ.z).toBeCloseTo(-8.2, 4);
    expect(arcade.poolTable.x).toBeCloseTo(-5.6, 4);
    expect(arcade.poolTable.z).toBeCloseTo(5.4, 4);
    expect(ARCADE_POOL_XZ.x).toBe(-5.6);
    expect(arcade.cardTable.x).toBeCloseTo(5.8, 4);
    expect(arcade.cardTable.z).toBeCloseTo(5.4, 4);
    expect(ARCADE_CARD_XZ.x).toBe(5.8);

    const westCabs = arcade.cabinets.filter((c) => c.wall === "west");
    const eastCabs = arcade.cabinets.filter((c) => c.wall === "east");
    expect(westCabs).toHaveLength(10);
    expect(eastCabs).toHaveLength(9);
    expect(arcade.cabinets).toHaveLength(19);

    for (let i = 0; i < westCabs.length; i++) {
      expect(westCabs[i]!.x).toBeCloseTo(-11.3, 4);
      expect(westCabs[i]!.z).toBeCloseTo(-6.6 + i * 1.25, 2);
      expect(westCabs[i]!.cutaway).toBe(false);
    }
    for (let i = 0; i < eastCabs.length; i++) {
      expect(eastCabs[i]!.x).toBeCloseTo(11.3, 4);
      expect(eastCabs[i]!.z).toBeCloseTo(-6.6 + i * 1.25, 2);
      // Standing Law §3.11: East-wall cabinets MUST render cutaway-height!
      expect(eastCabs[i]!.cutaway).toBe(true);
    }
  });

  it("derives deterministic territory-seeded RaveStyle and keeps dance floor walkable", () => {
    const s1 = computeRaveStyle(SAMPLE_RATKING);
    const s2 = computeRaveStyle(SAMPLE_RATKING);
    const sOther = computeRaveStyle(SAMPLE_ILLINOIS);
    expect(s1).toEqual(s2);
    expect(s1.bpm).toBeGreaterThanOrEqual(120);
    expect(s1.bpm).toBeLessThanOrEqual(128);
    expect(s1.crowdSeed).not.toBe(sOther.crowdSeed);

    expect(isWalkablePoint(arcade.spawn.x, arcade.spawn.z, arcade.solids, 0.3, arcade.halfBound)).toBe(true);
    expect(isWalkablePoint(0, -2.0, arcade.solids, 0.3, arcade.halfBound)).toBe(true);
    expect(isWalkablePoint(-5.6, 5.4, arcade.solids, 0.3, arcade.halfBound)).toBe(false);
    expect(isWalkablePoint(5.8, 5.4, arcade.solids, 0.3, arcade.halfBound)).toBe(false);
    expect(isWalkablePoint(0, -8.5, arcade.solids, 0.3, arcade.halfBound)).toBe(false);

    expect(interiorZoneAt(0, 9.4, arcade)?.kind).toBe("place_exit");
    expect(interiorZoneAt(-10.0, -6.6, arcade)?.kind).toBe("arcade_cabinet");
    expect(interiorZoneAt(10.0, -6.6, arcade)?.kind).toBe("arcade_cabinet");
    expect(interiorZoneAt(-5.6, 6.8, arcade)?.kind).toBe("arcade_pool");
    expect(interiorZoneAt(5.8, 6.8, arcade)?.kind).toBe("arcade_cards");
  });
});

describe("The Void global sanctuary (0x965b…ff08/void)", () => {
  const voidPlace = buildVoidPlaceSpec("RatKing QING");

  it("matches exact global room key, r = 9.0 m glass disc, monolith, seal, terminal & 3 orbit rings", () => {
    expect(voidPlace.placeKind).toBe("void");
    expect(voidPlace.roomKey).toBe("0x965b0d74591bf30327075a247c47dbf487dcff08/void");
    expect(VOID_ROOM_KEY).toBe(`${VOID_CONTRACT_ADDRESS}/void`);
    expect(voidPlace.floorY).toBe(0.0);
    expect(voidPlace.platformRadius).toBe(9.0);
    expect(voidPlace.circleBoundRadius).toBe(9.0);
    expect(VOID_PLATFORM_R).toBe(9.0);
    expect(voidPlace.spawn).toEqual({ x: 0.0, y: 0.0, z: 3.5, wireYaw: Math.PI });
    expect(VOID_SPAWN.z).toBe(3.5);
    expect(voidPlace.exit).toEqual({ x: 0.0, z: 7.8, radius: 2.0 });
    expect(VOID_EXIT.z).toBeCloseTo(7.8, 4);

    expect(voidPlace.monolith.x).toBe(0.0);
    expect(voidPlace.monolith.z).toBe(-3.0);
    expect(VOID_MONOLITH_SPEC.z).toBe(-3.0);
    expect(voidPlace.seal.x).toBeCloseTo(-5.6, 4);
    expect(voidPlace.seal.z).toBeCloseTo(1.2, 4);
    expect(VOID_SEAL_SPEC.x).toBe(-5.6);
    expect(voidPlace.terminal.x).toBeCloseTo(5.6, 4);
    expect(voidPlace.terminal.z).toBeCloseTo(1.2, 4);
    expect(VOID_TERMINAL_SPEC.x).toBe(5.6);

    expect(voidPlace.orbitRings.map((r) => r.radius)).toEqual([12.5, 19.0, 27.0]);
    expect(VOID_ORBIT_RINGS).toHaveLength(3);
    expect(VOID_SEVEN_SCENES).toHaveLength(7);
  });

  it("enforces exact circular r = 9.0 m boundary clamp in resolveMovement and LocalPlayerSim at y = 0.0", () => {
    expect(
      isWalkablePoint(
        voidPlace.spawn.x,
        voidPlace.spawn.z,
        voidPlace.solids,
        0.3,
        voidPlace.halfBound,
        voidPlace.circleBoundRadius,
      ),
    ).toBe(true);

    // Corner at (7.5, 7.5) is inside square [-9, 9] but OUTSIDE circle r = 9.0 (hypot = 10.6 m)!
    expect(
      isWalkablePoint(7.5, 7.5, voidPlace.solids, 0.3, voidPlace.halfBound, voidPlace.circleBoundRadius),
    ).toBe(false);

    // Sprint diagonally NE toward the rim using LocalPlayerSim
    const sim = new LocalPlayerSim();
    sim.spawnAt(voidPlace.spawn.x, voidPlace.spawn.z, FLAT_INTERIOR_GROUND, voidPlace.spawn.wireYaw);
    for (let i = 0; i < 120; i++) {
      sim.step(
        1 / 60,
        { moveDirX: 1, moveDirZ: -1, sprint: true, crouch: false, jumpPressed: false },
        FLAT_INTERIOR_GROUND,
        voidPlace.solids,
        voidPlace.halfBound,
        voidPlace.circleBoundRadius,
      );
    }

    const r = Math.hypot(sim.x, sim.z);
    expect(r).toBeLessThanOrEqual(VOID_PLATFORM_R - 0.3 + 1e-4);
    expect(r).toBeGreaterThan(8.2);
    expect(sim.y).toBe(0.0);
    expect(sim.toWireState().pos.y).toBe(0.0);

    // Solid Monolith, Seal, and Terminal block overlap
    expect(
      isWalkablePoint(0, -3.0, voidPlace.solids, 0.3, voidPlace.halfBound, voidPlace.circleBoundRadius),
    ).toBe(false);
    expect(
      isWalkablePoint(-5.6, 1.2, voidPlace.solids, 0.3, voidPlace.halfBound, voidPlace.circleBoundRadius),
    ).toBe(false);
    expect(
      isWalkablePoint(5.6, 1.2, voidPlace.solids, 0.3, voidPlace.halfBound, voidPlace.circleBoundRadius),
    ).toBe(false);

    // Interactive zones
    expect(interiorZoneAt(0, 7.8, voidPlace)?.kind).toBe("place_exit");
    expect(interiorZoneAt(0, -1.4, voidPlace)?.kind).toBe("void_monolith");
    expect(interiorZoneAt(-4.5, 1.2, voidPlace)?.kind).toBe("void_seal");
    expect(interiorZoneAt(4.5, 1.2, voidPlace)?.kind).toBe("void_terminal");
  });
});
