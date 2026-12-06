/**
 * Deterministic 91×91 Slope-Weighted A* Territory Roads & Chaikin Smoothing —
 * exact port of `dysnomia-game/scripts/world/roads/territory_roads.gd` and
 * `territory_v2.gd:_road_places()` / `_build_roads()`.
 *
 * Pure Godot-metre math (AGENTS.md §3.9) with zero PixiJS or DOM imports.
 */

import { TAU } from "./deepField";
import { HALF_M, SIZE_M, clamp } from "./heightfield";
import {
  BORDER_SIDES,
  borderGatePoint,
  type TerritoryNeighbours,
} from "./neighbours";
import type { Point2XZ, TerritorySites } from "./sites";

export const ROAD_CELLS = 91;
export const ROAD_CELL_M = SIZE_M / (ROAD_CELLS - 1); // ≈ 8.044444 m
export const ROAD_HALF_W = 4.5; // 9 m wide road
export const ROAD_FIELD_M = 12.0; // distance field cutoff
export const ROAD_TEX = 512; // distance field texels per side (~1.414 m)
export const ROAD_RING_R = 60.0; // Core ring road radius
export const ROAD_CORE_KEEP = 50.0; // keep routed roads clear of Core cluster
export const ROAD_AVENUE_FROM: Point2XZ = Object.freeze({ x: 0.0, z: 24.0 });
export const ROAD_LAMP_EVERY = 34.0;
export const ROAD_REUSE = 0.35;
export const ROAD_SLOPE_REF = 0.15;

export interface RoadPlace {
  readonly name: string;
  readonly at: Point2XZ;
  readonly r: number;
  readonly from?: Point2XZ;
}

export type RoadPolyline = readonly Point2XZ[];

export interface RoadLampSpot {
  readonly x: number;
  readonly z: number;
  readonly dirX: number;
  readonly dirZ: number;
}

export interface TerritoryRoadNetwork {
  readonly places: readonly RoadPlace[];
  readonly gates: readonly Point2XZ[];
  readonly polylines: readonly RoadPolyline[];
  readonly totalLengthM: number;
  readonly fieldTexSize: number;
  /** Row-major `Uint8Array` of size `fieldTexSize^2` (0 = road centre, 255 = >= 12 m). */
  readonly field: Uint8Array;
  readonly lampSpots: readonly RoadLampSpot[];
}

// --- Internal 91×91 Grid A* Solver (exact Godot AStarGrid2D parity) ----------

const GRID_COUNT = ROAD_CELLS * ROAD_CELLS;

interface GridState {
  readonly solid: Uint8Array;
  readonly weight: Float32Array;
}

function worldToCell(p: Point2XZ): { readonly i: number; readonly j: number } {
  return {
    i: Math.round((p.x + HALF_M) / ROAD_CELL_M),
    j: Math.round((p.z + HALF_M) / ROAD_CELL_M),
  };
}

function cellToWorld(i: number, j: number): Point2XZ {
  return {
    x: -HALF_M + i * ROAD_CELL_M,
    z: -HALF_M + j * ROAD_CELL_M,
  };
}

function inBounds(i: number, j: number): boolean {
  return i >= 0 && j >= 0 && i < ROAD_CELLS && j < ROAD_CELLS;
}

function findNearestFreeCell(
  grid: GridState,
  p: Point2XZ,
): { readonly i: number; readonly j: number } | null {
  const c0 = worldToCell(p);
  for (let r = 0; r < 6; r++) {
    for (let dj = -r; dj <= r; dj++) {
      for (let di = -r; di <= r; di++) {
        if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue;
        const ni = c0.i + di;
        const nj = c0.j + dj;
        if (inBounds(ni, nj) && grid.solid[nj * ROAD_CELLS + ni] === 0) {
          return { i: ni, j: nj };
        }
      }
    }
  }
  return null;
}

// Fast binary min-heap keyed by f-score for 8,281-cell A*
class AStarMinHeap {
  private readonly nodes: Int32Array;
  private readonly scores: Float64Array;
  size = 0;

  constructor(capacity: number) {
    this.nodes = new Int32Array(capacity);
    this.scores = new Float64Array(capacity);
  }

