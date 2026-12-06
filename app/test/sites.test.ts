import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { JuliaHeightfield } from "@/world/heightfield";
import {
  ILLINOIS_QING,
  RATKING_QING,
  SUNFLOWER_QING,
  TerritoryRegistry,
  type DevelopmentSnapshotFile,
  type TerritoriesSnapshotFile,
  type TerritoryDevelopment,
} from "@/world/registry";
import {
  BORDER_KEEP_M,
  FAIR_RADIUS,
  GARAGE_RADIUS,
  LANDMARK_CORE_CLEAR,
  LANDMARK_FLOOR_M,
  LANDMARK_PLAZA_R,
  LANDMARK_RING_R,
  SWAP_HALL_RADIUS,
  TERRACE_LIFT_M,
  createTerritoryGroundQuery,
  findLandmarkRingSite,
  findLandmarkTowerSite,
  inLandmarkFootprint,
  landmarkDeckRadius,
  landmarkLift,
  landmarkMasses,
  landmarkOrient,
  landmarkPlank,
  landmarkSignName,
  landmarkSpec,
  solveTerritorySites,
  territoryGroundHeightAt,
} from "@/world/sites";
import { LocalPlayerSim } from "@/sim/localPlayer";

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(here, "../public/data");

const registry = new TerritoryRegistry(
  JSON.parse(fs.readFileSync(path.join(dataDir, "territories.json"), "utf8")) as TerritoriesSnapshotFile,
  JSON.parse(fs.readFileSync(path.join(dataDir, "development.json"), "utf8")) as DevelopmentSnapshotFile,
);

function makeDev(tier: number, hypo: bigint): TerritoryDevelopment {
  return {
    tier,
    tierName: `Tier ${tier}`,
    tierRoman: String(tier),
    energy: tier >= 2 ? 0.6 : 0,
    hypo,
    epi: 0n,
    reactors: tier > 0 ? 5 : 0,
    block: 1,
    source: "snapshot",
  };
}

