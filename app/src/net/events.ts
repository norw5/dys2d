/**
 * Activity feed events (`NetEvents`) & `TokenBucket` — exact port of
 * `dysnomia-game/scripts/net/net_events.gd` and `token_bucket.gd`.
 */

import {
  C_CLAIM,
  C_PLACE,
  NAME_MAX_CHARS,
  S_EVENT,
  cleanRoom,
  cleanText,
  cleanWallet,
  flagOf,
  intOf,
  jsonBody,
  jsonMsg,
  shortWallet,
  strOf,
} from "./proto";

export const EVENTS_FEATURE = "events";

export const SERVER_EVENT_KINDS = [
  "online",
  "offline",
  "arrive",
  "guest",
  "place",
  "match",
  "join",
  "result",
  "record",
  "claim",
  "daily_record",
] as const;

export const LOCAL_EVENT_KINDS = ["fair", "hypobar", "paid", "rocket", "invite"] as const;

export type ServerEventKind = (typeof SERVER_EVENT_KINDS)[number];
export type LocalEventKind = (typeof LOCAL_EVENT_KINDS)[number];
export type ActivityEventKind = ServerEventKind | LocalEventKind;

export const EVENT_PLACES: Readonly<Record<string, string>> = {
  arcade: "the arcade",
  pub: "Sunny's Pub",
  hall: "the QING room",
  void: "the Void",
};

export const JOIN_PLACES: Readonly<Record<string, string>> = {
  "": "",
  hall: "the QING room",
  arcade: "the arcade",
};

export const EVENT_CLAIMS = ["rocket"] as const;

export const PLACE_REPEAT_S = 120.0;
export const FEED_TTL_S = 8.0;
export const FEED_MAX = 5;
export const DEDUPE_S = 30.0;
export const EVENT_HISTORY_MAX = 100;

export interface ActivityEvent {
  readonly k: ActivityEventKind;
  readonly w: string;
  readonly n: string;
  readonly t: number;
  readonly w2?: string;
  readonly n2?: string;
  readonly room?: string;
  readonly place?: string;
  readonly game?: string;
  readonly claim?: string;
  readonly check?: string;
  readonly stake?: string;
  readonly board?: string;
  readonly score?: number;
  readonly push?: boolean;
  readonly verified?: boolean;
  // Local/UI-only fields
  readonly amount?: string;
  readonly block?: number;
  readonly what?: string;
  readonly state?: string;
  readonly mine?: boolean;
  readonly key?: string;
  readonly text?: string;
  readonly paid?: boolean;
  readonly paid_block?: number;
}

export interface EventFormatContext {
  readonly me?: string;
  readonly name?: (wallet: string, claimedName: string) => string;
  readonly place?: (room: string) => string;
  readonly game?: (gameId: string) => string;
  readonly board?: (boardId: string) => string;
}

const SERVER_KIND_SET: ReadonlySet<string> = new Set(SERVER_EVENT_KINDS);
const CLAIM_SET: ReadonlySet<string> = new Set(EVENT_CLAIMS);

function isValidFloatString(s: string): boolean {
  if (s === "") return false;
  return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(s);
}

// --- Wire helpers ------------------------------------------------------------

export function placeMsg(place: string, room: string): Uint8Array {
  return jsonMsg(C_PLACE, { place, room });
}

export function claimMsg(claim: string, room: string): Uint8Array {
  return jsonMsg(C_CLAIM, { claim, room });
}

export function eventMsg(ev: Record<string, unknown>): Uint8Array {
  return jsonMsg(S_EVENT, { ev });
}

export function parsePlace(msg: Uint8Array): { place: string; room: string } | null {
  const b = jsonBody(msg);
  const place = strOf(b["place"]);
  const room = cleanRoom(strOf(b["room"]));
  if (!Object.hasOwn(EVENT_PLACES, place) || room === "" || room.includes("/")) {
    return null;
  }
  return { place, room };
}

export function parseClaim(msg: Uint8Array): { claim: string; room: string } | null {
  const b = jsonBody(msg);
  const claim = strOf(b["claim"]);
  const room = cleanRoom(strOf(b["room"]));
  if (!CLAIM_SET.has(claim) || room === "" || room.includes("/")) {
    return null;
  }
  return { claim, room };
}

