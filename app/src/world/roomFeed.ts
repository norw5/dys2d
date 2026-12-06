/**
 * Read-Only On-Chain Room & Void Message Feeds (`QING` & `FOMALHAUTE` `LogEvent`)
 * — exact port of `dysnomia-game/scripts/state/{chat_log,chat_lines,room_feed}.gd`.
 *
 * Strictly enforces the Truth Contract (AGENTS.md §3.12):
 *  - NEVER fabricates on-chain chat lines.
 *  - Distinguishes `"idle"`, `"loading"` (`…`), `"ok"` (with 0 or N verified lines),
 *    and `"error"` (`—` with honest RPC error note).
 *  - Authenticates speaker badges (`"og"` ✓ / `"imposter"` ⚠) against real
 *    on-chain Aura (`Saat(2)`) using `/data/name_claims.json`.
 */

import { decodeAbiParameters, type Hex } from "viem";
import { cleanText, cleanWallet } from "@/net/proto";
import {
  AvatarHeads,
  Outfits,
  hash32,
  type BodyKind,
  type HeadKind,
  type OutfitKind,
} from "./avatars";
import { FOMALHAUTE_CONTRACT_ADDRESS } from "./interiors";
import { getPulseChainReadClient } from "./lauNames";

// --- Canonical PulseChain LogEvent Constants (`contracts.gd`) ----------------

/** `LogEvent(string Username, uint64 Soul, uint64 Aura, string LogLine)` on each QING */
export const TOPIC_ROOM_CHAT =
  "0xb916a3aaef1d0f80cd78f5fca0067f557f3db4a63748929d2e5e8d0014549374" as const;

/** `LogEvent(uint64 Soul, uint64 Aura, string Line)` on Fomalhaute (The Void) */
export const TOPIC_VOID_CHAT =
  "0x6b81130c485ac9b98332fa40c2e57900867815b0fe1497e1a168caf930fc9c9d" as const;

export const VOID_CHAT_FROM_BLOCK = 21_000_000;
export const MAP_FIRST_BLOCK = 22_813_947;
export const DAY_BLOCKS = 8_400; // ≈ 24 h at ~10.3 s / block

const VOID_LINE_RE = /^<([^>]+)>\s*([\s\S]*)$/;

const ROOM_LOG_ABI = [
  { type: "string" },
  { type: "uint64" },
  { type: "uint64" },
  { type: "string" },
] as const;

const VOID_LOG_ABI = [
  { type: "uint64" },
  { type: "uint64" },
  { type: "string" },
] as const;

// --- Types -------------------------------------------------------------------

export type ClaimBadge = "" | "og" | "imposter";

export interface RawRpcLog {
  readonly address?: string;
  readonly data?: string;
  readonly topics?: readonly string[];
  readonly blockNumber?: string | number | bigint;
  readonly logIndex?: string | number | bigint;
  readonly transactionHash?: string;
}

export interface NameClaimsTable {
  readonly names: Readonly<Record<string, string>>;
  readonly generic: ReadonlySet<string>;
}

export interface ChainChatLine {
  readonly key: string;
  readonly mode: "room" | "void";
  readonly emitter: string;
  readonly block: number;
  readonly logIndex: number;
  readonly tx: string;
  readonly soul: string;
  readonly aura: string;
  readonly name: string;
  readonly text: string;
  readonly badge: ClaimBadge;
  readonly colorHex: string;
}

export interface EchoSpeakerSummary {
  readonly key: string;
  readonly name: string;
  readonly soul: string;
  readonly aura: string;
  readonly badge: ClaimBadge;
  readonly latestText: string;
  readonly latestBlock: number;
  readonly lineCount: number;
  readonly head: HeadKind;
  readonly body: BodyKind;
  readonly outfit: OutfitKind;
  readonly outfitSeed: number;
  readonly colorHex: string;
}

export type FeedLoadStatus = "idle" | "loading" | "ok" | "error";

export interface RoomFeedState {
  readonly mode: "room" | "void";
  readonly emitter: string;
  readonly status: FeedLoadStatus;
  readonly lines: readonly ChainChatLine[];
  readonly headBlock: number;
  readonly scannedFrom: number;
  readonly partial: boolean;
  readonly error: string;
}

export function createInitialFeedState(
  mode: "room" | "void",
  emitter: string,
  status: FeedLoadStatus = "idle",
): RoomFeedState {
  return {
    mode,
    emitter: emitter.trim().toLowerCase(),
    status,
    lines: [],
    headBlock: -1,
    scannedFrom: -1,
    partial: false,
    error: "",
  };
}

