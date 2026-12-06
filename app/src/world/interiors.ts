/**
 * Deterministic Interior Place Models (`floor_y = 0.0`, exact `dysnomia-game`
 * parity) — projection-agnostic, zero PixiJS/DOM dependencies.
 *
 * Implements all 4 walk-in interior places matching `dysnomia-game` (`v0.9.7`):
 *  1. **Sunny's Pub** (`0x2b78b345880807ac9be28c1309ab55d6fa8796de/pub`)
 *  2. **QING Hall** (`<qing>/hall`) — `scripts/places/qing_hall.gd`
 *  3. **Rave Arcade** (`<qing>/arcade`) — `scripts/places/arcade_place.gd` + `rave_hall.gd` + `rave_style.gd`
 *  4. **The Void** (`0x965b0d74591bf30327075a247c47dbf487dcff08/void`, global) — `scripts/places/void_place.gd`
 */

import { SUNFLOWER_QING, type TerritoryRecord } from "./registry";
import { makeObbFromForward, type SolidShape } from "./collision";
import { DeepField, type RgbTuple } from "./deepField";
import { clamp, lerp } from "./heightfield";
import {
  Outfits,
  hash32,
  type BodyKind,
  type HeadKind,
  type OutfitKind,
} from "./avatars";

export type PlaceKind = "pub" | "hall" | "arcade" | "void";

export type InteriorInteractKind =
  | "bar_menu"
  | "telegram_tv"
  | "pub_cabinet"
  | "pub_pool"
  | "pub_cards"
  | "hall_board"
  | "hall_cipher"
  | "hall_door_console"
  | "hall_echo"
  | "arcade_cabinet"
  | "arcade_pool"
  | "arcade_cards"
  | "arcade_credits"
  | "arcade_dj"
  | "void_monolith"
  | "void_seal"
  | "void_terminal"
  | "void_echo"
  | "place_exit";

export interface InteriorInteractZone {
  readonly id: string;
  readonly kind: InteriorInteractKind;
  readonly keyHint: string;
  readonly title: string;
  readonly prompt: string;
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  readonly meta?: string;
}

export interface InteriorSpawn {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly wireYaw: number;
}

export interface InteriorExit {
  readonly x: number;
  readonly z: number;
  readonly radius: number;
}

export interface EchoSpotSpec {
  readonly index: number;
  readonly x: number;
  readonly z: number;
  readonly wireYaw: number;
}

export interface PubDrinkSpec {
  readonly id: string;
  readonly name: string;
  readonly sig: string;
  readonly priceText: string;
  readonly blurb: string;
  readonly colorHex: string;
}

export interface PubCabinetSpec {
  readonly id: string;
  readonly title: string;
  readonly blurb: string;
  readonly x: number;
  readonly z: number;
  readonly accentHex: string;
}

export interface PubNpcSpec {
  readonly id: string;
  readonly name: string;
  readonly head: HeadKind;
  readonly body: BodyKind;
  readonly outfit: OutfitKind;
  readonly outfitSeed: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly wireYaw: number;
  readonly seated: boolean;
  readonly waypoints?: ReadonlyArray<{ readonly x: number; readonly z: number }>;
}

export interface SunnyPubSpec {
  readonly placeKind: "pub";
  readonly qingAddress: string;
  readonly roomKey: string;
  readonly title: string;
  readonly subtitle: string;
  readonly floorY: number; // EXACT 0.0 (AGENTS.md §3.5)
  readonly halfBound: number;
  readonly circleBoundRadius?: undefined;
  readonly bounds: {
    readonly roomMinX: number;
    readonly roomMaxX: number;
    readonly roomMinZ: number;
    readonly roomMaxZ: number;
    readonly streetMinX: number;
    readonly streetMaxX: number;
    readonly streetMaxZ: number;
    readonly wallHeight: number;
    readonly cutawayHeight: number;
    readonly doorGapHalfW: number;
  };
  readonly spawn: InteriorSpawn;
  readonly exit: InteriorExit;
  readonly bar: {
    readonly x0: number;
    readonly x1: number;
    readonly z: number;
    readonly height: number;
    readonly backCounterZ: number;
    readonly platformH: number;
    readonly orderX: number;
    readonly orderZ: number;
    readonly stools: ReadonlyArray<{ readonly x: number; readonly z: number }>;
  };
  readonly telegramTv: {
    readonly x: number;
    readonly y: number;
    readonly z: number;
  };
  readonly poolTable: {
    readonly x: number;
    readonly z: number;
    readonly width: number;
    readonly depth: number;
    readonly height: number;
  };
  readonly cardTable: {
    readonly x: number;
    readonly z: number;
    readonly radius: number;
    readonly height: number;
  };
  readonly booths: readonly number[];
  readonly boothX: number;
  readonly lounges: ReadonlyArray<{ readonly x: number; readonly z: number }>;
  readonly hightops: ReadonlyArray<{ readonly x: number; readonly z: number }>;
  readonly barrelTable: { readonly x: number; readonly z: number };
  readonly cabinets: readonly PubCabinetSpec[];
  readonly drinks: readonly PubDrinkSpec[];
  readonly sunnyStops: ReadonlyArray<{ readonly x: number; readonly z: number }>;
  readonly npcs: readonly PubNpcSpec[];
  readonly solids: readonly SolidShape[];
  readonly interactZones: readonly InteriorInteractZone[];
}

export interface QingHallSpec {
  readonly placeKind: "hall";
  readonly qingAddress: string;
  readonly territoryName: string;
  readonly territorySymbol: string;
  readonly foundingBlock: number;
  readonly coverCharge: string;
  readonly roomKey: string;
  readonly title: string;
  readonly subtitle: string;
  readonly floorY: number; // EXACT 0.0
  readonly halfBound: number;
  readonly circleBoundRadius?: undefined;
  readonly bounds: {
    readonly half: number;
    readonly wallHeight: number;
    readonly cutawayHeight: number;
    readonly doorHalfW: number;
  };
  readonly spawn: InteriorSpawn;
  readonly exit: InteriorExit;
  readonly board: {
    readonly z: number;
    readonly width: number;
    readonly centerY: number;
    readonly height: number;
  };
  readonly emblem: {
    readonly size: number;
  };
  readonly consoles: {
    readonly cipher: { readonly x: number; readonly z: number };
    readonly doorInfo: { readonly x: number; readonly z: number };
  };
  readonly columns: ReadonlyArray<{ readonly x: number; readonly z: number }>;
  readonly echoSpots: readonly EchoSpotSpec[];
  readonly primaryHex: string;
  readonly secondaryHex: string;
  readonly solids: readonly SolidShape[];
  readonly interactZones: readonly InteriorInteractZone[];
}

export type RaveFloorPattern = "checker" | "ripple" | "sparkle" | "bars";
export type RaveWallPattern = "stripes" | "splatter" | "hypobar" | "circuit";

export interface RaveStyleSpec {
  readonly uvHex: readonly [string, string, string];
  readonly uvUint: readonly [number, number, number];
  readonly blacklightHex: string;
  readonly bpm: number;
  readonly root: number;
  readonly groove: number;
  readonly floorPattern: RaveFloorPattern;
  readonly wallPattern: RaveWallPattern;
  readonly laserCount: number;
  readonly djHead: HeadKind;
  readonly crowdSeed: number;
}

export interface ArcadeCatalogEntry {
  readonly id: string;
  readonly title: string;
  readonly blurb: string;
  readonly kind: "game" | "cartridge";
  readonly cartType?: "game" | "sprite";
  readonly playable: boolean;
}

export interface ArcadeCabinetPlacement {
  readonly entry: ArcadeCatalogEntry;
  readonly wall: "west" | "east";
  readonly index: number;
  readonly x: number;
  readonly z: number;
  readonly playX: number;
  readonly playZ: number;
  readonly cutaway: boolean; // true on East wall (AGENTS.md §3.11)
  readonly accentHex: string;
}

export interface RaveDancerSpec {
  readonly id: string;
  readonly head: HeadKind;
  readonly body: BodyKind;
  readonly outfit: OutfitKind;
  readonly outfitSeed: number;
  readonly x: number;
  readonly z: number;
  readonly phase: number;
  readonly accentHex: string;
  readonly roamer: boolean;
}