  clear(): void {
    this.size = 0;
  }

  push(node: number, score: number): void {
    let idx = this.size++;
    this.nodes[idx] = node;
    this.scores[idx] = score;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (this.scores[parent]! <= score) break;
      this.nodes[idx] = this.nodes[parent]!;
      this.scores[idx] = this.scores[parent]!;
      this.nodes[parent] = node;
      this.scores[parent] = score;
      idx = parent;
    }
  }

  pop(): number {
    const top = this.nodes[0]!;
    const last = --this.size;
    if (last > 0) {
      const node = this.nodes[last]!;
      const score = this.scores[last]!;
      let idx = 0;
      while (true) {
        const left = (idx << 1) + 1;
        if (left >= last) break;
        const right = left + 1;
        let smallest = left;
        if (right < last && this.scores[right]! < this.scores[left]!) {
          smallest = right;
        }
        if (score <= this.scores[smallest]!) break;
        this.nodes[idx] = this.nodes[smallest]!;
        this.scores[idx] = this.scores[smallest]!;
        idx = smallest;
      }
      this.nodes[idx] = node;
      this.scores[idx] = score;
    }
    return top;
  }
}

const DIRS: readonly (readonly [number, number, number])[] = [
  [1, 0, 1.0],
  [-1, 0, 1.0],
  [0, 1, 1.0],
  [0, -1, 1.0],
  [1, 1, Math.SQRT2],
  [1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2],
  [-1, -1, Math.SQRT2],
];

interface AStarScratch {
  readonly gScore: Float64Array;
  readonly cameFrom: Int32Array;
  readonly closed: Uint8Array;
  readonly heap: AStarMinHeap;
}

function createAStarScratch(): AStarScratch {
  return {
    gScore: new Float64Array(GRID_COUNT),
    cameFrom: new Int32Array(GRID_COUNT),
    closed: new Uint8Array(GRID_COUNT),
    heap: new AStarMinHeap(GRID_COUNT * 4),
  };
}

function astarGridPath(
  grid: GridState,
  scratch: AStarScratch,
  startI: number,
  startJ: number,
  goalI: number,
  goalJ: number,
): Point2XZ[] {
  const { gScore, cameFrom, closed, heap } = scratch;
  gScore.fill(Number.POSITIVE_INFINITY);
  cameFrom.fill(-1);
  closed.fill(0);
  heap.clear();

  const startIdx = startJ * ROAD_CELLS + startI;
  const goalIdx = goalJ * ROAD_CELLS + goalI;

  const h0 = Math.hypot(goalI - startI, goalJ - startJ);
  gScore[startIdx] = 0.0;
  heap.push(startIdx, h0);

  let bestPartialIdx = startIdx;
  let bestPartialH = h0;
  let reached = false;

  while (heap.size > 0) {
    const cur = heap.pop();
    if (closed[cur] === 1) continue;
    closed[cur] = 1;

    if (cur === goalIdx) {
      reached = true;
      break;
    }

    const ci = cur % ROAD_CELLS;
    const cj = (cur / ROAD_CELLS) | 0;
    const curG = gScore[cur]!;

    for (let d = 0; d < DIRS.length; d++) {
      const [di, dj, stepLen] = DIRS[d]!;
      const ni = ci + di;
      const nj = cj + dj;
      if (!inBounds(ni, nj)) continue;
      const nIdx = nj * ROAD_CELLS + ni;
      if (grid.solid[nIdx] === 1 || closed[nIdx] === 1) continue;

      // DIAGONAL_MODE_ONLY_IF_NO_OBSTACLES
      if (di !== 0 && dj !== 0) {
        if (
          grid.solid[cj * ROAD_CELLS + ni] === 1 ||
          grid.solid[nj * ROAD_CELLS + ci] === 1
        ) {
          continue;
        }
      }

      const tentativeG = curG + stepLen * grid.weight[nIdx]!;
      if (tentativeG < gScore[nIdx]!) {
        cameFrom[nIdx] = cur;
        gScore[nIdx] = tentativeG;
        const h = Math.hypot(goalI - ni, goalJ - nj);
        if (h < bestPartialH) {
          bestPartialH = h;
          bestPartialIdx = nIdx;
        }
        heap.push(nIdx, tentativeG + h);
      }
    }
  }

  let cursor = reached ? goalIdx : bestPartialIdx;
  const rev: Point2XZ[] = [];
  while (cursor !== -1) {
    const ci = cursor % ROAD_CELLS;
    const cj = (cursor / ROAD_CELLS) | 0;
    rev.push(cellToWorld(ci, cj));
    if (cursor === startIdx) break;
    cursor = cameFrom[cursor]!;
  }
  rev.reverse();
  return rev;
}

