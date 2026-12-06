import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Address, Hex, PublicClient } from "viem";
import {
  PERSONAL_OPS_CHAIN_TOOLS,
  type AgentToolContext,
} from "@/core/agent/tools/chainTools";
import { buildCompanionTools } from "@/core/agent/tools/companionTools";
import { AFFECTION_ADDRESS } from "@/core/chain/addresses";
import {
  AFFECTION_UNIT,
  DSS_FIXED_CREATION,
  DSS_FIXED_RUNTIME,
  encodeDssChatAndSnipe,
  encodeDssDeploy,
  getStoredDss,
  resetDssStoreForTests,
  setStoredDss,
  validateDss,
} from "@/core/chain/dss";
import type { GateApi } from "@/core/chain/GateContext";
import type { GateEnvelope, GateOutcome, GateRequest } from "@/core/chain/txGate";
import type { WalletApi } from "@/core/wallet/WalletContext";
import { ARCADE_DT, GodotPcg32, IN_FIRE, IN_UP } from "@/games/arcadeMini";
import {
  FolkloreCartGame,
  FolkloreDuelGame,
  MOTZKIN_PRIME_NUM,
  PKI_TESTER_ADDRESS,
  PactForgeGame,
  createArcadeCabinet,
  folkloreJudge,
  folkloreStatsOf,
  pactBalances,
  pactBalancingGwat,
  pactBitsOf,
  pactForgeStep,
  pactInverse,
  pactMulMod,
  pactPowMod,
  registerCartridgeBytes,
  setFolkloreDeck,
  type FolkloreCard,
} from "@/games/bonusArcade";
import { ALL_ARCADE_CABINETS, ARCADE_GAME_CATALOG, isArcadeCabinetId } from "@/games/daily";
import { FK6502 } from "@/games/fk6502";
import type { WebSocketLike } from "@/net/client";
import { C_AUTH, S_AUTH, S_WELCOME, jsonBody, jsonMsg } from "@/net/proto";
import { AutoAuthGuard, saveAuthToken, type StorageLike } from "@/net/walletSignIn";
import { CompanionController, type CompanionFrameContext } from "@/sim/companionSim";
import { FLAT_INTERIOR_GROUND } from "@/world/interiors";
import { ILLINOIS_QING } from "@/world/registry";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DATA = path.resolve(TEST_DIR, "..", "public", "data");
const CARTS_DIR = path.join(PUBLIC_DATA, "arcade", "cartridges");

// =============================================================================
// 1. BONUS RAVE ARCADE: PACT FORGE, FOLKLORE DUEL & FK6502 CARTRIDGES
// =============================================================================

