import { describe, expect, it } from "vitest";
import {
  POOL_H,
  POOL_MAX_TICKS,
  POOL_R,
  POOL_W,
  PoolSim,
  isqrt,
  sha256HexLower,
} from "@/games/poolSim";
import { EightBall } from "@/games/eightBall";
import { Duel21 } from "@/games/duel21";
import {
  CARD_MARGIN_S,
  IDLE_CLAIM_MS,
  NetMatch,
  allocateDebts,
  anchorOf,
  stakeToWei,
  wagerCode,
  wagerDebt,
  wagerIOwe,
  wagerPayRefusal,
  wagerShort,
  wagerText,
  type ChainBlockStamp,
  type MatchMoveEntry,
} from "@/games/netMatch";
import {
  DAILY_ATTEMPTS,
  DAILY_GAMES,
  DAILY_GRACE_S,
  DailyBlockSearch,
  acceptDay,
  cleanDailyBoard,
  dailyBoardId,
  dailySeedText,
  dailyTitleOf,
  dayOf,
  dayStart,
  decodeInputLog,
  encodeInputLog,
  gameForDay,
  isDailyBoard,
  leftText,
  nextDay,
  practiceSeed,
  prevDay,
  rankOfWallet,
  secondsLeftInDay,
  seedFromHash,
  sortDailyRows,
  streakAfter,
  validDay,
} from "@/games/daily";
import {
  ARCADE_DT,
  IN_DOWN,
  IN_FIRE,
  IN_LEFT,
  IN_RIGHT,
  IN_UP,
  createPlayableArcadeGame,
  replayDailyLog,
} from "@/games/arcadeMini";
import { NetClient } from "@/net/client";
import { cleanStake } from "@/net/proto";

const A = "0x1111111111111111111111111111111111111111";
const B = "0x2222222222222222222222222222222222222222";
const C = "0x3333333333333333333333333333333333333333";
const ROOM = "0xd127839b83cbf537c29b7d268c135f745a0da2e8";
const HASH1 = "0x1111111111111111111111111111111111111111111111111111111111111111";
const HASH2 = "0x2222222222222222222222222222222222222222222222222222222222222222";
const DAILY_HASH = "0x8d1f00000000000000000000000000000000000000000000000000000000beef";
const T0 = 1_795_737_600; // 2026-11-27T00:00:00Z

function makeRecord(game: string, stake: string, log: MatchMoveEntry[]) {
  return {
    id: "n1a2b3c4",
    game,
    players: [A, B],
    names: ["Alice", "Bob"],
    stake,
    room: ROOM,
    door: "arcade",
    created: 1_700_000_000_000,
    log,
  };
}

function makeMove(
  seq: number,
  by: number,
  op: string,
  a: number[] = [],
  tOffsetMs: number = 0,
): MatchMoveEntry {
  return {
    seq,
    by,
    op,
    a,
    t: 1_700_000_000_000 + (tOffsetMs > 0 ? tOffsetMs : seq * 1000),
  };
}

function fakeBlock(unixS: number): ChainBlockStamp {
  return {
    hash: `0x${sha256HexLower(String(unixS))}`,
    number: unixS - 1_700_000_000 + 900,
  };
}