function routeLine(
  grid: GridState,
  scratch: AStarScratch,
  a: Point2XZ,
  b: Point2XZ,
): Point2XZ[] {
  const ca = findNearestFreeCell(grid, a);
  const cb = findNearestFreeCell(grid, b);
  if (!ca || !cb) return [];
  const pts = astarGridPath(grid, scratch, ca.i, ca.j, cb.i, cb.j);
  return [a, ...pts, b];
}

// --- Chaikin Corner-Cutting Smoothing (2 passes, endpoints kept) -------------

export function smoothRoadPolyline(line: readonly Point2XZ[], passes: number = 2): Point2XZ[] {
  let cur: Point2XZ[] = [...line];
  for (let pass = 0; pass < passes; pass++) {
    if (cur.length < 3) return cur;
    const nxt: Point2XZ[] = [cur[0]!];
    for (let i = 0; i < cur.length - 1; i++) {
      const a = cur[i]!;
      const b = cur[i + 1]!;
      nxt.push(
        { x: a.x + (b.x - a.x) * 0.25, z: a.z + (b.z - a.z) * 0.25 },
        { x: a.x + (b.x - a.x) * 0.75, z: a.z + (b.z - a.z) * 0.75 },
      );
    }
    nxt.push(cur[cur.length - 1]!);
    cur = nxt;
  }
  return cur;
}

// --- Public Road Planning, Rasterization & Lamp Placement --------------------

/**
 * Pure port of `TerritoryRoads.plan(height_fn, places, gates)` (`territory_roads.gd:124`).
 * Returns `[ring, avenue, ...placeRoads, ...gateRoads]`.
 */
