/**
 * Bonus Rave Arcade Cabinets — exact TypeScript ports of:
 *  1. **Pact Forge** (`dysnomia-game/scripts/arcade/pact_forge.gd`)
 *  2. **Folklore Duel** (`dysnomia-game/scripts/arcade/folklore_duel.gd`)
 *  3. **Folklore 6502 Cartridge Player** (`dysnomia-game/scripts/arcade/folklore_cart.gd`)
 *     powering all 5 playable game cartridges + 6 sprite art cartridges via `FK6502`.
 *
 * Combined with the 6 UTC Daily Challenge games in `arcadeMini.ts`, ALL 19 Rave Arcade
 * cabinets play natively inside the 320×240 Deep Field Pixel browser CRT!
 */

import {
  ARCADE_DT,
  ARCADE_H,
  ARCADE_W,
  ArcadeGameBase,
  IN_FIRE,
  IN_LEFT,
  IN_RIGHT,
  IN_UP,
  PAL_DIM,
  PAL_GOLD,
  PAL_ICE,
  PAL_INK,
  PAL_MAGENTA,
  PAL_MUTED,
  clamp,
  createPlayableArcadeGame,
  drawCenteredText,
  drawGlowLine,
  drawGlowPoly,
  withAlpha,
} from "./arcadeMini";
import {
  ARCADE_GAME_CATALOG,
  isCartridgeCabinetId,
  isPlayableArcadeGame,
  type ArcadeCabinetId,
  type FolkloreCartridgeId,
} from "./daily";
import {
  FK6502,
  FK_DEFAULT_COLOR,
  FK_FB_BASE,
  FK_FB_H,
  FK_FB_W,
  type ParsedFolkloreCartridge,
} from "./fk6502";

// =============================================================================
// 1. PACT FORGE (`pact_forge.gd`)
// =============================================================================

export const MOTZKIN_PRIME = 953467954114363n;
export const MOTZKIN_PRIME_NUM = 953467954114363;

const PACT_ORDERS = ["LAU", "QING", "YUE", "GWAT"] as const;
const PACT_ORDER_COLORS = [PAL_MAGENTA, PAL_ICE, PAL_GOLD, "#9dff7a"] as const;
const PACT_GUARDS = 88;
const PACT_JAM_TIME = 0.55;
const PACT_SEALED_TIME = 1.1;

function modP(v: bigint): bigint {
  const r = v % MOTZKIN_PRIME;
  return r < 0n ? r + MOTZKIN_PRIME : r;
}

/** Exact `a * b mod P` through BigInt (products near P^2 exceed 64 bits). */
export function pactMulMod(a: number | bigint, b: number | bigint): number {
  const aa = modP(typeof a === "bigint" ? a : BigInt(Math.trunc(a)));
  const bb = modP(typeof b === "bigint" ? b : BigInt(Math.trunc(b)));
  return Number((aa * bb) % MOTZKIN_PRIME);
}

/** Exact `base^e mod P` (right-to-left binary exponentiation). */
export function pactPowMod(base: number | bigint, exp: number | bigint): number {
  let result = 1n;
  let cur = modP(typeof base === "bigint" ? base : BigInt(Math.trunc(base)));
  let e = typeof exp === "bigint" ? exp : BigInt(Math.trunc(exp));
  while (e > 0n) {
    if ((e & 1n) !== 0n) {
      result = (result * cur) % MOTZKIN_PRIME;
    }
    cur = (cur * cur) % MOTZKIN_PRIME;
    e >>= 1n;
  }
  return Number(result);
}

/** Exact modular inverse `a^(P-2) mod P` (returns 0 for 0 mod P). */
export function pactInverse(a: number | bigint): number {
  const aa = modP(typeof a === "bigint" ? a : BigInt(Math.trunc(a)));
  if (aa === 0n) return 0;
  return pactPowMod(aa, MOTZKIN_PRIME - 2n);
}

/** Signal exponent bits, most significant first (`bits_of`). */
export function pactBitsOf(e: number): number[] {
  const out: number[] = [];
  let v = Math.trunc(e);
  while (v > 0) {
    out.unshift(v & 1);
    v = Math.floor(v / 2);
  }
  return out;
}

/** One left-to-right forge step: square, and `× base` when `bit === 1`. */
export function pactForgeStep(accVal: number, base: number, bit: number): number {
  const sq = pactMulMod(accVal, accVal);
  return bit === 1 ? pactMulMod(sq, base) : sq;
}

/** Wheatstone bridge balance check: `LAU · GWAT ≡ YUE · QING (mod P)`. */
export function pactBalances(lau: number, gwat: number, yue: number, qing: number): boolean {
  return pactMulMod(lau, gwat) === pactMulMod(yue, qing);
}

/** Computes the unique GWAT arm that balances `LAU · GWAT ≡ YUE · QING (mod P)`. */
export function pactBalancingGwat(lau: number, yue: number, qing: number): number {
  return pactMulMod(pactMulMod(yue, qing), pactInverse(lau));
}

