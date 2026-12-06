import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import {
  encodeAffectionAlpha,
  encodeAffectionBeta,
  encodeAffectionGenerate,
  encodeAffectionPi,
  encodeAffectionRho,
  encodeAffectionUpsilon,
  encodeErc20Approve,
  encodeErc20Transfer,
} from "@/core/chain/actions";
import { AFFECTION_ADDRESS } from "@/core/chain/addresses";
import { FACTS } from "@/core/chain/facts";
import { DEFAULT_POLICY, classify, freshCounters, policyCheck } from "@/core/chain/policy";
import { Duel21 } from "@/games/duel21";
import { NetMatch, type ChainBlockStamp, type MatchMoveEntry } from "@/games/netMatch";
import { sha256HexLower } from "@/games/poolSim";
import {
  BUMP_STUMBLE,
  bumpDirFromYaw,
  bumpYawFromDir,
} from "@/net/bump";
import { NetInterp } from "@/net/interp";
import {
  CODEC_ADPCM,
  F_FLYING,
  F_ON_FLOOR,
  NetProto,
  VOICE_FRAME,
  VOICE_RATE,
} from "@/net/proto";
import {
  ADPCM_FRAME_BYTES,
  decodeAdpcm,
  encodeAdpcm,
} from "@/net/voiceCodec";
import { LocalPlayerSim } from "@/sim/localPlayer";
import { PeerRegistry } from "@/sim/peerRegistry";
import { computeThumbstickVector } from "@/ui/TouchControlsOverlay";
import { FLAT_INTERIOR_GROUND } from "@/world/interiors";
import { LauNameResolver } from "@/world/lauNames";

const PLAYER_A = "0x1111111111111111111111111111111111111111";
const PLAYER_B = "0x2222222222222222222222222222222222222222";
const ROOM = "0xd127839b83cbf537c29b7d268c135f745a0da2e8";

function fakeBlock(unixS: number): ChainBlockStamp {
  return {
    hash: `0x${sha256HexLower(`block:${unixS}`)}`,
    number: 28_218_000 + (unixS % 10_000),
  };
}

describe("AFFECTION bar-tap & ERC-20 selectors in contract-facts.json", () => {
  it("classifies all 6 Sunny's Pub bar taps + transfer/approve as verified standard perimeter calls", () => {
    const counters = freshCounters(new Date("2026-12-04T12:00:00Z"));
    const cases: ReadonlyArray<{ readonly data: `0x${string}`; readonly sig: string }> = [
      { data: encodeAffectionPi(), sig: "Pi()" },
      { data: encodeAffectionRho(), sig: "Rho()" },
      { data: encodeAffectionGenerate(), sig: "Generate()" },
      { data: encodeAffectionAlpha(777), sig: "Alpha(uint64)" },
      { data: encodeAffectionBeta(42), sig: "Beta(uint64)" },
      { data: encodeAffectionUpsilon(9, true), sig: "Upsilon(uint64,bool)" },
      {
        data: encodeErc20Transfer(PLAYER_B as Address, 1_000_000_000_000_000_000n),
        sig: "transfer(address,uint256)",
      },
      {
        data: encodeErc20Approve(PLAYER_B as Address, 1_000_000_000_000_000_000n),
        sig: "approve(address,uint256)",
      },
    ];

    for (const item of cases) {
      const cls = classify({
        to: AFFECTION_ADDRESS,
        data: item.data,
        value: 0n,
        facts: FACTS,
      });
      expect(cls.tier).toBe("perimeter");
      expect(cls.contract).toBe("AFFECTION");
      expect(cls.functionSig).toBe(item.sig);
      expect(cls.risk).toBe("standard");

      const verdict = policyCheck(
        { to: AFFECTION_ADDRESS, data: item.data, value: 0n, facts: FACTS },
        DEFAULT_POLICY,
        counters,
      );
      expect(verdict.allowed).toBe(true);
      expect(verdict.requiresExtraAck).toBe(false);
    }
  });
});

describe("Touch Controls Overlay analog thumbstick math", () => {
  it("applies deadzone, radius clamp, and unit-circle analog scaling cleanly", () => {
    expect(computeThumbstickVector(0, 0, 42, 0.14)).toEqual({
      screenDx: 0,
      screenDy: 0,
      knobX: 0,
      knobY: 0,
      magnitude: 0,
    });

    // Inside deadzone produces zero movement while keeping subtle knob feedback
    const dead = computeThumbstickVector(3, 2, 42, 0.14);
    expect(dead.magnitude).toBe(0);
    expect(dead.screenDx).toBe(0);
    expect(dead.screenDy).toBe(0);

    // Beyond maxRadius clamps knob and yields unit vector magnitude = 1
    const diag = computeThumbstickVector(100, -100, 42, 0.14);
    expect(Math.hypot(diag.knobX, diag.knobY)).toBeCloseTo(42, 4);
    expect(diag.magnitude).toBeCloseTo(1, 5);
    expect(Math.hypot(diag.screenDx, diag.screenDy)).toBeCloseTo(1, 5);
    expect(diag.screenDx).toBeGreaterThan(0);
    expect(diag.screenDy).toBeLessThan(0);
  });
});

