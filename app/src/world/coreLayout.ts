/**
 * Deterministic Core Cluster & BarColumns Skyline Layout — exact port of
 * `dysnomia-game/scripts/world/core/{territory_core,bar_columns,arcade_front,
 * development_site,heart_orrery,world_lattice,core_dressing}.gd`,
 * `void_monolith.gd`, `territory_v2.gd`, and `play/act_loop.gd`.
 *
 * Projection-agnostic: outputs exact Godot world coordinates `(x, y, z)`,
 * dimensions, solid footprints, and interaction zones.
 */

import { DeepField, TAU, coerceBigInt, type DeepFieldParams } from "./deepField";
import { JuliaHeightfield, clamp, lerp } from "./heightfield";
import {
  bigIntLog10,
  formatDecimalGroup,
  isSunnyPubTerritory,
  type TerritoryDevelopment,
  type TerritoryRecord,
} from "./registry";
import { makeObbFromForward, makeObbFromYaw, type SolidShape } from "./collision";

// --- Exact Core Cluster Constants (metres, relative to Core at (0, 0)) -------

export const PLAZA_RADIUS_M = 22.0; // CoreDressing.PLAZA_R
export const ROOM_RADIUS_M = 6.0; // TerritoryCore.ROOM_RADIUS
export const PYLON_GAP_M = 9.0; // TerritoryCore.PYLON_GAP
export const PYLON_SOLID_RADIUS_M = 0.95; // Solid.cylinder(root, 0.95, ...)
export const WELL_RADIUS_M = 17.0; // TerritoryCore.WELL_RADIUS
export const WELL_SOLID_RADIUS_M = 1.5;
export const HEART_ELEVATION_M = 11.0; // HeartOrrery local y
export const ARRIVAL_XZ = Object.freeze({ x: 0.0, z: 16.0 }); // TerritoryLayout.ARRIVAL
export const ARRIVAL_WIRE_YAW = Math.PI; // Facing North (-Z)
export const STEWARD_XZ = Object.freeze({ x: 5.6, z: 12.4 }); // ActLoop.STEWARD_AT
export const STEWARD_REACH_M = 2.8;
export const WORLD_PLINTH_XZ = Object.freeze({ x: 0.0, z: -11.5 }); // WorldLattice.PLINTH_AT
export const WORLD_LATTICE_CELL_M = 3.0;
export const WORLD_LATTICE_EXTENT_M = 21.0;
export const VOID_MONOLITH_XZ = Object.freeze({ x: -26.0, z: 18.0 }); // TerritoryV2.MONOLITH_AT
export const ARCADE_FRONT_XZ = Object.freeze({ x: 26.0, z: 18.0 }); // ArcadeFront.AT
export const ARCADE_DOOR_REACH_M = 3.2; // ArcadeFront.DOOR_REACH
export const DEV_PAD_X_M = 15.5;
export const DEV_PAD_Z_M = 9.0;

// BarColumns constants (bar_columns.gd)
export const BAR_MAX_COLUMNS = 24;
export const BAR_RINGS: readonly [number, number] = [36.0, 43.0];
export const BAR_ARC_FROM_DEG = 200.0;
export const BAR_ARC_TO_DEG = 340.0;
export const BAR_FLOOR_M = 3.0;

export const WELL_DEFS = [
  { key: "fornax", label: "FORNAX", what: "Hypobar per Su (Ω)", color: "#ffb070", angleDeg: 210.0 },
  { key: "eris", label: "ERIS", what: "Charge base (QI)", color: "#e9edf4", angleDeg: 270.0 },
  { key: "tethys", label: "TETHYS", what: "VITUS per Code (Dione)", color: "#64e3a8", angleDeg: 330.0 },
] as const;

export type WellKey = (typeof WELL_DEFS)[number]["key"];

export type InteractKind = "su" | "beat" | "room" | "void" | "world" | "arcade" | "pub" | "steward";

// --- Layout Data Structures --------------------------------------------------

export interface PylonSpec {
  readonly id: "rod" | "cone";
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly height: number;
  readonly sides: number;
  readonly mirror: boolean;
  readonly colorHex: string;
  readonly cReal: number;
  readonly cImag: number;
  readonly solidRadius: number;
}