/** Validates and cleans an untrusted `S_EVENT.ev` payload; returns `null` if invalid. */
export function cleanEvent(raw: unknown): ActivityEvent | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const d = raw as Record<string, unknown>;
  const k = strOf(d["k"]);
  if (!SERVER_KIND_SET.has(k)) {
    return null;
  }
  const w = cleanWallet(strOf(d["w"]));
  if (k !== "guest" && w === "") {
    return null;
  }

  const ev: Record<string, unknown> = {
    k,
    w,
    n: cleanText(strOf(d["n"]), NAME_MAX_CHARS),
    t: Math.max(0, intOf(d["t"], 0)),
  };

  if (Object.hasOwn(d, "w2")) {
    ev["w2"] = cleanWallet(strOf(d["w2"]));
  }
  if (Object.hasOwn(d, "n2")) {
    ev["n2"] = cleanText(strOf(d["n2"]), NAME_MAX_CHARS);
  }
  if (Object.hasOwn(d, "room")) {
    ev["room"] = cleanRoom(strOf(d["room"]));
  }
  for (const field of ["place", "game", "claim", "check"] as const) {
    if (Object.hasOwn(d, field)) {
      ev[field] = cleanText(strOf(d[field]), 40);
    }
  }
  if (Object.hasOwn(d, "stake")) {
    const st = cleanText(strOf(d["stake"]), 24);
    ev["stake"] = isValidFloatString(st) ? st : "";
  }
  if (Object.hasOwn(d, "board")) {
    ev["board"] = cleanText(strOf(d["board"]), 96);
  }
  if (Object.hasOwn(d, "score")) {
    ev["score"] = Math.max(0, intOf(d["score"], 0));
  }
  if (Object.hasOwn(d, "push")) {
    ev["push"] = flagOf(d["push"]);
  }
  if (Object.hasOwn(d, "verified")) {
    ev["verified"] = flagOf(d["verified"]);
  }

  if (k === "place" && !Object.hasOwn(EVENT_PLACES, strOf(ev["place"]))) {
    return null;
  }
  if (k === "claim" && !CLAIM_SET.has(strOf(ev["claim"]))) {
    return null;
  }
  if (k === "join" && !Object.hasOwn(JOIN_PLACES, strOf(ev["place"]))) {
    return null;
  }
  if ((k === "match" || k === "result" || k === "join") && strOf(ev["w2"]) === "") {
    return null;
  }

  return ev as unknown as ActivityEvent;
}

// --- Formatting & relevance --------------------------------------------------

export function grouped(n: number): string {
  const int = Math.trunc(n);
  const s = String(Math.abs(int));
  let out = "";
  for (let i = 0; i < s.length; i++) {
    out += s[i]!;
    const rem = s.length - 1 - i;
    if (rem > 0 && rem % 3 === 0) {
      out += ",";
    }
  }
  return (int < 0 ? "-" : "") + out;
}

export function groupedDec(raw: string): string {
  const neg = raw.startsWith("-");
  const s = neg ? raw.slice(1) : raw;
  let out = "";
  for (let i = 0; i < s.length; i++) {
    out += s[i]!;
    const rem = s.length - 1 - i;
    if (rem > 0 && rem % 3 === 0) {
      out += ",";
    }
  }
  return (neg ? "-" : "") + out;
}

