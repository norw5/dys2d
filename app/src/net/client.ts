/**
 * Browser-native binary WebSocket client (`NetClient`) + `/api/game-live`
 * helper for the Dysnomia multiplayer game server (`wss://game.enterdysnomia.com`).
 *
 * HARD LAWS (AGENTS.md §3):
 * - Always `ws.binaryType = "arraybuffer"` and send `Uint8Array` (never string).
 * - Always check `S_WELCOME.features` before sending feature-gated opcodes.
 * - Always build the EIP-191 sign-in text locally via `NetProto.loginFor`.
 * - Send `C_AUTH { token }` BEFORE `C_JOIN` on reconnect so rooms never see
 *   a guest flicker.
 */

import { NetInterp, type InterpSample } from "./interp";
import {
  BUMP_CLIENT_COOLDOWN_S,
  CHAT_MAX_CHARS,
  C_ANSWER,
  C_AUTH,
  C_CHAT,
  C_DAILY_BOARD,
  C_DAILY_START,
  C_DAILY_SUBMIT,
  C_INFO,
  C_INVITE,
  C_JOIN,
  C_LB_SUBMIT,
  C_LB_TOP,
  C_MOVE,
  C_ONLINE,
  C_PING,
  C_PROFILE,
  C_RESULT,
  INVITE_GAMES,
  INVITE_STATES,
  NAME_MAX_CHARS,
  S_AUTH,
  S_BUMP,
  S_CHAT,
  S_DAILY_BOARD,
  S_DAILY_RESULT,
  S_DAILY_START,
  S_EVENT,
  S_INFO,
  S_INVITE,
  S_LB,
  S_MATCH,
  S_MOVE,
  S_NOTICE,
  S_ONLINE,
  S_PEER,
  S_PEER_LEAVE,
  S_PONG,
  S_REFUSED,
  S_ROOM,
  S_STATES,
  S_TG,
  S_TG_HISTORY,
  S_TG_STATUS,
  S_VOICE,
  S_WELCOME,
  bumpMsg,
  bytesEqual,
  cleanRoom,
  cleanStake,
  cleanText,
  cleanWallet,
  flagOf,
  intOf,
  isHex,
  jsonBody,
  jsonMsg,
  leaveMsg,
  loginFor,
  loginHost,
  loginName,
  numOf,
  packState,
  pingMsg,
  stateMsg,
  strOf,
  unpackBumpRelay,
  unpackPeerLeave,
  unpackPong,
  unpackStates,
  unpackVoice,
  voiceMsg,
  type Vec3,
} from "./proto";
import {
  EVENTS_FEATURE,
  PLACE_REPEAT_S,
  claimMsg,
  cleanEvent,
  placeMsg,
  type ActivityEvent,
} from "./events";
import {
  TG_FEATURE,
  TG_HISTORY,
  TG_OUT_MAX,
  cleanTgLine,
  mergeTgLine,
  tgPrefsMsg,
  tgSendMsg,
  type TgLine,
  type TgStatus,
} from "./telegram";
import { clamp } from "@/world/heightfield";

export const DEFAULT_SERVER_URL = "wss://game.enterdysnomia.com";
export const GAME_LIVE_API_URL = "https://enterdysnomia.com/api/game-live";

export const STATE_INTERVAL_MS = 100; // 10 Hz moving
export const STATE_HEARTBEAT_MS = 1000; // 1 Hz idle heartbeat
export const PING_INTERVAL_MS = 15_000; // 15 s keepalive (server idle timeout 75 s)
export const CONNECT_TIMEOUT_MS = 10_000;
export const REQUEST_TIMEOUT_MS = 15_000;

export const RECONNECT_FIRST_MS = 5_000;
export const RECONNECT_MIN_MS = 20_000;
export const RECONNECT_MAX_MS = 300_000;

export type NetStatus = "offline" | "connecting" | "online";

export interface PlayerProfile {
  readonly name: string;
  readonly head: string;
  readonly acc: readonly string[];
  readonly body: string;
}

export interface RemotePeer {
  readonly id: number;
  readonly wallet: string;
  readonly name: string;
  readonly guest: boolean;
  readonly head: string;
  readonly acc: readonly string[];
  readonly body: string;
  readonly interp: NetInterp;
}

export interface WelcomeInfo {
  readonly id: number;
  readonly serverName: string;
  readonly nonce: string;
  readonly issued: number;
  readonly loginMessage: string;
  readonly voiceRadius: number;
  readonly features: readonly string[];
  readonly boot: string;
}

export interface ChatEvent {
  readonly id: number;
  readonly wallet: string;
  readonly name: string;
  readonly text: string;
  readonly pos: Vec3 | null;
}

export interface OnlinePlayerRow {
  readonly wallet: string;
  readonly name: string;
  readonly room: string;
  readonly busy: boolean;
}

export interface CleanInvite {
  readonly id: string;
  readonly from: string;
  readonly fromName: string;
  readonly to: string;
  readonly toName: string;
  readonly game: string;
  readonly stake: string;
  readonly room: string;
  readonly door: string;
  readonly state: string;
  readonly created: number;
  readonly expires: number;
  readonly at: number;
  readonly match: string;
}

