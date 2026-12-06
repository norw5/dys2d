import { describe, expect, it } from "vitest";
import {
  ARCADE_DT,
  IN_DOWN,
  IN_FIRE,
  IN_LEFT,
  IN_RIGHT,
  IN_UP,
  MOTZKIN_BONUS,
  MOTZKIN_PRIMES,
  MotzkinSieveGame,
  QO_CENTER,
  QO_KIND_COIN,
  QO_KIND_RIFT,
  QO_RINGS,
  QingOrbitGame,
  YC_ARENA,
  YC_PAD_HIT,
  YueCourierGame,
  courierDeliveryScore,
  courierPadPositions,
  createPlayableArcadeGame,
  isPrimeSmall,
  motzkinNumbers,
  orbitAngleTo,
  orbitPointAt,
  primeFactorsSmall,
  replayDailyLog,
  sieveMultiplierOf,
} from "@/games/arcadeMini";
import {
  DAILY_GAMES,
  PLAYABLE_ARCADE_GAMES,
  encodeInputLog,
  isPlayableArcadeGame,
  seedFromHash,
} from "@/games/daily";

const TAU = Math.PI * 2;
const DAILY_HASH = "0x8d1f00000000000000000000000000000000000000000000000000000000beef";

describe("Motzkin Sieve (`motzkin_sieve.gd` exact parity)", () => {
  it("matches Godot number theory helpers (primes, factors, Motzkin sequence, multiplier)", () => {
    const primes: number[] = [];
    for (let n = 0; n < 60; n++) {
      if (isPrimeSmall(n)) primes.push(n);
    }
    expect(primes).toEqual([2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53, 59]);
    expect(isPrimeSmall(15511)).toBe(true);
    expect(isPrimeSmall(127)).toBe(true);
    expect(isPrimeSmall(323)).toBe(false);
    expect(isPrimeSmall(1)).toBe(false);

    expect(primeFactorsSmall(91)).toEqual([7, 13]);
    expect(primeFactorsSmall(12)).toEqual([2, 2, 3]);
    expect(primeFactorsSmall(97)).toEqual([97]);
    expect(primeFactorsSmall(1024)).toEqual([2, 2, 2, 2, 2, 2, 2, 2, 2, 2]);

    expect(motzkinNumbers(12)).toEqual([1, 1, 2, 4, 9, 21, 51, 127, 323, 835, 2188, 5798]);
    const mp: number[] = [];
    for (const m of motzkinNumbers(16)) {
      if (isPrimeSmall(m) && !mp.includes(m)) mp.push(m);
    }
    expect(mp).toEqual([...MOTZKIN_PRIMES]);

    expect(sieveMultiplierOf(0)).toBe(1);
    expect(sieveMultiplierOf(4)).toBe(2);
    expect(sieveMultiplierOf(400)).toBe(9);
  });

  it("shatters composites into prime factor shards and penalizes shooting primes", () => {
    const g = new MotzkinSieveGame();
    g.start(11);
    g.scriptedInput = 0;
    g.blocks = [{ x: 160.0, y: 150.0, n: 91, prime: false, motzkin: false, w: 26.0 }];
    g.spawnT = 99.0;
    g.sieveX = 160.0;
    g.scriptedInput = IN_FIRE;
    for (let i = 0; i < 20; i++) {
      g.step(ARCADE_DT);
      g.scriptedInput = 0;
    }
    expect(g.blocks.length).toBe(0);
    expect(g.shards.map((s) => s.n).sort((a, b) => a - b)).toEqual([7, 13]);
    expect(g.lastEvent).toBe("91 = 7 × 13");
    expect(g.lives).toBe(3);
    expect(g.score).toBeGreaterThan(0);

    // Shooting a prime costs a life and emits zero shards
    const p = new MotzkinSieveGame();
    p.start(11);
    p.blocks = [{ x: 160.0, y: 150.0, n: 89, prime: true, motzkin: false, w: 26.0 }];
    p.spawnT = 99.0;
    p.scriptedInput = IN_FIRE;
    for (let i = 0; i < 20; i++) {
      p.step(ARCADE_DT);
      p.scriptedInput = 0;
    }
    expect(p.lives).toBe(2);
    expect(p.shards.length).toBe(0);
  });

  it("enforces floor banking, Motzkin prime bonus, and composite leaks", () => {
    const g = new MotzkinSieveGame();
    g.start(11);
    g.scriptedInput = 0;
    g.spawnT = 99.0;
    g.sieveX = 40.0;
    g.blocks = [{ x: 260.0, y: 214.0, n: 37, prime: true, motzkin: false, w: 26.0 }];
    for (let i = 0; i < 30; i++) g.step(ARCADE_DT);
    expect(g.score).toBe(37);
    expect(g.lastEvent).toBe("BANKED 37");

    g.blocks = [{ x: 40.0, y: 214.0, n: 127, prime: true, motzkin: true, w: 33.0 }];
    for (let i = 0; i < 30; i++) g.step(ARCADE_DT);
    expect(g.score).toBe(37 + (127 * 2 + MOTZKIN_BONUS) * 1);

    g.blocks = [{ x: 260.0, y: 214.0, n: 51, prime: false, motzkin: false, w: 26.0 }];
    for (let i = 0; i < 30; i++) g.step(ARCADE_DT);
    expect(g.lives).toBe(2);
    expect(g.combo).toBe(0);
  });
});

