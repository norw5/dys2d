/**
 * Telegram bridge wire helpers & pure text-safety rules (`NetTg`) — exact port
 * of `dysnomia-game/scripts/net/telegram/net_tg.gd`.
 *
 * Security law:
 * - A `src: "tg"` name is ALWAYS rendered as `"<name> · Telegram"` (never a
 *   chain identity, never matched against LAU names, check-mark badges stripped).
 * - Outgoing game text has HTML/Markdown stripped and links/mentions/commands
 *   defanged before leaving the client/server.
 */

import {
  C_TG,
  C_TG_PREFS,
  NAME_MAX_CHARS,
  S_TG,
  S_TG_HISTORY,
  S_TG_STATUS,
  cleanText,
  cleanWallet,
  flagOf,
  intOf,
  jsonMsg,
  shortWallet,
  strOf,
} from "./proto";
import { EVENT_PLACES, boardTitle, grouped, type ActivityEvent } from "./events";

export const TG_FEATURE = "telegram";
export const TG_HISTORY = 50;
export const TG_TEXT_MAX = 280;
export const TG_NAME_MAX = 32;
export const TG_OUT_MAX = 200;
export const TG_SOURCES = ["tg", "game", "bot"] as const;
export const TG_DOWNLOAD_URL = "https://enterdysnomia.com/download";
export const TG_BOT_NAME = "Dysnomia game";
export const TG_GROUP = "Sunny's Pub";

export const TG_BADGE_MARKS = ["✓", "✔", "☑", "✅", "🗸"] as const;

export const TG_PLACEHOLDERS: ReadonlyArray<readonly [string, string]> = [
  ["photo", "[photo]"],
  ["sticker", "[sticker]"],
  ["animation", "[GIF]"],
  ["video_note", "[video message]"],
  ["video", "[video]"],
  ["voice", "[voice message]"],
  ["audio", "[audio]"],
  ["document", "[file]"],
  ["poll", "[poll]"],
  ["venue", "[place]"],
  ["location", "[location]"],
  ["contact", "[contact]"],
  ["dice", "[dice]"],
  ["game", "[game]"],
  ["story", "[story]"],
];

export const TG_MOMENT_KINDS = [
  "result",
  "record",
  "daily_record",
  "join",
  "arrive",
  "place",
] as const;

export type TgSource = (typeof TG_SOURCES)[number];

export interface TgLine {
  readonly id: number;
  readonly src: TgSource;
  readonly from: string;
  readonly text: string;
  readonly ts: number;
  readonly edited: boolean;
  readonly wallet?: string;
}

export interface TgStatus {
  readonly what: "send" | "prefs";
  readonly ok: boolean;
  readonly error: string;
  readonly retryS: number;
  readonly code: string;
  readonly moments: boolean;
}

const SOURCE_SET: ReadonlySet<string> = new Set(TG_SOURCES);
const MOMENT_KIND_SET: ReadonlySet<string> = new Set(TG_MOMENT_KINDS);

// --- Wire framing ------------------------------------------------------------

export function tgSendMsg(text: string): Uint8Array {
  return jsonMsg(C_TG, { text });
}

export function tgPrefsMsg(moments: boolean): Uint8Array {
  return jsonMsg(C_TG_PREFS, { moments });
}

export function tgLineMsg(line: Record<string, unknown>): Uint8Array {
  return jsonMsg(S_TG, { line });
}

export function tgHistoryMsg(lines: ReadonlyArray<Record<string, unknown>>): Uint8Array {
  return jsonMsg(S_TG_HISTORY, { lines });
}

export function tgStatusMsg(d: Record<string, unknown>): Uint8Array {
  return jsonMsg(S_TG_STATUS, d);
}

// --- Telegram → Game ---------------------------------------------------------

export function clipText(s: string, n: number): string {
  const pts = Array.from(s);
  if (pts.length <= n) {
    return s;
  }
  return `${pts.slice(0, Math.max(0, n - 1)).join("").trim()}…`;
}

export function tgDisplayName(msg: Record<string, unknown>): string {
  let n = "";
  const sc = msg["sender_chat"];
  const fr = msg["from"];
  if (sc !== null && typeof sc === "object" && !Array.isArray(sc)) {
    n = strOf((sc as Record<string, unknown>)["title"]);
  } else if (fr !== null && typeof fr === "object" && !Array.isArray(fr)) {
    const f = fr as Record<string, unknown>;
    n = `${strOf(f["first_name"])} ${strOf(f["last_name"])}`.trim();
    if (cleanText(n, TG_NAME_MAX) === "") {
      n = strOf(f["username"]);
    }
  }
  for (const m of TG_BADGE_MARKS) {
    n = n.replaceAll(m, "");
  }
  n = cleanText(n, TG_NAME_MAX);
  return n !== "" ? n : "someone";
}