export interface WheatstoneBridge {
  readonly lau: number;
  readonly qing: number;
  readonly gwat: number;
}

export class PactForgeGame extends ArcadeGameBase {
  readonly id: ArcadeCabinetId = "pact_forge";
  readonly title = "Pact Forge";
  readonly blurb = "Forge base^signal mod P bit by bit. Up: square · Fire: square × base.";

  pactN = 0;
  order = 0;
  guard = 0;
  base = 2;
  signalExp = 1;
  bits: number[] = [];
  target = 1;
  accVal = 1;
  idx = 0;
  clock = 10.0;
  clockMax = 10.0;
  jam = 0.0;
  sealed = 0.0;
  streak = 0;
  flash = 0.0;
  flashC = PAL_ICE;
  msg = "";
  bridge: WheatstoneBridge | null = null;
  balanced = false;
  private aiWait = 0.4;

  protected reset(): void {
    this.pactN = 0;
    this.streak = 0;
    this.flash = 0.0;
    this.msg = "";
    this.newPact();
  }

  newPact(): void {
    this.pactN += 1;
    this.order = this.rng.randiRange(0, 3);
    this.guard = this.rng.randiRange(0, PACT_GUARDS - 1);
    this.base = this.rng.randiRange(2, 65537);
    const nbits = Math.min(3 + this.pactN, 22);
    const hiBit = 1 << (nbits - 1);
    this.signalExp = hiBit | this.rng.randiRange(0, hiBit - 1);
    this.bits = pactBitsOf(this.signalExp);
    this.target = pactPowMod(this.base, this.signalExp);
    this.accVal = 1;
    this.idx = 0;
    this.jam = 0.0;
    this.sealed = 0.0;
    this.balanced = false;
    this.bridge = null;
    if (this.pactN % 4 === 0) {
      const lau = this.rng.randiRange(2, 1 << 30);
      const qing = this.rng.randiRange(2, 1 << 30);
      this.bridge = {
        lau,
        qing,
        gwat: pactBalancingGwat(lau, this.target, qing),
      };
    }
    this.clockMax = Math.max(3.0, 3.0 + 1.1 * nbits - 0.08 * this.pactN);
    this.clock = this.clockMax;
    this.aiWait = 0.4;
  }

  protected tick(dt: number): void {
    this.flash = Math.max(0.0, this.flash - dt * 2.5);
    if (this.sealed > 0.0) {
      this.sealed -= dt;
      if (this.sealed <= 0.0) {
        this.newPact();
      }
      return;
    }
    this.clock -= dt;
    if (this.clock <= 0.0) {
      this.streak = 0;
      this.msg = "THE PACT BREAKS";
      this.triggerFlash(PAL_MAGENTA);
      if (this.loseLife()) return;
      this.newPact();
      return;
    }
    if (this.jam > 0.0) {
      this.jam -= dt;
      return;
    }
    let op = -1;
    if ((this.pressed & IN_FIRE) !== 0) op = 1;
    else if ((this.pressed & IN_UP) !== 0) op = 0;
    if (op < 0) return;

    if (op === this.bits[this.idx]) {
      this.accVal = pactForgeStep(this.accVal, this.base, op);
      this.idx += 1;
      this.score += 10 * (this.order + 1);
      this.msg = "";
      if (this.idx >= this.bits.length) {
        this.sealPact();
      } else {
        this.triggerFlash(PAL_ICE);
      }
    } else {
      this.streak = 0;
      this.accVal = 1;
      this.idx = 0;
      this.jam = PACT_JAM_TIME;
      this.msg = "JAMMED · BACK TO 1";
      this.triggerFlash(PAL_MAGENTA);
    }
  }

  private sealPact(): void {
    if (this.accVal !== this.target) {
      this.msg = "FORGE FAULT";
      this.accVal = 1;
      this.idx = 0;
      return;
    }
    this.streak += 1;
    let bonus = 25 * this.bits.length * (this.order + 1) + 50 * Math.min(this.streak, 10);
    if (this.bridge !== null) {
      this.balanced = pactBalances(
        this.bridge.lau,
        this.bridge.gwat,
        this.accVal,
        this.bridge.qing,
      );
      if (this.balanced) bonus += 500;
    }
    this.score += bonus;
    this.msg = this.balanced ? `BRIDGE BALANCED +${bonus}` : `SEALED +${bonus}`;
    this.triggerFlash(PAL_GOLD);
    this.sealed = PACT_SEALED_TIME;
  }

  private triggerFlash(c: string): void {
    this.flash = 1.0;
    this.flashC = c;
  }

  protected demoInput(): number {
    if (this.sealed > 0.0 || this.jam > 0.0) return 0;
    this.aiWait -= ARCADE_DT;
    if (this.aiWait > 0.0) return 0;
    this.aiWait = this.aiRng.randfRange(0.22, 0.55);
    let bit = this.bits[this.idx] ?? 0;
    if (this.aiRng.randf() < 0.05) bit = 1 - bit;
    return bit === 1 ? IN_FIRE : IN_UP;
  }

