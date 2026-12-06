import { describe, expect, it } from "vitest";
import {
  BUMP_NONE,
  BUMP_NUDGE,
  BUMP_STAGGER_MAX_S,
  BUMP_STUMBLE,
  bumpDirFromYaw,
  bumpReaction,
  bumpYawFromDir,
  detectPeerBumpContact,
  effectiveSpeed,
  staggerSeconds,
} from "@/net/bump";
import {
  JOIN_GAME,
  buildJoinTarget,
  formatJoinWhere,
  inviteBlocker,
  resolveJoinDestination,
} from "@/net/invites";
import { NetClient, type WebSocketLike } from "@/net/client";
import {
  C_ANSWER,
  C_BUMP,
  C_INVITE,
  F_SPEAKING,
  S_BUMP,
  S_WELCOME,
  bumpRelay,
  jsonMsg,
  quantBumpDir,
} from "@/net/proto";
import { LocalPlayerSim } from "@/sim/localPlayer";
import { PeerRegistry } from "@/sim/peerRegistry";
import { LauNameResolver } from "@/world/lauNames";
import { PLAYER_CAPSULE_RADIUS, type SolidShape } from "@/world/collision";
import { ILLINOIS_QING, RATKING_QING, SUNFLOWER_QING } from "@/world/registry";

const FLAT_GROUND = { heightAt: () => 0 };

