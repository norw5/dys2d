/**
 * 256-Bit Signed Chebyshev Border Neighbours — exact port of
 * `dysnomia-game/scripts/world/border/neighbours.gd`.
 *
 * All coordinate math uses exact JS `bigint` over the raw 64-hex-char
 * two's-complement `int256` words (`lat_word`, `lon_word`) from `HECKE.Compliment(Waat)`.
 * Zero floating-point loss — a 1-unit difference at ~2^239 resolves identically
 * to the 3D Godot client.
 *
 * Projection-agnostic & DOM-free (AGENTS.md §3.9).
 */

import { HALF_M, SIZE_M, clamp } from "./heightfield";
import type { TerritoryRecord } from "./registry";

export const BORDER_SIDES = ["n", "e", "s", "w"] as const;
export type BorderSide = (typeof BORDER_SIDES)[number];

export const OPPOSITE_SIDE: Readonly<Record<BorderSide, BorderSide>> = {
  n: "s",
  e: "w",
  s: "n",
  w: "e",
};

export const BORDER_SIDE_NAMES: Readonly<Record<BorderSide, string>> = {
  n: "north",
  e: "east",
  s: "south",
  w: "west",
};

export const BORDER_GATE_DIST_M = HALF_M - 4.0; // 358.0 m (visual force field gates)
export const BORDER_CROSS_THRESHOLD_M = HALF_M - 0.5; // 361.5 m (walking across triggers warp)
export const BORDER_ARRIVAL_INSET_M = 6.0; // lands at ±356.0 m on opposite edge

const SIGN_BIT_256 = 1n << 255n;
const MOD_256 = 1n << 256n;

export interface RawCoords256 {
  readonly lat: bigint;
  readonly lon: bigint;
}

export interface NeighbourRelation {
  readonly side: BorderSide;
  readonly along: bigint;
  readonly perp: bigint;
  readonly dlat: bigint;
  readonly dlon: bigint;
}

export interface NeighbourEntry extends NeighbourRelation {
  readonly address: string;
  readonly territory: TerritoryRecord;
}

export type TerritoryNeighbours = Readonly<Partial<Record<BorderSide, NeighbourEntry>>>;

export interface NearestBorderInfo {
  readonly side: BorderSide;
  readonly insideM: number;
  readonly along: number;
}

export interface BorderArrivalPoint {
  readonly x: number;
  readonly z: number;
  readonly entrySide: BorderSide;
  /** Exact Dysnomia wire yaw (`atan2(dx, dz)`) facing inward from the entry border. */
  readonly wireYaw: number;
}

// --- 256-bit Two's-Complement Parsing ----------------------------------------

/**
 * Parses a 64-hex-char raw `int256` word (with or without `0x`) into an exact
 * signed `bigint`. Returns `null` when missing or malformed (never guessed).
 */
export function parseSignedInt256Word(word: string | undefined | null): bigint | null {
  if (!word) return null;
  const trimmed = word.trim();
  const clean = trimmed.startsWith("0x") || trimmed.startsWith("0X") ? trimmed.slice(2) : trimmed;
  if (clean.length !== 64 || !/^[0-9a-fA-F]{64}$/.test(clean)) {
    return null;
  }
  const unsigned = BigInt(`0x${clean}`);
  return unsigned >= SIGN_BIT_256 ? unsigned - MOD_256 : unsigned;
}

/** Formats a signed `bigint` into a 64-char two's-complement hex word (for tests). */
export function toSignedInt256Word(value: bigint): string {
  const wrapped = ((value % MOD_256) + MOD_256) % MOD_256;
  return wrapped.toString(16).padStart(64, "0");
}

/** Extracts exact 256-bit signed `(lat, lon)` from a `TerritoryRecord`, or `null`. */
export function extractCoords256(
  q: Pick<TerritoryRecord, "lat_word" | "lon_word">,
): RawCoords256 | null {
  const lat = parseSignedInt256Word(q.lat_word);
  const lon = parseSignedInt256Word(q.lon_word);
  if (lat === null || lon === null) return null;
  return { lat, lon };
}

// --- Border Geometry Helpers -------------------------------------------------