  protected drawGame(ctx: CanvasRenderingContext2D): void {
    const oc = PACT_ORDER_COLORS[this.order] ?? PAL_ICE;
    if (this.flash > 0.0) {
      ctx.fillStyle = withAlpha(this.flashC, 0.1 * this.flash);
      ctx.fillRect(0, 0, ARCADE_W, ARCADE_H);
    }
    drawCenteredText(
      ctx,
      30,
      `PACT ${this.pactN} · ORDER ${PACT_ORDERS[this.order] ?? "LAU"} · GUARD ${this.guard}`,
      9,
      oc,
      true,
    );
    drawCenteredText(ctx, 45, `${this.base} ^ ${this.signalExp}  mod P`, 10, PAL_INK, true);

    const n = this.bits.length;
    const cell = Math.min(13, 280 / Math.max(1, n));
    const x0 = 160 - cell * n * 0.5;
    for (let i = 0; i < n; i++) {
      const bx = x0 + i * cell + 1;
      const bw = Math.max(4, cell - 2);
      let c = PAL_DIM;
      if (i < this.idx) {
        c = this.bits[i] === 1 ? PAL_GOLD : PAL_ICE;
      } else if (i === this.idx && this.sealed <= 0.0) {
        c = Math.trunc(this.t * 6.0) % 2 === 0 || this.jam > 0.0 ? PAL_INK : PAL_MUTED;
      }
      ctx.fillStyle = withAlpha(c, i > this.idx ? 0.18 : 0.35);
      ctx.fillRect(bx, 54, bw, 16);
      ctx.strokeStyle = c;
      ctx.lineWidth = 1;
      ctx.strokeRect(bx + 0.5, 54.5, bw - 1, 15);
      drawCenteredText(ctx, 66, String(this.bits[i] ?? 0), 9, c, i === this.idx, bx, bw);
    }

    ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "left";
    ctx.fillStyle = PAL_MUTED;
    ctx.fillText("FORGE", 24, 96);
    drawCenteredText(
      ctx,
      98,
      String(this.accVal),
      14,
      this.jam > 0.0 ? PAL_MAGENTA : this.sealed > 0.0 ? PAL_GOLD : PAL_ICE,
      true,
      62,
      236,
    );
    ctx.textAlign = "left";
    ctx.fillStyle = PAL_MUTED;
    ctx.fillText("SEAL", 24, 118);
    drawCenteredText(ctx, 120, String(this.target), 11, withAlpha(PAL_GOLD, 0.85), false, 62, 236);

    const f = clamp(this.clock / Math.max(0.01, this.clockMax), 0, 1);
    ctx.fillStyle = withAlpha(PAL_DIM, 0.4);
    ctx.fillRect(28, 131, 264, 4);
    ctx.fillStyle = f < 0.25 ? PAL_MAGENTA : oc;
    ctx.fillRect(28, 131, 264 * f, 4);

    if (this.bridge !== null) {
      this.drawBridge(ctx, this.bridge);
    } else {
      const curBit = this.bits[this.idx];
      const nxt =
        this.sealed > 0.0 || this.idx >= n
          ? ""
          : curBit === 1
            ? "FIRE  ·  square × base"
            : "UP  ·  square";
      drawCenteredText(
        ctx,
        158,
        `next bit ${this.idx >= n ? "" : String(curBit ?? "")}`,
        9,
        PAL_MUTED,
      );
      drawCenteredText(ctx, 174, nxt, 11, PAL_INK, true);
    }

    if (this.msg !== "") {
      drawCenteredText(ctx, 212, this.msg, 10, this.sealed > 0.0 ? PAL_GOLD : PAL_MAGENTA, true);
    }
    drawCenteredText(
      ctx,
      232,
      `P = ${MOTZKIN_PRIME_NUM} · local puzzle, not chain data`,
      7,
      PAL_DIM,
    );
  }

  private drawBridge(ctx: CanvasRenderingContext2D, br: WheatstoneBridge): void {
    const cx = 160;
    const cy = 176;
    const top = { x: cx, y: cy - 22 };
    const bot = { x: cx, y: cy + 22 };
    const lft = { x: cx - 70, y: cy };
    const rgt = { x: cx + 70, y: cy };
    const col = this.balanced ? PAL_GOLD : PAL_ICE;
    drawGlowPoly(ctx, [top, rgt, bot, lft, top], col, 1);
    drawGlowLine(
      ctx,
      lft.x,
      lft.y,
      rgt.x,
      rgt.y,
      this.balanced ? col : PAL_DIM,
      1,
      this.balanced ? 0.5 : 0.6,
    );
    ctx.font = "8px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "left";
    ctx.fillStyle = PAL_MAGENTA;
    ctx.fillText(`LAU ${br.lau}`, top.x - 118, top.y + 6);
    ctx.fillStyle = "#9dff7a";
    ctx.fillText(`GWAT ${br.gwat}`, top.x + 18, top.y + 6);
    ctx.fillStyle = PAL_GOLD;
    ctx.fillText(`YUE ${this.idx > 0 ? this.accVal : "?"}`, bot.x - 118, bot.y + 2);
    ctx.fillStyle = PAL_ICE;
    ctx.fillText(`QING ${br.qing}`, bot.x + 18, bot.y + 2);
    drawCenteredText(
      ctx,
      cy + 3,
      this.balanced ? "BALANCED" : "LAU·GWAT ≡ YUE·QING ?",
      8,
      col,
      true,
      cx - 64,
      128,
    );
  }
}

