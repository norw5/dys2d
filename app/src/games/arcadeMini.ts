/**
 * Playable Retro Deep-Field Pixel Arcade Engine (`ArcadeGameBase`) + all 6
 * UTC Daily Challenge / Sunny's Pub / Rave Arcade Games:
 *  1. **Void Lanes** (`void_lanes.gd`) — catch true Void chat lines, dodge/flag imposters
 *  2. **Bar Raiser** (`bar_raiser.gd`) — hold-to-pour Hypobar onto oscillating Epibar mark
 *  3. **Entropy Drift** (`entropy_drift.gd`) — steer probe through entropy shards & Eris walls
 *  4. **Motzkin Sieve** (`motzkin_sieve.gd`) — shoot composites into prime factor shards; let primes through
 *  5. **Qing Orbit** (`qing_orbit.gd`) — ride 4 QING rings for Ⓐ; dodge Void rifts with Hong dash
 *  6. **YUE Courier** (`yue_courier.gd`) — deliver YUE across 5 QING pads; repel Void wisps with Hong pulse
 *
 * Uses Godot 4's exact `RandomPCG` (`PCG32` with `DEFAULT_INC = 1442695040888963407n`
 * and exact `randf()` / `randi_range()` semantics) and fixed 60 Hz simulation steps
 * with 5-bit `IN_*` input recording (`recStart` + `recSteps`) for deterministic
 * `DailyReplay` verification!
 */

import {
  decodeInputLog,
  isPlayableArcadeGame,
  type ArcadeCabinetId,
  type PlayableArcadeGameId,
} from "./daily";

export const ARCADE_W = 320;
export const ARCADE_H = 240;
export const ARCADE_DT = 1.0 / 60.0;
export const ARCADE_MAX_SUBSTEPS = 4;
export const ARCADE_ATTRACT_SEED = 0x5eed;

// Deep Field Arcade Palette (`arcade_game.gd:30`)
export const PAL_BLACK = "#030407";
export const PAL_ICE = "#7fe9ff";
export const PAL_GOLD = "#ffd36b";
export const PAL_MAGENTA = "#ff4fd8";
export const PAL_INK = "#e9edf4";
export const PAL_MUTED = "#8e97a9";
export const PAL_DIM = "#5d6578";

// Exact 5-bit input mask (`arcade_game.gd:39`)
export const IN_LEFT = 1;
export const IN_RIGHT = 2;
export const IN_UP = 4;
export const IN_DOWN = 8;
export const IN_FIRE = 16;

const TAU = Math.PI * 2;
const MASK64 = 0xffff_ffff_ffff_ffffn;
const PCG_MULT = 6364136223846793005n;
const GODOT_DEFAULT_INC = 1442695040888963407n;

/**
 * Exact Godot 4 `RandomNumberGenerator` (`RandomPCG` / `pcg32_random_r`).
 */
export class GodotPcg32 {
  private state = 0n;
  private inc = (GODOT_DEFAULT_INC << 1n) | 1n;

  constructor(seedValue: number | bigint = 0x5eed) {
    this.setSeed(seedValue);
  }

  setSeed(seedValue: number | bigint): void {
    const s = (typeof seedValue === "bigint" ? seedValue : BigInt(Math.trunc(seedValue))) & MASK64;
    this.state = 0n;
    this.inc = ((GODOT_DEFAULT_INC << 1n) | 1n) & MASK64;
    this.randu32();
    this.state = (this.state + s) & MASK64;
    this.randu32();
  }

  randu32(): number {
    const oldState = this.state;
    this.state = (oldState * PCG_MULT + this.inc) & MASK64;
    const xorshifted = Number((((oldState >> 18n) ^ oldState) >> 27n) & 0xffff_ffffn);
    const rot = Number(oldState >> 59n);
    return ((xorshifted >>> rot) | (xorshifted << ((-rot) & 31))) >>> 0;
  }

  /** Godot 4 `RandomPCG::randf()` (exact `ldexp(rand() | 0x80000001, -32 - clz(proto))`). */
  randf(): number {
    const protoExpOffset = this.randu32();
    if (protoExpOffset === 0) return 0;
    const clz = Math.clz32(protoExpOffset);
    const mantissa = (this.randu32() | 0x8000_0001) >>> 0;
    return Math.fround(mantissa * Math.pow(2, -32 - clz));
  }

  randfRange(from: number, to: number): number {
    return this.randf() * (to - from) + from;
  }

  /** Godot 4 `pcg32_boundedrand_r` unbiased bounded uint32. */
  randBounded(bound: number): number {
    const b = bound >>> 0;
    if (b <= 1) return 0;
    const threshold = (0x1_0000_0000 - b) % b;
    while (true) {
      const r = this.randu32();
      if (r >= threshold) return r % b;
    }
  }

  randiRange(from: number, to: number): number {
    const lo = Math.min(Math.trunc(from), Math.trunc(to));
    const hi = Math.max(Math.trunc(from), Math.trunc(to));
    return lo + this.randBounded(hi - lo + 1);
  }
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function wrapf(v: number, lo: number, hi: number): number {
  const range = hi - lo;
  if (range === 0) return lo;
  return v - range * Math.floor((v - lo) / range);
}

function moveToward(from: number, to: number, delta: number): number {
  return Math.abs(to - from) <= delta ? to : from + Math.sign(to - from) * delta;
}

export function withAlpha(hex: string, alpha: number): string {
  const a = clamp(alpha, 0, 1);
  const clean = hex.replace("#", "");
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${a.toFixed(3)})`;
}

// --- Base ArcadeGame (`arcade_game.gd`) --------------------------------------

export abstract class ArcadeGameBase {
  abstract readonly id: ArcadeCabinetId;
  abstract readonly title: string;
  abstract readonly blurb: string;

  playing = false;
  score = 0;
  lives = 3;
  attractMode = false;
  over = false;
  scriptedInput = -1;
  held = 0;
  pressed = 0;
  t = 0;
  recording = false;
  recStart = 0;
  recSteps: number[] = [];

  protected readonly rng = new GodotPcg32();
  protected readonly aiRng = new GodotPcg32();
  protected initialSeed = ARCADE_ATTRACT_SEED;
  private emitted = false;
  private acc = 0;
  private overT = 0;
  private attractRuns = 0;
  private liveInputMask = 0;
  onGameOver: ((score: number) => void) | null = null;

  setLiveInput(mask: number): void {
    this.liveInputMask = mask & 0x1f;
  }

  start(seed: number): void {
    this.attractMode = false;
    this.begin(seed);
    this.playing = true;
  }

  attract(): void {
    this.playing = false;
    this.attractMode = true;
    this.attractRuns = 0;
    this.begin(ARCADE_ATTRACT_SEED);
  }

  stop(): void {
    this.playing = false;
    this.attractMode = false;
  }

  /** Fixed 60 Hz frame advance from `requestAnimationFrame` delta seconds. */
  advance(deltaS: number): void {
    if (this.playing || this.attractMode) {
      this.acc = Math.min(this.acc + deltaS, ARCADE_DT * ARCADE_MAX_SUBSTEPS);
      while (this.acc >= ARCADE_DT && (this.playing || this.attractMode)) {
        this.acc -= ARCADE_DT;
        this.step(ARCADE_DT);
      }
    } else if (this.over) {
      this.overT += deltaS;
    }
  }

  /** One deterministic fixed step (`arcade_game.gd:103`). */
  step(dt: number = ARCADE_DT): void {
    if (!this.playing && !this.attractMode) return;
    const now = this.readInput();
    if (this.recording && this.playing) {
      this.recSteps.push(now & 0x1f);
    }
    this.pressed = now & ~this.held;
    this.held = now;
    this.t += dt;
    this.tick(dt);
  }

  endGame(): void {
    if (this.attractMode) {
      this.attractRuns += 1;
      this.begin(ARCADE_ATTRACT_SEED + this.attractRuns);
      return;
    }
    if (this.emitted || !this.playing) return;
    this.emitted = true;
    this.playing = false;
    this.over = true;
    this.overT = 0;
    this.onGameOver?.(this.score);
  }

  protected loseLife(): boolean {
    this.lives -= 1;
    if (this.lives <= 0) {
      this.lives = 0;
      this.endGame();
      return true;
    }
    return false;
  }

  private begin(seed: number): void {
    this.initialSeed = seed >>> 0;
    this.rng.setSeed(seed);
    this.aiRng.setSeed(seed ^ 0xa1);
    this.score = 0;
    this.lives = 3;
    this.t = 0;
    this.over = false;
    this.emitted = false;
    this.held = 0;
    this.pressed = 0;
    this.acc = 0;
    this.reset();
    this.held = this.attractMode ? 0 : this.readInput();
    this.recStart = this.held & 0x1f;
    this.recSteps = [];
  }

  private readInput(): number {
    if (this.attractMode) return this.demoInput() & 0x1f;
    if (this.scriptedInput >= 0) return this.scriptedInput & 0x1f;
    return this.liveInputMask & 0x1f;
  }

  protected abstract reset(): void;
  protected abstract tick(dt: number): void;
  protected abstract demoInput(): number;
  protected abstract drawGame(ctx: CanvasRenderingContext2D): void;
  protected drawExtraHud(_ctx: CanvasRenderingContext2D): void {}

  /** Renders the 320×240 frame onto a Canvas 2D context. */
  render(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    ctx.fillStyle = PAL_BLACK;
    ctx.fillRect(0, 0, ARCADE_W, ARCADE_H);

    this.drawGame(ctx);

    if (this.playing || this.over) {
      this.drawBaseHud(ctx);
      this.drawExtraHud(ctx);
    }

    if (this.attractMode) {
      this.drawAttractOverlay(ctx);
    } else if (this.over) {
      ctx.fillStyle = withAlpha(PAL_BLACK, 0.84);
      ctx.fillRect(0, 78, ARCADE_W, 82);
      ctx.strokeStyle = withAlpha(PAL_MAGENTA, 0.7);
      ctx.beginPath();
      ctx.moveTo(40, 78.5);
      ctx.lineTo(ARCADE_W - 40, 78.5);
      ctx.moveTo(40, 159.5);
      ctx.lineTo(ARCADE_W - 40, 159.5);
      ctx.stroke();
      drawCenteredText(ctx, 104, "GAME OVER", 18, PAL_MAGENTA, true);
      drawCenteredText(ctx, 126, `SCORE ${this.score.toLocaleString("en-US")}`, 12, PAL_INK, true);
      if (Math.floor(this.overT * 2.0) % 2 === 0) {
        drawCenteredText(ctx, 146, this.title.toUpperCase(), 8, PAL_DIM);
      }
    } else if (!this.playing) {
      drawCenteredText(ctx, 112, this.title.toUpperCase(), 16, PAL_ICE, true);
      drawCenteredText(ctx, 132, this.blurb, 8, PAL_MUTED);
    }

    ctx.restore();
  }

  protected drawAttractOverlay(ctx: CanvasRenderingContext2D): void {
    ctx.fillStyle = withAlpha(PAL_BLACK, 0.76);
    ctx.fillRect(0, 84, ARCADE_W, 68);
    ctx.strokeStyle = withAlpha(PAL_ICE, 0.35);
    ctx.strokeRect(20.5, 84.5, ARCADE_W - 41, 67);
    drawCenteredText(ctx, 108, this.title.toUpperCase(), 16, PAL_ICE, true);
    drawCenteredText(ctx, 126, this.blurb, 8, PAL_MUTED);
    if (Math.floor(this.t * 1.6) % 2 === 0) {
      drawCenteredText(ctx, 144, "PRESS PLAY OR START DAILY", 9, PAL_GOLD, true);
    }
  }

  protected drawBaseHud(ctx: CanvasRenderingContext2D): void {
    ctx.font = "bold 10px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "left";
    ctx.fillStyle = PAL_INK;
    ctx.fillText(String(this.score).padStart(7, "0"), 6, 12);
    for (let i = 0; i < this.lives; i++) {
      drawDiamond(ctx, ARCADE_W - 10 - i * 12, 8, 4, PAL_ICE);
    }
  }
}

export function drawCenteredText(
  ctx: CanvasRenderingContext2D,
  y: number,
  text: string,
  size: number,
  color: string,
  bold: boolean = false,
  x0: number = 0,
  width: number = ARCADE_W,
): void {
  ctx.font = `${bold ? "bold " : ""}${size}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.textAlign = "center";
  ctx.fillStyle = color;
  ctx.fillText(text, x0 + width * 0.5, y);
}

function drawDiamond(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  color: string,
): void {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(cx, cy - r);
  ctx.lineTo(cx + r, cy);
  ctx.lineTo(cx, cy + r);
  ctx.lineTo(cx - r, cy);
  ctx.closePath();
  ctx.fill();
}

export function drawGlowLine(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  color: string,
  width: number = 1.2,
  alpha: number = 1,
): void {
  ctx.strokeStyle = withAlpha(color, 0.24 * alpha);
  ctx.lineWidth = width + 2.5;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();

  ctx.strokeStyle = withAlpha(color, alpha);
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

export function drawGlowPoly(
  ctx: CanvasRenderingContext2D,
  pts: ReadonlyArray<{ readonly x: number; readonly y: number }>,
  color: string,
  width: number = 1,
): void {
  if (pts.length < 2) return;
  const trace = () => {
    ctx.beginPath();
    ctx.moveTo(pts[0]!.x, pts[0]!.y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i]!.x, pts[i]!.y);
    ctx.closePath();
  };
  ctx.strokeStyle = withAlpha(color, 0.24);
  ctx.lineWidth = width + 2.2;
  trace();
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  trace();
  ctx.stroke();
}