export interface ServerInfo {
  readonly req: number;
  readonly server: string;
  readonly v: number;
  readonly uptimeS: number;
  readonly connections: number;
  readonly players: number;
  readonly signedIn: number;
  readonly rooms: ReadonlyArray<{ readonly room: string; readonly players: number }>;
  readonly boards: number;
}

export interface TrafficCounters {
  bytesIn: number;
  bytesOut: number;
  msgsIn: number;
  msgsOut: number;
  stateOut: number;
  voiceOut: number;
  stateBytesIn: number;
  stateBytesOut: number;
  voiceBytesIn: number;
  voiceBytesOut: number;
}

export type SignerFn = (message: string) => Promise<string | null> | string | null;

export interface WebSocketLike {
  binaryType: string;
  readonly readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  send(data: Uint8Array | ArrayBuffer): void;
  close(code?: number, reason?: string): void;
}

export interface NetClientOptions {
  readonly autoReconnect?: boolean;
  readonly createWebSocket?: (url: string) => WebSocketLike;
  readonly nowMs?: () => number;
}

export interface NetClientEvents {
  status: NetStatus;
  welcome: WelcomeInfo;
  auth: { readonly wallet: string; readonly token: string };
  authFailed: string;
  peerJoined: RemotePeer;
  peerLeft: number;
  chat: ChatEvent;
  voice: { readonly id: number; readonly codec: number; readonly seq: number; readonly data: Uint8Array };
  notice: { readonly code: string; readonly text: string };
  roomJoined: { readonly room: string; readonly count: number };
  info: ServerInfo;
  onlineList: { readonly ok: boolean; readonly rows: readonly OnlinePlayerRow[]; readonly error: string };
  invite: CleanInvite;
  match: Record<string, unknown>;
  matchMove: { readonly matchId: string; readonly move: Record<string, unknown> };
  refused: { readonly what: string; readonly error: string };
  bump: { readonly fromId: number; readonly targetId: number; readonly yaw: number; readonly level: number };
  event: ActivityEvent;
  tgLine: TgLine;
  tgHistory: readonly TgLine[];
  tgStatus: TgStatus;
  pong: { readonly rttMs: number };
}

const INVITE_GAME_SET: ReadonlySet<string> = new Set(INVITE_GAMES);
const INVITE_STATE_SET: ReadonlySet<string> = new Set(INVITE_STATES);

export function cleanInvite(raw: unknown): CleanInvite | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const d = raw as Record<string, unknown>;
  const id = strOf(d["id"]);
  const from = cleanWallet(strOf(d["from"]));
  const to = cleanWallet(strOf(d["to"]));
  const game = strOf(d["game"]);
  const state = strOf(d["state"]);
  const door = strOf(d["door"]);
  const room = cleanRoom(strOf(d["room"]));

  if (
    id === "" ||
    id.length > 16 ||
    !isHex(id) ||
    from === "" ||
    to === "" ||
    !INVITE_GAME_SET.has(game)
  ) {
    return null;
  }
  if (
    !INVITE_STATE_SET.has(state) ||
    room === "" ||
    (door !== "" && door !== "room" && door !== "arcade")
  ) {
    return null;
  }
  const stake = cleanStake(strOf(d["stake"]));
  const mid = strOf(d["match"]);
  return {
    id,
    from,
    fromName: cleanText(strOf(d["from_name"]), NAME_MAX_CHARS),
    to,
    toName: cleanText(strOf(d["to_name"]), NAME_MAX_CHARS),
    game,
    stake: stake !== "!" ? stake : "",
    room,
    door,
    state,
    created: intOf(d["created"], 0),
    expires: intOf(d["expires"], 0),
    at: intOf(d["at"], 0),
    match: mid.length <= 16 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(mid) ? mid : "",
  };
}

function parseServerInfo(b: Record<string, unknown>): ServerInfo {
  const rawRooms = Array.isArray(b["rooms"]) ? b["rooms"] : [];
  const rooms: Array<{ readonly room: string; readonly players: number }> = [];
  for (const item of rawRooms) {
    if (item !== null && typeof item === "object" && !Array.isArray(item)) {
      const r = item as Record<string, unknown>;
      const room = cleanRoom(strOf(r["room"]));
      if (room !== "") {
        rooms.push({ room, players: Math.max(0, intOf(r["players"], 0)) });
      }
    }
  }
  return {
    req: intOf(b["req"], 0),
    server: loginName(strOf(b["server"])),
    v: intOf(b["v"], 0),
    uptimeS: Math.max(0, intOf(b["uptime_s"], 0)),
    connections: Math.max(0, intOf(b["connections"], 0)),
    players: Math.max(0, intOf(b["players"], 0)),
    signedIn: Math.max(0, intOf(b["signed_in"], 0)),
    rooms,
    boards: Math.max(0, intOf(b["boards"], 0)),
  };
}

const WS_OPEN = 1;