export function tgPlaceholder(msg: Record<string, unknown>): string {
  for (const [key, label] of TG_PLACEHOLDERS) {
    if (Object.hasOwn(msg, key)) {
      if (key === "sticker") {
        const st = msg["sticker"];
        if (st !== null && typeof st === "object" && !Array.isArray(st)) {
          const emoji = cleanText(strOf((st as Record<string, unknown>)["emoji"]), 4);
          return emoji !== "" ? `[sticker ${emoji}]` : "[sticker]";
        }
      }
      return label;
    }
  }
  return "";
}

export function tgLineFromMessage(
  msg: Record<string, unknown>,
  edited: boolean = false,
): TgLine | null {
  const id = intOf(msg["message_id"], 0);
  if (id <= 0) {
    return null;
  }
  let text = strOf(msg["text"]);
  if (text === "") {
    const ph = tgPlaceholder(msg);
    if (ph === "") {
      return null;
    }
    const cap = strOf(msg["caption"]);
    text = cap !== "" ? `${ph} ${cap}` : ph;
  }
  text = clipText(cleanText(text, TG_TEXT_MAX * 4), TG_TEXT_MAX);
  if (text === "") {
    return null;
  }
  let ts = edited ? intOf(msg["edit_date"], 0) : 0;
  if (ts <= 0) {
    ts = intOf(msg["date"], 0);
  }
  return {
    id,
    src: "tg",
    from: tgDisplayName(msg),
    text,
    ts: Math.max(0, ts),
    edited,
  };
}

export function cleanTgLine(raw: unknown): TgLine | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const d = raw as Record<string, unknown>;
  const src = strOf(d["src"]);
  const id = intOf(d["id"], 0);
  if (!SOURCE_SET.has(src) || id <= 0) {
    return null;
  }
  const text = clipText(cleanText(strOf(d["text"]), TG_TEXT_MAX * 4), TG_TEXT_MAX);
  if (text === "") {
    return null;
  }
  let from = strOf(d["from"]);
  for (const m of TG_BADGE_MARKS) {
    from = from.replaceAll(m, "");
  }
  const base = {
    id,
    src: src as TgSource,
    from: cleanText(from, TG_NAME_MAX),
    text,
    ts: Math.max(0, intOf(d["ts"], 0)),
    edited: flagOf(d["edited"]),
  };
  if (src === "game") {
    const wallet = cleanWallet(strOf(d["wallet"]));
    if (wallet === "") {
      return null;
    }
    return { ...base, wallet };
  }
  return base;
}

export function tgSpeaker(line: TgLine, chainName?: (wallet: string) => string): string {
  switch (line.src) {
    case "tg":
      return `${line.from !== "" ? line.from : "someone"} · Telegram`;
    case "game": {
      const w = line.wallet ?? "";
      const nm = chainName ? chainName(w) : shortWallet(w);
      return `${nm} (in game)`;
    }
    case "bot":
      return `${TG_BOT_NAME} · Telegram`;
  }
}

export function mergeTgLine(
  lines: readonly TgLine[],
  nextLine: TgLine,
  cap: number = TG_HISTORY,
): TgLine[] {
  const out = [...lines];
  for (let i = 0; i < out.length; i++) {
    const cur = out[i]!;
    if (cur.id === nextLine.id && cur.src === nextLine.src) {
      out[i] = nextLine;
      return out;
    }
  }
  out.push(nextLine);
  while (out.length > cap) {
    out.shift();
  }
  return out;
}

export function tgClock(ts: number): string {
  if (ts <= 0) {
    return "";
  }
  const d = new Date(Math.trunc(ts) * 1000);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

// --- Game → Telegram safety (strip markup + defang links/mentions/commands) --

export function stripMarkup(input: string): string {
  let s = input.replace(/<\/?[A-Za-z][^<>]{0,80}>/g, "");
  s = s.replace(/\[([^\]]{0,200})\]\(([^)]{0,300})\)/g, "$1 ($2)");
  for (const m of ["**", "__", "||", "```", "`", "~", "*"]) {
    s = s.replaceAll(m, "");
  }
  return s;
}