export interface RoomWallPanelSpec {
  readonly index: number; // 1..9 (0 = +Z doorway)
  readonly angleDeg: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly width: number;
  readonly thickness: number;
  readonly height: number;
  readonly outwardX: number;
  readonly outwardZ: number;
}

export interface RoomSpec {
  readonly radius: number;
  readonly y: number;
  readonly height: number;
  readonly doorX: number;
  readonly doorZ: number;
  readonly doorClosed: boolean;
  readonly panels: readonly RoomWallPanelSpec[];
}

export interface WellSpec {
  readonly key: WellKey;
  readonly label: string;
  readonly what: string;
  readonly colorHex: string;
  readonly angleDeg: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly solidRadius: number;
}

export interface HeartSpec {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly ringCount: number;
  readonly energy: number;
  readonly shaftHeight: number; // 0 when Wild (tier 0)
  readonly hasCapitalHalo: boolean;
}

export interface WorldPlinthSpec {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly height: number;
}

export interface StewardSpec {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly wireYaw: number;
  readonly npcSeed: number;
  readonly lecternX: number;
  readonly lecternZ: number;
}

export interface DevPadSpec {
  readonly side: -1 | 1;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly crate: { readonly x: number; readonly z: number };
  readonly barrel: { readonly x: number; readonly z: number };
  readonly accessPoint: { readonly x: number; readonly z: number };
}

export interface VoidMonolithSpec {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly width: number;
  readonly depth: number;
  readonly height: number;
  readonly fwdX: number;
  readonly fwdZ: number;
}

export interface ArcadeFrontSpec {
  readonly isPub: boolean;
  readonly title: string;
  readonly subtitle: string;
  readonly frontX: number; // local z=0 front face position
  readonly frontZ: number;
  readonly centerX: number; // solid block center (3.5 m behind front face)
  readonly centerZ: number;
  readonly y: number;
  readonly width: number;
  readonly depth: number;
  readonly height: number;
  readonly fwdX: number; // unit vector pointing toward Core (0, 0)
  readonly fwdZ: number;
  readonly doorX: number; // exact trigger spot: AT - normalize(AT) * 4.2
  readonly doorZ: number;
}

export interface BarBoardEntry {
  readonly wallet: string;
  readonly hypobar: bigint;
  readonly epibar?: bigint;
  readonly label?: string;
}

export interface BarColumnSpec {
  readonly rank: number; // 0-based
  readonly wallet: string;
  readonly label: string;
  readonly subLabel: string;
  readonly isLiveBoard: boolean;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly rotY: number;
  readonly width: number;
  readonly floors: number;
  readonly height: number;
  readonly isLeader: boolean;
  readonly seed: number;
}

export interface PlazaBollard {
  readonly x: number;
  readonly z: number;
}

export interface InteractZone {
  readonly kind: InteractKind;
  readonly keyHint: string;
  readonly title: string;
  readonly prompt: string;
  readonly x: number;
  readonly z: number;
  readonly radius: number;
}

export interface CoreLayout {
  readonly territory: TerritoryRecord;
  readonly params: DeepFieldParams;
  readonly development: TerritoryDevelopment;
  readonly coreHeight: number;
  readonly primaryHex: string;
  readonly secondaryHex: string;
  readonly plazaRadius: number;
  readonly bollards: readonly PlazaBollard[];
  readonly room: RoomSpec;
  readonly pylons: readonly [PylonSpec, PylonSpec];
  readonly heart: HeartSpec;
  readonly wells: readonly WellSpec[];
  readonly worldPlinth: WorldPlinthSpec;
  readonly steward: StewardSpec;
  readonly devPads: readonly DevPadSpec[];
  readonly voidMonolith: VoidMonolithSpec;
  readonly arcadeFront: ArcadeFrontSpec;
  readonly barColumns: readonly BarColumnSpec[];
  readonly solids: readonly SolidShape[];
  readonly interactZones: readonly InteractZone[];
}

// --- Pure Math Helpers (exact GDScript parity) -------------------------------

