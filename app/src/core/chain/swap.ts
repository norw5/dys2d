import {
  encodeFunctionData,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import {
  AFFECTION_ADDRESS,
  ERIS_ADDRESS,
  FOMALHAUTE_ADDRESS,
  FORNAX_ADDRESS,
  MULTICALL3,
  PHOBOS_QING_ADDRESS,
  PULSEX_V2_FACTORY,
  PULSEX_V2_ROUTER,
  TETHYS_ADDRESS,
  WPLS,
  ZERO_ADDRESS,
} from "./addresses";

/**
 * PulseX V2 Quote & Calldata Builder for the Swap Hall (`AGENTS.md` §3.12–§3.13).
 *
 * Parity with `dysnomia-game/scripts/chain/pulsex.gd` and
 * `dysnomia-ai-core-ng/app/src/chain/swap.ts`:
 *  - Verifies pinned `PULSEX_V2_ROUTER.factory() === PULSEX_V2_FACTORY` and
 *    `PULSEX_V2_ROUTER.WPLS() === WPLS` on every quote.
 *  - Supports direct pairs (`PLS ↔ Token`, `TokenA ↔ TokenB` direct) AND 2-hop
 *    WPLS routes (`TokenA → WPLS → TokenB`).
 *  - Pure `bigint` slippage (`minAmountOut`), price impact (`impactBps`), and
 *    reserve AMM math (`FEE_NUM = 9971`, `FEE_DEN = 10000` — PulseX 0.29% fee).
 *  - Never offers `PKI_TESTER` (published private keys) and NEVER sends directly
 *    — every approve/swap flows strictly through `txGate`.
 */

export const NATIVE_PLS_ID = "NATIVE_PLS" as const;
export const PULSEX_FEE_NUM = 9971n;
export const PULSEX_FEE_DEN = 10_000n;
export const DEFAULT_SWAP_SLIPPAGE_BPS = 100; // 1.00%
export const DEFAULT_SWAP_DEADLINE_SEC = 1200; // 20 min

/** Tokens never offered on Swap Hall (`contracts.gd`: published keys). */
export const NEVER_TRADE_ADDRESSES = new Set<string>([
  "0x3827e9035d94ad636d006288683ade2294f210a5", // PKI_TESTER
]);

export interface SwapTokenOption {
  readonly id: string; // "NATIVE_PLS" or lowercase ERC-20 address
  readonly address: Address; // WPLS for NATIVE_PLS route legs, else token address
  readonly isNativePls: boolean;
  readonly symbol: string;
  readonly label: string;
  readonly decimals: number;
  readonly tag?: string;
}

export const BASE_SWAP_TOKENS: readonly SwapTokenOption[] = [
  {
    id: NATIVE_PLS_ID,
    address: WPLS,
    isNativePls: true,
    symbol: "PLS",
    label: "Pulse (Native PLS)",
    decimals: 18,
    tag: "NATIVE",
  },
  {
    id: AFFECTION_ADDRESS.toLowerCase(),
    address: AFFECTION_ADDRESS,
    isNativePls: false,
    symbol: "Ⓐ",
    label: "AFFECTION",
    decimals: 18,
    tag: "CORE",
  },
  {
    id: FORNAX_ADDRESS.toLowerCase(),
    address: FORNAX_ADDRESS,
    isNativePls: false,
    symbol: "FORNAX",
    label: "Fornax (Seed · LAU)",
    decimals: 18,
    tag: "SEED",
  },
  {
    id: FOMALHAUTE_ADDRESS.toLowerCase(),
    address: FOMALHAUTE_ADDRESS,
    isNativePls: false,
    symbol: "FOMAL",
    label: "Fomalhaute (Seed · LAU)",
    decimals: 18,
    tag: "SEED",
  },
  {
    id: TETHYS_ADDRESS.toLowerCase(),
    address: TETHYS_ADDRESS,
    isNativePls: false,
    symbol: "CHO",
    label: "Tethys / CHO (Seed)",
    decimals: 18,
    tag: "SEED",
  },
  {
    id: PHOBOS_QING_ADDRESS.toLowerCase(),
    address: PHOBOS_QING_ADDRESS,
    isNativePls: false,
    symbol: "qZů",
    label: "Phobos QING (Seed)",
    decimals: 18,
    tag: "SEED",
  },
  {
    id: ERIS_ADDRESS.toLowerCase(),
    address: ERIS_ADDRESS,
    isNativePls: false,
    symbol: "ERIS",
    label: "Eris SHIO",
    decimals: 18,
    tag: "WELL",
  },
];

/** Builds the territory-aware Swap Hall token list (base + active QING + active QING asset). */
export function buildSwapTokenCatalog(territory?: {
  readonly address: string;
  readonly name: string;
  readonly symbol: string;
  readonly asset?: string | null;
  readonly assetSymbol?: string | null;
  readonly assetDecimals?: number;
} | null): readonly SwapTokenOption[] {
  const list: SwapTokenOption[] = [...BASE_SWAP_TOKENS];
  const seen = new Set(list.map((t) => t.id.toLowerCase()));

  if (territory && /^0x[0-9a-fA-F]{40}$/.test(territory.address)) {
    const qLower = territory.address.toLowerCase();
    if (!seen.has(qLower) && !NEVER_TRADE_ADDRESSES.has(qLower)) {
      seen.add(qLower);
      list.push({
        id: qLower,
        address: territory.address as Address,
        isNativePls: false,
        symbol: territory.symbol || "QING",
        label: `${territory.name} (Territory QING)`,
        decimals: 18,
        tag: "HERE",
      });
    }
    const asset = territory.asset?.trim() ?? "";
    if (
      /^0x[0-9a-fA-F]{40}$/.test(asset) &&
      asset.toLowerCase() !== ZERO_ADDRESS &&
      asset.toLowerCase() !== WPLS.toLowerCase()
    ) {
      const aLower = asset.toLowerCase();
      if (!seen.has(aLower) && !NEVER_TRADE_ADDRESSES.has(aLower)) {
        seen.add(aLower);
        list.push({
          id: aLower,
          address: asset as Address,
          isNativePls: false,
          symbol: territory.assetSymbol || "ASSET",
          label: `${territory.assetSymbol || "Wrapped Asset"} (${territory.name})`,
          decimals: territory.assetDecimals ?? 18,
          tag: "ASSET",
        });
      }
    }
  }
  return list;
}

// --- ABIs --------------------------------------------------------------------

export const PULSEX_ROUTER_ABI = [
  { type: "function", name: "factory", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  { type: "function", name: "WPLS", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  {
    type: "function",
    name: "getAmountsOut",
    stateMutability: "view",
    inputs: [
      { name: "amountIn", type: "uint256" },
      { name: "path", type: "address[]" },
    ],
    outputs: [{ name: "amounts", type: "uint256[]" }],
  },
  {
    type: "function",
    name: "swapExactETHForTokens",
    stateMutability: "payable",
    inputs: [
      { name: "amountOutMin", type: "uint256" },
      { name: "path", type: "address[]" },
      { name: "to", type: "address" },
      { name: "deadline", type: "uint256" },
    ],
    outputs: [{ name: "amounts", type: "uint256[]" }],
  },
  {
    type: "function",
    name: "swapExactTokensForETH",
    stateMutability: "nonpayable",
    inputs: [
      { name: "amountIn", type: "uint256" },
      { name: "amountOutMin", type: "uint256" },
      { name: "path", type: "address[]" },
      { name: "to", type: "address" },
      { name: "deadline", type: "uint256" },
    ],
    outputs: [{ name: "amounts", type: "uint256[]" }],
  },
  {
    type: "function",
    name: "swapExactTokensForTokens",
    stateMutability: "nonpayable",
    inputs: [
      { name: "amountIn", type: "uint256" },
      { name: "amountOutMin", type: "uint256" },
      { name: "path", type: "address[]" },
      { name: "to", type: "address" },
      { name: "deadline", type: "uint256" },
    ],
    outputs: [{ name: "amounts", type: "uint256[]" }],
  },
  {
    type: "function",
    name: "swapExactETHForTokensSupportingFeeOnTransferTokens",
    stateMutability: "payable",
    inputs: [
      { name: "amountOutMin", type: "uint256" },
      { name: "path", type: "address[]" },
      { name: "to", type: "address" },
      { name: "deadline", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "swapExactTokensForETHSupportingFeeOnTransferTokens",
    stateMutability: "nonpayable",
    inputs: [
      { name: "amountIn", type: "uint256" },
      { name: "amountOutMin", type: "uint256" },
      { name: "path", type: "address[]" },
      { name: "to", type: "address" },
      { name: "deadline", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "swapExactTokensForTokensSupportingFeeOnTransferTokens",
    stateMutability: "nonpayable",
    inputs: [
      { name: "amountIn", type: "uint256" },
      { name: "amountOutMin", type: "uint256" },
      { name: "path", type: "address[]" },
      { name: "to", type: "address" },
      { name: "deadline", type: "uint256" },
    ],
    outputs: [],
  },
] as const;

const PULSEX_FACTORY_ABI = [
  {
    type: "function",
    name: "getPair",
    stateMutability: "view",
    inputs: [
      { name: "tokenA", type: "address" },
      { name: "tokenB", type: "address" },
    ],
    outputs: [{ name: "pair", type: "address" }],
  },
] as const;

const PULSEX_PAIR_ABI = [
  { type: "function", name: "token0", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  {
    type: "function",
    name: "getReserves",
    stateMutability: "view",
    inputs: [],
    outputs: [
      { name: "reserve0", type: "uint112" },
      { name: "reserve1", type: "uint112" },
      { name: "blockTimestampLast", type: "uint32" },
    ],
  },
] as const;

const ERC20_SWAP_ABI = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ name: "", type: "uint256" }] },
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint8" }] },
  { type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "string" }] },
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

const MC3_ETH_ABI = [
  { type: "function", name: "getEthBalance", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ name: "", type: "uint256" }] },
] as const;

// --- Pure BigInt Swap Math (`deskMath.ts` + `pulsex.gd` parity) --------------

export function parseAmountToDecimals(input: string, decimals = 18): bigint | null {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 77) return null;
  const t = input.trim().replace(/[,_]/g, "");
  if (t.length === 0 || t === "." || !/^\d*(\.\d*)?$/.test(t)) return null;
  const parts = t.split(".");
  if (parts.length > 2) return null;
  const intPart = parts[0] && parts[0].length > 0 ? parts[0] : "0";
  const fracPart = parts[1] ?? "";
  if (fracPart.length > decimals) return null;
  const fracWei =
    fracPart.length > 0 ? BigInt((fracPart + "0".repeat(decimals)).slice(0, decimals)) : 0n;
  return BigInt(intPart) * 10n ** BigInt(decimals) + fracWei;
}

