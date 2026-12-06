/**
 * Deterministic Sequential Outer Site Solver & Terrace Elevation Law —
 * exact port of `dysnomia-game/scripts/world/{territory_layout,territory_v2}.gd`,
 * `funfair/fair_site.gd`, `garage/garage_site.gd`,
 * `skyline/{landmark_plan,landmark}.gd`, and `exchange/{swap_hall,exchanges}.gd`.
 *
 * Standing Technical Laws:
 *  - AGENTS.md §3.8: ALWAYS solve strictly in order:
 *      1. FairSite (r = 42)
 *      2. GarageSite (r = 17, avoids Fair with FAIR_RADIUS + 10)
 *      3. LandmarkPlan.tower_site (r = 30, avoids Fair + Garage)
 *      4. LandmarkPlan.ring_site (r = 14, ideal 150 m from tower, avoids Fair + Garage + tower)
 *      5. SwapHall.find_site (r = 20, avoids Fair + Garage + tower + ring — ALWAYS
 *         passing Landmark sites even on Tier 0–1 territories!)
 *  - AGENTS.md §3.5: Inside every built outer-site terrace footprint, walkable
 *    `y = coreHeight + site.top + 0.12` (flat terrace), blending smoothly across
 *    the embankment rim down to `heightfield.heightAt(x, z)`.
 *  - AGENTS.md §3.9: 100% pure Godot-metre math with zero PixiJS or DOM imports.
 */

import { TAU } from "./deepField";
import {
  HALF_M,
  JuliaHeightfield,
  SIZE_M,
  clamp,
  fposmod,
  lerp,
  smoothstep,
} from "./heightfield";
import {
  BAR_ARC_FROM_DEG,
  BAR_ARC_TO_DEG,
  BAR_RINGS,
} from "./coreLayout";
import {
  bigIntLog10,
  type TerritoryDevelopment,
} from "./registry";
import { makeObbFromForward, makeObbFromYaw, type SolidShape } from "./collision";

// --- TerritoryLayout & Shared Constants (territory_layout.gd) ----------------

export const EDGE_M = SIZE_M; // 724.0
export const TERRITORY_SCALE = EDGE_M / 512.0; // 1.4140625
export const BORDER_KEEP_M = HALF_M - 24.0; // 338.0
export const SITE_GRID_M = 16.0;
export const DEFAULT_LAND_FLOOR_M = -2.5;
export const TERRACE_LIFT_M = 0.12;

export interface Point2XZ {
  readonly x: number;
  readonly z: number;
}

/** Core's fixed landmarks relative to (0, 0): Core, arcade, monolith, plinth, arrival. */
export const CORE_KEEP_CLEAR: readonly Point2XZ[] = [
  { x: 0, z: 0 },
  { x: 26, z: 18 },
  { x: -26, z: 18 },
  { x: 0, z: -11.5 },
  { x: 0, z: 16 },
];

export function gridSteps(step: number = SITE_GRID_M, reach: number = BORDER_KEEP_M): number {
  return Math.ceil(reach / step);
}

export function insideBorderKeep(x: number, z: number, radius: number): boolean {
  return Math.max(Math.abs(x), Math.abs(z)) + radius <= BORDER_KEEP_M;
}

// --- FairSite Constants (fair_site.gd) ---------------------------------------

export const FAIR_AT: Point2XZ = Object.freeze({ x: 0.0, z: 112.0 * TERRITORY_SCALE }); // (0, 158.375)
export const FAIR_REACH = 205.0 * TERRITORY_SCALE; // 289.8828125
export const FAIR_RADIUS = 42.0;
export const FAIR_CLEAR_M = 62.0;
export const FAIR_MIN_CORE = 78.0 * TERRITORY_SCALE; // 110.296875
export const FAIR_TIER_NAMES = [
  "Surveyed Lot",
  "Night Market",
  "Fairground",
  "Grand Fair",
] as const;

export function fairTierForDev(devTier: number): 0 | 1 | 2 | 3 {
  const table: readonly (0 | 1 | 2 | 3)[] = [0, 0, 1, 2, 3, 3];
  return table[clamp(Math.trunc(devTier), 0, 5)]!;
}

// --- GarageSite Constants (garage_site.gd & vehicle_specs.gd) ----------------

export const GARAGE_AT: Point2XZ = Object.freeze({ x: 0.0, z: 48.0 });
export const GARAGE_RADIUS = 17.0;
export const GARAGE_BAY_RING = 10.5;
export const GARAGE_BAY_SPREAD_DEG = 68.0;

export const GARAGE_KEEP_OUT: readonly { readonly x: number; readonly z: number; readonly clearance: number }[] = [
  { x: 0, z: 0, clearance: 30.0 },
  { x: 26, z: 18, clearance: 9.0 },
  { x: -26, z: 18, clearance: 7.0 },
  { x: 15.5, z: 9, clearance: 4.0 },
  { x: -15.5, z: 9, clearance: 4.0 },
  { x: 0, z: 16, clearance: 2.0 },
];

export const VEHICLE_KINDS = ["rover", "hoverbike", "skimmer", "hopper", "crawler"] as const;
export type VehicleKind = (typeof VEHICLE_KINDS)[number];

export const VEHICLE_META: Readonly<
  Record<VehicleKind, { readonly name: string; readonly mode: string; readonly maxSpeed: number; readonly blurb: string }>
> = {
  rover: {
    name: "Regolith Rover",
    mode: "wheels",
    maxSpeed: 20,
    blurb: "Six wheels on long soft springs. Space hops, Ctrl slides it round.",
  },
  hoverbike: {
    name: "Hoverbike",
    mode: "hover",
    maxSpeed: 34,
    blurb: "The fastest thing on the moon. Drifts; sails off the Julia coast.",
  },
  skimmer: {
    name: "Crest Skimmer",
    mode: "hover",
    maxSpeed: 28,
    blurb: "A low jet-sled. Space jumps the plateau crests.",
  },
  hopper: {
    name: "Lander Hopper",
    mode: "thrust",
    maxSpeed: 18,
    blurb: "A small VTOL. Hold Space to lift while the tank lasts.",
  },
  crawler: {
    name: "Bar Crawler",
    mode: "tracks",
    maxSpeed: 11,
    blurb: "A tracked hauler for the territory's top towers. Climbs anything.",
  },
};

export interface GarageBaySpec {
  readonly kind: VehicleKind;
  readonly name: string;
  readonly localX: number;
  readonly localZ: number;
  readonly worldX: number;
  readonly worldZ: number;
  readonly yaw: number;
}

// --- LandmarkPlan Constants (landmark_plan.gd) -------------------------------

