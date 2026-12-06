/**
 * Daily Challenge & `NetDaily` Protocol Parity — exact port of:
 *  - `dysnomia-game/scripts/games/daily/daily_challenge.gd`
 *  - `dysnomia-game/scripts/games/daily/daily_seed.gd`
 *  - `dysnomia-game/scripts/games/daily/daily_local.gd`
 *  - `dysnomia-game/scripts/net/net_daily.gd`
 *
 * STANDING LAWS (AGENTS.md §3.2, §3.3, §3.12):
 *  - Feature-gate `C_DAILY_*` packets by `client.hasDaily()`.
 *  - Never fabricate a daily seed: unread/failed chain reads report `"failed"` / `"—"`
 *    and restrict runs to practice only.
 *  - Never trust server-supplied player names on board rows; resolve every row wallet
 *    through `LauNameResolver`.
 */

import type { PublicClient } from "viem";
import { cleanText, cleanWallet, flagOf, intOf, isHex, strOf } from "@/net/proto";
import { grouped } from "@/net/events";
import { sha256HexLower } from "./poolSim";

export const DAILY_GAMES = [
  "entropy_drift",
  "void_lanes",
  "bar_raiser",
  "motzkin_sieve",
  "qing_orbit",
  "yue_courier",
] as const;

export type DailyGameId = (typeof DAILY_GAMES)[number];

export const PLAYABLE_ARCADE_GAMES = [
  "void_lanes",
  "bar_raiser",
  "entropy_drift",
  "motzkin_sieve",
  "qing_orbit",
  "yue_courier",
] as const;

export type PlayableArcadeGameId = (typeof PLAYABLE_ARCADE_GAMES)[number];

export const BONUS_ARCADE_GAMES = [
  "pact_forge",
  "folklore_duel",
] as const;

export type BonusArcadeGameId = (typeof BONUS_ARCADE_GAMES)[number];

export const FOLKLORE_GAME_CARTRIDGES = [
  "cart_sweep",
  "cart_bounce",
  "cart_odometer",
  "cart_static",
  "cart_long_trail",
] as const;

export type FolkloreGameCartridgeId = (typeof FOLKLORE_GAME_CARTRIDGES)[number];

export const FOLKLORE_SPRITE_CARTRIDGES = [
  "cart_corner",
  "cart_frame",
  "cart_entropy_e",
  "cart_bolt",
  "cart_heart",
  "cart_target",
] as const;

export type FolkloreSpriteCartridgeId = (typeof FOLKLORE_SPRITE_CARTRIDGES)[number];

export type FolkloreCartridgeId = FolkloreGameCartridgeId | FolkloreSpriteCartridgeId;

/** Complete 19-cabinet Rave Arcade roster (all natively runnable in the 320×240 browser CRT!). */
export const ALL_ARCADE_CABINETS = [
  ...PLAYABLE_ARCADE_GAMES,
  ...BONUS_ARCADE_GAMES,
  ...FOLKLORE_GAME_CARTRIDGES,
  ...FOLKLORE_SPRITE_CARTRIDGES,
] as const;

export type ArcadeCabinetId = (typeof ALL_ARCADE_CABINETS)[number];

export const DAILY_ATTEMPTS = 3;
export const DAILY_DAY_S = 86_400;
export const DAILY_BOARD_PREFIX = "daily:";
export const DAILY_BOARD_SHOW = 10;
export const DAILY_GRACE_S = 600;
export const DAILY_MAX_STEPS = 72_000;
export const DAILY_MAX_LOG_CHARS = 12_000;
export const DAILY_LOG_VERSION = "v1";

export type ArcadeCabinetKind = "daily" | "bonus" | "cart_game" | "cart_sprite";

export interface ArcadeCatalogMeta {
  readonly id: ArcadeCabinetId;
  readonly title: string;
  readonly blurb: string;
  readonly controls: string;
  readonly playableInBrowser: boolean;
  readonly kind: ArcadeCabinetKind;
  readonly accentHex: string;
  readonly cartFile?: string;
}