describe("Qing Orbit (`qing_orbit.gd` exact parity)", () => {
  it("matches counter-clockwise ring geometry and shortest wrapped angle", () => {
    const p = orbitPointAt(50.0, 0.0);
    expect(p.x).toBeCloseTo(QO_CENTER.x + 50.0, 3);
    expect(orbitPointAt(50.0, Math.PI * 0.5).y).toBeCloseTo(QO_CENTER.y - 50.0, 3);
    expect(orbitAngleTo(3.0, -3.0)).toBeCloseTo(TAU - 6.0, 4);
    expect(orbitAngleTo(-3.0, 3.0)).toBeCloseTo(-(TAU - 6.0), 4);
  });

  it("handles ring shifts, coin pickups, rift collisions, and untouchable Hong dashes", () => {
    const g = new QingOrbitGame();
    g.start(11);
    g.things = [];
    g.spawnT = 99.0;
    expect(g.ring).toBe(1);

    g.scriptedInput = IN_RIGHT;
    g.step(ARCADE_DT);
    g.scriptedInput = 0;
    for (let i = 0; i < 20; i++) g.step(ARCADE_DT);
    expect(g.ring).toBe(2);
    expect(g.hitRing()).toBe(2);
    expect(g.radius()).toBeCloseTo(QO_RINGS[2], 2);

    // Coin pickup
    g.things = [{ ring: 2, a: g.angle + 0.05, kind: QO_KIND_COIN, w: 0.0 }];
    for (let i = 0; i < 30; i++) g.step(ARCADE_DT);
    expect(g.score).toBe(10);
    expect(g.streak).toBe(1);

    // Rift collision drops life & multiplier and grants brief invulnerability
    g.mult = 4;
    g.things = [{ ring: 2, a: g.angle + 0.05, kind: QO_KIND_RIFT, w: 0.0 }];
    for (let i = 0; i < 30; i++) g.step(ARCADE_DT);
    expect(g.lives).toBe(2);
    expect(g.mult).toBe(1);
    expect(g.safe).toBeGreaterThan(0);

    // Dash passes cleanly through rifts and spends charge
    const d = new QingOrbitGame();
    d.start(11);
    d.things = [];
    d.spawnT = 99.0;
    d.scriptedInput = IN_FIRE;
    d.step(ARCADE_DT);
    d.scriptedInput = 0;
    expect(d.dash).toBeGreaterThan(0);
    expect(d.charge).toBe(0);
    d.things = [{ ring: d.ring, a: d.angle + 0.06, kind: QO_KIND_RIFT, w: 0.0 }];
    for (let i = 0; i < 8; i++) d.step(ARCADE_DT);
    expect(d.lives).toBe(3);
  });
});