describe("Session 16 — Bonus Rave Arcade Cabinets (All 19 Playable in Browser CRT)", () => {
  it("matches every pinned Pact Forge modular arithmetic & Wheatstone bridge vector from test_pact_forge.gd", () => {
    const P = MOTZKIN_PRIME_NUM;
    expect(P).toBe(953467954114363);
    expect(pactPowMod(2, 10)).toBe(1024);
    expect(pactPowMod(3, 100)).toBe(874894692074835);
    expect(pactPowMod(7, P - 1)).toBe(1);
    expect(pactPowMod(123456789, 987654321)).toBe(942429393345483);
    expect(pactPowMod(5, 4095)).toBe(285467811806498);
    expect(pactPowMod(65537, 0)).toBe(1);
    expect(pactInverse(2)).toBe(476733977057182);
    expect(pactMulMod(2, pactInverse(2))).toBe(1);
    expect(pactInverse(0)).toBe(0);
    expect(pactMulMod(P - 1, P - 1)).toBe(1);
    expect(pactMulMod(P - 2, P - 3)).toBe(6);

    // 40 random left-to-right square-and-multiply runs match right-to-left powmod
    const rng = new GodotPcg32(905);
    for (let k = 0; k < 40; k++) {
      const b = rng.randiRange(2, 65537);
      const e = rng.randiRange(1, (1 << 22) - 1);
      let acc = 1;
      for (const bit of pactBitsOf(e)) {
        acc = pactForgeStep(acc, b, bit);
      }
      expect(acc).toBe(pactPowMod(b, e));
    }
    expect(pactBitsOf(23)).toEqual([1, 0, 1, 1, 1]);
    expect(pactBitsOf(1)).toEqual([1]);

    // Wheatstone bridge check
    const lau = 123456;
    const qing = 987654;
    const yue = pactPowMod(65537, 23);
    const gwat = pactBalancingGwat(lau, yue, qing);
    expect(pactBalances(lau, gwat, yue, qing)).toBe(true);
    expect(pactBalances(lau, gwat + 1, yue, qing)).toBe(false);

    // Full gameplay verification: sealing, jamming without losing life, 4th pact Wheatstone bridge, timeout
    const g = new PactForgeGame();
    g.start(77);
    g.scriptedInput = 0;
    g.step(ARCADE_DT);
    const pact1 = g.pactN;
    const want = g.target;
    for (const bit of g.bits) {
      g.scriptedInput = bit === 1 ? IN_FIRE : IN_UP;
      g.step(ARCADE_DT);
      g.scriptedInput = 0;
      g.step(ARCADE_DT);
    }
    expect(g.accVal).toBe(want);
    expect(g.sealed).toBeGreaterThan(0);
    expect(g.score).toBeGreaterThan(0);
    for (let i = 0; i < 120; i++) g.step(ARCADE_DT);
    expect(g.pactN).toBe(pact1 + 1);
    expect(g.lives).toBe(3);

    // Wrong press jams without losing a life
    const wrong = g.bits[0] === 1 ? IN_UP : IN_FIRE;
    g.scriptedInput = wrong;
    g.step(ARCADE_DT);
    g.scriptedInput = 0;
    expect(g.accVal).toBe(1);
    expect(g.idx).toBe(0);
    expect(g.jam).toBeGreaterThan(0);
    expect(g.lives).toBe(3);

    // Every 4th pact is a Wheatstone bridge
    while (g.pactN < 4) g.newPact();
    expect(g.bridge).not.toBeNull();
    for (const bit of g.bits) {
      g.scriptedInput = bit === 1 ? IN_FIRE : IN_UP;
      g.step(ARCADE_DT);
      g.scriptedInput = 0;
      g.step(ARCADE_DT);
    }
    expect(g.balanced).toBe(true);
    g.newPact();
    expect(g.bridge).toBeNull();
  });

  it("loads NoNukes Folklore Duel deck cleanly, excludes PKI_TESTER, and matches round rules", () => {
    const rawJson = JSON.parse(
      fs.readFileSync(path.join(PUBLIC_DATA, "nonukes_cards.json"), "utf8"),
    ) as { cards: FolkloreCard[] };
    setFolkloreDeck(rawJson.cards);

    const g = new FolkloreDuelGame();
    expect(rawJson.cards.length).toBeGreaterThanOrEqual(200);
    expect(g.blurb.toLowerCase()).toContain("not chain data");

    // Verify PKI_TESTER is filtered out and all stats are deterministic 1..9
    const withPki = [
      ...rawJson.cards.slice(0, 5),
      {
        symbol: "PKI",
        name: "PKI Tester",
        version: "V1",
        pool: "0x0000000000000000000000000000000000000001",
        token: PKI_TESTER_ADDRESS,
      },
    ];
    setFolkloreDeck(withPki);
    const filtered = new FolkloreDuelGame();
    filtered.start(21);
    expect(filtered.deck.length).toBe(3); // 5 clean cards - 2 dealt = 3 remaining (PKI excluded!)

    for (const card of rawJson.cards.slice(0, 40)) {
      const s1 = folkloreStatsOf(card.token);
      const s2 = folkloreStatsOf(card.token);
      expect(s1).toEqual(s2);
      for (const v of s1) {
        expect(v).toBeGreaterThanOrEqual(1);
        expect(v).toBeLessThanOrEqual(9);
      }
    }

    // Pure judge rules
    expect(folkloreJudge(7, 3, 0, 0)).toBe(1);
    expect(folkloreJudge(2, 5, 0, 0)).toBe(-1);
    expect(folkloreJudge(4, 4, 6, 2)).toBe(1);
    expect(folkloreJudge(4, 4, 3, 3)).toBe(-1);

    // Live round test
    setFolkloreDeck(rawJson.cards);
    const live = new FolkloreDuelGame();
    live.start(21);
    live.scriptedInput = 0;
    live.step(ARCADE_DT);
    const a = live.myStats();
    const b = live.theirStats();
    live.scriptedInput = IN_FIRE;
    live.step(ARCADE_DT);
    expect(live.phase).toBe("show");
    if (a[0] > b[0]) {
      expect(live.score).toBeGreaterThan(0);
      expect(live.lives).toBe(3);
    } else if (b[0] - a[0] >= 3) {
      expect(live.lives).toBe(2);
    } else if (a[0] < b[0]) {
      expect(live.lives).toBe(3);
    }
  });

  it("matches exact FK6502 golden checksum for long-trail.fkc and all 6 sprite litPx counts", () => {
    expect(FK6502.officialOpcodes().length).toBe(151);

    // 1. Exact golden match for `ours.json` -> `long-trail.fkc` (from `test_carts_ours.gd`)
    const ours = JSON.parse(fs.readFileSync(path.join(CARTS_DIR, "ours.json"), "utf8")) as {
      cartridges: Array<{
        id: string;
        file: string;
        bytes: number;
        codeLen: number;
        golden: { frames: number; halted: boolean; bad: boolean; score: number; fbSha: string; lit: number };
      }>;
    };

    for (const entry of ours.cartridges) {
      const bytes = new Uint8Array(fs.readFileSync(path.join(CARTS_DIR, entry.file)));
      expect(bytes.length).toBe(entry.bytes);
      const cart = FK6502.parseCartridge(bytes);
      expect(cart.type).toBe(2);
      expect(cart.codeLen).toBe(entry.codeLen);

      const cpu = new FK6502();
      cpu.loadCartridge(cart);
      cpu.mem[0xe204] = 0x34;
      cpu.mem[0xe205] = 0x12;

      let frames = 0;
      for (let f = 0; f < 600; f++) {
        if (cpu.halted || cpu.bad) break;
        cpu.mem[0xe200] = f === 100 ? 0x04 : f === 200 ? 0x08 : 0;
        cpu.mem[0xe201] = (f + 1) & 0xff;
        let n = 0;
        while (n < 3000 && !cpu.halted && !cpu.bad) {
          cpu.step();
          n += 1;
        }
        frames = f + 1;
      }

      const fb = cpu.framebuffer();
      const fbSha = crypto.createHash("sha256").update(fb).digest("hex").slice(0, 16);
      const score = cpu.mem[0xe202]! | (cpu.mem[0xe203]! << 8);
      expect(frames).toBe(entry.golden.frames);
      expect(cpu.halted).toBe(entry.golden.halted);
      expect(cpu.bad).toBe(false);
      expect(score).toBe(entry.golden.score);
      expect(fbSha).toBe(entry.golden.fbSha);
      expect(cpu.litCount()).toBe(entry.golden.lit);
    }

    // 2. Exact `litPx` verification for all 6 sprite art cartridges + 4 looping game carts in `manifest.json`
    const manifest = JSON.parse(
      fs.readFileSync(path.join(CARTS_DIR, "manifest.json"), "utf8"),
    ) as {
      cartridges: Array<{ id: string; file: string; type: string; bytes: number; litPx: number }>;
    };
    for (const c of manifest.cartridges) {
      const bytes = new Uint8Array(fs.readFileSync(path.join(CARTS_DIR, c.file)));
      expect(bytes.length).toBe(c.bytes);
      registerCartridgeBytes(c.file, bytes);
      if (c.type === "sprite") {
        const cpu = FK6502.execute(bytes, 200_000);
        expect(cpu.halted).toBe(true);
        expect(cpu.bad).toBe(false);
        expect(cpu.litCount()).toBe(c.litPx);
      } else {
        const gameCart = new FolkloreCartGame(
          `cart_${c.id.replace(/-/g, "_")}` as never,
          bytes,
        );
        gameCart.start(0x1234);
        gameCart.step(ARCADE_DT);
        expect(gameCart.cpu?.bad).toBe(false);
        expect(gameCart.lit).toBeGreaterThan(0);
      }
    }

    // 3. Complete 19-cabinet factory coverage
    expect(ALL_ARCADE_CABINETS.length).toBe(19);
    for (const id of ALL_ARCADE_CABINETS) {
      expect(isArcadeCabinetId(id)).toBe(true);
      expect(ARCADE_GAME_CATALOG[id]?.playableInBrowser).toBe(true);
      const inst = createArcadeCabinet(id);
      expect(inst.id).toBe(id);
    }
  });
});