export interface RaveArcadeSpec {
  readonly placeKind: "arcade";
  readonly qingAddress: string;
  readonly territoryName: string;
  readonly roomKey: string;
  readonly title: string;
  readonly subtitle: string;
  readonly floorY: number; // EXACT 0.0
  readonly halfBound: number;
  readonly circleBoundRadius?: undefined;
  readonly bounds: {
    readonly hx: number;
    readonly hz: number;
    readonly wallHeight: number;
    readonly cutawayHeight: number;
    readonly doorHalfW: number;
  };
  readonly spawn: InteriorSpawn;
  readonly exit: InteriorExit;
  readonly style: RaveStyleSpec;
  readonly danceFloor: {
    readonly minX: number;
    readonly maxX: number;
    readonly minZ: number;
    readonly maxZ: number;
  };
  readonly stage: {
    readonly frontZ: number;
    readonly width: number;
    readonly height: number;
    readonly boothX: number;
    readonly boothZ: number;
    readonly djX: number;
    readonly djZ: number;
    readonly djHead: HeadKind;
    readonly djOutfit: OutfitKind;
    readonly djOutfitSeed: number;
    readonly speakers: ReadonlyArray<{ readonly x: number; readonly z: number }>;
  };
  readonly creditsCounter: {
    readonly x: number;
    readonly z: number;
    readonly width: number;
    readonly depth: number;
  };
  readonly poolTable: {
    readonly x: number;
    readonly z: number;
    readonly width: number;
    readonly depth: number;
    readonly height: number;
  };
  readonly cardTable: {
    readonly x: number;
    readonly z: number;
    readonly radius: number;
    readonly height: number;
  };
  readonly cabinets: readonly ArcadeCabinetPlacement[];
  readonly dancers: readonly RaveDancerSpec[];
  readonly echoSpots: readonly EchoSpotSpec[];
  readonly solids: readonly SolidShape[];
  readonly interactZones: readonly InteriorInteractZone[];
}

export interface VoidOrbitRingSpec {
  readonly radius: number;
  readonly height: number;
  readonly maxLines: number;
}

export interface VoidSceneEntry {
  readonly layer: string;
  readonly color: string;
  readonly contracts: string;
  readonly title: string;
  readonly text: string;
  readonly look: string;
}

export interface VoidPlaceSpec {
  readonly placeKind: "void";
  readonly qingAddress: string; // VOID global contract address
  readonly returnTerritoryName: string;
  readonly roomKey: string;
  readonly title: string;
  readonly subtitle: string;
  readonly floorY: number; // EXACT 0.0
  readonly halfBound: number;
  readonly circleBoundRadius: number; // EXACT 9.0 m circular glass disc
  readonly platformRadius: number;
  readonly spawn: InteriorSpawn;
  readonly exit: InteriorExit;
  readonly monolith: {
    readonly x: number;
    readonly z: number;
    readonly width: number;
    readonly depth: number;
    readonly height: number;
  };
  readonly seal: {
    readonly x: number;
    readonly z: number;
    readonly radius: number;
  };
  readonly terminal: {
    readonly x: number;
    readonly z: number;
    readonly width: number;
    readonly depth: number;
  };
  readonly orbitRings: readonly VoidOrbitRingSpec[];
  readonly echoSpots: readonly EchoSpotSpec[];
  readonly solids: readonly SolidShape[];
  readonly interactZones: readonly InteriorInteractZone[];
}

export type InteriorSpec = SunnyPubSpec | QingHallSpec | RaveArcadeSpec | VoidPlaceSpec;

// --- Canonical Global Contracts & Room Keys ----------------------------------

export const VOID_CONTRACT_ADDRESS = "0x965b0d74591bf30327075a247c47dbf487dcff08";
export const FOMALHAUTE_CONTRACT_ADDRESS = "0x7ae73c498a308247be73688c09c96b3fd06ddb84";
export const VOID_ROOM_KEY = `${VOID_CONTRACT_ADDRESS}/void`;

export function hallRoomKey(qingAddress: string): string {
  return `${qingAddress.trim().toLowerCase()}/hall`;
}

export function arcadeRoomKey(qingAddress: string): string {
  return `${qingAddress.trim().toLowerCase()}/arcade`;
}

// --- Pure Flat Interior Ground Provider (`floor_y = 0.0`) --------------------

/** Pure flat-floor height provider (`floor_y = 0.0`) for `LocalPlayerSim`. */
export const FLAT_INTERIOR_GROUND = Object.freeze({
  heightAt(_x: number, _z: number): number {
    return 0.0;
  },
});

// =============================================================================
// 1. SUNNY'S PUB (`sunny_pub.gd` + `pub_room.gd` + `pub_life.gd`)
// =============================================================================

export const SUNNY_PUB_ROOM_KEY = `${SUNFLOWER_QING}/pub`;
export const PUB_HALF_W = 10.0;
export const PUB_BACK_Z = -8.0;
export const PUB_FRONT_Z = 8.0;
export const PUB_STREET_Z = 17.0;
export const PUB_STREET_BACK_Z = 17.6;
export const PUB_STREET_HALF_W = 7.5;
export const PUB_WALL_H = 5.0;
export const PUB_CUTAWAY_H = 0.45; // Knee-high front-wall cutaway (zero blind spots!)
export const PUB_DOOR_HALF_W = 1.1; // Doorway gap x ∈ [-1.1, +1.1] at z = 8.0

export const PUB_COUNTER_X0 = -5.5;
export const PUB_COUNTER_X1 = 3.5;
export const PUB_COUNTER_Z = -5.4;
export const PUB_COUNTER_H = 1.1;
export const PUB_BACK_COUNTER_Z = -7.45;
export const PUB_PLATFORM_H = 0.3;
export const PUB_ORDER_X = -1.0;
export const PUB_ORDER_Z = PUB_COUNTER_Z + 1.15; // -4.25

export const PUB_SPAWN: InteriorSpawn = Object.freeze({
  x: 0.0,
  y: 0.0,
  z: PUB_STREET_Z - 3.0, // 14.0
  wireYaw: Math.PI, // Facing North (-Z) toward front door
});

export const PUB_EXIT: InteriorExit = Object.freeze({
  x: 0.0,
  z: PUB_STREET_Z - 0.8, // 16.2
  radius: 2.2,
});

export const PUB_TG_TV = Object.freeze({
  x: PUB_HALF_W - 0.15 - 0.06, // 9.79 (IN_X - 0.06)
  y: 3.5,
  z: -4.9,
});

export const PUB_DRINKS: readonly PubDrinkSpec[] = [
  {
    id: "pi_shot",
    name: "Pi Shot",
    sig: "AFFECTION.Pi()",
    priceText: "1 Ⓐ",
    blurb: "AFFECTION.Pi(), neat.",
    colorHex: "#ffb82e",
  },
  {
    id: "rho_rocks",
    name: "Rho on the Rocks",
    sig: "AFFECTION.Rho()",
    priceText: "1 Ⓐ",
    blurb: "AFFECTION.Rho() over regolith ice.",
    colorHex: "#f2731a",
  },
  {
    id: "generator_lager",
    name: "Generator Lager",
    sig: "AFFECTION.Generate()",
    priceText: "1 Ⓐ",
    blurb: "AFFECTION.Generate(), drawn from the tap.",
    colorHex: "#ffad1f",
  },
  {
    id: "alpha_sour",
    name: "Alpha Sour",
    sig: "AFFECTION.Alpha(seed)",
    priceText: "1 Ⓐ",
    blurb: "AFFECTION.Alpha(seed), shaken with your lucky number.",
    colorHex: "#8cff4d",
  },
  {
    id: "beta_blocker",
    name: "Beta Blocker",
    sig: "AFFECTION.Beta(seed)",
    priceText: "1 Ⓐ",
    blurb: "AFFECTION.Beta(seed), long and blue.",
    colorHex: "#408cff",
  },
  {
    id: "upsilon_fizz",
    name: "Upsilon Fizz",
    sig: "AFFECTION.Upsilon(seed, phi)",
    priceText: "2 Ⓐ",
    blurb: "AFFECTION.Upsilon(seed, phi), with or without a twist of phi.",
    colorHex: "#ff4dd9",
  },
  {
    id: "house_su",
    name: "The House Su",
    sig: "CHEON.Su(QING)",
    priceText: "1 Ⓐ",
    blurb: "CHEON.Su(this QING): the one that grows your bars here, +1 YUE.",
    colorHex: "#ffd94d",
  },
];

export const SUNNY_IDLE_BARKS: readonly string[] = [
  "Welcome to Sunny's! Press E at the bar for AFFECTION on tap.",
  "Cold affection on the taps, hot cabinets on the West wall.",
  "AFFECTION pours mint into AFFECTION's own reserve — want your bars to grow? Order the House Su.",
  "Both 2D and 3D travelers share this exact pub room. Pull up a stool!",
  "Check the Telegram TV on the East wall to see what the pub channel is saying.",
];

