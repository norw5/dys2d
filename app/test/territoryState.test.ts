import { describe, expect, it, vi } from "vitest";
import type { Address, PublicClient } from "viem";
import { fmtAmt, fmtCompactWei } from "@/core/chain/identity";
import {
  evaluateRoomDoor,
  loadTerritoryLiveState,
  rankLiveBoard,
} from "@/core/chain/territoryState";
import type { TerritoryRecord } from "@/world/registry";

const TEST_QING = "0xd127839b83cbf537c29b7d268c135f745a0da2e8" as Address;
const TEST_ASSET = "0x24f0154c1dce548adf15da2098fdd8b8a3b8151d" as Address;
const TEST_WALLET = "0x18f621662d6a1f23700ea32d146b32195dc33111" as Address;
const TEST_LAU = "0x2222222222222222222222222222222222222222" as Address;
const TEST_YUE = "0x59b1053f656ed839d3cd9587b6364cd7e86207dd" as Address;

const SAMPLE_TERRITORY: TerritoryRecord = {
  address: TEST_QING,
  asset: TEST_ASSET,
  block: 22_900_000,
  bouncer_divisor: "25",
  cover_charge: "0",
  creator: TEST_WALLET,
  entropy: "1000000000000",
  gwat: false,
  lat: 12.34,
  lat_word: "0x01",
  lon: -56.78,
  lon_word: "0x02",
  name: "Illinois Coin QING",
  symbol: "qILL",
  waat: "123456",
};

