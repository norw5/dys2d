import type { Address, PublicClient } from "viem";
import { coerceBigInt } from "@/world/deepField";
import {
  Development,
  type TerritoryDevelopment,
  type TerritoryRecord,
} from "@/world/registry";
import { FORNAX_ADDRESS } from "./addresses";

/**
 * Live PulseChain Opportunities Radar (`dysnomia-game/scripts/state/opportunities.gd`).
 *
 * Scans territories in batched anonymous Multicall3 calls (`FORNAX.balanceOf(qing)`)
 * to compute exact live `Ω = ⌊Fornax(QING) / Entropy(QING)⌋` — the Hypobar every
 * `CHEON.Su(qing)` adds — and ranks territories by:
 *  - `hot`: highest live `Ω` (best Hypobar per Su right now)
 *  - `build`: fewest `Su` calls needed to level a territory up to its next Development Tier
 *
 * Strictly enforces Truth Contract (`AGENTS.md` §3.12): unread/failed batches
 * throw rather than returning fake zeros.
 */

const FORNAX_BAL_ABI = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "a", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

export interface OpportunityInputRow {
  readonly address: string;
  readonly name: string;
  readonly symbol: string;
  readonly entropy: bigint;
  readonly fornax: bigint;
  readonly currentHypobar: bigint;
  readonly tier: number;
  readonly tierName: string;
  readonly reactors: number;
}

export interface OpportunityEntry {
  readonly address: string;
  readonly name: string;
  readonly symbol: string;
  readonly fornax: bigint;
  readonly omega: bigint;
  readonly currentHypobar: bigint;
  readonly tier: number;
  readonly tierName: string;
  readonly nextTier: number | null;
  readonly nextTierName: string | null;
  /** Exact `⌈(nextThreshold - currentHypobar) / Ω⌉`, or null if already Capital (Tier 5). */
  readonly suToNextTier: bigint | null;
  readonly reactors: number;
}

export interface RankedOpportunities {
  /** Territories with `Ω ≥ 1`, sorted descending by `Ω`. */
  readonly hot: readonly OpportunityEntry[];
  /** Territories with `Ω ≥ 1` below Capital (Tier 5), sorted ascending by `suToNextTier`. */
  readonly build: readonly OpportunityEntry[];
}

export interface OpportunitiesRadarResult extends RankedOpportunities {
  readonly scannedCount: number;
  readonly failedReads: number;
  readonly blockNumber: bigint | null;
  readonly fetchedAt: number;
}

/** Exact integer ceiling division `⌈a / b⌉` for `b > 0n`. */
export function ceilDiv(a: bigint, b: bigint): bigint {
  if (a <= 0n || b <= 0n) return 0n;
  return (a + b - 1n) / b;
}

/** Exact number of `Su` calls needed to surpass `target` from `mine` at `omega`. */
export function suToPass(target: bigint, mine: bigint, omega: bigint): bigint {
  if (omega <= 0n || mine > target) return 0n;
  return ceilDiv(target - mine + 1n, omega);
}