describe("PoolSim & EightBall deterministic integer physics", () => {
  it("computes exact floor integer square roots", () => {
    for (const n of [0n, 1n, 2n, 3n, 4n, 15n, 16n, 17n, 999999n, 1000000n, 6_451_600_000_000n]) {
      const r = isqrt(n);
      expect(r * r <= n).toBe(true);
      expect((r + 1n) * (r + 1n) > n).toBe(true);
    }
  });

  it("racks and breaks deterministically with identical digests", () => {
    const a = new PoolSim();
    const b = new PoolSim();
    expect(a.digest()).toBe(b.digest());
    for (let i = 0; i < 16; i++) {
      expect(a.px[i]! > POOL_R && a.px[i]! < POOL_W - POOL_R).toBe(true);
    }
    const ra = a.shoot(1000, 7, 1000);
    const rb = b.shoot(1000, 7, 1000);
    expect(a.digest()).toBe(b.digest());
    expect(ra.firstContact).toBe(1);
    expect(ra.pocketed).toEqual(rb.pocketed);
    expect(ra.ticks).toBeLessThan(POOL_MAX_TICKS);
    for (let i = 0; i < 16; i++) {
      if (a.onTable(i)) {
        expect(a.px[i]! >= POOL_R - 1n && a.px[i]! <= POOL_W - POOL_R + 1n).toBe(true);
        expect(a.py[i]! >= POOL_R - 1n && a.py[i]! <= POOL_H - POOL_R + 1n).toBe(true);
      }
    }
  });

  it("pots an aligned object ball cleanly into a corner pocket", () => {
    const s = new PoolSim();
    for (let i = 1; i < 16; i++) s.down[i] = 1;
    s.down[3] = 0;
    s.px[3] = POOL_W - 200_000n;
    s.py[3] = POOL_H / 2n;
    const dx = POOL_W - s.px[3]!;
    const dy = POOL_H - s.py[3]!;
    const d = isqrt(dx * dx + dy * dy);
    s.px[0] = s.px[3]! - (dx * (2n * POOL_R + 300_000n)) / d;
    s.py[0] = s.py[3]! - (dy * (2n * POOL_R + 300_000n)) / d;
    const r = s.shoot(dx, dy, 600);
    expect(r.firstContact).toBe(3);
    expect(r.pocketed).toContain(3);
  });

  it("enforces EightBall turns, fouls, and early-eight loss vs clean-eight win", () => {
    const g = new EightBall();
    expect(g.shot(1, 1000, 0, 500).ok).toBe(false);
    const miss = g.shot(0, 0, 1000, 300);
    expect(miss.ok).toBe(true);
    expect(miss.foul).toBe(true);
    expect(g.turn).toBe(1);

    // Pocketing 8 early loses
    const h = new EightBall();
    for (let i = 1; i < 16; i++) h.sim.down[i] = 1;
    h.sim.down[8] = 0;
    h.sim.px[8] = POOL_W - 200_000n;
    h.sim.py[8] = POOL_H / 2n;
    h.groups = ["solids", "stripes"];
    h.sim.down[2] = 0;
    h.sim.px[2] = 400_000n;
    h.sim.py[2] = 300_000n;
    const dx = POOL_W - h.sim.px[8]!;
    const dy = POOL_H - h.sim.py[8]!;
    const d = isqrt(dx * dx + dy * dy);
    h.sim.px[0] = h.sim.px[8]! - (dx * (2n * POOL_R + 300_000n)) / d;
    h.sim.py[0] = h.sim.py[8]! - (dy * (2n * POOL_R + 300_000n)) / d;
    const early = h.shot(0, Number(dx), Number(dy), 600);
    expect(early.pocketed).toContain(8);
    expect(h.winner).toBe(1);

    // Pocketing 8 cleanly after group cleared wins
    const w = new EightBall();
    for (let i = 1; i < 16; i++) w.sim.down[i] = 1;
    w.sim.down[8] = 0;
    w.sim.px[8] = POOL_W - 200_000n;
    w.sim.py[8] = POOL_H / 2n;
    w.groups = ["solids", "stripes"];
    w.sim.px[0] = w.sim.px[8]! - (dx * (2n * POOL_R + 300_000n)) / d;
    w.sim.py[0] = w.sim.py[8]! - (dy * (2n * POOL_R + 300_000n)) / d;
    const clean = w.shot(0, Number(dx), Number(dy), 600);
    expect(clean.pocketed).toContain(8);
    expect(w.winner).toBe(0);
    expect(clean.result).toBe("won");
  });
});