/** Builds the complete, deterministic Sunny's Pub layout & collision map. */
export function buildSunnyPubSpec(): SunnyPubSpec {
  const solids: SolidShape[] = [];
  const wallT = 0.3;
  const inX = PUB_HALF_W - 0.15; // 9.85

  // 1. Perimeter walls (North, West, East)
  solids.push(
    makeObbFromForward("pub_wall_north", 0, PUB_BACK_Z, PUB_HALF_W * 2 + 0.4, wallT, 0, 1),
    makeObbFromForward(
      "pub_wall_west",
      -PUB_HALF_W,
      (PUB_FRONT_Z + PUB_BACK_Z) * 0.5,
      wallT,
      PUB_FRONT_Z - PUB_BACK_Z + 0.4,
      0,
      1,
    ),
    makeObbFromForward(
      "pub_wall_east",
      PUB_HALF_W,
      (PUB_FRONT_Z + PUB_BACK_Z) * 0.5,
      wallT,
      PUB_FRONT_Z - PUB_BACK_Z + 0.4,
      0,
      1,
    ),
  );

  // 2. South facade wall at z = +8.0 with open doorway gap x ∈ [-1.1, +1.1]
  const wingW = PUB_HALF_W - PUB_DOOR_HALF_W; // 8.9 m
  const wingCenter = (PUB_HALF_W + PUB_DOOR_HALF_W) * 0.5; // 5.55 m
  solids.push(
    makeObbFromForward("pub_facade_left", -wingCenter, PUB_FRONT_Z, wingW, 0.4, 0, 1),
    makeObbFromForward("pub_facade_right", wingCenter, PUB_FRONT_Z, wingW, 0.4, 0, 1),
  );

  // 3. Street planters flanking the front door: (±4.2, 8.75), 2.6 × 0.5 m
  solids.push(
    makeObbFromForward("pub_planter_left", -4.2, PUB_FRONT_Z + 0.75, 2.6, 0.5, 0, 1),
    makeObbFromForward("pub_planter_right", 4.2, PUB_FRONT_Z + 0.75, 2.6, 0.5, 0, 1),
  );

  // 4. Street side & back fences (x = ±7.5, z ∈ [8, 17.6]; back z = 17.6)
  const streetLen = PUB_STREET_BACK_Z - PUB_FRONT_Z; // 9.6 m
  const streetMidZ = (PUB_STREET_BACK_Z + PUB_FRONT_Z) * 0.5; // 12.8 m
  solids.push(
    makeObbFromForward("pub_street_west", -PUB_STREET_HALF_W, streetMidZ, 0.3, streetLen + 0.4, 0, 1),
    makeObbFromForward("pub_street_east", PUB_STREET_HALF_W, streetMidZ, 0.3, streetLen + 0.4, 0, 1),
    makeObbFromForward("pub_street_south", 0, PUB_STREET_BACK_Z, PUB_STREET_HALF_W * 2 + 0.4, 0.3, 0, 1),
  );

  // 5. Bar counter & duckboards behind bar
  const barLen = PUB_COUNTER_X1 - PUB_COUNTER_X0; // 9.0 m
  const barCx = (PUB_COUNTER_X0 + PUB_COUNTER_X1) * 0.5; // -1.0 m
  solids.push(
    makeObbFromForward("pub_bar_counter", barCx, PUB_COUNTER_Z + 0.05, barLen, 0.9, 0, 1),
    makeObbFromForward("pub_bar_deck", barCx, -6.75, barLen, 2.0, 0, 1),
  );

  // 6. Barrels at open bar end + barrel table by darts
  const barrelTable = { x: 7.0, z: -6.0 };
  solids.push(
    makeObbFromForward("pub_kegs", 4.85, -7.35, 1.8, 0.9, 0, 1),
    makeObbFromForward("pub_barrel_table", barrelTable.x, barrelTable.z, 0.75, 0.75, 0, 1),
  );

  // 7. Three Arcade Cabinets along West wall (x = -9.3, z = -2.6, -1.3, 0.0)
  const cabinets: PubCabinetSpec[] = [
    {
      id: "entropy_drift",
      title: "Entropy Drift",
      blurb: "Steer the probe, grab gold Fornax motes, dodge shards.",
      x: -PUB_HALF_W + 0.7,
      z: -2.6,
      accentHex: "#4de8ff",
    },
    {
      id: "void_lanes",
      title: "Void Lanes",
      blurb: "Catch true chat lines; dodge or flag the imposters.",
      x: -PUB_HALF_W + 0.7,
      z: -1.3,
      accentHex: "#ff66d9",
    },
    {
      id: "bar_raiser",
      title: "Bar Raiser",
      blurb: "Hold fire to grow the Hypobar; release on the gold Epibar mark.",
      x: -PUB_HALF_W + 0.7,
      z: 0.0,
      accentHex: "#ffd24d",
    },
  ];
  for (const cab of cabinets) {
    solids.push(makeObbFromForward(`pub_cab_${cab.id}`, cab.x, cab.z, 0.95, 0.85, 0, 1));
  }

  // 8. Two West-wall Booths (z = 3.3 and 5.7, boothX = -IN_X + 0.72 = -9.13)
  const booths = [3.3, 5.7];
  const boothX = -inX + 0.72;
  for (let i = 0; i < booths.length; i++) {
    solids.push(makeObbFromForward(`pub_booth_${i}`, boothX, booths[i]!, 1.4, 2.1, 0, 1));
  }

  // 9. Two Sofa Lounges flanking the entrance ((-4.6, 6.3) and (4.9, 6.3))
  const lounges = [
    { x: -4.6, z: 6.3 },
    { x: 4.9, z: 6.3 },
  ];
  for (let i = 0; i < lounges.length; i++) {
    const c = lounges[i]!;
    solids.push(
      makeObbFromForward(`pub_sofa_${i}_s`, c.x, c.z + 1.1, 1.85, 0.85, 0, 1),
      makeObbFromForward(`pub_sofa_${i}_n`, c.x, c.z - 1.1, 1.85, 0.85, 0, 1),
    );
  }

  // 10. Pool Table (4.0, 1.8) & Twenty-One Card Table (-3.6, 3.2)
  const poolTable = { x: 4.0, z: 1.8, width: 2.9, depth: 1.63, height: 0.8 };
  const cardTable = { x: -3.6, z: 3.2, radius: 1.04, height: 0.78 };
  solids.push(
    makeObbFromForward("pub_pool_table", poolTable.x, poolTable.z, poolTable.width, poolTable.depth, 0, 1),
    { kind: "circle", id: "pub_card_table", x: cardTable.x, z: cardTable.z, radius: cardTable.radius },
  );

  // 11. Bar stools
  const stools: Array<{ readonly x: number; readonly z: number }> = [];
  for (let x = PUB_COUNTER_X0 + 0.55; x < PUB_COUNTER_X1 - 0.3; x += 0.86) {
    if (Math.abs(x - PUB_ORDER_X) > 0.8) {
      stools.push({ x: Number(x.toFixed(2)), z: PUB_COUNTER_Z + 0.95 });
    }
  }

  // 12. High-top tables
  const hightops = [
    { x: -5.9, z: -1.7 },
    { x: 1.9, z: -1.9 },
  ];

  // 13. PubLife NPC cast (`pub_life.gd:51`)
  const sunnyStops = [
    { x: -3.2, z: -6.35 },
    { x: -1.0, z: -6.35 },
    { x: 1.6, z: -6.35 },
    { x: -4.6, z: -6.6 },
  ];
  const firstStool = stools[0] ?? { x: -4.95, z: -4.45 };
  const rightStool = stools[Math.max(0, stools.length - 2)] ?? { x: 2.0, z: -4.45 };
  const westLounge = lounges[0]!;
  const westHightop = hightops[0]!;

  const npcs: PubNpcSpec[] = [
    {
      id: "sunny",
      name: "Sunny",
      head: "sunny",
      body: "male",
      outfit: "formal",
      outfitSeed: 3,
      x: sunnyStops[1]!.x,
      y: PUB_PLATFORM_H,
      z: sunnyStops[1]!.z,
      wireYaw: 0,
      seated: false,
      waypoints: sunnyStops,
    },
    {
      id: "regular_bear",
      name: "",
      head: "bear",
      body: "female",
      outfit: "street",
      outfitSeed: 4,
      x: firstStool.x,
      y: 0.25,
      z: firstStool.z + 0.12,
      wireYaw: Math.PI,
      seated: true,
    },
    {
      id: "regular_fox",
      name: "",
      head: "fox",
      body: "male",
      outfit: "pilot",
      outfitSeed: 1,
      x: rightStool.x,
      y: 0.25,
      z: rightStool.z + 0.12,
      wireYaw: Math.atan2(0.4, -1),
      seated: true,
    },
    {
      id: "regular_frog",
      name: "",
      head: "frog",
      body: "male",
      outfit: "overalls",
      outfitSeed: 0,
      x: 3.95,
      y: 0,
      z: -4.55,
      wireYaw: Math.atan2(-1, 0.1),
      seated: false,
    },
    {
      id: "regular_cat",
      name: "",
      head: "cat",
      body: "female",
      outfit: "robe",
      outfitSeed: 2,
      x: westLounge.x - 0.35,
      y: 0,
      z: westLounge.z + 0.78,
      wireYaw: Math.PI,
      seated: true,
    },
    {
      id: "regular_rat",
      name: "",
      head: "rat",
      body: "male",
      outfit: "formal",
      outfitSeed: 4,
      x: westLounge.x + 0.35,
      y: 0,
      z: westLounge.z - 0.78,
      wireYaw: 0,
      seated: true,
    },
    {
      id: "regular_robot",
      name: "",
      head: "robot",
      body: "female",
      outfit: "longcoat",
      outfitSeed: 1,
      x: westHightop.x + 0.62,
      y: 0,
      z: westHightop.z + 0.15,
      wireYaw: Math.atan2(-1, -0.2),
      seated: false,
    },
    {
      id: "regular_dog",
      name: "",
      head: "dog",
      body: "male",
      outfit: "hoodie",
      outfitSeed: 2,
      x: 7.0,
      y: 0,
      z: -3.3,
      wireYaw: 0,
      seated: false,
      waypoints: [
        { x: 7.0, z: -3.3 },
        { x: 6.6, z: 0.2 },
        { x: 4.2, z: -0.4 },
        { x: 5.2, z: -4.4 },
      ],
    },
  ];

  // 14. Interactive zones inside Sunny's Pub
  const interactZones: InteriorInteractZone[] = [
    {
      id: "pub_exit",
      kind: "place_exit",
      keyHint: "E",
      title: "Exit to TehSunFlowrScioety",
      prompt: "Step back outside to TehSunFlowrScioety QING",
      x: PUB_EXIT.x,
      z: PUB_EXIT.z,
      radius: PUB_EXIT.radius,
    },
    {
      id: "pub_bar_order",
      kind: "bar_menu",
      keyHint: "E",
      title: "Sunny's Bar — AFFECTION on Tap",
      prompt: "Order at the bar · Sunny's Menu (AFFECTION on tap)",
      x: PUB_ORDER_X,
      z: PUB_ORDER_Z,
      radius: 1.85,
    },
    {
      id: "pub_tg_tv",
      kind: "telegram_tv",
      keyHint: "E",
      title: "Telegram Bridge TV",
      prompt: "Watch Sunny's Pub Telegram TV",
      x: PUB_TG_TV.x - 1.4,
      z: PUB_TG_TV.z,
      radius: 2.35,
    },
    {
      id: "pub_pool",
      kind: "pub_pool",
      keyHint: "E",
      title: "9-Foot Pool Table",
      prompt: "Play 8-Ball Pool (Solo Practice or Live NetMatch)",
      x: poolTable.x,
      z: poolTable.z,
      radius: 2.55,
    },
    {
      id: "pub_cards",
      kind: "pub_cards",
      keyHint: "E",
      title: "Twenty-One Card Table",
      prompt: "Play Twenty-One · Duel21 (Solo or Live NetMatch)",
      x: cardTable.x,
      z: cardTable.z,
      radius: 2.1,
    },
    ...cabinets.map(
      (cab): InteriorInteractZone => ({
        id: `pub_cab_${cab.id}`,
        kind: "pub_cabinet",
        keyHint: "E",
        title: `${cab.title} · Arcade Cabinet`,
        prompt: `Play ${cab.title} CRT & Daily Challenge`,
        x: cab.x + 1.2,
        z: cab.z,
        radius: 1.45,
        meta: cab.id,
      }),
    ),
  ];

  return {
    placeKind: "pub",
    qingAddress: SUNFLOWER_QING,
    roomKey: SUNNY_PUB_ROOM_KEY,
    title: "Sunny's Pub",
    subtitle: "TehSunFlowrScioety QING · Bar · Arcade · Pool · Cards · Telegram TV",
    floorY: 0.0,
    halfBound: 20.0,
    bounds: {
      roomMinX: -PUB_HALF_W,
      roomMaxX: PUB_HALF_W,
      roomMinZ: PUB_BACK_Z,
      roomMaxZ: PUB_FRONT_Z,
      streetMinX: -PUB_STREET_HALF_W,
      streetMaxX: PUB_STREET_HALF_W,
      streetMaxZ: PUB_STREET_BACK_Z,
      wallHeight: PUB_WALL_H,
      cutawayHeight: PUB_CUTAWAY_H,
      doorGapHalfW: PUB_DOOR_HALF_W,
    },
    spawn: PUB_SPAWN,
    exit: PUB_EXIT,
    bar: {
      x0: PUB_COUNTER_X0,
      x1: PUB_COUNTER_X1,
      z: PUB_COUNTER_Z,
      height: PUB_COUNTER_H,
      backCounterZ: PUB_BACK_COUNTER_Z,
      platformH: PUB_PLATFORM_H,
      orderX: PUB_ORDER_X,
      orderZ: PUB_ORDER_Z,
      stools,
    },
    telegramTv: PUB_TG_TV,
    poolTable,
    cardTable,
    booths,
    boothX,
    lounges,
    hightops,
    barrelTable,
    cabinets,
    drinks: PUB_DRINKS,
    sunnyStops,
    npcs,
    solids,
    interactZones,
  };
}