export const ARCADE_GAME_CATALOG: Readonly<Record<string, ArcadeCatalogMeta>> = {
  void_lanes: {
    id: "void_lanes",
    title: "Void Lanes",
    blurb: "Catch true chat lines; dodge or flag the imposters. Fire: flag.",
    controls: "←/→ or A/D switch lane · Space/Fire flag imposter",
    playableInBrowser: true,
    kind: "daily",
    accentHex: "#ff66d9",
  },
  bar_raiser: {
    id: "bar_raiser",
    title: "Bar Raiser",
    blurb: "Hold fire to grow the Hypobar; release on the gold Epibar mark.",
    controls: "Hold Space/Click to pour · Release on gold Epibar mark",
    playableInBrowser: true,
    kind: "daily",
    accentHex: "#ffd36b",
  },
  entropy_drift: {
    id: "entropy_drift",
    title: "Entropy Drift",
    blurb: "Steer the probe, grab gold Fornax motes, dodge shards. Fire: pulse.",
    controls: "WASD / Arrows steer probe · Space/Fire shatter pulse",
    playableInBrowser: true,
    kind: "daily",
    accentHex: "#7fe9ff",
  },
  motzkin_sieve: {
    id: "motzkin_sieve",
    title: "Motzkin Sieve",
    blurb: "Shoot composites into prime shards; let primes through. Fire: bolt.",
    controls: "←/→ or A/D slide sieve · Space/Fire shoot composites (catch primes & gold shards)",
    playableInBrowser: true,
    kind: "daily",
    accentHex: "#9b8cff",
  },
  qing_orbit: {
    id: "qing_orbit",
    title: "Qing Orbit",
    blurb: "Ride the QING's rings for Ⓐ; dodge Void rifts. Fire: Hong dash.",
    controls: "←/→ change ring · ↑/↓ throttle/brake · Space/Fire Hong dash",
    playableInBrowser: true,
    kind: "daily",
    accentHex: "#5ef2b6",
  },
  yue_courier: {
    id: "yue_courier",
    title: "YUE Courier",
    blurb: "Carry YUE pad to pad before time runs out; dodge Void wisps. Fire: Hong pulse.",
    controls: "WASD / Arrows move 8-way · Space/Fire Hong pulse stuns wisps",
    playableInBrowser: true,
    kind: "daily",
    accentHex: "#ffb46b",
  },
  pact_forge: {
    id: "pact_forge",
    title: "Pact Forge",
    blurb: "Forge base^signal mod P bit by bit. Up: square · Fire: square × base.",
    controls: "↑ / W = square (bit 0) · Space / Fire = square × base (bit 1)",
    playableInBrowser: true,
    kind: "bonus",
    accentHex: "#9dff7a",
  },
  folklore_duel: {
    id: "folklore_duel",
    title: "Folklore Duel",
    blurb: "NoNukes partners as folklore cards. Pick a stat, beat the Folklore. Game stats, not chain data.",
    controls: "←/→ or A/D select GRIT/LORE/LUCK · Space/Fire play stat",
    playableInBrowser: true,
    kind: "bonus",
    accentHex: "#ff9be6",
  },
  cart_sweep: {
    id: "cart_sweep",
    title: "Sweep",
    blurb: "A scan line sweeps down the screen forever: an indirect pointer walks the framebuffer row by row.",
    controls: "Folklore 6502 CPU · Arrows & Fire mapped to $E200",
    playableInBrowser: true,
    kind: "cart_game",
    accentHex: "#00f2fe",
    cartFile: "sweep.fkc",
  },
  cart_bounce: {
    id: "cart_bounce",
    title: "Bounce",
    blurb: "A block bounces inside a walled court. Drawn and erased with EOR so it never damages the walls.",
    controls: "Folklore 6502 CPU · Arrows & Fire mapped to $E200",
    playableInBrowser: true,
    kind: "cart_game",
    accentHex: "#00f2fe",
    cartFile: "bounce.fkc",
  },
  cart_odometer: {
    id: "cart_odometer",
    title: "Odometer",
    blurb: "A 48-bit counter counts up in binary across the middle of a framed screen; carries ripple left.",
    controls: "Folklore 6502 CPU · Arrows & Fire mapped to $E200",
    playableInBrowser: true,
    kind: "cart_game",
    accentHex: "#00f2fe",
    cartFile: "odometer.fkc",
  },
  cart_static: {
    id: "cart_static",
    title: "Static",
    blurb: "Snow: a 16-bit shift-register random generator flips one pixel at a time, forever.",
    controls: "Folklore 6502 CPU · Arrows & Fire mapped to $E200",
    playableInBrowser: true,
    kind: "cart_game",
    accentHex: "#00f2fe",
    cartFile: "static.fkc",
  },
  cart_long_trail: {
    id: "cart_long_trail",
    title: "Long Trail",
    blurb: "Steer the wagon between three ruts past the rocks; every step west is a mile.",
    controls: "↑/↓ or W/S change rut · Space/Fire action ($E200)",
    playableInBrowser: true,
    kind: "cart_game",
    accentHex: "#00f2fe",
    cartFile: "long-trail.fkc",
  },
  cart_corner: {
    id: "cart_corner",
    title: "Corner Pixel",
    blurb: "The worked example from the Folklore spec — one lit pixel, top-left.",
    controls: "Folklore 6502 Sprite Cartridge (Art Exhibition · 1 px)",
    playableInBrowser: true,
    kind: "cart_sprite",
    accentHex: "#00f2fe",
    cartFile: "corner.fkc",
  },
  cart_frame: {
    id: "cart_frame",
    title: "Frame",
    blurb: "A bare 64×64 border — the smallest full-screen Folklore cartridge.",
    controls: "Folklore 6502 Sprite Cartridge (Art Exhibition · 252 px)",
    playableInBrowser: true,
    kind: "cart_sprite",
    accentHex: "#00f2fe",
    cartFile: "frame.fkc",
  },
  cart_entropy_e: {
    id: "cart_entropy_e",
    title: "Entropy E",
    blurb: "Bordered box, diagonal, and a chunky E — exercises many 6502 stores.",
    controls: "Folklore 6502 Sprite Cartridge (Art Exhibition · 415 px)",
    playableInBrowser: true,
    kind: "cart_sprite",
    accentHex: "#00f2fe",
    cartFile: "entropy-e.fkc",
  },
  cart_bolt: {
    id: "cart_bolt",
    title: "Bolt",
    blurb: "The entropy lightning mark, rasterized for the Folklore framebuffer.",
    controls: "Folklore 6502 Sprite Cartridge (Art Exhibition · 1,025 px)",
    playableInBrowser: true,
    kind: "cart_sprite",
    accentHex: "#00f2fe",
    cartFile: "bolt.fkc",
  },
  cart_heart: {
    id: "cart_heart",
    title: "Heart",
    blurb: "A filled heart — provenance you can hold.",
    controls: "Folklore 6502 Sprite Cartridge (Art Exhibition · 1,019 px)",
    playableInBrowser: true,
    kind: "cart_sprite",
    accentHex: "#00f2fe",
    cartFile: "heart.fkc",
  },
  cart_target: {
    id: "cart_target",
    title: "Target",
    blurb: "Concentric rings + bullseye — a calibration cartridge.",
    controls: "Folklore 6502 Sprite Cartridge (Art Exhibition · 737 px)",
    playableInBrowser: true,
    kind: "cart_sprite",
    accentHex: "#00f2fe",
    cartFile: "target.fkc",
  },
};

