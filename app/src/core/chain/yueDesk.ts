import {
  encodeFunctionData,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import type { PlayerRegistryEntry } from "@/world/registry";
import { ZERO_ADDRESS, addr } from "./addresses";
import { NEVER_TRADE_ADDRESSES } from "./swap";

/**
 * YUE `Hong` / `Hung` Exchange Desk Reader & Calldata Encoders (`AGENTS.md` §3.12–§3.13).
 *
 * Parity with `dysnomia-game/scripts/chain/yue_exchange.gd` and
 * `dysnomia-ai-core-ng/app/src/chain/{yueDesk,deskMath}.ts`:
 *  - `YUE.Hong(SpendAsset, QingAsset, Amount)` (`0xb3bde122`):
 *      pay `Amount * Rate / 1e18` of Asset into the YUE, receive `Amount` QING tokens from YUE stock.
 *  - `YUE.Hung(QingAsset, ReceiveAsset, Amount)` (`0x518945cd`):
 *      pay `Amount` QING tokens into the YUE, receive `Amount * Rate / 1e18` of Asset from YUE stock.
 *  - Security law from `yue_exchange.gd`: NEVER offer or approve a YUE desk unless
 *    `CHAN.Yan(wallet) === yue` is verified on-chain!
 *  - Every write (`approve`, `Hong`, `Hung`) flows strictly through `txGate`.
 */

export const RATE_UNIT = 10n ** 18n;

const YUE_EXCHANGE_ABI = [
  {
    type: "function",
    name: "GetAssetRate",
    stateMutability: "view",
    inputs: [
      { name: "GwatAsset", type: "address" },
      { name: "Integrative", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "IsValidAsset",
    stateMutability: "view",
    inputs: [
      { name: "GwatAsset", type: "address" },
      { name: "Integrative", type: "address" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "Hong",
    stateMutability: "nonpayable",
    inputs: [
      { name: "SpendAsset", type: "address" },
      { name: "QingAsset", type: "address" },
      { name: "Amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "Hung",
    stateMutability: "nonpayable",
    inputs: [
      { name: "QingAsset", type: "address" },
      { name: "ReceiveAsset", type: "address" },
      { name: "Amount", type: "uint256" },
    ],
    outputs: [],
  },
] as const;

const QING_RATE_ABI = [
  { type: "function", name: "Asset", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  { type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "string" }] },
  {
    type: "function",
    name: "GetMarketRate",
    stateMutability: "view",
    inputs: [{ name: "a", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

const CHAN_YAN_ABI = [
  {
    type: "function",
    name: "Yan",
    stateMutability: "view",
    inputs: [{ name: "a", type: "address" }],
    outputs: [{ name: "", type: "address" }],
  },
] as const;

const ERC20_DESK_ABI = [
  { type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "string" }] },
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint8" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ name: "", type: "uint256" }] },
  {
    type: "function",
    name: "allowance",
    stateMutability: "view",
    inputs: [
      { name: "owner", type: "address" },
      { name: "spender", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

// --- Pure Exchange Math & Calldata Encoders ----------------------------------

export type YueTradeKind = "hong" | "hung";

/** Exact `amount * rate / 1e18` (`deskMath.ts` & `yue_exchange.gd`). */
export function yuePurchaseCost(amountWei: bigint, rateWei: bigint): bigint {
  if (amountWei <= 0n || rateWei <= 0n) return 0n;
  return (amountWei * rateWei) / RATE_UNIT;
}

export interface YueTradeLegs {
  readonly kind: YueTradeKind;
  readonly payToken: Address;
  readonly payAmount: bigint;
  readonly getToken: Address;
  readonly getAmount: bigint;
}

export function computeYueTradeLegs(
  kind: YueTradeKind,
  qing: Address,
  asset: Address,
  qingAmountWei: bigint,
  rateWei: bigint,
): YueTradeLegs {
  const assetCost = yuePurchaseCost(qingAmountWei, rateWei);
  if (kind === "hong") {
    return {
      kind,
      payToken: asset,
      payAmount: assetCost,
      getToken: qing,
      getAmount: qingAmountWei,
    };
  }
  return {
    kind,
    payToken: qing,
    payAmount: qingAmountWei,
    getToken: asset,
    getAmount: assetCost,
  };
}

export function encodeYueHong(
  spendAsset: Address,
  qingAsset: Address,
  amountWei: bigint,
): Hex {
  return encodeFunctionData({
    abi: YUE_EXCHANGE_ABI,
    functionName: "Hong",
    args: [spendAsset, qingAsset, amountWei],
  });
}

export function encodeYueHung(
  qingAsset: Address,
  receiveAsset: Address,
  amountWei: bigint,
): Hex {
  return encodeFunctionData({
    abi: YUE_EXCHANGE_ABI,
    functionName: "Hung",
    args: [qingAsset, receiveAsset, amountWei],
  });
}

export interface YueDeskStock {
  readonly yue: Address;
  readonly ownerWallet: Address;
  readonly isOwn: boolean;
  readonly verified: boolean;
  readonly stockQing: bigint | null;
  readonly stockAsset: bigint | null;
  readonly myAssetAllowance: bigint | null;
  readonly myQingAllowance: bigint | null;
}

/**
 * Picks the verified YUE desk holding the deepest stock of the receive token
 * (`stockQing` for Hong, `stockAsset` for Hung) that covers `needed`. Own YUE
 * wins ties. Unverified YUEs are strictly excluded!
 */
export function pickBestYueDesk(
  desks: readonly YueDeskStock[],
  kind: YueTradeKind,
  neededWei: bigint,
): YueDeskStock | null {
  let best: YueDeskStock | null = null;
  let bestStock = -1n;
  for (const d of desks) {
    if (!d.verified) continue;
    const stock = kind === "hong" ? d.stockQing : d.stockAsset;
    if (stock === null || stock <= 0n || stock < neededWei) continue;
    if (
      best === null ||
      stock > bestStock ||
      (stock === bestStock && d.isOwn && !best.isOwn)
    ) {
      best = d;
      bestStock = stock;
    }
  }
  return best;
}

export interface YueExchangeDeskState {
  readonly qing: Address;
  readonly qingSymbol: string;
  readonly asset: Address;
  readonly assetSymbol: string;
  readonly assetDecimals: number;
  /** `YUE.IsValidAsset(qing, asset)` — ancestor check required by Hong/Hung. */
  readonly pairValid: boolean | null;
  /** `YUE.GetAssetRate(qing, asset)` (0n = no route → `ExchangeRateNotFound`). */
  readonly rate: bigint | null;
  /** `QING.GetMarketRate(asset)`. */
  readonly marketRate: bigint | null;
  /** CHAN.Yan-verified YUE desks with live stock & allowances. */
  readonly desks: readonly YueDeskStock[];
  readonly myQingBalance: bigint | null;
  readonly myAssetBalance: bigint | null;
  readonly blockNumber: bigint | null;
  readonly fetchedAt: number;
  readonly errors: readonly string[];
}

type MulticallResult<T> = { status: "success"; result: T } | { status: "failure"; error: Error };

function ok<T>(r: MulticallResult<T> | undefined): T | null {
  return r && r.status === "success" ? r.result : null;
}

/**
 * Anonymous Multicall3 reader for a territory's YUE Hong/Hung exchange desk.
 * Verifies every candidate YUE via `CHAN.Yan(ownerWallet) === yue` on-chain
 * before exposing it as a spend/approval target.
 */
export async function loadYueExchangeDesk(params: {
  readonly client: PublicClient;
  readonly qing: Address;
  readonly knownPlayers: readonly PlayerRegistryEntry[];
  readonly account: Address | null;
  readonly ownYue: Address | null;
  readonly maxPeers?: number;
}): Promise<YueExchangeDeskState> {
  const { client, qing, knownPlayers, account, ownYue } = params;
  const maxPeers = params.maxPeers ?? 24;

  // Step 1 — Read QING.Asset(), QING.symbol()
  const r0 = (await client.multicall({
    allowFailure: true,
    contracts: [
      { address: qing, abi: QING_RATE_ABI, functionName: "Asset", args: [] as const },
      { address: qing, abi: QING_RATE_ABI, functionName: "symbol", args: [] as const },
    ],
  })) as MulticallResult<unknown>[];

  if (r0.length > 0 && r0.every((r) => r.status === "failure")) {
    const first = r0[0] as { status: "failure"; error: Error };
    throw new Error(`QING asset read failed: ${first.error.message}`);
  }

  const asset = ok<Address>(r0[0] as MulticallResult<Address>);
  const qingSymbol = ok<string>(r0[1] as MulticallResult<string>) ?? "QING";
  if (!asset || asset.toLowerCase() === ZERO_ADDRESS) {
    throw new Error("QING.Asset() returned zero address.");
  }
  if (NEVER_TRADE_ADDRESSES.has(asset.toLowerCase())) {
    throw new Error("This territory's wrapped asset is blocked (published keys).");
  }

  // Step 2 — Collect candidate YUEs (own YUE first + known registry players) & verify via CHAN.Yan
  const candidates: Array<{ readonly yue: Address; readonly wallet: Address; readonly isOwn: boolean }> = [];
  const seen = new Set<string>();
  if (ownYue && account && ownYue.toLowerCase() !== ZERO_ADDRESS) {
    seen.add(ownYue.toLowerCase());
    candidates.push({ yue: ownYue, wallet: account, isOwn: true });
  }
  for (const p of knownPlayers) {
    if (candidates.length >= maxPeers) break;
    const y = p.yue.trim().toLowerCase();
    const w = p.wallet.trim().toLowerCase();
    if (/^0x[0-9a-f]{40}$/.test(y) && /^0x[0-9a-f]{40}$/.test(w) && !seen.has(y)) {
      seen.add(y);
      candidates.push({ yue: y as Address, wallet: w as Address, isOwn: false });
    }
  }

  const verifiedCandidates: Array<{ readonly yue: Address; readonly wallet: Address; readonly isOwn: boolean }> = [];
  if (candidates.length > 0) {
    const yanRes = (await client.multicall({
      allowFailure: true,
      contracts: candidates.map((c) => ({
        address: addr("CHAN"),
        abi: CHAN_YAN_ABI,
        functionName: "Yan" as const,
        args: [c.wallet] as const,
      })),
    })) as MulticallResult<unknown>[];

    if (yanRes.length > 0 && yanRes.every((r) => r.status === "failure")) {
      const first = yanRes[0] as { status: "failure"; error: Error };
      throw new Error(`CHAN.Yan verification failed: ${first.error.message}`);
    }

    for (let i = 0; i < candidates.length; i++) {
      const cand = candidates[i]!;
      const got = ok<Address>(yanRes[i] as MulticallResult<Address>);
      if (got && got.toLowerCase() === cand.yue.toLowerCase()) {
        verifiedCandidates.push(cand);
      }
    }
  }

  const probeYue = verifiedCandidates[0]?.yue ?? null;

  // Step 3 — Read asset meta, market rate, GetAssetRate, IsValidAsset, YUE stocks, wallet balances & allowances
  const r2Contracts: Array<{
    address: Address;
    abi: readonly unknown[];
    functionName: string;
    args: readonly unknown[];
  }> = [
    { address: asset, abi: ERC20_DESK_ABI, functionName: "symbol", args: [] },
    { address: asset, abi: ERC20_DESK_ABI, functionName: "decimals", args: [] },
    { address: qing, abi: QING_RATE_ABI, functionName: "GetMarketRate", args: [asset] },
  ];

  let rateIdx = -1;
  let validIdx = -1;
  if (probeYue) {
    rateIdx = r2Contracts.length;
    r2Contracts.push({
      address: probeYue,
      abi: YUE_EXCHANGE_ABI,
      functionName: "GetAssetRate",
      args: [qing, asset],
    });
    validIdx = r2Contracts.length;
    r2Contracts.push({
      address: probeYue,
      abi: YUE_EXCHANGE_ABI,
      functionName: "IsValidAsset",
      args: [qing, asset],
    });
  }

  const deskSliceStart = r2Contracts.length;
  const perDeskCalls = account ? 4 : 2;
  for (const c of verifiedCandidates) {
    r2Contracts.push({ address: qing, abi: ERC20_DESK_ABI, functionName: "balanceOf", args: [c.yue] });
    r2Contracts.push({ address: asset, abi: ERC20_DESK_ABI, functionName: "balanceOf", args: [c.yue] });
    if (account) {
      r2Contracts.push({
        address: asset,
        abi: ERC20_DESK_ABI,
        functionName: "allowance",
        args: [account, c.yue],
      });
      r2Contracts.push({
        address: qing,
        abi: ERC20_DESK_ABI,
        functionName: "allowance",
        args: [account, c.yue],
      });
    }
  }

  let myQingIdx = -1;
  let myAssetIdx = -1;
  if (account) {
    myQingIdx = r2Contracts.length;
    r2Contracts.push({ address: qing, abi: ERC20_DESK_ABI, functionName: "balanceOf", args: [account] });
    myAssetIdx = r2Contracts.length;
    r2Contracts.push({ address: asset, abi: ERC20_DESK_ABI, functionName: "balanceOf", args: [account] });
  }

  const r2 = (await client.multicall({
    allowFailure: true,
    contracts: r2Contracts as Parameters<PublicClient["multicall"]>[0]["contracts"],
  })) as MulticallResult<unknown>[];

  if (r2.length > 0 && r2.every((r) => r.status === "failure")) {
    const first = r2[0] as { status: "failure"; error: Error };
    throw new Error(`YUE desk Multicall3 failed: ${first.error.message}`);
  }

  const errors: string[] = [];
  const assetSymbol = ok<string>(r2[0] as MulticallResult<string>) ?? "ASSET";
  const decRaw = ok<number | bigint>(r2[1] as MulticallResult<number | bigint>);
  const assetDecimals = decRaw !== null ? Number(decRaw) : 18;
  const marketRate = ok<bigint>(r2[2] as MulticallResult<bigint>);
  const rate = rateIdx >= 0 ? ok<bigint>(r2[rateIdx] as MulticallResult<bigint>) : marketRate;
  const pairValid = validIdx >= 0 ? ok<boolean>(r2[validIdx] as MulticallResult<boolean>) : null;

  const desks: YueDeskStock[] = verifiedCandidates.map((c, i) => {
    const base = deskSliceStart + i * perDeskCalls;
    return {
      yue: c.yue,
      ownerWallet: c.wallet,
      isOwn: c.isOwn,
      verified: true,
      stockQing: ok<bigint>(r2[base] as MulticallResult<bigint>),
      stockAsset: ok<bigint>(r2[base + 1] as MulticallResult<bigint>),
      myAssetAllowance: account ? ok<bigint>(r2[base + 2] as MulticallResult<bigint>) : null,
      myQingAllowance: account ? ok<bigint>(r2[base + 3] as MulticallResult<bigint>) : null,
    };
  });

  // Sort desks: own YUE or highest combined stock first
  desks.sort((a, b) => {
    if (a.isOwn !== b.isOwn) return a.isOwn ? -1 : 1;
    const scoreA = (a.stockQing ?? 0n) + (a.stockAsset ?? 0n);
    const scoreB = (b.stockQing ?? 0n) + (b.stockAsset ?? 0n);
    return scoreB > scoreA ? 1 : scoreB < scoreA ? -1 : 0;
  });

  const blockNumber = await client.getBlockNumber().catch(() => null);
  return {
    qing,
    qingSymbol,
    asset,
    assetSymbol,
    assetDecimals,
    pairValid,
    rate,
    marketRate,
    desks,
    myQingBalance: myQingIdx >= 0 ? ok<bigint>(r2[myQingIdx] as MulticallResult<bigint>) : null,
    myAssetBalance: myAssetIdx >= 0 ? ok<bigint>(r2[myAssetIdx] as MulticallResult<bigint>) : null,
    blockNumber,
    fetchedAt: Date.now(),
    errors,
  };
}