// =============================================================================
// 1. VOID LANES (`dysnomia-game/scripts/arcade/void_lanes.gd`)
// =============================================================================

const VL_LANES = 4;
const VL_LANE_X = [52.0, 124.0, 196.0, 268.0] as const;
const VL_TOP = 22.0;
const VL_CATCH_Y = 214.0;
const VL_LINE_W = 64.0;
const VL_LINE_H = 15.0;
const VL_MISSES_PER_LIFE = 5;
const VL_FLAG_COOLDOWN = 0.45;
const VL_NAMES = [
  "soul",
  "aura",
  "pole",
  "yue",
  "iota",
  "eris",
  "fornax",
  "zuo",
  "qing",
  "cheon",
  "lau",
  "shio",
  "sei",
  "cho",
  "yang",
  "zhou",
  "void",
  "atropa",
] as const;
const VL_MSGS = ["gm", "su", "join", "gn", "lfg", "beat", "hi", "wen", "ok", "yes"] as const;
const VL_LOOKALIKE: Readonly<Record<string, string>> = {
  o: "0",
  l: "1",
  i: "1",
  e: "3",
  a: "4",
  s: "5",
  u: "v",
};

interface VoidChatLine {
  lane: number;
  y: number;
  kind: 0 | 1 | 2; // 0 = TRUE, 1 = IMPOSTER, 2 = OG
  who: string;
  msg: string;
  reveal: number;
}

interface VoidPopup {
  x: number;
  y: number;
  s: string;
  c: string;
  life: number;
}

export class VoidLanesGame extends ArcadeGameBase {
  readonly id = "void_lanes" as const;
  readonly title = "Void Lanes";
  readonly blurb = "Catch true chat lines; dodge or flag the imposters. Fire: flag.";

  private lane = 1;
  private laneX = 124.0;
  private lines: VoidChatLine[] = [];
  private combo = 0;
  private misses = 0;
  private cooldown = 0;
  private beamT = -1;
  private beamX = 0;
  private beamTop = 0;
  private spawn = 0.6;
  private fall = 46.0;
  private epoch = 1;
  private popups: VoidPopup[] = [];
  private flash = 0;
  private flashC = PAL_MAGENTA;
  private aiT = 0;
  private aiLane = 1;

  multiplier(): number {
    return Math.min(8, 1 + Math.trunc(this.combo / 6.0));
  }

  protected reset(): void {
    this.lane = 1;
    this.laneX = VL_LANE_X[1];
    this.lines = [];
    this.popups = [];
    this.combo = 0;
    this.misses = 0;
    this.cooldown = 0;
    this.beamT = -1;
    this.spawn = 0.6;
    this.fall = 46.0;
    this.epoch = 1;
    this.flash = 0;
    this.aiT = 0;
    this.aiLane = 1;
  }

  private revealed(l: VoidChatLine): boolean {
    return l.kind === 1 && l.y >= l.reveal;
  }

  protected tick(dt: number): void {
    this.epoch = 1 + Math.trunc(this.t / 18.0);
    this.fall = Math.min(46.0 + (this.epoch - 1) * 10.0 + this.t * 0.15, 175.0);
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.flash = Math.max(0, this.flash - dt);
    if (this.beamT >= 0) {
      this.beamT += dt;
      if (this.beamT > 0.18) this.beamT = -1;
    }

    if (this.pressed & IN_LEFT) this.lane = Math.max(0, this.lane - 1);
    if (this.pressed & IN_RIGHT) this.lane = Math.min(VL_LANES - 1, this.lane + 1);
    this.laneX = lerp(this.laneX, VL_LANE_X[this.lane]!, Math.min(1, dt * 22.0));

    if (this.pressed & IN_FIRE && this.cooldown <= 0) {
      this.flagNearest();
      if (!this.playing && !this.attractMode) return;
    }

    this.spawn -= dt;
    if (this.spawn <= 0) {
      this.spawn =
        Math.max(0.3, 1.05 - (this.epoch - 1) * 0.08) * this.rng.randfRange(0.75, 1.25);
      this.spawnLine();
    }

    for (let i = this.popups.length - 1; i >= 0; i--) {
      const pu = this.popups[i]!;
      pu.life -= dt;
      pu.y -= 18.0 * dt;
      if (pu.life <= 0) this.popups.splice(i, 1);
    }

    for (let i = this.lines.length - 1; i >= 0; i--) {
      const l = this.lines[i]!;
      l.y += this.fall * dt;
      const bottom = l.y + VL_LINE_H;
      if (l.lane === this.lane && bottom >= VL_CATCH_Y - 6.0 && l.y <= VL_CATCH_Y + 2.0) {
        this.lines.splice(i, 1);
        if (this.catchLine(l)) return;
        continue;
      }
      if (l.y > ARCADE_H) {
        this.lines.splice(i, 1);
        if (l.kind === 1) {
          this.score += 5; // dodged imposter
        } else {
          this.combo = 0;
          this.misses += 1;
          this.addPopup(VL_LANE_X[l.lane]!, ARCADE_H - 30.0, "MISSED", PAL_DIM);
          if (this.misses >= VL_MISSES_PER_LIFE) {
            this.misses = 0;
            this.flash = 0.3;
            this.flashC = PAL_DIM;
            if (this.loseLife()) return;
          }
        }
      }
    }
  }

  private spawnLine(): void {
    let tries = 0;
    let ln = this.rng.randiRange(0, VL_LANES - 1);
    while (tries < VL_LANES) {
      let clear = true;
      for (const l of this.lines) {
        if (l.lane === ln && l.y < VL_TOP + VL_LINE_H * 2.2) {
          clear = false;
        }
      }
      if (clear) break;
      ln = (ln + 1) % VL_LANES;
      tries += 1;
    }
    if (tries >= VL_LANES) return;

    const roll = this.rng.randf();
    const pImp = Math.min(0.22 + (this.epoch - 1) * 0.03, 0.45);
    let kind: 0 | 1 | 2 = 0;
    if (roll < pImp) kind = 1;
    else if (roll < pImp + 0.08) kind = 2;

    let who: string = VL_NAMES[this.rng.randiRange(0, VL_NAMES.length - 1)]!;
    if (kind === 1) who = this.lookalike(who);
    const late = clamp((this.epoch - 1) / 8.0, 0, 1);
    const reveal = lerp(VL_TOP + 6.0, 150.0, late) + this.rng.randfRange(-8.0, 16.0);
    const msg = VL_MSGS[this.rng.randiRange(0, VL_MSGS.length - 1)]!;
    this.lines.push({ lane: ln, y: VL_TOP - VL_LINE_H, kind, who, msg, reveal });
  }

  private lookalike(who: string): string {
    const spots: number[] = [];
    for (let i = 0; i < who.length; i++) {
      if (Object.hasOwn(VL_LOOKALIKE, who[i]!)) spots.push(i);
    }
    if (spots.length === 0) return `${who}_`;
    const idx = spots[this.rng.randiRange(0, spots.length - 1)]!;
    return `${who.slice(0, idx)}${VL_LOOKALIKE[who[idx]!]!}${who.slice(idx + 1)}`;
  }

  private catchLine(l: VoidChatLine): boolean {
    const ax = VL_LANE_X[l.lane]!;
    const ay = VL_CATCH_Y - 18.0;
    if (l.kind === 1) {
      this.combo = 0;
      this.flash = 0.35;
      this.flashC = PAL_MAGENTA;
      this.addPopup(ax, ay, "IMPOSTER", PAL_MAGENTA);
      return this.loseLife();
    }
    this.combo += l.kind === 2 ? 2 : 1;
    const pts = (l.kind === 2 ? 30 : 10) * this.multiplier();
    this.score += pts;
    this.addPopup(ax, ay, `+${pts}`, l.kind === 2 ? PAL_GOLD : PAL_ICE);
    return false;
  }

  private flagNearest(): void {
    this.cooldown = VL_FLAG_COOLDOWN;
    this.beamT = 0;
    this.beamX = VL_LANE_X[this.lane]!;
    this.beamTop = VL_TOP;
    let best = -1;
    for (let i = 0; i < this.lines.length; i++) {
      const l = this.lines[i]!;
      if (l.lane === this.lane && l.y < VL_CATCH_Y && (best < 0 || l.y > this.lines[best]!.y)) {
        best = i;
      }
    }
    if (best < 0) return;
    const l = this.lines[best]!;
    this.lines.splice(best, 1);
    this.beamTop = l.y + VL_LINE_H;
    const ax = VL_LANE_X[l.lane]!;
    if (l.kind === 1) {
      const pts = (this.revealed(l) ? 20 : 40) * this.multiplier();
      this.score += pts;
      this.combo += 1;
      this.addPopup(ax, l.y, `FLAGGED +${pts}`, PAL_MAGENTA);
    } else {
      this.combo = 0;
      this.misses += 1;
      this.addPopup(ax, l.y, "FALSE FLAG", PAL_DIM);
      if (this.misses >= VL_MISSES_PER_LIFE) {
        this.misses = 0;
        this.loseLife();
      }
    }
  }

  private addPopup(x: number, y: number, s: string, c: string): void {
    if (this.popups.length < 8) {
      this.popups.push({ x, y, s, c, life: 0.7 });
    }
  }

  protected demoInput(): number {
    this.aiT -= ARCADE_DT;
    if (this.aiT <= 0) {
      this.aiT = this.aiRng.randfRange(0.08, 0.2);
      let bestY = -1e9;
      this.aiLane = this.lane;
      for (const l of this.lines) {
        if (l.kind !== 1 && l.y < VL_CATCH_Y - 8.0 && l.y > bestY) {
          const reach = Math.abs(l.lane - this.lane) * 0.12;
          if ((VL_CATCH_Y - l.y - VL_LINE_H) / this.fall > reach) {
            bestY = l.y;
            this.aiLane = l.lane;
          }
        }
      }
    }
    let bits = 0;
    if (this.aiLane < this.lane && (this.held & IN_LEFT) === 0) bits |= IN_LEFT;
    else if (this.aiLane > this.lane && (this.held & IN_RIGHT) === 0) bits |= IN_RIGHT;
    for (const l of this.lines) {
      if (
        l.lane === this.lane &&
        this.revealed(l) &&
        l.y > 120.0 &&
        this.cooldown <= 0 &&
        (this.held & IN_FIRE) === 0
      ) {
        bits |= IN_FIRE;
      }
    }
    return bits;
  }

  protected drawGame(ctx: CanvasRenderingContext2D): void {
    // Lane rails & falling dot lattice
    ctx.strokeStyle = withAlpha(PAL_ICE, 0.08);
    ctx.lineWidth = 1;
    for (let i = 1; i < VL_LANES; i++) {
      const x = Math.round((VL_LANE_X[i - 1]! + VL_LANE_X[i]!) * 0.5) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, VL_TOP);
      ctx.lineTo(x, VL_CATCH_Y + 10);
      ctx.stroke();
    }
    const off = (this.t * this.fall * 0.35) % 24.0;
    ctx.fillStyle = withAlpha(PAL_ICE, 0.2);
    for (let row = 0; row < 10; row++) {
      const y = VL_TOP + row * 24.0 + off;
      for (let i = 0; i < VL_LANES; i++) {
        ctx.fillRect(Math.round(VL_LANE_X[i]! - 0.5), Math.round(y), 1, 1);
      }
    }
    ctx.strokeStyle = withAlpha(PAL_ICE, 0.26);
    ctx.beginPath();
    ctx.moveTo(16, VL_TOP + 0.5);
    ctx.lineTo(304, VL_TOP + 0.5);
    ctx.stroke();

    // Falling chat lines
    ctx.font = "8px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "left";
    for (const l of this.lines) {
      let c = PAL_ICE;
      if (l.kind === 2) c = PAL_GOLD;
      else if (this.revealed(l)) c = PAL_MAGENTA;
      const rx = Math.round(VL_LANE_X[l.lane]! - VL_LINE_W * 0.5);
      const ry = Math.round(l.y);
      ctx.fillStyle = withAlpha(c, 0.12);
      ctx.fillRect(rx, ry, VL_LINE_W, VL_LINE_H);
      ctx.strokeStyle = withAlpha(c, 0.85);
      ctx.strokeRect(rx + 0.5, ry + 0.5, VL_LINE_W - 1, VL_LINE_H - 1);

      let tx = rx + 4;
      if (this.revealed(l)) {
        drawGlowPoly(
          ctx,
          [
            { x: rx + 7, y: ry + 3 },
            { x: rx + 11, y: ry + 11 },
            { x: rx + 3, y: ry + 11 },
          ],
          PAL_MAGENTA,
          1,
        );
        tx += 10;
      } else if (l.kind === 2) {
        drawDiamond(ctx, rx + 6, ry + 7.5, 2.5, PAL_GOLD);
        tx += 8;
      }
      ctx.fillStyle = c;
      const label = `${l.who}: ${l.msg}`;
      ctx.fillText(label.slice(0, 11), tx, ry + 10.5);
    }

    if (this.beamT >= 0) {
      const a = 1.0 - this.beamT / 0.18;
      drawGlowLine(ctx, this.beamX, VL_CATCH_Y - 2, this.beamX, this.beamTop, PAL_MAGENTA, 1.6, a);
    }

