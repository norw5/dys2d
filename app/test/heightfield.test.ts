import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DeepField } from "@/world/deepField";
import {
  HALF_M,
  HEIGHTFIELD_VERSION,
  JuliaHeightfield,
  PLATEAU_M,
  SAMPLES,
  boundaryPoint,
  externalAngle,
  heightfieldCacheKey,
  probe,
  reliefParams,
  terrace,
} from "@/world/heightfield";
import { clearHeightfieldCache, loadTerritoryHeightfield } from "@/world/heightfieldCache";

const here = path.dirname(fileURLToPath(import.meta.url));
const territoriesPath = path.resolve(here, "../public/data/territories.json");

interface TerritoryEntry {
  address: string;
  entropy: string;
  name: string;
}

const territories = (
  JSON.parse(fs.readFileSync(territoriesPath, "utf8")) as { territories: TerritoryEntry[] }
).territories;

function getTerritory(address: string): TerritoryEntry {
  const lower = address.toLowerCase();
  const found = territories.find((t) => t.address.toLowerCase() === lower);
  if (!found) {
    throw new Error(`Territory not found: ${address}`);
  }
  return found;
}

const ILLINOIS = "0xd127839b83cbf537c29b7d268c135f745a0da2e8";
const RATKING = "0xe4169cf239e2fdc6e6e4a3a6fa0a703058ce400b";
const SUNFLOWR = "0x2b78b345880807ac9be28c1309ab55d6fa8796de";

// Exact pinned 64-bit FNV-1a fingerprint from dysnomia-game/tests/test_heightfield.gd:11
const GODOT_PINNED_ILLINOIS_33 = -5627870978467576679n;

function angleDifference(a: number, b: number): number {
  const tau = Math.PI * 2;
  let diff = ((a - b + Math.PI) % tau + tau) % tau - Math.PI;
  if (diff < -Math.PI) diff += tau;
  return diff;
}

