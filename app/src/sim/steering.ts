/**
 * Projection-Agnostic 60 fps Spatial Steering & Obstacle-Avoiding A* Motor
 * (`AGENTS.md` §3.9 — pure Godot world metres `(x, z)`, zero PixiJS/DOM).
 *
 * Powers both:
 *  - Opt-in **Personal Ops Autopilot** (Session 8)
 *  - **Embodied Companion** follow/scout/wander reflexes (Sessions 9–10)
 *
 * Key invariants:
 *  1. Human ALWAYS has the wheel: any manual WASD/Arrow/click input immediately
 *     yields active steering and resolves pending awaiters with `"manual-yield"`.
 *  2. Avoids every solid `CircleSolid` & `ObbSolid` (Core Plaza buildings, Room
 *     ring panels, BarColumns, interior bar/tables/booths), respects circular
 *     bounds in The Void (`circleBoundRadius = 9.0 m`), and prefers baked
 *     `TerritoryRoadNetwork` corridors on long outdoor walks.
 *  3. String-pulls A* grid paths via collision-checked line-of-sight so movement
 *     is crisp and natural rather than stair-stepped.
 */

import {
  PLAYER_CAPSULE_RADIUS,
  WORLD_WALKABLE_HALF_M,
  isWalkablePoint,
  type SolidShape,
  type Vec2XZ,
} from "@/world/collision";
import { HALF_M, SIZE_M, clamp } from "@/world/heightfield";
import type { TerritoryRoadNetwork } from "@/world/roads";

export interface SteeringNavContext {
  readonly solids: readonly SolidShape[];
  readonly halfBound: number;
  readonly circleBoundRadius?: number | undefined;
  readonly roads?: TerritoryRoadNetwork | null | undefined;
  readonly isInterior?: boolean | undefined;
}

export interface PeerPositionSample {
  readonly id: number;
  readonly x: number;
  readonly z: number;
  readonly displayName?: string;
}

export type SteeringMode = "idle" | "walk_to" | "follow_peer" | "wander";

export type SteeringStatus =
  | "arrived"
  | "cancelled"
  | "manual-yield"
  | "stuck"
  | "unreachable";

export interface SteeringOutcome {
  readonly status: SteeringStatus;
  readonly x: number;
  readonly z: number;
  readonly distanceRemaining: number;
  readonly reason: string;
}

export interface SteeringInputOut {
  readonly active: boolean;
  readonly moveDirX: number;
  readonly moveDirZ: number;
  readonly sprint: boolean;
  readonly mode: SteeringMode;
  readonly goalLabel: string;
  readonly waypoints: readonly Vec2XZ[];
}

export interface WalkToOptions {
  readonly label?: string;
  readonly arrivalRadius?: number;
  readonly allowSprint?: boolean;
  readonly signal?: AbortSignal;
  /** Clearance margin added on top of `PLAYER_CAPSULE_RADIUS` during A* planning. */
  readonly clearanceMargin?: number;
}

export interface FollowPeerOptions {
  readonly peerName?: string;
  readonly standOffMetres?: number;
  readonly allowSprint?: boolean;
}

const DEFAULT_CLEARANCE_OUTDOOR = 0.22;
const DEFAULT_CLEARANCE_INTERIOR = 0.14;
const WAYPOINT_REACH_M = 0.65;
const STUCK_CHECK_WINDOW_S = 1.35;
const STUCK_MIN_ADVANCE_M = 0.35;

// --- Fast Binary Min-Heap for Grid A* ----------------------------------------

class GridMinHeap {
  private nodes: Int32Array;
  private scores: Float64Array;
  size = 0;

  constructor(initialCapacity: number) {
    const cap = Math.max(64, initialCapacity);
    this.nodes = new Int32Array(cap);
    this.scores = new Float64Array(cap);
  }