    // LAU catcher
    const hw = VL_LINE_W * 0.5 + 2;
    drawGlowLine(ctx, this.laneX - hw, VL_CATCH_Y, this.laneX + hw, VL_CATCH_Y, PAL_ICE, 1.5);
    drawGlowLine(ctx, this.laneX - hw, VL_CATCH_Y, this.laneX - hw, VL_CATCH_Y - 7, PAL_ICE, 1.5);
    drawGlowLine(ctx, this.laneX + hw, VL_CATCH_Y, this.laneX + hw, VL_CATCH_Y - 7, PAL_ICE, 1.5);
    drawCenteredText(ctx, VL_CATCH_Y + 12, "LAU", 7, PAL_DIM, false, this.laneX - 20, 40);

    for (const pu of this.popups) {
      drawCenteredText(
        ctx,
        pu.y,
        pu.s,
        8,
        withAlpha(pu.c, clamp(pu.life * 2.0, 0, 1)),
        true,
        pu.x - 40,
        80,
      );
    }
    if (this.flash > 0 && !this.over) {
      ctx.fillStyle = withAlpha(this.flashC, this.flash * 0.3);
      ctx.fillRect(0, VL_TOP, ARCADE_W, ARCADE_H - VL_TOP);
    }
  }

  protected drawExtraHud(ctx: CanvasRenderingContext2D): void {
    const m = this.multiplier();
    drawCenteredText(ctx, 12, `x${m}  COMBO ${this.combo}`, 9, m > 1 ? PAL_GOLD : PAL_MUTED, m > 1);
    for (let i = 0; i < VL_MISSES_PER_LIFE; i++) {
      ctx.fillStyle = i < this.misses ? PAL_MAGENTA : withAlpha(PAL_DIM, 0.5);
      ctx.fillRect(ARCADE_W - 50 + i * 6, 15, 4, 3);
    }
    ctx.font = "8px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "left";
    ctx.fillStyle = PAL_DIM;
    ctx.fillText(`E${this.epoch}`, 64, 12);
  }
}

// =============================================================================
// 2. BAR RAISER (`dysnomia-game/scripts/arcade/bar_raiser.gd`)
// =============================================================================

const BR_COL_X = 160.0;
const BR_COL_W = 60.0;
const BR_GROUND_Y = 228.0;
const BR_SPILL = 22.0;
const BR_RESULT_TIME = 0.65;

interface BarSegment {
  readonly h: number;
  readonly perfect: boolean;
}

interface BarDebris {
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  c: string;
  life: number;
}

export class BarRaiserGame extends ArcadeGameBase {
  readonly id = "bar_raiser" as const;
  readonly title = "Bar Raiser";
  readonly blurb = "Hold fire to grow the Hypobar; release on the gold Epibar mark.";

  private segments: BarSegment[] = [];
  private height = 0;
  private bonus = 0;
  private streak = 0;
  private roundN = 0;
  private state: 0 | 1 | 2 = 0; // 0 AIM, 1 GROW, 2 RESULT
  private stateT = 0;
  private gap = 30.0;
  private amp = 0;
  private freq = 1.6;
  private phase = 0;
  private perfectTol = 3.0;
  private goodTol = 8.0;
  private grow = 0;
  private growSpeed = 30.0;
  private holdT = 0;
  private deadline = 4.0;
  private cam = 0;
  private msg = "";
  private msgC = PAL_ICE;
  private debris: BarDebris[] = [];
  private aiRelease = 0;
  private aiWait = 0.5;

  private target(): number {
    return Math.max(8.0, this.gap + this.amp * Math.sin(this.stateT * this.freq + this.phase));
  }

  protected reset(): void {
    this.segments = [];
    this.debris = [];
    this.height = 0;
    this.bonus = 0;
    this.streak = 0;
    this.roundN = 0;
    this.cam = 0;
    this.msg = "";
    this.newRound();
  }

  private newRound(): void {
    this.roundN += 1;
    const r = Math.min(this.roundN, 30);
    this.gap = this.rng.randfRange(16.0, 30.0 + r * 1.6);
    this.amp = this.roundN < 6 ? 0 : Math.min(20.0, (this.roundN - 5) * 1.6);
    this.freq = this.rng.randfRange(1.2, 2.4);
    this.phase = this.rng.randf() * TAU;
    this.perfectTol = Math.max(1.0, 3.0 - r * 0.08);
    this.goodTol = Math.max(2.5, 8.0 - r * 0.22);
    this.growSpeed = Math.min(26.0 + r * 3.0, 110.0);
    this.deadline = this.roundN < 8 ? 4.0 : 3.0;
    this.grow = 0;
    this.holdT = 0;
    this.state = 0;
    this.stateT = 0;
    this.aiWait = this.aiRng.randfRange(0.3, 1.0);
    this.aiRelease = this.aiRng.randfRange(-1.0, 1.0) * this.perfectTol * 1.6;
  }

  protected tick(dt: number): void {
    this.stateT += dt;
    this.cam = lerp(this.cam, Math.max(0, this.height - 110.0), Math.min(1, dt * 4.0));
    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i]!;
      d.vy += 260.0 * dt;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.life -= dt;
      if (d.life <= 0) this.debris.splice(i, 1);
    }

    if (this.state === 0) {
      if (this.pressed & IN_FIRE) {
        this.state = 1;
        this.grow = 0;
        this.holdT = 0;
      } else if (this.stateT > this.deadline) {
        this.miss("STALLED");
      }
    } else if (this.state === 1) {
      this.holdT += dt;
      this.grow += this.growSpeed * (1.0 + this.holdT * 1.2) * dt;
      if ((this.held & IN_FIRE) === 0) {
        this.judge();
      } else if (this.grow > this.target() + this.goodTol + BR_SPILL) {
        this.miss("SPILLED");
      }
    } else if (this.stateT > BR_RESULT_TIME) {
      this.newRound();
    }
  }

  private judge(): void {
    const g = this.target();
    const err = this.grow - g;
    if (Math.abs(err) <= this.perfectTol) {
      this.streak += 1;
      this.bonus += 25 * this.streak;
      this.lock(g, true);
      this.msg = this.streak < 2 ? "PERFECT" : `PERFECT x${this.streak}`;
      this.msgC = PAL_GOLD;
    } else if (Math.abs(err) <= this.goodTol) {
      this.streak = 0;
      this.lock(this.grow, false);
      this.msg = "LOCKED";
      this.msgC = PAL_ICE;
    } else {
      this.miss(err > 0 ? "OVER" : "SHORT");
    }
  }

  private lock(h: number, perfect: boolean): void {
    this.segments.push({ h, perfect });
    this.height += h;
    this.score = Math.trunc(this.height) * 10 + this.bonus;
    this.state = 2;
    this.stateT = 0;
  }

  private miss(why: string): void {
    this.streak = 0;
    this.msg = why;
    this.msgC = PAL_MAGENTA;
    if (this.grow > 0) this.spawnDebris(this.height, this.grow, PAL_MAGENTA);
    if (this.segments.length > 0) {
      const top = this.segments.pop()!;
      this.height -= top.h;
      this.spawnDebris(this.height, top.h, top.perfect ? PAL_GOLD : PAL_ICE);
    }
    this.score = Math.trunc(this.height) * 10 + this.bonus;
    this.grow = 0;
    this.state = 2;
    this.stateT = 0;
    this.loseLife();
  }

  private spawnDebris(baseH: number, h: number, c: string): void {
    const y = BR_GROUND_Y - baseH - h + this.cam;
    for (let i = 0; i < 4; i++) {
      if (this.debris.length >= 24) return;
      const w = BR_COL_W / 4.0;
      this.debris.push({
        x: BR_COL_X - BR_COL_W * 0.5 + i * w,
        y,
        vx: this.rng.randfRange(-70.0, 70.0),
        vy: this.rng.randfRange(-90.0, -30.0),
        w,
        h,
        c,
        life: 1.2,
      });
    }
  }

  protected demoInput(): number {
    if (this.state === 0) return this.stateT > this.aiWait ? IN_FIRE : 0;
    if (this.state === 1) {
      const stepGrow = this.growSpeed * (1.0 + this.holdT * 1.2) * ARCADE_DT;
      return this.grow + stepGrow >= this.target() + this.aiRelease ? 0 : IN_FIRE;
    }
    return 0;
  }

  private screenY(h: number): number {
    return BR_GROUND_Y - h + this.cam;
  }

  protected drawGame(ctx: CanvasRenderingContext2D): void {
    // Ruler
    let h = Math.floor(this.cam / 10.0) * 10.0 - 10.0;
    ctx.font = "8px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "right";
    while (this.screenY(h) > 18.0) {
      const y = this.screenY(h);
      if (y < ARCADE_H) {
        const major = Math.trunc(h) % 50 === 0;
        ctx.strokeStyle = withAlpha(PAL_ICE, major ? 0.35 : 0.15);
        ctx.beginPath();
        ctx.moveTo(48, y);
        ctx.lineTo(48 + (major ? 10 : 5), y);
        ctx.stroke();
        if (major && h >= 0) {
          ctx.fillStyle = PAL_DIM;
          ctx.fillText(String(Math.trunc(h)), 44, y + 3);
        }
      }
      h += 10.0;
    }
    ctx.strokeStyle = withAlpha(PAL_ICE, 0.12);
    ctx.beginPath();
    ctx.moveTo(48.5, 18);
    ctx.lineTo(48.5, ARCADE_H);
    ctx.stroke();

    // Ground
    const gy = this.screenY(0);
    if (gy < ARCADE_H + 2) {
      drawGlowLine(ctx, BR_COL_X - 70, gy, BR_COL_X + 70, gy, PAL_ICE, 1.0);
      drawCenteredText(ctx, gy + 10, "QING", 7, PAL_DIM, false, BR_COL_X - 30, 60);
    }

    // Column segments
    let base = 0;
    const x0 = BR_COL_X - BR_COL_W * 0.5;
    for (const s of this.segments) {
      const top = base + s.h;
      const ry = this.screenY(top);
      if (ry + s.h > 16 && ry < ARCADE_H) {
        const c = s.perfect ? PAL_GOLD : PAL_ICE;
        ctx.fillStyle = withAlpha(c, 0.18);
        ctx.fillRect(x0, ry, BR_COL_W, s.h);
        ctx.strokeStyle = withAlpha(c, 0.8);
        ctx.strokeRect(x0 + 0.5, ry + 0.5, BR_COL_W - 1, Math.max(1, s.h - 1));
      }
      base = top;
    }

    // Pouring segment
    if (this.state === 1 || (this.state === 0 && this.grow > 0)) {
      const ry = this.screenY(this.height + this.grow);
      ctx.fillStyle = withAlpha(PAL_MAGENTA, 0.28);
      ctx.fillRect(x0 + 2, ry, BR_COL_W - 4, this.grow);
      drawGlowLine(ctx, x0 + 2, ry, x0 + BR_COL_W - 2, ry, PAL_MAGENTA, 1.5);
    }

    // Epibar target mark & bands
    if (this.state !== 2) {
      const my = this.screenY(this.height + this.target());
      ctx.fillStyle = withAlpha(PAL_GOLD, 0.08);
      ctx.fillRect(x0 - 14, my - this.goodTol, BR_COL_W + 28, this.goodTol * 2);
      ctx.fillStyle = withAlpha(PAL_GOLD, 0.22);
      ctx.fillRect(x0 - 14, my - this.perfectTol, BR_COL_W + 28, this.perfectTol * 2);
      ctx.strokeStyle = PAL_GOLD;
      ctx.lineWidth = 1;
      for (let x = x0 - 20; x < x0 + BR_COL_W + 20; x += 8) {
        ctx.beginPath();
        ctx.moveTo(x, my);
        ctx.lineTo(Math.min(x + 5, x0 + BR_COL_W + 20), my);
        ctx.stroke();
      }
      ctx.font = "7px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "left";
      ctx.fillStyle = PAL_GOLD;
      ctx.fillText("EPIBAR", x0 + BR_COL_W + 24, my + 3);
      if (this.state === 0) {
        const left = clamp(1.0 - this.stateT / this.deadline, 0, 1);
        ctx.strokeStyle = withAlpha(left < 0.35 ? PAL_MAGENTA : PAL_ICE, 0.85);
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(x0 - 30, my, 6, -Math.PI * 0.5, -Math.PI * 0.5 + TAU * left);
        ctx.stroke();
      }
    }

    for (const d of this.debris) {
      ctx.strokeStyle = withAlpha(d.c, clamp(d.life, 0, 1) * 0.65);
      ctx.strokeRect(d.x, d.y, Math.max(1, d.w - 1), d.h);
    }

    if (this.msg !== "" && this.state === 2) {
      drawCenteredText(ctx, 56, this.msg, 15, this.msgC, true);
    }
  }

  protected drawExtraHud(ctx: CanvasRenderingContext2D): void {
    ctx.font = "bold 9px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "left";
    ctx.fillStyle = PAL_ICE;
    ctx.fillText(`H ${Math.trunc(this.height)}`, 250, 30);
    ctx.font = "7px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle = PAL_DIM;
    ctx.fillText(`ROUND ${this.roundN}`, 250, 42);
    if (this.streak > 1) {
      ctx.fillStyle = PAL_GOLD;
      ctx.fillText(`STREAK ${this.streak}`, 250, 54);
    }
  }
}

// =============================================================================
// 3. ENTROPY DRIFT (`dysnomia-game/scripts/arcade/entropy_drift.gd`)
// =============================================================================