export const LANDMARK_FLOOR_M = 4.0;
export const LANDMARK_PLAZA_R = 30.0;
export const LANDMARK_RING_R = 14.0;
export const LANDMARK_LIFT_HALF = 2.0;
export const LANDMARK_LIFT_GAP = 1.5;
export const LANDMARK_PREFER: Point2XZ = Object.freeze({ x: 0.0, z: -150.0 * TERRITORY_SCALE });
export const LANDMARK_CORE_CLEAR = 84.0 * TERRITORY_SCALE;

export type LandmarkKind = "inn" | "hotel" | "supertall" | "burj";

interface LandmarkClassDef {
  readonly kind: LandmarkKind;
  readonly title: string;
  readonly lo: number;
  readonly hi: number;
  readonly logLo: number;
  readonly logHi: number;
}

const LANDMARK_CLASSES: readonly (LandmarkClassDef | null)[] = [
  null, // 0 Wild
  null, // 1 Outpost
  { kind: "inn", title: "Sky Inn", lo: 64.0, hi: 112.0, logLo: 4.0, logHi: 6.0 },
  { kind: "hotel", title: "Grand Hotel", lo: 128.0, hi: 232.0, logLo: 6.0, logHi: 8.0 },
  { kind: "supertall", title: "Supertall", lo: 260.0, hi: 400.0, logLo: 8.0, logHi: 9.0 },
  { kind: "burj", title: "Burj", lo: 440.0, hi: 600.0, logLo: 9.0, logHi: 11.0 },
];

export interface LandmarkSpec {
  readonly kind: LandmarkKind;
  readonly title: string;
  readonly signName: string;
  readonly roof: number;
  readonly floors: number;
  readonly top: number;
  readonly deck: number;
}

export type LandmarkMass =
  | {
      readonly shape: "box";
      readonly sizeX: number;
      readonly sizeY: number;
      readonly sizeZ: number;
      readonly posX: number;
      readonly posY: number;
      readonly posZ: number;
      readonly yaw: number;
    }
  | {
      readonly shape: "cyl";
      readonly radius: number;
      readonly height: number;
      readonly posX: number;
      readonly posY: number;
      readonly posZ: number;
    };

export interface LandmarkLiftSpec {
  readonly x: number;
  readonly z: number;
  readonly half: number;
}

export interface LandmarkPlankSpec {
  readonly bearing: number;
  readonly from: number;
  readonly to: number;
}

// --- SwapHall Constants (swap_hall.gd) ---------------------------------------

export const SWAP_HALL_RADIUS = 20.0;
export const SWAP_HALL_W = 24.0;
export const SWAP_HALL_BACK = -8.0;
export const SWAP_HALL_SIDE_FRONT = 2.0;
export const SWAP_HALL_BULGE = 6.0;
export const SWAP_HALL_H = 8.0;
export const SWAP_HALL_DOOR_HALF = 2.6;
export const SWAP_HALL_PREFER: Point2XZ = Object.freeze({
  x: 0.3 * SIZE_M, // 217.2
  z: -0.08 * SIZE_M, // -57.92
});

// --- Site Search Result & Resolved Territory Sites Types ---------------------

export interface SiteSearchResult {
  readonly ok: boolean;
  readonly at: Point2XZ;
  readonly top: number;
  readonly low: number;
  readonly land: number;
  readonly score?: number;
}

export type OuterSiteKind = "fair" | "garage" | "landmark" | "ring" | "swap_hall";

export interface TerraceFootprint {
  readonly kind: OuterSiteKind;
  readonly label: string;
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  /** Exact walkable terrace elevation: `coreHeight + site.top + 0.12`. */
  readonly terraceY: number;
  /** Embankment depth below `terraceY` (metres). */
  readonly depth: number;
  /** Horizontal embankment ramp width outside `radius` (metres). */
  readonly slopeWidth: number;
  /** Relative `site.top` from `find_site` (height above `coreHeight`). */
  readonly siteTop: number;
  /** Relative `site.low` from `find_site` (height above `coreHeight`). */
  readonly siteLow: number;
  readonly onLand: boolean;
  readonly built: boolean;
}

export interface FairSiteResolved extends TerraceFootprint {
  readonly kind: "fair";
  readonly fairTier: 0 | 1 | 2 | 3;
  readonly fairTierName: string;
}

export interface GarageSiteResolved extends TerraceFootprint {
  readonly kind: "garage";
  readonly outwardX: number;
  readonly outwardZ: number;
  readonly bays: readonly GarageBaySpec[];
}

export interface LandmarkSiteResolved extends TerraceFootprint {
  readonly kind: "landmark";
  readonly spec: LandmarkSpec | null;
  readonly rotY: number;
  readonly masses: readonly LandmarkMass[];
  readonly lift: LandmarkLiftSpec | null;
  readonly deckRadius: number;
  readonly plank: LandmarkPlankSpec | null;
}

export interface RingSiteResolved extends TerraceFootprint {
  readonly kind: "ring";
  readonly distFromTower: number;
}

export interface SwapHallSiteResolved extends TerraceFootprint {
  readonly kind: "swap_hall";
  readonly isLot: boolean;
  readonly rotY: number;
  readonly fwdX: number;
  readonly fwdZ: number;
}

export interface OuterSiteInteractZone {
  readonly kind: OuterSiteKind;
  readonly keyHint: string;
  readonly title: string;
  readonly prompt: string;
  readonly x: number;
  readonly z: number;
  readonly radius: number;
}

export interface TerritorySites {
  readonly coreHeight: number;
  readonly devTier: number;
  readonly fair: FairSiteResolved;
  readonly garage: GarageSiteResolved;
  readonly landmark: LandmarkSiteResolved;
  readonly ring: RingSiteResolved;
  readonly swapHall: SwapHallSiteResolved;
  /** Only currently built terraces (Fair, Garage, SwapHall; plus Landmark & Ring on Tier >= 2). */
  readonly builtTerraces: readonly TerraceFootprint[];
  readonly solids: readonly SolidShape[];
  readonly interactZones: readonly OuterSiteInteractZone[];
}

export interface AvoidCircle {
  readonly x: number;
  readonly z: number;
  readonly minDist: number;
}

export interface OtherSiteFootprint {
  readonly x: number;
  readonly z: number;
  readonly radius: number;
}

export type RelativeHeightFn = (x: number, z: number) => number;

// --- Pure Angle Helpers (Godot parity) ---------------------------------------

function wrapPi(a: number): number {
  let v = ((a + Math.PI) % TAU + TAU) % TAU - Math.PI;
  if (v < -Math.PI) v += TAU;
  return v;
}

function angleDifference(from: number, to: number): number {
  const diff = (to - from) % TAU;
  return ((2 * diff) % TAU) - diff;
}

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180.0;
}

// --- Step 1: FairSite.find_site (fair_site.gd:59) ----------------------------