  push(node: number, score: number): void {
    if (this.size >= this.nodes.length) {
      const nextCap = this.nodes.length * 2;
      const nNodes = new Int32Array(nextCap);
      const nScores = new Float64Array(nextCap);
      nNodes.set(this.nodes);
      nScores.set(this.scores);
      this.nodes = nNodes;
      this.scores = nScores;
    }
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

const NEIGHBORS_8: readonly (readonly [number, number, number])[] = [
  [1, 0, 1.0],
  [-1, 0, 1.0],
  [0, 1, 1.0],
  [0, -1, 1.0],
  [1, 1, Math.SQRT2],
  [1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2],
  [-1, -1, Math.SQRT2],
];

// --- Pure Walkability, Goal Snapping & Line-of-Sight -------------------------

function effectiveActorRadius(nav: SteeringNavContext, marginOverride?: number): number {
  const margin =
    marginOverride ??
    (nav.isInterior === true || nav.halfBound <= 30 || nav.circleBoundRadius !== undefined
      ? DEFAULT_CLEARANCE_INTERIOR
      : DEFAULT_CLEARANCE_OUTDOOR);
  return PLAYER_CAPSULE_RADIUS + margin;
}

/**
 * Clamps a candidate point inside the walkable territory/room/circle boundary.
 */
export function clampToNavBounds(p: Vec2XZ, nav: SteeringNavContext, radius: number): Vec2XZ {
  if (nav.circleBoundRadius !== undefined && nav.circleBoundRadius > radius) {
    const maxR = Math.max(0.2, nav.circleBoundRadius - radius - 0.05);
    const d = Math.hypot(p.x, p.z);
    if (d > maxR && d > 1e-6) {
      const s = maxR / d;
      return { x: p.x * s, z: p.z * s };
    }
    return p;
  }
  const lim = Math.max(0.5, nav.halfBound - radius - 0.05);
  return {
    x: clamp(p.x, -lim, lim),
    z: clamp(p.z, -lim, lim),
  };
}

/**
 * If `(x, z)` lies inside a solid obstacle (such as targeting the center of a
 * pylon, bar counter, or building), spirals outward to find the nearest clear
 * walkable stand-off spot.
 */
export function findNearestWalkableSpot(
  target: Vec2XZ,
  nav: SteeringNavContext,
  actorRadius: number = PLAYER_CAPSULE_RADIUS + 0.12,
  maxSearchRadius: number = 14.0,
): Vec2XZ | null {
  const clamped = clampToNavBounds(target, nav, actorRadius);
  if (
    isWalkablePoint(
      clamped.x,
      clamped.z,
      nav.solids,
      actorRadius,
      nav.halfBound,
      nav.circleBoundRadius,
    )
  ) {
    return clamped;
  }

  const ringStep = nav.isInterior === true || nav.halfBound <= 30 ? 0.45 : 0.85;
  for (let r = ringStep; r <= maxSearchRadius; r += ringStep) {
    const samples = Math.max(12, Math.min(36, Math.round((2 * Math.PI * r) / ringStep)));
    for (let i = 0; i < samples; i++) {
      const ang = (i / samples) * Math.PI * 2;
      const cx = clamped.x + Math.cos(ang) * r;
      const cz = clamped.z + Math.sin(ang) * r;
      if (
        isWalkablePoint(cx, cz, nav.solids, actorRadius, nav.halfBound, nav.circleBoundRadius)
      ) {
        return { x: cx, z: cz };
      }
    }
  }
  return null;
}

/**
 * Collision-checked line-of-sight test between two world XZ points.
 */
export function hasWalkableLineOfSight(
  a: Vec2XZ,
  b: Vec2XZ,
  nav: SteeringNavContext,
  actorRadius: number,
  sampleStepM: number = 0.4,
): boolean {
  const dist = Math.hypot(b.x - a.x, b.z - a.z);
  if (dist < 1e-4) return true;
  const steps = Math.max(2, Math.ceil(dist / sampleStepM));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const x = a.x + (b.x - a.x) * t;
    const z = a.z + (b.z - a.z) * t;
    if (!isWalkablePoint(x, z, nav.solids, actorRadius, nav.halfBound, nav.circleBoundRadius)) {
      return false;
    }
  }
  return true;
}

/**
 * String-pulls a dense grid path into minimal collision-free waypoints.
 */
export function smoothWaypoints(
  rawPath: readonly Vec2XZ[],
  nav: SteeringNavContext,
  actorRadius: number,
  sampleStepM: number = 0.4,
): Vec2XZ[] {
  if (rawPath.length <= 2) return [...rawPath];
  const out: Vec2XZ[] = [rawPath[0]!];
  let anchor = 0;
  while (anchor < rawPath.length - 1) {
    let furthest = anchor + 1;
    // Scan from the far end backward to find the longest unobstructed chord
    const scanLimit = Math.min(rawPath.length - 1, anchor + 48);
    for (let cand = scanLimit; cand > anchor + 1; cand--) {
      if (hasWalkableLineOfSight(rawPath[anchor]!, rawPath[cand]!, nav, actorRadius, sampleStepM)) {
        furthest = cand;
        break;
      }
    }
    out.push(rawPath[furthest]!);
    anchor = furthest;
  }
  return out;
}

function sampleRoadCostMultiplier(
  x: number,
  z: number,
  roads: TerritoryRoadNetwork | null | undefined,
): number {
  if (!roads || roads.field.length === 0) return 1.0;
  const n = roads.fieldTexSize;
  const u = (x + HALF_M) / SIZE_M;
  const v = (z + HALF_M) / SIZE_M;
  if (u < 0 || u > 1 || v < 0 || v > 1) return 1.0;
  const xi = clamp(Math.round(u * (n - 1)), 0, n - 1);
  const zi = clamp(Math.round(v * (n - 1)), 0, n - 1);
  const d = roads.field[zi * n + xi] ?? 255;
  // Road centre (d near 0) gets 0.45x traversal weight; off-road (d = 255) = 1.0x
  if (d <= 64) return 0.45;
  if (d <= 150) return 0.72;
  return 1.0;
}

export interface PlannedPath {
  readonly reachable: boolean;
  readonly snappedGoal: Vec2XZ;
  readonly waypoints: readonly Vec2XZ[];
  readonly cellsExpanded: number;
}

/**
 * Pure obstacle-avoiding A* pathfinder in Godot XZ metres.
 *
 * Automatically chooses grid resolution & bounding box based on scene scale:
 *  - Interiors / circular Void: `0.5 m` grid (threads doorways & furniture cleanly)
 *  - Core Plaza / medium outdoor walks (≤ 90 m): `1.0 m` local grid
 *  - Cross-territory outdoor treks (> 90 m): `4.0 m` road-weighted grid
 */
export function planPathXZ(
  start: Vec2XZ,
  rawGoal: Vec2XZ,
  nav: SteeringNavContext,
  clearanceMargin?: number,
): PlannedPath {
  const actorRadius = effectiveActorRadius(nav, clearanceMargin);
  const snappedGoal =
    findNearestWalkableSpot(rawGoal, nav, actorRadius) ??
    findNearestWalkableSpot(rawGoal, nav, PLAYER_CAPSULE_RADIUS + 0.04) ??
    clampToNavBounds(rawGoal, nav, PLAYER_CAPSULE_RADIUS);

  const directDist = Math.hypot(snappedGoal.x - start.x, snappedGoal.z - start.z);
  if (directDist <= 0.35) {
    return {
      reachable: true,
      snappedGoal,
      waypoints: [snappedGoal],
      cellsExpanded: 0,
    };
  }

  // Fast direct-line check for short/medium uncluttered paths (not long road treks)
  const useRoadBias = Boolean(nav.roads && directDist > 55 && !nav.isInterior);
  const losStep = nav.isInterior === true || nav.halfBound <= 30 ? 0.3 : 0.45;
  if (!useRoadBias && hasWalkableLineOfSight(start, snappedGoal, nav, actorRadius, losStep)) {
    return {
      reachable: true,
      snappedGoal,
      waypoints: [snappedGoal],
      cellsExpanded: 0,
    };
  }

  // Pick adaptive grid cell size and bounding window
  const isCompact =
    nav.isInterior === true || nav.halfBound <= 30 || nav.circleBoundRadius !== undefined;
  let cellM: number;
  let minX: number;
  let maxX: number;
  let minZ: number;
  let maxZ: number;

  if (isCompact) {
    cellM = 0.5;
    const bound = nav.circleBoundRadius ?? nav.halfBound;
    minX = -bound;
    maxX = bound;
    minZ = -bound;
    maxZ = bound;
  } else if (directDist <= 90) {
    cellM = 1.0;
    const pad = 28.0;
    minX = clamp(Math.min(start.x, snappedGoal.x) - pad, -nav.halfBound, nav.halfBound);
    maxX = clamp(Math.max(start.x, snappedGoal.x) + pad, -nav.halfBound, nav.halfBound);
    minZ = clamp(Math.min(start.z, snappedGoal.z) - pad, -nav.halfBound, nav.halfBound);
    maxZ = clamp(Math.max(start.z, snappedGoal.z) + pad, -nav.halfBound, nav.halfBound);
  } else {
    cellM = 4.0;
    const pad = 56.0;
    minX = clamp(Math.min(start.x, snappedGoal.x) - pad, -nav.halfBound, nav.halfBound);
    maxX = clamp(Math.max(start.x, snappedGoal.x) + pad, -nav.halfBound, nav.halfBound);
    minZ = clamp(Math.min(start.z, snappedGoal.z) - pad, -nav.halfBound, nav.halfBound);
    maxZ = clamp(Math.max(start.z, snappedGoal.z) + pad, -nav.halfBound, nav.halfBound);
  }

  const cols = Math.max(3, Math.ceil((maxX - minX) / cellM) + 1);
  const rows = Math.max(3, Math.ceil((maxZ - minZ) / cellM) + 1);
  const totalCells = cols * rows;

  const toCol = (x: number) => clamp(Math.round((x - minX) / cellM), 0, cols - 1);
  const toRow = (z: number) => clamp(Math.round((z - minZ) / cellM), 0, rows - 1);
  const cellX = (c: number) => minX + c * cellM;
  const cellZ = (r: number) => minZ + r * cellM;

  const sCol = toCol(start.x);
  const sRow = toRow(start.z);
  const gCol = toCol(snappedGoal.x);
  const gRow = toRow(snappedGoal.z);
  const startIdx = sRow * cols + sCol;
  const goalIdx = gRow * cols + gCol;

  // Lazy walkability cache: 0 = unknown, 1 = walkable, 2 = blocked
  const cellState = new Uint8Array(totalCells);
  cellState[startIdx] = 1;
  cellState[goalIdx] = 1;

  const isCellWalkable = (c: number, r: number): boolean => {
    const idx = r * cols + c;
    const cached = cellState[idx]!;
    if (cached !== 0) return cached === 1;
    const ok = isWalkablePoint(
      cellX(c),
      cellZ(r),
      nav.solids,
      actorRadius,
      nav.halfBound,
      nav.circleBoundRadius,
    );
    cellState[idx] = ok ? 1 : 2;
    return ok;
  };

  const gScore = new Float64Array(totalCells);
  gScore.fill(Number.POSITIVE_INFINITY);
  const cameFrom = new Int32Array(totalCells);
  cameFrom.fill(-1);
  const closed = new Uint8Array(totalCells);
  const heap = new GridMinHeap(Math.min(totalCells, 1024));

  gScore[startIdx] = 0;
  const heurScale = useRoadBias ? 0.45 : 1.0;
  heap.push(startIdx, Math.hypot(gCol - sCol, gRow - sRow) * heurScale);

  let expanded = 0;
  let found = false;
  let bestFallbackIdx = startIdx;
  let bestFallbackDist = Math.hypot(gCol - sCol, gRow - sRow);
  const maxExpansions = Math.min(totalCells, isCompact ? 16_000 : 12_000);

  while (heap.size > 0 && expanded < maxExpansions) {
    const cur = heap.pop();
    if (closed[cur] === 1) continue;
    closed[cur] = 1;
    expanded++;

    if (cur === goalIdx) {
      found = true;
      break;
    }

    const cc = cur % cols;
    const cr = (cur - cc) / cols;
    const dGoal = Math.hypot(gCol - cc, gRow - cr);
    if (dGoal < bestFallbackDist) {
      bestFallbackDist = dGoal;
      bestFallbackIdx = cur;
    }

    const curG = gScore[cur]!;
    for (let k = 0; k < NEIGHBORS_8.length; k++) {
      const [dc, dr, baseStep] = NEIGHBORS_8[k]!;
      const nc = cc + dc;
      const nr = cr + dr;
      if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
      const nIdx = nr * cols + nc;
      if (closed[nIdx] === 1) continue;
      if (!isCellWalkable(nc, nr)) continue;

      // Prevent diagonal corner-cutting across two solid edges
      if (dc !== 0 && dr !== 0) {
        if (!isCellWalkable(cc + dc, cr) || !isCellWalkable(cc, cr + dr)) {
          continue;
        }
      }

      const mult = useRoadBias
        ? sampleRoadCostMultiplier(cellX(nc), cellZ(nr), nav.roads)
        : 1.0;
      const tentativeG = curG + baseStep * mult;
      if (tentativeG < gScore[nIdx]!) {
        gScore[nIdx] = tentativeG;
        cameFrom[nIdx] = cur;
        const h = Math.hypot(gCol - nc, gRow - nr) * heurScale;
        heap.push(nIdx, tentativeG + h);
      }
    }
  }

  const endIdx = found ? goalIdx : bestFallbackIdx;
  if (!found && endIdx === startIdx) {
    return {
      reachable: false,
      snappedGoal,
      waypoints: [],
      cellsExpanded: expanded,
    };
  }

  const gridPts: Vec2XZ[] = [];
  let trace = endIdx;
  while (trace !== -1 && trace !== startIdx) {
    const tc = trace % cols;
    const tr = (trace - tc) / cols;
    gridPts.push({ x: cellX(tc), z: cellZ(tr) });
    trace = cameFrom[trace]!;
  }
  gridPts.push(start);
  gridPts.reverse();
  if (found) {
    gridPts[gridPts.length - 1] = snappedGoal;
  }

  const smoothed = smoothWaypoints(
    gridPts,
    nav,
    actorRadius,
    isCompact ? 0.3 : cellM > 2 ? 0.75 : 0.45,
  );
  // Drop the leading start position so waypoints[0] is the first forward point
  const forward = smoothed.length > 1 ? smoothed.slice(1) : smoothed;
  return {
    reachable: found,
    snappedGoal: found ? snappedGoal : forward[forward.length - 1] ?? snappedGoal,
    waypoints: forward,
    cellsExpanded: expanded,
  };
}

// --- 60 fps Stateful Steering Controller -------------------------------------

export class SteeringController {
  private mode: SteeringMode = "idle";
  private goalLabel = "";
  private waypoints: Vec2XZ[] = [];
  private waypointIndex = 0;
  private finalTarget: Vec2XZ | null = null;
  private arrivalRadius = 0.85;
  private allowSprint = true;