export function isPlayableArcadeGame(id: string): id is PlayableArcadeGameId {
  return (
    id === "void_lanes" ||
    id === "bar_raiser" ||
    id === "entropy_drift" ||
    id === "motzkin_sieve" ||
    id === "qing_orbit" ||
    id === "yue_courier"
  );
}

export function isArcadeCabinetId(id: string): id is ArcadeCabinetId {
  return Object.prototype.hasOwnProperty.call(ARCADE_GAME_CATALOG, id);
}

export function isCartridgeCabinetId(id: string): id is FolkloreCartridgeId {
  const entry = ARCADE_GAME_CATALOG[id];
  return entry !== undefined && (entry.kind === "cart_game" || entry.kind === "cart_sprite");
}

export function isSpriteCartridgeId(id: string): id is FolkloreSpriteCartridgeId {
  return ARCADE_GAME_CATALOG[id]?.kind === "cart_sprite";
}

function posmod(a: number, m: number): number {
  return ((a % m) + m) % m;
}

// --- UTC Day Math (`daily_challenge.gd`) -------------------------------------

/** `"2026-11-27"` for a unix second (UTC). */
export function dayOf(unixS: number): string {
  const d = new Date(Math.trunc(unixS) * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${String(y).padStart(4, "0")}-${m}-${day}`;
}

export function todayUtc(nowMs: number = Date.now()): string {
  return dayOf(Math.floor(nowMs / 1000));
}

export function validDay(day: string): boolean {
  if (day.length !== 10 || day[4] !== "-" || day[7] !== "-") return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const y = Number.parseInt(day.slice(0, 4), 10);
  const m = Number.parseInt(day.slice(5, 7), 10);
  const d = Number.parseInt(day.slice(8, 10), 10);
  if (y < 1970 || m < 1 || m > 12 || d < 1) return false;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const dim = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]!;
  return d <= dim;
}

/** Unix second of 00:00 UTC on `day` (`"YYYY-MM-DD"`); `-1` if malformed. */
export function dayStart(day: string): number {
  if (!validDay(day)) return -1;
  const y = Number.parseInt(day.slice(0, 4), 10);
  const m = Number.parseInt(day.slice(5, 7), 10);
  const d = Number.parseInt(day.slice(8, 10), 10);
  return Math.floor(Date.UTC(y, m - 1, d, 0, 0, 0) / 1000);
}

export function prevDay(day: string): string {
  const t = dayStart(day);
  return t >= 0 ? dayOf(t - DAILY_DAY_S) : "";
}

export function nextDay(day: string): string {
  const t = dayStart(day);
  return t >= 0 ? dayOf(t + DAILY_DAY_S) : "";
}

export function secondsSinceMidnight(unixS: number): number {
  return posmod(Math.trunc(unixS), DAILY_DAY_S);
}

export function secondsLeftInDay(unixS: number): number {
  return DAILY_DAY_S - secondsSinceMidnight(unixS);
}

export function leftText(unixS: number): string {
  const s = secondsLeftInDay(unixS);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h} h ${String(m).padStart(2, "0")} min left`;
  if (m > 0) return `${m} min left`;
  return "under a minute left";
}

export function dayNumber(day: string): number {
  const t = dayStart(day);
  return t >= 0 ? Math.floor(t / DAILY_DAY_S) : -1;
}

export function acceptDay(claimed: string, nowUnixS: number): string {
  const today = dayOf(nowUnixS);
  if (claimed === today) return today;
  if (claimed === prevDay(today) && secondsSinceMidnight(nowUnixS) <= DAILY_GRACE_S) {
    return claimed;
  }
  return "";
}

export function gameForDay(day: string): DailyGameId | "" {
  const n = dayNumber(day);
  return n >= 0 ? DAILY_GAMES[posmod(n, DAILY_GAMES.length)]! : "";
}

export function dailyTitleOf(gameId: string): string {
  const entry = ARCADE_GAME_CATALOG[gameId];
  if (entry) return entry.title;
  return gameId
    .replaceAll("_", " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function validBlockHash(h: string): boolean {
  return h.length === 66 && h.startsWith("0x") && isHex(h.slice(2));
}

/** Exact `DailyChallenge.seed_from_hash(day, hash_hex)`: first 12 hex digits of SHA-256. */
export function seedFromHash(day: string, hashHex: string): number {
  const h = hashHex.trim().toLowerCase();
  if (!validBlockHash(h) || !validDay(day)) return -1;
  return Number.parseInt(sha256HexLower(`daily:${day}:${h}`).slice(0, 12), 16);
}

export function practiceSeed(day: string, n: number): number {
  return Number.parseInt(sha256HexLower(`practice:${day}:${Math.trunc(n)}`).slice(0, 12), 16);
}

export function dailyBoardId(day: string): string {
  return `${DAILY_BOARD_PREFIX}${day}`;
}

export function isDailyBoard(board: string): boolean {
  return board.startsWith(DAILY_BOARD_PREFIX) && validDay(board.slice(DAILY_BOARD_PREFIX.length));
}

export interface DailySeedState {
  readonly state: "checking" | "ok" | "failed";
  readonly day: string;
  readonly block?: number;
  readonly hash?: string;
  readonly timestamp?: number;
  readonly seed?: number;
  readonly error?: string;
}

export function dailySeedText(state: DailySeedState): string {
  if (state.state === "ok" && state.hash) {
    return `seed: block #${grouped(state.block ?? 0)} · ${state.hash.slice(0, 8)}…${state.hash.slice(-4)} (first block ≥ 00:00 UTC)`;
  }
  if (state.state === "failed") {
    return "seed: — (the day's first block could not be read; practice only)";
  }
  return "seed: checking… (the day's first block)";
}

export function attemptsLeft(used: number): number {
  return Math.max(0, DAILY_ATTEMPTS - Math.trunc(used));
}

export function streakAfter(last: string, streak: number, today: string): readonly [string, number] {
  if (last === today) return [today, Math.max(1, streak)];
  if (last !== "" && nextDay(last) === today) return [today, streak + 1];
  return [today, 1];
}

export function streakNow(last: string, streak: number, today: string): number {
  if (last === today || (last !== "" && nextDay(last) === today)) return streak;
  return 0;
}

// --- Pure RFC-4648 Base64 & Run-Length Input Log Codec -----------------------

const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_LOOKUP = new Int8Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i;
}

function bytesToBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const hasB = i + 1 < bytes.length;
    const hasC = i + 2 < bytes.length;
    const b = hasB ? bytes[i + 1]! : 0;
    const c = hasC ? bytes[i + 2]! : 0;
    const triple = (a << 16) | (b << 8) | c;
    out += B64_ALPHABET[(triple >>> 18) & 0x3f]!;
    out += B64_ALPHABET[(triple >>> 12) & 0x3f]!;
    out += hasB ? B64_ALPHABET[(triple >>> 6) & 0x3f]! : "=";
    out += hasC ? B64_ALPHABET[triple & 0x3f]! : "=";
  }
  return out;
}