// =============================================================================
// 2. ATOMIC DSS SELF-SNIPE (`dss_setup` & `dss_snipe`) + DUAL-WALLET ISOLATION
// =============================================================================

const PLAYER_ADDR = "0x1111111111111111111111111111111111111111" as Address;
const PLAYER_LAU = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as Address;
const PLAYER_DSS = "0xdddddddddddddddddddddddddddddddddddddddd" as Address;
const COMP_ADDR = "0x2222222222222222222222222222222222222222" as Address;
const COMP_LAU = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as Address;
const COMP_DSS = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" as Address;

function padSlot(addr: Address): Hex {
  return `0x${addr.slice(2).toLowerCase().padStart(64, "0")}` as Hex;
}

function makeMockGate(deployedAddr: Address): {
  readonly gate: GateApi;
  readonly dryRunSpy: ReturnType<typeof vi.fn>;
  readonly sendSpy: ReturnType<typeof vi.fn>;
} {
  const mkEnv = (req: GateRequest, ok = true): GateEnvelope => ({
    request: req,
    cls: {
      risk: req.to === null ? "deploy" : "unknown-contract",
      tier: "unknown",
      gate: null,
      metered: false,
      reverts: [],
      contract: null,
      functionSig: null,
    },
    policy: {
      allowed: true,
      reasons: [],
      risk: req.to === null ? "deploy" : "unknown-contract",
      tier: "unknown",
      requiresExtraAck: true,
    },
    sim: ok
      ? { ok: true, result: "0x", gas: 310_000n, error: null }
      : {
          ok: false,
          result: null,
          gas: null,
          error: {
            message: "ERC20InsufficientAllowance",
            decoded: "ERC20InsufficientAllowance",
            hint: "Approve first",
            data: null,
          },
        },
  });

  const dryRunSpy = vi.fn(async (req: GateRequest) => {
    const isSnipe = req.to !== null && req.to.toLowerCase() !== AFFECTION_ADDRESS.toLowerCase();
    return mkEnv(req, !isSnipe);
  });
  const sendSpy = vi.fn(
    async (req: GateRequest): Promise<GateOutcome> => ({
      status: "sent",
      envelope: mkEnv(req, true),
      txHash: "0x9999999999999999999999999999999999999999999999999999999999999999",
      receipt: {
        status: "success",
        gasUsed: 250_000n,
        logs: [],
        blockNumber: 28_500_000n,
        contractAddress: req.to === null ? deployedAddr : null,
        source: "mock",
      },
      receiptError: null,
      movements: [],
      capBreaches: [],
    }),
  );

  const gate = {
    actor: "player",
    dryRun: dryRunSpy,
    send: sendSpy,
  } as unknown as GateApi;
  return { gate, dryRunSpy, sendSpy };
}

