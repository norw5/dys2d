/**
 * Chain-Verified Identity & LAU Name Resolution (`NetNames` + `LauNameResolver`)
 * — exact port of `dysnomia-game/scripts/net/net_names.gd` & `lau_names.gd`.
 *
 * STANDING SECURITY LAW (AGENTS.md §3.3):
 * - The multiplayer server proves the WALLET via EIP-191 sign-in; `S_PEER.name`
 *   is an untrusted client claim and is NEVER displayed as verified identity.
 * - Every signed-in wallet's displayed name comes strictly from PulseChain:
 *   `CHO.GetUserTokenAddress(wallet) → LAU.Username() / name() / symbol()`
 *   (with `lau_seed.slim.json` used strictly as a verified `lauContract -> username`
 *   fallback once `CHO` has proved which LAU contract the wallet owns).
 * - Guests (no verified wallet) always display as `"guest"` (or `"Guest #id"`
 *   where disambiguation is helpful), never a claimed name.
 */

import { createPublicClient, fallback, http, type Address, type PublicClient } from "viem";
import {
  NAME_MAX_CHARS,
  cleanText,
  cleanWallet,
  shortWallet,
} from "@/net/proto";
import {
  AvatarHeads,
  isHeadKind,
  type AccessoryKind,
  type HeadKind,
} from "./avatars";

export const PULSECHAIN_ID = 369;
export const PULSECHAIN_RPCS = [
  "https://rpc.pulsechain.com",
  "https://pulsechain-rpc.publicnode.com",
] as const;

export const CHO_ADDRESS = "0xb6be11f0a788014c1f68c92f8d6ccc1abf78f2ab" as const;
export const MULTICALL3_ADDRESS = "0xca11bde05977b3631167028862be2a173976ca11" as const;
export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as const;

export const LAU_TTL_OK_MS = 600_000; // 10 min cache for verified ok/none reads
export const LAU_TTL_FAIL_MS = 60_000; // 60 s retry cadence for RPC failure
export const LAU_REFRESH_MIN_MS = 15_000; // per-wallet forced re-read throttle
export const LAU_BATCH_SIZE = 40;

export type LauRecordState = "reading" | "ok" | "none" | "failed";

export interface LauNameRecord {
  readonly state: LauRecordState;
  readonly username: string;
  readonly lauName: string;
  readonly lauSymbol: string;
  readonly lau: string;
  readonly head: HeadKind;
  readonly acc: readonly AccessoryKind[];
  readonly block: number;
  readonly source: "chain" | "seed" | "none";
  readonly fetchedAtMs: number;
}

export interface RawLauChainResult {
  readonly wallet: string;
  readonly state: "ok" | "none" | "failed";
  readonly lau: string;
  readonly username: string;
  readonly lauName: string;
  readonly lauSymbol: string;
  readonly block: number;
  readonly source?: "chain" | "seed" | "none";
}

// --- Pure `NetNames` Display Rules (exact parity with net_names.gd) ----------

/**
 * The verified display name for `wallet` from its chain record.
 * Falls back to `shortWallet(wallet)` when unread, failed, or no LAU exists.
 * Returns `"guest"` when `wallet` is empty.
 */
export function shownName(wallet: string, rec?: LauNameRecord | null): string {
  const clean = cleanWallet(wallet);
  if (clean === "") {
    return "guest";
  }
  if (rec && rec.state === "ok") {
    const u = cleanText(rec.username, NAME_MAX_CHARS);
    if (u !== "") {
      return u;
    }
    const n = cleanText(rec.lauName, NAME_MAX_CHARS);
    if (n !== "") {
      return n;
    }
  }
  return shortWallet(clean);
}

/**
 * Nameplate tag matching `NetNames.tag`:
 *  - Guest → `"guest"` (or `"guest #12"` if `peerId` is supplied)
 *  - Signed-in without resolved LAU → `"0x1a2b…3c4d"`
 *  - Signed-in with resolved LAU → `"enteh · 0x1a2b…3c4d"`
 */
export function nameTag(
  wallet: string,
  guest: boolean,
  rec?: LauNameRecord | null,
  peerId?: number,
): string {
  const clean = cleanWallet(wallet);
  if (guest || clean === "") {
    return peerId !== undefined && peerId >= 0 ? `guest #${peerId}` : "guest";
  }
  const short = shortWallet(clean);
  const nm = shownName(clean, rec);
  return nm === short ? short : `${nm} · ${short}`;
}

/** True when the chain resolved an actual username or LAU name beyond the raw address. */
export function hasVerifiedName(wallet: string, rec?: LauNameRecord | null): boolean {
  const clean = cleanWallet(wallet);
  return clean !== "" && shownName(clean, rec) !== shortWallet(clean);
}