function base64ToBytes(text: string): Uint8Array | null {
  if (text.length === 0) return new Uint8Array(0);
  if (text.length % 4 !== 0) return null;
  const out: number[] = [];
  for (let i = 0; i < text.length; i += 4) {
    const c0 = text.charCodeAt(i);
    const c1 = text.charCodeAt(i + 1);
    const c2 = text.charCodeAt(i + 2);
    const c3 = text.charCodeAt(i + 3);
    if (c0 >= 128 || c1 >= 128 || c2 >= 128 || c3 >= 128) return null;
    const v0 = B64_LOOKUP[c0]!;
    const v1 = B64_LOOKUP[c1]!;
    const p2 = c2 === 61; // '='
    const p3 = c3 === 61;
    if (v0 < 0 || v1 < 0) return null;
    if (p2 && !p3) return null;
    if ((p2 || p3) && i + 4 < text.length) return null;
    const v2 = p2 ? 0 : B64_LOOKUP[c2]!;
    const v3 = p3 ? 0 : B64_LOOKUP[c3]!;
    if (v2 < 0 || v3 < 0) return null;
    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out.push((triple >>> 16) & 0xff);
    if (!p2) out.push((triple >>> 8) & 0xff);
    if (!p3) out.push(triple & 0xff);
  }
  return Uint8Array.from(out);
}

