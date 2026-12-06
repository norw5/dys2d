import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { AFFECTION_ADDRESS, PULSEX_V2_ROUTER, WPLS } from "../src/core/chain/addresses";
import {
  computeMinAmountOut,
  computeReserveAmountOut,
  computeRouteImpactBps,
  encodePulseXSwap,
  parseAmountToDecimals,
} from "../src/core/chain/swap";
import {
  computeYueTradeLegs,
  encodeYueHong,
  encodeYueHung,
  pickBestYueDesk,
  yuePurchaseCost,
  type YueDeskStock,
} from "../src/core/chain/yueDesk";
import { ceilDiv, rankOpportunities, suToPass } from "../src/core/chain/opportunities";

const SAMPLE_QING = "0xd127839b83cbf537c29b7d268c135f745a0da2e8" as Address;
const SAMPLE_ASSET = AFFECTION_ADDRESS;
const SAMPLE_USER = "0x3333333333333333333333333333333333333333" as Address;

describe("Session 7 — PulseX V2, YUE Exchange & Opportunities Radar Math", () => {
  it("computes PulseX V2 AMM output (0.29% fee), slippage minAmountOut & price impact accurately", () => {
    // Verified on-chain in pulsex.gd: getAmountOut(1e6, 1e30, 1e30) === 997_099
    expect(computeReserveAmountOut(1_000_000n, 10n ** 30n, 10n ** 30n)).toBe(997_099n);

    // Slippage floor: 1% (100 bps) off 1000 => 990
    expect(computeMinAmountOut(1000n, 100)).toBe(990n);
    expect(computeMinAmountOut(1000n, 50)).toBe(995n);
    expect(computeMinAmountOut(0n, 100)).toBe(0n);

    // Impact on tiny trade vs giant reserves ≈ 29 bps (0.29% pool fee)
    const out = computeReserveAmountOut(10n ** 18n, 10n ** 26n, 10n ** 26n);
    const impact = computeRouteImpactBps(10n ** 18n, out, [
      { reserveIn: 10n ** 26n, reserveOut: 10n ** 26n },
    ]);
    expect(impact).toBe(29);

    // Decimal parser rejects >decimals digits instead of truncating silently
    expect(parseAmountToDecimals("1.5", 18)).toBe(1_500_000_000_000_000_000n);
    expect(parseAmountToDecimals("0.0001", 2)).toBeNull();
    expect(parseAmountToDecimals("", 18)).toBeNull();
  });

  it("matches exact PulseX V2 Router02 swap selectors", () => {
    const buy = encodePulseXSwap({
      kind: "eth-to-token",
      amountInWei: 10n ** 18n,
      amountOutMinWei: 500n,
      path: [WPLS, SAMPLE_ASSET],
      recipient: SAMPLE_USER,
      deadline: 1_900_000_000n,
    });
    expect(buy.to).toBe(PULSEX_V2_ROUTER);
    expect(buy.value).toBe(10n ** 18n);
    expect(buy.data.slice(0, 10)).toBe("0x7ff36ab5"); // swapExactETHForTokens

    const sell = encodePulseXSwap({
      kind: "token-to-eth",
      amountInWei: 10n ** 18n,
      amountOutMinWei: 500n,
      path: [SAMPLE_ASSET, WPLS],
      recipient: SAMPLE_USER,
      deadline: 1_900_000_000n,
    });
    expect(sell.value).toBe(0n);
    expect(sell.data.slice(0, 10)).toBe("0x18cbafe5"); // swapExactTokensForETH

    const cross = encodePulseXSwap({
      kind: "token-to-token",
      amountInWei: 10n ** 18n,
      amountOutMinWei: 500n,
      path: [SAMPLE_ASSET, WPLS, SAMPLE_QING],
      recipient: SAMPLE_USER,
      deadline: 1_900_000_000n,
    });
    expect(cross.value).toBe(0n);
    expect(cross.data.slice(0, 10)).toBe("0x38ed1739"); // swapExactTokensForTokens
  });

  it("matches exact YUE.Hong / YUE.Hung selectors, rate math & CHAN-verified desk selection", () => {
    expect(encodeYueHong(SAMPLE_ASSET, SAMPLE_QING, 10n ** 18n).slice(0, 10)).toBe("0xb3bde122");
    expect(encodeYueHung(SAMPLE_QING, SAMPLE_ASSET, 10n ** 18n).slice(0, 10)).toBe("0x518945cd");

    // 2 QING at rate 2.5e18 => 5e18 Asset
    const rate = 25n * 10n ** 17n;
    expect(yuePurchaseCost(2n * 10n ** 18n, rate)).toBe(5n * 10n ** 18n);

    const hongLegs = computeYueTradeLegs("hong", SAMPLE_QING, SAMPLE_ASSET, 2n * 10n ** 18n, rate);
    expect(hongLegs.payToken).toBe(SAMPLE_ASSET);
    expect(hongLegs.payAmount).toBe(5n * 10n ** 18n);
    expect(hongLegs.getToken).toBe(SAMPLE_QING);
    expect(hongLegs.getAmount).toBe(2n * 10n ** 18n);

    const hungLegs = computeYueTradeLegs("hung", SAMPLE_QING, SAMPLE_ASSET, 2n * 10n ** 18n, rate);
    expect(hungLegs.payToken).toBe(SAMPLE_QING);
    expect(hungLegs.payAmount).toBe(2n * 10n ** 18n);
    expect(hungLegs.getToken).toBe(SAMPLE_ASSET);
    expect(hungLegs.getAmount).toBe(5n * 10n ** 18n);

    // Desk picker strictly ignores unverified desks and prefers own YUE on tie
    const desks: YueDeskStock[] = [
      {
        yue: "0x00000000000000000000000000000000000000aa" as Address,
        ownerWallet: SAMPLE_USER,
        isOwn: false,
        verified: false, // huge stock, MUST be ignored!
        stockQing: 999n * 10n ** 18n,
        stockAsset: 999n * 10n ** 18n,
        myAssetAllowance: null,
        myQingAllowance: null,
      },
      {
        yue: "0x00000000000000000000000000000000000000bb" as Address,
        ownerWallet: SAMPLE_USER,
        isOwn: false,
        verified: true,
        stockQing: 10n * 10n ** 18n,
        stockAsset: 10n * 10n ** 18n,
        myAssetAllowance: null,
        myQingAllowance: null,
      },
      {
        yue: "0x00000000000000000000000000000000000000cc" as Address,
        ownerWallet: SAMPLE_USER,
        isOwn: true,
        verified: true,
        stockQing: 10n * 10n ** 18n,
        stockAsset: 10n * 10n ** 18n,
        myAssetAllowance: null,
        myQingAllowance: null,
      },
    ];
    expect(pickBestYueDesk(desks, "hong", 5n * 10n ** 18n)?.yue).toBe(
      "0x00000000000000000000000000000000000000cc",
    );
  });

  it("ranks Opportunities Radar by live Ω descending and Su-to-next-tier ascending", () => {
    expect(ceilDiv(10n, 3n)).toBe(4n);
    expect(ceilDiv(9n, 3n)).toBe(3n);
    expect(suToPass(100n, 80n, 10n)).toBe(3n); // need +21 => ceil(21/10) = 3
    expect(suToPass(100n, 101n, 10n)).toBe(0n); // already ahead

    const ranked = rankOpportunities([
      {
        address: "0x01",
        name: "Zero Omega Wild",
        symbol: "ZRO",
        entropy: 1000n,
        fornax: 500n, // Ω = 0 => excluded
        currentHypobar: 0n,
        tier: 0,
        tierName: "Wild",
        reactors: 0,
      },
      {
        address: "0x02",
        name: "High Omega Capital",
        symbol: "CAP",
        entropy: 10n,
        fornax: 50_000n, // Ω = 5000
        currentHypobar: 2_000_000_000n,
        tier: 5,
        tierName: "Capital",
        reactors: 12,
      },
      {
        address: "0x03",
        name: "Near Tier-Up Outpost",
        symbol: "NXT",
        entropy: 10n,
        fornax: 10_000n, // Ω = 1000, needs 10000 - 9500 = 500 => 1 Su to Settlement!
        currentHypobar: 9500n,
        tier: 1,
        tierName: "Outpost",
        reactors: 3,
      },
      {
        address: "0x04",
        name: "Far Outpost",
        symbol: "FAR",
        entropy: 10n,
        fornax: 20_000n, // Ω = 2000, needs 10000 - 1000 = 9000 => 5 Su to Settlement
        currentHypobar: 1000n,
        tier: 1,
        tierName: "Outpost",
        reactors: 1,
      },
    ]);

    expect(ranked.hot.map((x) => x.symbol)).toEqual(["CAP", "FAR", "NXT"]);
    expect(ranked.build.map((x) => x.symbol)).toEqual(["NXT", "FAR"]); // Capital excluded from tier-up
    expect(ranked.build[0]!.suToNextTier).toBe(1n);
    expect(ranked.build[1]!.suToNextTier).toBe(5n);
  });
});
