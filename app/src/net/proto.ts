/**
 * Binary wire protocol (`NetProto` v1 + `NetBump` + framing + sign-in hygiene)
 * — exact port of `dysnomia-game/scripts/net/net_proto.gd` and `net_bump.gd`.
 *
 * STANDING LAWS (AGENTS.md §3):
 * 1. Binary WebSocket frames ONLY (`Uint8Array`). Never send text frames.
 * 2. 180° Avatar Yaw Convention: wire `yaw = 0` faces South (`+Z`), forward is
 *    `(sin(yaw), 0, cos(yaw))`, and velocity `(dx, dz)` converts to wire yaw via
 *    `Math.atan2(dx, dz)`.
 * 3. Sign-in messages (`personal_sign`) are ALWAYS built locally from connected
 *    host + server name + validated nonce + issued timestamp. Never sign a
 *    server-supplied raw string.
 */

import { TAU } from "@/world/deepField";
import { clamp, fposmod } from "@/world/heightfield";

export const NET_PROTO_VERSION = 1;

// --- Opcodes: Client → Server ------------------------------------------------

export const C_AUTH = 2; // json {wallet, sig, host} | {token}
export const C_JOIN = 3; // json {room, name, head, acc, body}
export const C_STATE = 4; // binary [4][t u16][16 B state] = exact 19 B
export const C_CHAT = 5; // json {text}
export const C_VOICE = 6; // binary [6][seq u16][codec u8][data]
export const C_PING = 7; // binary [7][t u32] = exact 5 B
export const C_LB_SUBMIT = 8; // json {req, board, entry}
export const C_LB_TOP = 9; // json {req, board, n}
export const C_LEAVE = 10; // exact 1 B
export const C_PROFILE = 11; // json {name, head, acc, body}
export const C_INFO = 12; // json {req}
export const C_ONLINE = 13; // json {req}
export const C_INVITE = 14; // json {to, game, stake, room, door}
export const C_ANSWER = 15; // json {id, answer}
export const C_MOVE = 16; // json {match, op, a}
export const C_RESULT = 17; // json {match, winner, digest}

export const C_BUMP = 40; // binary [40][target u16][dir u8][level u8] = exact 5 B
export const C_PLACE = 41; // json {place, room}
export const C_CLAIM = 42; // json {claim, room}
export const C_TG = 50; // json {text}
export const C_TG_PREFS = 51; // json {moments}
export const C_DAILY_START = 55; // json {req, day}
export const C_DAILY_SUBMIT = 56; // json {req, day, attempt, score, log}
export const C_DAILY_BOARD = 57; // json {req, day, n}

// --- Opcodes: Server → Client ------------------------------------------------

export const S_WELCOME = 64;
export const S_AUTH = 65;
export const S_PEER = 66;
export const S_PEER_LEAVE = 67; // binary [67][id u16] = exact 3 B
export const S_STATES = 68; // binary [68][n u8][n * 20 B]
export const S_CHAT = 69;
export const S_VOICE = 70; // binary [70][id u16][seq u16][codec u8][data]
export const S_NOTICE = 71;
export const S_PONG = 72; // binary [72][t u32] = exact 5 B
export const S_LB = 73;
export const S_ROOM = 74;
export const S_INFO = 75;
export const S_ONLINE = 76;
export const S_INVITE = 77;
export const S_MATCH = 78;
export const S_MOVE = 79;
export const S_REFUSED = 80;

export const S_BUMP = 104; // binary [104][from u16][target u16][dir u8][level u8] = exact 7 B
export const S_EVENT = 105;
export const S_TG = 110;
export const S_TG_HISTORY = 111;
export const S_TG_STATUS = 112;
export const S_DAILY_START = 115;
export const S_DAILY_RESULT = 116;
export const S_DAILY_BOARD = 117;

// --- Limits, flags & animation IDs -------------------------------------------

export const MAX_MESSAGE = 16384;