/**
 * Exact parity with `DailyChallenge.encode_log(start_held, steps)`
 * (`daily_challenge.gd:230`): `"v1:<start>:<base64 RLE [bits][varint]>"`.
 */
export function encodeInputLog(startHeld: number, steps: Uint8Array | readonly number[]): string {
  const buf: number[] = [];
  let i = 0;
  while (i < steps.length) {
    const b = steps[i]! & 0x1f;
    let n = 1;
    while (i + n < steps.length && (steps[i + n]! & 0x1f) === b) {
      n += 1;
    }
    buf.push(b);
    let v = n;
    while (v >= 0x80) {
      buf.push((v & 0x7f) | 0x80);
      v >>>= 7;
    }
    buf.push(v);
    i += n;
  }
  const b64 = buf.length > 0 ? bytesToBase64(Uint8Array.from(buf)) : "";
  return `${DAILY_LOG_VERSION}:${startHeld & 0x1f}:${b64}`;
}

export type DecodedInputLog =
  | { readonly ok: true; readonly start: number; readonly steps: Uint8Array }
  | { readonly ok: false; readonly error: string };

/** Exact parity with `DailyChallenge.decode_log(text, max_steps)`. */
export function decodeInputLog(
  text: string,
  maxSteps: number = DAILY_MAX_STEPS,
): DecodedInputLog {
  if (text.length > DAILY_MAX_LOG_CHARS + 16) {
    return { ok: false, error: "input log too long" };
  }
  const parts = text.split(":");
  if (parts.length !== 3 || parts[0] !== DAILY_LOG_VERSION || !/^\d+$/.test(parts[1]!)) {
    return { ok: false, error: "malformed input log" };
  }
  const start = Number.parseInt(parts[1]!, 10);
  if (start < 0 || start > 0x1f) {
    return { ok: false, error: "malformed input log" };
  }
  const payload = parts[2]!;
  let raw: Uint8Array = new Uint8Array(0);
  if (payload !== "") {
    if (!/^[A-Za-z0-9+/=]+$/.test(payload)) {
      return { ok: false, error: "malformed input log" };
    }
    const decoded = base64ToBytes(payload);
    if (!decoded || decoded.length === 0) {
      return { ok: false, error: "malformed input log" };
    }
    raw = decoded;
  }

  const runs: Array<{ readonly b: number; readonly n: number }> = [];
  let total = 0;
  let i = 0;
  while (i < raw.length) {
    const b = raw[i]!;
    if (b > 0x1f) {
      return { ok: false, error: "malformed input log" };
    }
    i += 1;
    let n = 0;
    let shift = 0;
    while (true) {
      if (i >= raw.length || shift > 21) {
        return { ok: false, error: "malformed input log" };
      }
      const c = raw[i]!;
      i += 1;
      n |= (c & 0x7f) << shift;
      shift += 7;
      if (c < 0x80) break;
    }
    if (n <= 0) {
      return { ok: false, error: "malformed input log" };
    }
    if (total + n > maxSteps) {
      return { ok: false, error: `run longer than ${maxSteps} steps` };
    }
    runs.push({ b, n });
    total += n;
  }

  const steps = new Uint8Array(total);
  let pos = 0;
  for (const run of runs) {
    steps.fill(run.b, pos, pos + run.n);
    pos += run.n;
  }
  return { ok: true, start, steps };
}

// --- Pure Block-Timestamp Search (`DailyChallenge.Search`) -------------------

export class DailyBlockSearch {
  readonly target: number;
  lo = -1;
  loTs = 0;
  hi = -1;
  hiTs = 0;
  reads = 0;
  done = false;
  found = -1;
  error = "";
  private bisect = false;
  static readonly MAX_READS = 80;

  constructor(targetUnixS: number, headNumber: number, headTs: number) {
    this.target = Math.trunc(targetUnixS);
    if (headTs < this.target) {
      this.done = true;
      this.error = "no block at or after 00:00 UTC yet";
      return;
    }
    this.hi = Math.trunc(headNumber);
    this.hiTs = Math.trunc(headTs);
    if (this.hi === 0) {
      this.done = true;
      this.found = 0;
    }
  }

  next(): number {
    if (this.done) return -1;
    if (this.lo < 0) {
      const back = Math.trunc((this.hiTs - this.target) / 10) + 2;
      return Math.max(0, Math.min(this.hi - 1, this.hi - back));
    }
    if (this.hi - this.lo <= 1) return -1;
    let n: number;
    if (this.bisect || this.hiTs <= this.loTs) {
      n = this.lo + Math.trunc((this.hi - this.lo) / 2);
    } else {
      n =
        this.lo +
        Math.trunc(((this.target - this.loTs) * (this.hi - this.lo)) / (this.hiTs - this.loTs));
    }
    this.bisect = !this.bisect;
    return Math.max(this.lo + 1, Math.min(this.hi - 1, n));
  }

