/**
 * Territory Registry, Development Tier math & snapshot loader — pure TypeScript
 * port of `dysnomia-game/scripts/data/territory_registry.gd`,
 * `scripts/state/development.gd`, and `scripts/state/development_snapshot.gd`.
 *
 * Projection-agnostic & DOM-free (loads JSON cleanly in browsers via `fetch` or
 * directly from parsed objects in Vitest / headless tools).
 */

import { decodeAbiParameters, type Address, type Hex } from "viem";
import { DeepField, coerceBigInt } from "./deepField";
import { clamp } from "./heightfield";
import { getPulseChainReadClient } from "./lauNames";

// --- Canonical Featured Territory Addresses & MAP/HECKE Constants ------------

export const MAP_CONTRACT_ADDRESS = "0xd3a7a95012edd46ea115c693b74c5e524b3dda75" as const;
export const HECKE_CONTRACT_ADDRESS = "0x29a924d9b0233026b9844f2afeb202f1791d7593" as const;
export const TOPIC_NEW_QING =
  "0x692bc76be0a4b0d71d90e36ee97b1f3c4141095ea3c22b01b9f620da2e4b5e2e" as const;

const LIVE_QINGS_STORAGE_KEY = "dys2d:live_qings_v1";

export const ILLINOIS_QING = "0xd127839b83cbf537c29b7d268c135f745a0da2e8";
export const RATKING_QING = "0xe4169cf239e2fdc6e6e4a3a6fa0a703058ce400b";
export const SUNFLOWER_QING = "0x2b78b345880807ac9be28c1309ab55d6fa8796de";
export const ZURICH_QING = "0xb0ba7d36b7f0505879179ece7401f24eb653c6e1";

export const FEATURED_TERRITORIES: readonly string[] = [
  ILLINOIS_QING,
  RATKING_QING,
  SUNFLOWER_QING,
  ZURICH_QING,
];

// --- Raw JSON & Resolved Record Types ----------------------------------------

export interface TerritoryRecord {
  readonly address: string;
  readonly asset: string;
  readonly block: number;
  readonly bouncer_divisor: string;
  readonly cover_charge: string;
  readonly creator: string;
  readonly entropy: string;
  readonly gwat: boolean;
  readonly lat: number;
  readonly lat_word: string;
  readonly lon: number;
  readonly lon_word: string;
  readonly name: string;
  readonly symbol: string;
  readonly waat: string;
}

export interface TerritoriesSnapshotFile {
  readonly count: number;
  readonly snapshot_block: number;
  readonly source: string;
  readonly territories: readonly TerritoryRecord[];
}

export interface DevelopmentRawEntry {
  readonly epi: string;
  readonly hypo: string;
  readonly name?: string;
  readonly reactors: number;
}

export interface DevelopmentSnapshotFile {
  readonly block: number;
  readonly players: number;
  readonly source: string;
  readonly territories: Readonly<Record<string, DevelopmentRawEntry>>;
}

export interface PlayerRegistryEntry {
  readonly yue: string;
  readonly wallet: string;
  readonly last: number;
}

export interface PlayersSnapshotFile {
  readonly generatedAt: string;
  readonly block: number;
  readonly count: number;
  readonly players: readonly PlayerRegistryEntry[];
}

export interface DevelopmentTierDef {
  readonly tier: number;
  readonly name: string;
  readonly roman: string;
  readonly minLog: number;
  readonly what: string;
}

export interface TerritoryDevelopment {
  readonly tier: number;
  readonly tierName: string;
  readonly tierRoman: string;
  readonly energy: number;
  readonly hypo: bigint;
  readonly epi: bigint;
  readonly reactors: number;
  readonly block: number;
  readonly source: "snapshot" | "live" | "none";
}

// --- BigInt log10 & Development Math (exact port of development.gd) ----------

/**
 * Exact base-10 logarithm for arbitrary non-negative `bigint`, matching
 * `BigInt.log10` in `dysnomia-game`. Returns `-Infinity` for `<= 0n`.
 */