/** World offset (metres) of the neighbour's centre on `side`. */
export function borderOffset(side: BorderSide): { readonly x: number; readonly y: number; readonly z: number } {
  switch (side) {
    case "n":
      return { x: 0.0, y: 0.0, z: -SIZE_M };
    case "s":
      return { x: 0.0, y: 0.0, z: SIZE_M };
    case "e":
      return { x: SIZE_M, y: 0.0, z: 0.0 };
    case "w":
      return { x: -SIZE_M, y: 0.0, z: 0.0 };
  }
}

/** Outward unit direction of `side` on the XZ ground plane (north = -Z, east = +X). */
export function borderOutward(side: BorderSide): { readonly x: number; readonly z: number } {
  switch (side) {
    case "n":
      return { x: 0, z: -1 };
    case "s":
      return { x: 0, z: 1 };
    case "e":
      return { x: 1, z: 0 };
    case "w":
      return { x: -1, z: 0 };
  }
}

/** World `(x, z)` midpoint of the border road gate on `side` (`±HALF_M`). */
export function borderGatePoint(side: BorderSide, dist: number = HALF_M): { readonly x: number; readonly z: number } {
  const o = borderOutward(side);
  return { x: o.x * dist, z: o.z * dist };
}

/** Which border `(x, z)` is nearest to, how far inside (`insideM`), and coordinate along it. */
export function nearestBorder(x: number, z: number): NearestBorderInfo {
  let best: NearestBorderInfo = { side: "n", insideM: HALF_M + z, along: x };
  if (HALF_M - z < best.insideM) {
    best = { side: "s", insideM: HALF_M - z, along: x };
  }
  if (HALF_M - x < best.insideM) {
    best = { side: "e", insideM: HALF_M - x, along: z };
  }
  if (HALF_M + x < best.insideM) {
    best = { side: "w", insideM: HALF_M + x, along: z };
  }
  return best;
}

/**
 * Where a player crossing out through `side` (at `along` metres along that border)
 * lands in the neighbour territory: just inside its opposite border (`±356 m`),
 * facing inward toward the new territory's Core.
 */
export function borderArrival(
  side: BorderSide,
  along: number,
  inset: number = BORDER_ARRIVAL_INSET_M,
): BorderArrivalPoint {
  const a = clamp(along, -HALF_M + inset, HALF_M - inset);
  const entrySide = OPPOSITE_SIDE[side];
  const out = borderOutward(entrySide);
  // Facing inward from `entrySide` means moving along `-out`, wire yaw = atan2(dx, dz)
  const wireYaw = Math.atan2(-out.x, -out.z);

  switch (entrySide) {
    case "n":
      return { x: a, z: -HALF_M + inset, entrySide, wireYaw };
    case "s":
      return { x: a, z: HALF_M - inset, entrySide, wireYaw };
    case "e":
      return { x: HALF_M - inset, z: a, entrySide, wireYaw };
    case "w":
      return { x: -HALF_M + inset, z: a, entrySide, wireYaw };
  }
}

// --- Chebyshev Quarter-Cone Neighbour Search ---------------------------------

function absBigInt(v: bigint): bigint {
  return v < 0n ? -v : v;
}

/**
 * Determines which Chebyshev quarter cone `to` lies in as seen from `from`.
 * Matches `Neighbours.relate` (`neighbours.gd:109`):
 *   - north: Δlat > 0 and |Δlat| >= |Δlon|
 *   - south: Δlat < 0 and |Δlat| >= |Δlon|
 *   - east:  Δlon > 0 and |Δlon| >  |Δlat|
 *   - west:  Δlon < 0 and |Δlon| >  |Δlat|
 */
export function relateCoords(from: RawCoords256, to: RawCoords256): NeighbourRelation | null {
  const dlat = to.lat - from.lat;
  const dlon = to.lon - from.lon;
  const absLat = absBigInt(dlat);
  const absLon = absBigInt(dlon);
  if (absLat === 0n && absLon === 0n) {
    return null;
  }
  if (absLat >= absLon) {
    return {
      side: dlat < 0n ? "s" : "n",
      along: absLat,
      perp: absLon,
      dlat,
      dlon,
    };
  }
  return {
    side: dlon < 0n ? "w" : "e",
    along: absLon,
    perp: absLat,
    dlat,
    dlon,
  };
}