  feed(n: number, ts: number): void {
    if (this.done) return;
    this.reads += 1;
    if (ts < this.target) {
      if (n > this.lo) {
        this.lo = n;
        this.loTs = ts;
      }
    } else {
      if (n < this.hi) {
        this.hi = n;
        this.hiTs = ts;
      }
      if (n === 0) {
        this.lo = -1;
        this.done = true;
        this.found = 0;
        return;
      }
    }
    if (this.lo < 0 && ts >= this.target) return;
    if (this.lo >= 0 && this.hi - this.lo <= 1) {
      this.done = true;
      this.found = this.hi;
    } else if (this.reads >= DailyBlockSearch.MAX_READS) {
      this.done = true;
      this.error = "the search did not converge";
    }
  }

  fail(why: string): void {
    this.done = true;
    this.found = -1;
    this.error = why;
  }
}

// --- NetDaily Cleaning & Sorting (`net_daily.gd`) ----------------------------

export interface DailyBoardRow {
  readonly wallet: string;
  readonly score: number;
  readonly verified: boolean;
  readonly check: string;
  readonly attempt: number;
  readonly at: number;
}

export interface CleanDailyBoard {
  readonly ok: boolean;
  readonly error: string;
  readonly day: string;
  readonly game: string;
  readonly rows: readonly DailyBoardRow[];
  readonly seed: {
    readonly state: "ok" | "checking" | "failed" | "";
    readonly block: number;
    readonly hash: string;
  };
  readonly me: {
    readonly rank: number;
    readonly score: number;
    readonly used: number;
    readonly streak: number;
    readonly bestStreak: number;
    readonly signed: boolean;
  };
  readonly yesterday: {
    readonly day: string;
    readonly game: string;
    readonly winner: DailyBoardRow | null;
  };
  readonly leftS: number;
}

const DAILY_GAME_SET: ReadonlySet<string> = new Set(DAILY_GAMES);

export function scoreOf(v: unknown): number {
  if (typeof v === "number") {
    return Number.isFinite(v) && v >= 0 && Math.floor(v) === v && v < 9e15 ? v : -1;
  }
  if (typeof v === "string" && v.length > 0 && v.length <= 18 && /^\d+$/.test(v)) {
    const n = Number(v);
    return Number.isSafeInteger(n) && n >= 0 ? n : -1;
  }
  return -1;
}

export function cleanDailyRow(raw: unknown): DailyBoardRow | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const wallet = cleanWallet(strOf(r["wallet"]));
  const score = scoreOf(r["score"]);
  if (wallet === "" || score < 0) return null;
  return {
    wallet,
    score,
    verified: flagOf(r["verified"]),
    check: cleanText(strOf(r["check"]), 140),
    attempt: Math.max(0, Math.min(99, intOf(r["attempt"], 0))),
    at: Math.max(0, intOf(r["at"], 0)),
  };
}

export function sortDailyRows(rows: readonly DailyBoardRow[]): DailyBoardRow[] {
  return [...rows].sort((a, b) => {
    if (a.score !== b.score) return b.score - a.score;
    if (a.at !== b.at) return a.at - b.at;
    return a.wallet < b.wallet ? -1 : a.wallet > b.wallet ? 1 : 0;
  });
}

export function rankOfWallet(rows: readonly DailyBoardRow[], wallet: string): number {
  const w = wallet.toLowerCase();
  if (w === "") return 0;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i]!.wallet === w) return i + 1;
  }
  return 0;
}