/**
 * Head kind drawn for a remote player (`NetNames.head`):
 * Accepts the peer's own pick when it is a valid `AvatarHeads.KINDS` identifier,
 * otherwise uses the chain-derived LAU head, falling back to `"bear"`.
 */
export function resolvePeerHead(claimedHead: string, rec?: LauNameRecord | null): HeadKind {
  const norm = claimedHead.trim().toLowerCase();
  if (norm !== "" && norm.length <= 16 && isHeadKind(norm)) {
    return norm;
  }
  if (rec && rec.state === "ok" && isHeadKind(rec.head)) {
    return rec.head;
  }
  return "bear";
}

export const NetNames = {
  shown: shownName,
  tag: nameTag,
  hasName: hasVerifiedName,
  head: resolvePeerHead,
} as const;

// --- Optional Static LAU Seed Index (`lau_seed.slim.json`: lauAddr → username)

interface LauSeedSlimFile {
  readonly _meta?: { readonly count?: number; readonly named?: number };
  readonly laus?: ReadonlyArray<{ readonly a?: string; readonly u?: string }>;
}

let seedMapPromise: Promise<ReadonlyMap<string, string>> | null = null;

/**
 * Lazily loads `/data/lau_seed.slim.json` (18k LAU contract → username entries)
 * as a verified fallback once `CHO.GetUserTokenAddress(wallet)` returns a LAU address.
 */
export function loadLauSeedMap(url: string = "/data/lau_seed.slim.json"): Promise<ReadonlyMap<string, string>> {
  if (seedMapPromise !== null && url === "/data/lau_seed.slim.json") {
    return seedMapPromise;
  }
  const promise = fetch(url)
    .then(async (res) => {
      if (!res.ok) return new Map<string, string>();
      const doc = (await res.json()) as LauSeedSlimFile;
      const map = new Map<string, string>();
      if (Array.isArray(doc.laus)) {
        for (const row of doc.laus) {
          const addr = cleanWallet(row.a ?? "");
          const user = cleanText(row.u ?? "", NAME_MAX_CHARS);
          if (addr !== "" && user !== "" && !map.has(addr)) {
            map.set(addr, user);
          }
        }
      }
      return map as ReadonlyMap<string, string>;
    })
    .catch(() => new Map<string, string>() as ReadonlyMap<string, string>);

  if (url === "/data/lau_seed.slim.json") {
    seedMapPromise = promise;
  }
  return promise;
}

// --- Read-Only PulseChain Multicall3 Batch Reader ----------------------------

const choAbi = [
  {
    type: "function",
    name: "GetUserTokenAddress",
    stateMutability: "view",
    inputs: [{ name: "a", type: "address" }],
    outputs: [{ type: "address" }],
  },
] as const;

const lauAbi = [
  {
    type: "function",
    name: "Username",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "string" }],
  },
  {
    type: "function",
    name: "name",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "string" }],
  },
  {
    type: "function",
    name: "symbol",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "string" }],
  },
] as const;

let sharedPublicClient: PublicClient | null = null;

export function getPulseChainReadClient(): PublicClient {
  if (sharedPublicClient) return sharedPublicClient;
  sharedPublicClient = createPublicClient({
    chain: {
      id: PULSECHAIN_ID,
      name: "PulseChain",
      nativeCurrency: { name: "Pulse", symbol: "PLS", decimals: 18 },
      rpcUrls: {
        default: { http: [...PULSECHAIN_RPCS] },
      },
      contracts: {
        multicall3: { address: MULTICALL3_ADDRESS },
      },
    },
    transport: fallback(
      PULSECHAIN_RPCS.map((u) => http(u, { timeout: 9_000, retryCount: 1 })),
      { rank: false },
    ),
  });
  return sharedPublicClient;
}

/**
 * Executes the exact two-round Multicall3 read from `lau_names.gd`:
 *  - Round 1: `CHO.GetUserTokenAddress(wallet)` for each wallet
 *  - Round 2: `LAU.Username()`, `LAU.name()`, `LAU.symbol()` for each found LAU
 * Uses `lau_seed.slim.json` only if Round 2 fails for an already CHO-verified LAU contract.
 */