  // Follow-peer state
  private followPeerId: number | null = null;
  private followStandOff = 2.5;
  private lastFollowPlanPos: Vec2XZ | null = null;
  private followReplanTimer = 0;

  // Wander state
  private wanderCenter: Vec2XZ | null = null;
  private wanderRadius = 8.0;
  private wanderPauseTimer = 0;

  // Stuck detection
  private stuckTimer = 0;
  private stuckAnchor: Vec2XZ | null = null;
  private stuckReplans = 0;

  // Pending awaiter for `walkTo`
  private pendingResolve: ((out: SteeringOutcome) => void) | null = null;
  private abortCleanup: (() => void) | null = null;

  // Callback notified whenever human input immediately takes over the wheel
  private onManualYieldCb: ((prevGoal: string) => void) | null = null;

  setOnManualYield(cb: ((prevGoal: string) => void) | null): void {
    this.onManualYieldCb = cb;
  }

  getMode(): SteeringMode {
    return this.mode;
  }

  getGoalLabel(): string {
    return this.goalLabel;
  }

  isActive(): boolean {
    return this.mode !== "idle";
  }

  getRemainingWaypoints(): readonly Vec2XZ[] {
    if (this.mode === "idle" || this.waypointIndex >= this.waypoints.length) {
      return [];
    }
    return this.waypoints.slice(this.waypointIndex);
  }

