import { describe, expect, it } from "vitest";
import { NetClient, type WebSocketLike } from "@/net/client";
import {
  C_JOIN,
  C_STATE,
  S_PEER,
  S_STATES,
  S_WELCOME,
  jsonBody,
  jsonMsg,
  packState,
  wireYawFromVelocity,
} from "@/net/proto";
import {
  COMPANION_FOLLOW_STANDOFF_M,
  CompanionController,
  type CompanionFrameContext,
} from "@/sim/companionSim";
import { PeerRegistry } from "@/sim/peerRegistry";
import type { SteeringNavContext } from "@/sim/steering";
import { buildCoreLayout } from "@/world/coreLayout";
import { DeepField } from "@/world/deepField";
import { HALF_M, JuliaHeightfield } from "@/world/heightfield";
import {
  FLAT_INTERIOR_GROUND,
  SUNNY_PUB_ROOM_KEY,
  buildSunnyPubSpec,
} from "@/world/interiors";
import { LauNameResolver } from "@/world/lauNames";
import { ILLINOIS_QING, RATKING_QING, SUNFLOWER_QING, type TerritoryRecord } from "@/world/registry";
import { createTerritoryGroundQuery, solveTerritorySites } from "@/world/sites";

class MockBinaryWebSocket implements WebSocketLike {
  binaryType = "blob";
  readyState = 0;
  onopen: ((ev: unknown) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  readonly sent: Uint8Array[] = [];
  closed = false;

  send(data: Uint8Array | ArrayBuffer): void {
    const bytes = data instanceof Uint8Array ? new Uint8Array(data) : new Uint8Array(data);
    this.sent.push(bytes);
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
  }

  simulateOpenAndWelcome(peerId: number): void {
    this.readyState = 1;
    this.onopen?.({});
    const welcome = jsonMsg(S_WELCOME, {
      id: peerId,
      nonce: "a".repeat(32),
      issued: Math.floor(Date.now() / 1000),
      server: "dysnomia-test",
      v: 1,
      boot: "testboot",
      voice_radius: 40,
      features: ["info", "bump", "events"],
    });
    this.onmessage?.({ data: welcome.buffer.slice(welcome.byteOffset, welcome.byteOffset + welcome.byteLength) });
  }

  pushPacket(bytes: Uint8Array): void {
    this.onmessage?.({
      data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    });
  }
}

function makeTestTerritory(address: string, name: string): TerritoryRecord {
  return {
    address,
    asset: "",
    block: 1000,
    bouncer_divisor: "0",
    cover_charge: "0",
    creator: "",
    entropy: "1234567890123456789",
    gwat: false,
    lat: 10,
    lat_word: "10",
    lon: 20,
    lon_word: "20",
    name,
    symbol: "TEST",
    waat: "999",
  };
}

function makeCoreTerritoryFixture() {
  const rec = makeTestTerritory(ILLINOIS_QING, "Illinois Coin QING");
  const params = DeepField.forTerritory(rec);
  const hf = JuliaHeightfield.compute(params, rec.address, 65);
  const dev = {
    hypo: 50_000n,
    epi: 20_000n,
    tier: 2,
    tierName: "Settlement",
    tierRoman: "II",
    energy: 0.45,
    reactors: 4,
    block: 1000,
    source: "snapshot" as const,
  };
  const layout = buildCoreLayout(rec, params, hf, dev);
  const sites = solveTerritorySites(hf, dev, rec.name);
  const ground = createTerritoryGroundQuery(hf, sites);
  const nav: SteeringNavContext = {
    solids: [...layout.solids, ...sites.solids],
    halfBound: HALF_M,
    isInterior: false,
  };
  return { rec, hf, layout, sites, ground, nav };
}

function decodeCState(pkt: Uint8Array): { x: number; y: number; z: number; yaw: number } {
  const dv = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength);
  return {
    x: dv.getInt32(3, true) / 100,
    y: dv.getInt32(7, true) / 100,
    z: dv.getInt32(11, true) / 100,
    yaw: (dv.getUint16(15, true) / 65536) * Math.PI * 2,
  };
}