// =============================================================================
// 2. QING HALL (`<qing>/hall` — exact port of `scripts/places/qing_hall.gd`)
// =============================================================================

export const HALL_HALF = 10.0;
export const HALL_WALL_H = 5.0;
export const HALL_CUTAWAY_H = 0.45;
export const HALL_DOOR_HALF_W = 1.8;
export const HALL_BOARD_Z = -HALL_HALF + 0.75; // -9.25
export const HALL_EMBLEM_SIZE = 7.6;
export const HALL_ECHO_RADIUS = 5.4;
export const HALL_ECHO_COUNT = 6;

export const HALL_SPAWN: InteriorSpawn = Object.freeze({
  x: 0.0,
  y: 0.0,
  z: HALL_HALF - 4.5, // 5.5
  wireYaw: Math.PI, // Facing North (-Z) toward the LogEvent board
});

export const HALL_EXIT: InteriorExit = Object.freeze({
  x: 0.0,
  z: HALL_HALF - 0.8, // 9.2
  radius: 2.0,
});

export const HALL_CONSOLES = Object.freeze({
  cipher: Object.freeze({ x: -3.2, z: HALL_HALF - 1.4 }), // (-3.2, 8.6)
  doorInfo: Object.freeze({ x: 3.2, z: HALL_HALF - 1.4 }), // (+3.2, 8.6)
});

export const ROOM_CIPHER_LINES: readonly string[] = [
  "Su adds this QING's Omega to your Hypobar here, the same for everyone.",
  "Range comes from holding the territory's own token, best on your YUE.",
  "META.Beat takes a Waat, not an address.",
  "No Fomalhaute on your LAU, and Charge is 0.",
  "Names are not unique: the Aura tells who is who.",
  "WORLD and WAR are not deployed yet.",
  "A line said in a room is on chain for good.",
];

export interface RoomCipherLore {
  readonly base: number;
  readonly exponent: number;
  readonly plain: string;
  readonly options: readonly number[];
  readonly answerIndex: number;
  readonly source: string;
}

/** Deterministic room cipher puzzle matching `scripts/games/room_cipher.gd`. */
export function buildRoomCipherPuzzle(territory: TerritoryRecord): RoomCipherLore {
  const addrBig = BigInt(territory.address.startsWith("0x") ? territory.address : `0x${territory.address}`);
  const waatBig = /^\d+$/.test(territory.waat) ? BigInt(territory.waat) : 0n;
  const base = 2 + Number(addrBig % 9973n);
  const exponent = 2 + Number(waatBig % 997n);
  const plain = ROOM_CIPHER_LINES[Number(addrBig % BigInt(ROOM_CIPHER_LINES.length))]!;
  const answerIndex = Number(addrBig % 3n);
  const delta = 11 + Number(addrBig % 89n);
  const options = [0, 1, 2].map((i) => exponent + (i - answerIndex) * delta);
  return {
    base,
    exponent,
    plain,
    options,
    answerIndex,
    source: "exponent = 2 + Waat mod 997 (from this QING's on-chain Waat)",
  };
}