describe("Duel21 deterministic SHA-256 block-hash cards", () => {
  it("computes soft/hard Ace totals and deals deterministically from block hashes", () => {
    expect(Duel21.total([0, 12])).toBe(21); // A + K
    expect(Duel21.total([0, 0, 8])).toBe(21); // A + A + 9
    expect(Duel21.total([9, 10, 1])).toBe(22); // 10 + J + 2

    const a = new Duel21();
    const b = new Duel21();
    a.deal(HASH1);
    b.deal(HASH1);
    expect(a.hands).toEqual(b.hands);
    expect(a.hands[0]).toHaveLength(2);
    expect(a.deck).toHaveLength(48);
    const seen = new Set([...a.hands[0], ...a.hands[1]]);
    expect(seen.size).toBe(4);

    const c = new Duel21();
    c.deal(HASH2);
    expect(c.hands).not.toEqual(a.hands);
    expect(a.hit(1, HASH2).ok).toBe(false);
    expect(a.stand(0).ok).toBe(true);
    expect(a.turn).toBe(1);
    expect(a.stand(1).ok).toBe(true);
    expect(a.over()).toBe(true);
  });
});

describe("NetMatch cross-client replay, digest parity & honour-bound Wager security", () => {
  it("replays a Pool log identically across machines and matches EightBall directly", () => {
    const log = [
      makeMove(1, 0, "sit"),
      makeMove(2, 1, "sit"),
      makeMove(3, 0, "shot", [10000, 120, 1000]),
      makeMove(4, 1, "shot", [-7000, 7000, 600]),
      makeMove(5, 0, "shot", [9000, -3000, 800]),
    ];
    const a = NetMatch.replay(makeRecord("pool", "", log), fakeBlock);
    const b = NetMatch.replay(makeRecord("pool", "", log), fakeBlock);
    expect(a.digest()).toBe(b.digest());
    expect(a.digest()).toHaveLength(32);
    expect(a.m.status).toBe("playing");
    expect(a.m.seated).toEqual([true, true]);
    expect(a.m.lastShot?.tx.startsWith("net:n1a2b3c4:")).toBe(true);

    const g = new EightBall();
    for (const e of log) {
      if (e.op === "shot" && e.a) {
        g.shot(g.turn, e.a[0]!, e.a[1]!, e.a[2]!);
      }
    }
    expect(Array.from(g.sim.snapshot())).toEqual(
      Array.from((a.m.game as EightBall).sim.snapshot()),
    );
  });

  it("ignores out-of-turn moves, unknown ops, and invalid player indices", () => {
    const nm = new NetMatch(makeRecord("pool", "", []));
    expect(nm.apply(makeMove(1, 1, "shot", [10000, 0, 500])).ok).toBe(false);
    expect((nm.m.game as EightBall).shots).toBe(0);
    expect(nm.apply(makeMove(2, 0, "shot", [10000, 0, 500])).ok).toBe(true);
    expect(nm.apply(makeMove(3, 0, "hit")).ok).toBe(false);
    expect(nm.apply(makeMove(4, 5, "concede")).ok).toBe(false);
  });

  it("handles idle claim and concede rules accurately", () => {
    const nm = new NetMatch(makeRecord("pool", "", []));
    expect(nm.apply(makeMove(1, 0, "shot", [10000, 0, 500])).ok).toBe(true);
    const waiting = (1 - (nm.m.game as EightBall).turn) as 0 | 1;
    const onTurn = (1 - waiting) as 0 | 1;
    expect(nm.apply(makeMove(2, waiting, "claim", [], 3000)).ok).toBe(false);
    expect(nm.apply(makeMove(3, onTurn, "claim", [], 1000 + IDLE_CLAIM_MS + 5000)).ok).toBe(false);
    expect(nm.apply(makeMove(4, waiting, "claim", [], 1000 + IDLE_CLAIM_MS + 5000)).ok).toBe(true);
    expect(nm.m.status).toBe("over");
    expect(nm.m.winner).toBe(nm.m.players[waiting]);

    const c = new NetMatch(makeRecord("cards", "", []));
    expect(c.deal(fakeBlock(c.needsBlock()))).toBe(true);
    expect(c.apply(makeMove(1, 1, "concede")).ok).toBe(true);
    expect(c.m.winner).toBe(A);
    expect(c.winnerIndex()).toBe(0);
    expect(c.apply(makeMove(2, 0, "concede")).ok).toBe(false);
  });

  it("requires both players to confirm a proposed stake or drops it on refusal", () => {
    const nm = new NetMatch(makeRecord("pool", "5", []));
    expect(nm.m.status).toBe("confirm");
    expect(wagerCode(nm.m)).toBe("proposed");
    expect(nm.apply(makeMove(1, 0, "shot", [10000, 0, 500])).ok).toBe(false);
    expect(nm.apply(makeMove(2, 0, "stake_ok")).ok).toBe(true);
    expect(nm.m.status).toBe("confirm");
    expect(nm.apply(makeMove(3, 1, "stake_ok")).ok).toBe(true);
    expect(nm.m.status).toBe("playing");
    expect(nm.m.stakeState).toBe("agreed");
    expect(nm.m.stake).toBe(5_000_000_000_000_000_000n);
    expect(wagerCode(nm.m)).toBe("agreed");

    const dropped = NetMatch.replay(makeRecord("pool", "5", [makeMove(1, 1, "stake_no")]), fakeBlock);
    expect(dropped.m.status).toBe("playing");
    expect(wagerCode(dropped.m)).toBe("dropped");
    expect(dropped.m.stake).toBe(0n);
  });

  it("deals and hits Duel21 cards from post-move block timestamps", () => {
    const log = [
      makeMove(1, 0, "stake_ok"),
      makeMove(2, 1, "stake_ok", [], 4000),
      makeMove(3, 0, "hit", [], 9000),
      makeMove(4, 0, "stand", [], 12000),
      makeMove(5, 1, "hit", [], 15000),
      makeMove(6, 1, "hit", [], 21000),
    ];
    const asked: number[] = [];
    const nm = NetMatch.replay(makeRecord("cards", "2", log), (s) => {
      asked.push(s);
      return fakeBlock(s);
    });
    const base = 1_700_000_000;
    expect(asked).toContain(base + 4 + CARD_MARGIN_S);
    expect(asked).toContain(base + 9 + CARD_MARGIN_S);
    expect(nm.m.dealBlock).toBe(fakeBlock(base + 4 + CARD_MARGIN_S).number);

    const ref = new Duel21();
    ref.deal(fakeBlock(base + 6).hash);
    ref.hit(0, fakeBlock(base + 11).hash);
    if (!ref.over()) ref.stand(0);
    expect((nm.m.game as Duel21).hands[0]).toEqual(ref.hands[0]);

    const nm2 = NetMatch.replay(makeRecord("cards", "2", log), fakeBlock);
    expect(nm.digest()).toBe(nm2.digest());

    // Waiting for deal & malformed block hash check
    const w = new NetMatch(makeRecord("cards", "", []));
    expect(w.needsBlock()).toBe(anchorOf(1_700_000_000_000));
    expect(w.apply(makeMove(1, 0, "stand")).ok).toBe(false);
    expect(w.deal({ hash: "0x12", number: 5 })).toBe(false);
    expect(w.deal(fakeBlock(w.needsBlock()))).toBe(true);
    expect(w.needsBlock()).toBe(-1);
    expect(w.hashAnchor(makeMove(2, 1, "hit"))).toBe(-1);
    expect(w.hashAnchor(makeMove(2, 0, "hit"))).toBeGreaterThan(0);
    expect(w.apply(makeMove(3, 0, "hit"), {}).ok).toBe(false);
  });

  it("prevents a dishonest server from forging a debt and allocates transfers accurately", () => {
    expect(cleanStake(" 5 Ⓐ")).toBe("5");
    expect(cleanStake("007.50")).toBe("7.5");
    expect(cleanStake("12345678")).toBe("!");

    const nm = NetMatch.replay(
      makeRecord("pool", "3", [
        makeMove(1, 0, "stake_ok"),
        makeMove(2, 1, "stake_ok"),
        makeMove(3, 1, "concede"),
      ]),
      fakeBlock,
    );
    expect(nm.m.loser).toBe(B);
    expect(wagerPayRefusal(nm.m, B, "3")).toBe("");
    expect(wagerPayRefusal(nm.m, B, "")).toContain("no record");
    expect(wagerPayRefusal(nm.m, B, "2")).not.toBe("");
    expect(wagerPayRefusal(nm.m, A, "3")).toContain("not the one that lost");
    expect(wagerPayRefusal({ ...nm.m, winner: C }, B, "3")).not.toBe("");
    expect(wagerPayRefusal({ ...nm.m, stake: stakeToWei("3000") }, B, "3")).not.toBe("");

    const huge = new NetMatch(makeRecord("pool", "99999999999", []));
    expect(huge.m.stakeState).toBe("none");
    expect(huge.m.stake).toBe(0n);

    const junk = new NetMatch({
      id: "x",
      game: "pool",
      players: ["0xnot", `${B}z`],
      names: ["[url=x]a[/url]\u202e", "b"],
      stake: "1e9",
      room: ROOM,
      created: 1,
      log: [],
    });
    expect(junk.m.players).toEqual(["", ""]);
    expect(junk.m.names[0]).not.toContain("\u202e");

    // Wager states + allocateDebts
    expect(wagerCode(nm.m)).toBe("owed");
    nm.m.endBlock = 100;
    const debt = wagerDebt(nm.m)!;
    expect(debt.loser).toBe(B);
    nm.m.paid = false;
    expect(wagerIOwe(nm.m, B)).toBe(true);
    expect(wagerIOwe(nm.m, A)).toBe(false);
    expect(wagerText(nm.m, B).startsWith("⚠ unpaid: you owe")).toBe(true);
    expect(wagerShort(nm.m, B)).toContain("yours to pay");

    const pre = allocateDebts([debt], [{ block: 99, value: 3_000_000_000_000_000_000n }]);
    expect(pre[0]!.paid).toBe(false);
    const split = allocateDebts(
      [debt],
      [
        { block: 120, value: 1_000_000_000_000_000_000n },
        { block: 130, value: 2_000_000_000_000_000_000n },
      ],
    );
    expect(split[0]!.paid).toBe(true);
    expect(split[0]!.paidBlock).toBe(130);

    nm.m.disputed = true;
    expect(wagerCode(nm.m)).toBe("disputed");
    expect(wagerDebt(nm.m)).toBeNull();
  });
});