/** Pure: filters `Ω ≥ 1` rows and computes `hot` (by Ω desc) & `build` (by Su to next tier asc). */
export function rankOpportunities(rows: readonly OpportunityInputRow[]): RankedOpportunities {
  const hot: OpportunityEntry[] = [];
  const build: OpportunityEntry[] = [];

  for (const r of rows) {
    if (r.entropy <= 0n || r.fornax <= 0n) continue;
    const omega = r.fornax / r.entropy;
    if (omega <= 0n) continue;

    const nextThresholdStr = Development.nextThreshold(r.tier);
    let nextTier: number | null = null;
    let nextTierName: string | null = null;
    let suToNextTier: bigint | null = null;

    if (nextThresholdStr !== "") {
      const nextThreshold = BigInt(nextThresholdStr);
      nextTier = r.tier + 1;
      nextTierName = Development.tierDef(nextTier).name;
      const need = nextThreshold > r.currentHypobar ? nextThreshold - r.currentHypobar : 0n;
      suToNextTier = ceilDiv(need, omega);
    }

    const entry: OpportunityEntry = {
      address: r.address,
      name: r.name,
      symbol: r.symbol,
      fornax: r.fornax,
      omega,
      currentHypobar: r.currentHypobar,
      tier: r.tier,
      tierName: r.tierName,
      nextTier,
      nextTierName,
      suToNextTier,
      reactors: r.reactors,
    };

    hot.push(entry);
    if (suToNextTier !== null) {
      build.push(entry);
    }
  }

  hot.sort((a, b) => {
    if (b.omega !== a.omega) return b.omega > a.omega ? 1 : -1;
    return a.name.localeCompare(b.name);
  });

  build.sort((a, b) => {
    const sa = a.suToNextTier ?? 10n ** 30n;
    const sb = b.suToNextTier ?? 10n ** 30n;
    if (sa !== sb) return sa < sb ? -1 : 1;
    return b.omega > a.omega ? 1 : b.omega < a.omega ? -1 : 0;
  });

  return { hot, build };
}

type MulticallResult<T> = { status: "success"; result: T } | { status: "failure"; error: Error };

/**
 * Scans all supplied territories in chunked parallel Multicall3 calls
 * (`FORNAX.balanceOf(qing)`) to compute live `Ω` across the entire Deep Field.
 */
export async function loadOpportunitiesRadar(params: {
  readonly client: PublicClient;
  readonly territories: readonly TerritoryRecord[];
  readonly getDevelopment: (address: string) => TerritoryDevelopment;
  readonly chunkSize?: number;
  readonly onProgress?: (scanned: number, total: number) => void;
}): Promise<OpportunitiesRadarResult> {
  const { client, territories, getDevelopment, onProgress } = params;
  const chunkSize = Math.max(25, Math.min(250, params.chunkSize ?? 190));

  const chunks: Array<readonly TerritoryRecord[]> = [];
  for (let i = 0; i < territories.length; i += chunkSize) {
    chunks.push(territories.slice(i, i + chunkSize));
  }

  let scanned = 0;
  let failedReads = 0;
  const inputRows: OpportunityInputRow[] = [];

  const settledChunks = await Promise.all(
    chunks.map(async (chunk) => {
      const rs = (await client.multicall({
        allowFailure: true,
        contracts: chunk.map((t) => ({
          address: FORNAX_ADDRESS,
          abi: FORNAX_BAL_ABI,
          functionName: "balanceOf" as const,
          args: [t.address.toLowerCase() as Address] as const,
        })),
      })) as MulticallResult<bigint>[];

      scanned += chunk.length;
      onProgress?.(scanned, territories.length);
      return { chunk, rs };
    }),
  );

  let totalSuccess = 0;
  for (const { chunk, rs } of settledChunks) {
    for (let i = 0; i < chunk.length; i++) {
      const t = chunk[i]!;
      const r = rs[i];
      if (!r || r.status === "failure") {
        failedReads += 1;
        continue;
      }
      totalSuccess += 1;
      const fornax = r.result ?? 0n;
      const entropy = coerceBigInt(t.entropy || "0");
      const dev = getDevelopment(t.address);
      inputRows.push({
        address: t.address,
        name: t.name,
        symbol: t.symbol,
        entropy,
        fornax,
        currentHypobar: dev.hypo,
        tier: dev.tier,
        tierName: dev.tierName,
        reactors: dev.reactors,
      });
    }
  }

  if (territories.length > 0 && totalSuccess === 0) {
    throw new Error("Opportunities Multicall3 failed — PulseChain RPC returned no Fornax reads.");
  }

  const ranked = rankOpportunities(inputRows);
  const blockNumber = await client.getBlockNumber().catch(() => null);
  return {
    ...ranked,
    scannedCount: totalSuccess,
    failedReads,
    blockNumber,
    fetchedAt: Date.now(),
  };
}