export function findFairSite(
  heightFn: RelativeHeightFn,
  landFloor: number = DEFAULT_LAND_FLOOR_M,
): SiteSearchResult {
  let best: SiteSearchResult | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  let fallback: SiteSearchResult = {
    ok: false,
    at: FAIR_AT,
    top: 0,
    low: 0,
    land: -1.0,
  };

  const g = gridSteps(16.0, FAIR_REACH);
  for (let gx = -g; gx <= g; gx++) {
    const cx = gx * 16.0;
    for (let gz = -g; gz <= g; gz++) {
      const cz = gz * 16.0;
      const distCore = Math.hypot(cx, cz);
      if (
        distCore > FAIR_REACH ||
        distCore < FAIR_MIN_CORE ||
        !insideBorderKeep(cx, cz, FAIR_RADIUS)
      ) {
        continue;
      }

      let clear = true;
      for (let i = 0; i < CORE_KEEP_CLEAR.length; i++) {
        const k = CORE_KEEP_CLEAR[i]!;
        if (Math.hypot(cx - k.x, cz - k.z) < FAIR_CLEAR_M) {
          clear = false;
          break;
        }
      }
      if (!clear) continue;

      let top = Number.NEGATIVE_INFINITY;
      let low = Number.POSITIVE_INFINITY;
      let onLand = 0;
      let n = 0;

      for (const ring of [0.0, 0.5, 1.0]) {
        const steps = ring === 0.0 ? 1 : 12;
        for (let i = 0; i < steps; i++) {
          const a = (TAU * i) / steps;
          const px = cx + Math.cos(a) * FAIR_RADIUS * ring;
          const pz = cz + Math.sin(a) * FAIR_RADIUS * ring;
          const h = heightFn(px, pz);
          if (h > top) top = h;
          if (h < low) low = h;
          n += 1;
          if (h >= landFloor) onLand += 1;
        }
      }

      const land = onLand / n;
      if (land > fallback.land) {
        fallback = { ok: false, at: { x: cx, z: cz }, top, low, land };
      }
      if (onLand < n) continue;

      const score = (top - low) * 4.0 + Math.hypot(cx - FAIR_AT.x, cz - FAIR_AT.z) * 0.05;
      if (score < bestScore) {
        bestScore = score;
        best = { ok: true, at: { x: cx, z: cz }, top, low, land: 1.0, score };
      }
    }
  }

  return best ?? fallback;
}

// --- Step 2: GarageSite.find_site (garage_site.gd:54) ------------------------

export function isInSkylineArc(x: number, z: number): boolean {
  const a = fposmod((Math.atan2(z, x) * 180.0) / Math.PI, 360.0);
  const d = Math.hypot(x, z);
  return (
    d > BAR_RINGS[0] - GARAGE_RADIUS - 4.0 &&
    d < BAR_RINGS[1] + GARAGE_RADIUS + 4.0 &&
    a > BAR_ARC_FROM_DEG - 12.0 &&
    a < BAR_ARC_TO_DEG + 12.0
  );
}

export function findGarageSite(
  heightFn: RelativeHeightFn,
  extraKeepOut: readonly { readonly x: number; readonly z: number; readonly clearance: number }[] = [],
  landFloor: number = DEFAULT_LAND_FLOOR_M,
): SiteSearchResult {
  let best: SiteSearchResult | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  let fallback: SiteSearchResult = {
    ok: false,
    at: GARAGE_AT,
    top: 0,
    low: 0,
    land: -1.0,
  };

  const keep = [...GARAGE_KEEP_OUT, ...extraKeepOut];

  for (let gx = -19; gx <= 19; gx++) {
    const cx = gx * 5.0;
    for (let gz = -19; gz <= 19; gz++) {
      const cz = gz * 5.0;
      if (Math.hypot(cx, cz) > 96.0) continue;

      let clear = true;
      for (let i = 0; i < keep.length; i++) {
        const k = keep[i]!;
        if (Math.hypot(cx - k.x, cz - k.z) < k.clearance + GARAGE_RADIUS) {
          clear = false;
          break;
        }
      }
      if (clear && isInSkylineArc(cx, cz)) {
        clear = false;
      }
      if (!clear) continue;

      let top = Number.NEGATIVE_INFINITY;
      let low = Number.POSITIVE_INFINITY;
      let onLand = 0;
      let n = 0;

      for (const ring of [0.0, 0.55, 1.0]) {
        const steps = ring === 0.0 ? 1 : 10;
        for (let i = 0; i < steps; i++) {
          const a = (TAU * i) / steps;
          const px = cx + Math.cos(a) * GARAGE_RADIUS * ring;
          const pz = cz + Math.sin(a) * GARAGE_RADIUS * ring;
          const h = heightFn(px, pz);
          if (h > top) top = h;
          if (h < low) low = h;
          n += 1;
          if (h >= landFloor) onLand += 1;
        }
      }

      const land = onLand / n;
      if (land > fallback.land) {
        fallback = { ok: false, at: { x: cx, z: cz }, top, low, land };
      }
      if (onLand < n) continue;

      const score = (top - low) * 4.0 + Math.hypot(cx - GARAGE_AT.x, cz - GARAGE_AT.z) * 0.08;
      if (score < bestScore) {
        bestScore = score;
        best = { ok: true, at: { x: cx, z: cz }, top, low, land: 1.0, score };
      }
    }
  }

  return best ?? fallback;
}

export function garageBayLayout(padX: number, padZ: number): {
  readonly outwardX: number;
  readonly outwardZ: number;
  readonly bays: readonly GarageBaySpec[];
} {
  const len = Math.hypot(padX, padZ);
  const ox = len > 0.1 ? padX / len : 0.0;
  const oz = len > 0.1 ? padZ / len : 1.0;

  const n = VEHICLE_KINDS.length;
  const bays: GarageBaySpec[] = [];
  for (let i = 0; i < n; i++) {
    const kind = VEHICLE_KINDS[i]!;
    const a = degToRad(lerp(-GARAGE_BAY_SPREAD_DEG, GARAGE_BAY_SPREAD_DEG, i / (n - 1)));
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    // Godot Vector2.rotated(a) = (x*cos - y*sin, x*sin + y*cos)
    const dx = (ox * ca - oz * sa) * GARAGE_BAY_RING;
    const dz = (ox * sa + oz * ca) * GARAGE_BAY_RING;
    const dLen = Math.hypot(dx, dz);
    const faceX = -dx / dLen;
    const faceZ = -dz / dLen;
    bays.push({
      kind,
      name: VEHICLE_META[kind].name,
      localX: dx,
      localZ: dz,
      worldX: padX + dx,
      worldZ: padZ + dz,
      yaw: Math.atan2(-faceX, -faceZ),
    });
  }

  return { outwardX: ox, outwardZ: oz, bays };
}

// --- Steps 3 & 4: LandmarkPlan (landmark_plan.gd) ----------------------------