/** Builds the deterministic QING Hall (`<qing>/hall`) layout & collision map. */
export function buildQingHallSpec(territory: TerritoryRecord): QingHallSpec {
  const addr = territory.address.trim().toLowerCase();
  const params = DeepField.forTerritory(territory);
  const primaryHex = DeepField.rgbToHex(params.color);
  const secondaryHex = DeepField.rgbToHex(params.color2);

  const solids: SolidShape[] = [];

  // Exact collision boxes from `qing_hall.gd:281-283`
  solids.push(
    makeObbFromForward("hall_wall_west", -HALL_HALF - 0.3, 0, 0.6, 22, 0, 1),
    makeObbFromForward("hall_wall_east", HALL_HALF + 0.3, 0, 0.6, 22, 0, 1),
    makeObbFromForward("hall_wall_north", 0, -HALL_HALF - 0.3, 22, 0.6, 0, 1),
    makeObbFromForward("hall_wall_south", 0, HALL_HALF + 0.3, 22, 0.6, 0, 1),
    makeObbFromForward("hall_board_backing", 0, -HALL_HALF + 0.9, 14.0, 0.4, 0, 1),
  );

  // 4 Astra Columns at `(±9.4, ±4.0)` (`qing_hall.gd:154`)
  const columns = [
    { x: -HALL_HALF + 0.6, z: -4.0 },
    { x: -HALL_HALF + 0.6, z: 4.0 },
    { x: HALL_HALF - 0.6, z: -4.0 },
    { x: HALL_HALF - 0.6, z: 4.0 },
  ];
  for (let i = 0; i < columns.length; i++) {
    const c = columns[i]!;
    solids.push({ kind: "circle", id: `hall_col_${i}`, x: c.x, z: c.z, radius: 0.48 });
  }

  // Twin consoles flanking the South door (`(±3.2, 8.6)`)
  solids.push(
    makeObbFromForward("hall_console_cipher", HALL_CONSOLES.cipher.x, HALL_CONSOLES.cipher.z, 1.1, 0.8, 0, 1),
    makeObbFromForward("hall_console_door", HALL_CONSOLES.doorInfo.x, HALL_CONSOLES.doorInfo.z, 1.1, 0.8, 0, 1),
  );

  // 6 Speaker Echo pedestals on exact arc (`qing_hall.gd:51-56`)
  const echoSpots: EchoSpotSpec[] = [];
  for (let i = 0; i < HALL_ECHO_COUNT; i++) {
    const deg = lerp(205.0, 335.0, i / (HALL_ECHO_COUNT - 1));
    const rad = (deg * Math.PI) / 180.0;
    const x = Number((Math.cos(rad) * HALL_ECHO_RADIUS).toFixed(3));
    const z = Number((Math.sin(rad) * HALL_ECHO_RADIUS + 0.5).toFixed(3));
    const wireYaw = Math.atan2(0 - x, 3.0 - z);
    echoSpots.push({ index: i, x, z, wireYaw });
  }

  const interactZones: InteriorInteractZone[] = [
    {
      id: "hall_exit",
      kind: "place_exit",
      keyHint: "E",
      title: `Exit to ${territory.name}`,
      prompt: `Step back outside to ${territory.name}`,
      x: HALL_EXIT.x,
      z: HALL_EXIT.z,
      radius: HALL_EXIT.radius,
    },
    {
      id: "hall_board",
      kind: "hall_board",
      keyHint: "E",
      title: `${territory.name} · On-Chain LogEvent Board`,
      prompt: `Read ${territory.name} on-chain room log`,
      x: 0.0,
      z: -6.8,
      radius: 3.1,
    },
    {
      id: "hall_cipher",
      kind: "hall_cipher",
      keyHint: "E",
      title: "Room Cipher Console",
      prompt: "Inspect the room cipher console (local decode puzzle)",
      x: HALL_CONSOLES.cipher.x,
      z: HALL_HALF - 2.4, // (-3.2, 7.6) exact `CIPHER_AT`
      radius: 1.65,
    },
    {
      id: "hall_door_console",
      kind: "hall_door_console",
      keyHint: "E",
      title: "Room Admission Console",
      prompt: "Inspect room admission & cover charge",
      x: HALL_CONSOLES.doorInfo.x,
      z: HALL_HALF - 2.4, // (+3.2, 7.6)
      radius: 1.65,
    },
    ...echoSpots.map(
      (spot): InteriorInteractZone => ({
        id: `hall_echo_${spot.index}`,
        kind: "hall_echo",
        keyHint: "E",
        title: `Speaker Echo #${spot.index + 1}`,
        prompt: `Inspect speaker echo #${spot.index + 1}`,
        x: spot.x,
        z: spot.z,
        radius: 1.35,
        meta: String(spot.index),
      }),
    ),
  ];

  return {
    placeKind: "hall",
    qingAddress: addr,
    territoryName: territory.name,
    territorySymbol: territory.symbol,
    foundingBlock: territory.block,
    coverCharge: territory.cover_charge || "0",
    roomKey: hallRoomKey(addr),
    title: `${territory.name} · Hall`,
    subtitle: "The Room · Live On-Chain QING LogEvent Board · Julia Floor Inlay",
    floorY: 0.0,
    halfBound: HALL_HALF,
    bounds: {
      half: HALL_HALF,
      wallHeight: HALL_WALL_H,
      cutawayHeight: HALL_CUTAWAY_H,
      doorHalfW: HALL_DOOR_HALF_W,
    },
    spawn: HALL_SPAWN,
    exit: HALL_EXIT,
    board: {
      z: HALL_BOARD_Z,
      width: 13.6,
      centerY: 2.6,
      height: 4.76,
    },
    emblem: {
      size: HALL_EMBLEM_SIZE,
    },
    consoles: HALL_CONSOLES,
    columns,
    echoSpots,
    primaryHex,
    secondaryHex,
    solids,
    interactZones,
  };
}

// =============================================================================
// 3. RAVE ARCADE (`<qing>/arcade` — exact port of `arcade_place.gd`,
//    `rave_hall.gd`, `rave_style.gd`, and `arcade_catalog.gd`)
// =============================================================================

export const ARCADE_HX = 12.0;
export const ARCADE_HZ = 10.0;
export const ARCADE_WALL_H = 5.0;
export const ARCADE_CUTAWAY_H = 0.45;
export const ARCADE_DOOR_HALF_W = 1.2;

export const ARCADE_SPAWN: InteriorSpawn = Object.freeze({
  x: 0.0,
  y: 0.0,
  z: ARCADE_HZ - 2.6, // 7.4
  wireYaw: Math.PI, // Facing North (-Z) toward dance floor & DJ stage
});

export const ARCADE_EXIT: InteriorExit = Object.freeze({
  x: 0.0,
  z: ARCADE_HZ - 0.6, // 9.4
  radius: 1.8,
});

export const ARCADE_DANCE_FLOOR = Object.freeze({
  minX: -6.0,
  maxX: 6.0,
  minZ: -6.4,
  maxZ: 1.6,
});

export const ARCADE_STAGE_FRONT_Z = -ARCADE_HZ + 3.0; // -7.0
export const ARCADE_BOOTH_XZ = Object.freeze({ x: 0.0, z: -ARCADE_HZ + 2.55 }); // (0, -7.45)
export const ARCADE_DJ_XZ = Object.freeze({ x: 0.0, z: -ARCADE_HZ + 1.8 }); // (0, -8.2)
export const ARCADE_POOL_XZ = Object.freeze({ x: -5.6, z: 5.4 });
export const ARCADE_CARD_XZ = Object.freeze({ x: 5.8, z: 5.4 });
export const ARCADE_CREDITS_XZ = Object.freeze({ x: -8.2, z: ARCADE_HZ - 1.4 }); // (-8.2, 8.6)

const RAVE_FLOOR_PATTERNS: readonly RaveFloorPattern[] = ["checker", "ripple", "sparkle", "bars"];
const RAVE_WALL_PATTERNS: readonly RaveWallPattern[] = ["stripes", "splatter", "hypobar", "circuit"];
const RAVE_DJ_HEADS: readonly HeadKind[] = [
  "fox",
  "cat",
  "robot",
  "alien",
  "frog",
  "bird",
  "skull",
  "ape",
  "rat",
  "dog",
  "bear",
  "hamster",
  "pig",
];
const RAVE_CROWD_HEADS: readonly HeadKind[] = [
  "bear",
  "rat",
  "alien",
  "frog",
  "dog",
  "cat",
  "robot",
  "hamster",
  "fox",
  "pig",
  "ape",
  "bird",
  "skull",
  "human",
];

/** Complete 19-cabinet catalog matching `ArcadeCatalog.games()` (`arcade_catalog.gd` + manifests). */
export const ARCADE_CATALOG: readonly ArcadeCatalogEntry[] = [
  // 8 core playable arcade games
  {
    id: "entropy_drift",
    title: "Entropy Drift",
    blurb: "Steer the probe, grab gold Fornax motes, dodge shards. Fire: pulse.",
    kind: "game",
    playable: true,
  },
  {
    id: "void_lanes",
    title: "Void Lanes",
    blurb: "Catch true chat lines; dodge or flag the imposters. Fire: flag.",
    kind: "game",
    playable: true,
  },
  {
    id: "bar_raiser",
    title: "Bar Raiser",
    blurb: "Hold fire to grow the Hypobar; release on the gold Epibar mark.",
    kind: "game",
    playable: true,
  },
  {
    id: "motzkin_sieve",
    title: "Motzkin Sieve",
    blurb: "Shoot composites into prime shards; let primes through. Fire: bolt.",
    kind: "game",
    playable: true,
  },
  {
    id: "qing_orbit",
    title: "Qing Orbit",
    blurb: "Ride the QING's rings for Ⓐ; dodge Void rifts. Fire: Hong dash.",
    kind: "game",
    playable: true,
  },
  {
    id: "yue_courier",
    title: "YUE Courier",
    blurb: "Carry YUE pad to pad before time runs out; dodge Void wisps. Fire: Hong pulse.",
    kind: "game",
    playable: true,
  },
  {
    id: "pact_forge",
    title: "Pact Forge",
    blurb: "Forge base^signal mod P bit by bit. Up: square · Fire: square × base.",
    kind: "game",
    playable: true,
  },
  {
    id: "folklore_duel",
    title: "Folklore Duel",
    blurb: "NoNukes partners as folklore cards. Pick a stat, beat the Folklore.",
    kind: "game",
    playable: true,
  },
  // 5 playable Folklore cartridges (games before sprites per `arcade_catalog.gd:81`)
  {
    id: "cart_sweep",
    title: "Sweep",
    blurb: "A scan line sweeps down the screen forever: an indirect pointer walks row by row.",
    kind: "cartridge",
    cartType: "game",
    playable: true,
  },
  {
    id: "cart_bounce",
    title: "Bounce",
    blurb: "A block bounces inside a walled court drawn and erased with EOR.",
    kind: "cartridge",
    cartType: "game",
    playable: true,
  },
  {
    id: "cart_odometer",
    title: "Odometer",
    blurb: "A 48-bit counter counts up in binary across a framed screen; carries ripple left.",
    kind: "cartridge",
    cartType: "game",
    playable: true,
  },
  {
    id: "cart_static",
    title: "Static",
    blurb: "Snow: a 16-bit shift-register random generator flips one pixel at a time.",
    kind: "cartridge",
    cartType: "game",
    playable: true,
  },
  {
    id: "cart_long_trail",
    title: "Long Trail",
    blurb: "Steer the wagon between three ruts past the rocks; every step west is a mile.",
    kind: "cartridge",
    cartType: "game",
    playable: true,
  },
  // 6 Folklore art/sprite cartridges (attract mode, free)
  {
    id: "cart_corner",
    title: "Corner Pixel",
    blurb: "The worked example from the Folklore spec — one lit pixel, top-left.",
    kind: "cartridge",
    cartType: "sprite",
    playable: false,
  },
  {
    id: "cart_frame",
    title: "Frame",
    blurb: "A bare 64×64 border — the smallest full-screen Folklore cartridge.",
    kind: "cartridge",
    cartType: "sprite",
    playable: false,
  },
  {
    id: "cart_entropy_e",
    title: "Entropy E",
    blurb: "Bordered box, diagonal, and a chunky E on the Folklore framebuffer.",
    kind: "cartridge",
    cartType: "sprite",
    playable: false,
  },
  {
    id: "cart_bolt",
    title: "Bolt",
    blurb: "The entropy lightning mark, rasterized for the Folklore framebuffer.",
    kind: "cartridge",
    cartType: "sprite",
    playable: false,
  },
  {
    id: "cart_heart",
    title: "Heart",
    blurb: "A filled heart — provenance you can hold.",
    kind: "cartridge",
    cartType: "sprite",
    playable: false,
  },
  {
    id: "cart_target",
    title: "Target",
    blurb: "Concentric rings + bullseye — a calibration cartridge.",
    kind: "cartridge",
    cartType: "sprite",
    playable: false,
  },
];

