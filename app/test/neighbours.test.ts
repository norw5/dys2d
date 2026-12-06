import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { HALF_M, SIZE_M } from "@/world/heightfield";
import {
  ILLINOIS_QING,
  RATKING_QING,
  TerritoryRegistry,
  type TerritoryRecord,
  type TerritoriesSnapshotFile,
} from "@/world/registry";
import {
  BORDER_SIDES,
  borderArrival,
  borderOffset,
  clearNeighbourCoordsCache,
  findNeighbours,
  formatSignedBigIntShort,
  nearestBorder,
  parseSignedInt256Word,
  relateTerritories,
  toSignedInt256Word,
} from "@/world/neighbours";

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(here, "../public/data");

const registry = new TerritoryRegistry(
  JSON.parse(fs.readFileSync(path.join(dataDir, "territories.json"), "utf8")) as TerritoriesSnapshotFile,
);

// ~2^238: coordinates are this large on-chain; floats would lose low digits
const BIG = 0x3fffffffffffffffffffffffffffffffffffffffffffffffffffffffff01n;

function makeRec(
  address: string,
  dlat: bigint,
  dlon: bigint,
  latBase: bigint = BIG,
  lonBase: bigint = -BIG,
): TerritoryRecord {
  return {
    address,
    asset: "0x0000000000000000000000000000000000000000",
    block: 1,
    bouncer_divisor: "0",
    cover_charge: "0",
    creator: "0x0000000000000000000000000000000000000000",
    entropy: "1",
    gwat: false,
    lat: 0,
    lat_word: toSignedInt256Word(latBase + dlat),
    lon: 0,
    lon_word: toSignedInt256Word(lonBase + dlon),
    name: address,
    symbol: "T",
    waat: "1",
  };
}

describe("256-Bit Signed Chebyshev Border Neighbours (neighbours.gd parity)", () => {
  it("parses and round-trips signed 256-bit two's-complement words exactly", () => {
    for (const v of [0n, 1n, -1n, 900n, -900n, BIG, -BIG, (1n << 255n) - 1n, -(1n << 255n)]) {
      const word = toSignedInt256Word(v);
      expect(word.length).toBe(64);
      expect(parseSignedInt256Word(word)).toBe(v);
    }
    expect(parseSignedInt256Word("")).toBeNull();
    expect(parseSignedInt256Word("0x1234")).toBeNull();
  });

  it("matches exact Chebyshev quarter cones, tie-breaks, and edge-of-map absence", () => {
    const me = makeRec("0x00000000000000000000000000000000000000c0", 0n, 0n);
    const all: TerritoryRecord[] = [
      me,
      makeRec("0x00000000000000000000000000000000000000a1", 100n, 10n), // north, far
      makeRec("0x00000000000000000000000000000000000000a2", 50n, -50n), // north (tie on |Δ| -> N/S), nearer
      makeRec("0x00000000000000000000000000000000000000a3", -900n, 3n), // south
      makeRec("0x00000000000000000000000000000000000000a4", 3n, 7n), // east
      makeRec("0x00000000000000000000000000000000000000a5", -2n, 7n), // east, same along, smaller perp -> wins
      makeRec("0x00000000000000000000000000000000000000a6", 0n, 0n), // same cell -> ignored
      { ...me, address: "0x00000000000000000000000000000000000000a7", lat_word: "", lon_word: "" },
    ];

    clearNeighbourCoordsCache();
    const n = findNeighbours(me, all, false);
    expect(n.n?.address).toBe("0x00000000000000000000000000000000000000a2");
    expect(n.s?.address).toBe("0x00000000000000000000000000000000000000a3");
    expect(n.e?.address).toBe("0x00000000000000000000000000000000000000a5");
    expect(n.w).toBeUndefined(); // true map edge
    expect(formatSignedBigIntShort(n.s!.dlat)).toBe("\u2212900");
    expect(n.e?.perp).toBe(2n);
  });

  it("distinguishes 1-unit differences at ~2^239 without float precision loss", () => {
    const me = makeRec("0x00000000000000000000000000000000000000c0", 0n, 0n, -BIG, BIG);
    const far = makeRec("0x00000000000000000000000000000000000000b2", 0n, 0n, BIG, BIG);
    const near = makeRec("0x00000000000000000000000000000000000000b1", -1n, 0n, BIG, BIG);

    const n = findNeighbours(me, [me, far, near], false);
    expect(n.n?.address).toBe("0x00000000000000000000000000000000000000b1");
  });

  it("resolves real 942-QING snapshot neighbours deterministically for RatKing & Illinois Coin", () => {
    for (const addr of [RATKING_QING, ILLINOIS_QING]) {
      const q = registry.get(addr)!;
      const n = findNeighbours(q, registry.all());
      const sides = BORDER_SIDES.filter((s) => n[s] !== undefined);
      expect(sides.length).toBeGreaterThanOrEqual(2);

      for (const side of sides) {
        const entry = n[side]!;
        expect(registry.has(entry.address)).toBe(true);
        expect(entry.address).not.toBe(addr);
        expect(relateTerritories(q, entry.territory)?.side).toBe(side);
      }

      expect(findNeighbours(q, registry.all())).toEqual(n);
    }
  });

  it("computes exact border geometry, ±356 m opposite-edge arrival, and inward wire yaw", () => {
    const bN = nearestBorder(10.0, -(HALF_M - 6.0));
    expect(bN.side).toBe("n");
    expect(bN.insideM).toBeCloseTo(6.0, 6);
    expect(nearestBorder(HALF_M - 3.0, 0.0).side).toBe("e");

    // Cross North -> land at neighbour's South edge (+356) facing North (wireYaw = π)
    const arrN = borderArrival("n", 10.0);
    expect(arrN.x).toBeCloseTo(10.0, 6);
    expect(arrN.z).toBeCloseTo(HALF_M - 6.0, 6);
    expect(arrN.entrySide).toBe("s");
    expect(Math.abs(arrN.wireYaw)).toBeCloseTo(Math.PI, 6);

    // Cross West -> land at neighbour's East edge (+356) facing West (wireYaw = -π/2)
    const arrW = borderArrival("w", -40.0);
    expect(arrW.x).toBeCloseTo(HALF_M - 6.0, 6);
    expect(arrW.z).toBeCloseTo(-40.0, 6);
    expect(arrW.entrySide).toBe("e");
    expect(arrW.wireYaw).toBeCloseTo(-Math.PI * 0.5, 6);

    // Clamped along edge
    const arrE = borderArrival("e", 999.0);
    expect(arrE.x).toBeCloseTo(-(HALF_M - 6.0), 6);
    expect(arrE.z).toBeCloseTo(HALF_M - 6.0, 6);
    expect(arrE.wireYaw).toBeCloseTo(Math.PI * 0.5, 6);

    expect(borderOffset("e")).toEqual({ x: SIZE_M, y: 0, z: 0 });
    expect(borderOffset("n")).toEqual({ x: 0, y: 0, z: -SIZE_M });
  });
});