export function landmarkSignName(kind: LandmarkKind, qingName: string): string {
  let n = qingName.trim().toUpperCase();
  if (n.endsWith(" QING")) {
    n = n.slice(0, n.length - 5).trim();
  }
  if (n === "") {
    n = "QING";
  }
  switch (kind) {
    case "burj":
      return `BURJ ${n}`;
    case "supertall":
      return `${n} TOWER`;
    case "hotel":
      return `HOTEL ${n}`;
    case "inn":
      return `${n} SKY INN`;
  }
}

export function landmarkSpec(
  tier: number,
  hypobarLog10: number,
  qingName: string = "QING",
): LandmarkSpec | null {
  const idx = Math.trunc(tier);
  if (idx < 2 || idx >= LANDMARK_CLASSES.length) {
    return null;
  }
  const c = LANDMARK_CLASSES[idx];
  if (!c) return null;

  const f = clamp((hypobarLog10 - c.logLo) / (c.logHi - c.logLo), 0.0, 1.0);
  const rawRoof = lerp(c.lo, c.hi, f);
  const floors = Math.round(rawRoof / LANDMARK_FLOOR_M);
  const roof = floors * LANDMARK_FLOOR_M;

  let top = roof;
  if (c.kind === "burj") {
    top = roof + roof * 0.32;
  } else if (c.kind === "supertall") {
    top = roof + 24.0;
  }

  return {
    kind: c.kind,
    title: c.title,
    signName: landmarkSignName(c.kind, qingName),
    roof,
    floors,
    top,
    deck: roof,
  };
}

export function landmarkMasses(spec: LandmarkSpec | null): LandmarkMass[] {
  if (!spec) return [];
  const roof = spec.roof;
  const out: LandmarkMass[] = [];
  switch (spec.kind) {
    case "inn":
      out.push({ shape: "box", sizeX: 20, sizeY: roof, sizeZ: 20, posX: 0, posY: roof * 0.5, posZ: 0, yaw: 0 });
      out.push({ shape: "box", sizeX: 26, sizeY: 12, sizeZ: 24, posX: 0, posY: 6, posZ: -2, yaw: 0 });
      break;
    case "hotel":
      out.push({ shape: "box", sizeX: 30, sizeY: roof, sizeZ: 14, posX: 0, posY: roof * 0.5, posZ: 0, yaw: 0 });
      for (const side of [-1, 1]) {
        const h1 = roof * 0.72;
        out.push({ shape: "box", sizeX: 12, sizeY: h1, sizeZ: 12, posX: side * 19.0, posY: h1 * 0.5, posZ: -3, yaw: 0 });
        const h2 = roof * 0.45;
        out.push({ shape: "box", sizeX: 10, sizeY: h2, sizeZ: 10, posX: side * 25.0, posY: h2 * 0.5, posZ: -6, yaw: 0 });
      }
      break;
    case "supertall": {
      const n = 24;
      const seg = roof / n;
      for (let i = 0; i < n; i++) {
        const f = (i + 0.5) / n;
        const w = 26.0 * (1.0 - 0.35 * f);
        out.push({
          shape: "box",
          sizeX: w,
          sizeY: seg + 0.02,
          sizeZ: w,
          posX: 0,
          posY: seg * (i + 0.5),
          posZ: 0,
          yaw: degToRad(45.0) * f,
        });
      }
      break;
    }
    case "burj": {
      out.push({ shape: "cyl", radius: 9.0, height: roof, posX: 0, posY: roof * 0.5, posZ: 0 });
      for (let wi = 0; wi < 3; wi++) {
        const a = degToRad(30.0 + 120.0 * wi);
        const dirX = Math.cos(a);
        const dirZ = Math.sin(a);
        let y0 = 0.0;
        for (let j = 0; j < 6; j++) {
          const y1 = roof * (0.22 + 0.12 * j + 0.035 * wi);
          const length = 22.0 - j * 2.4;
          const width = 10.0 - j * 0.6;
          out.push({
            shape: "box",
            sizeX: length,
            sizeY: y1 - y0,
            sizeZ: width,
            posX: dirX * length * 0.5,
            posY: (y0 + y1) * 0.5,
            posZ: dirZ * length * 0.5,
            yaw: -a,
          });
          y0 = y1;
        }
      }
      break;
    }
  }
  return out;
}

export function inLandmarkFootprint(px: number, pz: number, m: LandmarkMass): boolean {
  const dx = px - m.posX;
  const dz = pz - m.posZ;
  if (m.shape === "cyl") {
    return Math.hypot(dx, dz) <= m.radius;
  }
  // Godot Vector2.rotated(m.yaw): (dx*cos - dz*sin, dx*sin + dz*cos)
  const ca = Math.cos(m.yaw);
  const sa = Math.sin(m.yaw);
  const rx = dx * ca - dz * sa;
  const rz = dx * sa + dz * ca;
  return Math.abs(rx) <= m.sizeX * 0.5 && Math.abs(rz) <= m.sizeZ * 0.5;
}

function landmarkReach(masses: readonly LandmarkMass[], bearing: number): number {
  const dx = Math.cos(bearing);
  const dz = Math.sin(bearing);
  let r = 0.0;
  for (let d = 0.0; d < 80.0; d += 0.5) {
    for (let i = 0; i < masses.length; i++) {
      if (inLandmarkFootprint(dx * d, dz * d, masses[i]!)) {
        r = d;
        break;
      }
    }
  }
  return r;
}

export function landmarkLift(spec: LandmarkSpec, masses?: readonly LandmarkMass[]): LandmarkLiftSpec {
  const ms = masses ?? landmarkMasses(spec);
  let front = 0.0;
  for (const x of [-LANDMARK_LIFT_HALF, 0.0, LANDMARK_LIFT_HALF]) {
    for (let d = 0.0; d < 60.0; d += 0.25) {
      let inside = false;
      for (let i = 0; i < ms.length; i++) {
        if (inLandmarkFootprint(x, d, ms[i]!)) {
          inside = true;
          break;
        }
      }
      if (inside && d > front) {
        front = d;
      }
    }
  }
  return { x: 0.0, z: front + LANDMARK_LIFT_GAP + LANDMARK_LIFT_HALF, half: LANDMARK_LIFT_HALF };
}

export function landmarkDeckRadius(spec: LandmarkSpec, masses?: readonly LandmarkMass[]): number {
  const ms = masses ?? landmarkMasses(spec);
  let top = 0.0;
  for (const m of ms) {
    const hh = (m.shape === "cyl" ? m.height : m.sizeY) * 0.5;
    if (m.posY + hh >= spec.roof - 0.5) {
      const reachXz = m.shape === "cyl" ? m.radius : Math.hypot(m.sizeX, m.sizeZ) * 0.5;
      if (reachXz > top) top = reachXz;
    }
  }
  const lz = landmarkLift(spec, ms).z;
  return Math.max(top + 3.0, lz + LANDMARK_LIFT_HALF + 2.5);
}