/** Exact PulseXLibrary.getAmountOut formula (0.29% fee: 9971 / 10000). */
export function computeReserveAmountOut(
  amountInWei: bigint,
  reserveInWei: bigint,
  reserveOutWei: bigint,
): bigint {
  if (amountInWei <= 0n || reserveInWei <= 0n || reserveOutWei <= 0n) return 0n;
  const inFee = amountInWei * PULSEX_FEE_NUM;
  const num = inFee * reserveOutWei;
  const den = reserveInWei * PULSEX_FEE_DEN + inFee;
  return den > 0n ? num / den : 0n;
}

/** Minimum acceptable output after slippage, rounded down: `out * (10000 - bps) / 10000`. */
export function computeMinAmountOut(amountOutWei: bigint, slippageBps: number): bigint {
  if (amountOutWei <= 0n) return 0n;
  const bps = BigInt(Math.max(0, Math.min(5000, Math.trunc(slippageBps))));
  return (amountOutWei * (10_000n - bps)) / 10_000n;
}

/** Price impact in bps across 1 or 2 hops relative to ideal reserve mid-price (includes pool fee). */
export function computeRouteImpactBps(
  amountInWei: bigint,
  amountOutWei: bigint,
  hops: ReadonlyArray<{ readonly reserveIn: bigint; readonly reserveOut: bigint }>,
): number | null {
  if (amountInWei <= 0n || amountOutWei <= 0n || hops.length === 0) return null;
  let ideal = amountInWei;
  for (const h of hops) {
    if (h.reserveIn <= 0n || h.reserveOut <= 0n) return null;
    ideal = (ideal * h.reserveOut) / h.reserveIn;
  }
  if (ideal <= 0n) return null;
  if (amountOutWei >= ideal) return 0;
  const short = ideal - amountOutWei;
  const bps = (short * 10_000n) / ideal;
  return bps > 10_000n ? 10_000 : Number(bps);
}