function rgbToHsv(rgb: RgbTuple): [number, number, number] {
  const [r, g, b] = rgb;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 1e-6) {
    if (max === r) {
      h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    } else if (max === g) {
      h = ((b - r) / d + 2) / 6;
    } else {
      h = ((r - g) / d + 4) / 6;
    }
  }
  const s = max <= 1e-6 ? 0 : d / max;
  return [h, s, max];
}

function hsvToRgb(hRaw: number, s: number, v: number): RgbTuple {
  const h = ((hRaw % 1) + 1) % 1;
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  switch (i % 6) {
    case 0:
      return [v, t, p];
    case 1:
      return [q, v, p];
    case 2:
      return [p, v, t];
    case 3:
      return [p, q, v];
    case 4:
      return [t, p, v];
    default:
      return [v, p, q];
  }
}

function fluoroRgb(rgb: RgbTuple): RgbTuple {
  const [h, s] = rgbToHsv(rgb);
  return hsvToRgb(h, clamp(Math.max(s, 0.75), 0.0, 0.95), 1.0);
}

/** Exact port of `RaveStyle.for_territory` (`scripts/places/arcade/rave_style.gd`). */
export function computeRaveStyle(territory: TerritoryRecord): RaveStyleSpec {
  const addr = territory.address.trim().toLowerCase();
  const params = DeepField.forTerritory(territory);
  const h = hash32(addr) >>> 0;

  const uv1 = fluoroRgb(params.color);
  const uv2 = fluoroRgb(params.color2);
  const [h1] = rgbToHsv(uv1);
  const [h2] = rgbToHsv(uv2);
  let h3 = (h1 + 0.5) % 1.0;
  let dh = ((h3 - h2 + 0.5) % 1.0 + 1.0) % 1.0 - 0.5;
  if (Math.abs(dh) < 0.12) {
    h3 = (h3 + 0.25) % 1.0;
  }
  const uv3 = hsvToRgb(h3, 0.9, 1.0);

  const uvHex: readonly [string, string, string] = [
    DeepField.rgbToHex(uv1),
    DeepField.rgbToHex(uv2),
    DeepField.rgbToHex(uv3),
  ];
  const uvUint: readonly [number, number, number] = [
    DeepField.rgbToUint24(uv1),
    DeepField.rgbToUint24(uv2),
    DeepField.rgbToUint24(uv3),
  ];

  return {
    uvHex,
    uvUint,
    blacklightHex: "#6b29ff",
    bpm: 120 + (h % 9),
    root: (h >>> 4) % 12,
    groove: (h >>> 8) % 4,
    floorPattern: RAVE_FLOOR_PATTERNS[(h >>> 12) % RAVE_FLOOR_PATTERNS.length]!,
    wallPattern: RAVE_WALL_PATTERNS[(h >>> 14) % RAVE_WALL_PATTERNS.length]!,
    laserCount: 6 + 2 * (clamp(params.arms, 2, 9) % 4),
    djHead: RAVE_DJ_HEADS[(h >>> 16) % RAVE_DJ_HEADS.length]!,
    crowdSeed: (h >>> 6) & 0xffffff,
  };
}

/** Deterministic PRNG helper for crowd starting spots on the dance floor. */
function crowdSlotVal(seed: number, salt: number): number {
  const h = hash32(`rave_spot:${seed}:${salt}`) >>> 0;
  return (h & 0xffff) / 65536.0;
}