const ED_TOP = 20.0;
const ED_BOTTOM = 236.0;
const ED_PROBE_R = 5.0;
const ED_PROBE_MIN_X = 18.0;
const ED_PROBE_MAX_X = 150.0;
const ED_ACCEL = 900.0;
const ED_MAX_V = 150.0;
const ED_DRAG = 5.0;
const ED_PULSE_COST = 22.0;
const ED_PULSE_R = 58.0;
const ED_PULSE_TIME = 0.32;
const ED_MOTE_CHARGE = 14.0;
const ED_DRAIN = 3.0;
const ED_INVULN = 2.0;
const ED_MAX_SHARDS = 48;
const ED_MAX_SPARKS = 90;
const ED_TRAIL = 14;

interface DriftShard {
  x: number;
  y: number;
  k: number;
  vy: number;
  r: number;
  rot: number;
  spin: number;
  shape: ReadonlyArray<{ readonly x: number; readonly y: number }>;
}

interface DriftMote {
  x: number;
  y: number;
  ph: number;
}

interface DriftSpark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  c: string;
}

export class EntropyDriftGame extends ArcadeGameBase {
  readonly id = "entropy_drift" as const;
  readonly title = "Entropy Drift";
  readonly blurb = "Steer the probe, grab gold Fornax motes, dodge shards. Fire: pulse.";

  private px = 60.0;
  private py = 128.0;
  private vx = 0;
  private vy = 0;
  private charge = 100.0;
  private speed = 70.0;
  private dist = 0;
  private bonus = 0;
  private streak = 0;
  private invuln = 0;
  private pulseT = -1;
  private pulseX = 0;
  private pulseY = 0;
  private shards: DriftShard[] = [];
  private motes: DriftMote[] = [];
  private sparks: DriftSpark[] = [];
  private trail: Array<{ x: number; y: number }> = [];
  private spawnShard = 1.2;
  private spawnMote = 0.4;
  private nextFront = 16.0;
  private fronts = 0;
  private gridOff = 0;
  private flash = 0;
  private epoch = 1;
  private aiFire = false;

  multiplier(): number {
    return 1 + Math.trunc(Math.min(this.streak, 20) / 5.0);
  }

  protected reset(): void {
    this.px = 60.0;
    this.py = 128.0;
    this.vx = 0;
    this.vy = 0;
    this.charge = 100.0;
    this.speed = 70.0;
    this.dist = 0;
    this.bonus = 0;
    this.streak = 0;
    this.invuln = 1.0;
    this.pulseT = -1;
    this.shards = [];
    this.motes = [];
    this.sparks = [];
    this.trail = [];
    this.spawnShard = 1.2;
    this.spawnMote = 0.4;
    this.nextFront = 16.0;
    this.fronts = 0;
    this.gridOff = 0;
    this.flash = 0;
    this.epoch = 1;
    this.aiFire = false;
  }

  protected tick(dt: number): void {
    this.epoch = 1 + Math.trunc(this.t / 20.0);
    this.speed = Math.min(70.0 + this.t * 2.4, 260.0);
    this.gridOff = (this.gridOff + this.speed * dt * 0.5) % 40.0;
    this.invuln = Math.max(0, this.invuln - dt);
    this.flash = Math.max(0, this.flash - dt);

    let ax = 0;
    let ay = 0;
    if (this.held & IN_LEFT) ax -= 1;
    if (this.held & IN_RIGHT) ax += 1;
    if (this.held & IN_UP) ay -= 1;
    if (this.held & IN_DOWN) ay += 1;
    this.vx += ax * ED_ACCEL * dt;
    this.vy += ay * ED_ACCEL * dt;
    const drag = Math.min(1.0, ED_DRAG * dt);
    this.vx -= this.vx * drag;
    this.vy -= this.vy * drag;
    const vLen = Math.hypot(this.vx, this.vy);
    if (vLen > ED_MAX_V) {
      this.vx = (this.vx / vLen) * ED_MAX_V;
      this.vy = (this.vy / vLen) * ED_MAX_V;
    }
    this.px += this.vx * dt;
    this.py += this.vy * dt;
    if (this.px < ED_PROBE_MIN_X || this.px > ED_PROBE_MAX_X) {
      this.px = clamp(this.px, ED_PROBE_MIN_X, ED_PROBE_MAX_X);
      this.vx = 0;
    }
    if (this.py < ED_TOP + ED_PROBE_R || this.py > ED_BOTTOM - ED_PROBE_R) {
      this.py = clamp(this.py, ED_TOP + ED_PROBE_R, ED_BOTTOM - ED_PROBE_R);
      this.vy = 0;
    }
    for (const pt of this.trail) pt.x -= this.speed * dt;
    this.trail.push({ x: this.px, y: this.py });
    if (this.trail.length > ED_TRAIL) this.trail.shift();

    this.charge -= (ED_DRAIN + this.speed * 0.008) * dt;

    if (this.pressed & IN_FIRE && this.pulseT < 0 && this.charge >= ED_PULSE_COST) {
      this.charge -= ED_PULSE_COST;
      this.pulseT = 0;
      this.pulseX = this.px;
      this.pulseY = this.py;
    }
    if (this.pulseT >= 0) {
      this.pulseT += dt;
      const radius = ED_PULSE_R * Math.min(1.0, this.pulseT / ED_PULSE_TIME);
      for (let i = this.shards.length - 1; i >= 0; i--) {
        const s = this.shards[i]!;
        if (Math.hypot(s.x - this.pulseX, s.y - this.pulseY) < radius + s.r) {
          this.shatter(i);
        }
      }
      if (this.pulseT > ED_PULSE_TIME) this.pulseT = -1;
    }

    this.spawnEntities(dt);

    for (let i = this.shards.length - 1; i >= 0; i--) {
      const s = this.shards[i]!;
      s.x -= this.speed * s.k * dt;
      s.y += s.vy * dt;
      if (s.y < ED_TOP + s.r || s.y > ED_BOTTOM - s.r) {
        s.vy = -s.vy;
        s.y = clamp(s.y, ED_TOP + s.r, ED_BOTTOM - s.r);
      }
      s.rot += s.spin * dt;
      if (s.x < -24.0) this.shards.splice(i, 1);
    }
    for (let i = this.motes.length - 1; i >= 0; i--) {
      const m = this.motes[i]!;
      m.x -= this.speed * dt;
      m.ph += dt * 5.0;
      if (m.x < -10.0) {
        this.motes.splice(i, 1);
        this.streak = 0;
      }
    }
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const sp = this.sparks[i]!;
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      sp.life -= dt;
      if (sp.life <= 0) this.sparks.splice(i, 1);
    }

    this.dist += this.speed * dt * 0.1;
    this.score = Math.trunc(this.dist) + this.bonus;

    for (let i = this.motes.length - 1; i >= 0; i--) {
      const m = this.motes[i]!;
      if (Math.hypot(m.x - this.px, m.y - this.py) < ED_PROBE_R + 7.0) {
        this.motes.splice(i, 1);
        this.streak += 1;
        this.charge = Math.min(100.0, this.charge + ED_MOTE_CHARGE);
        this.bonus += 25 * this.multiplier();
        this.score = Math.trunc(this.dist) + this.bonus;
        this.burst(m.x, m.y, PAL_GOLD, 6);
      }
    }
    if (this.invuln <= 0) {
      for (const s of this.shards) {
        if (Math.hypot(s.x - this.px, s.y - this.py) < ED_PROBE_R + s.r * 0.8) {
          this.onHit();
          return;
        }
      }
    }
    if (this.charge <= 0) {
      this.onHit();
    }
  }

  private spawnEntities(dt: number): void {
    this.spawnShard -= dt;
    if (this.spawnShard <= 0) {
      this.spawnShard = this.rng.randfRange(0.45, 1.0) * clamp(1.25 - this.t / 80.0, 0.22, 1.0);
      const big = Math.min(this.epoch * 0.6, 4.0);
      this.addShard(
        340.0,
        this.rng.randfRange(ED_TOP + 10.0, ED_BOTTOM - 10.0),
        this.rng.randfRange(5.0, 11.0 + big),
        this.rng.randfRange(0.8, 1.35),
        this.rng.randfRange(-40.0, 40.0) * Math.min(1.0, this.t / 60.0 + 0.2),
      );
    }
    this.spawnMote -= dt;
    if (this.spawnMote <= 0) {
      this.spawnMote = this.rng.randfRange(0.9, 1.8);
      const y = this.rng.randfRange(ED_TOP + 14.0, ED_BOTTOM - 14.0);
      if (this.rng.randf() < 0.3) {
        const dy = this.rng.randfRange(-14.0, 14.0);
        for (let j = 0; j < 4; j++) {
          this.motes.push({
            x: 330.0 + j * 18.0,
            y: clamp(y + dy * j, ED_TOP + 8.0, ED_BOTTOM - 8.0),
            ph: j * 0.7,
          });
        }
      } else {
        this.motes.push({ x: 330.0, y, ph: 0 });
      }
    }
    if (this.t >= this.nextFront) {
      this.fronts += 1;
      this.nextFront += Math.max(10.0, 18.0 - this.fronts);
      const gap = Math.max(46.0, 86.0 - this.fronts * 4.0);
      const c = this.rng.randfRange(ED_TOP + gap * 0.5 + 6.0, ED_BOTTOM - gap * 0.5 - 6.0);
      for (let y = ED_TOP + 6.0; y < ED_BOTTOM; y += 15.0) {
        if (Math.abs(y - c) > gap * 0.5) {
          this.addShard(344.0, y, 7.0, 1.0, 0);
        }
      }
      this.motes.push({ x: 344.0, y: c, ph: 0 });
    }
  }

  private addShard(x: number, y: number, r: number, k: number, vy: number): void {
    if (this.shards.length >= ED_MAX_SHARDS) return;
    const n = this.rng.randiRange(3, 5);
    const shape: Array<{ x: number; y: number }> = [];
    for (let j = 0; j < n; j++) {
      const a = (TAU * (j + this.rng.randfRange(-0.25, 0.25))) / n;
      const rad = r * this.rng.randfRange(0.6, 1.0);
      shape.push({ x: Math.cos(a) * rad, y: Math.sin(a) * rad });
    }
    this.shards.push({
      x,
      y,
      k,
      vy,
      r,
      rot: this.rng.randf() * TAU,
      spin: this.rng.randfRange(-3.0, 3.0),
      shape,
    });
  }

  private shatter(i: number): void {
    const s = this.shards[i]!;
    this.shards.splice(i, 1);
    this.bonus += 10 * this.multiplier();
    this.score = Math.trunc(this.dist) + this.bonus;
    this.burst(s.x, s.y, PAL_MAGENTA, 5);
  }

  private burst(x: number, y: number, c: string, n: number): void {
    for (let j = 0; j < n; j++) {
      if (this.sparks.length >= ED_MAX_SPARKS) return;
      const a = (TAU * j) / n + this.rng.randf() * 0.6;
      const spd = this.rng.randfRange(40.0, 110.0);
      this.sparks.push({
        x,
        y,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd,
        life: this.rng.randfRange(0.25, 0.5),
        c,
      });
    }
  }

  private onHit(): void {
    this.burst(this.px, this.py, PAL_MAGENTA, 12);
    this.burst(this.px, this.py, PAL_ICE, 6);
    this.streak = 0;
    this.flash = 0.35;
    if (this.loseLife()) return;
    this.invuln = ED_INVULN;
    this.charge = Math.max(this.charge, 60.0);
    for (let i = this.shards.length - 1; i >= 0; i--) {
      const s = this.shards[i]!;
      if (Math.hypot(s.x - this.px, s.y - this.py) < 60.0) this.shards.splice(i, 1);
    }
  }

  protected demoInput(): number {
    let bits = 0;
    const tx = 64.0;
    let ty = 128.0;
    let bestDx = 1e9;
    for (const m of this.motes) {
      const dx = m.x - this.px;
      if (dx > -4 && dx < bestDx && dx < 220) {
        bestDx = dx;
        ty = m.y;
      }
    }
    let fire = false;
    for (const s of this.shards) {
      const dx = s.x - this.px;
      if (dx > -12 && dx < 70 && Math.abs(s.y - this.py) < s.r + 16) {
        ty = this.py + (s.y < this.py ? 26 : -26);
        if (dx < 34 && this.charge > 40) fire = true;
      }
    }
    ty += this.aiRng.randfRange(-3.0, 3.0);
    if (ty < this.py - 4) bits |= IN_UP;
    else if (ty > this.py + 4) bits |= IN_DOWN;
    if (this.px < tx - 6) bits |= IN_RIGHT;
    else if (this.px > tx + 6) bits |= IN_LEFT;
    this.aiFire = fire && !this.aiFire;
    if (this.aiFire) bits |= IN_FIRE;
    return bits;
  }

  protected drawGame(ctx: CanvasRenderingContext2D): void {
    // Lattice
    ctx.strokeStyle = withAlpha(PAL_ICE, 0.07);
    ctx.lineWidth = 1;
    for (let x = 40.0 - this.gridOff; x < ARCADE_W; x += 40.0) {
      ctx.beginPath();
      ctx.moveTo(x, ED_TOP);
      ctx.lineTo(x, ED_BOTTOM);
      ctx.stroke();
    }
    for (let y = ED_TOP + 18.0; y < ED_BOTTOM; y += 40.0) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(ARCADE_W, y);
      ctx.stroke();
    }
    ctx.strokeStyle = withAlpha(PAL_ICE, 0.25);
    ctx.beginPath();
    ctx.moveTo(0, ED_TOP);
    ctx.lineTo(ARCADE_W, ED_TOP);
    ctx.moveTo(0, ED_BOTTOM);
    ctx.lineTo(ARCADE_W, ED_BOTTOM);
    ctx.stroke();

    // Motes
    for (const m of this.motes) {
      const pulse = 0.5 + 0.5 * Math.sin(m.ph);
      ctx.strokeStyle = withAlpha(PAL_GOLD, 0.35 + 0.3 * pulse);
      ctx.beginPath();
      ctx.arc(m.x, m.y, 4.5 + pulse * 1.5, 0, TAU);
      ctx.stroke();
      ctx.fillStyle = PAL_GOLD;
      ctx.beginPath();
      ctx.arc(m.x, m.y, 2.2, 0, TAU);
      ctx.fill();
    }

    // Shards
    for (const s of this.shards) {
      const cos = Math.cos(s.rot);
      const sin = Math.sin(s.rot);
      const pts = s.shape.map((q) => ({
        x: s.x + q.x * cos - q.y * sin,
        y: s.y + q.x * sin + q.y * cos,
      }));
      ctx.fillStyle = withAlpha(PAL_MAGENTA, 0.18);
      ctx.beginPath();
      ctx.moveTo(pts[0]!.x, pts[0]!.y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i]!.x, pts[i]!.y);
      ctx.closePath();
      ctx.fill();
      drawGlowPoly(ctx, pts, PAL_MAGENTA, 1);
    }

    // Sparks
    for (const sp of this.sparks) {
      ctx.strokeStyle = withAlpha(sp.c, clamp(sp.life * 2.5, 0, 1));
      ctx.beginPath();
      ctx.moveTo(sp.x, sp.y);
      ctx.lineTo(sp.x - sp.vx * 0.04, sp.y - sp.vy * 0.04);
      ctx.stroke();
    }

    // Trail
    for (let i = 1; i < this.trail.length; i++) {
      const a = i / this.trail.length;
      ctx.strokeStyle = withAlpha(PAL_ICE, a * 0.42);
      ctx.beginPath();
      ctx.moveTo(this.trail[i - 1]!.x - 5, this.trail[i - 1]!.y);
      ctx.lineTo(this.trail[i]!.x - 5, this.trail[i]!.y);
      ctx.stroke();
    }

    // Pulse ring
    if (this.pulseT >= 0) {
      const r = ED_PULSE_R * Math.min(1.0, this.pulseT / ED_PULSE_TIME);
      ctx.strokeStyle = withAlpha(PAL_ICE, 1.0 - this.pulseT / ED_PULSE_TIME);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(this.pulseX, this.pulseY, r, 0, TAU);
      ctx.stroke();
    }

    // Probe
    if (this.lives > 0 && (this.invuln <= 0 || Math.floor(this.t * 12.0) % 2 === 0)) {
      const hull = [
        { x: this.px + 8, y: this.py },
        { x: this.px - 5, y: this.py - 5 },
        { x: this.px - 2, y: this.py },
        { x: this.px - 5, y: this.py + 5 },
      ];
      ctx.fillStyle = withAlpha(PAL_ICE, 0.22);
      ctx.beginPath();
      ctx.moveTo(hull[0]!.x, hull[0]!.y);
      for (let i = 1; i < hull.length; i++) ctx.lineTo(hull[i]!.x, hull[i]!.y);
      ctx.closePath();
      ctx.fill();
      drawGlowPoly(ctx, hull, PAL_ICE, 1.2);
      if (this.held & (IN_LEFT | IN_RIGHT | IN_UP | IN_DOWN)) {
        ctx.strokeStyle = PAL_GOLD;
        ctx.beginPath();
        ctx.moveTo(this.px - 3, this.py);
        ctx.lineTo(this.px - 8 - (Math.floor(this.t * 30) % 3), this.py);
        ctx.stroke();
      }
    }

    if (this.flash > 0 && !this.over) {
      ctx.fillStyle = withAlpha(PAL_MAGENTA, this.flash * 0.3);
      ctx.fillRect(0, ED_TOP, ARCADE_W, ED_BOTTOM - ED_TOP);
    }
  }

  protected drawExtraHud(ctx: CanvasRenderingContext2D): void {
    // Fornax charge bar
    ctx.fillStyle = withAlpha(PAL_GOLD, 0.14);
    ctx.fillRect(112, 5, 96, 7);
    const low = this.charge < 25.0 && Math.floor(this.t * 6.0) % 2 === 0;
    ctx.fillStyle = low ? PAL_MAGENTA : PAL_GOLD;
    ctx.fillRect(112, 5, 96 * clamp(this.charge / 100.0, 0, 1), 7);
    ctx.strokeStyle = withAlpha(PAL_GOLD, 0.65);
    ctx.strokeRect(112.5, 5.5, 95, 6);
    ctx.font = "7px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "left";
    ctx.fillStyle = withAlpha(PAL_GOLD, 0.85);
    ctx.fillText("FORNAX", 112, 19);
    const m = this.multiplier();
    ctx.font = "bold 9px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle = m > 1 ? PAL_GOLD : PAL_DIM;
    ctx.fillText(`x${m}`, 80, 12);
    ctx.font = "8px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle = PAL_MUTED;
    ctx.fillText(`EPOCH ${this.epoch}`, 214, 12);
  }
}

