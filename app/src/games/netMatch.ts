/**
 * Cross-Client Head-to-Head Replay (`NetMatch`), Honour-Bound Wager Engine
 * (`Wager` + `TableBook.allocate` + `Invites.pay_refusal`), and PulseChain
 * `BlockClock` — exact parity with:
 *  - `dysnomia-game/scripts/games/net_match.gd`
 *  - `dysnomia-game/scripts/games/wager.gd`
 *  - `dysnomia-game/scripts/games/table_book.gd` (`allocate`)
 *  - `dysnomia-game/scripts/net/invites.gd` (`pay_refusal`, `remember_agreed`)
 *  - `dysnomia-game/scripts/net/block_clock.gd`
 *
 * Pure simulation + digest parity so 2D web players and 3D Godot players produce
 * identical 32-character `C_RESULT` digests and settle wagers safely via `txGate`.
 */

import { formatUnits, parseAbiItem, type Address, type PublicClient } from "viem";
import { AFFECTION_ADDRESS } from "@/core/chain/addresses";
import {
  NAME_MAX_CHARS,
  cleanStake,
  cleanText,
  cleanWallet,
  intOf,
  shortWallet,
  strOf,
} from "@/net/proto";
import { Duel21, formatDuel21HandsGodot } from "./duel21";
import { EightBall, type EightBallShotOutcome } from "./eightBall";
import { formatPoolSnapshotGodot, sha256HexLower } from "./poolSim";

export const CARD_MARGIN_S = 2;
export const IDLE_CLAIM_MS = 600_000; // 10 min without a move
export const AGREED_WAGER_STORAGE_KEY = "dys2d:wagers-agreed:v1";

export type MatchKind = "pool" | "cards";
export type MatchStatus = "confirm" | "playing" | "over";
export type StakeState = "none" | "proposed" | "agreed" | "dropped";

export interface MatchMoveEntry {
  readonly seq: number;
  readonly by: number;
  readonly op: string;
  readonly a?: readonly number[];
  readonly t: number;
}

export interface MatchRecord {
  readonly id: string;
  readonly game: string;
  readonly players: readonly [string, string];
  readonly names: readonly [string, string];
  readonly stake: string;
  readonly room: string;
  readonly door: string;
  readonly created: number;
  status: string;
  result?: Record<string, unknown>;
  log: MatchMoveEntry[];
}

export interface ChainBlockStamp {
  readonly hash: string;
  readonly number: number;
  readonly timestamp?: number;
}

export interface LastPoolShot {
  readonly player: 0 | 1;
  readonly dx: number;
  readonly dy: number;
  readonly power: number;
  readonly before: BigInt64Array;
  readonly tx: string;
  readonly frames?: readonly BigInt64Array[];
}

export interface MatchState {
  readonly id: string;
  readonly kind: MatchKind;
  readonly net: boolean;
  readonly challenger: string;
  readonly invite: string;
  stake: bigint;
  readonly stakeText: string;
  readonly players: [string, string];
  names: [string, string];
  status: MatchStatus;
  readonly game: EightBall | Duel21;
  winner: string;
  loser: string;
  push: boolean;
  createdBlock: number;
  lastBlock: number;
  endBlock: number;
  dealBlock: number;
  readonly events: string[];
  paid: boolean | null;
  paidBlock: number;
  checkedBlock: number;
  checkNote: string;
  seated: [boolean, boolean];
  stakeOk: [boolean, boolean];
  stakeState: StakeState;
  endT: number;
  moves: number;
  readonly room: string;
  readonly door: string;
  waiting: string;
  disputed: boolean;
  abandoned: boolean;
  agreed: boolean;
  lastShot?: LastPoolShot;
}

export type WagerCode =
  | "none"
  | "proposed"
  | "agreed"
  | "dropped"
  | "push"
  | "owed"
  | "paid"
  | "unpaid"
  | "disputed";

export interface WagerDebt {
  readonly match: MatchState;
  readonly loser: string;
  readonly winner: string;
  readonly stake: bigint;
  readonly endBlock: number;
}