// =============================================================================
// 2. FOLKLORE DUEL (`folklore_duel.gd`)
// =============================================================================

/** ㊵ PKI Tester: excluded from cards per `contracts.gd:79` (`NEVER_TRADE`). */
export const PKI_TESTER_ADDRESS = "0x3827e9035d94ad636d006288683ade2294f210a5";

const FOLKLORE_STATS = ["GRIT", "LORE", "LUCK"] as const;
const DUEL_TURN_TIME = 9.0;
const DUEL_SHOW_TIME = 1.6;
const DUEL_WOUND = 3;

export interface FolkloreCard {
  readonly symbol: string;
  readonly name: string;
  readonly version: string;
  readonly pool: string;
  readonly token: string;
}

let cachedDeck: readonly FolkloreCard[] | null = null;
let deckLoadPromise: Promise<readonly FolkloreCard[]> | null = null;

function sanitizeCards(raw: unknown): FolkloreCard[] {
  if (!Array.isArray(raw)) return [];
  const out: FolkloreCard[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const token = typeof rec["token"] === "string" ? rec["token"].trim() : "";
    const pool = typeof rec["pool"] === "string" ? rec["pool"].trim() : "";
    const symbol = typeof rec["symbol"] === "string" ? rec["symbol"].trim() : "";
    const name = typeof rec["name"] === "string" ? rec["name"].trim() : symbol;
    const version = typeof rec["version"] === "string" ? rec["version"].trim() : "V2";
    if (!token || !pool || !symbol) continue;
    if (token.toLowerCase() === PKI_TESTER_ADDRESS) continue;
    out.push({ symbol, name, version, pool, token });
  }
  return out;
}

/** Inject or pre-populate the NoNukes folklore deck (used by Vitest and cache warming). */
export function setFolkloreDeck(cards: readonly FolkloreCard[]): void {
  cachedDeck = sanitizeCards(cards);
}

export function getCachedFolkloreDeck(): readonly FolkloreCard[] | null {
  return cachedDeck;
}

/** Fetches `/data/nonukes_cards.json` once and caches the filtered card deck. */
export async function loadFolkloreDeck(): Promise<readonly FolkloreCard[]> {
  if (cachedDeck !== null && cachedDeck.length > 0) return cachedDeck;
  if (deckLoadPromise !== null) return deckLoadPromise;
  deckLoadPromise = (async () => {
    try {
      const resp = await fetch("/data/nonukes_cards.json");
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = (await resp.json()) as { readonly cards?: unknown };
      const clean = sanitizeCards(json.cards);
      cachedDeck = clean;
      return clean;
    } finally {
      deckLoadPromise = null;
    }
  })();
  return deckLoadPromise;
}

/** Pure deterministic game stats `(1..9)` derived from a token address via integer arithmetic. */
export function folkloreStatsOf(token: string): [number, number, number] {
  const clean = token.trim().toLowerCase();
  const hex = clean.startsWith("0x") ? clean : `0x${clean}`;
  let a = 0n;
  try {
    a = BigInt(hex);
  } catch {
    a = 0n;
  }
  return [
    1 + Number(a % 9n),
    1 + Number((a % 7919n) % 9n),
    1 + Number((a % 104729n) % 9n),
  ];
}

/** Pure round judge: `1` = player, `-1` = the Folklore (dice ties stay with the Folklore). */
export function folkloreJudge(
  mineV: number,
  theirsV: number,
  dMine: number,
  dTheirs: number,
): 1 | -1 {
  if (mineV !== theirsV) return mineV > theirsV ? 1 : -1;
  if (dMine !== dTheirs) return dMine > dTheirs ? 1 : -1;
  return -1;
}

export class FolkloreDuelGame extends ArcadeGameBase {
  readonly id: ArcadeCabinetId = "folklore_duel";
  readonly title = "Folklore Duel";
  readonly blurb =
    "NoNukes partners as folklore cards. Pick a stat, beat the Folklore. Game stats, not chain data.";

  deck: number[] = [];
  mine = -1;
  theirs = -1;
  pick = 0;
  phase: "pick" | "show" = "pick";
  phaseT = 0.0;
  verdict = "";
  dice: [number, number] = [0, 0];
  wins = 0;
  streak = 0;
  roundN = 0;
  flash = 0.0;
  flashC = PAL_ICE;
  private aiT = 0.6;
  private cards: readonly FolkloreCard[] = cachedDeck ?? [];
  private loadError = "";
  private loading = false;