export function landmarkOrient(spec: LandmarkSpec, ringAngle: number, coreAngle: number): number {
  const faceCore = Math.PI * 0.5 - coreAngle;
  let cands: number[];
  if (spec.kind === "burj") {
    cands = [degToRad(210.0) - ringAngle, degToRad(330.0) - ringAngle];
  } else {
    const b = ringAngle + faceCore;
    if (Math.abs(angleDifference(Math.PI * 0.5, b)) >= degToRad(55.0)) {
      return wrapPi(faceCore);
    }
    cands = [degToRad(145.0) - ringAngle, degToRad(35.0) - ringAngle];
  }
  let best = cands[0]!;
  for (const y of cands) {
    if (Math.abs(angleDifference(Math.PI * 0.5 - y, coreAngle)) < Math.abs(angleDifference(Math.PI * 0.5 - best, coreAngle))) {
      best = y;
    }
  }
  return wrapPi(best);
}

export function landmarkPlank(
  spec: LandmarkSpec,
  targetBearing: number,
  masses?: readonly LandmarkMass[],
): LandmarkPlankSpec {
  const ms = masses ?? landmarkMasses(spec);
  let b = targetBearing;
  if (spec.kind === "burj") {
    const g0 = degToRad(210.0);
    const g1 = degToRad(330.0);
    b = Math.abs(angleDifference(b, g0)) < Math.abs(angleDifference(b, g1)) ? g0 : g1;
  } else {
    const front = Math.PI * 0.5;
    const off = angleDifference(front, b);
    if (Math.abs(off) < degToRad(55.0)) {
      b = front + (off >= 0.0 ? degToRad(55.0) : -degToRad(55.0));
    }
  }
  const r0 = landmarkDeckRadius(spec, ms) - 1.0;
  const r1 = Math.max(r0 + 6.0, landmarkReach(ms, b) + 4.0);
  return { bearing: wrapPi(b), from: r0, to: r1 };
}

/**
 * Exact port of `LandmarkPlan.find_site` (`landmark_plan.gd:242`).
 * Shared by `findLandmarkTowerSite`, `findLandmarkRingSite`, and `findSwapHallSite`.
 */
export function findLandmarkSite(
  heightFn: RelativeHeightFn,
  radius: number,
  avoid: readonly AvoidCircle[],
  prefer: Point2XZ,
  landFloor: number = DEFAULT_LAND_FLOOR_M,
  preferW: number = 0.05,
  idealDist: number = -1.0,
  from: Point2XZ = { x: 0, z: 0 },
): SiteSearchResult {
  let best: SiteSearchResult | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  let fallback: SiteSearchResult = {
    ok: false,
    at: prefer,
    top: 0,
    low: 0,
    land: -1.0,
  };

  const g = gridSteps(SITE_GRID_M, BORDER_KEEP_M);
  for (let gx = -g; gx <= g; gx++) {
    const cx = gx * 16.0;
    for (let gz = -g; gz <= g; gz++) {
      const cz = gz * 16.0;
      if (!insideBorderKeep(cx, cz, radius)) {
        continue;
      }

      let clear = true;
      for (let i = 0; i < avoid.length; i++) {
        const a = avoid[i]!;
        if (Math.hypot(cx - a.x, cz - a.z) < a.minDist) {
          clear = false;
          break;
        }
      }
      if (!clear) continue;

      let top = Number.NEGATIVE_INFINITY;
      let low = Number.POSITIVE_INFINITY;
      let onLand = 0;
      let n = 0;

      for (const ring of [0.0, 0.5, 1.0]) {
        const steps = ring === 0.0 ? 1 : 12;
        for (let i = 0; i < steps; i++) {
          const ang = (TAU * i) / steps;
          const px = cx + Math.cos(ang) * radius * ring;
          const pz = cz + Math.sin(ang) * radius * ring;
          const h = heightFn(px, pz);
          if (h > top) top = h;
          if (h < low) low = h;
          n += 1;
          if (h >= landFloor) onLand += 1;
        }
      }

      const land = onLand / n;
      if (land > fallback.land) {
        fallback = { ok: false, at: { x: cx, z: cz }, top, low, land };
      }
      if (onLand < n) continue;

      let score = (top - low) * 4.0;
      if (idealDist > 0.0) {
        score += Math.abs(Math.hypot(cx - from.x, cz - from.z) - idealDist) * preferW;
      } else {
        score += Math.hypot(cx - prefer.x, cz - prefer.z) * preferW;
      }
      if (score < bestScore) {
        bestScore = score;
        best = { ok: true, at: { x: cx, z: cz }, top, low, land: 1.0, score };
      }
    }
  }

  return best ?? fallback;
}

export function findLandmarkTowerSite(
  heightFn: RelativeHeightFn,
  others: readonly OtherSiteFootprint[] = [],
  landFloor: number = DEFAULT_LAND_FLOOR_M,
): SiteSearchResult {
  const avoid: AvoidCircle[] = [{ x: 0, z: 0, minDist: LANDMARK_CORE_CLEAR }];
  for (const k of CORE_KEEP_CLEAR) {
    avoid.push({ x: k.x, z: k.z, minDist: LANDMARK_PLAZA_R + 20.0 });
  }
  for (const o of others) {
    avoid.push({ x: o.x, z: o.z, minDist: o.radius + LANDMARK_PLAZA_R + 10.0 });
  }
  return findLandmarkSite(heightFn, LANDMARK_PLAZA_R, avoid, LANDMARK_PREFER, landFloor);
}

export function findLandmarkRingSite(
  heightFn: RelativeHeightFn,
  towerAt: Point2XZ,
  others: readonly OtherSiteFootprint[] = [],
  landFloor: number = DEFAULT_LAND_FLOOR_M,
): SiteSearchResult {
  const avoid: AvoidCircle[] = [
    { x: 0, z: 0, minDist: 74.0 },
    { x: towerAt.x, z: towerAt.z, minDist: LANDMARK_PLAZA_R + LANDMARK_RING_R + 46.0 },
  ];
  for (const k of CORE_KEEP_CLEAR) {
    avoid.push({ x: k.x, z: k.z, minDist: LANDMARK_RING_R + 30.0 });
  }
  for (const o of others) {
    avoid.push({ x: o.x, z: o.z, minDist: o.radius + LANDMARK_RING_R + 8.0 });
  }
  return findLandmarkSite(
    heightFn,
    LANDMARK_RING_R,
    avoid,
    { x: 0, z: 0 },
    landFloor,
    0.05,
    150.0,
    towerAt,
  );
}

// --- Step 5: SwapHall.find_site (swap_hall.gd:59) ----------------------------