/** `"5"` / `"0.25"` Ⓐ → wei (18 decimals). `""` → `0n`. */
export function stakeToWei(raw: string): bigint {
  const s = cleanStake(raw);
  if (s === "" || s === "!") return 0n;
  const parts = s.split(".");
  const whole = parts[0] ?? "0";
  const frac = (parts[1] ?? "").slice(0, 18).padEnd(18, "0");
  const digits = `${whole}${frac}`.replace(/^0+/, "");
  return digits === "" ? 0n : BigInt(digits);
}

/** Formats wei as crisp `"5 Ⓐ"` / `"0.25 Ⓐ"` matching `NetMatch.fmt`. */
export function formatStakeAffection(wei: bigint): string {
  if (wei <= 0n) return "0 Ⓐ";
  const raw = formatUnits(wei, 18);
  const trimmed = raw.includes(".") ? raw.replace(/\.?0+$/, "") : raw;
  return `${trimmed} Ⓐ`;
}

export function anchorOf(tMs: number): number {
  return Math.ceil(tMs / 1000.0) + CARD_MARGIN_S;
}

function utcClock(unixS: number): string {
  return new Date(Math.trunc(unixS) * 1000)
    .toISOString()
    .replace("T", " ")
    .replace(/\.\d{3}Z$/, " UTC");
}

function isFullBlockHash(h: string): boolean {
  return /^0x[0-9a-fA-F]{64}$/.test(h);
}

export function describePoolShot(r: EightBallShotOutcome): string {
  const bits: string[] = [];
  const pot = (r.pocketed ?? []).filter((b) => b !== 0);
  if (pot.length > 0) {
    bits.push(`potted ${pot.join(", ")}`);
  }
  if (r.scratch) {
    bits.push("scratch");
  } else if (r.foul) {
    bits.push("foul");
  }
  if (r.assigned) {
    bits.push(`takes ${r.assigned}`);
  }
  return `shot: ${bits.length > 0 ? bits.join("; ") : "nothing down"}`;
}

export function parseMoveEntry(raw: unknown): MatchMoveEntry | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const d = raw as Record<string, unknown>;
  const rawArgs = Array.isArray(d["a"]) ? d["a"] : [];
  const a: number[] = [];
  for (const item of rawArgs.slice(0, 8)) {
    a.push(intOf(item, 0));
  }
  return {
    seq: intOf(d["seq"], 0),
    by: intOf(d["by"], -1),
    op: strOf(d["op"]),
    a,
    t: intOf(d["t"], 0),
  };
}

export function cleanMatchRecord(raw: Record<string, unknown>): MatchRecord {
  const rawPlayers = Array.isArray(raw["players"]) && raw["players"].length === 2
    ? raw["players"]
    : ["", ""];
  const rawNames = Array.isArray(raw["names"]) && raw["names"].length === 2
    ? raw["names"]
    : ["", ""];
  const players: [string, string] = [
    cleanWallet(strOf(rawPlayers[0])),
    cleanWallet(strOf(rawPlayers[1])),
  ];
  const names: [string, string] = [
    cleanText(strOf(rawNames[0]), NAME_MAX_CHARS),
    cleanText(strOf(rawNames[1]), NAME_MAX_CHARS),
  ];
  const cleanedStake = cleanStake(strOf(raw["stake"]));
  const stake = cleanedStake === "!" ? "" : cleanedStake;
  const rawLog = Array.isArray(raw["log"]) ? raw["log"] : [];
  const log: MatchMoveEntry[] = [];
  for (const item of rawLog) {
    const entry = parseMoveEntry(item);
    if (entry) log.push(entry);
  }
  const result =
    raw["result"] !== null && typeof raw["result"] === "object" && !Array.isArray(raw["result"])
      ? (raw["result"] as Record<string, unknown>)
      : undefined;

  return {
    id: strOf(raw["id"]),
    game: strOf(raw["game"]),
    players,
    names,
    stake,
    room: strOf(raw["room"]).toLowerCase(),
    door: strOf(raw["door"]) || "arcade",
    created: intOf(raw["created"], 0),
    status: strOf(raw["status"]) || "live",
    ...(result ? { result } : {}),
    log,
  };
}

export class NetMatch {
  readonly rec: MatchRecord;
  readonly m: MatchState;
  applied = 0;
  dealAnchor = -1;
  private lastMoveT = 0;