// =============================================================================
// 4. MOTZKIN SIEVE (`dysnomia-game/scripts/arcade/motzkin_sieve.gd`)
// =============================================================================

const MS_FLOOR_Y = 222.0;
const MS_SIEVE_W = 34.0;
const MS_SIEVE_SPEED = 170.0;
const MS_BOLT_SPEED = 360.0;
const MS_BOLT_COOLDOWN = 0.16;
const MS_MAX_BOLTS = 3;
const MS_BLOCK_H = 14.0;
const MS_SHARD_FALL = 120.0;
export const MOTZKIN_PRIMES: readonly number[] = [2, 127, 15511];
export const MOTZKIN_BONUS = 500;
const MS_PER_LEVEL = 12;

export interface SieveBlock {
  x: number;
  y: number;
  n: number;
  prime: boolean;
  motzkin: boolean;
  w: number;
}

export interface SieveShard {
  x: number;
  y: number;
  n: number;
  vx: number;
}

interface ArcadeTextPopup {
  x: number;
  y: number;
  s: string;
  c: string;
  life: number;
}

/** Pure number theory helpers matching `MotzkinSieve` static functions. */
export function isPrimeSmall(n: number): boolean {
  const k = Math.trunc(n);
  if (k < 2) return false;
  if (k < 4) return true;
  if (k % 2 === 0 || k % 3 === 0) return false;
  let d = 5;
  while (d * d <= k) {
    if (k % d === 0 || k % (d + 2) === 0) return false;
    d += 6;
  }
  return true;
}

export function primeFactorsSmall(n: number): number[] {
  const out: number[] = [];
  let m = Math.trunc(n);
  let d = 2;
  while (d * d <= m) {
    while (m % d === 0) {
      out.push(d);
      m = Math.trunc(m / d);
    }
    d += d === 2 ? 1 : 2;
  }
  if (m > 1) out.push(m);
  return out;
}

export function motzkinNumbers(count: number): number[] {
  const out: number[] = [1, 1];
  for (let n = 2; n < count; n++) {
    out.push(
      Math.trunc(((2 * n + 1) * out[n - 1]! + 3 * (n - 1) * out[n - 2]!) / (n + 2)),
    );
  }
  return out.slice(0, Math.max(0, count));
}

export function sieveMultiplierOf(combo: number): number {
  return Math.min(9, 1 + Math.trunc(combo / 4));
}

export class MotzkinSieveGame extends ArcadeGameBase {
  readonly id = "motzkin_sieve" as const;
  readonly title = "Motzkin Sieve";
  readonly blurb = "Shoot composites into prime shards; let primes through. Fire: bolt.";

  sieveX = 160.0;
  blocks: SieveBlock[] = [];
  shards: SieveShard[] = [];
  bolts: Array<{ x: number; y: number }> = [];
  private popups: ArcadeTextPopup[] = [];
  combo = 0;
  level = 1;
  sieved = 0;
  spawnT = 0.8;
  private cooldown = 0.0;
  private flash = 0.0;
  private flashC = PAL_MAGENTA;
  lastEvent = "";
  private aiTarget = 160.0;
  private gen = 0;

  multiplier(): number {
    return sieveMultiplierOf(this.combo);
  }

  maxN(): number {
    return Math.min(30 + (this.level - 1) * 40, 999);
  }

  fallSpeed(): number {
    return Math.min(26.0 + (this.level - 1) * 6.0, 92.0);
  }

  spawnEvery(): number {
    return Math.max(0.5, 1.6 - (this.level - 1) * 0.12);
  }

  protected reset(): void {
    this.gen += 1;
    this.sieveX = 160.0;
    this.blocks = [];
    this.shards = [];
    this.bolts = [];
    this.popups = [];
    this.combo = 0;
    this.level = 1;
    this.sieved = 0;
    this.spawnT = 0.8;
    this.cooldown = 0.0;
    this.flash = 0.0;
    this.lastEvent = "";
    this.aiTarget = 160.0;
  }

  private pickNumber(): { n: number; prime: boolean; motzkin: boolean } {
    const hi = this.maxN();
    let n = 0;
    const roll = this.rng.randiRange(0, 99);
    if (roll < 4) {
      const choices: readonly number[] =
        this.level < 3 ? [2] : this.level < 6 ? [2, 127] : MOTZKIN_PRIMES;
      n = choices[this.rng.randiRange(0, choices.length - 1)]!;
    } else if (roll < 50) {
      n = this.rng.randiRange(2, hi);
      while (!isPrimeSmall(n)) n += 1;
    } else {
      n = this.rng.randiRange(4, hi);
      while (isPrimeSmall(n)) n += 1;
    }
    return { n, prime: isPrimeSmall(n), motzkin: MOTZKIN_PRIMES.includes(n) };
  }

  private spawn(): void {
    const pick = this.pickNumber();
    const w = 12.0 + String(pick.n).length * 7.0;
    const x = this.rng.randfRange(16.0 + w * 0.5, 304.0 - w * 0.5);
    this.blocks.push({ ...pick, x, y: 16.0, w });
  }

  protected tick(dt: number): void {
    const gen = this.gen;
    this.cooldown = Math.max(0.0, this.cooldown - dt);
    this.flash = Math.max(0.0, this.flash - dt);

    let dir = 0.0;
    if (this.held & IN_LEFT) dir -= 1.0;
    if (this.held & IN_RIGHT) dir += 1.0;
    this.sieveX = clamp(this.sieveX + dir * MS_SIEVE_SPEED * dt, 18.0, 302.0);

    if ((this.pressed & IN_FIRE) !== 0 || ((this.held & IN_FIRE) !== 0 && this.cooldown <= 0.0)) {
      if (this.cooldown <= 0.0 && this.bolts.length < MS_MAX_BOLTS) {
        this.bolts.push({ x: this.sieveX, y: MS_FLOOR_Y - 8.0 });
        this.cooldown = MS_BOLT_COOLDOWN;
      }
    }

    this.spawnT -= dt;
    if (this.spawnT <= 0.0) {
      this.spawnT = this.spawnEvery();
      this.spawn();
    }

    // Bolts fly upward and shatter composites (or penalize shooting primes)
    for (let i = this.bolts.length - 1; i >= 0; i--) {
      const b = this.bolts[i]!;
      b.y -= MS_BOLT_SPEED * dt;
      if (b.y < 10.0) {
        this.bolts.splice(i, 1);
        continue;
      }
      for (let j = this.blocks.length - 1; j >= 0; j--) {
        const bl = this.blocks[j]!;
        if (
          Math.abs(b.x - bl.x) <= bl.w * 0.5 &&
          Math.abs(b.y - bl.y) <= MS_BLOCK_H * 0.5 + 3.0
        ) {
          this.bolts.splice(i, 1);
          this.shot(j);
          break;
        }
      }
      if (gen !== this.gen || (!this.playing && !this.attractMode)) return;
    }

    // Falling number rain
    const fall = this.fallSpeed();
    for (let j = this.blocks.length - 1; j >= 0; j--) {
      const bl = this.blocks[j]!;
      bl.y += fall * dt;
      if (bl.y >= MS_FLOOR_Y - MS_BLOCK_H * 0.5) {
        this.blocks.splice(j, 1);
        this.landed(bl);
        if (gen !== this.gen || (!this.playing && !this.attractMode)) return;
      }
    }

    // Prime factor shards
    for (let j = this.shards.length - 1; j >= 0; j--) {
      const s = this.shards[j]!;
      s.y += MS_SHARD_FALL * dt;
      s.x = clamp(s.x + s.vx * dt, 8.0, 312.0);
      if (s.y >= MS_FLOOR_Y - 4.0) {
        this.shards.splice(j, 1);
        if (Math.abs(s.x - this.sieveX) <= MS_SIEVE_W * 0.5 + 4.0) {
          const gain = s.n * this.multiplier();
          this.score += gain;
          this.combo += 1;
          this.addPopup(s.x, MS_FLOOR_Y - 14.0, `+${gain}`, PAL_GOLD);
        }
      }
    }

    for (let j = this.popups.length - 1; j >= 0; j--) {
      const p = this.popups[j]!;
      p.life -= dt;
      p.y -= 18.0 * dt;
      if (p.life <= 0.0) this.popups.splice(j, 1);
    }
  }