/** Builds the complete, deterministic Rave Arcade (`<qing>/arcade`) layout. */
export function buildRaveArcadeSpec(territory: TerritoryRecord): RaveArcadeSpec {
  const addr = territory.address.trim().toLowerCase();
  const style = computeRaveStyle(territory);
  const solids: SolidShape[] = [];

  // 1. Perimeter walls (`rave_hall.gd:124-129`, open doorway `x ∈ [-1.2, 1.2]` at `z = +10`)
  solids.push(
    makeObbFromForward("arcade_wall_north", 0, -ARCADE_HZ - 0.15, ARCADE_HX * 2 + 0.4, 0.3, 0, 1),
    makeObbFromForward("arcade_wall_west", -ARCADE_HX - 0.15, 0, 0.3, ARCADE_HZ * 2 + 0.4, 0, 1),
    makeObbFromForward("arcade_wall_east", ARCADE_HX + 0.15, 0, 0.3, ARCADE_HZ * 2 + 0.4, 0, 1),
    makeObbFromForward(
      "arcade_wall_south_l",
      -(ARCADE_HX + ARCADE_DOOR_HALF_W) * 0.5,
      ARCADE_HZ + 0.15,
      ARCADE_HX - ARCADE_DOOR_HALF_W,
      0.3,
      0,
      1,
    ),
    makeObbFromForward(
      "arcade_wall_south_r",
      (ARCADE_HX + ARCADE_DOOR_HALF_W) * 0.5,
      ARCADE_HZ + 0.15,
      ARCADE_HX - ARCADE_DOOR_HALF_W,
      0.3,
      0,
      1,
    ),
  );

  // 2. DJ Stage (`9.0 × 3.0 m` at `(0, -8.5)`) + Booth + Speakers
  solids.push(
    makeObbFromForward("arcade_dj_stage", 0, (-ARCADE_HZ + ARCADE_STAGE_FRONT_Z) * 0.5, 9.0, 3.0, 0, 1),
  );

  // 3. Credits Counter (`(-8.2, 8.6)`, `3.0 × 0.7 m`)
  const creditsCounter = {
    x: ARCADE_CREDITS_XZ.x,
    z: ARCADE_CREDITS_XZ.z,
    width: 3.0,
    depth: 0.7,
  };
  solids.push(
    makeObbFromForward(
      "arcade_credits_counter",
      creditsCounter.x,
      creditsCounter.z,
      creditsCounter.width,
      creditsCounter.depth,
      0,
      1,
    ),
  );

  // 4. 19 Arcade Cabinets (`arcade_place.gd:20-25`): 10 West (`x = -11.3`), 9 East (`x = +11.3`)
  const split = Math.floor((ARCADE_CATALOG.length + 1) / 2); // 10
  const leftEntries = ARCADE_CATALOG.slice(0, split);
  const rightEntries = ARCADE_CATALOG.slice(split);
  const cabinets: ArcadeCabinetPlacement[] = [];

  for (let i = 0; i < leftEntries.length; i++) {
    const entry = leftEntries[i]!;
    const x = -ARCADE_HX + 0.7; // -11.3
    const z = Number((-6.6 + i * 1.25).toFixed(2));
    cabinets.push({
      entry,
      wall: "west",
      index: i,
      x,
      z,
      playX: x + 1.25,
      playZ: z,
      cutaway: false,
      accentHex: style.uvHex[i % 3]!,
    });
    solids.push(makeObbFromForward(`arcade_cab_w_${i}`, x, z, 0.9, 0.85, 0, 1));
  }

  for (let i = 0; i < rightEntries.length; i++) {
    const entry = rightEntries[i]!;
    const x = ARCADE_HX - 0.7; // +11.3
    const z = Number((-6.6 + i * 1.25).toFixed(2));
    cabinets.push({
      entry,
      wall: "east",
      index: i,
      x,
      z,
      playX: x - 1.25,
      playZ: z,
      cutaway: true, // Cutaway desk height on East wall (AGENTS.md §3.11)
      accentHex: style.uvHex[(i + 1) % 3]!,
    });
    solids.push(makeObbFromForward(`arcade_cab_e_${i}`, x, z, 0.9, 0.85, 0, 1));
  }

  // 5. Pool Table (`(-5.6, 5.4)`) & Twenty-One Card Table (`(5.8, 5.4)`)
  const poolTable = {
    x: ARCADE_POOL_XZ.x,
    z: ARCADE_POOL_XZ.z,
    width: 2.9,
    depth: 1.63,
    height: 0.8,
  };
  const cardTable = {
    x: ARCADE_CARD_XZ.x,
    z: ARCADE_CARD_XZ.z,
    radius: 1.04,
    height: 0.78,
  };
  solids.push(
    makeObbFromForward("arcade_pool_table", poolTable.x, poolTable.z, poolTable.width, poolTable.depth, 0, 1),
    { kind: "circle", id: "arcade_card_table", x: cardTable.x, z: cardTable.z, radius: cardTable.radius },
  );

  // 6. DJ & 8 Deterministic Crowd Dancers stratified cleanly across the 12×8 m dance floor
  const djOutfit = Outfits.forNpc(style.crowdSeed + 77);
  const crowdCount = 8;
  const dancers: RaveDancerSpec[] = [];
  for (let i = 0; i < crowdCount; i++) {
    const ch = hash32(`rave:${style.crowdSeed}:${i}`) >>> 0;
    const outfit = Outfits.forNpc(style.crowdSeed + i * 7919);
    const col = i % 4;
    const row = Math.floor(i / 4);
    const jitterX = (crowdSlotVal(style.crowdSeed, i * 2) - 0.5) * 1.3;
    const jitterZ = (crowdSlotVal(style.crowdSeed, i * 2 + 1) - 0.5) * 1.4;
    const fx = clamp(lerp(ARCADE_DANCE_FLOOR.minX + 1.6, ARCADE_DANCE_FLOOR.maxX - 1.6, col / 3) + jitterX, ARCADE_DANCE_FLOOR.minX + 0.9, ARCADE_DANCE_FLOOR.maxX - 0.9);
    const fz = clamp(lerp(ARCADE_DANCE_FLOOR.minZ + 1.7, ARCADE_DANCE_FLOOR.maxZ - 1.3, row) + jitterZ, ARCADE_DANCE_FLOOR.minZ + 1.0, ARCADE_DANCE_FLOOR.maxZ - 0.8);
    dancers.push({
      id: `dancer_${i}`,
      head: RAVE_CROWD_HEADS[ch % RAVE_CROWD_HEADS.length]!,
      body: ((ch >>> 9) & 1) === 1 ? "female" : "male",
      outfit: outfit.kind,
      outfitSeed: outfit.seed,
      x: Number(fx.toFixed(2)),
      z: Number(fz.toFixed(2)),
      phase: ((ch >>> 12) % 1000) / 1000.0,
      accentHex: style.uvHex[i % 3]!,
      roamer: i % 4 === 3,
    });
  }

  // 7. 6 Speaker Echo Spots flanking entrance (`arcade_place.gd:39-43`)
  const echoSpots: EchoSpotSpec[] = [];
  for (let i = 0; i < 6; i++) {
    const k = i % 3;
    const x = (2.2 + k * 1.4) * (i < 3 ? -1 : 1);
    const z = ARCADE_HZ - 1.5; // 8.5
    echoSpots.push({ index: i, x, z, wireYaw: Math.PI });
  }

  // 8. Interactive zones
  const interactZones: InteriorInteractZone[] = [
    {
      id: "arcade_exit",
      kind: "place_exit",
      keyHint: "E",
      title: `Exit to ${territory.name}`,
      prompt: `Step back outside to ${territory.name}`,
      x: ARCADE_EXIT.x,
      z: ARCADE_EXIT.z,
      radius: ARCADE_EXIT.radius,
    },
    {
      id: "arcade_dj",
      kind: "arcade_dj",
      keyHint: "E",
      title: `${territory.name} · DJ Booth`,
      prompt: `Inspect DJ set (${style.bpm} BPM · ${style.floorPattern} floor)`,
      x: 0.0,
      z: ARCADE_STAGE_FRONT_Z + 1.0,
      radius: 2.2,
    },
    {
      id: "arcade_credits",
      kind: "arcade_credits",
      keyHint: "E",
      title: "Ⓐ Credits & Daily Board",
      prompt: "Open Daily Challenge board & Arcade CRT (1 Ⓐ credits)",
      x: creditsCounter.x,
      z: creditsCounter.z - 1.1,
      radius: 1.9,
    },
    {
      id: "arcade_pool",
      kind: "arcade_pool",
      keyHint: "E",
      title: "9-Foot Pool Table",
      prompt: "Play 8-Ball Pool (Solo Practice or Live NetMatch)",
      x: poolTable.x,
      z: poolTable.z,
      radius: 2.55,
    },
    {
      id: "arcade_cards",
      kind: "arcade_cards",
      keyHint: "E",
      title: "Twenty-One Card Table",
      prompt: "Play Twenty-One · Duel21 (Solo or Live NetMatch)",
      x: cardTable.x,
      z: cardTable.z,
      radius: 2.1,
    },
    ...cabinets.map(
      (cab): InteriorInteractZone => ({
        id: `arcade_cab_${cab.entry.id}`,
        kind: "arcade_cabinet",
        keyHint: "E",
        title: `${cab.entry.title} · ${cab.entry.playable ? "Arcade CRT" : "Folklore Cart"}`,
        prompt: `Play ${cab.entry.title} CRT (${cab.wall === "west" ? "West" : "East"} cabinet)`,
        x: cab.playX,
        z: cab.playZ,
        radius: 1.35,
        meta: cab.entry.id,
      }),
    ),
  ];

  return {
    placeKind: "arcade",
    qingAddress: addr,
    territoryName: territory.name,
    roomKey: arcadeRoomKey(addr),
    title: `${territory.name} · Arcade`,
    subtitle: `Rave Hall · ${style.bpm} BPM · 19 Cabinets · Pool · Twenty-One`,
    floorY: 0.0,
    halfBound: ARCADE_HX,
    bounds: {
      hx: ARCADE_HX,
      hz: ARCADE_HZ,
      wallHeight: ARCADE_WALL_H,
      cutawayHeight: ARCADE_CUTAWAY_H,
      doorHalfW: ARCADE_DOOR_HALF_W,
    },
    spawn: ARCADE_SPAWN,
    exit: ARCADE_EXIT,
    style,
    danceFloor: ARCADE_DANCE_FLOOR,
    stage: {
      frontZ: ARCADE_STAGE_FRONT_Z,
      width: 9.0,
      height: 0.45,
      boothX: ARCADE_BOOTH_XZ.x,
      boothZ: ARCADE_BOOTH_XZ.z,
      djX: ARCADE_DJ_XZ.x,
      djZ: ARCADE_DJ_XZ.z,
      djHead: style.djHead,
      djOutfit: djOutfit.kind,
      djOutfitSeed: djOutfit.seed,
      speakers: [
        { x: -4.0, z: -ARCADE_HZ + 1.4 },
        { x: 4.0, z: -ARCADE_HZ + 1.4 },
      ],
    },
    creditsCounter,
    poolTable,
    cardTable,
    cabinets,
    dancers,
    echoSpots,
    solids,
    interactZones,
  };
}

// =============================================================================
// 4. THE VOID (`0x965b…ff08/void`, global — `void_place.gd` + `void_fiction.gd`)
// =============================================================================

export const VOID_PLATFORM_R = 9.0;

export const VOID_SPAWN: InteriorSpawn = Object.freeze({
  x: 0.0,
  y: 0.0,
  z: 3.5,
  wireYaw: Math.PI, // Facing North (-Z) toward the Monolith
});

export const VOID_EXIT: InteriorExit = Object.freeze({
  x: 0.0,
  z: VOID_PLATFORM_R - 1.2, // 7.8
  radius: 2.0,
});

export const VOID_MONOLITH_SPEC = Object.freeze({
  x: 0.0,
  z: -3.0,
  width: 2.4,
  depth: 0.5,
  height: 6.0,
});

export const VOID_SEAL_SPEC = Object.freeze({
  x: -5.6,
  z: 1.2,
  radius: 0.55,
});

export const VOID_TERMINAL_SPEC = Object.freeze({
  x: 5.6,
  z: 1.2,
  width: 0.9,
  depth: 0.4,
});

export const VOID_ORBIT_RINGS: readonly VoidOrbitRingSpec[] = [
  { radius: 12.5, height: 2.0, maxLines: 6 },
  { radius: 19.0, height: 4.2, maxLines: 8 },
  { radius: 27.0, height: 7.5, maxLines: 10 },
];

export const VOID_SEAL_REVEAL =
  "It opens. Behind it: every LAU.Chat line ever written stays in Fomalhaute's logs, for everyone.";