export const MAX_SIZE: Readonly<Record<number, number>> = {
  [C_AUTH]: 512,
  [C_JOIN]: 512,
  [C_STATE]: 19,
  [C_CHAT]: 1024,
  [C_VOICE]: 700,
  [C_PING]: 5,
  [C_LB_SUBMIT]: 16384,
  [C_LB_TOP]: 256,
  [C_LEAVE]: 1,
  [C_PROFILE]: 512,
  [C_INFO]: 64,
  [C_ONLINE]: 64,
  [C_INVITE]: 400,
  [C_ANSWER]: 160,
  [C_MOVE]: 200,
  [C_RESULT]: 200,
  [C_BUMP]: 5,
  [C_PLACE]: 160,
  [C_CLAIM]: 160,
  [C_TG]: 1024,
  [C_TG_PREFS]: 64,
  [C_DAILY_START]: 96,
  [C_DAILY_SUBMIT]: 16384,
  [C_DAILY_BOARD]: 96,
};

export const MIN_SIZE: Readonly<Record<number, number>> = {
  [C_STATE]: 19,
  [C_PING]: 5,
  [C_VOICE]: 5,
  [C_BUMP]: 5,
  [C_PLACE]: 2,
  [C_CLAIM]: 2,
  [C_TG]: 2,
  [C_TG_PREFS]: 2,
  [C_DAILY_START]: 2,
  [C_DAILY_SUBMIT]: 2,
  [C_DAILY_BOARD]: 2,
};

export const F_ON_FLOOR = 1;
export const F_FLYING = 2;
export const F_CROUCH = 4;
export const F_SEATED = 8;
export const F_SPEAKING = 16;
export const F_FIRST_PERSON = 32;

export const ANIMS = [
  "",
  "Driving",
  "Sitting_Idle",
  "Sitting_Talking",
  "Idle_Talking",
  "Dance",
] as const;

export type AnimName = (typeof ANIMS)[number];

export const POS_SCALE = 100.0;
export const STATE_BYTES = 16;
export const CHAT_MAX_CHARS = 200;
export const NAME_MAX_CHARS = 24;

export const VOICE_RATE = 16000;
export const VOICE_FRAME = 320;
export const CODEC_ADPCM = 1;
export const CODEC_ULAW = 2;

export const BUMP_NONE = 0;
export const BUMP_NUDGE = 1;
export const BUMP_STUMBLE = 2;
export const BUMP_FALL = 3;
export const BUMP_CLIENT_COOLDOWN_S = 1.0;

export const LOGIN_TITLE = "Dysnomia game server sign-in";
export const LOGIN_TTL_S = 600;
export const LOGIN_NAME_MAX = 40;

export const INVITE_GAMES = ["pool", "cards", "join"] as const;
export const INVITE_STATES = ["pending", "accepted", "declined", "cancelled", "expired"] as const;
export const MAX_STAKE_DIGITS = 7;

// --- Shared types ------------------------------------------------------------

export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export const VEC3_ZERO: Vec3 = Object.freeze({ x: 0, y: 0, z: 0 });

export interface WireState {
  readonly pos: Vec3;
  readonly yaw: number;
  readonly flags: number;
  readonly anim: number;
}

export interface PeerWireState extends WireState {
  readonly id: number;
  readonly t: number;
}

export interface VoicePacket {
  readonly id: number;
  readonly seq: number;
  readonly codec: number;
  readonly data: Uint8Array;
}

export interface BumpPacket {
  readonly target: number;
  readonly q: number;
  readonly dir: number;
  readonly level: number;
}