export async function readWalletsFromPulseChain(
  wallets: readonly string[],
  seedLookup?: () => Promise<ReadonlyMap<string, string>>,
): Promise<RawLauChainResult[]> {
  if (wallets.length === 0) return [];
  const client = getPulseChainReadClient();

  let blockNumber = -1;
  try {
    blockNumber = Number(await client.getBlockNumber());
  } catch {
    return wallets.map((wallet) => ({
      wallet,
      state: "failed",
      lau: "",
      username: "",
      lauName: "",
      lauSymbol: "",
      block: -1,
      source: "none",
    }));
  }

  let r1;
  try {
    r1 = await client.multicall({
      allowFailure: true,
      contracts: wallets.map((w) => ({
        address: CHO_ADDRESS as Address,
        abi: choAbi,
        functionName: "GetUserTokenAddress" as const,
        args: [w as Address] as const,
      })),
    });
  } catch {
    return wallets.map((wallet) => ({
      wallet,
      state: "failed",
      lau: "",
      username: "",
      lauName: "",
      lauSymbol: "",
      block: blockNumber,
      source: "none",
    }));
  }

  const results = new Map<string, RawLauChainResult>();
  const foundLaus: Array<{ readonly wallet: string; readonly lau: string }> = [];

  for (let i = 0; i < wallets.length; i++) {
    const w = wallets[i]!;
    const item = r1[i];
    if (!item || item.status !== "success") {
      results.set(w, {
        wallet: w,
        state: "failed",
        lau: "",
        username: "",
        lauName: "",
        lauSymbol: "",
        block: blockNumber,
        source: "none",
      });
      continue;
    }
    const lau = cleanWallet(String(item.result ?? ""));
    if (lau === "" || lau === ZERO_ADDRESS) {
      results.set(w, {
        wallet: w,
        state: "none",
        lau: "",
        username: "",
        lauName: "",
        lauSymbol: "",
        block: blockNumber,
        source: "chain",
      });
    } else {
      foundLaus.push({ wallet: w, lau });
    }
  }

  if (foundLaus.length === 0) {
    return wallets.map((w) => results.get(w)!);
  }

  // Round 2: LAU.Username(), LAU.name(), LAU.symbol()
  type McResult =
    | { readonly status: "success"; readonly result: unknown }
    | { readonly status: "failure"; readonly error: Error };
  const seedPromise = seedLookup ? seedLookup() : loadLauSeedMap();
  let r2: readonly McResult[] | null = null;
  try {
    r2 = (await client.multicall({
      allowFailure: true,
      contracts: foundLaus.flatMap(({ lau }) => [
        { address: lau as Address, abi: lauAbi, functionName: "Username" as const },
        { address: lau as Address, abi: lauAbi, functionName: "name" as const },
        { address: lau as Address, abi: lauAbi, functionName: "symbol" as const },
      ]),
    })) as readonly McResult[];
  } catch {
    r2 = null;
  }

  const seedMap = await seedPromise.catch(() => new Map<string, string>() as ReadonlyMap<string, string>);

  for (let i = 0; i < foundLaus.length; i++) {
    const { wallet, lau } = foundLaus[i]!;
    const uRes = r2?.[i * 3];
    const nRes = r2?.[i * 3 + 1];
    const sRes = r2?.[i * 3 + 2];

    const uChain = uRes && uRes.status === "success" ? String(uRes.result ?? "") : null;
    const nChain = nRes && nRes.status === "success" ? String(nRes.result ?? "") : null;
    const sChain = sRes && sRes.status === "success" ? String(sRes.result ?? "") : null;

    if (uChain !== null || nChain !== null) {
      results.set(wallet, {
        wallet,
        state: "ok",
        lau,
        username: cleanText(uChain ?? "", NAME_MAX_CHARS),
        lauName: cleanText(nChain ?? "", NAME_MAX_CHARS),
        lauSymbol: cleanText(sChain ?? "", NAME_MAX_CHARS),
        block: blockNumber,
        source: "chain",
      });
      continue;
    }

    // Verified LAU contract via CHO, Round 2 RPC missed: check verified seed map by LAU address
    const seededUser = seedMap.get(lau) ?? "";
    if (seededUser !== "") {
      results.set(wallet, {
        wallet,
        state: "ok",
        lau,
        username: seededUser,
        lauName: "",
        lauSymbol: "",
        block: blockNumber,
        source: "seed",
      });
    } else {
      results.set(wallet, {
        wallet,
        state: "failed",
        lau,
        username: "",
        lauName: "",
        lauSymbol: "",
        block: blockNumber,
        source: "none",
      });
    }
  }

  return wallets.map((w) => results.get(w)!);
}

// --- Stateful Batched Resolver (`LauNameResolver`) ---------------------------

export interface LauNameResolverOptions {
  readonly readWallets?: (wallets: readonly string[]) => Promise<RawLauChainResult[]>;
  readonly nowMs?: () => number;
}

export class LauNameResolver {
  private readonly cache = new Map<string, LauNameRecord>();
  private readonly queue = new Set<string>();
  private readonly forcedAt = new Map<string, number>();
  private readonly listeners = new Set<(wallet: string, record: LauNameRecord) => void>();
  private readonly readWalletsFn: (wallets: readonly string[]) => Promise<RawLauChainResult[]>;
  private readonly clockMs: () => number;
  private busy = false;
  private scheduled = false;

  constructor(options: LauNameResolverOptions = {}) {
    this.readWalletsFn = options.readWallets ?? ((wallets) => readWalletsFromPulseChain(wallets));
    this.clockMs = options.nowMs ?? (() => Date.now());
  }