  /**
   * Cancels any active steering goal immediately (e.g. Stop button or warp).
   */
  cancel(reason: string = "Steering cancelled", pos: Vec2XZ = { x: 0, z: 0 }): void {
    this.finishPending("cancelled", reason, pos);
    this.resetInternal();
  }

  /**
   * Immediately yields to human manual input (`AGENTS.md` / Session 8 law:
   * human WASD or ground-click ALWAYS immediately pauses/yields Autopilot).
   */
  yieldToManualInput(pos: Vec2XZ): boolean {
    if (this.mode === "idle") return false;
    const prevLabel = this.goalLabel || "Autopilot";
    this.finishPending("manual-yield", "Human manual input took the wheel", pos);
    this.resetInternal();
    this.onManualYieldCb?.(prevLabel);
    return true;
  }

  /**
   * Plans an obstacle-avoiding A* path to `target` and steers until arrived,
   * stuck, cancelled, or yielded by human input.
   */
  walkTo(
    startPos: Vec2XZ,
    target: Vec2XZ,
    nav: SteeringNavContext,
    opts: WalkToOptions = {},
  ): Promise<SteeringOutcome> {
    this.cancel("Superseded by new walk_to target", startPos);

    if (opts.signal?.aborted) {
      return Promise.resolve({
        status: "cancelled",
        x: startPos.x,
        z: startPos.z,
        distanceRemaining: Math.hypot(target.x - startPos.x, target.z - startPos.z),
        reason: "Aborted before start",
      });
    }

    const arrivalRadius = Math.max(0.35, opts.arrivalRadius ?? 0.9);
    const label = opts.label ?? `(${target.x.toFixed(1)}, ${target.z.toFixed(1)})`;

    const planned = planPathXZ(startPos, target, nav, opts.clearanceMargin);
    const dist = Math.hypot(
      planned.snappedGoal.x - startPos.x,
      planned.snappedGoal.z - startPos.z,
    );

    if (dist <= arrivalRadius) {
      return Promise.resolve({
        status: "arrived",
        x: startPos.x,
        z: startPos.z,
        distanceRemaining: dist,
        reason: `Already at ${label}`,
      });
    }

    if (planned.waypoints.length === 0) {
      return Promise.resolve({
        status: "unreachable",
        x: startPos.x,
        z: startPos.z,
        distanceRemaining: dist,
        reason: `No walkable path to ${label}`,
      });
    }

    this.mode = "walk_to";
    this.goalLabel = label;
    this.waypoints = [...planned.waypoints];
    this.waypointIndex = 0;
    this.finalTarget = planned.snappedGoal;
    this.arrivalRadius = arrivalRadius;
    this.allowSprint = opts.allowSprint ?? nav.isInterior !== true;
    this.stuckTimer = 0;
    this.stuckAnchor = { x: startPos.x, z: startPos.z };
    this.stuckReplans = 0;

    return new Promise<SteeringOutcome>((resolve) => {
      this.pendingResolve = resolve;
      if (opts.signal) {
        const onAbort = () => {
          this.cancel("Aborted via signal", this.stuckAnchor ?? startPos);
        };
        opts.signal.addEventListener("abort", onAbort, { once: true });
        this.abortCleanup = () => opts.signal?.removeEventListener("abort", onAbort);
      }
    });
  }