  private shot(j: number): void {
    const bl = this.blocks[j]!;
    this.blocks.splice(j, 1);
    const n = bl.n;
    if (bl.prime) {
      this.combo = 0;
      this.lastEvent = `PRIME SHOT ${n}`;
      this.flash = 0.4;
      this.flashC = PAL_MAGENTA;
      this.addPopup(bl.x, bl.y, `${n} IS PRIME`, PAL_MAGENTA);
      this.resolved();
      this.loseLife();
      return;
    }
    const fs = primeFactorsSmall(n);
    this.lastEvent = `${n} = ${fs.join(" × ")}`;
    this.score += Math.trunc(n / 2) * this.multiplier();
    this.addPopup(bl.x, bl.y, this.lastEvent, PAL_ICE);
    for (let k = 0; k < fs.length && k < 5; k++) {
      this.shards.push({
        x: bl.x,
        y: bl.y,
        n: fs[k]!,
        vx: (k - (fs.length - 1) * 0.5) * 26.0,
      });
    }
    this.resolved();
  }

  private landed(bl: SieveBlock): void {
    const n = bl.n;
    const onSieve = Math.abs(bl.x - this.sieveX) <= (MS_SIEVE_W + bl.w) * 0.5;
    if (bl.prime) {
      let gain = n * (onSieve ? 2 : 1);
      if (bl.motzkin && onSieve) {
        gain += MOTZKIN_BONUS;
        this.flash = 0.5;
        this.flashC = PAL_GOLD;
      }
      gain *= this.multiplier();
      this.score += gain;
      this.combo += 1;
      this.lastEvent =
        bl.motzkin && onSieve
          ? `MOTZKIN ${n}`
          : onSieve
            ? `CAUGHT ${n}`
            : `BANKED ${n}`;
      this.addPopup(bl.x, MS_FLOOR_Y - 14.0, `+${gain}`, bl.motzkin ? PAL_GOLD : PAL_ICE);
      this.resolved();
      return;
    }
    this.combo = 0;
    this.lastEvent = onSieve ? `CRUSHED BY ${n}` : `LEAK ${n}`;
    this.flash = 0.4;
    this.flashC = PAL_MAGENTA;
    this.addPopup(bl.x, MS_FLOOR_Y - 14.0, `${n} LEAKS`, PAL_MAGENTA);
    this.resolved();
    this.loseLife();
  }

  private resolved(): void {
    this.sieved += 1;
    if (this.sieved >= MS_PER_LEVEL) {
      this.sieved = 0;
      this.level += 1;
    }
  }

  private addPopup(x: number, y: number, s: string, c: string): void {
    if (this.popups.length >= 8) this.popups.shift();
    this.popups.push({ x, y, s, c, life: 0.9 });
  }

  protected demoInput(): number {
    let target = -1.0;
    let lowest = -1.0;
    for (const bl of this.blocks) {
      if (!bl.prime && bl.y > lowest) {
        lowest = bl.y;
        target = bl.x;
      }
    }
    if (target < 0.0) {
      for (const s of this.shards) target = s.x;
    }
    if (target >= 0.0) {
      this.aiTarget = target + this.aiRng.randfRange(-3.0, 3.0);
    }
    let bits = 0;
    if (this.sieveX < this.aiTarget - 3.0) bits |= IN_RIGHT;
    else if (this.sieveX > this.aiTarget + 3.0) bits |= IN_LEFT;
    if (lowest >= 0.0 && Math.abs(this.sieveX - target) < 8.0 && Math.trunc(this.t * 10.0) % 3 === 0) {
      bits |= IN_FIRE;
    }
    return bits;
  }

  protected drawGame(ctx: CanvasRenderingContext2D): void {
    // Sieve background mesh columns
    ctx.strokeStyle = withAlpha(PAL_ICE, 0.06);
    ctx.lineWidth = 1;
    for (let i = 0; i < 9; i++) {
      const x = 32.0 * (i + 1) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, 18);
      ctx.lineTo(x, MS_FLOOR_Y);
      ctx.stroke();
    }
    drawGlowLine(ctx, 8, MS_FLOOR_Y + 2.0, 312, MS_FLOOR_Y + 2.0, PAL_ICE, 1.0, 0.65);
    drawCenteredText(ctx, MS_FLOOR_Y + 14.0, "QING", 7, PAL_DIM);

    // Number blocks
    for (const bl of this.blocks) {
      const c = bl.motzkin ? PAL_GOLD : bl.prime ? PAL_ICE : PAL_MAGENTA;
      const rx = Math.round(bl.x - bl.w * 0.5);
      const ry = Math.round(bl.y - MS_BLOCK_H * 0.5);
      ctx.fillStyle = withAlpha(c, 0.14);
      ctx.fillRect(rx, ry, bl.w, MS_BLOCK_H);
      ctx.strokeStyle = c;
      ctx.lineWidth = 1;
      ctx.strokeRect(rx + 0.5, ry + 0.5, bl.w - 1, MS_BLOCK_H - 1);
      drawCenteredText(ctx, ry + 10.5, String(bl.n), 10, PAL_INK, bl.motzkin, rx, bl.w);
    }

    // Factor shards
    ctx.font = "8px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "left";
    for (const s of this.shards) {
      drawDiamond(ctx, s.x, s.y, 4.5, withAlpha(PAL_GOLD, 0.85));
      ctx.fillStyle = PAL_GOLD;
      ctx.fillText(String(s.n), s.x + 6, s.y + 3);
    }

    // Bolts
    for (const b of this.bolts) {
      drawGlowLine(ctx, b.x, b.y, b.x, b.y + 9, PAL_ICE, 1.5);
    }

    // Sieve comb + central bolt cannon
    const sx = this.sieveX;
    drawGlowPoly(
      ctx,
      [
        { x: sx - MS_SIEVE_W * 0.5, y: MS_FLOOR_Y },
        { x: sx + MS_SIEVE_W * 0.5, y: MS_FLOOR_Y },
        { x: sx + 6.0, y: MS_FLOOR_Y - 7.0 },
        { x: sx - 6.0, y: MS_FLOOR_Y - 7.0 },
      ],
      PAL_ICE,
      1.1,
    );
    ctx.strokeStyle = PAL_ICE;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(sx, MS_FLOOR_Y - 7.0);
    ctx.lineTo(sx, MS_FLOOR_Y - 12.0);
    ctx.stroke();

    for (const p of this.popups) {
      drawCenteredText(
        ctx,
        p.y,
        p.s,
        8,
        withAlpha(p.c, clamp(p.life / 0.4, 0, 1)),
        true,
        p.x - 40,
        80,
      );
    }
    if (this.flash > 0.0 && !this.over) {
      ctx.fillStyle = withAlpha(this.flashC, this.flash * 0.25);
      ctx.fillRect(0, 0, ARCADE_W, ARCADE_H);
    }
  }

  protected drawExtraHud(ctx: CanvasRenderingContext2D): void {
    ctx.font = "8px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "left";
    ctx.fillStyle = PAL_ICE;
    ctx.fillText(`LEVEL ${this.level}`, 250, 26);
    if (this.multiplier() > 1) {
      ctx.font = "bold 9px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillStyle = PAL_GOLD;
      ctx.fillText(`x${this.multiplier()}`, 250, 38);
    }
  }
}

// =============================================================================
// 5. QING ORBIT (`dysnomia-game/scripts/arcade/qing_orbit.gd`)
// =============================================================================

export const QO_CENTER = { x: 160.0, y: 128.0 } as const;
export const QO_RINGS = [34.0, 56.0, 78.0, 100.0] as const;
const QO_HIT_PX = 8.0;
const QO_BASE_SPEED = 70.0;
const QO_DASH_T = 0.32;
const QO_DASH_RECHARGE = 2.4;
const QO_SAFE_T = 1.4;
const QO_RING_T = 0.18;
const QO_MAX_THINGS = 28;
const QO_LEVEL_S = 20.0;

export const QO_KIND_COIN = 0;
export const QO_KIND_RIFT = 1;
export const QO_KIND_LAU = 2;

export interface OrbitThing {
  ring: number;
  a: number;
  kind: 0 | 1 | 2;
  w: number;
}

export function orbitPointAt(ringR: number, a: number): { readonly x: number; readonly y: number } {
  return {
    x: QO_CENTER.x + Math.cos(a) * ringR,
    y: QO_CENTER.y - Math.sin(a) * ringR,
  };
}

export function orbitAngleTo(a: number, b: number): number {
  return wrapf(b - a, -Math.PI, Math.PI);
}

export class QingOrbitGame extends ArcadeGameBase {
  readonly id = "qing_orbit" as const;
  readonly title = "Qing Orbit";
  readonly blurb = "Ride the QING's rings for Ⓐ; dodge Void rifts. Fire: Hong dash.";

  ring = 1;
  ringFrom = 1;
  ringT = 1.0;
  angle = Math.PI * 0.5;
  throttle = 1.0;
  dash = 0.0;
  charge = 1.0;
  safe = 0.0;
  mult = 1;
  streak = 0;
  level = 1;
  things: OrbitThing[] = [];
  spawnT = 0.5;
  private flash = 0.0;
  private flashC = PAL_MAGENTA;
  private popups: ArcadeTextPopup[] = [];
  private trail: Array<{ x: number; y: number }> = [];
  private aiT = 0.0;
  private gen = 0;

  radius(): number {
    const e = this.ringT * this.ringT * (3.0 - 2.0 * this.ringT);
    return lerp(QO_RINGS[this.ringFrom]!, QO_RINGS[this.ring]!, e);
  }

  hitRing(): number {
    return this.ringT >= 0.5 ? this.ring : this.ringFrom;
  }

  speed(): number {
    return (
      QO_BASE_SPEED *
      (1.0 + (this.level - 1) * 0.14) *
      this.throttle *
      (this.dash > 0.0 ? 3.2 : 1.0)
    );
  }

  protected reset(): void {
    this.gen += 1;
    this.ring = 1;
    this.ringFrom = 1;
    this.ringT = 1.0;
    this.angle = Math.PI * 0.5;
    this.throttle = 1.0;
    this.dash = 0.0;
    this.charge = 1.0;
    this.safe = 0.0;
    this.mult = 1;
    this.streak = 0;
    this.level = 1;
    this.things = [];
    this.popups = [];
    this.trail = [];
    this.spawnT = 0.5;
    this.flash = 0.0;
    this.aiT = 0.0;
    for (let i = 0; i < 8; i++) this.spawn(true);
  }

  private spawn(opening: boolean = false): void {
    if (this.things.length >= QO_MAX_THINGS) return;
    const roll = this.rng.randiRange(0, 99);
    const riftShare = Math.min(30 + this.level * 6, 62);
    let kind: 0 | 1 | 2 = QO_KIND_COIN;
    if (roll < 3) kind = QO_KIND_LAU;
    else if (roll < 3 + riftShare) kind = QO_KIND_RIFT;
    const r = this.rng.randiRange(0, QO_RINGS.length - 1);
    const a = this.angle + this.rng.randfRange(Math.PI * 0.5, Math.PI * 0.95);
    if (opening && kind === QO_KIND_RIFT) kind = QO_KIND_COIN;
    let w = 0.0;
    if (kind === QO_KIND_RIFT) {
      w = -this.rng.randfRange(0.15, 0.35 + this.level * 0.05);
    } else if (kind === QO_KIND_COIN) {
      w = this.rng.randfRange(-0.1, 0.1);
    }
    this.things.push({ ring: r, a, kind, w });
    if (kind === QO_KIND_COIN && !opening && this.things.length < QO_MAX_THINGS - 2) {
      for (let k = 0; k < 2; k++) {
        this.things.push({ ring: r, a: a + (k + 1) * 0.16, kind: QO_KIND_COIN, w });
      }
    }
  }

  private changeRing(to: number): void {
    this.ringFrom = this.hitRing();
    this.ring = to;
    this.ringT = 0.0;
  }

  private addPopup(x: number, y: number, s: string, c: string): void {
    if (this.popups.length >= 6) this.popups.shift();
    this.popups.push({ x, y, s, c, life: 0.8 });
  }