export class NetClient {
  url = "";
  status: NetStatus = "offline";
  myId = -1;
  wallet = "";
  token = "";
  tokenPending = false;
  serverName = "";
  nonce = "";
  issued = 0;
  loginMessage = "";
  room = "";
  profile: PlayerProfile = { name: "", head: "bear", acc: [], body: "male" };
  readonly peers = new Map<number, RemotePeer>();
  rttMs = -1;
  lastInfo: ServerInfo | null = null;
  lastVoiceSeq = -1;
  voiceRadius = 40.0;
  features: string[] = [];
  boot = "";
  readonly counters: TrafficCounters = {
    bytesIn: 0,
    bytesOut: 0,
    msgsIn: 0,
    msgsOut: 0,
    stateOut: 0,
    voiceOut: 0,
    stateBytesIn: 0,
    stateBytesOut: 0,
    voiceBytesIn: 0,
    voiceBytesOut: 0,
  };

  private signer: SignerFn | null = null;
  private signerWallet = "";
  private tokenUrl = "";
  private ws: WebSocketLike | null = null;
  private signing = false;
  private autoReconnect: boolean;
  private intentionalClose = false;
  private retryDelayMs = RECONNECT_FIRST_MS;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private lastStateMs = -100_000;
  private lastStateBytes: Uint8Array | null = null;
  private nextReq = 1;
  private readonly pendingRequests = new Map<
    number,
    {
      resolve: (body: Record<string, unknown>) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private readonly bumpSent = new Map<number, number>();
  private readonly placeSent = new Map<string, number>();
  private readonly listeners = new Map<
    keyof NetClientEvents,
    Set<(payload: never) => void>
  >();
  private readonly createWs: (url: string) => WebSocketLike;
  private readonly clockMs: () => number;

  constructor(options: NetClientOptions = {}) {
    this.autoReconnect = options.autoReconnect ?? false;
    this.createWs =
      options.createWebSocket ?? ((u: string) => new WebSocket(u) as unknown as WebSocketLike);
    this.clockMs = options.nowMs ?? (() => Math.trunc(performance.now()));
  }

  // --- Typed event emitter ---------------------------------------------------

  on<K extends keyof NetClientEvents>(
    event: K,
    handler: (payload: NetClientEvents[K]) => void,
  ): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(handler as (payload: never) => void);
    return () => {
      set?.delete(handler as (payload: never) => void);
    };
  }