describe("Live TerritoryState board ranking, tier math & Room Door rules", () => {
  it("ranks YUE.Bar(QING) descending, filters zeros, tags YOU, and recomputes Development tier", () => {
    const ranked = rankLiveBoard(
      [
        {
          wallet: "0x00000000000000000000000000000000000000aa",
          yue: "0x00000000000000000000000000000000000001aa",
          hypobar: 0n,
          epibar: 0n,
        },
        {
          wallet: "0x00000000000000000000000000000000000000bb",
          yue: "0x00000000000000000000000000000000000001bb",
          hypobar: 500_000_000n,
          epibar: 100_000n,
        },
        {
          wallet: TEST_WALLET,
          yue: TEST_YUE,
          hypobar: 2_500_000_000n,
          epibar: 9_000_000_000n,
        },
      ],
      {
        blockNumber: 28_600_000,
        myWallet: TEST_WALLET,
        resolveName: (w) => (w === TEST_WALLET ? "enteh" : "alice"),
      },
    );

    expect(ranked.reactors).toBe(2);
    expect(ranked.board[0]!.wallet).toBe(TEST_WALLET);
    expect(ranked.board[0]!.rank).toBe(1);
    expect(ranked.board[0]!.isSelf).toBe(true);
    expect(ranked.barEntries[0]!.label).toBe("#1 enteh (YOU)");
    expect(ranked.barEntries[1]!.label).toBe("#2 alice");

    // Total Hypobar = 3,000,000,000 >= 10^9 -> Tier 5 Capital!
    expect(ranked.totalHypobar).toBe(3_000_000_000n);
    expect(ranked.liveDevelopment.tier).toBe(5);
    expect(ranked.liveDevelopment.tierName).toBe("Capital");
    expect(ranked.liveDevelopment.source).toBe("live");
    expect(ranked.liveDevelopment.block).toBe(28_600_000);
    expect(ranked.liveDevelopment.energy).toBeGreaterThan(0.8);
  });

  it("enforces exact Room Door rules: allowance must be STRICTLY GREATER than cover (cover + 1 wei)", () => {
    const cover = 100n * 10n ** 18n;

    // 1. Open door (0 cover) -> admitted even if Admitted() unread/false
    const openDoor = evaluateRoomDoor({
      qing: TEST_QING,
      coverCharge: 0n,
      asset: TEST_ASSET,
      assetSymbol: "AFF",
      assetDecimals: 18,
      totalSupply: 0n,
      bouncerDivisor: 25,
      gwat: false,
      noCrows: false,
      marketRateAffection: null,
      marketRateKnown: false,
      admitted: false,
      walletAssetBalance: 0n,
      walletAssetAllowance: 0n,
      myQingBalance: 0n,
      myBouncer: false,
      myOwner: false,
      lau: TEST_LAU,
      isBanned: false,
    });
    expect(openDoor.hasCover).toBe(false);
    expect(openDoor.admitted).toBe(true);
    expect(openDoor.joinSteps).toHaveLength(0);

    // 2. Allowance EQUAL to cover -> MUST still approve cover + 1 wei!
    const exactAllowance = evaluateRoomDoor({
      qing: TEST_QING,
      coverCharge: cover,
      asset: TEST_ASSET,
      assetSymbol: "AFF",
      assetDecimals: 18,
      totalSupply: 0n,
      bouncerDivisor: 25,
      gwat: false,
      noCrows: false,
      marketRateAffection: null,
      marketRateKnown: false,
      admitted: false,
      walletAssetBalance: cover * 2n,
      walletAssetAllowance: cover,
      myQingBalance: 0n,
      myBouncer: false,
      myOwner: false,
      lau: TEST_LAU,
      isBanned: false,
    });
    expect(exactAllowance.hasCover).toBe(true);
    expect(exactAllowance.needsApprove).toBe(true);
    expect(exactAllowance.approveAmount).toBe(cover + 1n);
    expect(exactAllowance.joinSteps).toHaveLength(2);
    expect(exactAllowance.joinSteps[0]!.kind).toBe("approve");
    expect(exactAllowance.joinSteps[1]!.kind).toBe("join");

    // 3. Allowance = cover + 1 wei -> skip approve, 1 Join step only
    const enoughAllowance = evaluateRoomDoor({
      ...exactAllowance,
      walletAssetAllowance: cover + 1n,
      lau: TEST_LAU,
      isBanned: false,
    });
    expect(enoughAllowance.needsApprove).toBe(false);
    expect(enoughAllowance.joinSteps).toHaveLength(1);
    expect(enoughAllowance.joinSteps[0]!.kind).toBe("join");

    // 4. WITHOUT ban -> zero join steps + explicit blocker
    const bannedDoor = evaluateRoomDoor({
      ...exactAllowance,
      lau: TEST_LAU,
      isBanned: true,
    });
    expect(bannedDoor.joinSteps).toHaveLength(0);
    expect(bannedDoor.chatBlocker).toMatch(/WITHOUT/i);
  });

  it("loads Wells, Omega, Door & deduped BarColumns via Multicall3 and fails fast on dead RPC", async () => {
    const multicall = vi
      .fn()
      // Round 1: 3 Wells + 7 QING reads + 1 player YUE.Bar
      .mockResolvedValueOnce([
        { status: "success", result: 5_000_000_000_000_000n }, // Fornax
        { status: "success", result: 2_000_000_000_000_000_000n }, // Eris
        { status: "success", result: 9_000_000_000_000n }, // Tethys
        { status: "success", result: 0n }, // CoverCharge
        { status: "success", result: TEST_ASSET }, // Asset
        { status: "success", result: 1_000_000n }, // totalSupply
        { status: "success", result: 25 }, // BouncerDivisor
        { status: "success", result: false }, // GWAT
        { status: "success", result: false }, // NoCROWS
        { status: "failure", error: new Error("MarketRateNotFound(0x24f0...)") }, // tolerated!
        { status: "success", result: [120_000n, 50_000n] as const }, // YUE.Bar
      ])
      // Round 2: symbol, decimals, assetBal, assetAllow, admitted, qingBal, bouncer, owner, bouncer(LAU)
      .mockResolvedValueOnce([
        { status: "success", result: "AFF" },
        { status: "success", result: 18 },
        { status: "success", result: 10n ** 18n },
        { status: "success", result: 0n },
        { status: "success", result: true },
        { status: "success", result: 0n },
        { status: "success", result: true },
        { status: "success", result: false },
        { status: "success", result: false },
      ]);

    const mockClient = {
      multicall,
      getBlockNumber: vi.fn().mockResolvedValue(28_650_123n),
    } as unknown as PublicClient;

    const live = await loadTerritoryLiveState(
      mockClient,
      SAMPLE_TERRITORY,
      [{ wallet: TEST_WALLET, yue: TEST_YUE, last: 28_000_000 }],
      {
        account: TEST_WALLET,
        lau: TEST_LAU,
        yue: TEST_YUE, // same as in knownPlayers -> must dedupe to 1 call!
      },
    );

    expect(live.status).toBe("ok");
    expect(live.playersPolled).toBe(1);
    expect(live.fornax).toBe(5_000_000_000_000_000n);
    // Omega = 5_000_000_000_000_000 / 1_000_000_000_000 = 5_000
    expect(live.omega).toBe(5_000n);
    // Dione = 9_000_000_000_000 / 1_000_000_000_000 = 9
    expect(live.dione).toBe(9n);
    expect(live.errors).toHaveLength(0); // MarketRateNotFound is NOT an error!
    expect(live.liveDevelopment?.tier).toBe(2); // 120,000 Hypobar -> Settlement (Tier II)
    expect(live.door?.assetSymbol).toBe("AFF");
    expect(live.door?.myBouncer).toBe(true);

    // Dead RPC: all-failed Multicall MUST throw (Truth Contract)
    const deadClient = {
      multicall: vi.fn().mockResolvedValue([
        { status: "failure", error: new Error("HTTP 503") },
        { status: "failure", error: new Error("HTTP 503") },
      ]),
      getBlockNumber: vi.fn().mockRejectedValue(new Error("HTTP 503")),
    } as unknown as PublicClient;

    await expect(loadTerritoryLiveState(deadClient, SAMPLE_TERRITORY, [])).rejects.toThrow(
      /Multicall3 failed/i,
    );
  });

  it("formats compact token and wei amounts cleanly", () => {
    expect(fmtAmt(0n)).toBe("0");
    expect(fmtAmt(1_234_500_000_000_000_000_000n, 18, 2)).toBe("1,234.5");
    expect(fmtCompactWei(0n)).toBe("0");
    expect(fmtCompactWei(1_420_000n * 10n ** 18n)).toBe("1.42M");
    expect(fmtCompactWei(10n ** 12n)).toBe("<0.001");
  });
});