class MockSocket implements WebSocketLike {
  binaryType = "arraybuffer";
  readyState = 1;
  onopen: ((ev: unknown) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  readonly sent: Uint8Array[] = [];

  send(data: Uint8Array | ArrayBuffer): void {
    this.sent.push(data instanceof Uint8Array ? data : new Uint8Array(data));
  }

  close(): void {
    this.readyState = 3;
  }

  deliver(pkt: Uint8Array): void {
    this.onmessage?.({ data: pkt });
  }
}

function bootMockClient(features: readonly string[], nowRef: { ms: number }) {
  let sock!: MockSocket;
  const client = new NetClient({
    autoReconnect: false,
    nowMs: () => nowRef.ms,
    createWebSocket: () => {
      sock = new MockSocket();
      return sock;
    },
  });
  client.connect("wss://game.enterdysnomia.com");
  sock.onopen?.({});
  sock.deliver(
    jsonMsg(S_WELCOME, {
      id: 42,
      server: "TestDysnomia",
      nonce: "0123456789abcdef0123456789abcdef",
      issued: 1_760_000_000,
      voice_radius: 40,
      features: [...features],
      boot: "abcd",
    }),
  );
  client.join(ILLINOIS_QING);
  sock.sent.length = 0; // clear C_PING / C_JOIN
  return { client, sock };
}

describe("BumpMath & C_BUMP / S_BUMP stumble physics", () => {
  it("matches Godot BumpMath direction yaw (0 = -Z) and reaction speed tiers", () => {
    const north = bumpDirFromYaw(0);
    expect(north.x).toBeCloseTo(0, 6);
    expect(north.z).toBeCloseTo(-1, 6);

    const d = { x: 0.6, z: -0.8 };
    const roundTrip = bumpDirFromYaw(bumpYawFromDir(d.x, d.z));
    expect(roundTrip.x).toBeCloseTo(d.x, 5);
    expect(roundTrip.z).toBeCloseTo(d.z, 5);

    expect(bumpReaction(effectiveSpeed(0.5, 80), false)).toBe(BUMP_NONE);
    expect(bumpReaction(effectiveSpeed(6.0, 80), false)).toBe(BUMP_NUDGE);
    expect(bumpReaction(effectiveSpeed(14.0, 80), false)).toBe(BUMP_STUMBLE);
    expect(staggerSeconds(BUMP_STUMBLE)).toBeLessThanOrEqual(BUMP_STAGGER_MAX_S);
    expect(staggerSeconds(BUMP_STUMBLE, 1e6)).toBeLessThanOrEqual(BUMP_STAGGER_MAX_S);
  });

  it("strictly feature-gates C_BUMP on S_WELCOME.features and enforces 1 s client cooldown", () => {
    const clock = { ms: 5_000 };
    const noBump = bootMockClient(["events"], clock);
    expect(noBump.client.sendBump(7, 1.2, BUMP_STUMBLE)).toBe(false);
    expect(noBump.sock.sent.length).toBe(0);

    const withBump = bootMockClient(["bump"], clock);
    let received: { fromId: number; targetId: number; yaw: number; level: number } | null = null;
    withBump.client.on("bump", (ev) => {
      received = ev;
    });

    expect(withBump.client.sendBump(7, 1.25, BUMP_STUMBLE)).toBe(true);
    expect(withBump.sock.sent.length).toBe(1);
    expect(withBump.sock.sent[0]![0]).toBe(C_BUMP);
    expect(withBump.sock.sent[0]!.length).toBe(5);

    // Same target within 1 s cooldown is suppressed
    clock.ms += 400;
    expect(withBump.client.sendBump(7, 1.25, BUMP_STUMBLE)).toBe(false);

    // After 1 s cooldown -> allowed again
    clock.ms += 700;
    expect(withBump.client.sendBump(7, 1.25, BUMP_NUDGE)).toBe(true);

    // Incoming S_BUMP relay unpacks cleanly
    const relayPkt = bumpRelay(9, 42, quantBumpDir(1.25), BUMP_STUMBLE);
    expect(relayPkt[0]).toBe(S_BUMP);
    expect(relayPkt.length).toBe(7);
    withBump.sock.deliver(relayPkt);
    expect(received).not.toBeNull();
    expect(received!.fromId).toBe(9);
    expect(received!.targetId).toBe(42);
    expect(received!.level).toBe(BUMP_STUMBLE);
  });

  it("detects close-range closing bump contacts and respects cooldowns", () => {
    const cooldowns = new Map<number, number>();
    const peers = [{ id: 12, x: 0.5, y: 0, z: 0 }];

    // Moving away -> no bump
    const away = detectPeerBumpContact({ x: 0, y: 0, z: 0 }, { x: -10, z: 0 }, peers, cooldowns, 1000);
    expect(away).toBeNull();

    // Sprinting straight into peer -> STUMBLE
    const hit = detectPeerBumpContact({ x: 0, y: 0, z: 0 }, { x: 12, z: 0 }, peers, cooldowns, 1000);
    expect(hit).not.toBeNull();
    expect(hit!.targetId).toBe(12);
    expect(hit!.level).toBe(BUMP_STUMBLE);

    // Immediate next frame suppressed by cooldown
    const spam = detectPeerBumpContact({ x: 0, y: 0, z: 0 }, { x: 12, z: 0 }, peers, cooldowns, 1200);
    expect(spam).toBeNull();
  });

  it("applies bounded wall-safe and Void-safe bump stagger and sets F_SPEAKING flag", () => {
    const sim = new LocalPlayerSim();
    // 1. Solid wall immediately at x = 1.0 (halfW = 0.5 -> blocks x > 0.5 - radius)
    const wall: SolidShape = {
      kind: "obb",
      id: "test_wall",
      cx: 1.5,
      cz: 0,
      halfW: 0.5,
      halfD: 5.0,
      rx: 1,
      rz: 0,
      fx: 0,
      fz: 1,
    };
    sim.spawnAt(0.4, 0, FLAT_GROUND, 0);
    expect(sim.applyBumpStagger(1, 0, BUMP_STUMBLE, 10_000)).toBe(true);
    // Spam within 1.5 s target cooldown is ignored
    expect(sim.applyBumpStagger(1, 0, BUMP_STUMBLE, 10_400)).toBe(false);

    let lastSnap = sim.step(
      0.016,
      { moveDirX: 0, moveDirZ: 0, sprint: false, crouch: false, jumpPressed: false, speaking: true },
      FLAT_GROUND,
      [wall],
      20,
    );
    expect((lastSnap.flags & F_SPEAKING) !== 0).toBe(true);
    expect((sim.toWireState().flags & F_SPEAKING) !== 0).toBe(true);
    for (let i = 0; i < 40; i++) {
      lastSnap = sim.step(
        0.02,
        { moveDirX: 0, moveDirZ: 0, sprint: false, crouch: false, jumpPressed: false, speaking: false },
        FLAT_GROUND,
        [wall],
        20,
      );
      expect(lastSnap.x).toBeLessThanOrEqual(1.0 - PLAYER_CAPSULE_RADIUS + 0.02);
    }
    expect(lastSnap.staggering).toBe(false);
    expect((lastSnap.flags & F_SPEAKING) !== 0).toBe(false);

    // 2. The Void circular boundary (r = 9.0 m) — bumping outward NEVER breaches radius
    const voidSim = new LocalPlayerSim();
    voidSim.spawnAt(8.5, 0, FLAT_GROUND, 0);
    expect(voidSim.applyBumpStagger(1, 0, BUMP_STUMBLE, 20_000)).toBe(true);
    for (let i = 0; i < 30; i++) {
      const s = voidSim.step(
        0.02,
        { moveDirX: 0, moveDirZ: 0, sprint: false, crouch: false, jumpPressed: false },
        FLAT_GROUND,
        [],
        9.0,
        9.0,
      );
      expect(Math.hypot(s.x, s.z)).toBeLessThanOrEqual(9.0 - PLAYER_CAPSULE_RADIUS + 1e-4);
    }
  });

  it("tracks peer voice speaking state in PeerRegistry from S_VOICE frames", () => {
    const clock = { ms: 2000 };
    const { client } = bootMockClient(["bump", "invites"], clock);
    const resolver = new LauNameResolver();
    const reg = new PeerRegistry(resolver);
    reg.attach(client);

    const peer = {
      id: 99,
      wallet: "0x1111111111111111111111111111111111111111",
      name: "FAKE_SPOOFED_NAME",
      guest: false,
      head: "fox",
      acc: [],
      body: "male",
      interp: {
        sample: () => ({
          pos: { x: 2, y: 0, z: 2 },
          vel: { x: 0, y: 0, z: 0 },
          yaw: 0,
          flags: 1,
          anim: 0,
        }),
      } as unknown as import("@/net/interp").NetInterp,
    };
    reg.upsertPeer(peer);
    reg.markPeerVoiceActive(99, 2000, 300);

    const active = reg.sampleAll(2150, 0.016);
    expect(active.length).toBe(1);
    expect(active[0]!.speaking).toBe(true);
    // Untrusted peer name is NEVER shown
    expect(active[0]!.displayName).not.toContain("FAKE_SPOOFED_NAME");

    const quiet = reg.sampleAll(2500, 0.016);
    expect(quiet[0]!.speaking).toBe(false);
  });
});

describe("Online Roster & Join Me Invite Sanitization", () => {
  it("builds valid Join targets for territories, halls, arcades & Sunny's Pub, and rejects The Void", () => {
    expect(buildJoinTarget("territory", ILLINOIS_QING)).toEqual({
      ok: true,
      room: ILLINOIS_QING,
      door: "",
    });
    expect(buildJoinTarget("hall", ILLINOIS_QING)).toEqual({
      ok: true,
      room: ILLINOIS_QING,
      door: "room",
    });
    expect(buildJoinTarget("arcade", RATKING_QING)).toEqual({
      ok: true,
      room: RATKING_QING,
      door: "arcade",
    });
    expect(buildJoinTarget("pub", ILLINOIS_QING)).toEqual({
      ok: true,
      room: SUNFLOWER_QING,
      door: "arcade",
    });
    const voidRes = buildJoinTarget("void", ILLINOIS_QING);
    expect(voidRes.ok).toBe(false);
  });

  it("sanitizes incoming Join me invites and blocks malformed/unknown destinations", () => {
    const names: Record<string, string> = {
      [ILLINOIS_QING]: "Illinois Coin QING",
      [RATKING_QING]: "RatKing Capital",
      [SUNFLOWER_QING]: "TehSunFlowrSCioety",
    };
    const lookup = (addr: string) => names[addr] ?? null;

    const pubDest = resolveJoinDestination(
      { game: JOIN_GAME, room: SUNFLOWER_QING, door: "arcade" },
      lookup,
    );
    expect(pubDest).toEqual({
      ok: true,
      address: SUNFLOWER_QING,
      place: "pub",
      door: "arcade",
      whereLabel: "Sunny's Pub",
    });

    const hallDest = resolveJoinDestination(
      { game: JOIN_GAME, room: ILLINOIS_QING, door: "room" },
      lookup,
    );
    expect(hallDest.ok).toBe(true);
    if (hallDest.ok) {
      expect(hallDest.place).toBe("hall");
      expect(hallDest.whereLabel).toBe(formatJoinWhere("Illinois Coin QING", "room", ILLINOIS_QING));
    }

    // Rejects embedded slash, unknown door, unknown QING, and non-join game
    expect(
      resolveJoinDestination({ game: JOIN_GAME, room: `${ILLINOIS_QING}/hall`, door: "" }, lookup).ok,
    ).toBe(false);
    expect(
      resolveJoinDestination({ game: JOIN_GAME, room: ILLINOIS_QING, door: "void" }, lookup).ok,
    ).toBe(false);
    expect(
      resolveJoinDestination(
        { game: JOIN_GAME, room: "0x9999999999999999999999999999999999999999", door: "" },
        lookup,
      ).ok,
    ).toBe(false);
    expect(
      resolveJoinDestination({ game: "pool", room: ILLINOIS_QING, door: "arcade" }, lookup).ok,
    ).toBe(false);
  });

  it("feature-gates C_INVITE and C_ANSWER on S_WELCOME.features and reports honest blockers", () => {
    const clock = { ms: 1000 };
    const noInv = bootMockClient(["bump"], clock);
    expect(
      noInv.client.invite(
        "0x2222222222222222222222222222222222222222",
        JOIN_GAME,
        "",
        ILLINOIS_QING,
        "",
      ),
    ).toBe(false);
    expect(noInv.client.answerInvite("abcdef12", "accept")).toBe(false);
    expect(noInv.sock.sent.length).toBe(0);

    const withInv = bootMockClient(["invites"], clock);
    expect(
      withInv.client.invite(
        "0x2222222222222222222222222222222222222222",
        JOIN_GAME,
        "",
        ILLINOIS_QING,
        "room",
      ),
    ).toBe(true);
    expect(withInv.client.answerInvite("abcdef12", "accept")).toBe(true);
    expect(withInv.sock.sent[0]![0]).toBe(C_INVITE);
    expect(withInv.sock.sent[1]![0]).toBe(C_ANSWER);

    expect(
      inviteBlocker({ isOnline: false, hasInvitesFeature: true, signedInWallet: "0x1111111111111111111111111111111111111111" }),
    ).not.toBe("");
    expect(
      inviteBlocker({ isOnline: true, hasInvitesFeature: false, signedInWallet: "0x1111111111111111111111111111111111111111" }),
    ).not.toBe("");
    expect(
      inviteBlocker({ isOnline: true, hasInvitesFeature: true, signedInWallet: "" }),
    ).not.toBe("");
    expect(
      inviteBlocker({ isOnline: true, hasInvitesFeature: true, signedInWallet: "0x1111111111111111111111111111111111111111" }),
    ).toBe("");
  });
});
