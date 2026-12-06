/**
 * Deterministic 8-Ball Rules (`EightBall`) — exact port of
 * `dysnomia-game/scripts/games/eight_ball.gd`.
 *
 * Player 0 = challenger (breaks); Player 1 = acceptor.
 *  - Solids = 1..7, Stripes = 9..15, Eight = 8, Cue = 0.
 *  - Groups assign on the first clean (non-foul) pocket of an object ball.
 *  - Foul (scratch, no contact, or wrong first ball once groups set) passes turn;
 *    pocketed cue ball spots back on the head spot.
 *  - Pocketing the 8 wins iff `wasCleared && !foul`, otherwise loses immediately.
 */

import { POOL_POCKETS, POOL_R, PoolSim } from "./poolSim";

export type BallGroup = "" | "solids" | "stripes";

export interface EightBallShotOutcome {
  readonly ok: boolean;
  readonly why?: string;
  readonly player?: 0 | 1;
  readonly pocketed?: readonly number[];
  readonly firstContact?: number;
  readonly scratch?: boolean;
  readonly foul?: boolean;
  readonly assigned?: BallGroup;
  readonly next?: 0 | 1;
  readonly result?: "won" | "lost on the eight";
  readonly frames?: readonly BigInt64Array[];
}

export class EightBall {
  readonly sim = new PoolSim();
  turn: 0 | 1 = 0;
  groups: [BallGroup, BallGroup] = ["", ""];
  winner: -1 | 0 | 1 = -1;
  shots = 0;
  last: EightBallShotOutcome | null = null;

  static groupOf(b: number): BallGroup {
    if (b >= 1 && b <= 7) return "solids";
    if (b >= 9 && b <= 15) return "stripes";
    return "";
  }

  cleared(player: 0 | 1): boolean {
    const g = this.groups[player];
    if (g === "") return false;
    for (let b = 1; b <= 15; b++) {
      if (EightBall.groupOf(b) === g && this.sim.onTable(b)) {
        return false;
      }
    }
    return true;
  }

  over(): boolean {
    return this.winner >= 0;
  }

  /** Plays one shot for `player` (`0 | 1`). Exact parity with `eight_ball.gd:47`. */
  shot(
    player: 0 | 1,
    dx: number,
    dy: number,
    power: number,
    frameEvery: number = 0,
  ): EightBallShotOutcome {
    if (this.over()) {
      return { ok: false, why: "the game is over" };
    }
    if (player !== this.turn) {
      return { ok: false, why: "not this player's turn" };
    }

    const wasCleared = this.cleared(player);
    const r = this.sim.shoot(dx, dy, power, frameEvery);
    this.shots += 1;

    const potted = r.pocketed;
    const scratch = potted.includes(0);
    const first = r.firstContact;
    let mine: BallGroup = this.groups[player];

    let foul = scratch || first === -1;
    if (mine !== "" && first !== -1) {
      if (wasCleared) {
        foul = foul || first !== 8;
      } else {
        foul = foul || EightBall.groupOf(first) !== mine;
      }
    }

    const other: 0 | 1 = player === 0 ? 1 : 0;

    if (potted.includes(8)) {
      this.winner = wasCleared && !foul ? player : other;
      const out: EightBallShotOutcome = {
        ok: true,
        player,
        pocketed: potted,
        firstContact: first,
        scratch,
        foul,
        result: this.winner === player ? "won" : "lost on the eight",
        ...(r.frames ? { frames: r.frames } : {}),
      };
      this.last = out;
      return out;
    }

    if (scratch) {
      this.sim.spotCue();
    }

    let assigned: BallGroup | undefined;
    if (this.groups[0] === "" && !foul) {
      for (const b of potted) {
        const bg = EightBall.groupOf(b);
        if (bg !== "") {
          this.groups[player] = bg;
          this.groups[other] = bg === "solids" ? "stripes" : "solids";
          assigned = bg;
          break;
        }
      }
    }

    mine = this.groups[player];
    let keep = false;
    if (!foul) {
      for (const b of potted) {
        if (b !== 0 && (mine === "" || EightBall.groupOf(b) === mine)) {
          keep = true;
        }
      }
    }

    if (!keep) {
      this.turn = other;
    }

    const out: EightBallShotOutcome = {
      ok: true,
      player,
      pocketed: potted,
      firstContact: first,
      scratch,
      foul,
      ...(assigned ? { assigned } : {}),
      next: this.turn,
      ...(r.frames ? { frames: r.frames } : {}),
    };
    this.last = out;
    return out;
  }
}