export function computeSwapDeadline(
  nowSec: number = Math.floor(Date.now() / 1000),
  deadlineSec: number = DEFAULT_SWAP_DEADLINE_SEC,
): bigint {
  const sec = Math.max(60, Math.min(7200, Math.trunc(deadlineSec)));
  return BigInt(Math.trunc(nowSec) + sec);
}

// --- Calldata Encoders -------------------------------------------------------

export type PulseXSwapKind = "eth-to-token" | "token-to-eth" | "token-to-token";

export function encodePulseXSwap(params: {
  readonly kind: PulseXSwapKind;
  readonly amountInWei: bigint;
  readonly amountOutMinWei: bigint;
  readonly path: readonly Address[];
  readonly recipient: Address;
  readonly deadline: bigint;
  readonly feeOnTransfer?: boolean;
}): { readonly to: Address; readonly data: Hex; readonly value: bigint } {
  const fot = params.feeOnTransfer === true;
  if (params.kind === "eth-to-token") {
    return {
      to: PULSEX_V2_ROUTER,
      value: params.amountInWei,
      data: encodeFunctionData({
        abi: PULSEX_ROUTER_ABI,
        functionName: fot
          ? "swapExactETHForTokensSupportingFeeOnTransferTokens"
          : "swapExactETHForTokens",
        args: [params.amountOutMinWei, [...params.path], params.recipient, params.deadline],
      }),
    };
  }
  if (params.kind === "token-to-eth") {
    return {
      to: PULSEX_V2_ROUTER,
      value: 0n,
      data: encodeFunctionData({
        abi: PULSEX_ROUTER_ABI,
        functionName: fot
          ? "swapExactTokensForETHSupportingFeeOnTransferTokens"
          : "swapExactTokensForETH",
        args: [
          params.amountInWei,
          params.amountOutMinWei,
          [...params.path],
          params.recipient,
          params.deadline,
        ],
      }),
    };
  }
  return {
    to: PULSEX_V2_ROUTER,
    value: 0n,
    data: encodeFunctionData({
      abi: PULSEX_ROUTER_ABI,
      functionName: fot
        ? "swapExactTokensForTokensSupportingFeeOnTransferTokens"
        : "swapExactTokensForTokens",
      args: [
        params.amountInWei,
        params.amountOutMinWei,
        [...params.path],
        params.recipient,
        params.deadline,
      ],
    }),
  };
}