  /**
   * Starts continuous stand-off following of a live multiplayer peer.
   */
  followPeer(
    startPos: Vec2XZ,
    peerId: number,
    nav: SteeringNavContext,
    opts: FollowPeerOptions = {},
  ): void {
    this.cancel("Switching to follow_peer", startPos);
    this.mode = "follow_peer";
    this.followPeerId = peerId;
    this.followStandOff = Math.max(1.2, opts.standOffMetres ?? 2.5);
    this.goalLabel = `Following ${opts.peerName ?? `peer #${peerId}`}`;
    this.allowSprint = opts.allowSprint ?? nav.isInterior !== true;
    this.lastFollowPlanPos = null;
    this.followReplanTimer = 0;
    this.stuckTimer = 0;
    this.stuckAnchor = { x: startPos.x, z: startPos.z };
  }

  /**
   * Starts gentle autonomous wandering inside a circle `(centerX, centerZ, radius)`.
   */
  wander(
    startPos: Vec2XZ,
    centerX: number,
    centerZ: number,
    radius: number,
    nav: SteeringNavContext,
    label: string = "Wandering nearby",
  ): void {
    this.cancel("Switching to wander", startPos);
    this.mode = "wander";
    this.wanderCenter = { x: centerX, z: centerZ };
    this.wanderRadius = Math.max(2.0, radius);
    this.goalLabel = label;
    this.allowSprint = false;
    this.wanderPauseTimer = 0;
    this.pickNextWanderTarget(startPos, nav);
  }

