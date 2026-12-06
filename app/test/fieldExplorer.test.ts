import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { encodeAbiParameters } from "viem";
import {
  ILLINOIS_QING,
  RATKING_QING,
  SUNFLOWER_QING,
  TerritoryRegistry,
  parseNewQingLog,
  projectComplimentWords,
  type DevelopmentSnapshotFile,
  type PlayersSnapshotFile,
  type TerritoriesSnapshotFile,
  type TerritoryRecord,
} from "@/world/registry";

const dataDir = resolve(__dirname, "../public/data");
const territoriesJson = JSON.parse(
  readFileSync(resolve(dataDir, "territories.json"), "utf8"),
) as TerritoriesSnapshotFile;
const devJson = JSON.parse(
  readFileSync(resolve(dataDir, "development.json"), "utf8"),
) as DevelopmentSnapshotFile;
const playersJson = JSON.parse(
  readFileSync(resolve(dataDir, "players.json"), "utf8"),
) as PlayersSnapshotFile;

describe("942-QING Field Explorer & MAP.NewQing sync (registry.ts)", () => {
  const registry = new TerritoryRegistry(territoriesJson, devJson, playersJson);

  it("filters 942 QINGs accurately by tier, open entry, fair rides, live rooms & smart text search", () => {
    expect(registry.count).toBeGreaterThanOrEqual(942);

    const allRows = registry.query();
    expect(allRows).toHaveLength(registry.count);
    // Default development sort puts RatKing Capital (Tier 5) at #1
    expect(allRows[0]?.record.address).toBe(RATKING_QING);
    expect(allRows[0]?.development.tier).toBe(5);

    const cityPlus = registry.query({ tierFilter: "city_plus" });
    expect(cityPlus.length).toBeGreaterThan(0);
    expect(cityPlus.every((r) => r.development.tier >= 4)).toBe(true);

    const wildOnly = registry.query({ tierFilter: "wild" });
    expect(wildOnly.length).toBeGreaterThan(500);
    expect(wildOnly.every((r) => r.development.tier === 0)).toBe(true);

    const fairOnly = registry.query({ onlyWithFair: true });
    expect(fairOnly.length).toBeGreaterThan(0);
    expect(fairOnly.every((r) => r.development.tier >= 2)).toBe(true);

    const openOnly = registry.query({ onlyOpenEntry: true });
    expect(openOnly.every((r) => !r.hasCover)).toBe(true);

    // Exact founding index `#1` and hex address prefix search
    const firstFounded = registry.query({ text: "#1" });
    expect(firstFounded).toHaveLength(1);
    expect(firstFounded[0]?.index).toBe(1);

    const hexHit = registry.query({ text: ILLINOIS_QING.slice(0, 10) });
    expect(hexHit).toHaveLength(1);
    expect(hexHit[0]?.record.address).toBe(ILLINOIS_QING);

    // Live rooms filter + live sort
    const liveCounts = new Map<string, number>([
      [SUNFLOWER_QING, 5],
      [ILLINOIS_QING, 2],
    ]);
    const liveRows = registry.query({ onlyLive: true, sortBy: "live", liveCountByQing: liveCounts });
    expect(liveRows).toHaveLength(2);
    expect(liveRows[0]?.record.address).toBe(SUNFLOWER_QING);
    expect(liveRows[0]?.livePlayers).toBe(5);
    expect(liveRows[1]?.record.address).toBe(ILLINOIS_QING);

    // Sort by newest founding block & alphabetical name
    const newestFirst = registry.query({ sortBy: "block_desc", limit: 10 });
    for (let i = 1; i < newestFirst.length; i++) {
      expect(newestFirst[i - 1]!.record.block).toBeGreaterThanOrEqual(newestFirst[i]!.record.block);
    }

    const byName = registry.query({ sortBy: "name", limit: 15 });
    for (let i = 1; i < byName.length; i++) {
      expect(
        byName[i - 1]!.record.name.localeCompare(byName[i]!.record.name, undefined, {
          sensitivity: "base",
        }),
      ).toBeLessThanOrEqual(0);
    }
  });

  it("decodes MAP.NewQing logs, projects HECKE.Compliment words & merges new QINGs immutably", () => {
    const newAddr = "0x1234567890abcdef1234567890abcdef12345678";
    const assetAddr = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd";
    const waat = 98765432101234567890n;
    const encoded = encodeAbiParameters(
      [{ type: "address" }, { type: "address" }, { type: "uint256" }],
      [newAddr, assetAddr, waat],
    );

    const parsed = parseNewQingLog({
      data: encoded,
      blockNumber: "0x1b00000",
    });
    expect(parsed).toEqual({
      address: newAddr,
      asset: assetAddr,
      waat: waat.toString(10),
      block: 0x1b00000,
    });

    // Coords projection parity: 180_000_000 lon -> 0.0 deg, 90_000_000 lat -> 0.0 deg
    const zeroProj = projectComplimentWords(
      (180_000_000n).toString(16).padStart(64, "0"),
      (90_000_000n).toString(16).padStart(64, "0"),
    );
    expect(zeroProj.lon).toBeCloseTo(0.0, 6);
    expect(zeroProj.lat).toBeCloseTo(0.0, 6);

    // Immutable merge keeps original snapshot untouched and marks new record as live discovered
    const newRec: TerritoryRecord = {
      address: newAddr,
      asset: assetAddr,
      block: registry.snapshotBlock + 500,
      bouncer_divisor: "100",
      cover_charge: "0",
      creator: "",
      entropy: "555555555555555",
      gwat: false,
      lat: zeroProj.lat,
      lat_word: (90_000_000n).toString(16).padStart(64, "0"),
      lon: zeroProj.lon,
      lon_word: (180_000_000n).toString(16).padStart(64, "0"),
      name: "Frontier Test QING",
      symbol: "qFT",
      waat: waat.toString(10),
    };

    const merged = registry.withMergedTerritories([newRec], registry.snapshotBlock + 1000);
    expect(registry.has(newAddr)).toBe(false);
    expect(merged.has(newAddr)).toBe(true);
    expect(merged.count).toBe(registry.count + 1);
    expect(merged.liveAddedCount).toBe(1);
    expect(merged.cursorBlock).toBe(registry.snapshotBlock + 1000);

    const hit = merged.query({ text: "Frontier Test" });
    expect(hit).toHaveLength(1);
    expect(hit[0]?.isLiveDiscovered).toBe(true);
  });
});