describe("Outer Sites, LandmarkPlan & Terrace Elevation Law (AGENTS.md §3.5, §3.8)", () => {
  it("matches LandmarkPlan tier classes, monotonic roof heights, and QING sign names", () => {
    expect(landmarkSpec(0, Number.NEGATIVE_INFINITY)).toBeNull();
    expect(landmarkSpec(1, 3.5)).toBeNull();
    expect(landmarkMasses(null)).toHaveLength(0);

    expect(landmarkSpec(2, 4.0)?.kind).toBe("inn");
    expect(landmarkSpec(3, 6.5)?.kind).toBe("hotel");
    expect(landmarkSpec(4, 8.5)?.kind).toBe("supertall");
    expect(landmarkSpec(5, 9.1)?.kind).toBe("burj");

    let lastRoof = 0;
    for (const x of [4.0, 4.5, 5.0, 5.99, 6.0, 7.0, 7.99, 8.0, 8.5, 8.99, 9.0, 9.5, 10.0, 11.0, 13.0]) {
      const t = x < 6.0 ? 2 : x < 8.0 ? 3 : x < 9.0 ? 4 : 5;
      const spec = landmarkSpec(t, x)!;
      expect(spec.roof).toBeGreaterThanOrEqual(lastRoof);
      lastRoof = spec.roof;
      expect(spec.roof % LANDMARK_FLOOR_M).toBe(0);
      expect(spec.floors * LANDMARK_FLOOR_M).toBe(spec.roof);
      expect(spec.top).toBeGreaterThanOrEqual(spec.roof);
    }

    const rk = landmarkSpec(5, 9.1, "RatKing QING")!;
    expect(rk.roof).toBeGreaterThanOrEqual(440);
    expect(rk.roof).toBeLessThanOrEqual(460);
    expect(rk.top).toBeGreaterThan(550);
    expect(rk.signName).toBe("BURJ RATKING");

    expect(landmarkSignName("supertall", "Zürich QING")).toBe("ZÜRICH TOWER");
    expect(landmarkSignName("hotel", "Qingston")).toBe("HOTEL QINGSTON");
    expect(landmarkSignName("inn", "")).toBe("QING SKY INN");
    expect(landmarkSpec(5, 30.0)?.roof).toBe(600.0);
  });

  it("keeps glass lift shaft clear of tower masses and plank tip over open air", () => {
    const logs = [0, 0, 5.0, 7.0, 8.5, 10.0];
    for (const t of [2, 3, 4, 5]) {
      const spec = landmarkSpec(t, logs[t]!)!;
      const ms = landmarkMasses(spec);
      expect(ms.length).toBeGreaterThan(0);

      const lift = landmarkLift(spec, ms);
      for (const dx of [-lift.half, 0, lift.half]) {
        for (const dz of [-lift.half, 0, lift.half]) {
          for (const m of ms) {
            expect(inLandmarkFootprint(lift.x + dx, lift.z + dz, m)).toBe(false);
          }
        }
      }
      expect(landmarkDeckRadius(spec, ms)).toBeGreaterThanOrEqual(lift.z + lift.half);

      for (const want of [0.0, 1.0, Math.PI * 0.5, 2.5, -1.2, -Math.PI * 0.5]) {
        const pl = landmarkPlank(spec, want, ms);
        const tipX = Math.cos(pl.bearing) * pl.to;
        const tipZ = Math.sin(pl.bearing) * pl.to;
        for (const m of ms) {
          expect(inLandmarkFootprint(tipX, tipZ, m)).toBe(false);
        }
        expect(pl.to).toBeGreaterThan(pl.from);
      }

      const yaw = landmarkOrient(spec, 1.0, 0.3);
      expect(Number.isFinite(yaw)).toBe(true);
    }
  });

  it("solves synthetic island plateau sites clear of Core, Fair, and border keep-out", () => {
    const island = (x: number, z: number) =>
      Math.hypot(x, z) < 230.0 ? 0.5 * Math.sin(x * 0.04) * Math.cos(z * 0.05) : -20.0;
    const fairAt = { x: 0, z: 112, radius: FAIR_RADIUS };
    const t = findLandmarkTowerSite(island, [fairAt]);
    expect(t.ok).toBe(true);
    expect(Math.hypot(t.at.x, t.at.z) + LANDMARK_PLAZA_R).toBeLessThanOrEqual(230.01);
    expect(Math.max(Math.abs(t.at.x), Math.abs(t.at.z)) + LANDMARK_PLAZA_R).toBeLessThanOrEqual(BORDER_KEEP_M);
    expect(Math.hypot(t.at.x, t.at.z)).toBeGreaterThanOrEqual(LANDMARK_CORE_CLEAR);
    expect(Math.hypot(t.at.x - fairAt.x, t.at.z - fairAt.z)).toBeGreaterThanOrEqual(FAIR_RADIUS + LANDMARK_PLAZA_R + 10.0);

    const r = findLandmarkRingSite(island, t.at, [fairAt]);
    expect(r.ok).toBe(true);
    expect(Math.hypot(r.at.x, r.at.z)).toBeGreaterThanOrEqual(74.0);
    expect(Math.hypot(r.at.x - t.at.x, r.at.z - t.at.z)).toBeGreaterThanOrEqual(LANDMARK_PLAZA_R + LANDMARK_RING_R + 46.0);
    expect(Math.hypot(r.at.x - fairAt.x, r.at.z - fairAt.z)).toBeGreaterThanOrEqual(FAIR_RADIUS + LANDMARK_RING_R + 8.0);
  });

  it("solves all 5 sites sequentially on real territories without overlap and keeps SwapHall identical from Tier 0 to Tier 5", () => {
    for (const addr of [ILLINOIS_QING, RATKING_QING, SUNFLOWER_QING]) {
      const q = registry.get(addr)!;
      const hf = JuliaHeightfield.forTerritory(q, 129);
      const dev = registry.getDevelopment(addr);

      const sites = solveTerritorySites(hf, dev, q.name);
      const sitesTier0 = solveTerritorySites(hf, makeDev(0, 0n), q.name);
      const sitesTier5 = solveTerritorySites(hf, makeDev(5, 2_000_000_000n), q.name);

      // AGENTS.md §3.8: SwapHall MUST be bit-identical across Tier 0 and Tier 5
      expect(sitesTier0.swapHall.x).toBe(sitesTier5.swapHall.x);
      expect(sitesTier0.swapHall.z).toBe(sitesTier5.swapHall.z);
      expect(sitesTier0.swapHall.terraceY).toBe(sitesTier5.swapHall.terraceY);
      expect(sitesTier0.landmark.x).toBe(sitesTier5.landmark.x);
      expect(sitesTier0.landmark.z).toBe(sitesTier5.landmark.z);
      expect(sitesTier0.ring.x).toBe(sitesTier5.ring.x);
      expect(sitesTier0.ring.z).toBe(sitesTier5.ring.z);

      // Landmark & Ring built only on Tier >= 2
      expect(sitesTier0.landmark.built).toBe(false);
      expect(sitesTier0.ring.built).toBe(false);
      expect(sitesTier0.builtTerraces).toHaveLength(3); // Fair, Garage, SwapHall
      expect(sitesTier5.landmark.built).toBe(true);
      expect(sitesTier5.ring.built).toBe(true);
      expect(sitesTier5.builtTerraces).toHaveLength(5);

      // Pairwise non-overlap guarantees across all 5 outer sites
      const all5 = [sites.fair, sites.garage, sites.landmark, sites.ring, sites.swapHall];
      for (let i = 0; i < all5.length; i++) {
        const a = all5[i]!;
        expect(Math.max(Math.abs(a.x), Math.abs(a.z)) + a.radius).toBeLessThanOrEqual(BORDER_KEEP_M + 1e-6);
        for (let j = i + 1; j < all5.length; j++) {
          const b = all5[j]!;
          const d = Math.hypot(a.x - b.x, a.z - b.z);
          expect(d).toBeGreaterThanOrEqual(a.radius + b.radius);
        }
      }

      // Specific clearances from territory_v2.gd
      expect(Math.hypot(sites.garage.x - sites.fair.x, sites.garage.z - sites.fair.z))
        .toBeGreaterThanOrEqual(FAIR_RADIUS + 10.0 + GARAGE_RADIUS - 1e-6);
      expect(Math.hypot(sites.swapHall.x - sites.landmark.x, sites.swapHall.z - sites.landmark.z))
        .toBeGreaterThanOrEqual(LANDMARK_PLAZA_R + SWAP_HALL_RADIUS + 8.0 - 1e-6);
    }
  });

  it("enforces exact terrace elevation (coreHeight + site.top + 0.12) in ground query & LocalPlayerSim C_STATE", () => {
    const rk = registry.get(RATKING_QING)!;
    const hf = JuliaHeightfield.forTerritory(rk, 129);
    const dev = registry.getDevelopment(RATKING_QING);
    const sites = solveTerritorySites(hf, dev, rk.name);
    const wildSites = solveTerritorySites(hf, makeDev(0, 0n), rk.name);

    // Inside every built site footprint: exact coreHeight + site.top + 0.12
    for (const tr of sites.builtTerraces) {
      const expectedY = hf.coreHeight + tr.siteTop + TERRACE_LIFT_M;
      expect(tr.terraceY).toBeCloseTo(expectedY, 6);
      expect(territoryGroundHeightAt(tr.x, tr.z, hf, sites)).toBeCloseTo(expectedY, 6);
      expect(territoryGroundHeightAt(tr.x + tr.radius * 0.6, tr.z, hf, sites)).toBeCloseTo(expectedY, 6);
    }

    // Outside all built terraces (e.g. Core arrival (0, 16)): exact raw heightfield
    expect(territoryGroundHeightAt(0, 16, hf, sites)).toBeCloseTo(hf.heightAt(0, 16), 6);

    // On Tier 0 Wild: Landmark terrace is NOT built, so ground stays at raw heightfield
    expect(territoryGroundHeightAt(wildSites.landmark.x, wildSites.landmark.z, hf, wildSites))
      .toBeCloseTo(hf.heightAt(wildSites.landmark.x, wildSites.landmark.z), 6);

    // LocalPlayerSim spawned on Fair terrace reports exact terrace y in C_STATE
    const groundQuery = createTerritoryGroundQuery(hf, sites);
    const sim = new LocalPlayerSim();
    sim.spawnAt(sites.fair.x, sites.fair.z + 12, groundQuery);
    const wire = sim.toWireState();
    expect(wire.pos.y).toBeCloseTo(hf.coreHeight + sites.fair.siteTop + TERRACE_LIFT_M, 6);
  });
});