/** Exact client-side sanitization matching `NetDaily.clean_board(b)`. */
export function cleanDailyBoard(raw: Record<string, unknown>): CleanDailyBoard {
  const dayRaw = strOf(raw["day"]);
  const gameRaw = strOf(raw["game"]);
  const rawRows = Array.isArray(raw["rows"]) ? raw["rows"].slice(0, 50) : [];
  const rows: DailyBoardRow[] = [];
  for (const item of rawRows) {
    const c = cleanDailyRow(item);
    if (c) rows.push(c);
  }

  const sd =
    raw["seed"] !== null && typeof raw["seed"] === "object" && !Array.isArray(raw["seed"])
      ? (raw["seed"] as Record<string, unknown>)
      : {};
  const sdStateRaw = strOf(sd["state"]);
  const sdHashRaw = strOf(sd["hash"]).toLowerCase();

  const me =
    raw["me"] !== null && typeof raw["me"] === "object" && !Array.isArray(raw["me"])
      ? (raw["me"] as Record<string, unknown>)
      : {};

  const y =
    raw["yesterday"] !== null && typeof raw["yesterday"] === "object" && !Array.isArray(raw["yesterday"])
      ? (raw["yesterday"] as Record<string, unknown>)
      : {};
  const yDayRaw = strOf(y["day"]);
  const yGameRaw = strOf(y["game"]);

  return {
    ok: flagOf(raw["ok"]),
    error: cleanText(strOf(raw["error"]), 160),
    day: validDay(dayRaw) ? dayRaw : "",
    game: DAILY_GAME_SET.has(gameRaw) ? gameRaw : "",
    rows: sortDailyRows(rows),
    seed: {
      state:
        sdStateRaw === "ok" || sdStateRaw === "checking" || sdStateRaw === "failed"
          ? sdStateRaw
          : "",
      block: Math.max(0, intOf(sd["block"], 0)),
      hash: validBlockHash(sdHashRaw) ? sdHashRaw : "",
    },
    me: {
      rank: Math.max(0, intOf(me["rank"], 0)),
      score: intOf(me["score"], -1),
      used: Math.max(0, Math.min(DAILY_ATTEMPTS, intOf(me["used"], 0))),
      streak: Math.max(0, intOf(me["streak"], 0)),
      bestStreak: Math.max(0, intOf(me["best_streak"], 0)),
      signed: flagOf(me["signed"]),
    },
    yesterday: {
      day: validDay(yDayRaw) ? yDayRaw : "",
      game: DAILY_GAME_SET.has(yGameRaw) ? yGameRaw : "",
      winner: cleanDailyRow(y["winner"]),
    },
    leftS: Math.max(-1, Math.min(DAILY_DAY_S, intOf(raw["left_s"], -1))),
  };
}

// --- DailySeed Finder (read-only PulseChain + localStorage cache) ------------

const DAILY_SEED_STORAGE_KEY = "dys2d:daily-seeds:v1";
const dailySeedMemCache = new Map<string, DailySeedState>();