export function findSwapHallSite(
  heightFn: RelativeHeightFn,
  others: readonly OtherSiteFootprint[],
  landFloor: number = DEFAULT_LAND_FLOOR_M,
): SiteSearchResult {
  const avoid: AvoidCircle[] = [{ x: 0, z: 0, minDist: 70.0 + SWAP_HALL_RADIUS }];
  for (const k of CORE_KEEP_CLEAR) {
    avoid.push({ x: k.x, z: k.z, minDist: SWAP_HALL_RADIUS + 22.0 });
  }
  for (const o of others) {
    avoid.push({ x: o.x, z: o.z, minDist: o.radius + SWAP_HALL_RADIUS + 8.0 });
  }
  return findLandmarkSite(heightFn, SWAP_HALL_RADIUS, avoid, SWAP_HALL_PREFER, landFloor);
}

// --- Sequential Orchestrator (territory_v2.gd:153-179) -----------------------

function makeTerraceMetrics(
  site: SiteSearchResult,
  fallbackAt: Point2XZ,
  coreHeight: number,
  maxSlope: number,
  extraDepth: number = 1.5,
): {
  readonly x: number;
  readonly z: number;
  readonly terraceY: number;
  readonly depth: number;
  readonly slopeWidth: number;
  readonly siteTop: number;
  readonly siteLow: number;
} {
  const at = site.land >= 0 ? site.at : fallbackAt;
  const siteTop = Number.isFinite(site.top) ? site.top : 0.0;
  const siteLow = Number.isFinite(site.low) ? site.low : siteTop;
  const localY = siteTop + TERRACE_LIFT_M;
  const depth = Math.max(1.5, localY - siteLow + extraDepth);
  const slopeWidth = clamp(depth * 2.2, 3.0, maxSlope);
  return {
    x: at.x,
    z: at.z,
    terraceY: coreHeight + localY,
    depth,
    slopeWidth,
    siteTop,
    siteLow,
  };
}

/**
 * Solves all 5 deterministic outer sites in exact `territory_v2.gd` sequential
 * order (`AGENTS.md` §3.8):
 *   1. FairSite (`r = 42`)
 *   2. GarageSite (`r = 17`, avoids Fair with `FAIR_RADIUS + 10`)
 *   3. LandmarkPlan.tower_site (`r = 30`, avoids Fair + Garage)
 *   4. LandmarkPlan.ring_site (`r = 14`, ideal 150 m from tower, avoids Fair + Garage + tower)
 *   5. SwapHall.find_site (`r = 20`, avoids Fair + Garage + tower + ring — ALWAYS!)
 */