export function bigIntLog10(n: bigint): number {
  if (n <= 0n) {
    return Number.NEGATIVE_INFINITY;
  }
  const dec = n.toString(10);
  const take = Math.min(15, dec.length);
  const lead = Number(dec.slice(0, take));
  return dec.length - take + Math.log10(lead);
}

export function formatDecimalGroup(value: string | bigint): string {
  const s = typeof value === "bigint" ? value.toString(10) : value.trim();
  if (!/^\d+$/.test(s)) {
    return s;
  }
  return s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export const DEVELOPMENT_TIERS: readonly DevelopmentTierDef[] = [
  { tier: 0, name: "Wild", roman: "0", minLog: Number.NEGATIVE_INFINITY, what: "no bars yet: bare regolith" },
  { tier: 1, name: "Outpost", roman: "I", minLog: 0.0, what: "a beacon on the Room" },
  { tier: 2, name: "Settlement", roman: "II", minLog: 4.0, what: "landing pads, lights, supplies" },
  { tier: 3, name: "Town", roman: "III", minLog: 6.0, what: "city lights along the Julia coast" },
  { tier: 4, name: "City", roman: "IV", minLog: 8.0, what: "an aurora; brighter streets" },
  { tier: 5, name: "Capital", roman: "V", minLog: 9.0, what: "a light spire from the Heart into the sky" },
];

export function tierOf(hypobarTotal: string | number | bigint): number {
  const n = coerceBigInt(hypobarTotal);
  if (n <= 0n) {
    return 0;
  }
  const lg = bigIntLog10(n);
  let t = 1;
  for (let i = 1; i < DEVELOPMENT_TIERS.length; i++) {
    if (lg >= DEVELOPMENT_TIERS[i]!.minLog) {
      t = i;
    }
  }
  return t;
}

export function tierDef(tier: number): DevelopmentTierDef {
  const idx = clamp(Math.trunc(tier), 0, DEVELOPMENT_TIERS.length - 1);
  return DEVELOPMENT_TIERS[idx]!;
}

export function tierName(tier: number): string {
  return tierDef(tier).name;
}

export function nextTierThreshold(tier: number): string {
  const next = DEVELOPMENT_TIERS[Math.trunc(tier) + 1];
  if (!next) {
    return "";
  }
  if (next.minLog <= 0.0) {
    return "1";
  }
  return `1${"0".repeat(Math.trunc(next.minLog))}`;
}

/** 0..1 energy from Epibar total (log scale: 10^2 → 0, 10^10 → 1). */
export function energyOf(epibarTotal: string | number | bigint): number {
  const n = coerceBigInt(epibarTotal);
  if (n <= 0n) {
    return 0.0;
  }
  return clamp((bigIntLog10(n) - 2.0) / 8.0, 0.0, 1.0);
}

export function describeTier(tier: number): string {
  const def = tierDef(tier);
  const nxt = nextTierThreshold(tier);
  return `${def.name}: ${def.what}${nxt !== "" ? `; next tier at ${formatDecimalGroup(nxt)} Hypobar` : ""}`;
}

export function isSunnyPubTerritory(address: string): boolean {
  return address.trim().toLowerCase() === SUNFLOWER_QING;
}

export const Development = {
  TIERS: DEVELOPMENT_TIERS,
  bigIntLog10,
  tierOf,
  tierDef,
  tierName,
  nextThreshold: nextTierThreshold,
  energyOf,
  describe: describeTier,
} as const;

export type FieldTierFilter = "all" | "city_plus" | "town" | "settlement" | "outpost" | "wild";
export type FieldSortMode = "development" | "live" | "block_desc" | "block_asc" | "name";

export interface FieldQueryOptions {
  readonly text?: string;
  readonly tierFilter?: FieldTierFilter;
  readonly onlyLive?: boolean;
  readonly onlyOpenEntry?: boolean;
  readonly onlyWithFair?: boolean;
  readonly sortBy?: FieldSortMode;
  readonly liveCountByQing?: ReadonlyMap<string, number>;
  readonly limit?: number;
}

export interface FieldExplorerRow {
  readonly index: number; // 1-based founding order (#1..#N)
  readonly record: TerritoryRecord;
  readonly development: TerritoryDevelopment;
  readonly hasCover: boolean;
  readonly livePlayers: number;
  readonly rarity: string;
  readonly isLiveDiscovered: boolean;
}

export interface ParsedNewQingLog {
  readonly address: string;
  readonly asset: string;
  readonly waat: string;
  readonly block: number;
}

export interface RawNewQingRpcLog {
  readonly data?: string;
  readonly blockNumber?: string | number | bigint;
  readonly transactionHash?: string;
}

export interface NewQingSyncResult {
  readonly ok: boolean;
  readonly registry: TerritoryRegistry;
  readonly headBlock: number;
  readonly syncedToBlock: number;
  readonly addedCount: number;
  readonly addedRecords: readonly TerritoryRecord[];
  readonly error: string;
}

/** Exact port of `FieldIndex.match_score` (`scripts/field/field_index.gd:74`). */
export function matchTerritoryScore(
  rec: TerritoryRecord,
  foundingIndex1Based: number,
  rawQuery: string,
): number {
  const t = rawQuery.trim().toLowerCase();
  if (t === "") return 1;
  if (t.startsWith("#") && /^\d+$/.test(t.slice(1))) {
    return Number.parseInt(t.slice(1), 10) === foundingIndex1Based ? 100 : 0;
  }
  if (t.startsWith("0x")) {
    return rec.address.startsWith(t) ? 90 : 0;
  }
  const nm = rec.name.toLowerCase();
  const sy = rec.symbol.toLowerCase();
  const bare = nm.endsWith(" qing") ? nm.slice(0, -5) : nm;
  const syBare = sy.startsWith("q") ? sy.slice(1) : sy;
  if (nm === t || sy === t || bare === t || syBare === t) return 80;
  if (nm.startsWith(t) || sy.startsWith(t) || syBare.startsWith(t)) return 60;
  for (const w of nm.split(/\s+/)) {
    if (w !== "" && w.startsWith(t)) return 45;
  }
  if (nm.includes(t) || sy.includes(t)) return 30;
  return 0;
}

/**
 * Exact port of `Coords.project` (`scripts/chain/coords.gd:17`):
 * projects raw unsigned 256-bit `HECKE.Compliment` hex words to display `(lat, lon)` degrees.
 */
export function projectComplimentWords(
  lonWordHex: string,
  latWordHex: string,
): { readonly lat: number; readonly lon: number } {
  const cleanLon = lonWordHex.trim().replace(/^0x/i, "") || "0";
  const cleanLat = latWordHex.trim().replace(/^0x/i, "") || "0";
  const lonVal = Number(BigInt(`0x${cleanLon}`) % 360_000_000n) / 1e6 - 180.0;
  const latVal = Number(BigInt(`0x${cleanLat}`) % 180_000_000n) / 1e6 - 90.0;
  return { lat: latVal, lon: lonVal };
}

const NEW_QING_DATA_ABI = [
  { type: "address" },
  { type: "address" },
  { type: "uint256" },
] as const;

/** Decodes `MAP.NewQing(address QING, address Integrative, uint256 Waat)` raw log data. */
export function parseNewQingLog(log: RawNewQingRpcLog): ParsedNewQingLog | null {
  const data = (log.data ?? "").trim();
  if (!data.startsWith("0x") || data.length < 2 + 192) return null;
  try {
    const [qingAddr, assetAddr, waatBig] = decodeAbiParameters(NEW_QING_DATA_ABI, data as Hex);
    const addr = String(qingAddr).trim().toLowerCase();
    const asset = String(assetAddr).trim().toLowerCase();
    if (addr.length !== 42) return null;
    let block = 0;
    if (typeof log.blockNumber === "number") {
      block = Math.trunc(log.blockNumber);
    } else if (typeof log.blockNumber === "bigint") {
      block = Number(log.blockNumber);
    } else if (typeof log.blockNumber === "string") {
      const s = log.blockNumber.trim();
      block = s.startsWith("0x") ? Number.parseInt(s.slice(2), 16) || 0 : Number.parseInt(s, 10) || 0;
    }
    return {
      address: addr,
      asset,
      waat: waatBig.toString(10),
      block,
    };
  } catch {
    return null;
  }
}

// --- Registry Class ----------------------------------------------------------

export class TerritoryRegistry {
  readonly snapshotBlock: number;
  readonly cursorBlock: number;
  readonly devSnapshotBlock: number;
  readonly playersSnapshotBlock: number;
  readonly players: readonly PlayerRegistryEntry[];
  readonly liveAddedCount: number;
  private readonly list: readonly TerritoryRecord[];
  private readonly byAddress: ReadonlyMap<string, TerritoryRecord>;
  private readonly devByAddress: ReadonlyMap<string, TerritoryDevelopment>;
  private readonly liveAddresses: ReadonlySet<string>;
  private readonly rarityByAddress = new Map<string, string>();
  private readonly rawTerritoriesFile: TerritoriesSnapshotFile;
  private readonly rawDevFile: DevelopmentSnapshotFile | null;
  private readonly rawPlayersFile: PlayersSnapshotFile | null;

  constructor(
    territoriesFile: TerritoriesSnapshotFile,
    devFile?: DevelopmentSnapshotFile | null,
    playersFile?: PlayersSnapshotFile | null,
    opts?: {
      readonly cursorBlock?: number;
      readonly extraTerritories?: readonly TerritoryRecord[];
    },
  ) {
    this.rawTerritoriesFile = territoriesFile;
    this.rawDevFile = devFile ?? null;
    this.rawPlayersFile = playersFile ?? null;
    this.snapshotBlock = Math.trunc(territoriesFile.snapshot_block ?? 0);
    this.cursorBlock = Math.max(this.snapshotBlock, Math.trunc(opts?.cursorBlock ?? 0));
    this.devSnapshotBlock = Math.trunc(devFile?.block ?? 0);
    this.playersSnapshotBlock = Math.trunc(playersFile?.block ?? 0);
    this.players = playersFile?.players ?? [];

    const map = new Map<string, TerritoryRecord>();
    const items: TerritoryRecord[] = [];
    for (const raw of territoriesFile.territories) {
      const addr = raw.address.trim().toLowerCase();
      if (addr.length !== 42) continue;
      if (map.has(addr)) continue;
      const rec: TerritoryRecord = { ...raw, address: addr };
      map.set(addr, rec);
      items.push(rec);
    }

    const liveSet = new Set<string>();
    if (opts?.extraTerritories) {
      for (const raw of opts.extraTerritories) {
        const addr = raw.address.trim().toLowerCase();
        if (addr.length !== 42 || map.has(addr)) continue;
        const rec: TerritoryRecord = { ...raw, address: addr };
        map.set(addr, rec);
        items.push(rec);
        liveSet.add(addr);
      }
    }

    items.sort((a, b) => a.block - b.block || (a.address < b.address ? -1 : a.address > b.address ? 1 : 0));
    this.list = items;
    this.byAddress = map;
    this.liveAddresses = liveSet;
    this.liveAddedCount = liveSet.size;

    const devMap = new Map<string, TerritoryDevelopment>();
    if (devFile?.territories) {
      for (const [rawAddr, entry] of Object.entries(devFile.territories)) {
        const addr = rawAddr.trim().toLowerCase();
        if (!/^\d+$/.test(entry.hypo) || !/^\d+$/.test(entry.epi ?? "0")) {
          continue;
        }
        const hypo = BigInt(entry.hypo);
        const epi = BigInt(entry.epi ?? "0");
        const t = tierOf(hypo);
        const def = tierDef(t);
        devMap.set(addr, {
          tier: t,
          tierName: def.name,
          tierRoman: def.roman,
          energy: energyOf(epi),
          hypo,
          epi,
          reactors: Math.max(0, Math.trunc(entry.reactors ?? 0)),
          block: this.devSnapshotBlock,
          source: "snapshot",
        });
      }
    }
    this.devByAddress = devMap;
  }

  /** Returns a new `TerritoryRegistry` with freshly synced `MAP.NewQing` records merged in. */
  withMergedTerritories(
    added: readonly TerritoryRecord[],
    syncedToBlock: number,
  ): TerritoryRegistry {
    const existingExtra: TerritoryRecord[] = [];
    for (const addr of this.liveAddresses) {
      const rec = this.byAddress.get(addr);
      if (rec) existingExtra.push(rec);
    }
    for (const rec of added) {
      const norm = rec.address.trim().toLowerCase();
      if (!this.byAddress.has(norm)) {
        existingExtra.push({ ...rec, address: norm });
      }
    }
    return new TerritoryRegistry(
      this.rawTerritoriesFile,
      this.rawDevFile,
      this.rawPlayersFile,
      {
        cursorBlock: Math.max(this.cursorBlock, syncedToBlock),
        extraTerritories: existingExtra,
      },
    );
  }

  private rarityOf(rec: TerritoryRecord): string {
    const cached = this.rarityByAddress.get(rec.address);
    if (cached !== undefined) return cached;
    const r = rec.entropy ? DeepField.tierOf(coerceBigInt(rec.entropy)) : "common";
    this.rarityByAddress.set(rec.address, r);
    return r;
  }

  get count(): number {
    return this.list.length;
  }

  all(): readonly TerritoryRecord[] {
    return this.list;
  }

  get(address: string): TerritoryRecord | undefined {
    return this.byAddress.get(address.trim().toLowerCase());
  }

  has(address: string): boolean {
    return this.byAddress.has(address.trim().toLowerCase());
  }

  /**
   * Returns the territory's measured development record (from snapshot or wild
   * default when no measured bars exist — never fabricates bars).
   */
  getDevelopment(address: string): TerritoryDevelopment {
    const found = this.devByAddress.get(address.trim().toLowerCase());
    if (found) {
      return found;
    }
    const wild = tierDef(0);
    return {
      tier: 0,
      tierName: wild.name,
      tierRoman: wild.roman,
      energy: 0,
      hypo: 0n,
      epi: 0n,
      reactors: 0,
      block: this.devSnapshotBlock,
      source: "none",
    };
  }

  /** Featured territories that exist in the snapshot, in curated display order. */
  featured(): TerritoryRecord[] {
    const out: TerritoryRecord[] = [];
    for (const addr of FEATURED_TERRITORIES) {
      const rec = this.get(addr);
      if (rec) out.push(rec);
    }
    return out;
  }

  /**
   * Full 942+ QING Field Explorer query with tier, open-entry, fair, and live-room
   * filters plus exact `FieldIndex` text relevance scoring and selectable sort order.
   */
  query(opts: FieldQueryOptions = {}): FieldExplorerRow[] {
    const text = (opts.text ?? "").trim();
    const tierFilter = opts.tierFilter ?? "all";
    const onlyLive = opts.onlyLive ?? false;
    const onlyOpenEntry = opts.onlyOpenEntry ?? false;
    const onlyWithFair = opts.onlyWithFair ?? false;
    const sortBy = opts.sortBy ?? "development";
    const liveMap = opts.liveCountByQing;

    const scored: Array<{ readonly score: number; readonly row: FieldExplorerRow }> = [];

    for (let i = 0; i < this.list.length; i++) {
      const rec = this.list[i]!;
      const foundingIndex = i + 1;
      const score = matchTerritoryScore(rec, foundingIndex, text);
      if (score <= 0) continue;

      const dev = this.getDevelopment(rec.address);
      if (tierFilter === "city_plus" && dev.tier < 4) continue;
      if (tierFilter === "town" && dev.tier !== 3) continue;
      if (tierFilter === "settlement" && dev.tier !== 2) continue;
      if (tierFilter === "outpost" && dev.tier !== 1) continue;
      if (tierFilter === "wild" && dev.tier !== 0) continue;

      const livePlayers = liveMap?.get(rec.address) ?? 0;
      if (onlyLive && livePlayers <= 0) continue;

      const hasCover = rec.cover_charge !== "" && rec.cover_charge !== "0";
      if (onlyOpenEntry && hasCover) continue;
      if (onlyWithFair && dev.tier < 2) continue;

      scored.push({
        score,
        row: {
          index: foundingIndex,
          record: rec,
          development: dev,
          hasCover,
          livePlayers,
          rarity: this.rarityOf(rec),
          isLiveDiscovered: this.liveAddresses.has(rec.address),
        },
      });
    }

    scored.sort((a, b) => {
      if (text !== "" && b.score !== a.score) return b.score - a.score;
      const ra = a.row;
      const rb = b.row;

      if (sortBy === "live") {
        if (rb.livePlayers !== ra.livePlayers) return rb.livePlayers - ra.livePlayers;
      } else if (sortBy === "block_desc") {
        if (rb.record.block !== ra.record.block) return rb.record.block - ra.record.block;
      } else if (sortBy === "block_asc") {
        if (ra.record.block !== rb.record.block) return ra.record.block - rb.record.block;
      } else if (sortBy === "name") {
        const cmp = ra.record.name.localeCompare(rb.record.name, undefined, { sensitivity: "base" });
        if (cmp !== 0) return cmp;
      }

      // Tie-break (and default `"development"` sort): Tier desc -> Hypo desc -> Reactors desc -> Founding block asc
      if (rb.development.tier !== ra.development.tier) {
        return rb.development.tier - ra.development.tier;
      }
      if (rb.development.hypo !== ra.development.hypo) {
        return rb.development.hypo > ra.development.hypo ? 1 : -1;
      }
      if (rb.development.reactors !== ra.development.reactors) {
        return rb.development.reactors - ra.development.reactors;
      }
      return ra.index - rb.index;
    });

    const lim = opts.limit && opts.limit > 0 ? opts.limit : scored.length;
    return scored.slice(0, lim).map((s) => s.row);
  }

  /** Case-insensitive search by name, symbol, or address prefix (sorted by dev tier desc, then founding order). */
  search(query: string, limit: number = 40): TerritoryRecord[] {
    return this.query({ text: query, sortBy: "development", limit: Math.max(1, limit) }).map(
      (r) => r.record,
    );
  }
}

// --- Local Cache & Read-Only `MAP.NewQing` Sync Catch-Up ---------------------

interface CachedLiveQingsPayload {
  readonly cursorBlock: number;
  readonly territories: readonly TerritoryRecord[];
}

function loadCachedLiveQings(): CachedLiveQingsPayload {
  if (typeof window === "undefined") {
    return { cursorBlock: 0, territories: [] };
  }
  try {
    const raw = window.localStorage.getItem(LIVE_QINGS_STORAGE_KEY);
    if (!raw) return { cursorBlock: 0, territories: [] };
    const parsed = JSON.parse(raw) as Partial<CachedLiveQingsPayload>;
    const list = Array.isArray(parsed.territories) ? parsed.territories : [];
    const cursorBlock = typeof parsed.cursorBlock === "number" ? Math.trunc(parsed.cursorBlock) : 0;
    return { cursorBlock, territories: list };
  } catch {
    return { cursorBlock: 0, territories: [] };
  }
}

function saveCachedLiveQings(cursorBlock: number, territories: readonly TerritoryRecord[]): void {
  if (typeof window === "undefined") return;
  try {
    const payload: CachedLiveQingsPayload = { cursorBlock, territories };
    window.localStorage.setItem(LIVE_QINGS_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota / privacy mode errors cleanly
  }
}

const QING_METADATA_ABI = [
  { type: "function", name: "name", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "Entropy", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "Asset", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "GWAT", stateMutability: "view", inputs: [], outputs: [{ type: "bool" }] },
  { type: "function", name: "CoverCharge", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "BouncerDivisor", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
] as const;

const HECKE_COMPLIMENT_ABI = [
  {
    type: "function",
    name: "Compliment",
    stateMutability: "view",
    inputs: [{ name: "Waat", type: "uint256" }],
    outputs: [{ type: "int256" }, { type: "int256" }],
  },
] as const;

function int256ToHexWord(v: bigint): string {
  const two256 = 1n << 256n;
  const unsigned = v < 0n ? two256 + v : v;
  return (unsigned & (two256 - 1n)).toString(16).padStart(64, "0");
}

/**
 * Optional read-only PulseChain `MAP.NewQing` catch-up scan from
 * `registry.cursorBlock + 1` to head, hydrating metadata + `HECKE.Compliment`
 * via Multicall3 so newly founded QINGs appear live (never fabricates entries).
 */
export async function syncNewQingsFromPulseChain(
  registry: TerritoryRegistry,
  opts: { readonly maxChunks?: number; readonly signal?: AbortSignal } = {},
): Promise<NewQingSyncResult> {
  const client = getPulseChainReadClient();
  let headBlock = -1;
  try {
    headBlock = Number(await client.getBlockNumber());
  } catch (err) {
    return {
      ok: false,
      registry,
      headBlock: -1,
      syncedToBlock: registry.cursorBlock,
      addedCount: 0,
      addedRecords: [],
      error: err instanceof Error ? err.message : "PulseChain RPC unavailable",
    };
  }

  if (headBlock <= registry.cursorBlock) {
    return {
      ok: true,
      registry,
      headBlock,
      syncedToBlock: registry.cursorBlock,
      addedCount: 0,
      addedRecords: [],
      error: "",
    };
  }

  const maxChunks = opts.maxChunks ?? 12;
  let from = registry.cursorBlock + 1;
  let windowSize = 400_000;
  let chunks = 0;
  let scannedTo = registry.cursorBlock;
  const freshParsed: ParsedNewQingLog[] = [];
  const seenAddr = new Set<string>();
  let scanError = "";

  while (from <= headBlock && chunks < maxChunks) {
    if (opts.signal?.aborted) break;
    const to = Math.min(headBlock, from + windowSize - 1);
    try {
      const rawLogs = (await client.request({
        method: "eth_getLogs",
        params: [
          {
            address: MAP_CONTRACT_ADDRESS,
            topics: [TOPIC_NEW_QING],
            fromBlock: `0x${from.toString(16)}`,
            toBlock: `0x${to.toString(16)}`,
          },
        ],
      })) as RawNewQingRpcLog[];

      if (Array.isArray(rawLogs)) {
        for (const raw of rawLogs) {
          const parsed = parseNewQingLog(raw);
          if (parsed && !registry.has(parsed.address) && !seenAddr.has(parsed.address)) {
            seenAddr.add(parsed.address);
            freshParsed.push(parsed);
          }
        }
      }
      scannedTo = to;
      from = to + 1;
      chunks += 1;
    } catch (err) {
      if (windowSize > 25_000) {
        windowSize = Math.max(25_000, Math.floor(windowSize / 2));
        continue;
      }
      scanError = err instanceof Error ? err.message : "MAP.NewQing log scan interrupted";
      break;
    }
  }

  const hydrated: TerritoryRecord[] = [];
  if (freshParsed.length > 0) {
    const batch = freshParsed.slice(0, 24);
    try {
      const metaCalls = batch.flatMap((p) => [
        { address: p.address as Address, abi: QING_METADATA_ABI, functionName: "name" as const },
        { address: p.address as Address, abi: QING_METADATA_ABI, functionName: "symbol" as const },
        { address: p.address as Address, abi: QING_METADATA_ABI, functionName: "Entropy" as const },
        { address: p.address as Address, abi: QING_METADATA_ABI, functionName: "Asset" as const },
        { address: p.address as Address, abi: QING_METADATA_ABI, functionName: "GWAT" as const },
        { address: p.address as Address, abi: QING_METADATA_ABI, functionName: "CoverCharge" as const },
        { address: p.address as Address, abi: QING_METADATA_ABI, functionName: "BouncerDivisor" as const },
        {
          address: HECKE_CONTRACT_ADDRESS as Address,
          abi: HECKE_COMPLIMENT_ABI,
          functionName: "Compliment" as const,
          args: [BigInt(p.waat)] as const,
        },
      ]);

      const results = await client.multicall({
        allowFailure: true,
        contracts: metaCalls,
      });

      for (let i = 0; i < batch.length; i++) {
        const p = batch[i]!;
        const o = i * 8;
        const rName = results[o];
        const rSym = results[o + 1];
        const rEnt = results[o + 2];
        const rAsset = results[o + 3];
        const rGwat = results[o + 4];
        const rCover = results[o + 5];
        const rBouncer = results[o + 6];
        const rComp = results[o + 7];

        const name =
          rName?.status === "success" && typeof rName.result === "string" && rName.result.trim() !== ""
            ? rName.result.trim()
            : `QING ${p.address.slice(0, 6)}…${p.address.slice(-4)}`;
        const symbol =
          rSym?.status === "success" && typeof rSym.result === "string" ? rSym.result.trim() : "";
        const entropy =
          rEnt?.status === "success" && typeof rEnt.result === "bigint"
            ? rEnt.result.toString(10)
            : "0";
        const asset =
          rAsset?.status === "success" && typeof rAsset.result === "string"
            ? rAsset.result.toLowerCase()
            : p.asset;
        const gwat = rGwat?.status === "success" ? Boolean(rGwat.result) : false;
        const coverCharge =
          rCover?.status === "success" && typeof rCover.result === "bigint"
            ? rCover.result.toString(10)
            : "";
        const bouncerDivisor =
          rBouncer?.status === "success" && typeof rBouncer.result === "bigint"
            ? rBouncer.result.toString(10)
            : "";

        let lonWord = "";
        let latWord = "";
        let lat = 0;
        let lon = 0;
        if (rComp?.status === "success" && Array.isArray(rComp.result) && rComp.result.length >= 2) {
          lonWord = int256ToHexWord(BigInt(rComp.result[0] as bigint));
          latWord = int256ToHexWord(BigInt(rComp.result[1] as bigint));
          const deg = projectComplimentWords(lonWord, latWord);
          lat = deg.lat;
          lon = deg.lon;
        }

        hydrated.push({
          address: p.address,
          asset,
          block: p.block,
          bouncer_divisor: bouncerDivisor,
          cover_charge: coverCharge,
          creator: "",
          entropy,
          gwat,
          lat,
          lat_word: latWord,
          lon,
          lon_word: lonWord,
          name,
          symbol,
          waat: p.waat,
        });
      }
    } catch (err) {
      scanError = err instanceof Error ? err.message : "Multicall metadata hydration failed";
    }
  }

  const nextRegistry = registry.withMergedTerritories(hydrated, scannedTo);
  if (hydrated.length > 0 || scannedTo > registry.cursorBlock) {
    const cached = loadCachedLiveQings();
    const mergedExtra = [...cached.territories];
    const seen = new Set(mergedExtra.map((t) => t.address.toLowerCase()));
    for (const h of hydrated) {
      if (!seen.has(h.address)) {
        mergedExtra.push(h);
        seen.add(h.address);
      }
    }
    saveCachedLiveQings(Math.max(cached.cursorBlock, scannedTo), mergedExtra);
  }

  return {
    ok: scanError === "",
    registry: nextRegistry,
    headBlock,
    syncedToBlock: nextRegistry.cursorBlock,
    addedCount: hydrated.length,
    addedRecords: hydrated,
    error: scanError,
  };
}

let cachedRegistryPromise: Promise<TerritoryRegistry> | null = null;

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

/**
 * Loads `/data/{territories,development,players}.json` once, merges any locally
 * cached live `MAP.NewQing` discoveries, and caches the `TerritoryRegistry`.
 */
export function loadTerritoryRegistry(basePath: string = "/data"): Promise<TerritoryRegistry> {
  if (cachedRegistryPromise !== null && basePath === "/data") {
    return cachedRegistryPromise;
  }
  const promise = Promise.all([
    fetchJson<TerritoriesSnapshotFile>(`${basePath}/territories.json`),
    fetchJson<DevelopmentSnapshotFile>(`${basePath}/development.json`).catch(() => null),
    fetchJson<PlayersSnapshotFile>(`${basePath}/players.json`).catch(() => null),
  ]).then(([territories, dev, players]) => {
    const liveCache = basePath === "/data" ? loadCachedLiveQings() : { cursorBlock: 0, territories: [] };
    return new TerritoryRegistry(territories, dev, players, {
      cursorBlock: liveCache.cursorBlock,
      extraTerritories: liveCache.territories,
    });
  });

  if (basePath === "/data") {
    cachedRegistryPromise = promise;
  }
  return promise;
}