  private emit<K extends keyof NetClientEvents>(event: K, payload: NetClientEvents[K]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const handler of set) {
      (handler as (p: NetClientEvents[K]) => void)(payload);
    }
  }

  // --- Connection lifecycle --------------------------------------------------

  isOnline(): boolean {
    return this.status === "online";
  }

  hasFeature(name: string): boolean {
    return this.isOnline() && this.features.includes(name);
  }

  hasTelegram(): boolean {
    return this.hasFeature(TG_FEATURE);
  }

  hasDaily(): boolean {
    return this.hasFeature("daily");
  }

  isSigning(): boolean {
    return this.signing;
  }

  isTokenPending(): boolean {
    return this.tokenPending;
  }

  setAutoReconnect(enabled: boolean): void {
    this.autoReconnect = enabled;
    if (!enabled && this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  setSigner(walletAddress: string, signerFn: SignerFn | null): void {
    this.signerWallet = cleanWallet(walletAddress);
    this.signer = signerFn;
  }

  connect(targetUrl: string = DEFAULT_SERVER_URL): boolean {
    this.clearReconnectTimer();
    this.intentionalClose = false;
    this.teardownSocket();

    if (targetUrl !== this.tokenUrl) {
      this.token = ""; // session tokens are strictly scoped to the URL that issued them
    }
    this.url = targetUrl;

    let socket: WebSocketLike;
    try {
      socket = this.createWs(targetUrl);
    } catch {
      this.setStatus("offline");
      return false;
    }

    // HARD LAW: Binary WebSocket frames ONLY.
    socket.binaryType = "arraybuffer";
    this.ws = socket;
    this.setStatus("connecting");

    this.connectTimer = setTimeout(() => {
      if (this.ws === socket && this.status === "connecting") {
        this.teardownSocket();
        this.resetSession();
        this.setStatus("offline");
        this.scheduleReconnect();
      }
    }, CONNECT_TIMEOUT_MS);

    socket.onopen = () => {
      if (this.ws !== socket) return;
      // Wait for S_WELCOME to transition to "online"
    };

    socket.onmessage = (ev) => {
      if (this.ws !== socket) return;
      const data = ev.data;
      if (data instanceof ArrayBuffer) {
        this.onBinaryPacket(new Uint8Array(data));
      } else if (data instanceof Uint8Array) {
        this.onBinaryPacket(data);
      } else if (typeof Blob !== "undefined" && data instanceof Blob) {
        void data.arrayBuffer().then((buf) => {
          if (this.ws === socket) {
            this.onBinaryPacket(new Uint8Array(buf));
          }
        });
      }
    };

    socket.onerror = () => {
      // Browser fires close immediately after error; teardown happens in onclose.
    };

    socket.onclose = () => {
      if (this.ws !== socket) return;
      this.teardownSocket();
      this.resetSession();
      this.setStatus("offline");
      if (!this.intentionalClose) {
        this.scheduleReconnect();
      }
    };

    return true;
  }

  disconnect(): void {
    this.intentionalClose = true;
    this.clearReconnectTimer();
    this.teardownSocket();
    this.resetSession();
    this.setStatus("offline");
  }

  private teardownSocket(): void {
    if (this.connectTimer !== null) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.ws) {
      const sock = this.ws;
      this.ws = null;
      sock.onopen = null;
      sock.onmessage = null;
      sock.onerror = null;
      sock.onclose = null;
      try {
        sock.close();
      } catch {
        /* ignore close errors */
      }
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (!this.autoReconnect || this.url === "") {
      return;
    }
    this.clearReconnectTimer();
    const wait = this.retryDelayMs;
    this.retryDelayMs = Math.min(
      RECONNECT_MAX_MS,
      Math.max(RECONNECT_MIN_MS, this.retryDelayMs * 2),
    );
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.intentionalClose && this.status === "offline") {
        this.connect(this.url);
      }
    }, wait);
  }

  private resetSession(): void {
    this.myId = -1;
    this.wallet = "";
    this.tokenPending = false;
    this.nonce = "";
    this.issued = 0;
    this.loginMessage = "";
    this.features = [];
    this.boot = "";
    this.rttMs = -1;
    this.lastStateMs = -100_000;
    this.lastStateBytes = null;
    this.clearPeers();
    for (const [req, pending] of this.pendingRequests) {
      clearTimeout(pending.timer);
      pending.resolve({ req, ok: false, error: "—" });
    }
    this.pendingRequests.clear();
  }

  private setStatus(next: NetStatus): void {
    if (next !== this.status) {
      this.status = next;
      this.emit("status", next);
    }
  }

  private startKeepalive(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
    }
    this.pingTimer = setInterval(() => {
      if (this.isOnline()) {
        this.sendPing();
      }
    }, PING_INTERVAL_MS);
  }

  private sendBinary(msg: Uint8Array): boolean {
    if (!this.ws || this.ws.readyState !== WS_OPEN) {
      return false;
    }
    try {
      this.ws.send(msg);
      this.counters.bytesOut += msg.length;
      this.counters.msgsOut += 1;
      return true;
    } catch {
      return false;
    }
  }

  // --- Outbound protocol API -------------------------------------------------

  sendPing(): boolean {
    if (!this.isOnline()) return false;
    return this.sendBinary(pingMsg(C_PING, this.clockMs()));
  }

  join(targetRoom: string, nextProfile?: PlayerProfile): void {
    const clean = cleanRoom(targetRoom);
    if (clean !== this.room) {
      this.clearPeers();
    }
    this.room = clean;
    if (nextProfile) {
      this.profile = nextProfile;
    }
    if (this.room !== "" && this.isOnline()) {
      this.sendBinary(
        jsonMsg(C_JOIN, {
          room: this.room,
          name: this.profile.name,
          head: this.profile.head,
          acc: [...this.profile.acc],
          body: this.profile.body,
        }),
      );
      this.lastStateMs = -100_000;
      this.lastStateBytes = null;
    }
  }

  leave(): void {
    this.room = "";
    this.sendBinary(leaveMsg());
    this.clearPeers();
  }

  setProfile(nextProfile: PlayerProfile): boolean {
    this.profile = nextProfile;
    return this.sendBinary(
      jsonMsg(C_PROFILE, {
        name: nextProfile.name,
        head: nextProfile.head,
        acc: [...nextProfile.acc],
        body: nextProfile.body,
      }),
    );
  }

  /**
   * Sends local avatar state (`C_STATE`, exact 19 B).
   * Throttled to 10 Hz (`100 ms`) while changing, 1 Hz (`1000 ms`) heartbeat
   * when unchanged. Returns `true` if a packet was transmitted.
   */
  sendState(
    pos: Vec3,
    yaw: number,
    flags: number,
    anim: number = 0,
    force: boolean = false,
  ): boolean {
    if (!this.isOnline() || this.room === "") {
      return false;
    }
    const now = this.clockMs();
    if (!force && now - this.lastStateMs < STATE_INTERVAL_MS) {
      return false;
    }
    const body = packState(pos, yaw, flags, anim);
    if (
      !force &&
      this.lastStateBytes !== null &&
      bytesEqual(body, this.lastStateBytes) &&
      now - this.lastStateMs < STATE_HEARTBEAT_MS
    ) {
      return false;
    }
    this.lastStateBytes = body;
    this.lastStateMs = now;
    const msg = stateMsg(now, pos, yaw, flags, anim);
    if (this.sendBinary(msg)) {
      this.counters.stateOut += 1;
      this.counters.stateBytesOut += msg.length;
      return true;
    }
    return false;
  }

  sendChat(rawText: string): boolean {
    const text = cleanText(rawText, CHAT_MAX_CHARS);
    if (text === "" || this.room === "") {
      return false;
    }
    return this.sendBinary(jsonMsg(C_CHAT, { text }));
  }

  sendVoice(seq: number, codec: number, data: Uint8Array): boolean {
    const msg = voiceMsg(seq, codec, data);
    if (this.sendBinary(msg)) {
      this.counters.voiceOut += 1;
      this.counters.voiceBytesOut += msg.length;
      return true;
    }
    return false;
  }

  useToken(forUrl: string, sessionToken: string): void {
    this.token = sessionToken.slice(0, 128);
    this.tokenUrl = forUrl;
    if (
      this.isOnline() &&
      this.url === forUrl &&
      this.wallet === "" &&
      this.token !== "" &&
      !this.tokenPending
    ) {
      this.tokenPending = true;
      this.sendBinary(jsonMsg(C_AUTH, { token: this.token }));
    }
  }

  async signIn(): Promise<boolean> {
    if (!this.isOnline() || this.wallet !== "" || this.signing) {
      return false;
    }
    if (this.token !== "") {
      this.tokenPending = true;
      return this.sendBinary(jsonMsg(C_AUTH, { token: this.token }));
    }
    if (!this.signer || this.signerWallet === "") {
      this.emit("authFailed", "no wallet to sign with");
      return false;
    }
    if (this.loginMessage === "") {
      this.emit(
        "authFailed",
        "this server sent no valid sign-in nonce and time, so nothing was signed",
      );
      return false;
    }
    this.signing = true;
    const msgToSign = this.loginMessage;
    let sig: string | null = null;
    try {
      sig = await this.signer(msgToSign);
    } catch {
      sig = null;
    } finally {
      this.signing = false;
    }
    if (!sig || sig === "") {
      this.emit("authFailed", "the signature was refused");
      return false;
    }
    if (!this.isOnline() || msgToSign !== this.loginMessage) {
      return false; // reconnected meanwhile; nonce changed
    }
    return this.sendBinary(
      jsonMsg(C_AUTH, {
        wallet: this.signerWallet,
        sig,
        host: loginHost(this.url),
      }),
    );
  }

  async requestInfo(): Promise<ServerInfo | null> {
    if (!this.hasFeature("info")) {
      return null;
    }
    const raw = await this.requestReply(C_INFO, {});
    if (strOf(raw["error"]) === "—" && !Object.hasOwn(raw, "connections")) {
      return null;
    }
    return parseServerInfo(raw);
  }

  requestOnline(): boolean {
    if (!this.isOnline()) return false;
    const req = this.nextReq++;
    return this.sendBinary(jsonMsg(C_ONLINE, { req }));
  }

  invite(
    to: string,
    game: string,
    stake: string,
    targetRoom: string,
    door: string = "arcade",
  ): boolean {
    if (!this.hasFeature("invites")) return false;
    return this.sendBinary(
      jsonMsg(C_INVITE, { to, game, stake, room: targetRoom, door }),
    );
  }

  answerInvite(id: string, answer: "accept" | "decline" | "cancel"): boolean {
    if (!this.hasFeature("invites")) return false;
    return this.sendBinary(jsonMsg(C_ANSWER, { id, answer }));
  }

  sendMove(matchId: string, op: string, args: readonly number[] = []): boolean {
    return this.sendBinary(jsonMsg(C_MOVE, { match: matchId, op, a: [...args] }));
  }

  sendResult(matchId: string, winner: 0 | 1 | 2, digest: string): boolean {
    return this.sendBinary(jsonMsg(C_RESULT, { match: matchId, winner, digest }));
  }

  lbTop(board: string, n: number = 10): Promise<Record<string, unknown>> {
    return this.requestReply(C_LB_TOP, { board, n });
  }

  lbSubmit(board: string, entry: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.requestReply(C_LB_SUBMIT, { board, entry });
  }

  dailyStart(day: string): Promise<Record<string, unknown>> {
    if (!this.hasDaily()) return Promise.resolve({ ok: false, error: "—" });
    return this.requestReply(C_DAILY_START, { day });
  }

  dailySubmit(
    day: string,
    attempt: number,
    score: number,
    logText: string,
  ): Promise<Record<string, unknown>> {
    if (!this.hasDaily()) return Promise.resolve({ ok: false, error: "—" });
    return this.requestReply(C_DAILY_SUBMIT, { day, attempt, score, log: logText });
  }

  dailyBoard(day: string, n: number = 10): Promise<Record<string, unknown>> {
    if (!this.hasDaily()) return Promise.resolve({ ok: false, error: "—" });
    return this.requestReply(C_DAILY_BOARD, { day, n });
  }

  sendBump(targetId: number, yaw: number, level: number): boolean {
    if (!this.isOnline() || this.room === "" || !this.hasFeature("bump")) {
      return false;
    }
    const now = this.clockMs();
    const prev = this.bumpSent.get(targetId) ?? -100_000;
    if (now - prev < BUMP_CLIENT_COOLDOWN_S * 1000) {
      return false;
    }
    this.bumpSent.set(targetId, now);
    return this.sendBinary(bumpMsg(targetId, yaw, level));
  }

  sendPlace(place: string, targetRoom: string): boolean {
    if (!this.isOnline() || this.wallet === "" || !this.hasFeature(EVENTS_FEATURE)) {
      return false;
    }
    const key = `${place}|${targetRoom}`;
    const now = this.clockMs();
    const prev = this.placeSent.get(key) ?? -1_000_000;
    if (now - prev < PLACE_REPEAT_S * 1000) {
      return false;
    }
    this.placeSent.set(key, now);
    return this.sendBinary(placeMsg(place, cleanRoom(targetRoom)));
  }

  sendClaim(claim: string, targetRoom: string): boolean {
    if (!this.isOnline() || this.wallet === "" || !this.hasFeature(EVENTS_FEATURE)) {
      return false;
    }
    return this.sendBinary(claimMsg(claim, cleanRoom(targetRoom)));
  }

  sendTg(rawText: string): boolean {
    const text = cleanText(rawText, TG_OUT_MAX);
    if (text === "" || !this.hasTelegram()) {
      return false;
    }
    return this.sendBinary(tgSendMsg(text));
  }

  sendTgPrefs(moments: boolean): boolean {
    if (!this.hasTelegram() || this.wallet === "") {
      return false;
    }
    return this.sendBinary(tgPrefsMsg(moments));
  }

  peerPose(id: number, nowMs: number = this.clockMs()): InterpSample | null {
    const peer = this.peers.get(id);
    return peer ? peer.interp.sample(nowMs) : null;
  }

  private requestReply(
    type: number,
    body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (!this.isOnline()) {
      return Promise.resolve({ ok: false, error: "—" });
    }
    const req = this.nextReq++;
    return new Promise<Record<string, unknown>>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(req);
        resolve({ req, ok: false, error: "—" });
      }, REQUEST_TIMEOUT_MS);
      this.pendingRequests.set(req, { resolve, timer });

      if (!this.sendBinary(jsonMsg(type, { ...body, req }))) {
        clearTimeout(timer);
        this.pendingRequests.delete(req);
        resolve({ req, ok: false, error: "—" });
      }
    });
  }

  private resolvePendingRequest(body: Record<string, unknown>): void {
    const req = intOf(body["req"], 0);
    const pending = this.pendingRequests.get(req);
    if (pending) {
      clearTimeout(pending.timer);
      this.pendingRequests.delete(req);
      pending.resolve(body);
    }
  }

  private clearPeers(): void {
    const ids = [...this.peers.keys()];
    this.peers.clear();
    for (const id of ids) {
      this.emit("peerLeft", id);
    }
  }

  // --- Inbound packet dispatcher ---------------------------------------------

  private onBinaryPacket(pkt: Uint8Array): void {
    this.counters.bytesIn += pkt.length;
    this.counters.msgsIn += 1;
    if (pkt.length === 0) return;

    switch (pkt[0]!) {
      case S_STATES: {
        this.counters.stateBytesIn += pkt.length;
        const now = this.clockMs();
        for (const e of unpackStates(pkt)) {
          const peer = this.peers.get(e.id);
          if (peer) {
            peer.interp.push(e.t, e.pos, e.yaw, e.flags, e.anim, now);
          }
        }
        break;
      }
      case S_VOICE: {
        this.counters.voiceBytesIn += pkt.length;
        const v = unpackVoice(pkt);
        if (v && this.peers.has(v.id)) {
          this.lastVoiceSeq = v.seq;
          this.emit("voice", v);
        }
        break;
      }
      case S_PONG: {
        const sentMs = unpackPong(pkt);
        if (sentMs !== null) {
          this.rttMs = (this.clockMs() - sentMs) >>> 0;
          this.emit("pong", { rttMs: this.rttMs });
        }
        break;
      }
      case S_WELCOME: {
        if (this.connectTimer !== null) {
          clearTimeout(this.connectTimer);
          this.connectTimer = null;
        }
        this.retryDelayMs = RECONNECT_FIRST_MS;
        const b = jsonBody(pkt);
        this.myId = intOf(b["id"], -1);
        this.nonce = strOf(b["nonce"]);
        this.serverName = loginName(strOf(b["server"]));
        this.issued = intOf(b["issued"], 0);
        this.loginMessage = loginFor(this.url, this.serverName, this.nonce, this.issued);
        this.voiceRadius = clamp(numOf(b["voice_radius"], 40.0), 5.0, 500.0);
        const rawFeatures = Array.isArray(b["features"]) ? b["features"] : [];
        this.features = rawFeatures
          .map((x) => strOf(x))
          .filter((x) => x.length > 0);
        const bt = strOf(b["boot"]);
        this.boot = bt.length <= 32 && isHex(bt) ? bt : "";

        // Send saved token BEFORE joining any room so rooms meet us signed in.
        if (this.token !== "") {
          this.tokenPending = true;
          this.sendBinary(jsonMsg(C_AUTH, { token: this.token }));
        }

        this.setStatus("online");
        this.startKeepalive();
        this.sendPing(); // immediate RTT sample on connect

        this.emit("welcome", {
          id: this.myId,
          serverName: this.serverName,
          nonce: this.nonce,
          issued: this.issued,
          loginMessage: this.loginMessage,
          voiceRadius: this.voiceRadius,
          features: [...this.features],
          boot: this.boot,
        });

        if (this.room !== "") {
          this.join(this.room);
        }
        break;
      }
      case S_AUTH: {
        const b = jsonBody(pkt);
        this.tokenPending = false;
        if (flagOf(b["ok"])) {
          this.wallet = cleanWallet(strOf(b["wallet"]));
          const nextTok = strOf(b["token"]);
          if (nextTok !== "") {
            this.token = nextTok.slice(0, 128);
          }
          this.tokenUrl = this.url;
          this.emit("auth", { wallet: this.wallet, token: this.token });
        } else {
          const wasTokenAttempt = this.token !== "" && (flagOf(b["token_expired"]) || strOf(b["reason"]).toLowerCase().includes("token"));
          if (Object.hasOwn(b, "nonce")) {
            this.nonce = strOf(b["nonce"]);
            this.issued = intOf(b["issued"], 0);
            this.loginMessage = loginFor(this.url, this.serverName, this.nonce, this.issued);
          }
          if (wasTokenAttempt || flagOf(b["token_expired"])) {
            this.token = "";
          }
          this.emit("authFailed", strOf(b["reason"]) || "refused");
        }
        break;
      }
      case S_PEER: {
        const b = jsonBody(pkt);
        const id = intOf(b["id"], -1);
        if (id < 0 || id === this.myId) {
          break;
        }
        const existing = this.peers.get(id);
        const wallet = cleanWallet(strOf(b["wallet"]));
        const guest = typeof b["guest"] === "boolean" ? b["guest"] : wallet === "";
        const rawAcc = Array.isArray(b["acc"]) ? b["acc"].slice(0, 8) : [];
        const peer: RemotePeer = {
          id,
          wallet,
          name: cleanText(strOf(b["name"]), NAME_MAX_CHARS),
          guest,
          head: cleanText(strOf(b["head"]), 24),
          body: cleanText(strOf(b["body"]), 24),
          acc: rawAcc.map((x) => cleanText(String(x), 24)).filter((x) => x.length > 0),
          interp: existing ? existing.interp : new NetInterp(),
        };
        this.peers.set(id, peer);
        this.emit("peerJoined", peer);
        break;
      }
      case S_PEER_LEAVE: {
        const id = unpackPeerLeave(pkt);
        if (id !== null && this.peers.delete(id)) {
          this.emit("peerLeft", id);
        }
        break;
      }
      case S_CHAT: {
        const b = jsonBody(pkt);
        const pa = Array.isArray(b["pos"]) ? b["pos"] : [];
        const pos: Vec3 | null =
          pa.length === 3
            ? { x: numOf(pa[0]), y: numOf(pa[1]), z: numOf(pa[2]) }
            : null;
        this.emit("chat", {
          id: intOf(b["id"], -1),
          wallet: cleanWallet(strOf(b["wallet"])),
          name: cleanText(strOf(b["name"]), NAME_MAX_CHARS),
          text: cleanText(strOf(b["text"]), CHAT_MAX_CHARS),
          pos,
        });
        break;
      }
      case S_NOTICE: {
        const b = jsonBody(pkt);
        this.emit("notice", {
          code: cleanText(strOf(b["code"]), 24),
          text: cleanText(strOf(b["text"]), 240),
        });
        break;
      }
      case S_LB:
      case S_DAILY_START:
      case S_DAILY_RESULT:
      case S_DAILY_BOARD: {
        this.resolvePendingRequest(jsonBody(pkt));
        break;
      }
      case S_INFO: {
        const raw = jsonBody(pkt);
        const info = parseServerInfo(raw);
        this.lastInfo = info;
        this.resolvePendingRequest(raw);
        this.emit("info", info);
        break;
      }
      case S_EVENT: {
        const ev = cleanEvent(jsonBody(pkt)["ev"]);
        if (ev) {
          this.emit("event", ev);
        }
        break;
      }
      case S_TG: {
        const line = cleanTgLine(jsonBody(pkt)["line"]);
        if (line) {
          this.emit("tgLine", line);
        }
        break;
      }
      case S_TG_HISTORY: {
        const raw = jsonBody(pkt)["lines"];
        const slice = Array.isArray(raw) ? raw.slice(-TG_HISTORY) : [];
        let lines: TgLine[] = [];
        for (const item of slice) {
          const cleaned = cleanTgLine(item);
          if (cleaned) {
            lines = mergeTgLine(lines, cleaned);
          }
        }
        this.emit("tgHistory", lines);
        break;
      }
      case S_TG_STATUS: {
        const b = jsonBody(pkt);
        const what = strOf(b["what"]);
        if (what === "send" || what === "prefs") {
          this.emit("tgStatus", {
            what,
            ok: flagOf(b["ok"]),
            error: cleanText(strOf(b["error"]), 200),
            retryS: clamp(intOf(b["retry_s"], 0), 0, 3600),
            code: cleanText(strOf(b["code"]), 16),
            moments: typeof b["moments"] === "boolean" ? b["moments"] : true,
          });
        }
        break;
      }
      case S_BUMP: {
        const b = unpackBumpRelay(pkt);
        if (b) {
          this.emit("bump", {
            fromId: b.from,
            targetId: b.target,
            yaw: b.dir,
            level: b.level,
          });
        }
        break;
      }
      case S_ROOM: {
        const b = jsonBody(pkt);
        this.emit("roomJoined", {
          room: strOf(b["room"]),
          count: intOf(b["peers"], 0),
        });
        break;
      }
      case S_ONLINE: {
        const b = jsonBody(pkt);
        const rawPlayers = Array.isArray(b["players"]) ? b["players"].slice(0, 500) : [];
        const rows: OnlinePlayerRow[] = [];
        for (const item of rawPlayers) {
          if (item !== null && typeof item === "object" && !Array.isArray(item)) {
            const r = item as Record<string, unknown>;
            const wallet = cleanWallet(strOf(r["wallet"]));
            if (wallet !== "") {
              const roomBase = cleanRoom(strOf(r["room"])).split("/")[0] ?? "";
              rows.push({
                wallet,
                name: cleanText(strOf(r["name"]), NAME_MAX_CHARS),
                room: roomBase,
                busy: flagOf(r["busy"]),
              });
            }
          }
        }
        this.emit("onlineList", {
          ok: flagOf(b["ok"]),
          rows,
          error: cleanText(strOf(b["error"]), 200),
        });
        break;
      }
      case S_INVITE: {
        const inv = cleanInvite(jsonBody(pkt)["invite"]);
        if (inv) {
          this.emit("invite", inv);
        }
        break;
      }
      case S_MATCH: {
        const m = jsonBody(pkt)["match"];
        if (m !== null && typeof m === "object" && !Array.isArray(m)) {
          this.emit("match", m as Record<string, unknown>);
        }
        break;
      }
      case S_MOVE: {
        const b = jsonBody(pkt);
        const mv = b["move"];
        if (mv !== null && typeof mv === "object" && !Array.isArray(mv)) {
          this.emit("matchMove", {
            matchId: strOf(b["match"]),
            move: mv as Record<string, unknown>,
          });
        }
        break;
      }
      case S_REFUSED: {
        const b = jsonBody(pkt);
        this.emit("refused", {
          what: cleanText(strOf(b["what"]), 24),
          error: cleanText(strOf(b["error"]), 200),
        });
        break;
      }
      default:
        break;
    }
  }
}