  constructor(rawRecord: Record<string, unknown> | MatchRecord = {}) {
    const record =
      "log" in rawRecord &&
      Array.isArray(rawRecord.log) &&
      typeof rawRecord.id === "string" &&
      Array.isArray(rawRecord.players) &&
      typeof rawRecord.created === "number" &&
      "status" in rawRecord
        ? cleanMatchRecord(rawRecord as unknown as Record<string, unknown>)
        : cleanMatchRecord(rawRecord as Record<string, unknown>);

    this.rec = record;
    const kind: MatchKind = record.game === "pool" ? "pool" : "cards";
    const stake = record.stake;
    const game = kind === "pool" ? new EightBall() : new Duel21();

    this.m = {
      id: record.id,
      kind,
      net: true,
      challenger: record.players[0],
      invite: record.players[1],
      stake: stakeToWei(stake),
      stakeText: stake,
      players: [record.players[0], record.players[1]],
      names: [record.names[0], record.names[1]],
      status: stake !== "" ? "confirm" : "playing",
      game,
      winner: "",
      loser: "",
      push: false,
      createdBlock: -1,
      lastBlock: -1,
      endBlock: -1,
      dealBlock: -1,
      events: [],
      paid: null,
      paidBlock: -1,
      checkedBlock: -1,
      checkNote: "",
      seated: [false, false],
      stakeOk: [false, false],
      stakeState: stake !== "" ? "proposed" : "none",
      endT: -1,
      moves: 0,
      room: record.room,
      door: record.door,
      waiting: "",
      disputed: false,
      abandoned: false,
      agreed: false,
    };

    this.lastMoveT = record.created;
    if (this.m.status === "playing") {
      this.begin(this.lastMoveT);
    }
  }

  static turnOf(m: MatchState): -1 | 0 | 1 {
    if (m.status !== "playing") return -1;
    return m.game.turn;
  }

  id(): string {
    return this.m.id;
  }

  lastMoveTime(): number {
    return this.lastMoveT;
  }

  claimableBy(who: 0 | 1, nowMs: number): boolean {
    const turn = NetMatch.turnOf(this.m);
    return (
      this.m.status === "playing" &&
      turn >= 0 &&
      turn !== who &&
      nowMs - this.lastMoveT >= IDLE_CLAIM_MS
    );
  }

  over(): boolean {
    return this.m.status === "over";
  }

  indexOf(wallet: string): -1 | 0 | 1 {
    if (wallet === "") return -1;
    const lw = wallet.toLowerCase();
    if (this.m.players[0] === lw) return 0;
    if (this.m.players[1] === lw) return 1;
    return -1;
  }

  nameOf(i: 0 | 1): string {
    const n = this.m.names[i];
    return n !== "" ? n : shortWallet(this.m.players[i]);
  }

  private begin(tMs: number): void {
    this.m.status = "playing";
    this.lastMoveT = tMs;
    if (this.m.kind === "cards") {
      this.dealAnchor = anchorOf(tMs);
      this.m.events.push(`the deal: the first block at or after ${utcClock(this.dealAnchor)}`);
    } else {
      this.m.events.push(`the break: ${this.nameOf(0)}`);
    }
  }

  /** Cards: unix second whose first block deals; `-1` when nothing pending. */
  needsBlock(): number {
    return this.dealAnchor;
  }

  /** Applies the deal block (`{hash, number}`). Returns `false` if malformed. */
  deal(block: Partial<ChainBlockStamp>): boolean {
    if (this.dealAnchor < 0) return false;
    const h = strOf(block.hash);
    if (!isFullBlockHash(h)) return false;
    (this.m.game as Duel21).deal(h);
    this.dealAnchor = -1;
    this.m.dealBlock = intOf(block.number, -1);
    this.m.createdBlock = this.m.dealBlock;
    this.m.lastBlock = this.m.dealBlock;
    this.m.events.push(`dealt from block ${this.m.dealBlock}`);
    return true;
  }

  /** Unix second whose first block draws a card for move `e`, or `-1`. */
  hashAnchor(e: MatchMoveEntry): number {
    if (this.m.kind !== "cards" || this.m.status !== "playing" || e.op !== "hit") {
      return -1;
    }
    const d = this.m.game as Duel21;
    if (d.over() || !d.dealt || e.by !== d.turn) {
      return -1;
    }
    return anchorOf(e.t);
  }