export function boardTitle(board: string): string {
  let id = board.includes("/") ? (board.split("/")[1] ?? "") : board;
  if (id.includes(":")) {
    id = id.split(":")[1] ?? "";
  }
  if (id === "") {
    return "a board";
  }
  return id
    .replaceAll("_", " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function formatEvent(ev: Partial<ActivityEvent>, ctx: EventFormatContext = {}): string {
  const me = ctx.me ?? "";
  const who = (w: string, claimed: string): string => {
    if (w !== "" && w === me) return "You";
    if (w === "") return "a guest";
    return ctx.name ? ctx.name(w, claimed) : shortWallet(w);
  };
  const where = (room: string): string => {
    const r = room.split("/")[0] ?? "";
    if (ctx.place && r !== "") return ctx.place(r);
    return r !== "" ? shortWallet(r) : "a QING";
  };
  const game = (g: string): string => (ctx.game ? ctx.game(g) : g);

  const a = who(ev.w ?? "", ev.n ?? "");
  let b = ev.w2 !== undefined ? who(ev.w2, ev.n2 ?? "") : "";
  if (b === "You") {
    b = "you";
  }
  const room = ev.room ?? "";
  const stake = ev.stake ?? "";

  switch (ev.k) {
    case "online":
      return `${a} came online`;
    case "offline":
      return `${a} went offline`;
    case "arrive":
      return `${a} arrived in ${where(room)}`;
    case "guest":
      return `A guest arrived in ${where(room)}`;
    case "place":
      return `${a} entered ${EVENT_PLACES[ev.place ?? ""] ?? "a place"}`;
    case "match":
      return `${a} and ${b} sat down to ${game(ev.game ?? "")}${stake !== "" ? ` · stake ${stake} Ⓐ` : ""}`;
    case "join": {
      const pl = JOIN_PLACES[ev.place ?? ""] ?? "";
      return `${a} ${a === "You" ? "are" : "is"} on the way to join ${b} at ${where(room)}${pl !== "" ? ` · ${pl}` : ""}`;
    }
    case "invite": {
      const what = ev.what ?? "";
      if (ev.state === "accepted") {
        return ev.mine
          ? `${a} accepted your invite: ${what}`
          : `You accepted ${a}'s invite: ${what}`;
      }
      return ev.mine
        ? `You invited ${a}: ${what}`
        : `${a} invites you: ${what} (${ev.key ?? "N"})`;
    }
    case "result":
      if (ev.push) {
        return `${a} and ${b} drew at ${game(ev.game ?? "")}`;
      }
      return `${a} beat ${b} at ${game(ev.game ?? "")}${stake !== "" ? ` (${stake} Ⓐ stake, honour-bound)` : ""}`;
    case "record": {
      const bt = ctx.board ? ctx.board(ev.board ?? "") : boardTitle(ev.board ?? "");
      return `${a} set a new #1 on ${bt}: ${grouped(ev.score ?? 0)}${ev.verified ? " ✓" : ""}`;
    }
    case "claim":
    case "rocket":
      return `${a} unlocked the Upsilon Rocket at ${where(room)}`;
    case "daily_record":
      return `${a} took #1 in the daily challenge (${game(ev.game ?? "")}): ${grouped(ev.score ?? 0)}${ev.verified ? " ✓ replayed" : ""}`;
    case "fair":
      return `${a} posted ${grouped(ev.score ?? 0)} at ${game(ev.game ?? "")}`;
    case "hypobar":
      return `${a === "You" ? "Your" : `${a}'s`} Hypobar here rose by ${ev.amount ?? "?"} (block ${grouped(ev.block ?? 0)})`;
    case "paid":
      return `${a} paid ${b} ${stake} Ⓐ ✓ (Transfer log, block ${grouped(ev.block ?? 0)})`;
    default:
      return "";
  }
}

export function dedupeKey(ev: Partial<ActivityEvent>): string {
  const baseRoom = (ev.room ?? "").split("/")[0] ?? "";
  return [
    ev.k ?? "",
    ev.w ?? "",
    ev.w2 ?? "",
    baseRoom,
    ev.place ?? ev.game ?? "",
    ev.board ?? "",
    ev.score !== undefined ? String(ev.score) : ev.block !== undefined ? String(ev.block) : "",
    ev.text ?? "",
  ].join("|");
}

export function isEventRelevant(ev: Partial<ActivityEvent>, me: string, here: string): boolean {
  const k = ev.k ?? "";
  const w = ev.w ?? "";
  if (
    me !== "" &&
    w === me &&
    (k === "online" || k === "offline" || k === "arrive" || k === "place" || k === "claim")
  ) {
    return false;
  }
  if (k === "place" || k === "guest") {
    const baseRoom = (ev.room ?? "").split("/")[0] ?? "";
    return here !== "" && baseRoom === here;
  }
  return true;
}

export function eventColorHex(k: string): string {
  switch (k) {
    case "online":
    case "arrive":
      return "#9fe8ff";
    case "offline":
      return "#9ea8bd";
    case "guest":
    case "place":
      return "#c9d8ee";
    case "match":
    case "result":
    case "paid":
    case "join":
    case "invite":
      return "#ffd27a";
    case "record":
    case "fair":
    case "daily_record":
      return "#ff9be6";
    case "claim":
    case "rocket":
      return "#ffb46b";
    case "hypobar":
      return "#b9a3ff";
    default:
      return "#dfe8f5";
  }
}

// --- TokenBucket & EventGate -------------------------------------------------

export class TokenBucket {
  readonly rate: number;
  readonly burst: number;
  tokens: number;
  private lastT = -1.0;

  constructor(rate: number = 1.0, burst: number = 1.0) {
    this.rate = rate;
    this.burst = burst;
    this.tokens = burst;
  }

  take(nowS: number, cost: number = 1.0): boolean {
    if (this.lastT >= 0.0) {
      this.tokens = Math.min(this.burst, this.tokens + (nowS - this.lastT) * this.rate);
    }
    this.lastT = nowS;
    if (this.tokens >= cost) {
      this.tokens -= cost;
      return true;
    }
    return false;
  }
}

export class EventGate {
  private seen = new Map<string, number>();
  private bucket = new TokenBucket(1.0, 6.0);

  admit(key: string, nowS: number): boolean {
    const prev = this.seen.get(key);
    if (prev !== undefined && nowS - prev < DEDUPE_S) {
      return false;
    }
    if (!this.bucket.take(nowS)) {
      return false;
    }
    this.seen.set(key, nowS);
    if (this.seen.size > 400) {
      for (const [k, t] of this.seen) {
        if (nowS - t >= DEDUPE_S) {
          this.seen.delete(k);
        }
      }
    }
    return true;
  }
}

export const NetEvents = {
  C_PLACE,
  C_CLAIM,
  S_EVENT,
  FEATURE: EVENTS_FEATURE,
  SERVER_KINDS: SERVER_EVENT_KINDS,
  LOCAL_KINDS: LOCAL_EVENT_KINDS,
  PLACES: EVENT_PLACES,
  JOIN_PLACES,
  CLAIMS: EVENT_CLAIMS,
  PLACE_REPEAT_S,
  FEED_TTL_S,
  FEED_MAX,
  DEDUPE_S,
  HISTORY: EVENT_HISTORY_MAX,
  placeMsg,
  claimMsg,
  eventMsg,
  parsePlace,
  parseClaim,
  cleanEvent,
  grouped,
  groupedDec,
  boardTitle,
  format: formatEvent,
  dedupeKey,
  relevant: isEventRelevant,
  colorOf: eventColorHex,
  TokenBucket,
  Gate: EventGate,
} as const;