export function pylonHeightForEntropy(entropy: string | number | bigint): number {
  const n = coerceBigInt(entropy);
  const lg = n > 0n ? bigIntLog10(n) : 0.0;
  return clamp(10.0 + (lg - 11.0) * 2.5, 10.0, 22.0);
}

export function pylonSidesForParams(params: DeepFieldParams): number {
  return params.arms > 0 ? clamp(Math.trunc(params.arms), 3, 9) : 6;
}

export function heartRingsForTier(tier: number): number {
  return clamp(Math.trunc(tier) + 1, 1, 6);
}

export function devShaftHeightForTier(tier: number): number {
  if (tier < 1) return 0;
  return tier >= 5 ? 280.0 : 14.0 + 10.0 * tier;
}

/** Exact port of `BarColumns.floors_for` (`bar_columns.gd:37`). */
export function barFloorsFor(hypobar: bigint): number {
  if (hypobar <= 0n) {
    return 0;
  }
  return clamp(Math.ceil(bigIntLog10(hypobar) * 1.4), 1, 16);
}

/** Exact port of `BarColumns.height_for` (`bar_columns.gd:43`). */
export function barHeightFor(hypobar: bigint): number {
  const f = barFloorsFor(hypobar);
  return f === 0 ? 0.15 : f * BAR_FLOOR_M;
}

/** Exact port of `TerritoryV2.arcade_door()` (`territory_v2.gd:645`). */
export function arcadeDoorXZ(): { readonly x: number; readonly z: number } {
  const len = Math.hypot(ARCADE_FRONT_XZ.x, ARCADE_FRONT_XZ.z);
  return {
    x: ARCADE_FRONT_XZ.x - (ARCADE_FRONT_XZ.x / len) * 4.2,
    z: ARCADE_FRONT_XZ.z - (ARCADE_FRONT_XZ.z / len) * 4.2,
  };
}

function wrapAnglePi(a: number): number {
  let v = ((a + Math.PI) % TAU + TAU) % TAU - Math.PI;
  if (v < -Math.PI) v += TAU;
  return v;
}

function isPlazaRimOpenAt(angleRad: number): boolean {
  const gap = (9.0 * Math.PI) / 180.0;
  for (const open of [Math.PI * 0.5, 0.0, Math.PI, Math.PI * 1.5]) {
    if (Math.abs(wrapAnglePi(angleRad - open)) < gap) {
      return true;
    }
  }
  return false;
}

function shortWallet(w: string): string {
  return w.length >= 10 ? `${w.slice(0, 6)}…${w.slice(-4)}` : w;
}

/**
 * Places up to 24 `BarColumns` on `RINGS = [36, 43]` across `200°..340°` using
 * the exact alternating slot formula from `bar_columns.gd:73`.
 */
export function buildBarColumns(
  board: readonly BarBoardEntry[],
  heightAt: (x: number, z: number) => number,
  isLiveBoard: boolean = true,
): BarColumnSpec[] {
  const rows = board.slice(0, BAR_MAX_COLUMNS);
  const n = rows.length;
  const out: BarColumnSpec[] = [];

  for (let i = 0; i < n; i++) {
    const row = rows[i]!;
    const slot =
      0.5 +
      (i % 2 === 1 ? 0.5 : -0.5) *
        (Math.ceil(i / 2.0) / Math.ceil(Math.max(1.0, n - 1) / 2.0));
    const angleDeg = lerp(BAR_ARC_FROM_DEG, BAR_ARC_TO_DEG, slot);
    const angleRad = (angleDeg * Math.PI) / 180.0;
    const ringRadius = i % 2 === 0 || n <= 3 ? BAR_RINGS[0] : BAR_RINGS[1];
    const x = Math.cos(angleRad) * ringRadius;
    const z = Math.sin(angleRad) * ringRadius;
    const y = heightAt(x, z) - 0.5;
    const rotY = -angleRad + Math.PI * 0.5;
    const floors = barFloorsFor(row.hypobar);
    const height = barHeightFor(row.hypobar);
    const width = i === 0 ? 5.0 : 3.6;

    const headLabel = row.label ?? `#${i + 1} ${shortWallet(row.wallet)}`;
    const subLabel =
      isLiveBoard
        ? i < 3
          ? `${formatDecimalGroup(row.hypobar)} Hypo · ${floors}F`
          : `${floors}F`
        : i === 0
          ? `Σ ${formatDecimalGroup(row.hypobar)} Hypo (snapshot)`
          : `Reactor silhouette · ${floors}F`;

    const walletHex = row.wallet.toLowerCase().replace(/^0x/, "");
    const seed = /^[0-9a-f]+$/.test(walletHex) ? Number(BigInt(`0x${walletHex}`) % 997n) : (i * 137) % 997;

    out.push({
      rank: i,
      wallet: row.wallet,
      label: headLabel,
      subLabel,
      isLiveBoard,
      x,
      y,
      z,
      rotY,
      width,
      floors,
      height,
      isLeader: i === 0,
      seed,
    });
  }

  return out;
}