  /**
   * Replays one move entry `{seq, by, op, a, t}`. Exact parity with `net_match.gd:179`.
   * Pass `frameEvery > 0` for UI playback animations on pool shots without altering physics.
   */
  apply(
    e: MatchMoveEntry,
    block: Partial<ChainBlockStamp> = {},
    frameEvery: number = 0,
  ): { readonly ok: boolean; readonly why?: string } {
    this.applied += 1;
    this.m.moves = this.applied;
    const who = e.by;
    const op = e.op;
    const a = e.a ?? [];
    const t = e.t;

    if (who !== 0 && who !== 1) {
      return { ok: false, why: "not a player" };
    }
    if (this.dealAnchor >= 0) {
      return { ok: false, why: "the deal is not read yet" };
    }

    const other: 0 | 1 = who === 0 ? 1 : 0;

    switch (op) {
      case "sit":
        this.m.seated[who] = true;
        return { ok: true };
      case "stake_ok":
      case "stake_no": {
        if (this.m.status !== "confirm") {
          return { ok: false, why: "no stake to confirm" };
        }
        if (op === "stake_no") {
          this.m.stake = 0n;
          this.m.stakeState = "dropped";
          this.m.events.push(`${this.nameOf(who)} played without the stake`);
          this.begin(t);
          return { ok: true };
        }
        this.m.stakeOk[who] = true;
        if (this.m.stakeOk[0] && this.m.stakeOk[1]) {
          this.m.stakeState = "agreed";
          this.m.events.push(`stake agreed: ${formatStakeAffection(this.m.stake)} (honour-bound)`);
          this.begin(t);
        }
        return { ok: true };
      }
      case "concede": {
        if (this.m.status === "over") {
          return { ok: false, why: "the game is over" };
        }
        if (this.m.status === "confirm") {
          this.m.stake = 0n;
          this.m.stakeState = "dropped";
        }
        this.finish(other, t, `${this.nameOf(who)} conceded`);
        return { ok: true };
      }
      case "claim": {
        if (
          this.m.status !== "playing" ||
          NetMatch.turnOf(this.m) === who ||
          t - this.lastMoveT < IDLE_CLAIM_MS
        ) {
          return { ok: false, why: "not claimable" };
        }
        this.finish(
          who,
          t,
          `claimed after ${Math.trunc((t - this.lastMoveT) / 1000)} s without a move`,
        );
        return { ok: true };
      }
      default:
        break;
    }

    if (this.m.status !== "playing") {
      return { ok: false, why: "not playing" };
    }

    if (this.m.kind === "pool" && op === "shot" && a.length === 3) {
      const g = this.m.game as EightBall;
      const before = g.sim.snapshot();
      const dx = Math.max(-100_000, Math.min(100_000, Math.trunc(a[0]!)));
      const dy = Math.max(-100_000, Math.min(100_000, Math.trunc(a[1]!)));
      const pw = Math.max(1, Math.min(1000, Math.trunc(a[2]!)));
      const r = g.shot(who, dx, dy, pw, frameEvery);
      if (!r.ok) {
        return r.why !== undefined ? { ok: false, why: r.why } : { ok: false };
      }
      this.lastMoveT = t;
      this.m.lastShot = {
        player: who,
        dx,
        dy,
        power: pw,
        before,
        tx: `net:${this.m.id}:${e.seq || this.applied}`,
        ...(r.frames ? { frames: r.frames } : {}),
      };
      this.m.events.push(describePoolShot(r));
      if (g.over() && (g.winner === 0 || g.winner === 1)) {
        this.finish(g.winner, t, r.result ?? "");
      }
      return { ok: true };
    }

    if (this.m.kind === "cards" && (op === "hit" || op === "stand")) {
      const d = this.m.game as Duel21;
      if (op === "hit") {
        const h = strOf(block.hash);
        if (this.hashAnchor(e) < 0 || !isFullBlockHash(h)) {
          return { ok: false, why: "no card block" };
        }
        const r = d.hit(who, h);
        if (!r.ok) {
          return r.why !== undefined ? { ok: false, why: r.why } : { ok: false };
        }
        this.m.lastBlock = intOf(block.number, -1);
        this.lastMoveT = t;
        this.m.events.push(
          `${this.nameOf(who)} hit → ${Duel21.cardName(r.card!)}${r.bust ? " bust" : ""} (block ${this.m.lastBlock})`,
        );
      } else {
        const r = d.stand(who);
        if (!r.ok) {
          return r.why !== undefined ? { ok: false, why: r.why } : { ok: false };
        }
        this.lastMoveT = t;
        this.m.events.push(`${this.nameOf(who)} stand`);
      }

      if (d.over()) {
        if (d.winner === 2) {
          this.m.status = "over";
          this.m.push = true;
          this.m.endT = t;
          this.m.events.push(`push: ${Duel21.total(d.hands[0])} each`);
        } else if (d.winner === 0 || d.winner === 1) {
          this.finish(
            d.winner,
            t,
            `${Duel21.total(d.hands[0])} vs ${Duel21.total(d.hands[1])}`,
          );
        }
      }
      return { ok: true };
    }

    return { ok: false, why: "unknown move" };
  }

