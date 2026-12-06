/**
 * Deterministic Twenty-One (`Duel21`) — exact bit-for-bit port of
 * `dysnomia-game/scripts/games/duel21.gd`.
 *
 * Every card is drawn from a single 52-card deck using:
 *   `SHA-256("<block_hash_lower>:<draws>").slice(0, 14)` (56-bit uint) `% deck.length`
 *
 * Player 0 (challenger) acts first (hit until stand or bust), then Player 1.
 * Closer to 21 without going over wins; tie = push (`winner = 2`).
 */

import { sha256HexLower } from "./poolSim";

export const DUEL21_RANKS = [
  "A",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
  "10",
  "J",
  "Q",
  "K",
] as const;

export const DUEL21_SUITS = ["♠", "♥", "♦", "♣"] as const;

export type Duel21Winner = -1 | 0 | 1 | 2; // -1 none yet, 2 = push

export interface Duel21HitResult {
  readonly ok: boolean;
  readonly why?: string;
  readonly card?: number;
  readonly bust?: boolean;
}

export interface Duel21StandResult {
  readonly ok: boolean;
  readonly why?: string;
}

export class Duel21 {
  deck: number[];
  hands: [number[], number[]] = [[], []];
  turn: 0 | 1 = 0;
  stood: [boolean, boolean] = [false, false];
  winner: Duel21Winner = -1;
  draws = 0;
  dealt = false;

  constructor() {
    this.deck = Array.from({ length: 52 }, (_, i) => i);
  }

  static cardName(c: number): string {
    return `${DUEL21_RANKS[c % 13]!}${DUEL21_SUITS[Math.floor(c / 13)]!}`;
  }

  static cardParts(c: number): {
    readonly rank: string;
    readonly suit: string;
    readonly red: boolean;
  } {
    const suitIdx = Math.floor(c / 13);
    return {
      rank: DUEL21_RANKS[c % 13]!,
      suit: DUEL21_SUITS[suitIdx]!,
      red: suitIdx === 1 || suitIdx === 2,
    };
  }

  static total(hand: readonly number[]): number {
    let t = 0;
    let aces = 0;
    for (const c of hand) {
      const r = c % 13;
      if (r === 0) {
        aces += 1;
        t += 11;
      } else if (r >= 9) {
        t += 10;
      } else {
        t += r + 1;
      }
    }
    while (t > 21 && aces > 0) {
      t -= 10;
      aces -= 1;
    }
    return t;
  }

  static isSoft(hand: readonly number[]): boolean {
    let t = 0;
    let aces = 0;
    for (const c of hand) {
      const r = c % 13;
      if (r === 0) {
        aces += 1;
        t += 11;
      } else if (r >= 9) {
        t += 10;
      } else {
        t += r + 1;
      }
    }
    while (t > 21 && aces > 0) {
      t -= 10;
      aces -= 1;
    }
    return aces > 0;
  }

  over(): boolean {
    return this.winner !== -1;
  }

  /** Draws one card for `player` from `blockHash` (`0x...`) + running `draws`. */
  private draw(player: 0 | 1, blockHash: string): number {
    const h = sha256HexLower(`${blockHash.toLowerCase()}:${this.draws}`);
    this.draws += 1;
    // Exact 56-bit positive integer matching Godot `h.substr(0, 14).hex_to_int()`
    const n = BigInt(`0x${h.slice(0, 14)}`);
    const idx = Number(n % BigInt(this.deck.length));
    const card = this.deck[idx]!;
    this.deck.splice(idx, 1);
    this.hands[player].push(card);
    return card;
  }

  /** Deals two cards each `(0, 1, 0, 1)` from the accept/deal block hash. */
  deal(blockHash: string): void {
    if (this.dealt) return;
    this.dealt = true;
    for (let i = 0; i < 4; i++) {
      this.draw((i % 2) as 0 | 1, blockHash);
    }
  }

  hit(player: 0 | 1, blockHash: string): Duel21HitResult {
    if (this.over() || !this.dealt || player !== this.turn) {
      return { ok: false, why: "not this player's turn" };
    }
    const card = this.draw(player, blockHash);
    if (Duel21.total(this.hands[player]) > 21) {
      this.winner = player === 0 ? 1 : 0;
      return { ok: true, card, bust: true };
    }
    return { ok: true, card, bust: false };
  }

  stand(player: 0 | 1): Duel21StandResult {
    if (this.over() || !this.dealt || player !== this.turn) {
      return { ok: false, why: "not this player's turn" };
    }
    this.stood[player] = true;
    if (player === 0) {
      this.turn = 1;
    } else {
      const a = Duel21.total(this.hands[0]);
      const b = Duel21.total(this.hands[1]);
      this.winner = a === b ? 2 : a > b ? 0 : 1;
    }
    return { ok: true };
  }
}

/** Exact Godot `str(d.hands)` formatting (`"[[12, 34], [5, 19]]"`). */
export function formatDuel21HandsGodot(hands: readonly [readonly number[], readonly number[]]): string {
  return `[[${hands[0].join(", ")}], [${hands[1].join(", ")}]]`;
}

/** Generates a deterministic local practice block hash (offline/solo practice only). */
export function practiceCardHash(nonce: string): string {
  return `0x${sha256HexLower(`dys2d:practice21:${nonce}`)}`;
}