describe("CompanionController Physical Sim, Dual-Socket & Self-Echo Deduplication", () => {
  it("follows the player around Core Plaza obstacles at ~2.4 m stand-off and faces the player", () => {
    const fix = makeCoreTerritoryFixture();
    let now = 10_000;
    const ctrl = new CompanionController({ nowMs: () => now });

    const baseCtx: CompanionFrameContext = {
      playerX: 0,
      playerY: fix.ground.heightAt(0, 16),
      playerZ: 16,
      playerWireYaw: Math.PI,
      playerQingAddress: ILLINOIS_QING,
      playerQingName: fix.rec.name,
      playerPlace: "territory",
      playerRoomKey: ILLINOIS_QING,
      nav: fix.nav,
      ground: fix.ground,
    };

    ctrl.summon(baseCtx, { onlineEnabled: false });
    expect(ctrl.isSummoned()).toBe(true);
    expect(ctrl.getBehaviorMode()).toBe("follow");

    // Player walks north around the Room ring to (0, -14)
    const movedCtx: CompanionFrameContext = {
      ...baseCtx,
      playerX: 0,
      playerY: fix.ground.heightAt(0, -14),
      playerZ: -14,
    };

    // Simulate ~8 seconds at 60 fps
    for (let i = 0; i < 480; i++) {
      now += 16.67;
      ctrl.step(1 / 60, movedCtx);
    }

    const snap = ctrl.getSnapshot();
    const dist = Math.hypot(snap.x - movedCtx.playerX, snap.z - movedCtx.playerZ);
    expect(dist).toBeLessThanOrEqual(COMPANION_FOLLOW_STANDOFF_M + 1.0);
    expect(dist).toBeGreaterThanOrEqual(1.1);

    // Stationary companion should turn to face the player using wireYaw = Math.atan2(dx, dz)
    const expectedYaw = wireYawFromVelocity(movedCtx.playerX - snap.x, movedCtx.playerZ - snap.z);
    const angleDiff = Math.abs(Math.atan2(Math.sin(snap.wireYaw - expectedYaw), Math.cos(snap.wireYaw - expectedYaw)));
    expect(angleDiff).toBeLessThan(0.15);
  });

  it("automatically follows player into Sunny's Pub with exact floor_y = 0.0, while stay mode holds ground", () => {
    const fix = makeCoreTerritoryFixture();
    const pubSpec = buildSunnyPubSpec();
    let now = 20_000;
    const sockets: MockBinaryWebSocket[] = [];
    const ctrl = new CompanionController({
      nowMs: () => now,
      clientOptions: {
        nowMs: () => now,
        createWebSocket: () => {
          const s = new MockBinaryWebSocket();
          sockets.push(s);
          return s;
        },
      },
    });

    const outdoorCtx: CompanionFrameContext = {
      playerX: 0,
      playerY: fix.ground.heightAt(0, 16),
      playerZ: 16,
      playerWireYaw: Math.PI,
      playerQingAddress: ILLINOIS_QING,
      playerQingName: "Illinois Coin QING",
      playerPlace: "territory",
      playerRoomKey: ILLINOIS_QING,
      nav: fix.nav,
      ground: fix.ground,
    };

    ctrl.summon(outdoorCtx, { onlineEnabled: true, serverUrl: "wss://test.local" });
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.binaryType).toBe("arraybuffer");
    sockets[0]!.simulateOpenAndWelcome(42);

    // Player enters Sunny's Pub interior (floor_y = 0.0)
    const pubCtx: CompanionFrameContext = {
      playerX: 0,
      playerY: 0,
      playerZ: 14,
      playerWireYaw: Math.PI,
      playerQingAddress: SUNFLOWER_QING,
      playerQingName: "TehSunFlowrScioety",
      playerPlace: "pub",
      playerRoomKey: SUNNY_PUB_ROOM_KEY,
      nav: { solids: pubSpec.solids, halfBound: pubSpec.halfBound, isInterior: true },
      ground: FLAT_INTERIOR_GROUND,
    };

    now += 200;
    const inPub = ctrl.step(1 / 60, pubCtx);
    expect(inPub.sameRoomAsPlayer).toBe(true);
    expect(inPub.location.roomKey).toBe(SUNNY_PUB_ROOM_KEY);
    expect(inPub.y).toBe(0);
    expect(inPub.groundY).toBe(0);

    // Verify Companion sent binary C_JOIN for Sunny's Pub & exact y=0.0 in C_STATE
    const joinPackets = sockets[0]!.sent.filter((p) => p[0] === C_JOIN);
    const lastJoin = jsonBody(joinPackets[joinPackets.length - 1]!) as Record<string, unknown>;
    expect(lastJoin["room"]).toBe(SUNNY_PUB_ROOM_KEY);

    const statePackets = sockets[0]!.sent.filter((p) => p[0] === C_STATE);
    const lastState = decodeCState(statePackets[statePackets.length - 1]!);
    expect(lastState.y).toBeCloseTo(0, 2);

    // Switch to STAY mode, then player exits outside — Companion MUST remain in Sunny's Pub!
    ctrl.setBehaviorMode("stay", pubCtx);
    now += 1500;
    const stayed = ctrl.step(1 / 60, outdoorCtx);
    expect(stayed.sameRoomAsPlayer).toBe(false);
    expect(stayed.location.roomKey).toBe(SUNNY_PUB_ROOM_KEY);

    // Dismiss cleanly closes the secondary WebSocket
    ctrl.dismiss();
    expect(sockets[0]!.closed).toBe(true);
    expect(ctrl.isSummoned()).toBe(false);
  });

  it("decouples room key in scout mode, sends exact terrace elevation outdoors, and returns via comeHere()", () => {
    const fix = makeCoreTerritoryFixture();
    let now = 30_000;
    const sockets: MockBinaryWebSocket[] = [];
    const ctrl = new CompanionController({
      nowMs: () => now,
      clientOptions: {
        nowMs: () => now,
        createWebSocket: () => {
          const s = new MockBinaryWebSocket();
          sockets.push(s);
          return s;
        },
      },
    });

    // Place player directly on the SwapHall terrace so we test exact terrace elevation (`coreHeight + site.top + 0.12`)
    const swap = fix.sites.swapHall;
    const terraceY = fix.ground.heightAt(swap.x, swap.z);
    expect(terraceY).toBeCloseTo(swap.terraceY, 4);

    const terraceCtx: CompanionFrameContext = {
      playerX: swap.x,
      playerY: terraceY,
      playerZ: swap.z,
      playerWireYaw: Math.PI,
      playerQingAddress: ILLINOIS_QING,
      playerQingName: fix.rec.name,
      playerPlace: "territory",
      playerRoomKey: ILLINOIS_QING,
      nav: fix.nav,
      ground: fix.ground,
    };

    ctrl.summon(terraceCtx, { onlineEnabled: true, serverUrl: "wss://test.local" });
    sockets[0]!.simulateOpenAndWelcome(77);
    now += 250;
    const onTerrace = ctrl.step(1 / 60, terraceCtx);
    expect(onTerrace.y).toBeCloseTo(fix.ground.heightAt(onTerrace.x, onTerrace.z), 4);

    const cStates = sockets[0]!.sent.filter((p) => p[0] === C_STATE);
    expect(cStates.length).toBeGreaterThan(0);
    expect(cStates[cStates.length - 1]!.length).toBe(19);
    const decoded = decodeCState(cStates[cStates.length - 1]!);
    expect(decoded.y).toBeCloseTo(onTerrace.y, 1);

    // Dispatch Companion to scout RatKing Capital independently
    const scoutLoc = ctrl.scoutRoom({
      qingAddress: RATKING_QING,
      qingName: "RatKing QING",
      place: "territory",
    });
    expect(scoutLoc.roomKey).toBe(RATKING_QING);
    expect(ctrl.getBehaviorMode()).toBe("scout");
    expect(ctrl.getSelfEchoPeerId(ILLINOIS_QING)).toBeNull(); // Different room -> no echo in player's room!

    now += 200;
    const awaySnap = ctrl.step(1 / 60, terraceCtx);
    expect(awaySnap.sameRoomAsPlayer).toBe(false);
    expect(awaySnap.location.qingAddress).toBe(RATKING_QING);

    // Recall via comeHere() -> returns cleanly to player's room in follow mode
    ctrl.comeHere(terraceCtx);
    expect(ctrl.getBehaviorMode()).toBe("follow");
    expect(ctrl.getLocation().roomKey).toBe(ILLINOIS_QING);
    expect(ctrl.getSelfEchoPeerId(ILLINOIS_QING)).toBe(77);
  });

  it("deduplicates Companion's echoed peer ID in PeerRegistry while keeping other remote peers visible", () => {
    let now = 50_000;
    let ws!: MockBinaryWebSocket;
    const playerClient = new NetClient({
      nowMs: () => now,
      createWebSocket: () => {
        ws = new MockBinaryWebSocket();
        return ws;
      },
    });
    const resolver = new LauNameResolver();
    const registry = new PeerRegistry(resolver);
    registry.attach(playerClient);

    playerClient.join(ILLINOIS_QING);
    playerClient.connect("wss://test.local");
    ws.simulateOpenAndWelcome(10);

    // Server announces two peers in the room: peer #77 (our own Companion) and peer #88 (another real player)
    ws.pushPacket(
      jsonMsg(S_PEER, { id: 77, wallet: "", name: "Kitsune", guest: true, head: "fox", acc: ["halo"], body: "male" }),
    );
    ws.pushPacket(
      jsonMsg(S_PEER, { id: 88, wallet: "", name: "Wanderer", guest: true, head: "frog", acc: [], body: "female" }),
    );

    // Push S_STATES for both peers
    const st77 = packState({ x: 2, y: 22, z: 16 }, 0, 1, 0);
    const st88 = packState({ x: -4, y: 22, z: 12 }, Math.PI, 1, 0);
    const pkt = new Uint8Array(2 + 20 * 2);
    pkt[0] = S_STATES;
    pkt[1] = 2;
    const dv = new DataView(pkt.buffer);
    dv.setUint16(2, 77, true);
    dv.setUint16(4, now & 0xffff, true);
    pkt.set(st77, 6);
    dv.setUint16(22, 88, true);
    dv.setUint16(24, now & 0xffff, true);
    pkt.set(st88, 26);
    ws.pushPacket(pkt);

    // Before dedup: both peers sampled
    const before = registry.sampleAll(now + 200, 0.016);
    expect(before.map((p) => p.id).sort()).toEqual([77, 88]);
    expect(registry.visiblePeerCount).toBe(2);

    // Register Companion's self-echo peer ID #77 -> twin disappears, peer #88 remains!
    registry.setIgnoredPeerIds([77]);
    const after = registry.sampleAll(now + 220, 0.016);
    expect(after.map((p) => p.id)).toEqual([88]);
    expect(registry.visiblePeerCount).toBe(1);
    expect(registry.isPeerIgnored(77)).toBe(true);
  });
});