export function relateTerritories(
  from: Pick<TerritoryRecord, "lat_word" | "lon_word">,
  to: Pick<TerritoryRecord, "lat_word" | "lon_word">,
): NeighbourRelation | null {
  const fc = extractCoords256(from);
  const tc = extractCoords256(to);
  if (!fc || !tc) return null;
  return relateCoords(fc, tc);
}

function isBetterCandidate(
  cand: NeighbourRelation,
  candAddr: string,
  cur: NeighbourEntry,
): boolean {
  if (cand.along !== cur.along) return cand.along < cur.along;
  if (cand.perp !== cur.perp) return cand.perp < cur.perp;
  return candAddr < cur.address;
}

// Module-level coordinate cache keyed by lowercased address (words are immutable per QING)
const coordsCache = new Map<string, RawCoords256 | null>();

function getCachedCoords(rec: TerritoryRecord): RawCoords256 | null {
  const key = rec.address.trim().toLowerCase();
  if (coordsCache.has(key)) {
    return coordsCache.get(key) ?? null;
  }
  const parsed = extractCoords256(rec);
  coordsCache.set(key, parsed);
  return parsed;
}

export function clearNeighbourCoordsCache(): void {
  coordsCache.clear();
}

/**
 * Finds the nearest neighbouring QING on each of the 4 borders (`n`, `e`, `s`, `w`)
 * using exact 256-bit Chebyshev distance in HECKE's raw `(lat, lon)` plane.
 * A side omitted from the result is a true map edge (no QING in that quarter).
 */
export function findNeighbours(
  origin: TerritoryRecord,
  all: readonly TerritoryRecord[],
  useCache: boolean = true,
): TerritoryNeighbours {
  const me = origin.address.trim().toLowerCase();
  const originCoords = useCache ? getCachedCoords(origin) : extractCoords256(origin);
  if (!originCoords) {
    return {};
  }

  const best: Partial<Record<BorderSide, NeighbourEntry>> = {};

  for (let i = 0; i < all.length; i++) {
    const other = all[i]!;
    const addr = other.address.trim().toLowerCase();
    if (addr === me) continue;

    const otherCoords = useCache ? getCachedCoords(other) : extractCoords256(other);
    if (!otherCoords) continue;

    const rel = relateCoords(originCoords, otherCoords);
    if (!rel) continue;

    const cur = best[rel.side];
    if (cur && !isBetterCandidate(rel, addr, cur)) {
      continue;
    }
    best[rel.side] = {
      ...rel,
      address: addr,
      territory: other,
    };
  }

  return best;
}

/**
 * Formats a signed `bigint` into a compact display string matching
 * `Neighbours.short()` (`neighbours.gd:160`), e.g. `"0"`, `"−900"`, `"+1.23e71"`.
 */
export function formatSignedBigIntShort(v: bigint): string {
  if (v === 0n) return "0";
  const neg = v < 0n;
  const mag = neg ? -v : v;
  const dec = mag.toString(10);
  const sign = neg ? "\u2212" : "+"; // U+2212 minus sign matching GDScript
  if (dec.length <= 4) {
    return `${sign}${dec}`;
  }
  return `${sign}${dec[0]}.${dec.slice(1, 3)}e${dec.length - 1}`;
}

export function formatQingDisplayName(rec: Pick<TerritoryRecord, "name" | "address">): string {
  const n = rec.name.trim();
  if (n === "") return rec.address;
  return n.toUpperCase().endsWith("QING") ? n : `${n} QING`;
}

export const Neighbours = {
  SIDES: BORDER_SIDES,
  OPPOSITE: OPPOSITE_SIDE,
  NAMES: BORDER_SIDE_NAMES,
  offset: borderOffset,
  outward: borderOutward,
  gatePoint: borderGatePoint,
  nearestBorder,
  arrival: borderArrival,
  relate: relateTerritories,
  find: findNeighbours,
  short: formatSignedBigIntShort,
} as const;