/** Exact port of `VoidFiction.SCENES` (`scripts/lore/void_fiction.gd`). */
export const VOID_SEVEN_SCENES: readonly VoidSceneEntry[] = [
  {
    layer: "map",
    color: "#ff5a5a",
    contracts: "MAP · HECKE",
    title: "The map",
    text: "Every territory is a QING, and every QING has a Waat, a number fixed the day it was made. HECKE turns a Waat into a place: Compliment returns longitude, then latitude. MAP knows which QING stands on which cell.",
    look: "Nobody keeps a count for you: the number of territories is read from the chain, and it keeps growing.",
  },
  {
    layer: "dan",
    color: "#ff9a3c",
    contracts: "CHO · QING",
    title: "The door",
    text: "CHO.Enter binds your LAU to your wallet, and CHO is also the Tethys token. A QING is a territory with a room: its door may ask a cover (Join, a day's admission), and a line said inside is written on chain for good.",
    look: "Join does not check a bouncer, and Su does not need Join. Ask a QING who owns it and it names itself.",
  },
  {
    layer: "sky",
    color: "#ffe14d",
    contracts: "CHAN · CHOA · RING",
    title: "The sky",
    text: "CHAN.Yan finds your YUE from your wallet. CHOA.Play mints one of your own YUE to you; without it every reaction reverts with ZeroHoldings. RING keeps Moments for each Soul.",
    look: "Players never call YUE.React: it is the owner's. Your moves are Su, and a line in a room.",
  },
  {
    layer: "tang",
    color: "#6be37a",
    contracts: "SEI · CHEON · META",
    title: "The heart",
    text: "SEI.Start wakes your YUE. CHEON.Su is the move: your Hypobar here grows by the QING's Omega (its Fornax ÷ its Entropy, the same for everyone), your Epibar by your own Omicron, and you get one YUE. Su pays nothing else.",
    look: "META.Beat takes a Waat, not an address, and answers Dione, Charge, Deimos and Yeo. Missing one of the four holdings, it panics.",
  },
  {
    layer: "soeng",
    color: "#5aa8ff",
    contracts: "QI · MAI · XIA · XIE · ZI · PANG · GWAT",
    title: "The current",
    text: "Charge travels outward: QI, MAI, XIA, XIE, ZI, PANG. XIA's Charge is modExp(Qi, Mai, the Fomalhaute on your LAU). GWAT would close the chain, but GWAT is not deployed.",
    look: "No Fomalhaute on your LAU, and Charge is 0. None of this QING's token on your LAU, and Charge is 1.",
  },
  {
    layer: "world",
    color: "#7a6bff",
    contracts: "WORLD · WAR (not deployed)",
    title: "The world to come",
    text: "WORLD.Code would claim a cell around a territory, and WAR.Faa would draw water. Both are not deployed yet. The game watches the deployer and lights them only when their addresses verify.",
    look: "Range is Yeo, and it comes from holding the territory's own token, best on your YUE. More Fornax is not more range.",
  },
  {
    layer: "void",
    color: "#c46bff",
    contracts: "VOID · LAU",
    title: "The Void",
    text: "LAU.Chat writes a line into Fomalhaute's logs: one board for everyone, kept for good. Names are not unique; your Aura, your wallet taken mod the Motzkin prime, tells who is who.",
    look: "LAU.Void(true, true) is not a reset: in simulation, the Soul survived it.",
  },
];

export interface SealPuzzleSpec {
  readonly counts: readonly number[];
  readonly riddleText: string;
  readonly targetCounts: readonly [number, number, number];
}

/** Deterministic Void Seal puzzle (`scripts/games/seal_puzzle.gd`). */
export function buildVoidSealPuzzle(): SealPuzzleSpec {
  return {
    counts: [4, 7, 2, 9, 1, 5, 8, 3, 6],
    riddleText: "Open me with the three smallest primes.",
    targetCounts: [2, 3, 5],
  };
}

/** Builds the global Void sanctuary (`0x965b…ff08/void`) layout & circular boundary. */
export function buildVoidPlaceSpec(returnTerritoryName: string = "Illinois Coin QING"): VoidPlaceSpec {
  const solids: SolidShape[] = [
    makeObbFromForward(
      "void_monolith",
      VOID_MONOLITH_SPEC.x,
      VOID_MONOLITH_SPEC.z,
      VOID_MONOLITH_SPEC.width,
      VOID_MONOLITH_SPEC.depth + 0.25,
      0,
      1,
    ),
    {
      kind: "circle",
      id: "void_seal_stand",
      x: VOID_SEAL_SPEC.x,
      z: VOID_SEAL_SPEC.z,
      radius: VOID_SEAL_SPEC.radius,
    },
    makeObbFromForward(
      "void_terminal_slab",
      VOID_TERMINAL_SPEC.x,
      VOID_TERMINAL_SPEC.z,
      VOID_TERMINAL_SPEC.width,
      VOID_TERMINAL_SPEC.depth + 0.1,
      0,
      1,
    ),
  ];

  // 6 Speaker Echo spots along the Northern rim (`void_place.gd:53-57`)
  const echoSpots: EchoSpotSpec[] = [];
  for (let i = 0; i < 6; i++) {
    const deg = lerp(200.0, 340.0, i / 5);
    const rad = (deg * Math.PI) / 180.0;
    const r = VOID_PLATFORM_R - 1.6; // 7.4 m
    const x = Number((Math.cos(rad) * r).toFixed(3));
    const z = Number((Math.sin(rad) * r).toFixed(3));
    const wireYaw = Math.atan2(-x, -z); // Facing center (0, 0)
    echoSpots.push({ index: i, x, z, wireYaw });
  }

  const interactZones: InteriorInteractZone[] = [
    {
      id: "void_exit",
      kind: "place_exit",
      keyHint: "E",
      title: `Return to ${returnTerritoryName}`,
      prompt: `Step through portal back to ${returnTerritoryName}`,
      x: VOID_EXIT.x,
      z: VOID_EXIT.z,
      radius: VOID_EXIT.radius,
    },
    {
      id: "void_monolith",
      kind: "void_monolith",
      keyHint: "E",
      title: "The Void Monolith · Fomalhaute Log",
      prompt: "Read Fomalhaute's global on-chain log",
      x: 0.0,
      z: -1.4,
      radius: 2.8,
    },
    {
      id: "void_seal",
      kind: "void_seal",
      keyHint: "E",
      title: "The Seal",
      prompt: "Read the Seal (pick three of nine)",
      x: VOID_SEAL_SPEC.x,
      z: VOID_SEAL_SPEC.z,
      radius: 2.2,
    },
    {
      id: "void_terminal",
      kind: "void_terminal",
      keyHint: "E",
      title: "Seven Scenes Terminal",
      prompt: "Use the Terminal (Seven Scenes of Dysnomia)",
      x: VOID_TERMINAL_SPEC.x,
      z: VOID_TERMINAL_SPEC.z,
      radius: 2.2,
    },
    ...echoSpots.map(
      (spot): InteriorInteractZone => ({
        id: `void_echo_${spot.index}`,
        kind: "void_echo",
        keyHint: "E",
        title: `Void Echo #${spot.index + 1}`,
        prompt: `Inspect Void speaker echo #${spot.index + 1}`,
        x: spot.x,
        z: spot.z,
        radius: 1.35,
        meta: String(spot.index),
      }),
    ),
  ];

  return {
    placeKind: "void",
    qingAddress: VOID_CONTRACT_ADDRESS,
    returnTerritoryName,
    roomKey: VOID_ROOM_KEY,
    title: "The Void",
    subtitle: "Global Board · Fomalhaute LogEvent · Circular Glass Sanctuary",
    floorY: 0.0,
    halfBound: VOID_PLATFORM_R,
    circleBoundRadius: VOID_PLATFORM_R,
    platformRadius: VOID_PLATFORM_R,
    spawn: VOID_SPAWN,
    exit: VOID_EXIT,
    monolith: VOID_MONOLITH_SPEC,
    seal: VOID_SEAL_SPEC,
    terminal: VOID_TERMINAL_SPEC,
    orbitRings: VOID_ORBIT_RINGS,
    echoSpots,
    solids,
    interactZones,
  };
}

// --- Shared Interior Query Helpers -------------------------------------------

/** Finds the closest active interaction zone inside any of the 4 interior places. */
export function interiorZoneAt(
  x: number,
  z: number,
  spec: InteriorSpec,
): InteriorInteractZone | null {
  let best: InteriorInteractZone | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const zone of spec.interactZones) {
    const d = Math.hypot(x - zone.x, z - zone.z);
    if (d < zone.radius && d < bestDist) {
      best = zone;
      bestDist = d;
    }
  }
  return best;
}

/** True when player stands in Sunny's bar attention zone (`BAR_ZONE` from `sunny_pub.gd:25`). */
export function isInPubBarZone(x: number, z: number): boolean {
  return (
    x >= PUB_COUNTER_X0 - 0.6 &&
    x <= PUB_COUNTER_X1 + 0.6 &&
    z >= PUB_COUNTER_Z + 0.4 &&
    z <= PUB_COUNTER_Z + 3.0
  );
}