/**
 * Truth-Contract-compliant skyline preview from the shipped `development.json`
 * snapshot when a live per-player Multicall board is not yet loaded (Session 2).
 *
 * Never invents wallet addresses or per-player balances: renders honest
 * silhouette towers for the measured reactor count (`min(reactors, 24)`) with
 * `#1` anchored to the territory's measured Hypobar total and clearly marked
 * `isLiveBoard: false`.
 */
export function buildSnapshotSkylineBoard(dev: TerritoryDevelopment): BarBoardEntry[] {
  if (dev.hypo <= 0n || dev.reactors <= 0) {
    return [];
  }
  const count = clamp(dev.reactors, 1, BAR_MAX_COLUMNS);
  const out: BarBoardEntry[] = [];
  const logTotal = bigIntLog10(dev.hypo);

  for (let i = 0; i < count; i++) {
    // Leader reflects measured territory floor; silhouette peers step gently down in log space
    const scaledLog = Math.max(0.2, logTotal - i * 0.42);
    const approx = i === 0 ? dev.hypo : BigInt(Math.max(1, Math.round(Math.pow(10, Math.min(15, scaledLog)))));
    out.push({
      wallet: `snapshot:${i}`,
      hypobar: approx,
      label: i === 0 ? `TERRITORY SKYLINE · #1` : `REACTOR #${i + 1}`,
    });
  }
  return out;
}

// --- Full Core Layout Builder ------------------------------------------------