  constructor(initialCards?: readonly FolkloreCard[]) {
    super();
    if (initialCards && initialCards.length > 0) {
      this.cards = sanitizeCards(initialCards);
    } else if (cachedDeck && cachedDeck.length > 0) {
      this.cards = cachedDeck;
    } else if (typeof fetch === "function") {
      this.loading = true;
      void loadFolkloreDeck()
        .then((loaded) => {
          this.cards = loaded;
          this.loading = false;
          this.loadError = loaded.length === 0 ? "Deck empty" : "";
          if ((this.playing || this.attractMode) && this.mine < 0 && loaded.length >= 2) {
            this.reset();
          }
        })
        .catch(() => {
          this.loading = false;
          this.loadError = "Deck unavailable —";
        });
    }
  }

  myStats(): [number, number, number] {
    const c = this.mine >= 0 ? this.cards[this.mine] : undefined;
    return c ? folkloreStatsOf(c.token) : [0, 0, 0];
  }

  theirStats(): [number, number, number] {
    const c = this.theirs >= 0 ? this.cards[this.theirs] : undefined;
    return c ? folkloreStatsOf(c.token) : [0, 0, 0];
  }

  protected reset(): void {
    this.deck = [];
    this.mine = -1;
    this.theirs = -1;
    this.wins = 0;
    this.streak = 0;
    this.roundN = 0;
    this.flash = 0;
    this.verdict = "";
    this.dice = [0, 0];
    this.phase = "pick";
    this.phaseT = 0;

    if (this.cards.length < 2) return;

    for (let i = 0; i < this.cards.length; i++) {
      this.deck.push(i);
    }
    for (let i = this.deck.length - 1; i > 0; i--) {
      const j = this.rng.randiRange(0, i);
      const tmp = this.deck[i]!;
      this.deck[i] = this.deck[j]!;
      this.deck[j] = tmp;
    }
    this.deal();
  }

  private deal(): void {
    if (this.deck.length < 2) {
      for (let i = 0; i < this.cards.length; i++) {
        this.deck.push(i);
      }
    }
    this.mine = this.deck.pop() ?? -1;
    this.theirs = this.deck.pop() ?? -1;
    this.roundN += 1;
    this.pick = 0;
    this.phase = "pick";
    this.phaseT = 0.0;
    this.verdict = "";
    this.dice = [0, 0];
    this.aiT = 0.6;
  }

  protected tick(dt: number): void {
    this.flash = Math.max(0.0, this.flash - dt * 2.0);
    if (this.loading) return;
    if (this.cards.length < 2) {
      if (this.loadError !== "" && this.playing) this.endGame();
      return;
    }
    if (this.mine < 0 || this.theirs < 0) {
      this.reset();
      return;
    }

    this.phaseT += dt;
    if (this.phase === "show") {
      if (this.phaseT >= DUEL_SHOW_TIME) {
        this.deal();
      }
      return;
    }
    if ((this.pressed & IN_LEFT) !== 0) {
      this.pick = (this.pick + 2) % 3;
    }
    if ((this.pressed & IN_RIGHT) !== 0) {
      this.pick = (this.pick + 1) % 3;
    }
    if ((this.pressed & IN_FIRE) !== 0) {
      this.playRound();
    } else if (this.phaseT >= DUEL_TURN_TIME) {
      this.verdict = "TOO SLOW · THE ROUND IS LOST";
      this.loseRound(true);
    }
  }

  private playRound(): void {
    this.score += 5;
    const a = this.myStats()[this.pick]!;
    const b = this.theirStats()[this.pick]!;
    if (a === b) {
      this.dice = [this.rng.randiRange(1, 6), this.rng.randiRange(1, 6)];
    }
    const w = folkloreJudge(a, b, this.dice[0], this.dice[1]);
    const diceStr = a === b ? ` · DICE ${this.dice[0]}–${this.dice[1]}` : "";
    const statLabel = FOLKLORE_STATS[this.pick]!;
    if (w > 0) {
      this.wins += 2;
      this.streak += 1;
      this.score += 20 + 10 * Math.min(this.streak - 1, 5);
      this.verdict = `${statLabel} ${a} BEATS ${b}${diceStr}`;
      this.flash = 1.0;
      this.flashC = PAL_GOLD;
      this.phase = "show";
      this.phaseT = 0.0;
    } else {
      const wound = b - a >= DUEL_WOUND;
      this.verdict = `${statLabel} ${a} LOSES TO ${b}${diceStr}${wound ? " · A WOUND" : " · A NEAR THING"}`;
      this.loseRound(wound);
    }
  }

  private loseRound(wound: boolean): void {
    this.streak = 0;
    this.flash = 1.0;
    this.flashC = PAL_MAGENTA;
    this.phase = "show";
    this.phaseT = 0.0;
    if (wound) {
      this.loseLife();
    }
  }