function loadCachedSeed(day: string): DailySeedState | null {
  const mem = dailySeedMemCache.get(day);
  if (mem && mem.state === "ok") return mem;
  if (typeof window === "undefined" || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(DAILY_SEED_STORAGE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<
      string,
      { block: number; hash: string; timestamp: number }
    >;
    const hit = map[day];
    if (!hit || !validBlockHash(hit.hash)) return null;
    const seed = seedFromHash(day, hit.hash);
    if (seed < 0) return null;
    const st: DailySeedState = {
      state: "ok",
      day,
      block: hit.block,
      hash: hit.hash,
      timestamp: hit.timestamp,
      seed,
    };
    dailySeedMemCache.set(day, st);
    return st;
  } catch {
    return null;
  }
}

function saveCachedSeed(day: string, block: number, hash: string, timestamp: number): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  try {
    const raw = window.localStorage.getItem(DAILY_SEED_STORAGE_KEY);
    const map: Record<string, { block: number; hash: string; timestamp: number }> = raw
      ? (JSON.parse(raw) as Record<string, { block: number; hash: string; timestamp: number }>)
      : {};
    map[day] = { block, hash, timestamp };
    const keys = Object.keys(map).sort();
    if (keys.length > 14) {
      for (const old of keys.slice(0, keys.length - 14)) delete map[old];
    }
    window.localStorage.setItem(DAILY_SEED_STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* ignore */
  }
}

export async function findDailySeedBlock(
  day: string,
  client: PublicClient,
): Promise<DailySeedState> {
  const cached = loadCachedSeed(day);
  if (cached) return cached;

  const target = dayStart(day);
  if (target < 0) {
    return { state: "failed", day, error: "bad day" };
  }

  try {
    const head = await client.getBlock({ blockTag: "latest" });
    if (!head || head.number === null) {
      return { state: "failed", day, error: "latest block could not be read: —" };
    }
    const search = new DailyBlockSearch(target, Number(head.number), Number(head.timestamp));
    while (!search.done) {
      const n = search.next();
      if (n < 0) break;
      const b = await client.getBlock({ blockNumber: BigInt(n) });
      if (!b || b.number === null) {
        search.fail(`block ${n} could not be read: —`);
        break;
      }
      search.feed(Number(b.number), Number(b.timestamp));
    }
    if (search.found < 0) {
      return {
        state: "failed",
        day,
        error: search.error || "the day's first block was not found: —",
      };
    }
    const fb = await client.getBlock({ blockNumber: BigInt(search.found) });
    if (!fb || !fb.hash || Number(fb.timestamp) < target) {
      return { state: "failed", day, error: `block ${search.found} could not be read: —` };
    }
    const hash = fb.hash.toLowerCase();
    const seed = seedFromHash(day, hash);
    if (seed < 0) {
      return { state: "failed", day, error: "invalid block hash: —" };
    }
    const ok: DailySeedState = {
      state: "ok",
      day,
      block: Number(fb.number),
      hash,
      timestamp: Number(fb.timestamp),
      seed,
    };
    dailySeedMemCache.set(day, ok);
    saveCachedSeed(day, ok.block!, hash, ok.timestamp!);
    return ok;
  } catch {
    return { state: "failed", day, error: "PulseChain RPC unavailable: —" };
  }
}

// --- Local Attempts, Bests & Streaks (`DailyLocal` parity) -------------------

const DAILY_LOCAL_STORAGE_KEY = "dys2d:daily-local:v1";

interface LocalDailyData {
  attempts: Record<string, number>; // `${day}|${who}` -> used
  bests: Record<string, number>; // `${day}|${who}|${practice?"p":"s"}` -> best score
  practiceNonce: Record<string, number>; // day -> counter
  streakLast: string;
  streakCount: number;
  bestStreak: number;
}

function readLocalDaily(): LocalDailyData {
  const empty: LocalDailyData = {
    attempts: {},
    bests: {},
    practiceNonce: {},
    streakLast: "",
    streakCount: 0,
    bestStreak: 0,
  };
  if (typeof window === "undefined" || !window.localStorage) return empty;
  try {
    const raw = window.localStorage.getItem(DAILY_LOCAL_STORAGE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<LocalDailyData>;
    return {
      attempts: parsed.attempts && typeof parsed.attempts === "object" ? parsed.attempts : {},
      bests: parsed.bests && typeof parsed.bests === "object" ? parsed.bests : {},
      practiceNonce:
        parsed.practiceNonce && typeof parsed.practiceNonce === "object"
          ? parsed.practiceNonce
          : {},
      streakLast: typeof parsed.streakLast === "string" ? parsed.streakLast : "",
      streakCount: typeof parsed.streakCount === "number" ? parsed.streakCount : 0,
      bestStreak: typeof parsed.bestStreak === "number" ? parsed.bestStreak : 0,
    };
  } catch {
    return empty;
  }
}

function writeLocalDaily(data: LocalDailyData): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  try {
    window.localStorage.setItem(DAILY_LOCAL_STORAGE_KEY, JSON.stringify(data));
  } catch {
    /* ignore */
  }
}

export function localDailySnapshot(day: string, who: string): {
  readonly used: number;
  readonly left: number;
  readonly bestScored: number | null;
  readonly bestPractice: number | null;
  readonly streak: number;
  readonly bestStreak: number;
} {
  const d = readLocalDaily();
  const w = who.toLowerCase() || "guest";
  const used = Math.max(0, Math.min(DAILY_ATTEMPTS, d.attempts[`${day}|${w}`] ?? 0));
  const bs = d.bests[`${day}|${w}|s`];
  const bp = d.bests[`${day}|${w}|p`];
  return {
    used,
    left: attemptsLeft(used),
    bestScored: typeof bs === "number" ? bs : null,
    bestPractice: typeof bp === "number" ? bp : null,
    streak: streakNow(d.streakLast, d.streakCount, day),
    bestStreak: d.bestStreak,
  };
}

export function nextLocalPracticeNonce(day: string): number {
  const d = readLocalDaily();
  const next = (d.practiceNonce[day] ?? 0) + 1;
  d.practiceNonce[day] = next;
  writeLocalDaily(d);
  return next;
}

export function startLocalDailyAttempt(
  day: string,
  who: string,
): { readonly ok: true; readonly attempt: number; readonly left: number } | { readonly ok: false; readonly error: string } {
  const d = readLocalDaily();
  const w = who.toLowerCase() || "guest";
  const key = `${day}|${w}`;
  const used = d.attempts[key] ?? 0;
  if (used >= DAILY_ATTEMPTS) {
    return { ok: false, error: `No scored attempts left for ${day} (${DAILY_ATTEMPTS}/${DAILY_ATTEMPTS} used).` };
  }
  const attempt = used + 1;
  d.attempts[key] = attempt;
  const [nextLast, nextStreak] = streakAfter(d.streakLast, d.streakCount, day);
  d.streakLast = nextLast;
  d.streakCount = nextStreak;
  d.bestStreak = Math.max(d.bestStreak, nextStreak);
  writeLocalDaily(d);
  return { ok: true, attempt, left: attemptsLeft(attempt) };
}

export function syncLocalDailyUsed(day: string, who: string, used: number): void {
  const d = readLocalDaily();
  const w = who.toLowerCase() || "guest";
  const clamped = Math.max(0, Math.min(DAILY_ATTEMPTS, Math.trunc(used)));
  d.attempts[`${day}|${w}`] = Math.max(d.attempts[`${day}|${w}`] ?? 0, clamped);
  writeLocalDaily(d);
}

export function recordLocalDailyScore(
  day: string,
  who: string,
  score: number,
  practice: boolean,
): boolean {
  const d = readLocalDaily();
  const w = who.toLowerCase() || "guest";
  const key = `${day}|${w}|${practice ? "p" : "s"}`;
  const prev = d.bests[key];
  const isBest = prev === undefined || score > prev;
  if (isBest) {
    d.bests[key] = score;
    writeLocalDaily(d);
  }
  return isBest;
}