describe("Two-Client Binary NetProto Relay Smoke Test (Web <-> Godot Parity)", () => {
  it("runs two-client 8-Ball Pool & Twenty-One matches over binary NetProto frames to identical 32-char C_RESULT digests", () => {
    const baseCreated = 1_733_300_000_000;
    const poolMoves: MatchMoveEntry[] = [];

    const relayMove = (seq: number, by: number, op: string, a: number[] = []) => {
      const cFrame = NetProto.jsonMsg(NetProto.C_MOVE, { id: "pool_relay_1", op, a });
      expect(cFrame[0]).toBe(NetProto.C_MOVE);
      const decoded = NetProto.jsonBody(cFrame)!;
      const sFrame = NetProto.jsonMsg(NetProto.S_MOVE, {
        id: "pool_relay_1",
        seq,
        by,
        op: decoded["op"],
        a: decoded["a"],
        t: baseCreated + seq * 1000,
      });
      expect(sFrame[0]).toBe(NetProto.S_MOVE);
      const srv = NetProto.jsonBody(sFrame)!;
      poolMoves.push({
        seq: Number(srv["seq"]),
        by: Number(srv["by"]),
        op: String(srv["op"]),
        a: Array.isArray(srv["a"]) ? (srv["a"] as number[]) : [],
        t: Number(srv["t"]),
      });
    };

    relayMove(0, 0, "sit");
    relayMove(1, 1, "sit");
    relayMove(2, 0, "shot", [1000, 7, 1000]);
    relayMove(3, 1, "concede");

    const rec = {
      id: "pool_relay_1",
      game: "pool",
      players: [PLAYER_A, PLAYER_B] as const,
      names: ["Alice", "Bob"] as const,
      stake: "",
      room: ROOM,
      door: "arcade",
      created: baseCreated,
      status: "playing",
      log: poolMoves,
    };

    const clientA = NetMatch.replay(rec, fakeBlock);
    const clientB = NetMatch.replay(rec, fakeBlock);
    expect(clientA.over()).toBe(true);
    expect(clientB.over()).toBe(true);

    // Pack binary C_RESULT frames from both clients and assert bit-exact server agreement!
    const cResA = NetProto.jsonMsg(NetProto.C_RESULT, {
      id: rec.id,
      winner: clientA.winnerIndex(),
      digest: clientA.digest(),
    });
    const cResB = NetProto.jsonMsg(NetProto.C_RESULT, {
      id: rec.id,
      winner: clientB.winnerIndex(),
      digest: clientB.digest(),
    });
    expect(cResA[0]).toBe(NetProto.C_RESULT);
    expect(cResB[0]).toBe(NetProto.C_RESULT);
    const bodyA = NetProto.jsonBody(cResA)!;
    const bodyB = NetProto.jsonBody(cResB)!;
    expect(bodyA["digest"]).toBe(bodyB["digest"]);
    expect(String(bodyA["digest"]).length).toBe(32);
    expect(bodyA["winner"]).toBe(0); // PLAYER_A wins after PLAYER_B concedes
    expect(bodyA["winner"]).toBe(bodyB["winner"]);

    // 2. Two-client staked Twenty-One (Duel21) match driven by a shared PulseChain block hash
    const d21Moves: MatchMoveEntry[] = [
      { seq: 1, by: 0, op: "stake_ok", t: baseCreated + 1_000 },
      { seq: 2, by: 1, op: "stake_ok", t: baseCreated + 2_000 },
      { seq: 3, by: 0, op: "stand", t: baseCreated + 4_000 },
      { seq: 4, by: 1, op: "stand", t: baseCreated + 6_000 },
    ];
    const d21Rec = {
      id: "d21_relay_1",
      game: "cards",
      players: [PLAYER_A, PLAYER_B] as const,
      names: ["Alice", "Bob"] as const,
      stake: "2",
      room: ROOM,
      door: "arcade",
      created: baseCreated,
      status: "playing",
      log: d21Moves,
    };
    const mA = NetMatch.replay(d21Rec, fakeBlock);
    const mB = NetMatch.replay(d21Rec, fakeBlock);
    expect(mA.over()).toBe(true);
    expect((mA.m.game as Duel21).hands[0]).toEqual((mB.m.game as Duel21).hands[0]);
    expect((mA.m.game as Duel21).hands[1]).toEqual((mB.m.game as Duel21).hands[1]);
    expect(mA.digest()).toBe(mB.digest());
    expect(mA.digest().length).toBe(32);
  });

  it("relays binary F_FLYING states, C_BUMP knockback, and 163 B ADPCM C_VOICE between two clients", () => {
    const resolver = new LauNameResolver();
    const peerRegB = new PeerRegistry(resolver);
    const interp = new NetInterp();
    peerRegB.upsertPeer({
      id: 7,
      wallet: PLAYER_A,
      name: "SpoofedName",
      head: "fox",
      body: "slim",
      acc: [],
      guest: false,
      interp,
    });

    // Client A flies at altitude +12.5 m above floor and sends binary C_STATE -> S_STATES
    const cState = NetProto.stateMsg(1000, { x: 4.5, y: 12.5, z: -3.0 }, 0.75, F_FLYING, 2);
    expect(cState[0]).toBe(NetProto.C_STATE);
    expect(cState.length).toBe(19);
    const sStates = NetProto.statesMsg([[7, cState.subarray(1)]]);
    expect(sStates[0]).toBe(NetProto.S_STATES);
    const serverEntries = NetProto.unpackStates(sStates);
    expect(serverEntries.length).toBe(1);
    const st = serverEntries[0]!;
    interp.push(st.t, st.pos, st.yaw, st.flags, st.anim, 1000);
    const sampled = peerRegB.sampleAll(1200, 0.016);
    expect(sampled.length).toBe(1);
    expect(sampled[0]!.flying).toBe(true);
    expect(sampled[0]!.y).toBeCloseTo(12.5, 1);
    // Security invariant (AGENTS.md §3.3): never trust S_PEER.name
    expect(sampled[0]!.tagText).not.toContain("SpoofedName");

    // Client A sends binary C_BUMP pushing North (-Z) -> S_BUMP relay -> Client B applies bounded stumble
    const pushYaw = bumpYawFromDir(0, -1);
    const cBump = NetProto.bumpMsg(8, pushYaw, BUMP_STUMBLE);
    expect(cBump[0]).toBe(NetProto.C_BUMP);
    const unpackedBump = NetProto.unpackBump(cBump)!;
    const sBump = NetProto.bumpRelay(7, unpackedBump.target, unpackedBump.q, unpackedBump.level);
    expect(sBump[0]).toBe(NetProto.S_BUMP);
    const relayedBump = NetProto.unpackBumpRelay(sBump)!;
    const dir = bumpDirFromYaw(relayedBump.dir);
    expect(dir.x).toBeCloseTo(0, 2);
    expect(dir.z).toBeCloseTo(-1, 2);

    const simB = new LocalPlayerSim();
    simB.spawnAt(0, 0, FLAT_INTERIOR_GROUND);
    const applied = simB.applyBumpStagger(dir.x, dir.z, relayedBump.level, 5_000);
    expect(applied).toBe(true);
    let stepB = simB.step(
      0.1,
      { moveDirX: 0, moveDirZ: 0, sprint: false, crouch: false, jumpPressed: false },
      FLAT_INTERIOR_GROUND,
      [],
      10,
    );
    for (let k = 0; k < 3; k++) {
      stepB = simB.step(
        0.1,
        { moveDirX: 0, moveDirZ: 0, sprint: false, crouch: false, jumpPressed: false },
        FLAT_INTERIOR_GROUND,
        [],
        10,
      );
    }
    expect(stepB.z).toBeLessThan(-0.3);
    expect((stepB.flags & F_ON_FLOOR) !== 0).toBe(true);

    // Client A encodes 20 ms 440 Hz tone -> 163 B IMA-ADPCM -> binary C_VOICE -> S_VOICE -> Client B decodes
    const pcm = new Float32Array(VOICE_FRAME);
    for (let i = 0; i < pcm.length; i++) {
      pcm[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / VOICE_RATE);
    }
    const adpcm = encodeAdpcm(pcm);
    expect(adpcm.length).toBe(ADPCM_FRAME_BYTES);
    const cVoice = NetProto.voiceMsg(1, CODEC_ADPCM, adpcm);
    expect(cVoice.length).toBe(167);
    const sVoice = NetProto.voiceRelay(7, cVoice)!;
    expect(sVoice[0]).toBe(NetProto.S_VOICE);
    const unpackedVoice = NetProto.unpackVoice(sVoice)!;
    expect(unpackedVoice.id).toBe(7);
    expect(unpackedVoice.codec).toBe(CODEC_ADPCM);
    const decodedPcm = decodeAdpcm(unpackedVoice.data);
    expect(decodedPcm.length).toBe(VOICE_FRAME);

    let sigPow = 0;
    let errPow = 0;
    for (let i = 16; i < decodedPcm.length; i++) {
      sigPow += pcm[i]! * pcm[i]!;
      const e = pcm[i]! - decodedPcm[i]!;
      errPow += e * e;
    }
    const snrDb = 10 * Math.log10(sigPow / Math.max(errPow, 1e-12));
    expect(snrDb).toBeGreaterThan(20);

    peerRegB.markPeerVoiceActive(7, 1250);
    const talking = peerRegB.sampleAll(1300, 0.016);
    expect(talking[0]!.speaking).toBe(true);
  });
});