  protected demoInput(): number {
    if (this.phase !== "pick" || this.mine < 0) return 0;
    this.aiT -= ARCADE_DT;
    const s = this.myStats();
    let best = 0;
    for (let i = 1; i < 3; i++) {
      if (s[i]! > s[best]!) best = i;
    }
    if (this.pick !== best) {
      if (this.aiT <= 0.0) {
        this.aiT = 0.25;
        return IN_RIGHT;
      }
      return 0;
    }
    if (this.aiT <= 0.0) {
      this.aiT = 0.6;
      return IN_FIRE;
    }
    return 0;
  }

  protected drawGame(ctx: CanvasRenderingContext2D): void {
    if (this.flash > 0.0) {
      ctx.fillStyle = withAlpha(this.flashC, 0.08 * this.flash);
      ctx.fillRect(0, 0, ARCADE_W, ARCADE_H);
    }
    if (this.loading) {
      drawCenteredText(ctx, 118, "LOADING FOLKLORE DECK…", 10, PAL_ICE, true);
      drawCenteredText(ctx, 232, "game stats, not chain data · NoNukes LP partners", 7, PAL_DIM);
      return;
    }
    if (this.loadError !== "" || this.cards.length < 2) {
      drawCenteredText(ctx, 118, this.loadError || "DECK UNAVAILABLE —", 10, PAL_MAGENTA, true);
      drawCenteredText(ctx, 232, "game stats, not chain data · NoNukes LP partners", 7, PAL_DIM);
      return;
    }

    drawCenteredText(ctx, 28, `ROUND ${this.roundN} · CARDS TAKEN ${this.wins}`, 9, PAL_MUTED);
    if (this.mine >= 0 && this.cards[this.mine]) {
      this.drawCard(ctx, 18, 40, this.cards[this.mine]!, this.myStats(), true);
    }
    if (this.theirs >= 0 && this.cards[this.theirs]) {
      this.drawCard(ctx, 170, 40, this.cards[this.theirs]!, this.theirStats(), this.phase === "show");
    }

    if (this.phase === "pick") {
      const left = Math.max(0.0, DUEL_TURN_TIME - this.phaseT);
      ctx.fillStyle = left > 2.5 ? PAL_ICE : PAL_MAGENTA;
      ctx.fillRect(18, 196, (284 * left) / DUEL_TURN_TIME, 3);
      drawCenteredText(ctx, 212, "← →  pick a stat   ·   FIRE  play it", 9, PAL_INK);
    } else {
      drawCenteredText(
        ctx,
        212,
        this.verdict,
        9,
        this.flashC === PAL_GOLD ? PAL_GOLD : PAL_MAGENTA,
        true,
      );
    }
    drawCenteredText(ctx, 232, "game stats, not chain data · NoNukes LP partners", 7, PAL_DIM);
  }

  private drawCard(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    c: FolkloreCard,
    st: readonly [number, number, number],
    faceUp: boolean,
  ): void {
    const w = 132;
    const h = 146;
    ctx.fillStyle = "#080810";
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = withAlpha(faceUp ? PAL_ICE : PAL_DIM, 0.8);
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);

    if (!faceUp) {
      drawCenteredText(ctx, y + 76, "THE FOLKLORE", 10, PAL_DIM, true, x, w);
      return;
    }

    drawCenteredText(ctx, y + 22, c.symbol.slice(0, 14), 13, PAL_GOLD, true, x, w);
    drawCenteredText(ctx, y + 36, c.name.slice(0, 19), 8, PAL_MUTED, false, x, w);