  private finish(winnerIdx: 0 | 1, t: number, why: string): void {
    const loserIdx: 0 | 1 = winnerIdx === 0 ? 1 : 0;
    this.m.status = "over";
    this.m.winner = this.m.players[winnerIdx];
    this.m.loser = this.m.players[loserIdx];
    this.m.endT = t;
    if (why !== "") {
      this.m.events.push(why);
    }
    this.m.events.push(`${this.nameOf(winnerIdx)} won`);
  }

  /** `0 | 1`, `2` for push, `-1` while not over. */
  winnerIndex(): -1 | 0 | 1 | 2 {
    if (!this.over()) return -1;
    if (this.m.push) return 2;
    if (this.m.players[0] === this.m.winner) return 0;
    if (this.m.players[1] === this.m.winner) return 1;
    return -1;
  }

  /**
   * Exact 32-char lowercase hex fingerprint matching `NetMatch.digest()`
   * (`net_match.gd:289`) for cross-client `C_RESULT` agreement.
   */
  digest(): string {
    const state =
      this.m.kind === "pool"
        ? formatPoolSnapshotGodot((this.m.game as EightBall).sim.snapshot())
        : formatDuel21HandsGodot((this.m.game as Duel21).hands);
    return sha256HexLower(`${this.m.id}|${this.m.status}|${this.winnerIndex()}|${state}`).slice(
      0,
      32,
    );
  }

  /** Pure synchronous replay of a complete match log (for unit tests & tools). */
  static replay(
    record: Record<string, unknown> | MatchRecord,
    hashFor: (unixS: number) => ChainBlockStamp,
  ): NetMatch {
    const nm = new NetMatch(record);
    for (const e of nm.rec.log) {
      if (nm.needsBlock() >= 0) {
        nm.deal(hashFor(nm.needsBlock()));
      }
      const a = nm.hashAnchor(e);
      nm.apply(e, a >= 0 ? hashFor(a) : {});
    }
    if (nm.needsBlock() >= 0) {
      nm.deal(hashFor(nm.needsBlock()));
    }
    return nm;
  }
}

// --- Honour-Bound Wager Engine (`wager.gd` + `invites.gd` + `table_book.gd`) ---

export function wagerCode(m: MatchState | null): WagerCode {
  if (!m) return "none";
  if (m.disputed) return "disputed";
  const state = m.stakeState;
  if (state === "none" || state === "dropped") return state;
  if (m.status === "confirm") return "proposed";
  if (m.status !== "over") return "agreed";
  if (m.push) return "push";
  if (m.paid === true) return "paid";
  if (m.paid === false) return "unpaid";
  return "owed";
}

export function wagerDebt(m: MatchState | null): WagerDebt | null {
  if (!m) return null;
  const c = wagerCode(m);
  if (c !== "owed" && c !== "paid" && c !== "unpaid") return null;
  return {
    match: m,
    loser: m.loser,
    winner: m.winner,
    stake: m.stake,
    endBlock: m.endBlock,
  };
}