export function solveTerritorySites(
  heightfield: JuliaHeightfield,
  development: TerritoryDevelopment,
  qingName: string = "QING",
): TerritorySites {
  const coreHeight = heightfield.coreHeight;
  const relHeight: RelativeHeightFn = (x, z) => heightfield.heightAt(x, z) - coreHeight;

  // 1. Affection Fair
  const fairRaw = findFairSite(relHeight);
  const fairM = makeTerraceMetrics(fairRaw, FAIR_AT, coreHeight, 14.0);
  const fTier = fairTierForDev(development.tier);
  const fair: FairSiteResolved = {
    kind: "fair",
    label: "Affection Fair",
    x: fairM.x,
    z: fairM.z,
    radius: FAIR_RADIUS,
    terraceY: fairM.terraceY,
    depth: fairM.depth,
    slopeWidth: fairM.slopeWidth,
    siteTop: fairM.siteTop,
    siteLow: fairM.siteLow,
    onLand: fairRaw.ok,
    built: true,
    fairTier: fTier,
    fairTierName: FAIR_TIER_NAMES[fTier],
  };

  // 2. Garage Pad (exact territory_v2.gd:168: passes FAIR_RADIUS + 10.0)
  const garageRaw = findGarageSite(relHeight, [
    { x: fair.x, z: fair.z, clearance: FAIR_RADIUS + 10.0 },
  ]);
  const garageM = makeTerraceMetrics(garageRaw, GARAGE_AT, coreHeight, 10.0);
  const baysInfo = garageBayLayout(garageM.x, garageM.z);
  const garage: GarageSiteResolved = {
    kind: "garage",
    label: "Vehicle Pad",
    x: garageM.x,
    z: garageM.z,
    radius: GARAGE_RADIUS,
    terraceY: garageM.terraceY,
    depth: garageM.depth,
    slopeWidth: garageM.slopeWidth,
    siteTop: garageM.siteTop,
    siteLow: garageM.siteLow,
    onLand: garageRaw.ok,
    built: true,
    outwardX: baysInfo.outwardX,
    outwardZ: baysInfo.outwardZ,
    bays: baysInfo.bays,
  };

  // 3. Skyline Landmark Tower (ALWAYS solved before SwapHall, even at Tier 0–1!)
  const fairAndGarage: OtherSiteFootprint[] = [
    { x: fair.x, z: fair.z, radius: FAIR_RADIUS },
    { x: garage.x, z: garage.z, radius: GARAGE_RADIUS },
  ];
  const towerRaw = findLandmarkTowerSite(relHeight, fairAndGarage);
  const towerM = makeTerraceMetrics(towerRaw, LANDMARK_PREFER, coreHeight, 14.0);

  // 4. Base-Jump Landing Ring (ALWAYS solved before SwapHall, even at Tier 0–1!)
  const ringRaw = findLandmarkRingSite(relHeight, { x: towerM.x, z: towerM.z }, fairAndGarage);
  const ringFallback: Point2XZ = { x: towerM.x, z: towerM.z + 150.0 };
  const ringM = makeTerraceMetrics(ringRaw, ringFallback, coreHeight, 14.0, 1.0);

  const hypoLog10 = development.hypo > 0n ? bigIntLog10(development.hypo) : Number.NEGATIVE_INFINITY;
  const lSpec = landmarkSpec(development.tier, hypoLog10, qingName);
  const hasTower = lSpec !== null;

  let landmarkRotY = 0;
  let masses: LandmarkMass[] = [];
  let lift: LandmarkLiftSpec | null = null;
  let deckRadius = 0;
  let plank: LandmarkPlankSpec | null = null;

  if (lSpec) {
    masses = landmarkMasses(lSpec);
    lift = landmarkLift(lSpec, masses);
    deckRadius = landmarkDeckRadius(lSpec, masses);
    const ringDx = ringM.x - towerM.x;
    const ringDz = ringM.z - towerM.z;
    const ringAngle = Math.atan2(ringDz, ringDx);
    const coreAngle = Math.atan2(-towerM.z, -towerM.x);
    landmarkRotY = landmarkOrient(lSpec, ringAngle, coreAngle);
    plank = landmarkPlank(lSpec, ringAngle + landmarkRotY, masses);
  }

  const landmark: LandmarkSiteResolved = {
    kind: "landmark",
    label: lSpec ? lSpec.signName : "Skyline Landmark",
    x: towerM.x,
    z: towerM.z,
    radius: LANDMARK_PLAZA_R,
    terraceY: towerM.terraceY,
    depth: towerM.depth,
    slopeWidth: towerM.slopeWidth,
    siteTop: towerM.siteTop,
    siteLow: towerM.siteLow,
    onLand: towerRaw.ok,
    built: hasTower,
    spec: lSpec,
    rotY: landmarkRotY,
    masses,
    lift,
    deckRadius,
    plank,
  };

  const ring: RingSiteResolved = {
    kind: "ring",
    label: "Landing Ring",
    x: ringM.x,
    z: ringM.z,
    radius: LANDMARK_RING_R,
    terraceY: ringM.terraceY,
    depth: ringM.depth,
    slopeWidth: ringM.slopeWidth,
    siteTop: ringM.siteTop,
    siteLow: ringM.siteLow,
    onLand: ringRaw.ok,
    built: hasTower,
    distFromTower: Math.hypot(ringM.x - towerM.x, ringM.z - towerM.z),
  };

  // 5. Swap Hall (ALWAYS passes Fair + Garage + Landmark Tower + Ring even at Tier 0–1!)
  const swapOthers: OtherSiteFootprint[] = [
    ...fairAndGarage,
    { x: landmark.x, z: landmark.z, radius: LANDMARK_PLAZA_R },
    { x: ring.x, z: ring.z, radius: LANDMARK_RING_R },
  ];
  const swapRaw = findSwapHallSite(relHeight, swapOthers);
  const swapM = makeTerraceMetrics(swapRaw, SWAP_HALL_PREFER, coreHeight, 12.0);
  const swapDist = Math.hypot(swapM.x, swapM.z);
  const swapFwdX = swapDist > 1e-4 ? -swapM.x / swapDist : 0;
  const swapFwdZ = swapDist > 1e-4 ? -swapM.z / swapDist : 1;
  const swapRotY = Math.atan2(-swapM.x, -swapM.z);

  const swapHall: SwapHallSiteResolved = {
    kind: "swap_hall",
    label: "Swap Hall",
    x: swapM.x,
    z: swapM.z,
    radius: SWAP_HALL_RADIUS,
    terraceY: swapM.terraceY,
    depth: swapM.depth,
    slopeWidth: swapM.slopeWidth,
    siteTop: swapM.siteTop,
    siteLow: swapM.siteLow,
    onLand: swapRaw.ok,
    built: true,
    isLot: development.tier <= 0,
    rotY: swapRotY,
    fwdX: swapFwdX,
    fwdZ: swapFwdZ,
  };

  // Built terraces participating in ground elevation override
  const builtTerraces: TerraceFootprint[] = [fair, garage];
  if (hasTower) {
    builtTerraces.push(landmark, ring);
  }
  builtTerraces.push(swapHall);

  // Outer-site solid colliders
  const solids: SolidShape[] = [];

  // Fair solids (carousel core when tier >= 1, wheel/drop tower bases when tier >= 2, rocket when tier >= 3)
  if (fair.fairTier >= 1) {
    solids.push({ kind: "circle", id: "fair_carousel", x: fair.x, z: fair.z, radius: 4.8 });
  }
  if (fair.fairTier >= 2) {
    // Funfair local U = (-0.78086, 0.62469), V = (0.62469, 0.78086)
    const wheelX = fair.x + (-0.78086 * -3.0 + 0.62469 * -24.0);
    const wheelZ = fair.z + (0.62469 * -3.0 + 0.78086 * -24.0);
    const dropX = fair.x + (-0.78086 * -1.0 + 0.62469 * 22.5);
    const dropZ = fair.z + (0.62469 * -1.0 + 0.78086 * 22.5);
    solids.push(
      { kind: "circle", id: "fair_ferris_wheel", x: wheelX, z: wheelZ, radius: 4.2 },
      { kind: "circle", id: "fair_drop_tower", x: dropX, z: dropZ, radius: 2.6 },
    );
  }
  if (fair.fairTier >= 3) {
    const rocketX = fair.x + (-0.78086 * 27.0 + 0.62469 * 12.0);
    const rocketZ = fair.z + (0.62469 * 27.0 + 0.78086 * 12.0);
    solids.push({ kind: "circle", id: "fair_rocket", x: rocketX, z: rocketZ, radius: 3.4 });
  }

  // Garage light masts
  const gSideX = -garage.outwardZ;
  const gSideZ = garage.outwardX;
  for (const s of [-1, 1] as const) {
    solids.push({
      kind: "circle",
      id: `garage_mast_${s > 0 ? "r" : "l"}`,
      x: garage.x + garage.outwardX * 2.0 + gSideX * s * 13.5,
      z: garage.z + garage.outwardZ * 2.0 + gSideZ * s * 13.5,
      radius: 0.4,
    });
  }

  // Landmark tower base solid footprint (ground-level masses)
  if (hasTower && landmark.spec) {
    const cosY = Math.cos(landmark.rotY);
    const sinY = Math.sin(landmark.rotY);
    const toWorld = (lx: number, lz: number): Point2XZ => ({
      // Godot Basis(UP, rotY) * (lx, 0, lz) = (lx*cos + lz*sin, -lx*sin + lz*cos)
      x: landmark.x + lx * cosY + lz * sinY,
      z: landmark.z - lx * sinY + lz * cosY,
    });
    if (landmark.spec.kind === "burj") {
      solids.push({ kind: "circle", id: "landmark_burj_core", x: landmark.x, z: landmark.z, radius: 9.2 });
      for (let wi = 0; wi < 3; wi++) {
        const a = degToRad(30.0 + 120.0 * wi);
        const dirX = Math.cos(a);
        const dirZ = Math.sin(a);
        const wc = toWorld(dirX * 11.0, dirZ * 11.0);
        solids.push(makeObbFromYaw(`landmark_burj_wing_${wi}`, wc.x, wc.z, 22.0, 10.0, landmark.rotY - a));
      }
    } else if (landmark.spec.kind === "supertall") {
      solids.push(makeObbFromYaw("landmark_supertall_base", landmark.x, landmark.z, 25.0, 25.0, landmark.rotY));
    } else if (landmark.spec.kind === "hotel") {
      solids.push(makeObbFromYaw("landmark_hotel_main", landmark.x, landmark.z, 30.0, 14.0, landmark.rotY));
    } else {
      const pod = toWorld(0, -2);
      solids.push(makeObbFromYaw("landmark_inn_podium", pod.x, pod.z, 25.0, 23.0, landmark.rotY));
    }
  }

  // SwapHall back & side walls + corner price pylon (front doorway stays open!)
  const swapRx = swapHall.fwdZ;
  const swapRz = -swapHall.fwdX;
  if (!swapHall.isLot) {
    const backCx = swapHall.x + swapHall.fwdX * SWAP_HALL_BACK;
    const backCz = swapHall.z + swapHall.fwdZ * SWAP_HALL_BACK;
    solids.push(
      makeObbFromForward("swap_hall_back", backCx, backCz, SWAP_HALL_W, 0.8, swapHall.fwdX, swapHall.fwdZ),
    );
    const sideLen = SWAP_HALL_SIDE_FRONT - SWAP_HALL_BACK;
    const sideMidZ = (SWAP_HALL_BACK + SWAP_HALL_SIDE_FRONT) * 0.5;
    for (const s of [-1, 1] as const) {
      const sx = swapHall.x + swapRx * (s * SWAP_HALL_W * 0.5) + swapHall.fwdX * sideMidZ;
      const sz = swapHall.z + swapRz * (s * SWAP_HALL_W * 0.5) + swapHall.fwdZ * sideMidZ;
      solids.push(
        makeObbFromForward(
          `swap_hall_side_${s > 0 ? "r" : "l"}`,
          sx,
          sz,
          0.8,
          sideLen,
          swapHall.fwdX,
          swapHall.fwdZ,
        ),
      );
    }
    const pylonX = swapHall.x + swapRx * (SWAP_HALL_W * 0.5 + 2.6) + swapHall.fwdX * (SWAP_HALL_SIDE_FRONT + 3.0);
    const pylonZ = swapHall.z + swapRz * (SWAP_HALL_W * 0.5 + 2.6) + swapHall.fwdZ * (SWAP_HALL_SIDE_FRONT + 3.0);
    solids.push({ kind: "circle", id: "swap_hall_pylon", x: pylonX, z: pylonZ, radius: 1.0 });
  }

  // Outer-site interaction zones (triggered via [E] when standing on or near each site)
  const interactZones: OuterSiteInteractZone[] = [
    {
      kind: "fair",
      keyHint: "E",
      title: `Affection Fair · ${fair.fairTierName}`,
      prompt:
        fair.fairTier === 0
          ? "Inspect Affection Fair surveyed lot (opens at Settlement)"
          : `Inspect Affection Fair (${fair.fairTierName})`,
      x: fair.x,
      z: fair.z,
      radius: FAIR_RADIUS + 2.0,
    },
    {
      kind: "garage",
      keyHint: "E",
      title: "Vehicle Pad · Garage",
      prompt: "Inspect Vehicle Pad (Rover, Hoverbike, Skimmer, Hopper, Crawler)",
      x: garage.x,
      z: garage.z,
      radius: GARAGE_RADIUS + 2.0,
    },
    {
      kind: "swap_hall",
      keyHint: "E",
      title: swapHall.isLot ? "Swap Hall · Surveyed Lot" : "Swap Hall · PulseX",
      prompt: swapHall.isLot
        ? "Inspect Swap Hall lot (PulseX + YUE field terminals)"
        : "Inspect Swap Hall (PulseX PLS ⇄ Dysnomia tokens)",
      x: swapHall.x,
      z: swapHall.z,
      radius: SWAP_HALL_RADIUS + 2.0,
    },
  ];

  if (hasTower && landmark.spec) {
    interactZones.push(
      {
        kind: "landmark",
        keyHint: "E",
        title: `${landmark.spec.signName} · ${landmark.spec.title}`,
        prompt: `Inspect ${landmark.spec.signName} (${Math.round(landmark.spec.roof)} m · ${landmark.spec.floors}F)`,
        x: landmark.x,
        z: landmark.z,
        radius: LANDMARK_PLAZA_R + 2.0,
      },
      {
        kind: "ring",
        keyHint: "E",
        title: "Base-Jump Landing Ring",
        prompt: `Inspect Landing Ring (${Math.round(ring.distFromTower)} m from ${landmark.spec.signName})`,
        x: ring.x,
        z: ring.z,
        radius: LANDMARK_RING_R + 2.0,
      },
    );
  }

  return {
    coreHeight,
    devTier: development.tier,
    fair,
    garage,
    landmark,
    ring,
    swapHall,
    builtTerraces,
    solids,
    interactZones,
  };
}