// --- Live Anonymous Multicall3 Quote Reader ----------------------------------

type MulticallResult<T> = { status: "success"; result: T } | { status: "failure"; error: Error };

function ok<T>(r: MulticallResult<T> | undefined): T | null {
  return r && r.status === "success" ? r.result : null;
}

export interface PulseXQuoteResult {
  readonly kind: PulseXSwapKind;
  readonly tokenIn: SwapTokenOption;
  readonly tokenOut: SwapTokenOption;
  readonly path: readonly Address[];
  readonly routeLabel: string;
  readonly amountInWei: bigint;
  readonly amountOutWei: bigint;
  readonly minAmountOutWei: bigint;
  readonly slippageBps: number;
  readonly priceImpactBps: number | null;
  readonly hopReserves: ReadonlyArray<{
    readonly pair: Address;
    readonly reserveIn: bigint;
    readonly reserveOut: bigint;
  }>;
  readonly walletInBalance: bigint | null;
  readonly walletOutBalance: bigint | null;
  readonly routerAllowance: bigint | null;
  readonly needsApprove: boolean;
  readonly blockNumber: bigint | null;
  readonly fetchedAt: number;
}

export async function loadPulseXQuote(params: {
  readonly client: PublicClient;
  readonly tokenIn: SwapTokenOption;
  readonly tokenOut: SwapTokenOption;
  readonly amountInWei: bigint;
  readonly slippageBps: number;
  readonly account: Address | null;
}): Promise<PulseXQuoteResult> {
  const { client, tokenIn, tokenOut, amountInWei, slippageBps, account } = params;
  if (amountInWei <= 0n) throw new Error("Enter an input amount > 0.");
  if (tokenIn.id === tokenOut.id) throw new Error("Choose two different tokens.");
  if (
    NEVER_TRADE_ADDRESSES.has(tokenIn.address.toLowerCase()) ||
    NEVER_TRADE_ADDRESSES.has(tokenOut.address.toLowerCase())
  ) {
    throw new Error("This token is blocked from trading (published keys).");
  }

  const kind: PulseXSwapKind = tokenIn.isNativePls
    ? "eth-to-token"
    : tokenOut.isNativePls
      ? "token-to-eth"
      : "token-to-token";

  const directPath: readonly Address[] = [tokenIn.address, tokenOut.address];
  const needsTwoHopCheck =
    kind === "token-to-token" &&
    tokenIn.address.toLowerCase() !== WPLS.toLowerCase() &&
    tokenOut.address.toLowerCase() !== WPLS.toLowerCase();

  // Round 1 — Verify pinned router identity + find pairs + live decimals/balances/allowance
  const r1Contracts: Array<{
    address: Address;
    abi: readonly unknown[];
    functionName: string;
    args: readonly unknown[];
  }> = [
    { address: PULSEX_V2_ROUTER, abi: PULSEX_ROUTER_ABI, functionName: "factory", args: [] },
    { address: PULSEX_V2_ROUTER, abi: PULSEX_ROUTER_ABI, functionName: "WPLS", args: [] },
    {
      address: PULSEX_V2_FACTORY,
      abi: PULSEX_FACTORY_ABI,
      functionName: "getPair",
      args: [tokenIn.address, tokenOut.address],
    },
  ];

  let hopPairAIdx = -1;
  let hopPairBIdx = -1;
  if (needsTwoHopCheck) {
    hopPairAIdx = r1Contracts.length;
    r1Contracts.push({
      address: PULSEX_V2_FACTORY,
      abi: PULSEX_FACTORY_ABI,
      functionName: "getPair",
      args: [tokenIn.address, WPLS],
    });
    hopPairBIdx = r1Contracts.length;
    r1Contracts.push({
      address: PULSEX_V2_FACTORY,
      abi: PULSEX_FACTORY_ABI,
      functionName: "getPair",
      args: [WPLS, tokenOut.address],
    });
  }

  let balInIdx = -1;
  let balOutIdx = -1;
  let allowIdx = -1;
  if (account) {
    balInIdx = r1Contracts.length;
    r1Contracts.push(
      tokenIn.isNativePls
        ? { address: MULTICALL3, abi: MC3_ETH_ABI, functionName: "getEthBalance", args: [account] }
        : { address: tokenIn.address, abi: ERC20_SWAP_ABI, functionName: "balanceOf", args: [account] },
    );
    balOutIdx = r1Contracts.length;
    r1Contracts.push(
      tokenOut.isNativePls
        ? { address: MULTICALL3, abi: MC3_ETH_ABI, functionName: "getEthBalance", args: [account] }
        : { address: tokenOut.address, abi: ERC20_SWAP_ABI, functionName: "balanceOf", args: [account] },
    );
    if (!tokenIn.isNativePls) {
      allowIdx = r1Contracts.length;
      r1Contracts.push({
        address: tokenIn.address,
        abi: ERC20_SWAP_ABI,
        functionName: "allowance",
        args: [account, PULSEX_V2_ROUTER],
      });
    }
  }

  const r1 = (await client.multicall({
    allowFailure: true,
    contracts: r1Contracts as Parameters<PublicClient["multicall"]>[0]["contracts"],
  })) as MulticallResult<unknown>[];

  if (r1.length > 0 && r1.every((r) => r.status === "failure")) {
    const first = r1[0] as { status: "failure"; error: Error };
    throw new Error(`PulseX RPC read failed: ${first.error.message}`);
  }

  const routerFactory = ok<Address>(r1[0] as MulticallResult<Address>);
  const routerWpls = ok<Address>(r1[1] as MulticallResult<Address>);
  if (!routerFactory || !routerWpls) {
    throw new Error("PulseX V2 router identity check failed.");
  }
  if (
    routerFactory.toLowerCase() !== PULSEX_V2_FACTORY.toLowerCase() ||
    routerWpls.toLowerCase() !== WPLS.toLowerCase()
  ) {
    throw new Error("PulseX V2 router factory/WPLS pin mismatch — refusing to quote.");
  }

  const directPairRaw = ok<Address>(r1[2] as MulticallResult<Address>);
  const hasDirectPair = directPairRaw !== null && directPairRaw.toLowerCase() !== ZERO_ADDRESS;
  const hopPairA =
    hopPairAIdx >= 0 ? ok<Address>(r1[hopPairAIdx] as MulticallResult<Address>) : null;
  const hopPairB =
    hopPairBIdx >= 0 ? ok<Address>(r1[hopPairBIdx] as MulticallResult<Address>) : null;
  const hasWplsRoute =
    hopPairA !== null &&
    hopPairA.toLowerCase() !== ZERO_ADDRESS &&
    hopPairB !== null &&
    hopPairB.toLowerCase() !== ZERO_ADDRESS;

  const candidateRoutes: Array<{
    readonly path: readonly Address[];
    readonly pairs: readonly Address[];
    readonly label: string;
  }> = [];

  if (hasDirectPair && directPairRaw) {
    candidateRoutes.push({
      path: directPath,
      pairs: [directPairRaw],
      label: `${tokenIn.symbol} → ${tokenOut.symbol} (Direct V2)`,
    });
  }
  if (hasWplsRoute && hopPairA && hopPairB) {
    candidateRoutes.push({
      path: [tokenIn.address, WPLS, tokenOut.address],
      pairs: [hopPairA, hopPairB],
      label: `${tokenIn.symbol} → WPLS → ${tokenOut.symbol} (2-Hop V2)`,
    });
  }

  if (candidateRoutes.length === 0) {
    throw new Error(
      `No PulseX V2 liquidity pool found for ${tokenIn.symbol} → ${tokenOut.symbol}.`,
    );
  }

  // Round 2 — Query getAmountsOut + pair reserves for every candidate route
  const r2Contracts: Array<{
    address: Address;
    abi: readonly unknown[];
    functionName: string;
    args: readonly unknown[];
  }> = [];

  const routeSlices: Array<{
    readonly amountsIdx: number;
    readonly pairIndices: Array<{ readonly token0Idx: number; readonly reservesIdx: number; readonly pair: Address }>;
  }> = [];

  for (const cand of candidateRoutes) {
    const amountsIdx = r2Contracts.length;
    r2Contracts.push({
      address: PULSEX_V2_ROUTER,
      abi: PULSEX_ROUTER_ABI,
      functionName: "getAmountsOut",
      args: [amountInWei, [...cand.path]],
    });
    const pairIndices: Array<{ token0Idx: number; reservesIdx: number; pair: Address }> = [];
    for (const p of cand.pairs) {
      const token0Idx = r2Contracts.length;
      r2Contracts.push({ address: p, abi: PULSEX_PAIR_ABI, functionName: "token0", args: [] });
      const reservesIdx = r2Contracts.length;
      r2Contracts.push({ address: p, abi: PULSEX_PAIR_ABI, functionName: "getReserves", args: [] });
      pairIndices.push({ token0Idx, reservesIdx, pair: p });
    }
    routeSlices.push({ amountsIdx, pairIndices });
  }

  const r2 = (await client.multicall({
    allowFailure: true,
    contracts: r2Contracts as Parameters<PublicClient["multicall"]>[0]["contracts"],
  })) as MulticallResult<unknown>[];

  // Pick candidate route returning the highest output amount
  let bestIdx = -1;
  let bestOut = 0n;
  for (let i = 0; i < candidateRoutes.length; i++) {
    const slice = routeSlices[i]!;
    const amounts = ok<readonly bigint[]>(r2[slice.amountsIdx] as MulticallResult<readonly bigint[]>);
    if (!amounts || amounts.length !== candidateRoutes[i]!.path.length) continue;
    const out = amounts[amounts.length - 1] ?? 0n;
    if (out > bestOut) {
      bestOut = out;
      bestIdx = i;
    }
  }

  if (bestIdx < 0 || bestOut <= 0n) {
    throw new Error(
      `PulseX V2 quote returned 0 output (empty or insufficient liquidity for ${tokenIn.symbol} → ${tokenOut.symbol}).`,
    );
  }

  const chosen = candidateRoutes[bestIdx]!;
  const chosenSlice = routeSlices[bestIdx]!;
  const hopReserves: Array<{ pair: Address; reserveIn: bigint; reserveOut: bigint }> = [];
  for (let h = 0; h < chosenSlice.pairIndices.length; h++) {
    const pi = chosenSlice.pairIndices[h]!;
    const t0 = ok<Address>(r2[pi.token0Idx] as MulticallResult<Address>);
    const res = ok<readonly [bigint, bigint, number]>(
      r2[pi.reservesIdx] as MulticallResult<readonly [bigint, bigint, number]>,
    );
    if (t0 && res) {
      const hopInAddr = chosen.path[h]!.toLowerCase();
      const inIs0 = t0.toLowerCase() === hopInAddr;
      hopReserves.push({
        pair: pi.pair,
        reserveIn: inIs0 ? res[0] : res[1],
        reserveOut: inIs0 ? res[1] : res[0],
      });
    }
  }

  const walletInBalance = balInIdx >= 0 ? ok<bigint>(r1[balInIdx] as MulticallResult<bigint>) : null;
  const walletOutBalance = balOutIdx >= 0 ? ok<bigint>(r1[balOutIdx] as MulticallResult<bigint>) : null;
  const routerAllowance = allowIdx >= 0 ? ok<bigint>(r1[allowIdx] as MulticallResult<bigint>) : null;
  const needsApprove =
    !tokenIn.isNativePls && routerAllowance !== null && routerAllowance < amountInWei;

  const blockNumber = await client.getBlockNumber().catch(() => null);
  return {
    kind,
    tokenIn,
    tokenOut,
    path: chosen.path,
    routeLabel: chosen.label,
    amountInWei,
    amountOutWei: bestOut,
    minAmountOutWei: computeMinAmountOut(bestOut, slippageBps),
    slippageBps,
    priceImpactBps: computeRouteImpactBps(amountInWei, bestOut, hopReserves),
    hopReserves,
    walletInBalance,
    walletOutBalance,
    routerAllowance,
    needsApprove,
    blockNumber,
    fetchedAt: Date.now(),
  };
}