export function wagerText(
  m: MatchState,
  me: string,
  display?: (wallet: string) => string,
): string {
  const meLower = me.toLowerCase();
  const nm = (w: string): string => {
    if (w !== "" && w === meLower) return "you";
    return display ? display(w) : shortWallet(w);
  };
  const owes = (w: string): string => (w !== "" && w === meLower ? "you owe" : `${nm(w)} owes`);
  const amt = formatStakeAffection(m.stake);

  switch (wagerCode(m)) {
    case "none":
      return "no stake";
    case "disputed":
      return "disputed: the two tables replayed differently, so there is no result and nobody owes";
    case "dropped":
      return "played without a stake";
    case "proposed": {
      const waiting: string[] = [];
      for (let i = 0; i < 2; i++) {
        if (!m.stakeOk[i]) waiting.push(nm(m.players[i]!));
      }
      return `stake ${amt} proposed · waiting for ${waiting.join(" and ")} to confirm`;
    }
    case "agreed":
      return `stake ${amt} agreed (honour-bound: the loser pays the winner)`;
    case "push":
      return `push: nobody owes the ${amt} stake`;
    case "owed":
      return `${owes(m.loser)} ${nm(m.winner)} ${amt} · checking the chain for the payment…`;
    case "paid":
      return `✓ paid: ${nm(m.loser)} → ${nm(m.winner)} ${amt}, Transfer in block ${m.paidBlock}`;
    case "unpaid":
      return `⚠ unpaid: ${owes(m.loser)} ${nm(m.winner)} ${amt} (no Transfer on chain since block ${m.endBlock >= 0 ? m.endBlock : "—"})`;
  }
}

export function wagerShort(m: MatchState, me: string): string {
  const meLower = me.toLowerCase();
  const amt = formatStakeAffection(m.stake);
  switch (wagerCode(m)) {
    case "none":
      return "no stake";
    case "dropped":
      return "no stake (declined)";
    case "proposed":
      return `stake ${amt}? both confirm`;
    case "agreed":
      return `stake ${amt} · honour-bound`;
    case "push":
      return "push · nobody owes";
    case "disputed":
      return "disputed · nobody owes";
    case "owed": {
      const who =
        m.loser === meLower ? "you owe" : m.winner === meLower ? "owed to you:" : "owed";
      return `${who} ${amt} · checking the chain`;
    }
    case "paid":
      return `✓ ${amt} paid · block ${m.paidBlock}`;
    case "unpaid":
      return `⚠ ${amt} unpaid${m.loser === meLower ? " (yours to pay)" : ""}`;
  }
}

export function wagerIOwe(m: MatchState | null, me: string): boolean {
  return m !== null && wagerCode(m) === "unpaid" && m.loser === me.toLowerCase();
}

/**
 * Exact security guard (`Invites.pay_refusal`, `invites.gd:376`):
 * Ensures a dishonest game server can NEVER invent a debt, alter the stake, or
 * redirect payment to a third party. Returns `""` if safe to pay via `txGate`.
 */
export function wagerPayRefusal(m: MatchState, wallet: string, localAgreedStake: string): string {
  const w = cleanWallet(wallet);
  const winner = cleanWallet(m.winner);
  const loser = cleanWallet(m.loser);
  if (
    m.players.length !== 2 ||
    winner === "" ||
    loser === "" ||
    winner === loser ||
    !m.players.includes(winner) ||
    !m.players.includes(loser)
  ) {
    return "the server's record of this game is not two players with a winner and a loser";
  }
  if (w !== loser) {
    return "the connected wallet is not the one that lost";
  }
  const st = cleanStake(m.stakeText);
  if (st === "" || st === "!" || stakeToWei(st) !== m.stake) {
    return "the stake in the server's record is not a valid amount of Ⓐ";
  }
  if (localAgreedStake !== st) {
    return `this computer has no record of you agreeing to a ${st} Ⓐ stake on this game (the server says you did). Wagers are honour-bound: if you did agree, you can pay it yourself with a plain transfer from your wallet`;
  }
  return "";
}