describe("YUE Courier (`yue_courier.gd` exact parity)", () => {
  it("places 5 well-spaced pads inside the arena and scores deliveries with ×8 chain cap", () => {
    const pads = courierPadPositions();
    expect(pads.length).toBe(5);
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i]!;
      expect(p.x >= YC_ARENA.x && p.x <= YC_ARENA.x + YC_ARENA.w).toBe(true);
      expect(p.y >= YC_ARENA.y && p.y <= YC_ARENA.y + YC_ARENA.h).toBe(true);
      for (let j = i + 1; j < pads.length; j++) {
        const q = pads[j]!;
        expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeGreaterThan(YC_PAD_HIT * 4.0);
      }
    }
    expect(courierDeliveryScore(3.7, 1)).toBe(160);
    expect(courierDeliveryScore(0.0, 3)).toBe(300);
    expect(courierDeliveryScore(5.0, 20)).toBe(1600);
  });

  it("handles parcel pickup, delivery, Hong pulse wisp stun, and wisp hit", () => {
    const g = new YueCourierGame();
    g.start(11);
    g.scriptedInput = 0;
    g.wispT = 99.0;
    const src = g.source;
    const dst = g.dest;
    expect(src).not.toBe(dst);

    g.px = g.pads[src]!.x;
    g.py = g.pads[src]!.y;
    g.step(ARCADE_DT);
    expect(g.carrying).toBe(true);
    expect(g.score).toBe(10);

    const before = g.clock;
    g.px = g.pads[dst]!.x;
    g.py = g.pads[dst]!.y;
    g.step(ARCADE_DT);
    expect(g.delivered).toBe(1);
    expect(g.chain).toBe(1);
    expect(g.score).toBe(10 + courierDeliveryScore(before - ARCADE_DT, 1));
    expect(g.carrying).toBe(false);
    expect(g.source).not.toBe(dst);

    // Hong pulse stuns near wisp (+15) but leaves far wisp untouched
    const w = new YueCourierGame();
    w.start(11);
    w.wispT = 99.0;
    w.px = 160;
    w.py = 200;
    w.wisps = [
      { x: 180, y: 200, vx: 0, vy: 0, stun: 0 },
      { x: 160, y: 60, vx: 0, vy: 0, stun: 0 },
    ];
    w.scriptedInput = IN_FIRE;
    w.step(ARCADE_DT);
    expect(w.wisps[0]!.stun).toBeGreaterThan(0);
    expect(w.wisps[1]!.stun).toBe(0);
    expect(w.score).toBe(15);
    expect(w.charge).toBeLessThan(1);

    // Unstunned wisp touch costs a life and resets chain
    w.chain = 3;
    w.wisps = [{ x: w.px + 3, y: w.py, vx: 0, vy: 0, stun: 0 }];
    w.scriptedInput = 0;
    w.step(ARCADE_DT);
    expect(w.lives).toBe(2);
    expect(w.chain).toBe(0);
  });
});

describe("Full 6-Day Daily Challenge Rotation & Deterministic Replay", () => {
  it("makes all 6 UTC Daily Challenge games playable and deterministically replayable", () => {
    expect(PLAYABLE_ARCADE_GAMES.length).toBe(6);
    for (const gid of DAILY_GAMES) {
      expect(isPlayableArcadeGame(gid)).toBe(true);
    }

    const seed = seedFromHash("2026-12-04", DAILY_HASH);
    expect(seed).toBeGreaterThan(0);

    for (const gid of DAILY_GAMES) {
      const a = createPlayableArcadeGame(gid);
      const b = createPlayableArcadeGame(gid);
      a.recording = true;
      a.scriptedInput = 0;
      b.scriptedInput = 0;
      a.start(seed);
      b.start(seed);

      for (let i = 0; i < 600 && a.playing; i++) {
        const mask =
          (i % 45 < 15 ? IN_LEFT : i % 45 < 30 ? IN_RIGHT : IN_UP) |
          (i % 23 === 0 ? IN_FIRE : 0) |
          (i % 60 === 0 ? IN_DOWN : 0);
        a.scriptedInput = mask;
        b.scriptedInput = mask;
        a.step(ARCADE_DT);
        b.step(ARCADE_DT);
      }

      expect(a.score).toBe(b.score);
      expect(a.lives).toBe(b.lives);

      const log = encodeInputLog(a.recStart, a.recSteps);
      const rep = replayDailyLog(gid, seed, log);
      expect(rep.ok).toBe(true);
      if (rep.ok) {
        expect(rep.score).toBe(a.score);
        expect(rep.steps).toBe(a.recSteps.length);
      }
    }
  });
});
