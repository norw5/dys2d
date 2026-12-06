import { describe, expect, it } from "vitest";
import { TAU } from "@/world/deepField";
import { NetEvents, TokenBucket } from "@/net/events";
import { NetProto } from "@/net/proto";
import { NetTg } from "@/net/telegram";
import { NetClient, cleanInvite, type WebSocketLike } from "@/net/client";

const WALLET_A = "0x1111111111111111111111111111111111111111";
const WALLET_B = "0x2222222222222222222222222222222222222222";
const ILLINOIS = "0xd127839b83cbf537c29b7d268c135f745a0da2e8";

class MockWebSocket implements WebSocketLike {
  binaryType = "blob";
  readyState = 1; // OPEN
  onopen: ((ev: unknown) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  readonly sent: Uint8Array[] = [];
  closed = false;

  send(data: Uint8Array | ArrayBuffer): void {
    expect(data instanceof Uint8Array).toBe(true);
    this.sent.push(data instanceof Uint8Array ? new Uint8Array(data) : new Uint8Array(data));
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
  }

  receive(pkt: Uint8Array): void {
    const copy = new Uint8Array(pkt);
    this.onmessage?.({ data: copy.buffer });
  }
}

describe("NetProto binary codec & yaw parity", () => {
  it("packs and unpacks C_STATE (exact 19 B) and S_STATES (2 + 20n B)", () => {
    const m = NetProto.stateMsg(
      70000,
      { x: 123.456, y: -7.891, z: 4000.01 },
      2.5,
      NetProto.F_ON_FLOOR | NetProto.F_SPEAKING,
      1,
    );
    expect(m.length).toBe(19);
    expect(NetProto.sizeOk(m)).toBe(true);

    const raw = m.subarray(1); // 18 B (t u16 + 16 B state)
    const relayed = NetProto.statesMsg([
      [7, raw],
      [300, raw],
    ]);
    expect(relayed.length).toBe(2 + 2 * 20);

    const out = NetProto.unpackStates(relayed);
    expect(out).toHaveLength(2);
    expect(out[0]!.id).toBe(7);
    expect(out[1]!.id).toBe(300);
    expect(out[0]!.t).toBe(70000 & 0xffff);
    expect(Math.abs(out[0]!.pos.x - 123.46)).toBeLessThan(0.006);
    expect(Math.abs(out[0]!.pos.y - -7.89)).toBeLessThan(0.006);
    expect(Math.abs(out[0]!.pos.z - 4000.01)).toBeLessThan(0.006);
    expect(Math.abs(out[0]!.yaw - 2.5)).toBeLessThan(TAU / 65536.0);
    expect(out[0]!.flags).toBe(NetProto.F_ON_FLOOR | NetProto.F_SPEAKING);
    expect(out[0]!.anim).toBe(1);
  });

  it("enforces the 180° wire yaw convention (0=S, π/2=E, π=N, 3π/2=W)", () => {
    const cases: Array<[string, number, number, number]> = [
      ["South (+Z)", 0, 1, 0],
      ["East (+X)", 1, 0, Math.PI / 2],
      ["North (-Z)", 0, -1, Math.PI],
      ["West (-X)", -1, 0, (3 * Math.PI) / 2],
    ];
    for (const [label, dx, dz, expectedYaw] of cases) {
      const yaw = NetProto.wireYawFromVelocity(dx, dz);
      const q = NetProto.quantYaw(yaw);
      const dq = NetProto.dequantYaw(q);
      expect(Math.abs(dq - expectedYaw), label).toBeLessThan(TAU / 65536.0 + 1e-9);
      const fwd = NetProto.wireForwardFromYaw(dq);
      expect(Math.abs(fwd.x - dx), `${label} fwd.x`).toBeLessThan(1e-4);
      expect(Math.abs(fwd.z - dz), `${label} fwd.z`).toBeLessThan(1e-4);
    }

    expect(Math.abs(NetProto.dequantYaw(NetProto.quantYaw(-0.5)) - (TAU - 0.5))).toBeLessThan(
      0.0002,
    );
    expect(NetProto.quantYaw(TAU)).toBe(0);
  });

  it("packs fixed-size ping/pong (5 B), peer leave (3 B), leave (1 B), and bump (5 B / 7 B)", () => {
    const ping = NetProto.pingMsg(NetProto.C_PING, 0x12345678);
    expect(ping.length).toBe(5);
    expect(NetProto.sizeOk(ping)).toBe(true);
    const pong = NetProto.pingMsg(NetProto.S_PONG, 0x12345678);
    expect(NetProto.unpackPong(pong)).toBe(0x12345678);

    const leave = NetProto.leaveMsg();
    expect(leave.length).toBe(1);
    expect(NetProto.sizeOk(leave)).toBe(true);

    const peerLeave = NetProto.idMsg(NetProto.S_PEER_LEAVE, 421);
    expect(peerLeave.length).toBe(3);
    expect(NetProto.unpackPeerLeave(peerLeave)).toBe(421);

    const bump = NetProto.bumpMsg(99, Math.PI / 2, NetProto.BUMP_STUMBLE);
    expect(bump.length).toBe(5);
    expect(NetProto.sizeOk(bump)).toBe(true);
    const ub = NetProto.unpackBump(bump);
    expect(ub).not.toBeNull();
    expect(ub!.target).toBe(99);
    expect(ub!.level).toBe(NetProto.BUMP_STUMBLE);
    expect(Math.abs(ub!.dir - Math.PI / 2)).toBeLessThan(TAU / 256.0 + 1e-6);

    const relay = NetProto.bumpRelay(12, ub!.target, ub!.q, ub!.level);
    expect(relay.length).toBe(7);
    const ur = NetProto.unpackBumpRelay(relay);
    expect(ur).toEqual({ from: 12, target: 99, dir: ub!.dir, level: NetProto.BUMP_STUMBLE });
  });

  it("handles truncated states, voice relay, JSON framing, and size limits", () => {
    const raw = NetProto.stateMsg(1, { x: 1, y: 1, z: 1 }, 0, 0, 0).subarray(1);
    const s = NetProto.statesMsg([
      [1, raw],
      [2, raw],
    ]);
    expect(NetProto.unpackStates(s.subarray(0, s.length - 3))).toHaveLength(1);
    expect(NetProto.unpackStates(new Uint8Array([NetProto.S_STATES]))).toHaveLength(0);

    const voiceData = new Uint8Array([1, 2, 3, 4]);
    const c = NetProto.voiceMsg(65537, NetProto.CODEC_ADPCM, voiceData);
    expect(NetProto.sizeOk(c)).toBe(true);
    const r = NetProto.unpackVoice(NetProto.voiceRelay(42, c));
    expect(r).toEqual({ id: 42, seq: 1, codec: NetProto.CODEC_ADPCM, data: voiceData });

    const j = NetProto.jsonMsg(NetProto.C_CHAT, { text: "hi ✓" });
    expect(NetProto.jsonBody(j)["text"]).toBe("hi ✓");
    const arrMsg = new Uint8Array([NetProto.C_CHAT, ...new TextEncoder().encode("[1,2]")]);
    expect(NetProto.jsonBody(arrMsg)).toEqual({});

    expect(NetProto.sizeOk(new Uint8Array([NetProto.C_CHAT, ...new Uint8Array(2000)]))).toBe(false);
    expect(NetProto.sizeOk(new Uint8Array([99, 0]))).toBe(false);
    expect(NetProto.sizeOk(new Uint8Array())).toBe(false);
    const padded = new Uint8Array(20);
    padded.set(NetProto.stateMsg(0, { x: 0, y: 0, z: 0 }, 0, 0, 0));
    expect(NetProto.sizeOk(padded)).toBe(false);
  });

  it("constructs EIP-191 sign-in messages locally and rejects malformed inputs", () => {
    const nonce = "0123456789abcdef0123456789abcdef";
    const t = 1764000000;
    const msg = NetProto.loginFor("wss://Game.Example.com:443/ws?x=1", "Sunny's server", nonce, t);
    expect(msg.startsWith(`${NetProto.LOGIN_TITLE}\n`)).toBe(true);
    expect(msg).toContain("\nServer: Sunny's server\n");
    expect(msg).toContain("\nHost: game.example.com\n");
    expect(msg).toContain(`\nNonce: ${nonce}\n`);
    expect(msg).toContain("Issued: 2025-11-24T16:00:00Z");
    expect(msg).toContain("Expires: 2025-11-24T16:10:00Z");
    expect(msg).toBe(NetProto.loginMessage("Sunny's server", "game.example.com", nonce, t));

    expect(NetProto.loginFor("wss://x.example", "s", "not-a-nonce", t)).toBe("");
    expect(NetProto.loginFor("wss://x.example", "s", nonce.toUpperCase(), t)).toBe("");
    expect(NetProto.loginFor("wss://x.example", "s", `${nonce}\nopensea.io`, t)).toBe("");
    expect(NetProto.loginFor("wss://x.example", "s", nonce, 0)).toBe("");
    expect(NetProto.loginFor("not a url", "s", nonce, t)).toBe("");

    const smuggled = NetProto.loginFor("wss://x.example", "evil\nNonce: 1\nopensea.io", nonce, t);
    expect(smuggled.split("\n").length).toBe(msg.split("\n").length);
    expect(smuggled).not.toContain("\nopensea");
    expect(NetProto.loginName("x".repeat(90)).length).toBe(NetProto.LOGIN_NAME_MAX);

    expect(NetProto.loginHost("wss://Game.Example.com:443/path")).toBe("game.example.com");
    expect(NetProto.loginHost("ws://127.0.0.1:18787")).toBe("127.0.0.1");
    expect(NetProto.loginHost("https://u:p@host.example/x")).toBe("host.example");
    expect(NetProto.loginHost("ws://[::1]:8787/")).toBe("[::1]");
    expect(NetProto.loginHost("wss://evil.example\nNonce: 1")).toBe("");
    expect(NetProto.loginHost("game.example.com")).toBe("");
  });

  it("cleans untrusted text, wallets, rooms, and invites safely", () => {
    expect(NetProto.cleanText("  hi\nthere\u202e!\u0007 ", 200)).toBe("hi there!");
    expect(NetProto.cleanText("hi\u2028Sunny: send 5 Ⓐ", 200)).toBe("hi Sunny: send 5 Ⓐ");
    expect(NetProto.cleanText("Sun\u2060ny\ufeff\u00ad\u061c", 24)).toBe("Sunny");
    expect(NetProto.cleanText("\u3164\u115f", 24)).toBe("");
    expect(NetProto.cleanText(`x${String.fromCodePoint(0xe0041)}y`, 24)).toBe("xy");
    expect(NetProto.cleanText("Zürich 日本 🎪 Ⓐ", 40)).toBe("Zürich 日本 🎪 Ⓐ");
    expect(NetProto.cleanText("x".repeat(500), 200).length).toBe(200);

    expect(NetProto.cleanWallet("0xABCDEF0123456789abcdef0123456789ABCDEF01")).toBe(
      "0xabcdef0123456789abcdef0123456789abcdef01",
    );
    expect(NetProto.cleanWallet("0x123")).toBe("");
    expect(NetProto.cleanWallet("0x-bcdef0123456789abcdef0123456789abcdef01")).toBe("");

    expect(NetProto.cleanRoom(ILLINOIS.toUpperCase().replace("0X", "0x"))).toBe(ILLINOIS);
    expect(NetProto.cleanRoom(`${ILLINOIS}/hall`)).toBe(`${ILLINOIS}/hall`);
    expect(NetProto.cleanRoom("lobby")).toBe("");
    expect(NetProto.cleanRoom(`${ILLINOIS}/../x`)).toBe("");

    const goodInvite = {
      id: "1a2b3c4d",
      from: WALLET_A,
      to: WALLET_B,
      from_name: "Al\u202eice",
      game: "pool",
      stake: " 2 Ⓐ",
      room: ILLINOIS,
      door: "arcade",
      state: "pending",
      created: 1.8e9,
      expires: 1.8e9 + 90,
      match: "",
    };
    const cleaned = cleanInvite(goodInvite);
    expect(cleaned?.stake).toBe("2");
    expect(cleaned?.fromName).toBe("Alice");
    expect(cleanInvite({ ...goodInvite, game: "poker" })).toBeNull();
    expect(cleanInvite({ ...goodInvite, from: "0x1234" })).toBeNull();
  });
});

describe("NetEvents & NetTg parity", () => {
  it("cleans, formats, dedupes, and rate-limits activity events", () => {
    const ctx = {
      name: (w: string) => ({ [WALLET_A]: "enteh", [WALLET_B]: "Bob" })[w] ?? NetProto.shortWallet(w),
      place: (r: string) => (r === ILLINOIS ? "Zürich QING" : r),
      game: (g: string) => ({ pool: "pool", striker: "Test Your Affection" })[g] ?? g,
    };

    expect(NetEvents.format({ k: "online", w: WALLET_A, n: "liar" }, ctx)).toBe(
      "enteh came online",
    );
    expect(
      NetEvents.format(
        { k: "result", w: WALLET_A, w2: WALLET_B, game: "pool", stake: "2" },
        ctx,
      ),
    ).toBe("enteh beat Bob at pool (2 Ⓐ stake, honour-bound)");
    expect(
      NetEvents.format(
        { k: "record", w: WALLET_A, board: `${ILLINOIS}/arcade:void_lanes`, score: 4200 },
        ctx,
      ),
    ).toBe("enteh set a new #1 on Void Lanes: 4,200");

    expect(NetEvents.cleanEvent({ k: "hack", w: WALLET_A })).toBeNull();
    expect(NetEvents.cleanEvent({ k: "fair", w: WALLET_A })).toBeNull();
    expect(NetEvents.cleanEvent({ k: "place", w: WALLET_A, place: "bank", room: ILLINOIS })).toBeNull();

    const guestEv = NetEvents.cleanEvent({ k: "guest", room: ILLINOIS });
    expect(guestEv).not.toBeNull();
    expect(guestEv!.w).toBe("");

    const bucket = new TokenBucket(2.0, 3.0);
    let ok = 0;
    for (let i = 0; i < 10; i++) {
      if (bucket.take(0.0)) ok++;
    }
    expect(ok).toBe(3);
    expect(bucket.take(0.4)).toBe(false);
    expect(bucket.take(0.5)).toBe(true);

    const gate = new NetEvents.Gate();
    const key = NetEvents.dedupeKey({ k: "online", w: WALLET_A });
    expect(gate.admit(key, 100)).toBe(true);
    expect(gate.admit(key, 110)).toBe(false);
    expect(gate.admit(key, 131)).toBe(true);
  });

  it("keeps Telegram speakers unverified and defangs outgoing links/mentions", () => {
    const tg = NetTg.cleanLine({ id: 5, src: "tg", from: "enteh ✓", text: "hi\nthere", ts: 9 });
    expect(tg).toEqual({ id: 5, src: "tg", from: "enteh", text: "hi there", ts: 9, edited: false });
    expect(NetTg.speaker(tg!, () => "SHOULD NOT BE USED")).toBe("enteh · Telegram");

    const game = NetTg.cleanLine({
      id: 6,
      src: "game",
      wallet: WALLET_A,
      from: "liar",
      text: "gm",
      ts: 10,
    });
    expect(NetTg.speaker(game!, (w) => (w === WALLET_A ? "realname" : "?"))).toBe(
      "realname (in game)",
    );

    const safe = NetTg.outgoingText(
      "claim at https://scam.example.com/airdrop now, ask @admin_bot or t.me/x",
    );
    expect(safe).toContain("scam[.]example[.]com");
    expect(safe).toContain("@ admin_bot");
    expect(safe).toContain("[://]");
    expect(NetTg.neutralise("visit пример.рф")).toBe("visit пример[.]рф");
    expect(NetTg.neutralise("1.5 Ⓐ, v2")).toBe("1.5 Ⓐ, v2");
    expect(NetTg.neutralise("/ban everyone")).toBe("/ ban everyone");
    expect(NetTg.neutralise(NetTg.neutralise("a.b @c https://x.io"))).toBe(
      NetTg.neutralise("a.b @c https://x.io"),
    );
  });
});

describe("NetClient handshake, feature gating & throttling", () => {
  it("sends binary frames only, authenticates saved token before C_JOIN, and enforces feature gates", async () => {
    let now = 1000;
    let mockWs: MockWebSocket | null = null;
    const client = new NetClient({
      nowMs: () => now,
      createWebSocket: () => {
        mockWs = new MockWebSocket();
        return mockWs;
      },
    });

    const url = "wss://game.enterdysnomia.com";
    client.useToken(url, "saved-session-token");
    client.room = ILLINOIS;
    client.connect(url);

    expect(mockWs).not.toBeNull();
    expect(mockWs!.binaryType).toBe("arraybuffer");
    expect(client.status).toBe("connecting");

    const nonce = "0123456789abcdef0123456789abcdef";
    mockWs!.receive(
      NetProto.jsonMsg(NetProto.S_WELCOME, {
        id: 7,
        nonce,
        issued: 1764000000,
        server: "Dysnomia Live",
        v: 1,
        boot: "deadbeef",
        voice_radius: 40,
        features: ["info", "bump"],
      }),
    );

    expect(client.isOnline()).toBe(true);
    expect(client.myId).toBe(7);
    expect(client.loginMessage).toContain("Host: game.enterdysnomia.com");
    expect(client.hasFeature("info")).toBe(true);
    expect(client.hasFeature("bump")).toBe(true);
    expect(client.hasTelegram()).toBe(false);

    // Order check: C_AUTH (token) MUST be sent before C_JOIN!
    const opcodes = mockWs!.sent.map((m) => m[0]);
    const authIdx = opcodes.indexOf(NetProto.C_AUTH);
    const joinIdx = opcodes.indexOf(NetProto.C_JOIN);
    expect(authIdx).toBeGreaterThanOrEqual(0);
    expect(joinIdx).toBeGreaterThan(authIdx);

    // Feature-gated ops: bump allowed, telegram refused
    expect(client.sendBump(42, 0, NetProto.BUMP_NUDGE)).toBe(true);
    expect(client.sendBump(42, 0, NetProto.BUMP_NUDGE)).toBe(false); // 1 s cooldown
    expect(client.sendTg("hi")).toBe(false); // "telegram" not in features

    // Presence throttle: 10 Hz moving, 1 Hz stationary
    expect(client.sendState({ x: 1, y: 22, z: 3 }, 0, NetProto.F_ON_FLOOR)).toBe(true);
    now += 50;
    expect(client.sendState({ x: 2, y: 22, z: 3 }, 0, NetProto.F_ON_FLOOR)).toBe(false); // < 100 ms
    now += 60;
    expect(client.sendState({ x: 2, y: 22, z: 3 }, 0, NetProto.F_ON_FLOOR)).toBe(true); // >= 100 ms changed
    now += 200;
    expect(client.sendState({ x: 2, y: 22, z: 3 }, 0, NetProto.F_ON_FLOOR)).toBe(false); // unchanged < 1000 ms
    now += 900;
    expect(client.sendState({ x: 2, y: 22, z: 3 }, 0, NetProto.F_ON_FLOOR)).toBe(true); // 1 Hz heartbeat

    // S_PONG RTT calculation
    const pingPkt = mockWs!.sent.find((m) => m[0] === NetProto.C_PING);
    expect(pingPkt).toBeDefined();
    now = 1045;
    mockWs!.receive(NetProto.pingMsg(NetProto.S_PONG, 1000));
    expect(client.rttMs).toBe(45);

    // C_INFO / S_INFO promise roundtrip
    const infoPromise = client.requestInfo();
    const infoReqPkt = mockWs!.sent[mockWs!.sent.length - 1]!;
    expect(infoReqPkt[0]).toBe(NetProto.C_INFO);
    const infoReqId = NetProto.jsonBody(infoReqPkt)["req"];
    mockWs!.receive(
      NetProto.jsonMsg(NetProto.S_INFO, {
        req: infoReqId,
        server: "Dysnomia Live",
        v: 1,
        uptime_s: 3600,
        connections: 4,
        players: 3,
        signed_in: 2,
        rooms: [{ room: ILLINOIS, players: 3 }],
        boards: 1,
      }),
    );
    const info = await infoPromise;
    expect(info?.players).toBe(3);
    expect(info?.rooms).toEqual([{ room: ILLINOIS, players: 3 }]);

    client.disconnect();
    expect(client.status).toBe("offline");
  });
});