  /**
   * Called once per simulation tick (60 fps). Returns world-XZ input vector
   * to feed into `LocalPlayerSim.step(...)`.
   */
  step(
    dtRaw: number,
    simPos: Vec2XZ,
    nav: SteeringNavContext,
    hasManualInput: boolean,
    peerLookup?: (peerId: number) => PeerPositionSample | null,
  ): SteeringInputOut {
    const dt = Math.min(0.05, Math.max(0, dtRaw));

    if (hasManualInput && this.mode !== "idle") {
      this.yieldToManualInput(simPos);
    }

    if (this.mode === "idle") {
      return {
        active: false,
        moveDirX: 0,
        moveDirZ: 0,
        sprint: false,
        mode: "idle",
        goalLabel: "",
        waypoints: [],
      };
    }

    // Dynamic peer tracking in `follow_peer` mode
    if (this.mode === "follow_peer" && this.followPeerId !== null) {
      const peer = peerLookup?.(this.followPeerId) ?? null;
      if (!peer) {
        // Peer left or disconnected — stay put quietly
        this.waypoints = [];
        this.waypointIndex = 0;
        return {
          active: true,
          moveDirX: 0,
          moveDirZ: 0,
          sprint: false,
          mode: this.mode,
          goalLabel: this.goalLabel,
          waypoints: [],
        };
      }
      const distToPeer = Math.hypot(peer.x - simPos.x, peer.z - simPos.z);
      if (distToPeer <= this.followStandOff + 0.35) {
        this.waypoints = [];
        this.waypointIndex = 0;
        return {
          active: true,
          moveDirX: 0,
          moveDirZ: 0,
          sprint: false,
          mode: this.mode,
          goalLabel: this.goalLabel,
          waypoints: [],
        };
      }

      this.followReplanTimer -= dt;
      const peerMoved =
        this.lastFollowPlanPos === null ||
        Math.hypot(peer.x - this.lastFollowPlanPos.x, peer.z - this.lastFollowPlanPos.z) > 1.5;

      if (this.followReplanTimer <= 0 && (peerMoved || this.waypointIndex >= this.waypoints.length)) {
        // Aim for a stand-off point `followStandOff` metres toward us from the peer
        const dx = simPos.x - peer.x;
        const dz = simPos.z - peer.z;
        const d = Math.max(1e-4, Math.hypot(dx, dz));
        const desiredGoal: Vec2XZ = {
          x: peer.x + (dx / d) * Math.max(1.0, this.followStandOff * 0.85),
          z: peer.z + (dz / d) * Math.max(1.0, this.followStandOff * 0.85),
        };
        const planned = planPathXZ(simPos, desiredGoal, nav);
        this.waypoints = [...planned.waypoints];
        this.waypointIndex = 0;
        this.finalTarget = planned.snappedGoal;
        this.lastFollowPlanPos = { x: peer.x, z: peer.z };
        this.followReplanTimer = 0.45;
      }
    }

    // Idle pause between wander hops
    if (this.mode === "wander" && this.waypointIndex >= this.waypoints.length) {
      this.wanderPauseTimer -= dt;
      if (this.wanderPauseTimer <= 0) {
        this.pickNextWanderTarget(simPos, nav);
      }
      return {
        active: true,
        moveDirX: 0,
        moveDirZ: 0,
        sprint: false,
        mode: this.mode,
        goalLabel: this.goalLabel,
        waypoints: this.getRemainingWaypoints(),
      };
    }

    // Check arrival against final target for `walk_to`
    if (this.mode === "walk_to" && this.finalTarget) {
      const distGoal = Math.hypot(this.finalTarget.x - simPos.x, this.finalTarget.z - simPos.z);
      if (distGoal <= this.arrivalRadius) {
        const label = this.goalLabel;
        this.finishPending("arrived", `Arrived at ${label}`, simPos);
        this.resetInternal();
        return {
          active: false,
          moveDirX: 0,
          moveDirZ: 0,
          sprint: false,
          mode: "idle",
          goalLabel: "",
          waypoints: [],
        };
      }
    }

    // Advance through intermediate waypoints
    while (this.waypointIndex < this.waypoints.length) {
      const wp = this.waypoints[this.waypointIndex]!;
      const isLast = this.waypointIndex === this.waypoints.length - 1;
      const reach = isLast ? Math.max(0.45, this.arrivalRadius) : WAYPOINT_REACH_M;
      if (Math.hypot(wp.x - simPos.x, wp.z - simPos.z) <= reach) {
        this.waypointIndex++;
      } else {
        break;
      }
    }

    if (this.waypointIndex >= this.waypoints.length) {
      if (this.mode === "walk_to") {
        const label = this.goalLabel;
        this.finishPending("arrived", `Arrived at ${label}`, simPos);
        this.resetInternal();
        return {
          active: false,
          moveDirX: 0,
          moveDirZ: 0,
          sprint: false,
          mode: "idle",
          goalLabel: "",
          waypoints: [],
        };
      }
      if (this.mode === "wander") {
        this.wanderPauseTimer = 2.0;
      }
      return {
        active: true,
        moveDirX: 0,
        moveDirZ: 0,
        sprint: false,
        mode: this.mode,
        goalLabel: this.goalLabel,
        waypoints: [],
      };
    }

    // Stuck watchdog (tries one replan with tight clearance before cleanly stopping)
    if (!this.stuckAnchor) {
      this.stuckAnchor = { x: simPos.x, z: simPos.z };
      this.stuckTimer = 0;
    } else {
      const moved = Math.hypot(simPos.x - this.stuckAnchor.x, simPos.z - this.stuckAnchor.z);
      if (moved >= STUCK_MIN_ADVANCE_M) {
        this.stuckAnchor = { x: simPos.x, z: simPos.z };
        this.stuckTimer = 0;
      } else {
        this.stuckTimer += dt;
        if (this.stuckTimer >= STUCK_CHECK_WINDOW_S) {
          this.stuckTimer = 0;
          this.stuckAnchor = { x: simPos.x, z: simPos.z };
          if (this.mode === "walk_to" && this.finalTarget) {
            if (this.stuckReplans < 1) {
              this.stuckReplans += 1;
              const retry = planPathXZ(simPos, this.finalTarget, nav, 0.08);
              if (retry.waypoints.length > 0) {
                this.waypoints = [...retry.waypoints];
                this.waypointIndex = 0;
              }
            } else {
              const label = this.goalLabel;
              this.finishPending("stuck", `Blocked while steering to ${label}`, simPos);
              this.resetInternal();
              return {
                active: false,
                moveDirX: 0,
                moveDirZ: 0,
                sprint: false,
                mode: "idle",
                goalLabel: "",
                waypoints: [],
              };
            }
          } else if (this.mode === "wander") {
            this.pickNextWanderTarget(simPos, nav);
          }
        }
      }
    }

    const activeWp = this.waypoints[this.waypointIndex]!;
    const dx = activeWp.x - simPos.x;
    const dz = activeWp.z - simPos.z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-5) {
      return {
        active: true,
        moveDirX: 0,
        moveDirZ: 0,
        sprint: false,
        mode: this.mode,
        goalLabel: this.goalLabel,
        waypoints: this.getRemainingWaypoints(),
      };
    }