describe("Session 16 — Atomic DSS Self-Snipe Bundler (`dss_setup` & `dss_snipe`)", () => {
  afterEach(() => {
    resetDssStoreForTests();
  });

  it("encodes fixed DSS deploy & chatAndSnipe calldata and structurally validates runtime + slots", async () => {
    const deployData = encodeDssDeploy(PLAYER_LAU);
    expect(deployData.startsWith(DSS_FIXED_CREATION)).toBe(true);
    expect(deployData.endsWith(PLAYER_LAU.slice(2).padStart(64, "0"))).toBe(true);

    const snipeData = encodeDssChatAndSnipe("hello world");
    expect(snipeData.startsWith("0x")).toBe(true);
    expect(snipeData.length).toBeGreaterThan(10);

    const goodClient = {
      getCode: vi.fn(async () => DSS_FIXED_RUNTIME),
      getStorageAt: vi.fn(async ({ slot }: { slot: Hex }) =>
        slot === "0x0" ? padSlot(PLAYER_ADDR) : padSlot(PLAYER_LAU),
      ),
    } as unknown as Pick<PublicClient, "getCode" | "getStorageAt">;

    const ok = await validateDss(goodClient, PLAYER_DSS, PLAYER_ADDR, PLAYER_LAU);
    expect(ok.ok).toBe(true);
    expect(ok.code).toBe("match");
    expect(ok.ownerMatches).toBe(true);
    expect(ok.lauMatches).toBe(true);

    // Wrong owner slot is refused cleanly
    const wrongOwner = await validateDss(goodClient, PLAYER_DSS, COMP_ADDR, PLAYER_LAU);
    expect(wrongOwner.ok).toBe(false);
    expect(wrongOwner.ownerMatches).toBe(false);
    expect(wrongOwner.reason).toContain("owner");

    // Wrong runtime bytecode is refused cleanly
    const badCodeClient = {
      getCode: vi.fn(async () => "0x60006000fd"),
      getStorageAt: vi.fn(),
    } as unknown as Pick<PublicClient, "getCode" | "getStorageAt">;
    const mismatch = await validateDss(badCodeClient, PLAYER_DSS, PLAYER_ADDR, PLAYER_LAU);
    expect(mismatch.ok).toBe(false);
    expect(mismatch.code).toBe("mismatch");
  });

  it("runs dss_setup (adopt + DRYRUN + deploy) and two-leg dss_snipe strictly via txGate", async () => {
    const dssSetup = PERSONAL_OPS_CHAIN_TOOLS.find((t) => t.name === "dss_setup")!;
    const dssSnipe = PERSONAL_OPS_CHAIN_TOOLS.find((t) => t.name === "dss_snipe")!;
    expect(dssSetup).toBeDefined();
    expect(dssSnipe).toBeDefined();

    const { gate, dryRunSpy, sendSpy } = makeMockGate(PLAYER_DSS);
    let currentAllowance = 0n;
    const mockReadClient = {
      getCode: vi.fn(async () => DSS_FIXED_RUNTIME),
      getStorageAt: vi.fn(async ({ slot }: { slot: Hex }) =>
        slot === "0x0" ? padSlot(PLAYER_ADDR) : padSlot(PLAYER_LAU),
      ),
      getTransactionCount: vi.fn(async () => 7),
      readContract: vi.fn(async () => currentAllowance),
    } as unknown as PublicClient;

    const ctx: AgentToolContext = {
      slotId: "personal",
      rpcUrl: "https://rpc.pulsechain.com",
      wallet: { slot: "player", mode: "B", account: PLAYER_ADDR } as unknown as WalletApi,
      gate,
      registry: null,
      getSnapshot: () =>
        ({
          lau: PLAYER_LAU,
          username: "Pioneer",
        }) as never,
      getWorldContext: () => ({ qingAddress: ILLINOIS_QING }) as never,
      refreshChainAndIdentity: vi.fn(),
      getAvailableTools: () => PERSONAL_OPS_CHAIN_TOOLS,
      getCurrentPlan: () => null,
      setProposedPlan: vi.fn(),
      readClientOverride: mockReadClient,
      sayChatEnabled: false,
      signal: new AbortController().signal,
    };

    // 1. dss_snipe before setup honestly refuses
    const noDss = await dssSnipe.execute({ message: "hi" }, ctx);
    expect(String(noDss["error"])).toContain("dss_setup");

    // 2. dss_setup DRYRUN (default send=false) simulates to:null without calling send
    const dryDeploy = await dssSetup.execute({}, ctx);
    expect(dryDeploy["mode"]).toBe("DRYRUN");
    expect(dryDeploy["path"]).toBe("DEPLOY");
    expect(dryRunSpy).toHaveBeenCalledTimes(1);
    expect(dryRunSpy.mock.calls[0]![0].to).toBeNull();
    expect(sendSpy).not.toHaveBeenCalled();

    // 3. dss_setup SEND deploys, captures contractAddress, validates, and persists
    const sentDeploy = await dssSetup.execute({ send: true }, ctx);
    expect(sentDeploy["dss"]).toBe(PLAYER_DSS);
    expect(getStoredDss(PLAYER_ADDR)?.dss).toBe(PLAYER_DSS);
    expect(sendSpy).toHaveBeenCalledTimes(1);

    // 4. dss_snipe DRYRUN with short allowance previews BOTH legs (approve exact 1 Ⓐ + chatAndSnipe)
    const drySnipe = await dssSnipe.execute({ message: "atomic void line" }, ctx);
    expect(drySnipe["allowanceShort"]).toBe(true);
    expect(Array.isArray(drySnipe["legs"])).toBe(true);
    expect((drySnipe["legs"] as unknown[]).length).toBe(2);

    // 5. dss_snipe SEND submits exact-1-Ⓐ approve first, then DSS.chatAndSnipe
    const sentSnipe = await dssSnipe.execute({ message: "atomic void line", send: true }, ctx);
    expect(sentSnipe["status"]).toBe("sent");
    expect(sendSpy).toHaveBeenCalledTimes(3); // 1 deploy + 1 approve + 1 chatAndSnipe
    const approveCall = sendSpy.mock.calls[1]![0] as GateRequest;
    expect(approveCall.to?.toLowerCase()).toBe(AFFECTION_ADDRESS.toLowerCase());
    expect(approveCall.data.endsWith(AFFECTION_UNIT.toString(16).padStart(64, "0"))).toBe(true);
    const snipeCall = sendSpy.mock.calls[2]![0] as GateRequest;
    expect(snipeCall.to?.toLowerCase()).toBe(PLAYER_DSS.toLowerCase());

    // 6. With sufficient allowance (>= 1e18), dss_snipe skips approve leg
    currentAllowance = AFFECTION_UNIT;
    await dssSnipe.execute({ message: "second line", send: true }, ctx);
    expect(sendSpy).toHaveBeenCalledTimes(4);
  });

  it("exposes companion_dss_setup & companion_dss_snipe ONLY when vault:companion unlocked AND strips them on perception turns", () => {
    const guestTools = buildCompanionTools({ hasUnlockedWallet: false, isPerceptionTurn: false });
    expect(guestTools.some((t) => t.name.includes("dss"))).toBe(false);

    const fullTools = buildCompanionTools({ hasUnlockedWallet: true, isPerceptionTurn: false });
    expect(fullTools.some((t) => t.name === "companion_dss_setup")).toBe(true);
    expect(fullTools.some((t) => t.name === "companion_dss_snipe")).toBe(true);

    const perceptionTools = buildCompanionTools({ hasUnlockedWallet: true, isPerceptionTurn: true });
    expect(perceptionTools.some((t) => t.name.includes("dss"))).toBe(false);

    // Storage isolation between Player and Companion wallets
    setStoredDss(PLAYER_ADDR, { dss: PLAYER_DSS, lau: PLAYER_LAU, txHash: null, source: "import" });
    setStoredDss(COMP_ADDR, { dss: COMP_DSS, lau: COMP_LAU, txHash: null, source: "deploy" });
    expect(getStoredDss(PLAYER_ADDR)?.dss).toBe(PLAYER_DSS);
    expect(getStoredDss(COMP_ADDR)?.dss).toBe(COMP_DSS);
  });
});