// --- Name Claim Normalization & Aura Verdict (`chat_log.gd:75-132`) ----------

const LOOKALIKES: Readonly<Record<string, string>> = {
  а: "a",
  в: "b",
  е: "e",
  ё: "e",
  к: "k",
  м: "m",
  н: "h",
  о: "o",
  р: "p",
  с: "c",
  т: "t",
  у: "y",
  х: "x",
  ѕ: "s",
  і: "i",
  ї: "i",
  ј: "j",
  ԁ: "d",
  ӏ: "l",
  ɡ: "g",
  α: "a",
  β: "b",
  ε: "e",
  η: "n",
  ι: "i",
  κ: "k",
  ν: "v",
  ο: "o",
  ρ: "p",
  τ: "t",
  υ: "u",
  χ: "x",
  ω: "w",
};

export function foldClaimCase(name: string): string {
  let out = "";
  for (const ch of name.toLowerCase()) {
    const c = ch.codePointAt(0) ?? 0;
    if (
      (c >= 0x200b && c <= 0x200f) ||
      (c >= 0x2028 && c <= 0x202f) ||
      (c >= 0x2060 && c <= 0x206f) ||
      c === 0xfeff ||
      c === 0x00ad ||
      c === 0x034f ||
      c === 0x180e
    ) {
      continue;
    }
    out += LOOKALIKES[ch] ?? ch;
  }
  return out
    .replace(/[\t\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Exact port of `ChatLog.normalize` (`chat_log.gd:84`). */
export function normalizeClaimName(name: string): string {
  let t = foldClaimCase(name);
  if (t.length >= 3) {
    t = t
      .replace(/[i1|!¡ı]/g, "l")
      .replace(/0/g, "o")
      .replace(/rn/g, "m")
      .replace(/vv/g, "w");
  }
  return t;
}

/** Exact port of `ChatLog.verdict` (`chat_log.gd:125`). */
export function verdictForClaim(
  name: string,
  auraDecimal: string,
  claims?: NameClaimsTable | null,
): ClaimBadge {
  if (!claims) return "";
  const norm = normalizeClaimName(name);
  if (norm === "" || claims.generic.has(norm)) return "";
  const expectedAura = claims.names[norm];
  if (expectedAura === undefined || expectedAura === "") return "";
  return expectedAura === auraDecimal ? "og" : "imposter";
}

interface RawNameClaimsJson {
  readonly names?: Readonly<Record<string, string>>;
  readonly generic?: readonly string[];
}

let claimsTablePromise: Promise<NameClaimsTable> | null = null;

/** Lazily fetches `/data/name_claims.json` once for authentic Aura badges. */
export function loadNameClaims(url: string = "/data/name_claims.json"): Promise<NameClaimsTable> {
  if (claimsTablePromise !== null && url === "/data/name_claims.json") {
    return claimsTablePromise;
  }
  const promise = fetch(url)
    .then(async (res): Promise<NameClaimsTable> => {
      if (!res.ok) {
        return { names: {}, generic: new Set() };
      }
      const doc = (await res.json()) as RawNameClaimsJson;
      const names: Record<string, string> = {};
      if (doc.names && typeof doc.names === "object") {
        for (const [k, v] of Object.entries(doc.names)) {
          names[k] = String(v);
        }
      }
      const generic = new Set<string>(
        Array.isArray(doc.generic) ? doc.generic.map((g) => String(g)) : [],
      );
      return { names, generic };
    })
    .catch((): NameClaimsTable => ({ names: {}, generic: new Set() }));

  if (url === "/data/name_claims.json") {
    claimsTablePromise = promise;
  }
  return promise;
}

// --- Text Cleaning, Color & Age Formatting (`chat_lines.gd`) -----------------

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} kB`;
}

/**
 * Exact port of `ChatLines.clean_text` (`chat_lines.gd:101`):
 * summarizes data URIs, labels encrypted DM payloads cleanly, strips bidi /
 * control / invisible glyphs, flattens newlines, and truncates cleanly.
 */
export function cleanChainChatText(text: string, maxChars: number = 140): string {
  const trimmed = text.trim();
  if (trimmed.startsWith("data:")) {
    const comma = trimmed.indexOf(",");
    const head = comma > 5 ? trimmed.slice(5, comma) : trimmed.slice(5, 29);
    const mime = head.split(";")[0] ?? "";
    const kind = mime !== "" ? (mime.split("/")[0] ?? "data") : "data";
    const payload = comma > 0 ? trimmed.length - (comma + 1) : trimmed.length;
    const bytes = head.includes("base64") ? Math.floor((payload * 3) / 4) : payload;
    return `[${kind || "data"} · ${formatByteSize(bytes)}]`;
  }
  if (trimmed.startsWith("[DM:")) {
    return "(private message)";
  }
  if (trimmed.startsWith("[ENABLE_DM:")) {
    return "(turned on private messages)";
  }
  const flattened = trimmed.replace(/[\r\n\t\u2028\u2029]+/g, " ");
  const cleaned = cleanText(flattened, maxChars + 4).replace(/\s+/g, " ").trim();
  if (cleaned.length > maxChars) {
    return `${cleaned.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
  }
  return cleaned;
}

function hsvToHex(hNorm: number, s: number, v: number): string {
  const h = ((hNorm % 1) + 1) % 1;
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  let r = 0;
  let g = 0;
  let b = 0;
  switch (i % 6) {
    case 0:
      [r, g, b] = [v, t, p];
      break;
    case 1:
      [r, g, b] = [q, v, p];
      break;
    case 2:
      [r, g, b] = [p, v, t];
      break;
    case 3:
      [r, g, b] = [p, q, v];
      break;
    case 4:
      [r, g, b] = [t, p, v];
      break;
    default:
      [r, g, b] = [v, p, q];
      break;
  }
  const hex2 = (c: number) =>
    Math.max(0, Math.min(255, Math.round(c * 255)))
      .toString(16)
      .padStart(2, "0");
  return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
}

/** Deterministic readable pastel speaker color for dark glass boards. */
export function speakerColorHex(name: string, soul: string): string {
  const key = `${name.toLowerCase()}|${soul}`;
  const h = (hash32(key) & 0xffff) / 65536.0;
  return hsvToHex(h, 0.44, 1.0);
}

/** Exact port of `ChatLines.age_text` (`chat_lines.gd:320`). */
export function formatBlockAge(block: number, headBlock: number): string {
  if (block <= 0 || headBlock <= 0) return "—";
  const sec = (Math.max(0, headBlock - block) * 86_400) / DAY_BLOCKS;
  if (sec < 90) return "now";
  if (sec < 3_600) return `${Math.round(sec / 60)} min`;
  if (sec < 86_400 * 1.5) return `${Math.round(sec / 3_600)} h`;
  return `${Math.round(sec / 86_400)} d`;
}

// --- Pure Log Decoding & Merging ---------------------------------------------

function parseBlockOrIndex(v: string | number | bigint | undefined): number {
  if (typeof v === "number") return Number.isFinite(v) ? Math.trunc(v) : 0;
  if (typeof v === "bigint") return Number(v);
  if (typeof v === "string") {
    const s = v.trim();
    if (s.startsWith("0x") || s.startsWith("0X")) {
      return Number.parseInt(s.slice(2), 16) || 0;
    }
    return Number.parseInt(s, 10) || 0;
  }
  return 0;
}

/** Decodes a QING `LogEvent(string Username, uint64 Soul, uint64 Aura, string LogLine)`. */
export function decodeRoomLogEvent(
  raw: RawRpcLog,
  expectedQing?: string,
  claims?: NameClaimsTable | null,
): ChainChatLine | null {
  const emitter = cleanWallet(raw.address ?? "");
  if (emitter === "") return null;
  if (expectedQing && emitter !== expectedQing.trim().toLowerCase()) {
    return null;
  }
  const data = raw.data ?? "";
  if (!data.startsWith("0x") || data.length < 2 + 256) {
    return null;
  }

  try {
    const [rawName, soulBig, auraBig, rawText] = decodeAbiParameters(
      ROOM_LOG_ABI,
      data as Hex,
    );
    const name = cleanText(String(rawName ?? ""), 32);
    const text = cleanChainChatText(String(rawText ?? ""), 200);
    if (name === "" && text === "") return null;

    const block = parseBlockOrIndex(raw.blockNumber);
    const logIndex = parseBlockOrIndex(raw.logIndex);
    const tx = (raw.transactionHash ?? "").trim().toLowerCase();
    const soul = soulBig.toString(10);
    const aura = auraBig.toString(10);
    const badge = verdictForClaim(name, aura, claims);

    return {
      key: `${tx}:${logIndex}`,
      mode: "room",
      emitter,
      block,
      logIndex,
      tx,
      soul,
      aura,
      name,
      text,
      badge,
      colorHex: speakerColorHex(name, soul),
    };
  } catch {
    return null;
  }
}

/** Decodes a Fomalhaute Void `LogEvent(uint64 Soul, uint64 Aura, string Line)`. */
export function decodeVoidLogEvent(
  raw: RawRpcLog,
  claims?: NameClaimsTable | null,
): ChainChatLine | null {
  const emitter = cleanWallet(raw.address ?? "");
  if (emitter !== FOMALHAUTE_CONTRACT_ADDRESS) {
    return null;
  }
  const data = raw.data ?? "";
  if (!data.startsWith("0x") || data.length < 2 + 192) {
    return null;
  }

  try {
    const [soulBig, auraBig, rawLine] = decodeAbiParameters(VOID_LOG_ABI, data as Hex);
    const str = String(rawLine ?? "");
    const match = VOID_LINE_RE.exec(str);
    const name = cleanText(match ? (match[1] ?? "") : "", 32);
    const text = cleanChainChatText(match ? (match[2] ?? "") : str, 200);
    if (name === "" && text === "") return null;

    const block = parseBlockOrIndex(raw.blockNumber);
    const logIndex = parseBlockOrIndex(raw.logIndex);
    const tx = (raw.transactionHash ?? "").trim().toLowerCase();
    const soul = soulBig.toString(10);
    const aura = auraBig.toString(10);
    const badge = verdictForClaim(name, aura, claims);

    return {
      key: `${tx}:${logIndex}`,
      mode: "void",
      emitter,
      block,
      logIndex,
      tx,
      soul,
      aura,
      name,
      text,
      badge,
      colorHex: speakerColorHex(name, soul),
    };
  } catch {
    return null;
  }
}

/** Merges & deduplicates chain chat lines in strict ascending `(block, logIndex)` order. */
export function mergeChainChatLines(
  existing: readonly ChainChatLine[],
  incoming: readonly ChainChatLine[],
): ChainChatLine[] {
  const map = new Map<string, ChainChatLine>();
  for (const line of existing) {
    map.set(line.key, line);
  }
  for (const line of incoming) {
    map.set(line.key, line);
  }
  const merged = Array.from(map.values());
  merged.sort((a, b) => a.block - b.block || a.logIndex - b.logIndex);
  return merged;
}

/**
 * Extracts up to `max` distinct recent speakers (newest first) for the 6 floating
 * speaker echo pedestals inside QING Hall and The Void.
 */
export function extractEchoSpeakers(
  lines: readonly ChainChatLine[],
  max: number = 6,
): EchoSpeakerSummary[] {
  const byKey = new Map<
    string,
    {
      name: string;
      soul: string;
      aura: string;
      badge: ClaimBadge;
      latestText: string;
      latestBlock: number;
      lineCount: number;
      colorHex: string;
    }
  >();

  for (const l of lines) {
    const spKey = `${l.name.toLowerCase()}|${l.soul}`;
    const prev = byKey.get(spKey);
    if (!prev) {
      byKey.set(spKey, {
        name: l.name || "?",
        soul: l.soul,
        aura: l.aura,
        badge: l.badge,
        latestText: l.text,
        latestBlock: l.block,
        lineCount: 1,
        colorHex: l.colorHex,
      });
    } else {
      prev.lineCount += 1;
      if (l.block >= prev.latestBlock) {
        prev.latestBlock = l.block;
        prev.latestText = l.text;
        if (l.badge !== "") prev.badge = l.badge;
      }
    }
  }

  const sorted = Array.from(byKey.entries())
    .sort((a, b) => b[1].latestBlock - a[1].latestBlock || b[1].lineCount - a[1].lineCount)
    .slice(0, max);

  return sorted.map(([key, s]) => {
    const h = hash32(`echo:${key}`) >>> 0;
    const outfit = Outfits.forNpc(h);
    return {
      key,
      name: s.name,
      soul: s.soul,
      aura: s.aura,
      badge: s.badge,
      latestText: s.latestText,
      latestBlock: s.latestBlock,
      lineCount: s.lineCount,
      head: AvatarHeads.kindFor(s.name, "", ""),
      body: ((h >>> 11) & 1) === 1 ? "female" : "male",
      outfit: outfit.kind,
      outfitSeed: outfit.seed,
      colorHex: s.colorHex,
    };
  });
}

// --- Read-Only PulseChain RPC Backward Log Scanner ---------------------------

function toHexBlock(n: number): Hex {
  return `0x${Math.max(0, Math.trunc(n)).toString(16)}`;
}

export interface FetchFeedOptions {
  readonly limit?: number;
  readonly maxChunks?: number;
  readonly initialWindow?: number;
  readonly signal?: AbortSignal;
  readonly claims?: NameClaimsTable | null;
}

async function scanBackwardLogs(opts: {
  readonly mode: "room" | "void";
  readonly emitter: string;
  readonly topic: Hex;
  readonly minBlock: number;
  readonly limit: number;
  readonly maxChunks: number;
  readonly initialWindow: number;
  readonly signal?: AbortSignal;
  readonly claims?: NameClaimsTable | null;
}): Promise<RoomFeedState> {
  const emitter = opts.emitter.trim().toLowerCase();
  const client = getPulseChainReadClient();

  let headBlock = -1;
  try {
    if (opts.signal?.aborted) {
      return createInitialFeedState(opts.mode, emitter, "idle");
    }
    headBlock = Number(await client.getBlockNumber());
  } catch (err) {
    return {
      mode: opts.mode,
      emitter,
      status: "error",
      lines: [],
      headBlock: -1,
      scannedFrom: -1,
      partial: false,
      error: err instanceof Error ? err.message : "PulseChain RPC unavailable",
    };
  }

  const claims = opts.claims !== undefined ? opts.claims : await loadNameClaims();
  let collected: ChainChatLine[] = [];
  let cursor = headBlock;
  let windowSize = Math.max(25_000, opts.initialWindow);
  let chunksUsed = 0;
  let partial = false;
  let lastError = "";

  while (cursor >= opts.minBlock && collected.length < opts.limit && chunksUsed < opts.maxChunks) {
    if (opts.signal?.aborted) {
      return createInitialFeedState(opts.mode, emitter, "idle");
    }
    const start = Math.max(opts.minBlock, cursor - windowSize + 1);
    try {
      const rawLogs = (await client.request({
        method: "eth_getLogs",
        params: [
          {
            address: emitter as Hex,
            topics: [opts.topic],
            fromBlock: toHexBlock(start),
            toBlock: toHexBlock(cursor),
          },
        ],
      })) as RawRpcLog[];

      const decoded: ChainChatLine[] = [];
      if (Array.isArray(rawLogs)) {
        for (const raw of rawLogs) {
          const line =
            opts.mode === "room"
              ? decodeRoomLogEvent(raw, emitter, claims)
              : decodeVoidLogEvent(raw, claims);
          if (line) decoded.push(line);
        }
      }
      if (decoded.length > 0) {
        collected = mergeChainChatLines(collected, decoded);
      }
      cursor = start - 1;
      chunksUsed += 1;
    } catch (err) {
      // Adaptive range halving if RPC rejects large eth_getLogs block windows
      if (windowSize > 25_000) {
        windowSize = Math.max(25_000, Math.floor(windowSize / 2));
        continue;
      }
      partial = true;
      lastError = err instanceof Error ? err.message : "eth_getLogs failed";
      break;
    }
  }

  if (collected.length > opts.limit) {
    collected = collected.slice(collected.length - opts.limit);
  }

  if (partial && collected.length === 0) {
    return {
      mode: opts.mode,
      emitter,
      status: "error",
      lines: [],
      headBlock,
      scannedFrom: cursor + 1,
      partial: true,
      error: lastError || "RPC log query failed",
    };
  }

  return {
    mode: opts.mode,
    emitter,
    status: "ok",
    lines: collected,
    headBlock,
    scannedFrom: Math.max(opts.minBlock, cursor + 1),
    partial,
    error: partial ? lastError : "",
  };
}

/** Reads recent on-chain `LogEvent` history for a specific QING Hall. */
export async function fetchRoomFeedHistory(
  qingAddress: string,
  foundingBlock: number = MAP_FIRST_BLOCK,
  opts: FetchFeedOptions = {},
): Promise<RoomFeedState> {
  return scanBackwardLogs({
    mode: "room",
    emitter: qingAddress,
    topic: TOPIC_ROOM_CHAT,
    minBlock: Math.max(MAP_FIRST_BLOCK, Math.trunc(foundingBlock || MAP_FIRST_BLOCK)),
    limit: opts.limit ?? 40,
    maxChunks: opts.maxChunks ?? 10,
    initialWindow: opts.initialWindow ?? 500_000,
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(opts.claims !== undefined ? { claims: opts.claims } : {}),
  });
}

/** Reads recent on-chain Fomalhaute `LogEvent` history for The Void. */
export async function fetchVoidFeedHistory(opts: FetchFeedOptions = {}): Promise<RoomFeedState> {
  return scanBackwardLogs({
    mode: "void",
    emitter: FOMALHAUTE_CONTRACT_ADDRESS,
    topic: TOPIC_VOID_CHAT,
    minBlock: VOID_CHAT_FROM_BLOCK,
    limit: opts.limit ?? 30,
    maxChunks: opts.maxChunks ?? 8,
    initialWindow: opts.initialWindow ?? 250_000,
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(opts.claims !== undefined ? { claims: opts.claims } : {}),
  });
}