describe("JuliaHeightfield v4 parity", () => {
  it("matches Godot's exact pinned fingerprint for Illinois Coin QING at n=33", () => {
    const q = getTerritory(ILLINOIS);
    const hfA = JuliaHeightfield.forTerritory(q, 33);
    const hfB = JuliaHeightfield.forTerritory(q, 33);

    expect(hfA.heights.length).toBe(33 * 33);
    expect(hfA.fingerprint()).toBe(hfB.fingerprint());
    expect(hfA.fingerprint()).toBe(GODOT_PINNED_ILLINOIS_33);
  });

  it("keeps the Core disc flat at coreHeight and sits on the plateau", () => {
    const q = getTerritory(ILLINOIS);
    const hf = JuliaHeightfield.forTerritory(q, 65);

    expect(Math.abs(hf.heightAt(0, 0) - hf.coreHeight)).toBeLessThan(1e-4);
    expect(Math.abs(hf.heightAt(10, -12) - hf.coreHeight)).toBeLessThan(1e-4);
    expect(hf.coreHeight).toBeGreaterThan(PLATEAU_M * 0.9);

    // At production 1 m spacing (725x725), every point well inside r <= 24 m is flat.
    const full = JuliaHeightfield.forTerritory(q, SAMPLES);
    expect(full.heights.length).toBe(SAMPLES * SAMPLES);
    expect(Math.abs(full.heightAt(0, 0) - full.coreHeight)).toBeLessThan(1e-5);
    expect(Math.abs(full.heightAt(-16, 15) - full.coreHeight)).toBeLessThan(1e-5);
    expect(Math.abs(full.heightAt(20, -10) - full.coreHeight)).toBeLessThan(1e-5);
    expect(Math.abs(full.heightAt(-HALF_M, 0))).toBeLessThan(1e-5);
    expect(Math.abs(full.heightAt(0, -HALF_M))).toBeLessThan(1e-5);
  });

  it("eases all four territory borders to 0 m and produces real bounded relief", () => {
    for (const addr of [ILLINOIS, RATKING, SUNFLOWR]) {
      const q = getTerritory(addr);
      const hf = JuliaHeightfield.forTerritory(q, 65);

      let lo = Number.POSITIVE_INFINITY;
      let hi = Number.NEGATIVE_INFINITY;
      for (let i = 0; i < hf.heights.length; i++) {
        const h = hf.heights[i]!;
        if (h < lo) lo = h;
        if (h > hi) hi = h;
      }

      expect(hi - hf.coreHeight, `${q.name} highlands`).toBeGreaterThanOrEqual(4.0);
      expect(hi, `${q.name} max bounded`).toBeLessThanOrEqual(PLATEAU_M + 40.0);
      expect(lo, `${q.name} canyons bounded`).toBeGreaterThanOrEqual(-12.0);
      expect(Math.abs(hf.coreHeight - PLATEAU_M), `${q.name} core on plateau`).toBeLessThanOrEqual(
        0.5,
      );

      // Every border sample at ±362 m must be 0 m
      for (let i = 0; i < hf.n; i++) {
        expect(Math.abs(hf.heights[i]!)).toBeLessThan(1e-6);
        expect(Math.abs(hf.heights[(hf.n - 1) * hf.n + i]!)).toBeLessThan(1e-6);
        expect(Math.abs(hf.heights[i * hf.n]!)).toBeLessThan(1e-6);
        expect(Math.abs(hf.heights[i * hf.n + hf.n - 1]!)).toBeLessThan(1e-6);
      }

      // Bilinear heightAt at ±HALF_M also sits near 0 m
      expect(Math.abs(hf.heightAt(-HALF_M, 0))).toBeLessThan(1e-3);
      expect(Math.abs(hf.heightAt(HALF_M, 0))).toBeLessThan(0.1);
      expect(Math.abs(hf.heightAt(0, -HALF_M))).toBeLessThan(1e-3);
    }
  });

  it("distinguishes Illinois Coin QING and RatKing QING deterministically", () => {
    const illinois = JuliaHeightfield.forTerritory(getTerritory(ILLINOIS), 65);
    const ratking = JuliaHeightfield.forTerritory(getTerritory(RATKING), 65);

    expect(illinois.fingerprint()).not.toBe(ratking.fingerprint());
    expect(ratking.coreHeight).toBeGreaterThan(PLATEAU_M * 0.9);
    expect(ratking.slopeStats().max).toBeGreaterThan(0);
  });

  it("matches reliefParams ranges, monotonic flat-tread terrace, and externalAngle far field", () => {
    for (let i = 0; i < territories.length; i += Math.max(1, Math.trunc(territories.length / 60))) {
      const q = territories[i]!;
      const rp = reliefParams(DeepField.forTerritory(q));
      expect(rp.relief).toBeGreaterThanOrEqual(10.0);
      expect(rp.relief).toBeLessThanOrEqual(27.0);
      expect(rp.terrace).toBeGreaterThanOrEqual(2.0);
      expect(rp.terrace).toBeLessThanOrEqual(3.5);
      expect(rp.crater).toBeGreaterThanOrEqual(0.08);
      expect(rp.crater).toBeLessThanOrEqual(0.2);
      expect(rp.rays).toBeGreaterThanOrEqual(3);
      expect(rp.canyon).toBeGreaterThanOrEqual(5.0);
      expect(rp.canyon).toBeLessThanOrEqual(10.0);
    }

    expect(Math.abs(terrace(2.2, 2.0) - 2.0)).toBeLessThan(1e-9);
    expect(Math.abs(terrace(3.2, 2.0) - 2.0)).toBeLessThan(1e-9);
    expect(Math.abs(terrace(4.0, 2.0) - 4.0)).toBeLessThan(1e-9);
    let prev = -1.0;
    for (let i = 0; i < 200; i++) {
      const h = terrace(i * 0.05, 2.5);
      expect(h).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = h;
    }

    const p = DeepField.forTerritory(getTerritory(ILLINOIS));
    for (let k = 0; k < 8; k++) {
      const a = -Math.PI + 0.3 + k * 0.75;
      const g = externalAngle(p, 40.0 * Math.cos(a), 40.0 * Math.sin(a), 3);
      expect(Math.abs(angleDifference(g, a))).toBeLessThan(0.01);
    }
  });

  it("straddles the Julia boundary with boundaryPoint", () => {
    for (const q of territories.slice(0, 20)) {
      const p = DeepField.forTerritory(q);
      const [bx, by] = boundaryPoint(p, 1.0);
      const insideA = probe(p, bx * 0.995, by * 0.995, 96).inside;
      const insideB = probe(p, bx * 1.005, by * 1.005, 96).inside;
      expect(insideA || !insideB, q.address).toBe(true);
    }
  });

  it("formats cache key and supports async loader + memory cache", async () => {
    expect(heightfieldCacheKey(ILLINOIS)).toBe(`v${HEIGHTFIELD_VERSION}_${ILLINOIS}_${SAMPLES}`);
    await clearHeightfieldCache();
    const q = getTerritory(ILLINOIS);
    const first = await loadTerritoryHeightfield(q, { samples: 33 });
    expect(first.fromCache).toBe("computed");
    expect(first.heightfield.fingerprint()).toBe(GODOT_PINNED_ILLINOIS_33);

    const second = await loadTerritoryHeightfield(q, { samples: 33 });
    expect(second.fromCache).toBe("memory");
    expect(second.heightfield.fingerprint()).toBe(GODOT_PINNED_ILLINOIS_33);
  });
});