/** Defangs schemes, domain dots, `@mentions`, and `/commands`. Idempotent. */
export function neutralise(input: string): string {
  let s = input.replace(/(?<!\[):\/\//gu, "[://]");
  s = s.replace(/(?<=[\p{L}\p{N}])\.(?=\p{L})/gu, "[.]");
  s = s.replace(/@(?=[\p{L}\p{N}_])/gu, "@ ");
  s = s.replace(/(^|\s)\/(?=\p{L})/gu, "$1/ ");
  return s;
}

export function outgoingText(text: string): string {
  const t = cleanText(stripMarkup(cleanText(text, TG_OUT_MAX * 2)), TG_OUT_MAX * 2);
  return clipText(neutralise(t), TG_OUT_MAX + 40).trim();
}

export function formatOutgoing(name: string, text: string): string {
  const n = neutralise(cleanText(stripMarkup(name), NAME_MAX_CHARS + 8));
  return `${n !== "" ? n : "someone"} (in game): ${outgoingText(text)}`;
}

export function maskToken(s: string, token: string): string {
  if (token === "") {
    return s;
  }
  let out = s.replaceAll(token, "<bot token>");
  const colon = token.indexOf(":");
  if (colon > 0 && token.length - colon > 8) {
    out = out.replaceAll(token.slice(colon + 1), "<bot token>");
  }
  return out;
}

export interface TgMomentContext {
  readonly name?: (wallet: string) => string;
  readonly place?: (room: string) => string;
  readonly game?: (gameId: string) => string;
}

export function tgMoment(ev: Partial<ActivityEvent>, ctx: TgMomentContext = {}): string {
  const k = ev.k ?? "";
  if (!MOMENT_KIND_SET.has(k)) {
    return "";
  }
  const w = ev.w ?? "";
  const w2 = ev.w2 ?? "";
  if (w === "" || ((k === "result" || k === "join") && w2 === "")) {
    return "";
  }
  const who = (wallet: string): string =>
    neutralise(cleanText(ctx.name ? ctx.name(wallet) : shortWallet(wallet), NAME_MAX_CHARS + 8));
  const where = (room: string): string => {
    const r = room.split("/")[0] ?? "";
    if (r === "") return "a QING";
    return neutralise(cleanText(ctx.place ? ctx.place(r) : shortWallet(r), 40));
  };
  const game = (g: string): string =>
    neutralise(cleanText(ctx.game ? ctx.game(g) : g, 40));

  const a = who(w);
  const room = ev.room ?? "";
  const stake = ev.stake ?? "";

  switch (k) {
    case "result": {
      const b = who(w2);
      if (ev.push) {
        return `${a} and ${b} drew at ${game(ev.game ?? "")}`;
      }
      let st = "";
      if (stake !== "" && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(stake)) {
        const paid = Boolean(ev.paid) && (ev.paid_block ?? 0) > 0;
        st = paid
          ? ` (${stake} Ⓐ ✓ paid, block ${grouped(ev.paid_block ?? 0)})`
          : ` (${stake} Ⓐ stake, honour-bound)`;
      }
      return `${a} beat ${b} at ${game(ev.game ?? "")}${st}`;
    }
    case "record":
      return `${a} set a new #1 on ${neutralise(boardTitle(ev.board ?? ""))}: ${grouped(Math.max(0, ev.score ?? 0))}${ev.verified ? " ✓" : ""}`;
    case "daily_record": {
      const what = ev.game ?? "";
      const title = what !== "" ? game(what) : neutralise(boardTitle(ev.board ?? ""));
      return `${a} set today's best at ${title}: ${grouped(Math.max(0, ev.score ?? 0))}${ev.verified ? " ✓" : ""}`;
    }
    case "join":
      return `${a} is on the way to join ${who(w2)} at ${where(room)}`;
    case "arrive":
      return `${a} arrived in ${where(room)}`;
    case "place": {
      const pl = EVENT_PLACES[ev.place ?? ""] ?? "";
      if (pl === "") return "";
      return `${a} walked into ${pl} at ${where(room)}`;
    }
    default:
      return "";
  }
}

export function tgDigestText(lines: readonly string[]): string {
  return [
    "From the Dysnomia game:",
    ...lines.map((l) => `• ${l}`),
    `Open the game: ${TG_DOWNLOAD_URL}`,
  ].join("\n");
}

export const NetTg = {
  C_TG,
  C_TG_PREFS,
  S_TG,
  S_TG_HISTORY,
  S_TG_STATUS,
  FEATURE: TG_FEATURE,
  HISTORY: TG_HISTORY,
  TEXT_MAX: TG_TEXT_MAX,
  NAME_MAX: TG_NAME_MAX,
  OUT_MAX: TG_OUT_MAX,
  SOURCES: TG_SOURCES,
  DOWNLOAD_URL: TG_DOWNLOAD_URL,
  BOT_NAME: TG_BOT_NAME,
  GROUP: TG_GROUP,
  BADGE_MARKS: TG_BADGE_MARKS,
  sendMsg: tgSendMsg,
  prefsMsg: tgPrefsMsg,
  lineMsg: tgLineMsg,
  historyMsg: tgHistoryMsg,
  statusMsg: tgStatusMsg,
  clip: clipText,
  displayName: tgDisplayName,
  placeholder: tgPlaceholder,
  lineFromMessage: tgLineFromMessage,
  cleanLine: cleanTgLine,
  speaker: tgSpeaker,
  merge: mergeTgLine,
  clock: tgClock,
  stripMarkup,
  neutralise,
  outgoingText,
  outgoing: formatOutgoing,
  mask: maskToken,
  moment: tgMoment,
  digestText: tgDigestText,
} as const;