  subscribe(fn: (wallet: string, record: LauNameRecord) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  /**
   * Returns cached record for `wallet`, queueing a batched PulseChain read
   * if missing or past TTL. Never returns untrusted peer claims.
   */
  record(wallet: string): LauNameRecord | null {
    const w = cleanWallet(wallet);
    if (w === "") return null;
    const now = this.clockMs();
    const cur = this.cache.get(w);
    const ttl =
      cur && (cur.state === "ok" || cur.state === "none") ? LAU_TTL_OK_MS : LAU_TTL_FAIL_MS;
    if (!cur || (cur.state !== "reading" && now - cur.fetchedAtMs > ttl)) {
      this.ask(w);
    }
    return this.cache.get(w) ?? null;
  }

  /** Non-triggering peek of whatever is currently cached for `wallet`. */
  peek(wallet: string): LauNameRecord | null {
    const w = cleanWallet(wallet);
    return w === "" ? null : (this.cache.get(w) ?? null);
  }

  display(wallet: string): string {
    return shownName(wallet, this.record(wallet));
  }

  tag(wallet: string, guest: boolean, peerId?: number): string {
    return nameTag(wallet, guest, guest ? null : this.record(wallet), peerId);
  }

  /** Rate-limited forced re-read (e.g. peer switched LAU / updated profile). */
  refresh(wallet: string): void {
    const w = cleanWallet(wallet);
    if (w === "") return;
    const now = this.clockMs();
    const prev = this.forcedAt.get(w) ?? -1_000_000;
    if (now - prev < LAU_REFRESH_MIN_MS) return;
    this.forcedAt.set(w, now);
    this.ask(w);
  }

  /** Direct injection for tests or pre-verified snapshots (never untrusted peer text). */
  put(wallet: string, raw: Omit<RawLauChainResult, "wallet">): LauNameRecord | null {
    const w = cleanWallet(wallet);
    if (w === "") return null;
    return this.store(w, { wallet: w, ...raw });
  }

  private ask(wallet: string): void {
    if (!this.cache.has(wallet)) {
      this.cache.set(wallet, {
        state: "reading",
        username: "",
        lauName: "",
        lauSymbol: "",
        lau: "",
        head: "bear",
        acc: [],
        block: -1,
        source: "none",
        fetchedAtMs: this.clockMs(),
      });
    }
    this.queue.add(wallet);
    if (!this.busy && !this.scheduled) {
      this.scheduled = true;
      queueMicrotask(() => {
        this.scheduled = false;
        void this.pump();
      });
    }
  }

  private async pump(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.queue.size > 0) {
        const batch = Array.from(this.queue).slice(0, LAU_BATCH_SIZE);
        for (const w of batch) {
          this.queue.delete(w);
        }
        let rows: RawLauChainResult[];
        try {
          rows = await this.readWalletsFn(batch);
        } catch {
          rows = batch.map((wallet) => ({
            wallet,
            state: "failed",
            lau: "",
            username: "",
            lauName: "",
            lauSymbol: "",
            block: -1,
            source: "none",
          }));
        }
        for (const row of rows) {
          const w = cleanWallet(row.wallet);
          if (w !== "") {
            this.store(w, row);
          }
        }
      }
    } finally {
      this.busy = false;
    }
  }

  private store(wallet: string, raw: RawLauChainResult): LauNameRecord {
    const now = this.clockMs();
    const old = this.cache.get(wallet);
    // Preserve last verified chain identity if a periodic refresh fails transiently
    if (raw.state === "failed" && old && old.state === "ok") {
      const kept: LauNameRecord = {
        ...old,
        fetchedAtMs: now - LAU_TTL_OK_MS + LAU_TTL_FAIL_MS,
      };
      this.cache.set(wallet, kept);
      return kept;
    }

    const head =
      raw.state === "ok"
        ? AvatarHeads.kindFor(raw.username, raw.lauName, raw.lauSymbol)
        : "bear";
    const acc =
      raw.state === "ok"
        ? AvatarHeads.accessoriesFor(raw.username, raw.lauName, raw.lauSymbol)
        : [];

    const next: LauNameRecord = {
      state: raw.state,
      username: cleanText(raw.username, NAME_MAX_CHARS),
      lauName: cleanText(raw.lauName, NAME_MAX_CHARS),
      lauSymbol: cleanText(raw.lauSymbol, NAME_MAX_CHARS),
      lau: cleanWallet(raw.lau),
      head,
      acc,
      block: raw.block,
      source: raw.source ?? (raw.state === "ok" ? "chain" : "none"),
      fetchedAtMs: now,
    };
    this.cache.set(wallet, next);
    for (const fn of this.listeners) {
      fn(wallet, next);
    }
    return next;
  }
}