// --- Public CORS-enabled `/api/game-live` status helper ----------------------

export interface GameLiveRoom {
  readonly room: string;
  readonly players: number;
}

export interface GameLiveStatus {
  readonly status: string;
  readonly server: string;
  readonly live: {
    readonly players: number;
    readonly signedIn: number;
    readonly guests: number;
    readonly connections: number;
    readonly uptimeS: number;
    readonly rooms: readonly GameLiveRoom[];
    readonly boards: number;
  };
}

export async function fetchGameLive(
  options: { readonly url?: string; readonly timeoutMs?: number; readonly signal?: AbortSignal } = {},
): Promise<GameLiveStatus> {
  const endpoint = options.url ?? GAME_LIVE_API_URL;
  const timeoutSignal = AbortSignal.timeout(options.timeoutMs ?? 8_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;

  const res = await fetch(endpoint, { signal });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${endpoint}`);
  }
  const raw: unknown = await res.json();
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Malformed /api/game-live response");
  }
  const obj = raw as Record<string, unknown>;
  const liveRaw =
    obj["live"] !== null && typeof obj["live"] === "object" && !Array.isArray(obj["live"])
      ? (obj["live"] as Record<string, unknown>)
      : {};
  const rawRooms = Array.isArray(liveRaw["rooms"]) ? liveRaw["rooms"] : [];
  const rooms: GameLiveRoom[] = [];
  for (const r of rawRooms) {
    if (r !== null && typeof r === "object" && !Array.isArray(r)) {
      const rec = r as Record<string, unknown>;
      const room = cleanRoom(strOf(rec["room"]));
      if (room !== "") {
        rooms.push({ room, players: Math.max(0, intOf(rec["players"], 0)) });
      }
    }
  }

  return {
    status: strOf(obj["status"]) || "unknown",
    server: loginName(strOf(obj["server"])),
    live: {
      players: Math.max(0, intOf(liveRaw["players"], 0)),
      signedIn: Math.max(0, intOf(liveRaw["signedIn"], intOf(liveRaw["signed_in"], 0))),
      guests: Math.max(0, intOf(liveRaw["guests"], 0)),
      connections: Math.max(0, intOf(liveRaw["connections"], 0)),
      uptimeS: Math.max(0, intOf(liveRaw["uptimeS"], intOf(liveRaw["uptime_s"], 0))),
      rooms,
      boards: Math.max(0, intOf(liveRaw["boards"], 0)),
    },
  };
}