  protected tick(dt: number): void {
    const gen = this.gen;
    this.level = 1 + Math.trunc(this.t / QO_LEVEL_S);
    this.flash = Math.max(0.0, this.flash - dt);
    this.safe = Math.max(0.0, this.safe - dt);

    if ((this.pressed & IN_LEFT) !== 0 && this.ring > 0) {
      this.changeRing(this.ring - 1);
    } else if ((this.pressed & IN_RIGHT) !== 0 && this.ring < QO_RINGS.length - 1) {
      this.changeRing(this.ring + 1);
    }
    this.ringT = Math.min(1.0, this.ringT + dt / QO_RING_T);

    let want = 1.0;
    if (this.held & IN_UP) want = 1.45;
    else if (this.held & IN_DOWN) want = 0.6;
    this.throttle = moveToward(this.throttle, want, dt * 2.5);

    if (this.dash > 0.0) {
      this.dash = Math.max(0.0, this.dash - dt);
    } else {
      this.charge = Math.min(1.0, this.charge + dt / QO_DASH_RECHARGE);
      if ((this.pressed & IN_FIRE) !== 0 && this.charge >= 1.0) {
        this.dash = QO_DASH_T;
        this.charge = 0.0;
      }
    }

    this.angle = wrapf(this.angle + (this.speed() / this.radius()) * dt, -Math.PI, Math.PI);
    const curPt = orbitPointAt(this.radius(), this.angle);
    this.trail.push({ x: curPt.x, y: curPt.y });
    if (this.trail.length > 10) this.trail.shift();

    this.spawnT -= dt;
    if (this.spawnT <= 0.0) {
      this.spawnT = Math.max(0.28, 0.9 - this.level * 0.07);
      this.spawn(false);
    }

    const me = this.hitRing();
    for (let i = this.things.length - 1; i >= 0; i--) {
      const th = this.things[i]!;
      th.a = wrapf(th.a + th.w * dt, -Math.PI, Math.PI);
      const rel = orbitAngleTo(this.angle, th.a);
      if (rel < -Math.PI * 0.75) {
        this.things.splice(i, 1);
        continue;
      }
      if (th.ring !== me) continue;
      if (Math.abs(rel) * QO_RINGS[me]! > QO_HIT_PX) continue;

      const hitPos = orbitPointAt(QO_RINGS[me]!, this.angle);
      if (th.kind === QO_KIND_COIN) {
        this.things.splice(i, 1);
        this.streak += 1;
        this.mult = Math.min(9, 1 + Math.trunc(this.streak / 5));
        this.score += 10 * this.mult;
        this.addPopup(hitPos.x, hitPos.y, `+${10 * this.mult}`, PAL_GOLD);
      } else if (th.kind === QO_KIND_LAU) {
        this.things.splice(i, 1);
        this.streak += 15;
        this.mult = Math.min(9, this.mult + 3);
        this.score += 100;
        this.flash = 0.35;
        this.flashC = PAL_GOLD;
        this.addPopup(hitPos.x, hitPos.y, "LAU +100", PAL_MAGENTA);
      } else if (th.kind === QO_KIND_RIFT) {
        if (this.dash > 0.0 || this.safe > 0.0) continue;
        this.things.splice(i, 1);
        this.streak = 0;
        this.mult = 1;
        this.safe = QO_SAFE_T;
        this.flash = 0.45;
        this.flashC = PAL_MAGENTA;
        this.addPopup(hitPos.x, hitPos.y, "RIFT", PAL_MAGENTA);
        this.loseLife();
        if (gen !== this.gen || (!this.playing && !this.attractMode)) return;
      }
    }

    for (let j = this.popups.length - 1; j >= 0; j--) {
      const p = this.popups[j]!;
      p.life -= dt;
      p.y -= 16.0 * dt;
      if (p.life <= 0.0) this.popups.splice(j, 1);
    }
  }

  protected demoInput(): number {
    let bits = 0;
    let danger = false;
    let bestRing = this.ring;
    let best = -1.0;
    for (const th of this.things) {
      const rel = orbitAngleTo(this.angle, th.a);
      if (rel < 0.0 || rel > 0.9) continue;
      if (th.kind === QO_KIND_RIFT && th.ring === this.ring && rel < 0.45) {
        danger = true;
      } else if (th.kind !== QO_KIND_RIFT && 1.0 - rel > best) {
        best = 1.0 - rel;
        bestRing = th.ring;
      }
    }
    this.aiT -= ARCADE_DT;
    if (this.ringT >= 1.0 && this.aiT <= 0.0) {
      if (danger) {
        bits |=
          (this.ring > 0 && this.aiRng.randf() < 0.5) || this.ring === QO_RINGS.length - 1
            ? IN_LEFT
            : IN_RIGHT;
        this.aiT = 0.2;
      } else if (bestRing < this.ring) {
        bits |= IN_LEFT;
        this.aiT = 0.25;
      } else if (bestRing > this.ring) {
        bits |= IN_RIGHT;
        this.aiT = 0.25;
      }
    }
    if (danger && this.charge >= 1.0 && this.aiRng.randf() < 0.05) {
      bits |= IN_FIRE;
    }
    return bits;
  }

  protected drawGame(ctx: CanvasRenderingContext2D): void {
    // Central QING core
    ctx.fillStyle = withAlpha(PAL_ICE, 0.12);
    ctx.beginPath();
    ctx.arc(QO_CENTER.x, QO_CENTER.y, 14.0, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = PAL_ICE;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(QO_CENTER.x, QO_CENTER.y, 14.0, 0, TAU);
    ctx.stroke();
    drawCenteredText(ctx, QO_CENTER.y + 3.0, "QING", 7, PAL_ICE, true, QO_CENTER.x - 20, 40);

    // 4 concentric orbit rings
    const activeRing = this.hitRing();
    for (let i = 0; i < QO_RINGS.length; i++) {
      ctx.strokeStyle = withAlpha(PAL_ICE, i === activeRing ? 0.3 : 0.12);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(QO_CENTER.x, QO_CENTER.y, QO_RINGS[i]!, 0, TAU);
      ctx.stroke();
    }

    // Orbit objects
    for (const th of this.things) {
      const p = orbitPointAt(QO_RINGS[th.ring]!, th.a);
      if (th.kind === QO_KIND_COIN) {
        ctx.fillStyle = PAL_GOLD;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 3.0, 0, TAU);
        ctx.fill();
      } else if (th.kind === QO_KIND_LAU) {
        drawDiamond(ctx, p.x, p.y, 5.0, PAL_MAGENTA);
      } else {
        ctx.fillStyle = withAlpha(PAL_MAGENTA, 0.25);
        ctx.beginPath();
        ctx.arc(p.x, p.y, 5.0, 0, TAU);
        ctx.fill();
        ctx.strokeStyle = PAL_MAGENTA;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 5.0, 0, TAU);
        ctx.moveTo(p.x - 3, p.y - 3);
        ctx.lineTo(p.x + 3, p.y + 3);
        ctx.moveTo(p.x - 3, p.y + 3);
        ctx.lineTo(p.x + 3, p.y - 3);
        ctx.stroke();
      }
    }

    // Orbit trail
    for (let k = 0; k < this.trail.length; k++) {
      const tp = this.trail[k]!;
      ctx.fillStyle = withAlpha(this.dash <= 0.0 ? PAL_ICE : PAL_GOLD, 0.06 * k);
      ctx.beginPath();
      ctx.arc(tp.x, tp.y, 1.0 + k * 0.15, 0, TAU);
      ctx.fill();
    }

    // Player LAU diamond
    const me = orbitPointAt(this.radius(), this.angle);
    if (this.safe <= 0.0 || Math.trunc(this.t * 12.0) % 2 === 0) {
      drawDiamond(ctx, me.x, me.y, 5.0, this.dash > 0.0 ? PAL_GOLD : PAL_ICE);
    }

    for (const p of this.popups) {
      drawCenteredText(
        ctx,
        p.y,
        p.s,
        8,
        withAlpha(p.c, clamp(p.life / 0.4, 0, 1)),
        true,
        p.x - 30,
        60,
      );
    }
    if (this.flash > 0.0 && !this.over) {
      ctx.fillStyle = withAlpha(this.flashC, this.flash * 0.22);
      ctx.fillRect(0, 0, ARCADE_W, ARCADE_H);
    }
  }

  protected drawExtraHud(ctx: CanvasRenderingContext2D): void {
    ctx.font = "8px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "left";
    ctx.fillStyle = PAL_ICE;
    ctx.fillText(`ORBIT ${this.level}`, 250, 26);
    if (this.mult > 1) {
      ctx.font = "bold 9px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillStyle = PAL_GOLD;
      ctx.fillText(`x${this.mult}`, 250, 38);
    }
    ctx.fillStyle = withAlpha(PAL_ICE, 0.18);
    ctx.fillRect(6, 18, 40, 3);
    ctx.fillStyle = this.charge >= 1.0 ? PAL_GOLD : PAL_ICE;
    ctx.fillRect(6, 18, 40 * clamp(this.charge, 0, 1), 3);
  }
}

// =============================================================================
// 6. YUE COURIER (`dysnomia-game/scripts/arcade/yue_courier.gd`)
// =============================================================================

const YC_CENTER = { x: 160.0, y: 130.0 } as const;
const YC_PAD_R = 86.0;
export const YC_PAD_HIT = 13.0;
const YC_SPEED = 112.0;
const YC_PLAYER_R = 5.0;
const YC_WISP_R = 5.0;
const YC_PULSE_R = 48.0;
const YC_PULSE_RECHARGE = 2.8;
const YC_STUN_T = 2.0;
const YC_SAFE_T = 1.5;
const YC_MAX_WISPS = 7;
export const YC_ARENA = { x: 10.0, y: 22.0, w: 300.0, h: 212.0 } as const;

export interface CourierWisp {
  x: number;
  y: number;
  vx: number;
  vy: number;
  stun: number;
}

export function courierPadPositions(): ReadonlyArray<{ readonly x: number; readonly y: number }> {
  const out: Array<{ readonly x: number; readonly y: number }> = [];
  for (let i = 0; i < 5; i++) {
    const a = -Math.PI * 0.5 + (TAU * i) / 5.0;
    out.push({
      x: YC_CENTER.x + Math.cos(a) * YC_PAD_R * 1.35,
      y: YC_CENTER.y + Math.sin(a) * YC_PAD_R,
    });
  }
  return out;
}

export function courierDeliveryScore(secondsLeft: number, chainN: number): number {
  return (100 + Math.trunc(secondsLeft) * 20) * Math.trunc(clamp(chainN, 1, 8));
}

export class YueCourierGame extends ArcadeGameBase {
  readonly id = "yue_courier" as const;
  readonly title = "YUE Courier";
  readonly blurb = "Carry YUE pad to pad before time runs out; dodge Void wisps. Fire: Hong pulse.";

  pads: ReadonlyArray<{ readonly x: number; readonly y: number }> = [];
  px = 160.0;
  py = 200.0;
  vx = 0.0;
  vy = 0.0;
  source = -1;
  dest = 0;
  carrying = false;
  clock = 0.0;
  clockFull = 1.0;
  chain = 0;
  delivered = 0;
  level = 1;
  wisps: CourierWisp[] = [];
  wispT = 2.0;
  charge = 1.0;
  pulseT = -1.0;
  safe = 0.0;
  private flash = 0.0;
  private flashC = PAL_MAGENTA;
  private popups: ArcadeTextPopup[] = [];
  private aiWobbleX = 0.0;
  private aiWobbleY = 0.0;
  private gen = 0;

  wispSpeed(): number {
    return Math.min(34.0 + (this.level - 1) * 7.0, 96.0);
  }

  wispCap(): number {
    return Math.min(1 + this.level, YC_MAX_WISPS);
  }

  goal(): { readonly x: number; readonly y: number } {
    return this.carrying ? this.pads[this.dest]! : this.pads[this.source]!;
  }

  protected reset(): void {
    this.gen += 1;
    this.pads = courierPadPositions();
    this.px = 160.0;
    this.py = 200.0;
    this.vx = 0.0;
    this.vy = 0.0;
    this.carrying = false;
    this.chain = 0;
    this.delivered = 0;
    this.level = 1;
    this.wisps = [];
    this.popups = [];
    this.wispT = 2.5;
    this.charge = 1.0;
    this.pulseT = -1.0;
    this.safe = 0.0;
    this.flash = 0.0;
    this.aiWobbleX = 0.0;
    this.aiWobbleY = 0.0;
    this.newParcel(-1);
  }

  private newParcel(avoid: number): void {
    this.source = this.rng.randiRange(0, this.pads.length - 1);
    if (this.source === avoid) {
      this.source = (this.source + 1 + this.rng.randiRange(0, this.pads.length - 2)) % this.pads.length;
    }
    this.dest = (this.source + 1 + this.rng.randiRange(0, this.pads.length - 2)) % this.pads.length;
    this.carrying = false;
    const srcPad = this.pads[this.source]!;
    const dstPad = this.pads[this.dest]!;
    const trip =
      (Math.hypot(srcPad.x - this.px, srcPad.y - this.py) +
        Math.hypot(dstPad.x - srcPad.x, dstPad.y - srcPad.y)) /
      YC_SPEED;
    this.clockFull = trip + Math.max(2.5, 6.0 - this.level * 0.4);
    this.clock = this.clockFull;
  }

  private addPopup(x: number, y: number, s: string, c: string): void {
    if (this.popups.length >= 6) this.popups.shift();
    this.popups.push({ x, y, s, c, life: 0.8 });
  }

