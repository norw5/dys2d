import { describe, expect, it, vi } from "vitest";
import { JournalBus } from "@/core/chain/journal";
import { executeAgentPlan, validatePlanProposal } from "@/core/agent/planRunner";
import {
  PERSONAL_OPS_CHAIN_TOOLS,
  describeMissingTerritory,
  findHomeQingForLau,
  resolveTerritoryArg,
  type AgentToolContext,
} from "@/core/agent/tools/chainTools";
import {
  buildCompanionSystemPrompt,
  buildCompanionTools,
} from "@/core/agent/tools/companionTools";
import type { AgentTool } from "@/core/agent/types";
import type { WebSocketLike } from "@/net/client";
import { C_AUTH, S_AUTH, S_WELCOME, jsonBody, jsonMsg } from "@/net/proto";
import { CompanionController } from "@/sim/companionSim";
import { FLAT_INTERIOR_GROUND } from "@/world/interiors";
import { TerritoryRegistry, type TerritoryRecord } from "@/world/registry";

class FakeBinaryWs implements WebSocketLike {
  binaryType = "arraybuffer";
  readyState = 0; // CONNECTING
  onopen: (() => void) | null = null;
  onmessage: ((ev: { readonly data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  readonly sent: Uint8Array[] = [];

  send(data: ArrayBuffer | ArrayBufferView): void {
    const view =
      data instanceof ArrayBuffer
        ? new Uint8Array(data)
        : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    this.sent.push(new Uint8Array(view));
  }

  close(): void {
    this.readyState = 3;
    this.onclose?.();
  }

  serverOpen(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  serverSend(pkt: Uint8Array): void {
    this.onmessage?.({ data: pkt.buffer.slice(pkt.byteOffset, pkt.byteOffset + pkt.byteLength) });
  }
}

function makeTestRegistry(): TerritoryRegistry {
  const territories: TerritoryRecord[] = [
    {
      address: "0xd127839b83cbf537c29b7d268c135f745a0da2e8",
      asset: "0x81a6923ca480fada78cb15254c8d8cc382d2fbc0",
      block: 22813947,
      bouncer_divisor: "32",
      cover_charge: "0",
      creator: "0x0474606332105a1da6fc8ef7de2470551d389cb9",
      entropy: "393752164582214",
      gwat: false,
      lat: -65,
      lat_word: "0",
      lon: -51,
      lon_word: "0",
      name: "Illinois Coin QING",
      symbol: "qILLINOIS",
      waat: "378814830703436350975436945425663138519237484768630413256454076449062763743",
    },
    {
      address: "0x651fcbae1fba264ce7aef0b9646c73b14a98bf3e",
      asset: "0xf9a5c1786f0a9522e51f78aee2ed0ff0fe80a699",
      block: 26383808,
      bouncer_divisor: "10",
      cover_charge: "1000000000000000000",
      creator: "0x7b10aebd3edcaa60e587df49023f1e36502ac4f7",
      entropy: "88267944291885",
      gwat: false,
      lat: 4.45,
      lat_word: "0",
      lon: -80.33,
      lon_word: "0",
      name: "Sample Home QING",
      symbol: "qHOME",
      waat: "361136746316747206360606672406153415097282482848624101394409448035752056225",
    },
  ];
  return new TerritoryRegistry(
    { count: territories.length, snapshot_block: 28000000, source: "test", territories },
    { block: 28000000, players: 0, source: "test", territories: {} },
  );
}

describe("Session 15 — Companion C_AUTH Resilience, Home QING, Tool Parity & Plan Interpolation", () => {
  it("survives React StrictMode destroy/remount, queues C_AUTH before S_WELCOME, and auto-retries expired nonces once", async () => {
    const sockets: FakeBinaryWs[] = [];
    const ctrl = new CompanionController({
      clientOptions: {
        createWebSocket: () => {
          const ws = new FakeBinaryWs();
          sockets.push(ws);
          return ws;
        },
      },
      authStorage: null,
    });

    // Simulate React 19 <StrictMode> dev unmount destroying listeners on the singleton ref
    ctrl.destroy();

    const updates: number[] = [];
    const unsub = ctrl.subscribe(() => updates.push(updates.length + 1));

    const wallet = "0x7b10aebd3edcaa60e587df49023f1e36502ac4f7";
    const signMessage = vi.fn(async (_msg: string) => `0x${"ab".repeat(65)}`);
    ctrl.setWalletSigner(wallet, signMessage);

    ctrl.summon(
      {
        playerX: 0,
        playerY: 0,
        playerZ: 0,
        playerWireYaw: 0,
        playerQingAddress: "0xd127839b83cbf537c29b7d268c135f745a0da2e8",
        playerQingName: "Illinois Coin QING",
        playerPlace: "territory",
        playerRoomKey: "0xd127839b83cbf537c29b7d268c135f745a0da2e8",
        nav: {
          solids: [],
          halfBound: 360,
        },
        ground: FLAT_INTERIOR_GROUND,
      },
      { onlineEnabled: true, serverUrl: "wss://game.enterdysnomia.com" },
    );

    // Click Sign In BEFORE S_WELCOME arrives (socket is still CONNECTING!)
    await ctrl.signInServer();
    expect(ctrl.getSnapshot().signing).toBe(true);
    expect(ctrl.getSnapshot().authError).toBe("");

    // Now WS opens & sends S_WELCOME -> queued pendingSignIn should fire automatically!
    const ws = sockets[sockets.length - 1]!;
    ws.serverOpen();
    ws.serverSend(
      jsonMsg(S_WELCOME, {
        id: 42,
        server: "Dysnomia",
        nonce: "1".repeat(32),
        issued: 1700000000,
        features: ["info", "bump", "invites", "events"],
      }),
    );

    await new Promise((r) => setTimeout(r, 20));
    expect(signMessage).toHaveBeenCalledTimes(1);
    expect(ws.sent.some((p) => p[0] === C_AUTH)).toBe(true);

    // Server refuses stale nonce and returns a fresh nonce -> Companion auto-retries ONCE!
    ws.serverSend(
      jsonMsg(S_AUTH, {
        ok: false,
        reason: "the sign-in text expired; sign the new one",
        nonce: "2".repeat(32),
        issued: 1700000900,
      }),
    );

    await new Promise((r) => setTimeout(r, 20));
    expect(signMessage).toHaveBeenCalledTimes(2);
    const authPackets = ws.sent.filter((p) => p[0] === C_AUTH).map((p) => jsonBody(p));
    expect(authPackets.length).toBe(2);

    // Server accepts the retry -> Companion is cleanly signed in and signing flag clears!
    ws.serverSend(
      jsonMsg(S_AUTH, {
        ok: true,
        wallet,
        token: "tok_live_session_123",
      }),
    );

    expect(ctrl.getSnapshot().signedInWallet).toBe(wallet);
    expect(ctrl.getSnapshot().signing).toBe(false);
    expect(ctrl.getSnapshot().authError).toBe("");

    unsub();
    ctrl.destroy();
  });

  it("resolves Home QING via asset === LAU and never silently falls back to current room when home is unminted", () => {
    const reg = makeTestRegistry();
    const homeLau = "0xf9a5c1786f0a9522e51f78aee2ed0ff0fe80a699";
    const found = findHomeQingForLau(reg, homeLau);
    expect(found?.address).toBe("0x651fcbae1fba264ce7aef0b9646c73b14a98bf3e");

    const baseCtx = (lau: `0x${string}` | null): AgentToolContext =>
      ({
        slotId: "personal",
        rpcUrl: "https://rpc.pulsechain.com",
        wallet: { account: "0x7b10aebd3edcaa60e587df49023f1e36502ac4f7", mode: "B" },
        gate: {},
        registry: reg,
        getSnapshot: () => (lau ? ({ lau, yue: null } as never) : null),
        getWorldContext: () => ({
          qingAddress: "0xd127839b83cbf537c29b7d268c135f745a0da2e8",
          qingName: "Illinois Coin QING",
          qingSymbol: "qILLINOIS",
          qingWaat: "3788",
          place: "territory",
          tier: 1,
          tierName: "Outpost",
          playerX: 0,
          playerY: 0,
          playerZ: 0,
          playerYawDeg: 0,
          playerPose: "idle",
          liveTerritoryState: null,
          nearbyLandmarks: [],
          nearbyPeers: [],
          recentSayChat: [],
        }),
        refreshChainAndIdentity: () => undefined,
        getAvailableTools: () => [],
        getCurrentPlan: () => null,
        setProposedPlan: () => undefined,
        sayChatEnabled: false,
        signal: new AbortController().signal,
      }) as unknown as AgentToolContext;

    // While standing in Illinois, "my home QING" resolves directly to the LAU-backed Home QING!
    const homeRes = resolveTerritoryArg("my home QING", baseCtx(homeLau));
    expect(homeRes?.address).toBe("0x651fcbae1fba264ce7aef0b9646c73b14a98bf3e");

    // When LAU has NO minted Home QING, "home" returns null + clear error (NEVER Illinois!)
    const unmintedCtx = baseCtx("0x1111111111111111111111111111111111111111");
    expect(resolveTerritoryArg("home", unmintedCtx)).toBeNull();
    expect(describeMissingTerritory("home", unmintedCtx)).toContain("create_venue");
  });

  it("delivers full Personal Ops <-> Companion Dysnomia tool parity while stripping all writes on perception turns", () => {
    const personalNames = new Set(PERSONAL_OPS_CHAIN_TOOLS.map((t) => t.name));
    expect(personalNames.size).toBe(35);
    for (const needed of [
      "exec_beat",
      "read_beat_readiness",
      "move_tokens",
      "sweep_lau",
      "purchase_affection",
      "redeem_affection",
      "create_venue",
      "take_venue",
      "dss_setup",
      "dss_snipe",
    ]) {
      expect(personalNames.has(needed)).toBe(true);
    }

    const fullCompanionTools = buildCompanionTools({
      hasUnlockedWallet: true,
      canPublicSay: false,
      isPerceptionTurn: false,
    });
    const compNames = new Set(fullCompanionTools.map((t) => t.name));
    for (const needed of [
      "read_beat_readiness",
      "call_read_contract",
      "tx_status",
      "companion_get_snapshot",
      "companion_exec_beat",
      "companion_exec_su",
      "companion_exec_void_chat",
      "companion_exec_yue_trade",
      "companion_exec_sunny_pour",
      "companion_move_tokens",
      "companion_sweep_lau",
      "companion_purchase_affection",
      "companion_redeem_affection",
      "companion_create_venue",
      "companion_take_venue",
    ]) {
      expect(compNames.has(needed)).toBe(true);
    }

    // Perception turns MUST strip ALL wallet writes (including Beat & Move!)
    const perceptionTools = buildCompanionTools({
      hasUnlockedWallet: true,
      canPublicSay: true,
      isPerceptionTurn: true,
    });
    const percNames = perceptionTools.map((t) => t.name);
    expect(percNames.some((n) => n.startsWith("companion_exec_"))).toBe(false);
    expect(percNames).not.toContain("companion_move_tokens");
    expect(percNames).not.toContain("companion_sweep_lau");
    expect(percNames).not.toContain("companion_create_venue");
    expect(percNames).not.toContain("companion_take_venue");

    // Prompt explicitly separates Say chat (WS #2 C_AUTH) from on-chain Void chat (companionGate)
    const prompt = buildCompanionSystemPrompt({
      companionName: "Oracle",
      hasUnlockedWallet: true,
      signedInServer: false,
      publicSayEnabled: false,
    });
    expect(prompt).toContain("TWO COMPLETELY SEPARATE CHAT LAYERS");
    expect(prompt).toContain("companion_exec_beat");
    expect(prompt).toContain("Does NOT require WS #2");
  });

  it("rejects literal <hash> placeholders in plan_create and interpolates {{prev.txHash}} dynamically", async () => {
    const fakeTxHash = `0x${"de".repeat(32)}`;
    const voidChatSpy = vi.fn(async (args: Record<string, unknown>) => ({
      status: "sent",
      txHash: `0x${"fa".repeat(32)}`,
      postedMessage: args["message"],
    }));

    const tools: AgentTool<unknown>[] = [
      {
        name: "exec_beat",
        category: "write",
        risk: "write",
        description: "beat",
        parameters: { type: "object", properties: {} },
        execute: async () => ({
          status: "sent",
          territoryName: "Sample Home QING",
          txHash: fakeTxHash,
        }),
      },
      {
        name: "exec_void_chat",
        category: "write",
        risk: "write",
        description: "void",
        parameters: { type: "object", properties: {} },
        execute: voidChatSpy,
      },
    ];

    // 1. Literal "<hash>" must be rejected right at validatePlanProposal!
    const bad = validatePlanProposal(
      "Beat and announce",
      [
        { tool: "exec_beat", args: { qing: "home" }, sends: true },
        { tool: "exec_void_chat", args: { message: "Beat landed — tx: <hash>" }, sends: true },
      ],
      tools,
    );
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.error).toContain("{{prev.txHash}}");
    }

    // 2. Proper "{{prev.txHash}}" & "{{step1.territoryName}}" interpolate cleanly at runtime!
    const good = validatePlanProposal(
      "Beat and announce real hash",
      [
        { tool: "exec_beat", args: { qing: "home" }, sends: true },
        {
          tool: "exec_void_chat",
          args: { message: "Beat landed on {{step1.territoryName}} — tx: {{prev.txHash}}" },
          sends: true,
        },
      ],
      tools,
    );
    expect(good.ok).toBe(true);
    if (!good.ok) return;

    const resultPlan = await executeAgentPlan({
      plan: {
        id: "plan_test_1",
        slotId: "personal",
        goal: good.goal,
        status: "proposed",
        createdAt: Date.now(),
        stopReason: null,
        steps: good.steps.map((s, idx) => ({
          id: `s${idx + 1}`,
          tool: s.tool,
          args: s.args,
          note: s.note,
          sends: s.sends,
          status: "pending",
        })),
      },
      actor: "player",
      tools,
      toolCtx: {},
      journal: new JournalBus(false),
      signal: new AbortController().signal,
      onPlanUpdate: () => undefined,
    });

    expect(resultPlan.status).toBe("done");
    expect(voidChatSpy).toHaveBeenCalledTimes(1);
    expect(voidChatSpy.mock.calls[0]?.[0]).toMatchObject({
      message: `Beat landed on Sample Home QING — tx: ${fakeTxHash}`,
      send: true,
    });
  });
});