/**
 * Pure local Practice AI shot selector (for Solo vs House practice mode only;
 * never runs in live `NetMatch` games). Picks the cleanest legal ghost-ball cut
 * toward a pocket and verifies no scratch via a quick ghost sim.
 */
export function computePracticePoolShot(
  game: EightBall,
  player: 0 | 1,
): { readonly dx: number; readonly dy: number; readonly power: number } {
  const sim = game.sim;
  const cx = Number(sim.px[0]!);
  const cy = Number(sim.py[0]!);
  const myGroup = game.groups[player];
  const needEight = game.cleared(player);
  const twoR = Number(2n * POOL_R);

  const targets: number[] = [];
  for (let b = 1; b <= 15; b++) {
    if (!sim.onTable(b)) continue;
    if (needEight) {
      if (b === 8) targets.push(b);
    } else if (myGroup === "") {
      if (b !== 8) targets.push(b);
    } else if (EightBall.groupOf(b) === myGroup) {
      targets.push(b);
    }
  }

  let bestScore = -1e9;
  let best = { dx: 10000, dy: 0, power: 620 };

  for (const b of targets) {
    const bx = Number(sim.px[b]!);
    const by = Number(sim.py[b]!);
    for (const pk of POOL_POCKETS) {
      const px = Number(pk.x);
      const py = Number(pk.y);
      const pvx = px - bx;
      const pvy = py - by;
      const pd = Math.hypot(pvx, pvy);
      if (pd < 1) continue;
      // Ghost cue position behind object ball along pocket vector
      const gx = bx - (pvx / pd) * twoR;
      const gy = by - (pvy / pd) * twoR;
      const aimX = gx - cx;
      const aimY = gy - cy;
      const ad = Math.hypot(aimX, aimY);
      if (ad < 1) continue;
      const cosCut = (aimX * pvx + aimY * pvy) / (ad * pd);
      if (cosCut < 0.25) continue; // too thin a cut

      const scale = 10000 / ad;
      const dx = Math.max(-100000, Math.min(100000, Math.round(aimX * scale)));
      const dy = Math.max(-100000, Math.min(100000, Math.round(aimY * scale)));
      const power = Math.max(380, Math.min(820, Math.round(350 + (ad + pd) / 6500)));

      // Quick ghost verification
      const probe = sim.clone();
      const res = probe.shoot(dx, dy, power, 0, 2600);
      let score = cosCut * 100 - (ad + pd) / 80_000;
      if (res.firstContact === b) score += 60;
      else score -= 120;
      if (res.pocketed.includes(b)) score += 260;
      if (res.pocketed.includes(0)) score -= 400;
      if (res.pocketed.includes(8) && !needEight) score -= 800;

      if (score > bestScore) {
        bestScore = score;
        best = { dx, dy, power };
      }
    }
  }

  // Fallback: aim straight at nearest legal ball
  if (bestScore < -50 && targets.length > 0) {
    const b = targets[0]!;
    const aimX = Number(sim.px[b]!) - cx;
    const aimY = Number(sim.py[b]!) - cy;
    const ad = Math.max(1, Math.hypot(aimX, aimY));
    best = {
      dx: Math.round((aimX / ad) * 10000),
      dy: Math.round((aimY / ad) * 10000),
      power: 520,
    };
  }
  return best;
}