export function buildCoreLayout(
  territory: TerritoryRecord,
  params: DeepFieldParams,
  heightfield: JuliaHeightfield,
  development: TerritoryDevelopment,
  liveBoard?: readonly BarBoardEntry[],
): CoreLayout {
  const coreHeight = heightfield.coreHeight;
  const primaryHex = DeepField.rgbToHex(params.color);
  const secondaryHex = DeepField.rgbToHex(params.color2);
  const solids: SolidShape[] = [];

  // 1. Core Plaza bollards (r = PLAZA_R - 0.9, 40 around, open at cardinal avenues)
  const bollards: PlazaBollard[] = [];
  for (let i = 0; i < 40; i++) {
    const a = (TAU * i) / 40.0;
    if (isPlazaRimOpenAt(a)) continue;
    bollards.push({
      x: Math.cos(a) * (PLAZA_RADIUS_M - 0.9),
      z: Math.sin(a) * (PLAZA_RADIUS_M - 0.9),
    });
  }

  // 2. The Room (hollow 10-sided ring at r = 6.0, panel 0 at +Z left open for doorway)
  const roomPanels: RoomWallPanelSpec[] = [];
  const panelRingR = ROOM_RADIUS_M + 0.55;
  const panelWidth = 2.0 * panelRingR * Math.sin(Math.PI / 10.0) + 0.25; // ~4.25 m chord
  const panelThickness = 1.05;
  const roomHeight = 4.6;

  for (let i = 1; i < 10; i++) {
    const angleDeg = 90.0 + 36.0 * i;
    const rad = (angleDeg * Math.PI) / 180.0;
    const outwardX = Math.cos(rad);
    const outwardZ = Math.sin(rad);
    const px = outwardX * panelRingR;
    const pz = outwardZ * panelRingR;
    roomPanels.push({
      index: i,
      angleDeg,
      x: px,
      y: coreHeight,
      z: pz,
      width: panelWidth,
      thickness: panelThickness,
      height: roomHeight,
      outwardX,
      outwardZ,
    });
    solids.push(
      makeObbFromForward(
        `room_wall_${i}`,
        px,
        pz,
        panelWidth,
        panelThickness,
        outwardX,
        outwardZ,
      ),
    );
  }

  const coverCharge = coerceBigInt(territory.cover_charge || "0");
  const room: RoomSpec = {
    radius: ROOM_RADIUS_M,
    y: coreHeight,
    height: roomHeight,
    doorX: 0.0,
    doorZ: ROOM_RADIUS_M,
    doorClosed: coverCharge > 0n,
    panels: roomPanels,
  };

  // 3. Rod (-9, 0) & Cone (+9, 0) Pylons
  const pylonHeight = pylonHeightForEntropy(territory.entropy);
  const pylonSides = pylonSidesForParams(params);
  const rodPylon: PylonSpec = {
    id: "rod",
    label: "ROD · c",
    x: -PYLON_GAP_M,
    y: coreHeight,
    z: 0.0,
    height: pylonHeight,
    sides: pylonSides,
    mirror: false,
    colorHex: primaryHex,
    cReal: params.c[0],
    cImag: params.c[1],
    solidRadius: PYLON_SOLID_RADIUS_M,
  };
  const conePylon: PylonSpec = {
    id: "cone",
    label: "CONE · c̄",
    x: PYLON_GAP_M,
    y: coreHeight,
    z: 0.0,
    height: pylonHeight,
    sides: pylonSides,
    mirror: true,
    colorHex: secondaryHex,
    cReal: params.c[0],
    cImag: -params.c[1],
    solidRadius: PYLON_SOLID_RADIUS_M,
  };
  solids.push(
    { kind: "circle", id: "pylon_rod", x: rodPylon.x, z: rodPylon.z, radius: rodPylon.solidRadius },
    { kind: "circle", id: "pylon_cone", x: conePylon.x, z: conePylon.z, radius: conePylon.solidRadius },
  );

  // 4. Heart Orrery floating at (0, coreHeight + 11, 0)
  const heart: HeartSpec = {
    x: 0.0,
    y: coreHeight + HEART_ELEVATION_M,
    z: 0.0,
    ringCount: heartRingsForTier(development.tier),
    energy: development.energy,
    shaftHeight: devShaftHeightForTier(development.tier),
    hasCapitalHalo: development.tier >= 5,
  };

  // 5. Three Wells at r = 17 m (210° Fornax, 270° Eris, 330° Tethys)
  const wells: WellSpec[] = WELL_DEFS.map((w) => {
    const rad = (w.angleDeg * Math.PI) / 180.0;
    const x = Math.cos(rad) * WELL_RADIUS_M;
    const z = Math.sin(rad) * WELL_RADIUS_M;
    const y = heightfield.heightAt(x, z);
    solids.push({ kind: "circle", id: `well_${w.key}`, x, z, radius: WELL_SOLID_RADIUS_M });
    return {
      key: w.key,
      label: w.label,
      what: w.what,
      colorHex: w.color,
      angleDeg: w.angleDeg,
      x,
      y,
      z,
      solidRadius: WELL_SOLID_RADIUS_M,
    };
  });

  // 6. WORLD Plinth at (0, -11.5)
  const worldPlinth: WorldPlinthSpec = {
    x: WORLD_PLINTH_XZ.x,
    y: heightfield.heightAt(WORLD_PLINTH_XZ.x, WORLD_PLINTH_XZ.z),
    z: WORLD_PLINTH_XZ.z,
    height: 2.4,
  };
  solids.push(makeObbFromForward("world_plinth", worldPlinth.x, worldPlinth.z, 1.2, 1.2, 0, 1));

  // 7. Steward NPC at (5.6, 12.4) facing Arrival (0, 16)
  const stewardY = heightfield.heightAt(STEWARD_XZ.x, STEWARD_XZ.z);
  const stewardSeed = Number.parseInt(territory.entropy.slice(-6) || "7", 10) || 7;
  const steward: StewardSpec = {
    x: STEWARD_XZ.x,
    y: stewardY,
    z: STEWARD_XZ.z,
    // Look toward arrival (0, 16) from (5.6, 12.4) -> dx = -5.6, dz = +3.6 -> atan2(-5.6, 3.6)
    wireYaw: Math.atan2(ARRIVAL_XZ.x - STEWARD_XZ.x, ARRIVAL_XZ.z - STEWARD_XZ.z),
    npcSeed: stewardSeed,
    lecternX: STEWARD_XZ.x - 0.9,
    lecternZ: STEWARD_XZ.z - 0.4,
  };
  solids.push(
    { kind: "circle", id: "steward_npc", x: steward.x, z: steward.z, radius: 0.45 },
    { kind: "circle", id: "steward_lectern", x: steward.lecternX, z: steward.lecternZ, radius: 0.5 },
  );

  // 8. Development Landing Pads (Settlement Tier >= 2)
  const devPads: DevPadSpec[] = [];
  if (development.tier >= 2) {
    for (const side of [-1, 1] as const) {
      const px = side * DEV_PAD_X_M;
      const pz = DEV_PAD_Z_M;
      const py = heightfield.heightAt(px, pz);
      const crate = { x: px + side * 3.4, z: pz - 1.2 };
      const barrel = { x: px + side * 3.6, z: pz + 1.0 };
      const accessPoint = { x: px + side * -3.0, z: pz - 2.6 };
      devPads.push({ side, x: px, y: py, z: pz, crate, barrel, accessPoint });
      solids.push(
        { kind: "circle", id: `dev_crate_${side}`, x: crate.x, z: crate.z, radius: 0.75 },
        { kind: "circle", id: `dev_barrel_${side}`, x: barrel.x, z: barrel.z, radius: 0.55 },
        { kind: "circle", id: `dev_ap_${side}`, x: accessPoint.x, z: accessPoint.z, radius: 0.65 },
      );
    }
  }

  // 9. Void Monolith at (-26, 18), facing Core (0, 0)
  const monoLen = Math.hypot(VOID_MONOLITH_XZ.x, VOID_MONOLITH_XZ.z);
  const monoFwdX = -VOID_MONOLITH_XZ.x / monoLen;
  const monoFwdZ = -VOID_MONOLITH_XZ.z / monoLen;
  const voidMonolith: VoidMonolithSpec = {
    x: VOID_MONOLITH_XZ.x,
    y: heightfield.heightAt(VOID_MONOLITH_XZ.x, VOID_MONOLITH_XZ.z) - 0.2,
    z: VOID_MONOLITH_XZ.z,
    width: 2.4,
    depth: 0.5,
    height: 6.0,
    fwdX: monoFwdX,
    fwdZ: monoFwdZ,
  };
  solids.push(
    makeObbFromForward(
      "void_monolith",
      voidMonolith.x,
      voidMonolith.z,
      voidMonolith.width,
      voidMonolith.depth + 0.3,
      voidMonolith.fwdX,
      voidMonolith.fwdZ,
    ),
  );

  // 10. Arcade Front / Sunny's Pub at (+26, 18), facing Core (0, 0)
  const isPub = isSunnyPubTerritory(territory.address);
  const arcLen = Math.hypot(ARCADE_FRONT_XZ.x, ARCADE_FRONT_XZ.z);
  const arcFwdX = -ARCADE_FRONT_XZ.x / arcLen;
  const arcFwdZ = -ARCADE_FRONT_XZ.z / arcLen;
  const arcCenterX = ARCADE_FRONT_XZ.x - arcFwdX * 3.5; // local z = -3.5 behind front face
  const arcCenterZ = ARCADE_FRONT_XZ.z - arcFwdZ * 3.5;
  const door = arcadeDoorXZ();

  const arcadeFront: ArcadeFrontSpec = {
    isPub,
    title: isPub ? "SUNNY'S PUB" : "ARCADE",
    subtitle: isPub
      ? "bar · arcade · pool · cards · Telegram TV"
      : "cabinets · pool · cards in the back",
    frontX: ARCADE_FRONT_XZ.x,
    frontZ: ARCADE_FRONT_XZ.z,
    centerX: arcCenterX,
    centerZ: arcCenterZ,
    y: heightfield.heightAt(ARCADE_FRONT_XZ.x, ARCADE_FRONT_XZ.z) - 0.3,
    width: 11.0,
    depth: 7.0,
    height: 6.0,
    fwdX: arcFwdX,
    fwdZ: arcFwdZ,
    doorX: door.x,
    doorZ: door.z,
  };
  solids.push(
    makeObbFromForward(
      "arcade_front",
      arcadeFront.centerX,
      arcadeFront.centerZ,
      arcadeFront.width,
      arcadeFront.depth,
      arcadeFront.fwdX,
      arcadeFront.fwdZ,
    ),
  );

  // 11. Skyline BarColumns (live board if supplied, otherwise honest snapshot silhouettes)
  const useLive = liveBoard !== undefined && liveBoard.length > 0;
  const board = useLive ? liveBoard : buildSnapshotSkylineBoard(development);
  const barColumns = buildBarColumns(
    board,
    (x, z) => heightfield.heightAt(x, z),
    useLive,
  );
  for (const col of barColumns) {
    solids.push(
      makeObbFromYaw(`bar_col_${col.rank}`, col.x, col.z, col.width, col.width, col.rotY),
    );
  }

  // 12. Interaction Zones (exact priority order from territory_v2.gd:562 + act_loop.gd:90)
  const interactZones: InteractZone[] = [
    {
      kind: "su",
      keyHint: "E",
      title: "Rod Pylon · Su",
      prompt: "Su at Rod Pylon (react with this territory)",
      x: rodPylon.x,
      z: rodPylon.z,
      radius: 4.0,
    },
    {
      kind: "su",
      keyHint: "E",
      title: "Cone Pylon · Su",
      prompt: "Su at Cone Pylon (mirror reaction c̄)",
      x: conePylon.x,
      z: conePylon.z,
      radius: 4.0,
    },
    {
      kind: "beat",
      keyHint: "E",
      title: "The Heart · Beat",
      prompt: "Beat at the Heart Orrery",
      x: 0.0,
      z: 0.0,
      radius: 3.0,
    },
    {
      kind: "room",
      keyHint: "E",
      title: "The Room",
      prompt: `Enter ${territory.name} Hall`,
      x: room.doorX,
      z: room.doorZ,
      radius: 3.0,
    },
    {
      kind: "void",
      keyHint: "E",
      title: "The Void Monolith",
      prompt: "Step into The Void (global board)",
      x: voidMonolith.x,
      z: voidMonolith.z,
      radius: 4.5,
    },
    {
      kind: "world",
      keyHint: "E",
      title: "WORLD Plinth",
      prompt: "Inspect WORLD lattice range",
      x: worldPlinth.x,
      z: worldPlinth.z,
      radius: 2.5,
    },
    {
      kind: isPub ? "pub" : "arcade",
      keyHint: "E",
      title: isPub ? "Sunny's Pub" : "Rave Arcade",
      prompt: isPub
        ? "Enter Sunny's Pub (bar, arcade, pool, cards & TG TV)"
        : "Enter Rave Arcade (cabinets, pool & cards)",
      x: arcadeFront.doorX,
      z: arcadeFront.doorZ,
      radius: ARCADE_DOOR_REACH_M,
    },
    {
      kind: "steward",
      keyHint: "E",
      title: "Steward",
      prompt: "Speak with the Steward",
      x: steward.x,
      z: steward.z,
      radius: STEWARD_REACH_M,
    },
  ];

  return {
    territory,
    params,
    development,
    coreHeight,
    primaryHex,
    secondaryHex,
    plazaRadius: PLAZA_RADIUS_M,
    bollards,
    room,
    pylons: [rodPylon, conePylon],
    heart,
    wells,
    worldPlinth,
    steward,
    devPads,
    voidMonolith,
    arcadeFront,
    barColumns,
    solids,
    interactZones,
  };
}

/**
 * Finds the active interaction zone at world `(x, z)` using exact
 * `territory_v2.gd:562` priority order.
 */
export function zoneAt(x: number, z: number, layout: CoreLayout): InteractZone | null {
  for (const zone of layout.interactZones) {
    if (Math.hypot(x - zone.x, z - zone.z) < zone.radius) {
      return zone;
    }
  }
  return null;
}