  protected tick(dt: number): void {
    const gen = this.gen;
    this.flash = Math.max(0.0, this.flash - dt);
    this.safe = Math.max(0.0, this.safe - dt);

    let dx = 0.0;
    let dy = 0.0;
    if (this.held & IN_LEFT) dx -= 1.0;
    if (this.held & IN_RIGHT) dx += 1.0;
    if (this.held & IN_UP) dy -= 1.0;
    if (this.held & IN_DOWN) dy += 1.0;
    const dlen = Math.hypot(dx, dy);
    if (dlen > 0.0) {
      this.vx = (dx / dlen) * YC_SPEED;
      this.vy = (dy / dlen) * YC_SPEED;
    } else {
      this.vx = 0.0;
      this.vy = 0.0;
    }
    this.px = clamp(this.px + this.vx * dt, YC_ARENA.x, YC_ARENA.x + YC_ARENA.w);
    this.py = clamp(this.py + this.vy * dt, YC_ARENA.y, YC_ARENA.y + YC_ARENA.h);

    // Hong pulse
    if (this.pulseT >= 0.0) {
      this.pulseT += dt;
      if (this.pulseT > 0.45) this.pulseT = -1.0;
    }
    this.charge = Math.min(1.0, this.charge + dt / YC_PULSE_RECHARGE);
    if ((this.pressed & IN_FIRE) !== 0 && this.charge >= 1.0) {
      this.charge = 0.0;
      this.pulseT = 0.0;
      let stunned = 0;
      for (const w of this.wisps) {
        const wx = w.x - this.px;
        const wy = w.y - this.py;
        const wlen = Math.hypot(wx, wy);
        if (wlen <= YC_PULSE_R) {
          w.stun = YC_STUN_T;
          if (wlen > 0.01) {
            w.vx = (wx / wlen) * 160.0;
            w.vy = (wy / wlen) * 160.0;
          } else {
            w.vx = 0.0;
            w.vy = -160.0;
          }
          stunned += 1;
        }
      }
      if (stunned > 0) {
        this.score += 15 * stunned;
        this.addPopup(this.px, this.py - 12.0, `+${15 * stunned}`, PAL_ICE);
      }
    }

    // Parcel pickup / delivery / timeout
    this.clock -= dt;
    const srcPad = this.pads[this.source]!;
    const dstPad = this.pads[this.dest]!;
    if (!this.carrying && Math.hypot(this.px - srcPad.x, this.py - srcPad.y) <= YC_PAD_HIT) {
      this.carrying = true;
      this.score += 10;
      this.addPopup(srcPad.x, srcPad.y - 12.0, "YUE", PAL_GOLD);
    } else if (this.carrying && Math.hypot(this.px - dstPad.x, this.py - dstPad.y) <= YC_PAD_HIT) {
      this.chain += 1;
      this.delivered += 1;
      const gain = courierDeliveryScore(Math.max(0.0, this.clock), this.chain);
      this.score += gain;
      this.flash = 0.25;
      this.flashC = PAL_GOLD;
      this.addPopup(dstPad.x, dstPad.y - 12.0, `+${gain}`, PAL_GOLD);
      if (this.delivered % 4 === 0) this.level += 1;
      this.newParcel(this.dest);
    } else if (this.clock <= 0.0) {
      this.chain = 0;
      const latePad = this.carrying ? dstPad : srcPad;
      this.addPopup(latePad.x, latePad.y - 12.0, "LATE", PAL_MAGENTA);
      this.newParcel(-1);
    }

    // Wisps spawn and chase
    this.wispT -= dt;
    if (this.wispT <= 0.0) {
      this.wispT = Math.max(1.5, 4.5 - this.level * 0.35);
      if (this.wisps.length < this.wispCap()) {
        const a = this.rng.randf() * TAU;
        this.wisps.push({
          x: YC_CENTER.x + Math.cos(a) * 6.0,
          y: YC_CENTER.y + Math.sin(a) * 6.0,
          vx: 0.0,
          vy: 0.0,
          stun: 0.0,
        });
      }
    }

    const sp = this.wispSpeed();
    for (const w of this.wisps) {
      if (w.stun > 0.0) {
        w.stun -= dt;
        const damp = Math.max(0.0, 1.0 - dt * 3.0);
        w.vx *= damp;
        w.vy *= damp;
      } else {
        const toX = this.px - w.x;
        const toY = this.py - w.y;
        const toLen = Math.hypot(toX, toY);
        const wantX = toLen > 0.0 ? (toX / toLen) * sp : 0.0;
        const wantY = toLen > 0.0 ? (toY / toLen) * sp : 0.0;
        const k = Math.min(1.0, dt * 1.6);
        w.vx = lerp(w.vx, wantX, k);
        w.vy = lerp(w.vy, wantY, k);
      }
      w.x = clamp(w.x + w.vx * dt, YC_ARENA.x, YC_ARENA.x + YC_ARENA.w);
      w.y = clamp(w.y + w.vy * dt, YC_ARENA.y, YC_ARENA.y + YC_ARENA.h);
    }

    if (this.safe <= 0.0) {
      for (const w of this.wisps) {
        if (w.stun <= 0.0 && Math.hypot(w.x - this.px, w.y - this.py) <= YC_PLAYER_R + YC_WISP_R) {
          this.onHit();
          if (gen !== this.gen || (!this.playing && !this.attractMode)) return;
          break;
        }
      }
    }

    for (let j = this.popups.length - 1; j >= 0; j--) {
      const pp = this.popups[j]!;
      pp.life -= dt;
      pp.y -= 16.0 * dt;
      if (pp.life <= 0.0) this.popups.splice(j, 1);
    }
  }

  private onHit(): void {
    this.chain = 0;
    this.safe = YC_SAFE_T;
    this.flash = 0.45;
    this.flashC = PAL_MAGENTA;
    this.addPopup(this.px, this.py - 12.0, "WISPED", PAL_MAGENTA);
    for (const w of this.wisps) {
      const dx = w.x - this.px;
      const dy = w.y - this.py;
      const dist = Math.hypot(dx, dy);
      if (dist < 50.0) {
        w.stun = 1.0;
        if (dist > 0.01) {
          w.vx = (dx / dist) * 140.0;
          w.vy = (dy / dist) * 140.0;
        } else {
          w.vx = 0.0;
          w.vy = -140.0;
        }
      }
    }
    this.loseLife();
  }

  protected demoInput(): number {
    const g = this.goal();
    const toX = g.x - this.px;
    const toY = g.y - this.py;
    const toLen = Math.hypot(toX, toY);
    let near = 1e9;
    let awayX = 0.0;
    let awayY = 0.0;
    for (const w of this.wisps) {
      const dx = this.px - w.x;
      const dy = this.py - w.y;
      const d = Math.hypot(dx, dy);
      if (w.stun <= 0.0 && d < near) {
        near = d;
        awayX = dx;
        awayY = dy;
      }
    }
    if (Math.trunc(this.t * 2.0) % 3 === 0) {
      this.aiWobbleX = this.aiRng.randfRange(-0.4, 0.4);
      this.aiWobbleY = this.aiRng.randfRange(-0.4, 0.4);
    }
    let steerX = (toLen > 0 ? toX / toLen : 0) + this.aiWobbleX;
    let steerY = (toLen > 0 ? toY / toLen : 0) + this.aiWobbleY;
    if (near < 40.0 && near > 0.001) {
      steerX += (awayX / near) * 1.4;
      steerY += (awayY / near) * 1.4;
    }
    let bits = 0;
    if (steerX < -0.3) bits |= IN_LEFT;
    else if (steerX > 0.3) bits |= IN_RIGHT;
    if (steerY < -0.3) bits |= IN_UP;
    else if (steerY > 0.3) bits |= IN_DOWN;
    if (near < 30.0 && this.charge >= 1.0) bits |= IN_FIRE;
    return bits;
  }

  protected drawGame(ctx: CanvasRenderingContext2D): void {
    // Arena frame
    ctx.strokeStyle = withAlpha(PAL_ICE, 0.12);
    ctx.lineWidth = 1;
    ctx.strokeRect(YC_ARENA.x + 0.5, YC_ARENA.y + 0.5, YC_ARENA.w - 1, YC_ARENA.h - 1);

    // Central Void rift spirals
    for (let k = 0; k < 3; k++) {
      const a0 = this.t * (1.5 + k);
      ctx.strokeStyle = withAlpha(PAL_MAGENTA, 0.5 - k * 0.12);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(YC_CENTER.x, YC_CENTER.y, 7.0 + k * 4.0, a0, a0 + Math.PI * 1.3);
      ctx.stroke();
    }

    // 5 QING pads
    for (let i = 0; i < this.pads.length; i++) {
      const p = this.pads[i]!;
      const c = i === this.dest && this.carrying ? PAL_GOLD : PAL_ICE;
      ctx.fillStyle = withAlpha(c, 0.1);
      ctx.beginPath();
      ctx.arc(p.x, p.y, YC_PAD_HIT, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = withAlpha(c, 0.72);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(p.x, p.y, YC_PAD_HIT, 0, TAU);
      ctx.stroke();
      drawCenteredText(ctx, p.y + 3, `Q${i + 1}`, 7, withAlpha(c, 0.7), false, p.x - 10, 20);
    }

    // Parcel waiting on source pad + faint route guide
    if (!this.carrying && this.source >= 0) {
      const sp = this.pads[this.source]!;
      const dp = this.pads[this.dest]!;
      drawDiamond(ctx, sp.x, sp.y - 2, 5.0, PAL_GOLD);
      ctx.strokeStyle = withAlpha(PAL_GOLD, 0.18);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(sp.x, sp.y);
      ctx.lineTo(dp.x, dp.y);
      ctx.stroke();
    }

    // Countdown clock arc around current goal pad
    const g = this.goal();
    const left = clamp(this.clock / Math.max(0.01, this.clockFull), 0, 1);
    ctx.strokeStyle = withAlpha(left < 0.3 ? PAL_MAGENTA : PAL_GOLD, 0.85);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(g.x, g.y, YC_PAD_HIT + 4.0, -Math.PI * 0.5, -Math.PI * 0.5 + TAU * left);
    ctx.stroke();

    // Wisps
    for (const w of this.wisps) {
      ctx.fillStyle = withAlpha(PAL_MAGENTA, 0.16);
      ctx.beginPath();
      ctx.arc(w.x, w.y, YC_WISP_R + 2.0, 0, TAU);
      ctx.fill();
      ctx.fillStyle = withAlpha(w.stun > 0.0 ? PAL_DIM : PAL_MAGENTA, 0.85);
      ctx.beginPath();
      ctx.arc(w.x, w.y, YC_WISP_R, 0, TAU);
      ctx.fill();
    }

    // Hong pulse wave
    if (this.pulseT >= 0.0) {
      ctx.strokeStyle = withAlpha(PAL_ICE, clamp(1.0 - this.pulseT / 0.45, 0, 1));
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(this.px, this.py, YC_PULSE_R * clamp(this.pulseT / 0.25, 0, 1), 0, TAU);
      ctx.stroke();
    }

    // Player courier + carried parcel diamond
    if (this.safe <= 0.0 || Math.trunc(this.t * 12.0) % 2 === 0) {
      drawDiamond(ctx, this.px, this.py, YC_PLAYER_R + 1.0, PAL_ICE);
      if (this.carrying) {
        drawDiamond(ctx, this.px, this.py - 9.0, 3.5, PAL_GOLD);
      }
    }

    for (const pp of this.popups) {
      drawCenteredText(
        ctx,
        pp.y,
        pp.s,
        8,
        withAlpha(pp.c, clamp(pp.life / 0.4, 0, 1)),
        true,
        pp.x - 30,
        60,
      );
    }
    if (this.flash > 0.0 && !this.over) {
      ctx.fillStyle = withAlpha(this.flashC, this.flash * 0.22);
      ctx.fillRect(0, 0, ARCADE_W, ARCADE_H);
    }
  }

  protected drawExtraHud(ctx: CanvasRenderingContext2D): void {
    ctx.font = "8px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "left";
    ctx.fillStyle = PAL_ICE;
    ctx.fillText(`LEVEL ${this.level}`, 232, 26);
    if (this.chain > 1) {
      ctx.fillStyle = PAL_GOLD;
      ctx.fillText(`CHAIN x${Math.min(this.chain, 8)}`, 232, 38);
    }
    ctx.fillStyle = withAlpha(PAL_ICE, 0.18);
    ctx.fillRect(6, 18, 40, 3);
    ctx.fillStyle = this.charge >= 1.0 ? PAL_GOLD : PAL_ICE;
    ctx.fillRect(6, 18, 40 * clamp(this.charge, 0, 1), 3);
  }
}

// --- Factory & Deterministic DailyReplay (`daily_replay.gd`) -----------------

export function createPlayableArcadeGame(gameId: PlayableArcadeGameId): ArcadeGameBase {
  switch (gameId) {
    case "void_lanes":
      return new VoidLanesGame();
    case "bar_raiser":
      return new BarRaiserGame();
    case "entropy_drift":
      return new EntropyDriftGame();
    case "motzkin_sieve":
      return new MotzkinSieveGame();
    case "qing_orbit":
      return new QingOrbitGame();
    case "yue_courier":
      return new YueCourierGame();
  }
}

export type DailyReplayResult =
  | { readonly ok: true; readonly score: number; readonly steps: number }
  | { readonly ok: false; readonly error: string };

/**
 * Exact deterministic input-log verifier matching `DailyReplay.replay()`
 * (`daily_replay.gd:92`). Refuses unknown games, malformed logs, or logs that
 * continue past the game's own game-over.
 */
export function replayDailyLog(
  gameId: string,
  seed: number,
  logText: string,
): DailyReplayResult {
  if (!isPlayableArcadeGame(gameId)) {
    return { ok: false, error: `unsupported local replay game '${gameId}'` };
  }
  const dec = decodeInputLog(logText);
  if (!dec.ok) {
    return { ok: false, error: dec.error };
  }
  const g = createPlayableArcadeGame(gameId);
  g.scriptedInput = dec.start;
  g.start(seed);
  const steps = dec.steps;
  for (let i = 0; i < steps.length; i++) {
    if (!g.playing) {
      return {
        ok: false,
        error: `the input log runs on after the game ended (step ${i} of ${steps.length})`,
      };
    }
    g.scriptedInput = steps[i]!;
    g.step(ARCADE_DT);
  }
  if (g.playing) {
    g.endGame();
  }
  return { ok: true, score: g.score, steps: steps.length };
}