    for (let i = 0; i < 3; i++) {
      const ry = y + 60 + i * 24;
      const sel = x < 100 && i === this.pick && this.phase === "pick";
      const col = sel ? PAL_ICE : PAL_INK;
      if (sel) {
        ctx.fillStyle = withAlpha(PAL_ICE, 0.14);
        ctx.fillRect(x + 8, ry - 13, w - 16, 18);
      }
      ctx.font = `${sel ? "bold " : ""}10px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.textAlign = "left";
      ctx.fillStyle = col;
      ctx.fillText(FOLKLORE_STATS[i]!, x + 14, ry);
      ctx.font = "bold 12px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "right";
      ctx.fillText(String(st[i]!), x + w - 14, ry);
    }

    drawCenteredText(
      ctx,
      y + 138,
      `pool ${c.pool.slice(0, 6)}…${c.pool.slice(-4)}`,
      7,
      PAL_DIM,
      false,
      x,
      w,
    );
  }
}

// =============================================================================
// 3. FOLKLORE 6502 CARTRIDGE PLAYER (`folklore_cart.gd`)
// =============================================================================

export const FK_IO_INPUT = 0xe200;
export const FK_IO_FRAME = 0xe201;
export const FK_IO_SCORE = 0xe202;
export const FK_IO_SEED = 0xe204;

const CART_STEPS_PER_FRAME = 3000;
const CART_ATTRACT_STEPS_PER_FRAME = 1000;
const CART_SPRITE_STEPS_PER_FRAME = 6;
const CART_HOLD_SECONDS = 6.0;
const CART_SESSION_SECONDS = 120.0;
const CART_SCALE = 3;
const CART_ORIGIN_X = 64;
const CART_ORIGIN_Y = 26;

const cartridgeCache = new Map<string, Uint8Array>();
const cartridgeInflight = new Map<string, Promise<Uint8Array>>();

/** Pre-registers raw `.fkc` bytes in memory (for Vitest & offline fixtures). */
export function registerCartridgeBytes(file: string, bytes: Uint8Array): void {
  cartridgeCache.set(file, bytes.slice());
}

/** Fetches a `.fkc` cartridge from `/data/arcade/cartridges/<file>` once and caches it. */
export async function loadCartridgeBytes(file: string): Promise<Uint8Array> {
  const hit = cartridgeCache.get(file);
  if (hit) return hit;
  const inflight = cartridgeInflight.get(file);
  if (inflight) return inflight;
  const p = (async () => {
    try {
      const resp = await fetch(`/data/arcade/cartridges/${file}`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const buf = new Uint8Array(await resp.arrayBuffer());
      cartridgeCache.set(file, buf);
      return buf;
    } finally {
      cartridgeInflight.delete(file);
    }
  })();
  cartridgeInflight.set(file, p);
  return p;
}

export class FolkloreCartGame extends ArcadeGameBase {
  readonly id: FolkloreCartridgeId;
  readonly title: string;
  readonly blurb: string;
  readonly cartFile: string;

  cart: ParsedFolkloreCartridge | null = null;
  cpu: FK6502 | null = null;
  stepsPerFrame = CART_STEPS_PER_FRAME;
  attractStepsPerFrame = CART_ATTRACT_STEPS_PER_FRAME;
  timeLimit = CART_SESSION_SECONDS;
  color = FK_DEFAULT_COLOR;
  lit = 0;

  private frameIdx = 0;
  private haltedT = -1.0;
  private loading = false;
  private loadError = "";
  private fbSnapshot: Uint8Array | null = null;

  constructor(id: FolkloreCartridgeId, initialBytes?: Uint8Array) {
    super();
    this.id = id;
    const meta = ARCADE_GAME_CATALOG[id];
    this.title = meta?.title ?? id;
    this.blurb = meta?.blurb ?? "Folklore 6502 cartridge.";
    this.cartFile = meta?.cartFile ?? `${id.replace(/^cart_/, "").replace(/_/g, "-")}.fkc`;

    const bytes = initialBytes ?? cartridgeCache.get(this.cartFile);
    if (bytes) {
      this.loadBytes(bytes);
    } else if (typeof fetch === "function") {
      this.loading = true;
      void loadCartridgeBytes(this.cartFile)
        .then((loaded) => {
          this.loading = false;
          this.loadError = "";
          this.loadBytes(loaded);
          if (this.playing || this.attractMode) {
            this.reset();
          }
        })
        .catch(() => {
          this.loading = false;
          this.loadError = "Cartridge unavailable —";
        });
    }
  }

  loadBytes(bytes: Uint8Array): void {
    this.cart = FK6502.parseCartridge(bytes);
    this.cpu = new FK6502();
    this.cpu.loadCartridge(this.cart);
    this.refreshFramebuffer();
  }

  isSprite(): boolean {
    return (this.cart?.type ?? 1) === 1;
  }

  isGame(): boolean {
    return (this.cart?.type ?? 0) === 2;
  }

  fbBase(): number {
    return this.cart?.fbBase ?? FK_FB_BASE;
  }

  protected reset(): void {
    this.frameIdx = 0;
    this.haltedT = -1.0;
    if (!this.cart) return;
    this.cpu = new FK6502();
    this.cpu.loadCartridge(this.cart);
    const seed16 = this.initialSeed & 0xffff;
    this.cpu.mem[FK_IO_SEED] = seed16 & 0xff;
    this.cpu.mem[FK_IO_SEED + 1] = (seed16 >> 8) & 0xff;
    this.refreshFramebuffer();
  }

  protected tick(dt: number): void {
    if (!this.cpu) return;
    if (this.cpu.halted) {
      if (this.haltedT < 0.0) this.haltedT = this.t;
      if (this.t - this.haltedT >= CART_HOLD_SECONDS) {
        if (this.attractMode) {
          this.reset();
        } else {
          this.score = this.cpu.mem[FK_IO_SCORE]! | (this.cpu.mem[FK_IO_SCORE + 1]! << 8);
          this.endGame();
        }
      }
      return;
    }

    if (this.isGame()) {
      this.cpu.mem[FK_IO_INPUT] = this.held & 0x1f;
      this.cpu.mem[FK_IO_FRAME] = this.frameIdx & 0xff;
      this.frameIdx += 1;
      const perFrame = this.attractMode ? this.attractStepsPerFrame : this.stepsPerFrame;
      this.cpu.burst(Math.max(1, Math.round(perFrame * dt * 60.0)));
      this.score = this.cpu.mem[FK_IO_SCORE]! | (this.cpu.mem[FK_IO_SCORE + 1]! << 8);
      if (this.playing && this.timeLimit > 0.0 && this.t >= this.timeLimit) {
        this.endGame();
        return;
      }
    } else {
      this.cpu.burst(this.attractMode ? CART_SPRITE_STEPS_PER_FRAME : 200_000);
    }

    this.refreshFramebuffer();
  }

  protected demoInput(): number {
    return 0;
  }

  private refreshFramebuffer(): void {
    if (!this.cpu) return;
    const base = this.fbBase();
    this.fbSnapshot = this.cpu.framebuffer(base);
    this.lit = this.cpu.litCount(base);
  }

  protected override drawBaseHud(ctx: CanvasRenderingContext2D): void {
    ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "left";
    if (this.isGame() && this.playing && this.timeLimit > 0.0) {
      ctx.fillStyle = PAL_MUTED;
      ctx.fillText(`TIME ${Math.max(0, Math.ceil(this.timeLimit - this.t))}`, 6, 12);
    }
    if (this.score > 0) {
      ctx.font = "bold 10px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "right";
      ctx.fillStyle = PAL_INK;
      ctx.fillText(String(this.score).padStart(5, "0"), ARCADE_W - 6, 12);
    }
  }

  protected override drawAttractOverlay(ctx: CanvasRenderingContext2D): void {
    if (Math.trunc(this.t * 1.6) % 2 === 0) {
      ctx.font = "bold 8px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "left";
      ctx.fillStyle = PAL_GOLD;
      ctx.fillText(this.isGame() ? "PRESS PLAY · 6502" : "FOLKLORE ART CART", 6, 12);
    }
  }

  protected drawGame(ctx: CanvasRenderingContext2D): void {
    const fw = FK_FB_W * CART_SCALE;
    const fh = FK_FB_H * CART_SCALE;

    ctx.fillStyle = withAlpha(this.color, 0.08);
    ctx.fillRect(CART_ORIGIN_X - 3, CART_ORIGIN_Y - 3, fw + 6, fh + 6);
    ctx.strokeStyle = withAlpha(this.color, 0.38);
    ctx.lineWidth = 1;
    ctx.strokeRect(CART_ORIGIN_X - 3.5, CART_ORIGIN_Y - 3.5, fw + 7, fh + 7);

    if (this.loading) {
      drawCenteredText(ctx, 124, "LOADING CARTRIDGE…", 10, this.color, true);
    } else if (this.loadError !== "") {
      drawCenteredText(ctx, 124, this.loadError, 10, PAL_MAGENTA, true);
    } else if (this.fbSnapshot) {
      ctx.fillStyle = this.color;
      for (let row = 0; row < FK_FB_H; row++) {
        const py = CART_ORIGIN_Y + row * CART_SCALE;
        const rowOff = row * 8;
        for (let colByte = 0; colByte < 8; colByte++) {
          const byteVal = this.fbSnapshot[rowOff + colByte]!;
          if (byteVal === 0) continue;
          const baseX = CART_ORIGIN_X + colByte * 8 * CART_SCALE;
          for (let bit = 0; bit < 8; bit++) {
            if ((byteVal & (1 << (7 - bit))) !== 0) {
              ctx.fillRect(baseX + bit * CART_SCALE, py, CART_SCALE, CART_SCALE);
            }
          }
        }
      }
      // Subtle CRT scanlines between pixel rows
      ctx.fillStyle = "rgba(0,0,0,0.24)";
      for (let row = 1; row < FK_FB_H; row++) {
        ctx.fillRect(CART_ORIGIN_X, CART_ORIGIN_Y + row * CART_SCALE - 1, fw, 1);
      }
    } else {
      drawCenteredText(ctx, 124, "NO CARTRIDGE", 12, PAL_DIM);
    }

    drawCenteredText(ctx, 16, this.title.toUpperCase(), 11, this.color, true);

    let foot = "FOLKLORE CPU";
    if (this.cpu) {
      foot += `  ·  ${this.cpu.steps.toLocaleString("en-US")} STEPS  ·  ${this.lit} PX`;
      if (this.cpu.bad) foot += "  ·  BAD OPCODE";
    }
    drawCenteredText(ctx, 234, foot, 8, PAL_DIM);
  }
}

// =============================================================================
// 4. COMPLETE 19-CABINET FACTORY
// =============================================================================

export function createArcadeCabinet(gameId: ArcadeCabinetId): ArcadeGameBase {
  if (isPlayableArcadeGame(gameId)) {
    return createPlayableArcadeGame(gameId);
  }
  if (gameId === "pact_forge") {
    return new PactForgeGame();
  }
  if (gameId === "folklore_duel") {
    return new FolkloreDuelGame();
  }
  if (isCartridgeCabinetId(gameId)) {
    return new FolkloreCartGame(gameId);
  }
  return createPlayableArcadeGame("void_lanes");
}