/** Local persistence of stakes explicitly confirmed (`stake_ok`) from this browser. */
export function rememberAgreedStake(matchId: string, wallet: string, stakeText: string): void {
  const w = cleanWallet(wallet);
  const st = cleanStake(stakeText);
  if (matchId === "" || w === "" || st === "" || st === "!") return;
  if (typeof window === "undefined" || !window.localStorage) return;
  try {
    const raw = window.localStorage.getItem(AGREED_WAGER_STORAGE_KEY);
    const map: Record<string, string> = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    map[`${matchId}|${w}`] = st;
    // Cap to most recent 200 entries
    const keys = Object.keys(map);
    if (keys.length > 200) {
      for (const old of keys.slice(0, keys.length - 200)) {
        delete map[old];
      }
    }
    window.localStorage.setItem(AGREED_WAGER_STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* ignore quota errors */
  }
}

export function loadAgreedStake(matchId: string, wallet: string): string {
  const w = cleanWallet(wallet);
  if (matchId === "" || w === "") return "";
  if (typeof window === "undefined" || !window.localStorage) return "";
  try {
    const raw = window.localStorage.getItem(AGREED_WAGER_STORAGE_KEY);
    if (!raw) return "";
    const map = JSON.parse(raw) as Record<string, string>;
    return typeof map[`${matchId}|${w}`] === "string" ? map[`${matchId}|${w}`]! : "";
  } catch {
    return "";
  }
}

export interface DebtAllocationInput {
  readonly stake: bigint;
  readonly endBlock: number;
}

export interface TransferSample {
  readonly block: number;
  readonly value: bigint;
}

export interface DebtAllocationResult {
  paid: boolean;
  remaining: bigint;
  paidBlock: number;
}

/**
 * Exact parity with `TableBook.allocate()` (`table_book.gd:316`):
 * Allocates `AFFECTION` transfers between a loser→winner pair to oldest unpaid
 * debts that ended at or before each transfer's block.
 */
export function allocateDebts(
  debts: readonly DebtAllocationInput[],
  transfers: readonly TransferSample[],
): DebtAllocationResult[] {
  const out: DebtAllocationResult[] = debts.map((d) => ({
    paid: false,
    remaining: d.stake,
    paidBlock: -1,
  }));
  for (const t of transfers) {
    let left = t.value;
    for (let i = 0; i < debts.length; i++) {
      if (left <= 0n) break;
      const item = out[i]!;
      if (item.paid || debts[i]!.endBlock > t.block) continue;
      if (left >= item.remaining) {
        left -= item.remaining;
        item.remaining = 0n;
        item.paid = true;
        item.paidBlock = t.block;
      } else {
        item.remaining -= left;
        left = 0n;
      }
    }
  }
  return out;
}

// --- PulseChain BlockClock (`block_clock.gd`) --------------------------------

const BLOCK_S_EST = 10;
const BLOCK_CLOCK_MAX_READS = 80;
const blockCache = new Map<number, { hash: string; number: number; timestamp: number }>();
const anchorCache = new Map<number, { hash: string; number: number; timestamp: number }>();

async function readChainBlock(
  client: PublicClient,
  target: "latest" | number,
): Promise<{ hash: string; number: number; timestamp: number } | null> {
  if (typeof target === "number" && blockCache.has(target)) {
    return blockCache.get(target)!;
  }
  try {
    const blk =
      target === "latest"
        ? await client.getBlock({ blockTag: "latest" })
        : await client.getBlock({ blockNumber: BigInt(target) });
    if (!blk || !blk.hash || blk.number === null) return null;
    const rec = {
      hash: blk.hash.toLowerCase(),
      number: Number(blk.number),
      timestamp: Number(blk.timestamp),
    };
    if (!isFullBlockHash(rec.hash)) return null;
    blockCache.set(rec.number, rec);
    return rec;
  } catch {
    return null;
  }
}

/**
 * Finds the exact first PulseChain block with `timestamp >= unixS` (read-only).
 * Never fabricates a hash: returns `{ ok: false, error }` if the chain cannot
 * be read or the target timestamp has not yet been mined.
 */
export async function findFirstBlockAtOrAfter(
  client: PublicClient,
  unixS: number,
): Promise<
  | { readonly ok: true; readonly hash: string; readonly number: number; readonly timestamp: number }
  | { readonly ok: false; readonly error: string }
> {
  const cached = anchorCache.get(unixS);
  if (cached) return { ok: true, ...cached };

  const head = await readChainBlock(client, "latest");
  if (!head) {
    return { ok: false, error: "latest block could not be read: —" };
  }
  if (head.timestamp < unixS) {
    return { ok: false, error: `waiting for block at or after ${unixS}…` };
  }

  const top = head.number;
  let n = Math.max(0, top - Math.max(0, Math.floor((head.timestamp - unixS) / BLOCK_S_EST)));
  let b = n === top ? head : await readChainBlock(client, n);
  let reads = 0;

  for (let i = 0; i < 3 && b; i++) {
    const step = Math.trunc((unixS - b.timestamp) / BLOCK_S_EST);
    if (Math.abs(step) < 2) break;
    n = Math.max(0, Math.min(top, n + step));
    b = await readChainBlock(client, n);
    reads += 1;
  }

  while (b && reads < BLOCK_CLOCK_MAX_READS) {
    reads += 1;
    if (b.timestamp < unixS) {
      if (n >= top) {
        return { ok: false, error: "chain head moved back: —" };
      }
      n += 1;
      b = await readChainBlock(client, n);
      continue;
    }
    if (n > 0) {
      const prev = await readChainBlock(client, n - 1);
      if (!prev) {
        b = null;
        break;
      }
      if (prev.timestamp >= unixS) {
        n -= 1;
        b = prev;
        continue;
      }
    }
    break;
  }

  if (!b || reads >= BLOCK_CLOCK_MAX_READS) {
    return { ok: false, error: "block could not be read: —" };
  }
  anchorCache.set(unixS, b);
  return { ok: true, ...b };
}

const TRANSFER_EVENT = parseAbiItem(
  "event Transfer(address indexed from, address indexed to, uint256 value)",
);

/**
 * Checks PulseChain `AFFECTION` `Transfer(loser → winner)` logs from `endBlock`
 * to latest head and returns honest paid/unpaid/error status.
 */
export async function checkWagerPaidOnChain(
  client: PublicClient,
  m: MatchState,
): Promise<{
  readonly ok: boolean;
  readonly paid: boolean | null;
  readonly paidBlock: number;
  readonly endBlock: number;
  readonly checkedBlock: number;
  readonly note: string;
}> {
  const debt = wagerDebt(m);
  if (!debt) {
    return { ok: true, paid: null, paidBlock: -1, endBlock: m.endBlock, checkedBlock: -1, note: "" };
  }
  let endBlock = m.endBlock;
  if (endBlock < 0 && m.endT > 0) {
    const blk = await findFirstBlockAtOrAfter(client, Math.ceil(m.endT / 1000));
    if (!blk.ok) {
      return {
        ok: false,
        paid: null,
        paidBlock: -1,
        endBlock: -1,
        checkedBlock: -1,
        note: `end block unread: ${blk.error}`,
      };
    }
    endBlock = blk.number;
  }
  if (endBlock < 0) {
    return {
      ok: false,
      paid: null,
      paidBlock: -1,
      endBlock: -1,
      checkedBlock: -1,
      note: "end block unknown: —",
    };
  }
  try {
    const head = Number(await client.getBlockNumber());
    const logs = await client.getLogs({
      address: AFFECTION_ADDRESS,
      event: TRANSFER_EVENT,
      args: {
        from: debt.loser as Address,
        to: debt.winner as Address,
      },
      fromBlock: BigInt(endBlock),
      toBlock: BigInt(Math.max(endBlock, head)),
    });
    const transfers: TransferSample[] = logs.map((lg) => ({
      block: Number(lg.blockNumber ?? 0n),
      value: (lg.args.value ?? 0n) as bigint,
    }));
    const alloc = allocateDebts([{ stake: debt.stake, endBlock }], transfers);
    const first = alloc[0]!;
    return {
      ok: true,
      paid: first.paid,
      paidBlock: first.paidBlock,
      endBlock,
      checkedBlock: head,
      note: "",
    };
  } catch {
    return {
      ok: false,
      paid: null,
      paidBlock: -1,
      endBlock,
      checkedBlock: -1,
      note: "Transfer logs could not be read: —",
    };
  }
}