    const totalRem = this.finalTarget
      ? Math.hypot(this.finalTarget.x - simPos.x, this.finalTarget.z - simPos.z)
      : len;
    const sprint = this.allowSprint && nav.isInterior !== true && totalRem > 14.0;

    return {
      active: true,
      moveDirX: dx / len,
      moveDirZ: dz / len,
      sprint,
      mode: this.mode,
      goalLabel: this.goalLabel,
      waypoints: this.getRemainingWaypoints(),
    };
  }

  private pickNextWanderTarget(startPos: Vec2XZ, nav: SteeringNavContext): void {
    if (!this.wanderCenter) return;
    for (let attempt = 0; attempt < 8; attempt++) {
      const ang = Math.random() * Math.PI * 2;
      const r = (0.35 + Math.random() * 0.65) * this.wanderRadius;
      const cand: Vec2XZ = {
        x: this.wanderCenter.x + Math.cos(ang) * r,
        z: this.wanderCenter.z + Math.sin(ang) * r,
      };
      const planned = planPathXZ(startPos, cand, nav);
      if (planned.reachable && planned.waypoints.length > 0) {
        this.waypoints = [...planned.waypoints];
        this.waypointIndex = 0;
        this.finalTarget = planned.snappedGoal;
        return;
      }
    }
    this.waypoints = [];
    this.waypointIndex = 0;
    this.wanderPauseTimer = 2.5;
  }

  private finishPending(status: SteeringStatus, reason: string, pos: Vec2XZ): void {
    const resolve = this.pendingResolve;
    this.pendingResolve = null;
    this.abortCleanup?.();
    this.abortCleanup = null;
    if (resolve) {
      const distRem = this.finalTarget
        ? Math.hypot(this.finalTarget.x - pos.x, this.finalTarget.z - pos.z)
        : 0;
      resolve({
        status,
        x: pos.x,
        z: pos.z,
        distanceRemaining: Number(distRem.toFixed(2)),
        reason,
      });
    }
  }

  private resetInternal(): void {
    this.mode = "idle";
    this.goalLabel = "";
    this.waypoints = [];
    this.waypointIndex = 0;
    this.finalTarget = null;
    this.followPeerId = null;
    this.lastFollowPlanPos = null;
    this.wanderCenter = null;
    this.stuckTimer = 0;
    this.stuckAnchor = null;
    this.stuckReplans = 0;
  }
}

export { WORLD_WALKABLE_HALF_M };