export function planTerritoryRoads(
  heightFn: (x: number, z: number) => number,
  places: readonly RoadPlace[],
  gates: readonly Point2XZ[],
): RoadPolyline[] {
  const h = new Float32Array(GRID_COUNT);
  for (let j = 0; j < ROAD_CELLS; j++) {
    const pz = -HALF_M + j * ROAD_CELL_M;
    const rowOff = j * ROAD_CELLS;
    for (let i = 0; i < ROAD_CELLS; i++) {
      const px = -HALF_M + i * ROAD_CELL_M;
      h[rowOff + i] = heightFn(px, pz);
    }
  }

  const solid = new Uint8Array(GRID_COUNT);
  const weight = new Float32Array(GRID_COUNT);

  for (let j = 0; j < ROAD_CELLS; j++) {
    const pz = -HALF_M + j * ROAD_CELL_M;
    const rowOff = j * ROAD_CELLS;
    for (let i = 0; i < ROAD_CELLS; i++) {
      const idx = rowOff + i;
      const h0 = h[idx]!;
      let maxSlope = 0.0;
      if (i > 0) maxSlope = Math.max(maxSlope, Math.abs(h[idx - 1]! - h0) / ROAD_CELL_M);
      if (i < ROAD_CELLS - 1) maxSlope = Math.max(maxSlope, Math.abs(h[idx + 1]! - h0) / ROAD_CELL_M);
      if (j > 0) maxSlope = Math.max(maxSlope, Math.abs(h[idx - ROAD_CELLS]! - h0) / ROAD_CELL_M);
      if (j < ROAD_CELLS - 1) maxSlope = Math.max(maxSlope, Math.abs(h[idx + ROAD_CELLS]! - h0) / ROAD_CELL_M);

      const ratio = maxSlope / ROAD_SLOPE_REF;
      weight[idx] = 1.0 + 2.0 * ratio * ratio;

      const px = -HALF_M + i * ROAD_CELL_M;
      let isSolid =
        Math.hypot(px, pz) < ROAD_CORE_KEEP ||
        Math.max(Math.abs(px), Math.abs(pz)) > HALF_M - 4.0;
      if (!isSolid) {
        for (let k = 0; k < places.length; k++) {
          const pl = places[k]!;
          if (Math.hypot(px - pl.at.x, pz - pl.at.z) < pl.r + 2.0) {
            isSolid = true;
            break;
          }
        }
      }
      solid[idx] = isSolid ? 1 : 0;
    }
  }

  const grid: GridState = { solid, weight };
  const scratch = createAStarScratch();
  const out: RoadPolyline[] = [];

  // 1. Core ring road (49 points, r = 60 m) + reuse weight marking
  const ring: Point2XZ[] = [];
  for (let k = 0; k <= 48; k++) {
    const a = (TAU * k) / 48.0;
    ring.push({ x: Math.cos(a) * ROAD_RING_R, z: Math.sin(a) * ROAD_RING_R });
  }
  out.push(ring);
  for (let k = 0; k < 48; k++) {
    const c = worldToCell(ring[k]!);
    if (inBounds(c.i, c.j)) {
      weight[c.j * ROAD_CELLS + c.i] = ROAD_REUSE;
    }
  }

  // 2. Arrival avenue from Room plaza (0, 24) to Core ring (0, 60)
  out.push([ROAD_AVENUE_FROM, { x: 0.0, z: ROAD_RING_R }]);

  // 3. Build ordered target list: places then border gates
  interface RouteTarget {
    readonly start?: Point2XZ;
    readonly door: Point2XZ;
    readonly end: Point2XZ;
  }

  const targets: RouteTarget[] = [];
  for (const pl of places) {
    const at = pl.at;
    let dirX: number;
    let dirZ: number;
    let start: Point2XZ | undefined;

    if (pl.from) {
      const fx = pl.from.x - at.x;
      const fz = pl.from.z - at.z;
      const len = Math.hypot(fx, fz);
      dirX = len > 1e-6 ? fx / len : 0;
      dirZ = len > 1e-6 ? fz / len : -1;
      start = pl.from;
    } else {
      const len = Math.hypot(at.x, at.z);
      dirX = len > 1.0 ? -at.x / len : 0;
      dirZ = len > 1.0 ? -at.z / len : -1;
    }

    const door: Point2XZ = {
      x: at.x + dirX * (pl.r + 6.0),
      z: at.z + dirZ * (pl.r + 6.0),
    };
    const end: Point2XZ = {
      x: at.x + dirX * (pl.r - 1.0),
      z: at.z + dirZ * (pl.r - 1.0),
    };
    targets.push(start ? { start, door, end } : { door, end });
  }

  for (const g of gates) {
    targets.push({ door: g, end: g });
  }

  for (const t of targets) {
    const door = t.door;
    const dLen = Math.hypot(door.x, door.z);
    const start: Point2XZ =
      t.start ??
      (dLen > 1e-6
        ? { x: (door.x / dLen) * ROAD_RING_R, z: (door.z / dLen) * ROAD_RING_R }
        : { x: 0, z: ROAD_RING_R });

    let line = routeLine(grid, scratch, start, door);
    if (line.length < 2) continue;
    line.push(t.end);
    line = smoothRoadPolyline(line, 2);

    // Mark road cells with REUSE = 0.35 so subsequent roads merge into a shared network
    for (let k = 0; k < line.length; k++) {
      const c = worldToCell(line[k]!);
      if (inBounds(c.i, c.j)) {
        const idx = c.j * ROAD_CELLS + c.i;
        if (solid[idx] === 0) {
          weight[idx] = ROAD_REUSE;
        }
      }
    }
    out.push(line);
  }

  return out;
}

export function totalRoadLength(lines: readonly RoadPolyline[]): number {
  let sum = 0.0;
  for (const line of lines) {
    for (let i = 0; i < line.length - 1; i++) {
      const a = line[i]!;
      const b = line[i + 1]!;
      sum += Math.hypot(b.x - a.x, b.z - a.z);
    }
  }
  return sum;
}