export interface BumpRelayPacket {
  readonly from: number;
  readonly target: number;
  readonly dir: number;
  readonly level: number;
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

// --- Sign-in message (client-constructed EIP-191 personal_sign) --------------

export function isoUtc(unixSeconds: number): string {
  const ms = Math.trunc(unixSeconds) * 1000;
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function loginName(s: string): string {
  const n = cleanText(s, LOGIN_NAME_MAX);
  return n.length > 0 ? n : "unnamed";
}

/**
 * Extracts lowercase hostname without port, userinfo, or path from a ws(s)/http(s) URL.
 * Returns `""` when invalid or missing a scheme.
 */
export function loginHost(url: string): string {
  let u = url.trim().toLowerCase();
  const scheme = u.indexOf("://");
  if (scheme < 0) {
    return "";
  }
  u = u.slice(scheme + 3);
  for (const sep of ["/", "?", "#"]) {
    const i = u.indexOf(sep);
    if (i >= 0) {
      u = u.slice(0, i);
    }
  }
  const at = u.lastIndexOf("@");
  if (at >= 0) {
    u = u.slice(at + 1);
  }
  if (u.startsWith("[")) {
    const close = u.indexOf("]");
    return close > 0 ? u.slice(0, close + 1) : "";
  }
  const colon = u.indexOf(":");
  if (colon >= 0) {
    u = u.slice(0, colon);
  }
  if (u.length === 0) {
    return "";
  }
  for (let i = 0; i < u.length; i++) {
    const ch = u[i]!;
    const ok =
      (ch >= "a" && ch <= "z") ||
      (ch >= "0" && ch <= "9") ||
      ch === "_" ||
      ch === "-" ||
      ch === ".";
    if (!ok) {
      return "";
    }
  }
  return u;
}

/** Validates a server nonce: exact 32 lowercase hex chars (16 random bytes). */
export function validNonce(n: string): boolean {
  return /^[0-9a-f]{32}$/.test(n);
}

/** Builds the canonical EIP-191 sign-in message locally (never from server text). */
export function loginMessage(
  serverName: string,
  host: string,
  nonceHex: string,
  issuedUnix: number,
): string {
  return (
    `${LOGIN_TITLE}\n` +
    `Server: ${loginName(serverName)}\n` +
    `Host: ${host}\n` +
    `Nonce: ${nonceHex}\n` +
    `Issued: ${isoUtc(issuedUnix)}\n` +
    `Expires: ${isoUtc(issuedUnix + LOGIN_TTL_S)}\n` +
    "This signature is free. It is not a transaction: it approves nothing and moves nothing.\n" +
    "Sign it only in the Dysnomia game, to sign in to this server."
  );
}

/**
 * Pure: validates host, nonce, and issued timestamp before constructing the
 * EIP-191 sign-in message. Returns `""` if any input fails shape checks.
 */
export function loginFor(
  url: string,
  serverName: string,
  nonceHex: string,
  issuedUnix: number,
): string {
  const host = loginHost(url);
  if (host === "" || !validNonce(nonceHex) || issuedUnix <= 1600000000) {
    return "";
  }
  return loginMessage(serverName, host, nonceHex, issuedUnix);
}

// --- JSON & size framing -----------------------------------------------------

export function jsonMsg(type: number, body: Record<string, unknown>): Uint8Array {
  const payload = utf8Encoder.encode(JSON.stringify(body));
  const out = new Uint8Array(1 + payload.length);
  out[0] = type & 0xff;
  out.set(payload, 1);
  return out;
}

/** Parses `[type][UTF-8 JSON object]`; returns `{}` if malformed or non-object. */
export function jsonBody(msg: Uint8Array): Record<string, unknown> {
  if (msg.length < 2) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(utf8Decoder.decode(msg.subarray(1)));
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    return {};
  }
}

export function sizeOk(msg: Uint8Array): boolean {
  if (msg.length === 0 || msg.length > MAX_MESSAGE) {
    return false;
  }
  const t = msg[0]!;
  const max = MAX_SIZE[t];
  if (max === undefined) {
    return false;
  }
  const min = MIN_SIZE[t] ?? 1;
  return msg.length >= min && msg.length <= max;
}

// --- Typed reads of untrusted JSON -------------------------------------------

export function strOf(v: unknown): string {
  return typeof v === "string" ? v : "";
}

export function intOf(v: unknown, def: number = 0): number {
  if (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 9007199254740992.0) {
    return Math.trunc(v);
  }
  return def;
}

export function numOf(v: unknown, def: number = 0.0): number {
  if (typeof v === "number" && Number.isFinite(v)) {
    return v;
  }
  return def;
}

export function flagOf(v: unknown): boolean {
  return typeof v === "boolean" ? v : false;
}

// --- Presence, yaw & binary packers (little-endian) --------------------------

/**
 * 180° Avatar Yaw Convention (AGENTS.md §3.4):
 * Wire `yaw = 0` faces South (`+Z`); forward unit vector is `(sin(yaw), 0, cos(yaw))`.
 * Therefore 2D velocity `(dx, dz)` converts to wire yaw via `Math.atan2(dx, dz)`.
 */
export function wireYawFromVelocity(dx: number, dz: number): number {
  return Math.atan2(dx, dz);
}

/** Forward unit vector on the XZ plane for a wire `yaw`. */
export function wireForwardFromYaw(yaw: number): Vec3 {
  return { x: Math.sin(yaw), y: 0, z: Math.cos(yaw) };
}

export function quantYaw(yaw: number): number {
  return Math.round((fposmod(yaw, TAU) / TAU) * 65536.0) & 0xffff;
}

export function dequantYaw(q: number): number {
  return ((q & 0xffff) / 65536.0) * TAU;
}

function quantCoord(v: number): number {
  const scaled = v * POS_SCALE;
  const rounded = scaled >= 0 ? Math.floor(scaled + 0.5) : Math.ceil(scaled - 0.5);
  return clamp(rounded, -2147483647, 2147483647);
}

/** 16-byte presence body: x, y, z (s32 LE cm), yaw (u16 LE), flags (u8), anim (u8). */
export function packState(pos: Vec3, yaw: number, flags: number, anim: number): Uint8Array {
  const out = new Uint8Array(STATE_BYTES);
  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
  dv.setInt32(0, quantCoord(pos.x), true);
  dv.setInt32(4, quantCoord(pos.y), true);
  dv.setInt32(8, quantCoord(pos.z), true);
  dv.setUint16(12, quantYaw(yaw), true);
  dv.setUint8(14, flags & 0xff);
  dv.setUint8(15, clamp(Math.trunc(anim), 0, ANIMS.length - 1));
  return out;
}

export function unpackState(bytes: Uint8Array, offset: number = 0): WireState {
  const dv = new DataView(bytes.buffer, bytes.byteOffset + offset, STATE_BYTES);
  return {
    pos: {
      x: dv.getInt32(0, true) / POS_SCALE,
      y: dv.getInt32(4, true) / POS_SCALE,
      z: dv.getInt32(8, true) / POS_SCALE,
    },
    yaw: dequantYaw(dv.getUint16(12, true)),
    flags: dv.getUint8(14),
    anim: Math.min(dv.getUint8(15), ANIMS.length - 1),
  };
}

/** Client → Server `C_STATE`: exact 19 bytes `[4][t u16][16 B state]`. */
export function stateMsg(
  tMs: number,
  pos: Vec3,
  yaw: number,
  flags: number,
  anim: number,
): Uint8Array {
  const out = new Uint8Array(1 + 2 + STATE_BYTES);
  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
  dv.setUint8(0, C_STATE);
  dv.setUint16(1, Math.trunc(tMs) & 0xffff, true);
  out.set(packState(pos, yaw, flags, anim), 3);
  return out;
}

/** Server → Client `S_STATES`: `[68][n u8][n × (id u16, 18 B raw t+state)]`. */
export function statesMsg(entries: ReadonlyArray<readonly [number, Uint8Array]>): Uint8Array {
  const n = Math.min(entries.length, 255);
  const entryLen = 2 + 2 + STATE_BYTES; // 20 bytes
  const out = new Uint8Array(2 + n * entryLen);
  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
  dv.setUint8(0, S_STATES);
  dv.setUint8(1, n);
  for (let i = 0; i < n; i++) {
    const [id, raw] = entries[i]!;
    const off = 2 + i * entryLen;
    dv.setUint16(off, id & 0xffff, true);
    out.set(raw.subarray(0, 2 + STATE_BYTES), off + 2);
  }
  return out;
}

/** Unpacks `S_STATES` into an array of peer states, dropping truncated trailing entries. */
export function unpackStates(msg: Uint8Array): PeerWireState[] {
  const out: PeerWireState[] = [];
  if (msg.length < 2) {
    return out;
  }
  const dv = new DataView(msg.buffer, msg.byteOffset, msg.byteLength);
  const n = dv.getUint8(1);
  let off = 2;
  for (let i = 0; i < n; i++) {
    if (off + 4 + STATE_BYTES > msg.length) {
      break;
    }
    const id = dv.getUint16(off, true);
    const t = dv.getUint16(off + 2, true);
    const st = unpackState(msg, off + 4);
    out.push({ id, t, ...st });
    off += 4 + STATE_BYTES;
  }
  return out;
}

// --- Ping / Pong / Leave / Peer leave / Voice / Bump -------------------------

export function pingMsg(type: number, tMs: number): Uint8Array {
  const out = new Uint8Array(5);
  const dv = new DataView(out.buffer);
  dv.setUint8(0, type & 0xff);
  dv.setUint32(1, Math.trunc(tMs) >>> 0, true);
  return out;
}

export function unpackPong(msg: Uint8Array): number | null {
  if (msg.length < 5 || msg[0] !== S_PONG) {
    return null;
  }
  const dv = new DataView(msg.buffer, msg.byteOffset, msg.byteLength);
  return dv.getUint32(1, true);
}

export function idMsg(type: number, id: number): Uint8Array {
  const out = new Uint8Array(3);
  const dv = new DataView(out.buffer);
  dv.setUint8(0, type & 0xff);
  dv.setUint16(1, id & 0xffff, true);
  return out;
}

export function unpackPeerLeave(msg: Uint8Array): number | null {
  if (msg.length < 3 || msg[0] !== S_PEER_LEAVE) {
    return null;
  }
  const dv = new DataView(msg.buffer, msg.byteOffset, msg.byteLength);
  return dv.getUint16(1, true);
}

export function leaveMsg(): Uint8Array {
  return new Uint8Array([C_LEAVE]);
}

export function voiceMsg(seq: number, codec: number, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint8(0, C_VOICE);
  dv.setUint16(1, seq & 0xffff, true);
  dv.setUint8(3, codec & 0xff);
  out.set(data, 4);
  return out;
}

export function voiceRelay(id: number, clientMsg: Uint8Array): Uint8Array {
  const body = clientMsg.subarray(1);
  const out = new Uint8Array(3 + body.length);
  const dv = new DataView(out.buffer);
  dv.setUint8(0, S_VOICE);
  dv.setUint16(1, id & 0xffff, true);
  out.set(body, 3);
  return out;
}

export function unpackVoice(msg: Uint8Array): VoicePacket | null {
  if (msg.length < 7) {
    return null;
  }
  const dv = new DataView(msg.buffer, msg.byteOffset, msg.byteLength);
  return {
    id: dv.getUint16(1, true),
    seq: dv.getUint16(3, true),
    codec: dv.getUint8(5),
    data: msg.slice(6),
  };
}

export function quantBumpDir(yaw: number): number {
  return Math.round((fposmod(yaw, TAU) / TAU) * 256.0) & 0xff;
}

export function dequantBumpDir(q: number): number {
  return ((q & 0xff) / 256.0) * TAU;
}

/** Client → Server `C_BUMP`: exact 5 bytes `[40][target u16][dir u8][level u8]`. */
export function bumpMsg(targetId: number, yaw: number, level: number): Uint8Array {
  const out = new Uint8Array(5);
  const dv = new DataView(out.buffer);
  dv.setUint8(0, C_BUMP);
  dv.setUint16(1, targetId & 0xffff, true);
  dv.setUint8(3, quantBumpDir(yaw));
  dv.setUint8(4, clamp(Math.trunc(level), BUMP_NONE, BUMP_STUMBLE));
  return out;
}

export function unpackBump(msg: Uint8Array): BumpPacket | null {
  if (msg.length !== 5 || msg[0] !== C_BUMP) {
    return null;
  }
  const dv = new DataView(msg.buffer, msg.byteOffset, msg.byteLength);
  const level = dv.getUint8(4);
  if (level < BUMP_NUDGE || level > BUMP_FALL) {
    return null;
  }
  const q = dv.getUint8(3);
  return {
    target: dv.getUint16(1, true),
    q,
    dir: dequantBumpDir(q),
    level: Math.min(level, BUMP_STUMBLE),
  };
}

/** Server → Client `S_BUMP`: exact 7 bytes `[104][from u16][target u16][dir u8][level u8]`. */
export function bumpRelay(
  fromId: number,
  targetId: number,
  qDir: number,
  level: number,
): Uint8Array {
  const out = new Uint8Array(7);
  const dv = new DataView(out.buffer);
  dv.setUint8(0, S_BUMP);
  dv.setUint16(1, fromId & 0xffff, true);
  dv.setUint16(3, targetId & 0xffff, true);
  dv.setUint8(5, qDir & 0xff);
  dv.setUint8(6, clamp(Math.trunc(level), BUMP_NUDGE, BUMP_STUMBLE));
  return out;
}

export function unpackBumpRelay(msg: Uint8Array): BumpRelayPacket | null {
  if (msg.length !== 7 || msg[0] !== S_BUMP) {
    return null;
  }
  const dv = new DataView(msg.buffer, msg.byteOffset, msg.byteLength);
  return {
    from: dv.getUint16(1, true),
    target: dv.getUint16(3, true),
    dir: dequantBumpDir(dv.getUint8(5)),
    level: clamp(dv.getUint8(6), BUMP_NUDGE, BUMP_STUMBLE),
  };
}

// --- Text hygiene (code-point safe) ------------------------------------------

/**
 * Invisible, control, bidi-override, zero-width, Hangul-filler, and tag code
 * points stripped from untrusted peer text.
 */
export function hiddenChar(c: number): boolean {
  return (
    c < 32 ||
    (c >= 0x7f && c < 0xa0) ||
    c === 0xad ||
    c === 0x34f ||
    c === 0x61c ||
    c === 0x115f ||
    c === 0x1160 ||
    c === 0x17b4 ||
    c === 0x17b5 ||
    c === 0x180e ||
    (c >= 0x200b && c <= 0x200f) ||
    (c >= 0x202a && c <= 0x202e) ||
    (c >= 0x2060 && c <= 0x206f) ||
    c === 0x3164 ||
    c === 0xfeff ||
    c === 0xffa0 ||
    (c >= 0xfff0 && c <= 0xfff8) ||
    (c >= 0xe0000 && c <= 0xe007f)
  );
}

/** Printable, single line, trimmed, at most `maxChars` Unicode code points. */
export function cleanText(s: string, maxChars: number): string {
  const chars: string[] = [];
  for (const ch of s.trim()) {
    const c = ch.codePointAt(0)!;
    if (c === 10 || c === 9 || c === 13 || c === 0x2028 || c === 0x2029) {
      chars.push(" ");
      continue;
    }
    if (hiddenChar(c)) {
      continue;
    }
    chars.push(ch);
  }
  const trimmed = chars.join("").trim();
  const points = Array.from(trimmed);
  return points.length <= maxChars ? trimmed : points.slice(0, maxChars).join("");
}

export function isHex(s: string): boolean {
  return /^[0-9a-fA-F]+$/.test(s);
}

/** Returns `0x` + 40 lowercase hex chars, or `""` if malformed. */
export function cleanWallet(s: string): string {
  const norm = s.trim().toLowerCase();
  if (norm.length === 42 && norm.startsWith("0x") && isHex(norm.slice(2))) {
    return norm;
  }
  return "";
}

/** Room keys: `"<qing 0x...>"` or `"<qing>/<place>"` (lowercase); `""` if malformed. */
export function cleanRoom(s: string): string {
  const norm = s.trim().toLowerCase();
  if (norm.length === 0) {
    return "";
  }
  const parts = norm.split("/").filter((p) => p.length > 0);
  if (parts.length === 0 || parts.length > 2) {
    return "";
  }
  const qing = parts[0]!;
  if (cleanWallet(qing) === "") {
    return "";
  }
  if (parts.length === 2) {
    const place = parts[1]!;
    if (place.length > 24 || !/^[a-z_][a-z0-9_]*$/.test(place)) {
      return "";
    }
    // Reject extra slashes like "0x.../hall/" or "0x...//hall"
    if (norm !== `${qing}/${place}`) {
      return "";
    }
  } else if (norm !== qing) {
    return "";
  }
  return norm;
}

export function shortWallet(w: string): string {
  return w.length === 42 ? `${w.slice(0, 6)}…${w.slice(-4)}` : w;
}

/** Normalizes a stake in Ⓐ (`"5"`, `"0.25"`, `""` for none/zero, `"!"` if invalid). */
export function cleanStake(raw: string): string {
  let s = raw.trim();
  if (s.endsWith("Ⓐ")) {
    s = s.slice(0, -1).trim();
  }
  if (s === "") {
    return "";
  }
  const match = new RegExp(`^([0-9]{1,${MAX_STAKE_DIGITS}})(?:\\.([0-9]{1,18}))?$`).exec(s);
  if (!match) {
    return "!";
  }
  const whole = (match[1] ?? "").replace(/^0+/, "");
  const frac = (match[2] ?? "").replace(/0+$/, "");
  if (whole === "" && frac === "") {
    return "";
  }
  return (whole !== "" ? whole : "0") + (frac !== "" ? `.${frac}` : "");
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export const NetProto = {
  VERSION: NET_PROTO_VERSION,
  C_AUTH,
  C_JOIN,
  C_STATE,
  C_CHAT,
  C_VOICE,
  C_PING,
  C_LB_SUBMIT,
  C_LB_TOP,
  C_LEAVE,
  C_PROFILE,
  C_INFO,
  C_ONLINE,
  C_INVITE,
  C_ANSWER,
  C_MOVE,
  C_RESULT,
  C_BUMP,
  C_PLACE,
  C_CLAIM,
  C_TG,
  C_TG_PREFS,
  C_DAILY_START,
  C_DAILY_SUBMIT,
  C_DAILY_BOARD,
  S_WELCOME,
  S_AUTH,
  S_PEER,
  S_PEER_LEAVE,
  S_STATES,
  S_CHAT,
  S_VOICE,
  S_NOTICE,
  S_PONG,
  S_LB,
  S_ROOM,
  S_INFO,
  S_ONLINE,
  S_INVITE,
  S_MATCH,
  S_MOVE,
  S_REFUSED,
  S_BUMP,
  S_EVENT,
  S_TG,
  S_TG_HISTORY,
  S_TG_STATUS,
  S_DAILY_START,
  S_DAILY_RESULT,
  S_DAILY_BOARD,
  F_ON_FLOOR,
  F_FLYING,
  F_CROUCH,
  F_SEATED,
  F_SPEAKING,
  F_FIRST_PERSON,
  ANIMS,
  POS_SCALE,
  STATE_BYTES,
  CHAT_MAX_CHARS,
  NAME_MAX_CHARS,
  VOICE_RATE,
  VOICE_FRAME,
  CODEC_ADPCM,
  CODEC_ULAW,
  BUMP_NONE,
  BUMP_NUDGE,
  BUMP_STUMBLE,
  BUMP_FALL,
  BUMP_CLIENT_COOLDOWN_S,
  LOGIN_TITLE,
  LOGIN_TTL_S,
  LOGIN_NAME_MAX,
  MAX_SIZE,
  MIN_SIZE,
  MAX_MESSAGE,
  isoUtc,
  loginName,
  loginHost,
  validNonce,
  loginMessage,
  loginFor,
  jsonMsg,
  jsonBody,
  sizeOk,
  strOf,
  intOf,
  numOf,
  flagOf,
  wireYawFromVelocity,
  wireForwardFromYaw,
  quantYaw,
  dequantYaw,
  packState,
  unpackState,
  stateMsg,
  statesMsg,
  unpackStates,
  pingMsg,
  unpackPong,
  idMsg,
  unpackPeerLeave,
  leaveMsg,
  voiceMsg,
  voiceRelay,
  unpackVoice,
  quantBumpDir,
  dequantBumpDir,
  bumpMsg,
  unpackBump,
  bumpRelay,
  unpackBumpRelay,
  hiddenChar,
  cleanText,
  isHex,
  cleanWallet,
  cleanRoom,
  shortWallet,
  cleanStake,
} as const;