// --- Terrace Elevation Law (AGENTS.md §3.5) ----------------------------------

/**
 * Exact walkable ground height in Godot world metres at `(x, z)` across the
 * full 724 m territory:
 *  - Inside any built outer-site terrace footprint (`d <= terrace.radius`):
 *    exact flat `coreHeight + site.top + 0.12`.
 *  - Across each terrace's sloped embankment rim (`radius < d < radius + slopeWidth`):
 *    smooth ramp blending from `terraceY` down to `heightfield.heightAt(x, z)`.
 *  - Everywhere else outdoors: exact `heightfield.heightAt(x, z)`.
 */
export function territoryGroundHeightAt(
  x: number,
  z: number,
  heightfield: JuliaHeightfield,
  sites?: TerritorySites | null,
): number {
  const rawH = heightfield.heightAt(x, z);
  if (!sites) {
    return rawH;
  }

  const terraces = sites.builtTerraces;
  let elev = rawH;

  for (let i = 0; i < terraces.length; i++) {
    const t = terraces[i]!;
    const dx = x - t.x;
    const dz = z - t.z;
    const outerR = t.radius + t.slopeWidth;
    const distSq = dx * dx + dz * dz;
    if (distSq >= outerR * outerR) continue;

    const rSq = t.radius * t.radius;
    if (distSq <= rSq) {
      return t.terraceY;
    }

    const d = Math.sqrt(distSq);
    const u = smoothstep(0.0, 1.0, (d - t.radius) / Math.max(0.5, t.slopeWidth));
    const rampH = lerp(t.terraceY, rawH, u);
    if (rampH > elev) {
      elev = rampH;
    }
  }

  return elev;
}

/**
 * Lightweight `GroundHeightQuery` adapter combining a `JuliaHeightfield` and
 * `TerritorySites` for `LocalPlayerSim`, `IsometricStage`, and terrain picking.
 */
export function createTerritoryGroundQuery(
  heightfield: JuliaHeightfield,
  sites: TerritorySites | null,
): { heightAt(x: number, z: number): number } {
  return {
    heightAt(x: number, z: number): number {
      return territoryGroundHeightAt(x, z, heightfield, sites);
    },
  };
}

/** Finds the outer-site interaction zone at `(x, z)`, if any. */
export function outerSiteZoneAt(
  x: number,
  z: number,
  sites: TerritorySites | null,
): OuterSiteInteractZone | null {
  if (!sites) return null;
  for (let i = 0; i < sites.interactZones.length; i++) {
    const z0 = sites.interactZones[i]!;
    if (Math.hypot(x - z0.x, z - z0.z) < z0.radius) {
      return z0;
    }
  }
  return null;
}