function pointToSegmentDist(px: number, pz: number, a: Point2XZ, b: Point2XZ): number {
  const abx = b.x - a.x;
  const abz = b.z - a.z;
  const lenSq = abx * abx + abz * abz;
  const t = clamp(((px - a.x) * abx + (pz - a.z) * abz) / Math.max(1e-9, lenSq), 0.0, 1.0);
  return Math.hypot(px - (a.x + abx * t), pz - (a.z + abz * t));
}

/** Distance from `(x, z)` to nearest road polyline (clamped to `ROAD_FIELD_M = 12 m`). */
export function distanceToRoads(lines: readonly RoadPolyline[], x: number, z: number): number {
  let best = ROAD_FIELD_M;
  for (const line of lines) {
    for (let i = 0; i < line.length - 1; i++) {
      const d = pointToSegmentDist(x, z, line[i]!, line[i + 1]!);
      if (d < best) best = d;
    }
  }
  return best;
}

/**
 * Exact port of `TerritoryRoads.rasterize(lines, places)` (`territory_roads.gd:271`).
 * Produces a `texSize × texSize` row-major `Uint8Array` distance field:
 *   - `0` = on road centreline
 *   - `255` = `>= ROAD_FIELD_M` (12 m) away, or cleared over Core plaza (`r < 22 m`)
 *     and every outer-site terrace (`dist < pl.r - 1.0`).
 */
export function rasterizeRoadField(
  lines: readonly RoadPolyline[],
  places: readonly RoadPlace[],
  texSize: number = ROAD_TEX,
): Uint8Array {
  const tx = SIZE_M / texSize;
  const count = texSize * texSize;
  const dists = new Float32Array(count);
  dists.fill(ROAD_FIELD_M);

  for (const line of lines) {
    for (let i = 0; i < line.length - 1; i++) {
      const a = line[i]!;
      const b = line[i + 1]!;
      const i0 = clamp(Math.floor((Math.min(a.x, b.x) - ROAD_FIELD_M + HALF_M) / tx), 0, texSize - 1);
      const i1 = clamp(Math.floor((Math.max(a.x, b.x) + ROAD_FIELD_M + HALF_M) / tx) + 1, 0, texSize - 1);
      const j0 = clamp(Math.floor((Math.min(a.z, b.z) - ROAD_FIELD_M + HALF_M) / tx), 0, texSize - 1);
      const j1 = clamp(Math.floor((Math.max(a.z, b.z) + ROAD_FIELD_M + HALF_M) / tx) + 1, 0, texSize - 1);
      const abx = b.x - a.x;
      const abz = b.z - a.z;
      const inv = 1.0 / Math.max(1e-9, abx * abx + abz * abz);

      for (let j = j0; j <= j1; j++) {
        const pz = -HALF_M + (j + 0.5) * tx;
        const rowOff = j * texSize;
        for (let k = i0; k <= i1; k++) {
          const px = -HALF_M + (k + 0.5) * tx;
          const t = clamp(((px - a.x) * abx + (pz - a.z) * abz) * inv, 0.0, 1.0);
          const dist = Math.hypot(px - (a.x + abx * t), pz - (a.z + abz * t));
          const idx = rowOff + k;
          if (dist < dists[idx]!) {
            dists[idx] = dist;
          }
        }
      }
    }
  }

  const out = new Uint8Array(count);
  for (let j = 0; j < texSize; j++) {
    const pz = -HALF_M + (j + 0.5) * tx;
    const rowOff = j * texSize;
    for (let k = 0; k < texSize; k++) {
      const idx = rowOff + k;
      let v = dists[idx]!;
      if (v < ROAD_FIELD_M) {
        const px = -HALF_M + (k + 0.5) * tx;
        if (Math.hypot(px, pz) < 22.0) {
          v = ROAD_FIELD_M;
        } else {
          for (let p = 0; p < places.length; p++) {
            const pl = places[p]!;
            if (Math.hypot(px - pl.at.x, pz - pl.at.z) < pl.r - 1.0) {
              v = ROAD_FIELD_M;
              break;
            }
          }
        }
      }
      out[idx] = Math.round(clamp(v / ROAD_FIELD_M, 0.0, 1.0) * 255.0);
    }
  }

  return out;
}

