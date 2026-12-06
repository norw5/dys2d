import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { HALF_M, JuliaHeightfield, SIZE_M } from "@/world/heightfield";
import {
  RATKING_QING,
  TerritoryRegistry,
  type DevelopmentSnapshotFile,
  type TerritoriesSnapshotFile,
} from "@/world/registry";
import { findNeighbours } from "@/world/neighbours";
import { solveTerritorySites } from "@/world/sites";
import {
  ROAD_CELL_M,
  ROAD_CORE_KEEP,
  ROAD_TEX,
  buildTerritoryRoadNetwork,
  computeRoadLampSpots,
  distanceToRoads,
  planTerritoryRoads,
  rasterizeRoadField,
  smoothRoadPolyline,
  type RoadPlace,
} from "@/world/roads";

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(here, "../public/data");

const registry = new TerritoryRegistry(
  JSON.parse(fs.readFileSync(path.join(dataDir, "territories.json"), "utf8")) as TerritoriesSnapshotFile,
  JSON.parse(fs.readFileSync(path.join(dataDir, "development.json"), "utf8")) as DevelopmentSnapshotFile,
);

function ridgeLand(x: number, z: number): number {
  // Exact test landscape from dysnomia-game/tests/test_roads.gd
  const ridge = Math.abs(x - 150.0) < 12.0 && z > -150.0 ? 30.0 : 0.0;
  return 22.0 + ridge;
}

describe("TerritoryRoads (91×91 slope-weighted A* & Chaikin smoothing)", () => {
  it("routes around steep ridges, reaches every place rim & gate, stays clear of Core, and is deterministic", () => {
    const places: RoadPlace[] = [
      { name: "fair", at: { x: -120, z: 60 }, r: 42.0 },
      { name: "tower", at: { x: 60, z: -180 }, r: 30.0 },
      { name: "ring", at: { x: -60, z: -250 }, r: 14.0, from: { x: 60, z: -180 } },
    ];
    const gates = [
      { x: 0, z: -362 },
      { x: 362, z: 0 },
    ];

    const lines = planTerritoryRoads(ridgeLand, places, gates);
    expect(lines.length).toBe(2 + places.length + gates.length);

    // Deterministic across repeated runs
    const again = planTerritoryRoads(ridgeLand, places, gates);
    expect(again).toEqual(lines);

    // Reaches every place's rim and every border gate
    for (const pl of places) {
      expect(distanceToRoads(lines, pl.at.x, pl.at.z)).toBeLessThanOrEqual(pl.r + 0.05);
    }
    for (const g of gates) {
      expect(distanceToRoads(lines, g.x, g.z)).toBeLessThan(1.0);
    }

    // Routed roads keep clear of Core cluster and go around the steep ridge
    for (let i = 2; i < lines.length; i++) {
      const l = lines[i]!;
      for (let k = 1; k < l.length - 1; k++) {
        const pt = l[k]!;
        expect(Math.hypot(pt.x, pt.z)).toBeGreaterThan(ROAD_CORE_KEEP - ROAD_CELL_M);
        const onRidge = Math.abs(pt.x - 150.0) < 6.0 && pt.z > -140.0;
        expect(onRidge).toBe(false);
      }
    }
  });

  it("Chaikin corner-cutting keeps exact endpoints while smoothing corners", () => {
    const raw = [
      { x: 0, z: 0 },
      { x: 0, z: 40 },
      { x: 40, z: 40 },
    ];
    const smoothed = smoothRoadPolyline(raw, 2);
    expect(smoothed[0]).toEqual(raw[0]);
    expect(smoothed[smoothed.length - 1]).toEqual(raw[raw.length - 1]);
    expect(smoothed.length).toBeGreaterThan(raw.length);
  });

  it("rasterizes road_field accurately, clears site terraces, and places lamps off pads", () => {
    const places: RoadPlace[] = [{ name: "pad", at: { x: 0, z: 120 }, r: 17.0 }];
    const lines = [[{ x: -200, z: 120 }, { x: 200, z: 120 }]];
    const f = rasterizeRoadField(lines, places, ROAD_TEX);
    expect(f.length).toBe(ROAD_TEX * ROAD_TEX);

    const px = (x: number, z: number) => {
      const t = SIZE_M / ROAD_TEX;
      const col = Math.floor((x + HALF_M) / t);
      const row = Math.floor((z + HALF_M) / t);
      return f[row * ROAD_TEX + col]!;
    };

    expect(px(-150.0, 120.0)).toBeLessThan(25);
    expect(px(-150.0, 160.0)).toBe(255);
    expect(px(0.0, 120.0)).toBe(255);

    const lamps = computeRoadLampSpots(lines, places);
    expect(lamps.length).toBeGreaterThan(0);
    for (const s of lamps) {
      expect(Math.hypot(s.x - 0, s.z - 120)).toBeGreaterThan(17.0);
    }
  });

  it("builds a complete road network on RatKing Capital connecting all 5 sites and borders", () => {
    const rk = registry.get(RATKING_QING)!;
    const hf = JuliaHeightfield.forTerritory(rk, 129);
    const dev = registry.getDevelopment(RATKING_QING);
    const sites = solveTerritorySites(hf, dev, rk.name);
    const neighbours = findNeighbours(rk, registry.all());
    const net = buildTerritoryRoadNetwork((x, z) => hf.heightAt(x, z), sites, neighbours, 256);

    expect(net.places.length).toBe(5); // Garage, Fair, Landmark, Ring, SwapHall
    expect(net.gates.length).toBeGreaterThanOrEqual(2);
    expect(net.polylines.length).toBe(2 + net.places.length + net.gates.length);
    expect(net.totalLengthM).toBeGreaterThan(1000);
    expect(net.lampSpots.length).toBeGreaterThan(20);
  });
});