// =============================================================================
// 3. AUTOMATIC DEFAULT `C_AUTH` SIGN-IN (PLAYER GUARD + COMPANION WS #2)
// =============================================================================

class MemoryStorage implements StorageLike {
  readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

class MockWs implements WebSocketLike {
  binaryType = "blob";
  readyState = 0;
  onopen: ((ev: unknown) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  readonly sent: Uint8Array[] = [];

  send(data: Uint8Array | ArrayBuffer): void {
    this.sent.push(data instanceof Uint8Array ? new Uint8Array(data) : new Uint8Array(data));
  }

  close(): void {
    this.readyState = 3;
    this.onclose?.({});
  }

  openWelcome(peerId: number): void {
    this.readyState = 1;
    this.onopen?.({});
    const pkt = jsonMsg(S_WELCOME, {
      id: peerId,
      nonce: "c".repeat(32),
      issued: Math.floor(Date.now() / 1000),
      server: "dysnomia",
      v: 1,
      boot: "boot16",
      voice_radius: 40,
      features: ["info", "bump", "events"],
    });
    this.push(pkt);
  }

  push(bytes: Uint8Array): void {
    this.onmessage?.({
      data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    });
  }
}

describe("Session 16 — Automatic Default `C_AUTH` Sign-In (Player Guard & Companion WS #2)", () => {
  it("guards Player Mode A against repeated sign-in nags while respecting explicit Sign Out", () => {
    const guard = new AutoAuthGuard();
    const url = "wss://game.enterdysnomia.com";

    // 1. Fresh online wallet -> auto sign-in allowed ONCE per (host, wallet)
    expect(
      guard.shouldAutoSignIn({
        serverUrl: url,
        walletAddress: PLAYER_ADDR,
        isOnline: true,
        signedInWallet: "",
        isSigning: false,
        isTokenPending: false,
      }),
    ).toBe(true);
    guard.markAutoSignInStarted(url, PLAYER_ADDR);

    // 2. If user declined MetaMask popup, NEVER prompts again automatically in this session!
    expect(
      guard.shouldAutoSignIn({
        serverUrl: url,
        walletAddress: PLAYER_ADDR,
        isOnline: true,
        signedInWallet: "",
        isSigning: false,
        isTokenPending: false,
      }),
    ).toBe(false);

    // 3. Explicit Sign Out suppresses both token restore and auto sign-in
    guard.markExplicitSignOut(PLAYER_ADDR);
    expect(guard.canRestoreSavedToken(PLAYER_ADDR)).toBe(false);

    // 4. Disconnecting/switching wallet resets session state cleanly
    guard.resetForWallet(PLAYER_ADDR);
    expect(guard.canRestoreSavedToken(PLAYER_ADDR)).toBe(true);
    expect(
      guard.shouldAutoSignIn({
        serverUrl: url,
        walletAddress: PLAYER_ADDR,
        isOnline: true,
        signedInWallet: "",
        isSigning: false,
        isTokenPending: false,
      }),
    ).toBe(true);
  });

  it("auto-signs Companion WS #2 via C_AUTH when unlocked+summoned and respects explicit Sign Out", async () => {
    const storage = new MemoryStorage();
    const sockets: MockWs[] = [];
    const signMock = vi.fn(async () => `0x${"ef".repeat(65)}`);

    const ctrl = new CompanionController({
      authStorage: storage,
      clientOptions: {
        createWebSocket: () => {
          const ws = new MockWs();
          sockets.push(ws);
          return ws;
        },
      },
    });

    const ctx: CompanionFrameContext = {
      playerX: 0,
      playerY: 0,
      playerZ: 8,
      playerWireYaw: 0,
      playerQingAddress: ILLINOIS_QING,
      playerQingName: "Illinois Coin QING",
      playerPlace: "territory",
      playerRoomKey: ILLINOIS_QING,
      nav: { solids: [], halfBound: 50, isInterior: false },
      ground: FLAT_INTERIOR_GROUND,
    };

    // Case A: Summon first (guest), then unlock vault:companion while already online -> auto C_AUTH!
    ctrl.summon(ctx, { onlineEnabled: true, serverUrl: "wss://game.enterdysnomia.com" });
    sockets[0]!.openWelcome(101);
    expect(signMock).not.toHaveBeenCalled();

    ctrl.setWalletSigner(COMP_ADDR, signMock);
    await new Promise((r) => setTimeout(r, 15));
    expect(signMock).toHaveBeenCalledTimes(1);
    expect(sockets[0]!.sent.some((p) => p[0] === C_AUTH)).toBe(true);

    // Server accepts S_AUTH
    sockets[0]!.push(
      jsonMsg(S_AUTH, { ok: true, wallet: COMP_ADDR.toLowerCase(), token: "tok-comp-auto" }),
    );
    expect(ctrl.getSnapshot().signedInWallet).toBe(COMP_ADDR.toLowerCase());

    // Case B: Explicit Sign Out disconnects & reconnects as Guest -> MUST NOT auto-sign back in!
    ctrl.signOutServer();
    expect(sockets.length).toBe(2);
    sockets[1]!.openWelcome(102);
    await new Promise((r) => setTimeout(r, 15));
    expect(signMock).toHaveBeenCalledTimes(1); // still 1 — respected explicit Sign Out!
    expect(sockets[1]!.sent.filter((p) => p[0] === C_AUTH)).toHaveLength(0);
    expect(ctrl.getSnapshot().signedInWallet).toBe("");

    // Case C: Saved 24 h token on a fresh controller restores silently without calling signMock
    const storage2 = new MemoryStorage();
    saveAuthToken("wss://game.enterdysnomia.com", COMP_ADDR, "tok-saved-24h", { storage: storage2 });
    const sockets2: MockWs[] = [];
    const signMock2 = vi.fn(async () => `0x${"11".repeat(65)}`);
    const ctrl2 = new CompanionController({
      authStorage: storage2,
      clientOptions: {
        createWebSocket: () => {
          const ws = new MockWs();
          sockets2.push(ws);
          return ws;
        },
      },
    });
    ctrl2.setWalletSigner(COMP_ADDR, signMock2);
    ctrl2.summon(ctx, { onlineEnabled: true, serverUrl: "wss://game.enterdysnomia.com" });
    sockets2[0]!.openWelcome(103);
    await new Promise((r) => setTimeout(r, 15));
    expect(signMock2).not.toHaveBeenCalled();
    const tokPkt = sockets2[0]!.sent.find((p) => p[0] === C_AUTH);
    expect(tokPkt).toBeDefined();
    expect((jsonBody(tokPkt!) as Record<string, unknown>)["token"]).toBe("tok-saved-24h");

    ctrl.destroy();
    ctrl2.destroy();
  });
});