/** Fast O(1) distance-to-road lookup in metres from a rasterized road field. */
export function sampleRoadFieldMeters(
  field: Uint8Array,
  texSize: number,
  x: number,
  z: number,
): number {
  const tx = SIZE_M / texSize;
  const k = clamp(Math.floor((x + HALF_M) / tx), 0, texSize - 1);
  const j = clamp(Math.floor((z + HALF_M) / tx), 0, texSize - 1);
  return (field[j * texSize + k]! / 255.0) * ROAD_FIELD_M;
}

/**
 * Exact port of `TerritoryRoads.lamp_spots(lines, places)` (`territory_roads.gd:316`).
 * Places lamps every 34 m on alternating road sides, clear of Core plaza and site terraces.
 */
export function computeRoadLampSpots(
  lines: readonly RoadPolyline[],
  places: readonly RoadPlace[],
): RoadLampSpot[] {
  const out: RoadLampSpot[] = [];
  let side = 1.0;

  for (const line of lines) {
    let carry = ROAD_LAMP_EVERY * 0.5;
    for (let i = 0; i < line.length - 1; i++) {
      const a = line[i]!;
      const b = line[i + 1]!;
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      if (len < 1e-4) continue;

      const dirX = (b.x - a.x) / len;
      const dirZ = (b.z - a.z) / len;
      let s = carry;

      while (s < len) {
        const px = a.x + dirX * s + -dirZ * side * (ROAD_HALF_W + 1.2);
        const pz = a.z + dirZ * s + dirX * side * (ROAD_HALF_W + 1.2);
        side = -side;

        let ok =
          Math.hypot(px, pz) > 30.0 &&
          Math.max(Math.abs(px), Math.abs(pz)) < HALF_M - 3.0;
        if (ok) {
          for (let p = 0; p < places.length; p++) {
            const pl = places[p]!;
            if (Math.hypot(px - pl.at.x, pz - pl.at.z) < pl.r + 12.0) {
              ok = false;
              break;
            }
          }
        }
        if (ok) {
          out.push({ x: px, z: pz, dirX, dirZ });
        }
        s += ROAD_LAMP_EVERY;
      }
      carry = s - len;
    }
  }

  return out;
}

/**
 * Builds the exact ordered place list matching `territory_v2.gd:_road_places()`.
 */
export function buildRoadPlacesFromSites(sites: TerritorySites): RoadPlace[] {
  const places: RoadPlace[] = [
    { name: "vehicle pad", at: { x: sites.garage.x, z: sites.garage.z }, r: sites.garage.radius },
    { name: "Affection Fair", at: { x: sites.fair.x, z: sites.fair.z }, r: sites.fair.radius },
  ];
  if (sites.landmark.built) {
    places.push(
      {
        name: "skyline landmark",
        at: { x: sites.landmark.x, z: sites.landmark.z },
        r: sites.landmark.radius,
      },
      {
        name: "landing ring",
        at: { x: sites.ring.x, z: sites.ring.z },
        r: sites.ring.radius,
        from: { x: sites.landmark.x, z: sites.landmark.z },
      },
    );
  }
  places.push({
    name: "Swap Hall",
    at: { x: sites.swapHall.x, z: sites.swapHall.z },
    r: sites.swapHall.radius,
  });
  return places;
}

/**
 * Computes the complete deterministic road network for a territory given its
 * raw `heightFn`, solved `sites`, and 256-bit `neighbours`.
 */
export function buildTerritoryRoadNetwork(
  heightFn: (x: number, z: number) => number,
  sites: TerritorySites,
  neighbours: TerritoryNeighbours,
  texSize: number = ROAD_TEX,
): TerritoryRoadNetwork {
  const places = buildRoadPlacesFromSites(sites);
  const gates: Point2XZ[] = [];
  for (const side of BORDER_SIDES) {
    if (neighbours[side]) {
      gates.push(borderGatePoint(side, HALF_M));
    }
  }

  const polylines = planTerritoryRoads(heightFn, places, gates);
  const field = rasterizeRoadField(polylines, places, texSize);
  const lampSpots = computeRoadLampSpots(polylines, places);

  return {
    places,
    gates,
    polylines,
    totalLengthM: totalRoadLength(polylines),
    fieldTexSize: texSize,
    field,
    lampSpots,
  };
}