describe("DailyChallenge, NetDaily & Deterministic Arcade Replay", () => {
  it("computes exact UTC day boundaries, rotation, streaks & block-hash seeds", () => {
    expect(dayOf(T0)).toBe("2026-11-27");
    expect(dayOf(T0 - 1)).toBe("2026-11-26");
    expect(dayStart("2026-11-27")).toBe(T0);
    expect(prevDay("2026-03-01")).toBe("2026-02-28");
    expect(nextDay("2026-12-31")).toBe("2027-01-01");
    expect(secondsLeftInDay(T0)).toBe(86_400);
    expect(secondsLeftInDay(T0 + 86_399)).toBe(1);
    expect(leftText(T0 + 86_400 - 3600 * 5 - 60 * 12)).toBe("5 h 12 min left");
    expect(validDay("2026-02-31")).toBe(false);
    expect(validDay("2026-1-27")).toBe(false);
    expect(acceptDay("2026-11-26", T0 + 30)).toBe("2026-11-26");
    expect(acceptDay("2026-11-26", T0 + DAILY_GRACE_S + 1)).toBe("");
    expect(acceptDay("2026-11-28", T0 + 30)).toBe("");
    expect(dailyBoardId("2026-11-27")).toBe("daily:2026-11-27");
    expect(isDailyBoard("daily:2026-11-27")).toBe(true);
    expect(isDailyBoard("daily:soon")).toBe(false);

    const seen = new Set<string>();
    let d = "2026-11-27";
    let prev = "";
    for (let i = 0; i < 12; i++) {
      const g = gameForDay(d);
      expect(DAILY_GAMES).toContain(g);
      expect(g).not.toBe(prev);
      seen.add(g);
      prev = g;
      d = nextDay(d);
    }
    expect(seen.size).toBe(DAILY_GAMES.length);
    expect(dailyTitleOf("void_lanes")).toBe("Void Lanes");

    const s = seedFromHash("2026-11-27", DAILY_HASH);
    expect(s).toBeGreaterThan(0);
    expect(seedFromHash("2026-11-27", DAILY_HASH.toUpperCase().replace("0X", "0x"))).toBe(s);
    expect(seedFromHash("2026-11-28", DAILY_HASH)).not.toBe(s);
    expect(seedFromHash("2026-11-27", "")).toBe(-1);
    expect(seedFromHash("2026-11-27", "0x1234")).toBe(-1);
    expect(practiceSeed("2026-11-27", 1)).not.toBe(s);
    expect(practiceSeed("2026-11-27", 1)).not.toBe(practiceSeed("2026-11-27", 2));

    expect(streakAfter("", 0, "2026-11-27")).toEqual(["2026-11-27", 1]);
    expect(streakAfter("2026-11-26", 4, "2026-11-27")).toEqual(["2026-11-27", 5]);
    expect(streakAfter("2026-11-27", 5, "2026-11-27")).toEqual(["2026-11-27", 5]);
    expect(streakAfter("2026-11-20", 9, "2026-11-27")).toEqual(["2026-11-27", 1]);

    expect(dailySeedText({ state: "failed", day: "2026-11-27" })).toContain("—");
    expect(dailySeedText({ state: "checking", day: "2026-11-27" })).toContain("checking…");
    expect(
      dailySeedText({ state: "ok", day: "2026-11-27", block: 28_150_000, hash: DAILY_HASH }),
    ).toContain("28,150,000");
  });

  it("finds the exact first block >= 00:00 UTC across slow patches and gaps", () => {
    const ts = (n: number) => {
      let t = 1_795_000_000 + n * 10;
      if (n > 70_000) t += (n - 70_000) * 3;
      if (n > 74_000) t += 900;
      return t;
    };
    for (const target of [ts(500) + 1, ts(70_500), ts(74_000) + 300, ts(74_001), ts(79_990) - 5]) {
      const s = new DailyBlockSearch(target, 80_000, ts(80_000));
      while (!s.done) {
        const n = s.next();
        if (n < 0) break;
        s.feed(n, ts(n));
      }
      expect(s.done).toBe(true);
      expect(s.found).toBeGreaterThan(0);
      expect(ts(s.found)).toBeGreaterThanOrEqual(target);
      expect(ts(s.found - 1)).toBeLessThan(target);
      expect(s.reads).toBeLessThanOrEqual(40);
    }

    const early = new DailyBlockSearch(ts(80_000) + 5, 80_000, ts(80_000));
    expect(early.done).toBe(true);
    expect(early.found).toBe(-1);
  });

  it("round-trips RLE+varint input logs and rejects malformed or oversized payloads", () => {
    const steps = new Uint8Array(5000);
    for (let i = 0; i < 5000; i++) {
      steps[i] = Math.trunc(i / 7) % 3 === 0 ? IN_FIRE : i % 400 < 200 ? IN_LEFT : 0;
    }
    const encoded = encodeInputLog(IN_FIRE, steps);
    expect(encoded.startsWith("v1:16:")).toBe(true);
    expect(encoded.length).toBeLessThan(5000);
    const dec = decodeInputLog(encoded);
    expect(dec.ok).toBe(true);
    if (dec.ok) {
      expect(dec.start).toBe(IN_FIRE);
      expect(dec.steps).toEqual(steps);
    }

    const empty = decodeInputLog("v1:0:");
    expect(empty.ok && empty.steps.length === 0).toBe(true);

    for (const bad of ["", "v2:0:AAAA", "v1:99:", "v1:0:!!!!", "v1:0:QAE=", "v1:0:AQA=", "v1:0:AYA="]) {
      expect(decodeInputLog(bad).ok).toBe(false);
    }
    // Over MAX_STEPS rejected before allocation
    expect(decodeInputLog("v1:0:AP//fw==").ok).toBe(false);
  });

  it("cleans untrusted S_DAILY_BOARD responses and feature-gates C_DAILY_* calls", async () => {
    const cleaned = cleanDailyBoard({
      ok: true,
      day: "2026-11-27",
      game: "void_lanes",
      rows: [
        { wallet: B, score: 10, at: 5 },
        { wallet: "nope", score: 99 },
        { wallet: A, score: 70, check: "x".repeat(400), at: 10 },
        { wallet: C, score: -4 },
      ],
      seed: { state: "ok", block: 12, hash: DAILY_HASH },
      me: { rank: "1", used: 99 },
      yesterday: { day: "2026-11-26", game: "evil", winner: { wallet: C, score: 5 } },
    });
    expect(cleaned.rows).toHaveLength(2);
    expect(cleaned.rows[0]!.wallet).toBe(A);
    expect(cleaned.rows[0]!.check.length).toBeLessThanOrEqual(140);
    expect(cleaned.me.used).toBe(DAILY_ATTEMPTS);
    expect(cleaned.yesterday.game).toBe("");
    expect(cleaned.yesterday.winner?.wallet).toBe(C);

    const sorted = sortDailyRows([
      { wallet: A, score: 50, verified: true, check: "", attempt: 1, at: 10 },
      { wallet: B, score: 90, verified: true, check: "", attempt: 1, at: 20 },
      { wallet: C, score: 90, verified: true, check: "", attempt: 1, at: 15 },
    ]);
    expect(sorted.map((r) => r.wallet)).toEqual([C, B, A]);
    expect(rankOfWallet(sorted, B)).toBe(2);

    // Feature-gate check: offline client (no "daily" feature) returns honest "—"
    const client = new NetClient();
    expect(client.hasDaily()).toBe(false);
    expect(await client.dailyBoard("2026-11-27", 10)).toEqual({ ok: false, error: "—" });
    expect(await client.dailyStart("2026-11-27")).toEqual({ ok: false, error: "—" });
    expect(await client.dailySubmit("2026-11-27", 1, 100, "v1:0:")).toEqual({
      ok: false,
      error: "—",
    });
  });

  it("deterministically replays Void Lanes, Bar Raiser, and Entropy Drift input logs and refuses forgeries", () => {
    const seed = seedFromHash("2026-11-27", DAILY_HASH);
    const busyPattern = (i: number): number => {
      let bits = 0;
      const phase = Math.trunc(i / 31) % 4;
      if (phase === 0) bits |= IN_LEFT | IN_UP;
      else if (phase === 1) bits |= IN_RIGHT;
      else if (phase === 2) bits |= IN_DOWN | IN_RIGHT;
      else bits |= IN_LEFT;
      if (i % 23 < 9) bits |= IN_FIRE;
      return bits;
    };

    const recordRun = (
      gameId: "void_lanes" | "bar_raiser" | "entropy_drift",
      stepsMax: number,
      pattern: (i: number) => number,
    ) => {
      const g = createPlayableArcadeGame(gameId);
      g.recording = true;
      g.scriptedInput = 0;
      g.start(seed);
      let i = 0;
      while (g.playing && i < stepsMax) {
        g.scriptedInput = pattern(i);
        g.step(ARCADE_DT);
        i += 1;
      }
      const quitEarly = g.playing;
      if (quitEarly) g.endGame();
      return {
        score: g.score,
        log: encodeInputLog(g.recStart, g.recSteps),
        quitEarly,
      };
    };

    for (const gid of ["void_lanes", "bar_raiser", "entropy_drift"] as const) {
      const run = recordRun(gid, 60 * 35, busyPattern);
      const rep = replayDailyLog(gid, seed, run.log);
      expect(rep.ok).toBe(true);
      if (rep.ok) {
        expect(rep.score).toBe(run.score);
      }
    }

    // Bar Raiser stalls out deterministically when idle; appending extra steps past game-over is refused
    const lost = recordRun("bar_raiser", 60 * 30, () => 0);
    expect(lost.quitEarly).toBe(false);
    const exact = replayDailyLog("bar_raiser", seed, lost.log);
    expect(exact.ok).toBe(true);
    if (exact.ok) expect(exact.score).toBe(lost.score);

    const dec = decodeInputLog(lost.log);
    expect(dec.ok).toBe(true);
    if (dec.ok) {
      const extended = new Uint8Array(dec.steps.length + 4);
      extended.set(dec.steps);
      const forged = replayDailyLog("bar_raiser", seed, encodeInputLog(dec.start, extended));
      expect(forged.ok).toBe(false);
      if (!forged.ok) expect(forged.error).toContain("after the game ended");
    }

    expect(replayDailyLog("cart_sweep", seed, lost.log).ok).toBe(false);
    expect(replayDailyLog("bar_raiser", seed, "garbage").ok).toBe(false);
  });
});
