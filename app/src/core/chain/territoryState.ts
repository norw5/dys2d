import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { encodeFunctionData, type Address, type Hex, type PublicClient } from "viem";
import { shortWallet } from "@/net/proto";
import type { BarBoardEntry } from "@/world/coreLayout";
import { coerceBigInt } from "@/world/deepField";
import {
  Development,
  type PlayerRegistryEntry,
  type TerritoryDevelopment,
  type TerritoryRecord,
} from "@/world/registry";
import {
  AFFECTION_ADDRESS,
  ERIS_ADDRESS,
  FORNAX_ADDRESS,
  TETHYS_ADDRESS,
  ZERO_ADDRESS,
} from "./addresses";
import { makeResilientReadClient } from "./client";
import { fmtAmt } from "./identity";

/**
 * Live PulseChain `TerritoryState` + `RoomState` + `BarColumns` Multicall3 reader
 * — exact parity with `dysnomia-game/scripts/state/{territory_state,room_state}.gd`
 * and `dysnomia-ai-core-ng/app/src/chain/venueState.ts`.
 *
 * Truth Contract (AGENTS.md §3.12):
 *  - Loading (`status === "loading"` → `"…"`), empty/zero (`0n` → `"0"`), and
 *    RPC failed (`status === "error"` / `null` → `"—"`) are strictly distinct.
 *  - All-failed Multicall throws rather than rendering fake zeros.
 *  - Live `BarColumns` automatically upgrades `buildCoreLayout(..., liveBoard)`
 *    from snapshot silhouettes (`isLiveBoard = false`) to chain-verified towers
 *    (`isLiveBoard = true`) and real-time Hypobar/Epibar tier elevation!
 */

const erc20ReadAbi = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "a", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "symbol",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "string" }],
  },
  {
    type: "function",
    name: "decimals",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint8" }],
  },
  {
    type: "function",
    name: "allowance",
    stateMutability: "view",
    inputs: [
      { name: "owner", type: "address" },
      { name: "spender", type: "address" },
    ],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "value", type: "uint256" },
    ],
    outputs: [{ type: "bool" }],
  },
] as const;

const qingStateAbi = [
  { type: "function", name: "CoverCharge", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "Asset", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "totalSupply", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "BouncerDivisor", stateMutability: "view", inputs: [], outputs: [{ type: "uint16" }] },
  { type: "function", name: "GWAT", stateMutability: "view", inputs: [], outputs: [{ type: "bool" }] },
  { type: "function", name: "NoCROWS", stateMutability: "view", inputs: [], outputs: [{ type: "bool" }] },
  {
    type: "function",
    name: "GetMarketRate",
    stateMutability: "view",
    inputs: [{ name: "a", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "Admitted",
    stateMutability: "view",
    inputs: [{ name: "a", type: "address" }],
    outputs: [{ type: "bool" }],
  },
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "a", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "bouncer",
    stateMutability: "view",
    inputs: [{ name: "a", type: "address" }],
    outputs: [{ type: "bool" }],
  },
  {
    type: "function",
    name: "owner",
    stateMutability: "view",
    inputs: [{ name: "a", type: "address" }],
    outputs: [{ type: "bool" }],
  },
  {
    type: "function",
    name: "Join",
    stateMutability: "nonpayable",
    inputs: [{ name: "UserToken", type: "address" }],
    outputs: [],
  },
] as const;

const yueBarAbi = [
  {
    type: "function",
    name: "Bar",
    stateMutability: "view",
    inputs: [{ name: "qing", type: "address" }],
    outputs: [{ type: "uint256" }, { type: "uint256" }],
  },
] as const;

export interface LiveBoardInputRow {
  readonly wallet: string;
  readonly yue: string;
  readonly hypobar: bigint;
  readonly epibar: bigint;
}

export interface LiveBoardRow extends LiveBoardInputRow {
  readonly rank: number; // 1-based
  readonly displayName: string;
  readonly isSelf: boolean;
}

export interface RoomJoinStep {
  readonly kind: "approve" | "join";
  readonly label: string;
  readonly to: Address;
  readonly data: Hex;
}

export interface RoomDoorState {
  readonly qing: Address;
  readonly coverCharge: bigint | null;
  readonly asset: Address | null;
  readonly assetSymbol: string | null;
  readonly assetDecimals: number;
  readonly totalSupply: bigint | null;
  readonly bouncerDivisor: number | null;
  readonly gwat: boolean | null;
  readonly noCrows: boolean | null;
  readonly marketRateAffection: bigint | null;
  readonly marketRateKnown: boolean;
  /** Personal admission & balances (populated when wallet/LAU is connected). */
  readonly admitted: boolean | null;
  readonly walletAssetBalance: bigint | null;
  readonly walletAssetAllowance: bigint | null;
  readonly myQingBalance: bigint | null;
  readonly myBouncer: boolean | null;
  readonly myOwner: boolean | null;
  readonly hasCover: boolean;
  /** Exact `room_state.gd` law: Join needs allowance STRICTLY GREATER than cover! */
  readonly needsApprove: boolean;
  readonly approveAmount: bigint;
  readonly canAfford: boolean | null;
  readonly chatBlocker: string;
  readonly joinSteps: readonly RoomJoinStep[];
}

export type TerritoryStateStatus = "idle" | "loading" | "ok" | "error";

export interface TerritoryLiveState {
  readonly status: TerritoryStateStatus;
  readonly qing: Address;
  readonly blockNumber: bigint | null;
  readonly fetchedAt: number;
  readonly error: string | null;
  /** Reservoir balances held by the QING contract. */
  readonly fornax: bigint | null;
  readonly eris: bigint | null;
  readonly tethys: bigint | null;
  /** Ω = ⌊Fornax(QING) / Entropy(QING)⌋ (Hypobar added per Su here). */
  readonly omega: bigint | null;
  /** Dione = ⌊Tethys(QING) / Entropy(QING)⌋. */
  readonly dione: bigint | null;
  /** Board totals & ranked player list (`YUE.Bar(QING)` across known players + connected YUE). */
  readonly totalHypobar: bigint;
  readonly totalEpibar: bigint;
  readonly reactors: number;
  readonly playersPolled: number;
  readonly boardFailedReads: number;
  readonly board: readonly LiveBoardRow[];
  readonly barEntries: readonly BarBoardEntry[];
  /** Live recomputed Development tier (`source: "live"`), or `null` when unread/error. */
  readonly liveDevelopment: TerritoryDevelopment | null;
  readonly door: RoomDoorState | null;
  readonly errors: readonly string[];
}

type MulticallResult<T> = { status: "success"; result: T } | { status: "failure"; error: Error };

function ok<T>(r: MulticallResult<T> | undefined): T | null {
  return r && r.status === "success" ? r.result : null;
}

function isMarketRateNotFound(r: MulticallResult<unknown> | undefined): boolean {
  if (!r || r.status !== "failure") return false;
  const msg = r.error.message ?? "";
  return msg.includes("MarketRateNotFound") || msg.includes("0x90b23441") || msg.includes("0x2ef7bb30");
}

// --- Pure Board Ranking & Live Development Tier Computation ------------------

export interface RankedBoardResult {
  readonly board: readonly LiveBoardRow[];
  readonly barEntries: readonly BarBoardEntry[];
  readonly totalHypobar: bigint;
  readonly totalEpibar: bigint;
  readonly reactors: number;
  readonly liveDevelopment: TerritoryDevelopment;
}

/**
 * Pure: ranks `YUE.Bar(QING)` rows descending by Hypobar (tie-break Epibar, wallet),
 * builds `BarBoardEntry[]` for `buildCoreLayout`, and recomputes real-time
 * `TerritoryDevelopment` (Tier 0 Wild .. Tier 5 Capital + Epibar energy).
 */
export function rankLiveBoard(
  rows: readonly LiveBoardInputRow[],
  options: {
    readonly blockNumber?: number;
    readonly myWallet?: string | null;
    readonly resolveName?: (wallet: string) => string;
  } = {},
): RankedBoardResult {
  const me = (options.myWallet ?? "").trim().toLowerCase();
  const resolveName = options.resolveName ?? ((w: string) => shortWallet(w));

  let totalHypobar = 0n;
  let totalEpibar = 0n;
  const active: LiveBoardInputRow[] = [];

  for (const r of rows) {
    totalHypobar += r.hypobar;
    totalEpibar += r.epibar;
    if (r.hypobar > 0n || r.epibar > 0n) {
      active.push(r);
    }
  }

  active.sort((a, b) => {
    if (b.hypobar !== a.hypobar) return b.hypobar > a.hypobar ? 1 : -1;
    if (b.epibar !== a.epibar) return b.epibar > a.epibar ? 1 : -1;
    return a.wallet.toLowerCase().localeCompare(b.wallet.toLowerCase());
  });

  const board: LiveBoardRow[] = active.map((row, idx) => {
    const wNorm = row.wallet.toLowerCase();
    const isSelf = me !== "" && wNorm === me;
    const displayName = resolveName(wNorm) || shortWallet(wNorm);
    return {
      ...row,
      rank: idx + 1,
      displayName,
      isSelf,
    };
  });

  const barEntries: BarBoardEntry[] = board.map((row) => ({
    wallet: row.wallet,
    hypobar: row.hypobar,
    epibar: row.epibar,
    label: `#${row.rank} ${row.displayName}${row.isSelf ? " (YOU)" : ""}`,
  }));

  const tier = Development.tierOf(totalHypobar);
  const def = Development.tierDef(tier);
  const liveDevelopment: TerritoryDevelopment = {
    tier,
    tierName: def.name,
    tierRoman: def.roman,
    energy: Development.energyOf(totalEpibar),
    hypo: totalHypobar,
    epi: totalEpibar,
    reactors: board.length,
    block: options.blockNumber ?? 0,
    source: "live",
  };

  return {
    board,
    barEntries,
    totalHypobar,
    totalEpibar,
    reactors: board.length,
    liveDevelopment,
  };
}

/** Pure: derives exact Room Door admission rules & `Approve (cover + 1 wei) → Join(LAU)` steps. */
export function evaluateRoomDoor(params: {
  readonly qing: Address;
  readonly coverCharge: bigint | null;
  readonly asset: Address | null;
  readonly assetSymbol: string | null;
  readonly assetDecimals: number;
  readonly totalSupply: bigint | null;
  readonly bouncerDivisor: number | null;
  readonly gwat: boolean | null;
  readonly noCrows: boolean | null;
  readonly marketRateAffection: bigint | null;
  readonly marketRateKnown: boolean;
  readonly admitted: boolean | null;
  readonly walletAssetBalance: bigint | null;
  readonly walletAssetAllowance: bigint | null;
  readonly myQingBalance: bigint | null;
  readonly myBouncer: boolean | null;
  readonly myOwner: boolean | null;
  readonly lau: Address | null;
  readonly isBanned: boolean;
}): RoomDoorState {
  const cover = params.coverCharge ?? 0n;
  const hasCover = params.coverCharge !== null && cover > 0n;
  // Admitted() is always true when cover == 0; otherwise read from chain
  const effectiveAdmitted =
    params.coverCharge !== null && !hasCover ? true : params.admitted;
  // Exact room_state.gd law: Join needs allowance STRICTLY GREATER than cover (cover + 1 wei)
  const approveAmount = hasCover ? cover + 1n : 0n;
  const needsApprove =
    hasCover &&
    params.walletAssetAllowance !== null &&
    params.walletAssetAllowance <= cover;
  const canAfford =
    !hasCover
      ? true
      : params.walletAssetBalance !== null
        ? params.walletAssetBalance >= cover
        : null;

  const sym = params.assetSymbol || "ASSET";
  let chatBlocker = "";
  if (!params.lau) {
    chatBlocker = "You need a registered LAU to speak on-chain in QING Hall.";
  } else if (params.isBanned) {
    chatBlocker = "Wallet holds WITHOUT (banned from Join and QING.Chat).";
  } else if (effectiveAdmitted === false) {
    chatBlocker = `Cover charge is ${fmtAmt(cover, params.assetDecimals)} ${sym}: Join first (1-day LAU admission).`;
  }

  const joinSteps: RoomJoinStep[] = [];
  if (params.lau && !params.isBanned && effectiveAdmitted === false) {
    if (needsApprove && params.asset && params.asset.toLowerCase() !== ZERO_ADDRESS) {
      joinSteps.push({
        kind: "approve",
        label: `Approve ${fmtAmt(approveAmount, params.assetDecimals)} ${sym} (+1 wei) for door`,
        to: params.asset,
        data: encodeFunctionData({
          abi: erc20ReadAbi,
          functionName: "approve",
          args: [params.qing, approveAmount],
        }),
      });
    }
    joinSteps.push({
      kind: "join",
      label: hasCover
        ? `Join Room (pay ${fmtAmt(cover, params.assetDecimals)} ${sym}, 1-day pass)`
        : "Join Room",
      to: params.qing,
      data: encodeFunctionData({
        abi: qingStateAbi,
        functionName: "Join",
        args: [params.lau],
      }),
    });
  }

  return {
    qing: params.qing,
    coverCharge: params.coverCharge,
    asset: params.asset,
    assetSymbol: params.assetSymbol,
    assetDecimals: params.assetDecimals,
    totalSupply: params.totalSupply,
    bouncerDivisor: params.bouncerDivisor,
    gwat: params.gwat,
    noCrows: params.noCrows,
    marketRateAffection: params.marketRateAffection,
    marketRateKnown: params.marketRateKnown,
    admitted: effectiveAdmitted,
    walletAssetBalance: params.walletAssetBalance,
    walletAssetAllowance: params.walletAssetAllowance,
    myQingBalance: params.myQingBalance,
    myBouncer: params.myBouncer,
    myOwner: params.myOwner,
    hasCover,
    needsApprove,
    approveAmount,
    canAfford,
    chatBlocker,
    joinSteps,
  };
}

export function createIdleTerritoryState(qing: Address): TerritoryLiveState {
  return {
    status: "idle",
    qing,
    blockNumber: null,
    fetchedAt: 0,
    error: null,
    fornax: null,
    eris: null,
    tethys: null,
    omega: null,
    dione: null,
    totalHypobar: 0n,
    totalEpibar: 0n,
    reactors: 0,
    playersPolled: 0,
    boardFailedReads: 0,
    board: [],
    barEntries: [],
    liveDevelopment: null,
    door: null,
    errors: [],
  };
}

// --- Live Multicall3 Territory Reader ----------------------------------------

export interface LoadTerritoryLiveOptions {
  readonly account?: Address | null;
  readonly lau?: Address | null;
  readonly yue?: Address | null;
  readonly isBanned?: boolean;
  readonly resolveName?: (wallet: string) => string;
}

export async function loadTerritoryLiveState(
  client: PublicClient,
  territory: TerritoryRecord,
  knownPlayers: readonly PlayerRegistryEntry[],
  opts: LoadTerritoryLiveOptions = {},
): Promise<TerritoryLiveState> {
  const qing = territory.address.toLowerCase() as Address;
  const entropy = coerceBigInt(territory.entropy || "0");
  const account = opts.account ?? null;
  const lau = opts.lau ?? null;
  const yue = opts.yue ?? null;

  // Deduplicate known players + connected wallet's YUE so your tower always appears!
  const polledPlayers: Array<{ readonly wallet: string; readonly yue: Address }> = [];
  const seenYue = new Set<string>();
  for (const p of knownPlayers) {
    const y = p.yue.trim().toLowerCase();
    if (/^0x[0-9a-f]{40}$/.test(y) && !seenYue.has(y)) {
      seenYue.add(y);
      polledPlayers.push({ wallet: p.wallet.trim().toLowerCase(), yue: y as Address });
    }
  }
  if (account && yue) {
    const y = yue.toLowerCase();
    if (!seenYue.has(y)) {
      seenYue.add(y);
      polledPlayers.push({ wallet: account.toLowerCase(), yue: y as Address });
    }
  }

  // Round 1 — Wells + QING metadata/door + every known player's YUE.Bar(qing)
  const r1Contracts = [
    { address: FORNAX_ADDRESS, abi: erc20ReadAbi, functionName: "balanceOf" as const, args: [qing] as const },
    { address: ERIS_ADDRESS, abi: erc20ReadAbi, functionName: "balanceOf" as const, args: [qing] as const },
    { address: TETHYS_ADDRESS, abi: erc20ReadAbi, functionName: "balanceOf" as const, args: [qing] as const },
    { address: qing, abi: qingStateAbi, functionName: "CoverCharge" as const, args: [] as const },
    { address: qing, abi: qingStateAbi, functionName: "Asset" as const, args: [] as const },
    { address: qing, abi: qingStateAbi, functionName: "totalSupply" as const, args: [] as const },
    { address: qing, abi: qingStateAbi, functionName: "BouncerDivisor" as const, args: [] as const },
    { address: qing, abi: qingStateAbi, functionName: "GWAT" as const, args: [] as const },
    { address: qing, abi: qingStateAbi, functionName: "NoCROWS" as const, args: [] as const },
    { address: qing, abi: qingStateAbi, functionName: "GetMarketRate" as const, args: [AFFECTION_ADDRESS] as const },
    ...polledPlayers.map((p) => ({
      address: p.yue,
      abi: yueBarAbi,
      functionName: "Bar" as const,
      args: [qing] as const,
    })),
  ];

  const r1 = (await client.multicall({
    allowFailure: true,
    contracts: r1Contracts,
  })) as MulticallResult<unknown>[];

  if (r1.length > 0 && r1.every((r) => r.status === "failure")) {
    const first = r1[0] as { status: "failure"; error: Error };
    throw new Error(`territory Multicall3 failed: ${first.error.message}`);
  }

  const errors: string[] = [];
  const check = (idx: number, label: string, ignoreMarketRate = false) => {
    const r = r1[idx];
    if (r && r.status === "failure") {
      if (ignoreMarketRate && isMarketRateNotFound(r)) return;
      errors.push(`${label}: ${r.error.message}`);
    }
  };
  check(0, "Fornax");
  check(1, "Eris");
  check(2, "Tethys");
  check(3, "CoverCharge");
  check(4, "Asset");
  check(5, "totalSupply");
  check(6, "BouncerDivisor");
  check(7, "GWAT");
  check(8, "NoCROWS");
  check(9, "GetMarketRate(AFFECTION)", true);

  const fornax = ok<bigint>(r1[0] as MulticallResult<bigint>);
  const eris = ok<bigint>(r1[1] as MulticallResult<bigint>);
  const tethys = ok<bigint>(r1[2] as MulticallResult<bigint>);
  const coverCharge = ok<bigint>(r1[3] as MulticallResult<bigint>);
  const assetRaw = ok<Address>(r1[4] as MulticallResult<Address>);
  const asset = assetRaw && assetRaw.toLowerCase() !== ZERO_ADDRESS ? assetRaw : null;
  const totalSupply = ok<bigint>(r1[5] as MulticallResult<bigint>);
  const bouncerDivRaw = ok<number | bigint>(r1[6] as MulticallResult<number | bigint>);
  const bouncerDivisor = bouncerDivRaw !== null ? Number(bouncerDivRaw) : null;
  const gwat = ok<boolean>(r1[7] as MulticallResult<boolean>);
  const noCrows = ok<boolean>(r1[8] as MulticallResult<boolean>);
  const rateRead = r1[9] as MulticallResult<bigint> | undefined;
  const marketRateAffection = ok<bigint>(rateRead);
  const marketRateKnown = rateRead !== undefined && rateRead.status === "success";

  const omega = fornax !== null && entropy > 0n ? fornax / entropy : null;
  const dione = tethys !== null && entropy > 0n ? tethys / entropy : null;

  // Parse YUE.Bar(qing) results
  const rawBoardRows: LiveBoardInputRow[] = [];
  let boardFailedReads = 0;
  for (let i = 0; i < polledPlayers.length; i++) {
    const p = polledPlayers[i]!;
    const res = r1[10 + i] as MulticallResult<readonly [bigint, bigint]> | undefined;
    if (!res || res.status === "failure") {
      boardFailedReads += 1;
      continue;
    }
    rawBoardRows.push({
      wallet: p.wallet,
      yue: p.yue,
      hypobar: res.result[0] ?? 0n,
      epibar: res.result[1] ?? 0n,
    });
  }

  // Round 2 — Asset symbol/decimals + personal admission, balance, allowance, bouncer, owner
  let assetSymbol: string | null = null;
  let assetDecimals = 18;
  let admitted: boolean | null = null;
  let walletAssetBalance: bigint | null = null;
  let walletAssetAllowance: bigint | null = null;
  let myQingBalance: bigint | null = null;
  let myBouncer: boolean | null = null;
  let myOwner: boolean | null = null;

  const r2Contracts: Array<{
    address: Address;
    abi: readonly unknown[];
    functionName: string;
    args: readonly unknown[];
  }> = [];

  const idxMap: Record<string, number> = {};
  if (asset) {
    idxMap.sym = r2Contracts.length;
    r2Contracts.push({ address: asset, abi: erc20ReadAbi, functionName: "symbol", args: [] });
    idxMap.dec = r2Contracts.length;
    r2Contracts.push({ address: asset, abi: erc20ReadAbi, functionName: "decimals", args: [] });
    if (account) {
      idxMap.assetBal = r2Contracts.length;
      r2Contracts.push({ address: asset, abi: erc20ReadAbi, functionName: "balanceOf", args: [account] });
      idxMap.assetAllow = r2Contracts.length;
      r2Contracts.push({ address: asset, abi: erc20ReadAbi, functionName: "allowance", args: [account, qing] });
    }
  }
  const admitTarget = lau ?? account;
  if (admitTarget) {
    idxMap.admitted = r2Contracts.length;
    r2Contracts.push({ address: qing, abi: qingStateAbi, functionName: "Admitted", args: [admitTarget] });
  }
  if (account) {
    idxMap.qingBal = r2Contracts.length;
    r2Contracts.push({ address: qing, abi: qingStateAbi, functionName: "balanceOf", args: [account] });
    idxMap.bouncerAcct = r2Contracts.length;
    r2Contracts.push({ address: qing, abi: qingStateAbi, functionName: "bouncer", args: [account] });
    idxMap.ownerAcct = r2Contracts.length;
    r2Contracts.push({ address: qing, abi: qingStateAbi, functionName: "owner", args: [account] });
    if (lau) {
      idxMap.bouncerLau = r2Contracts.length;
      r2Contracts.push({ address: qing, abi: qingStateAbi, functionName: "bouncer", args: [lau] });
    }
  }

  if (r2Contracts.length > 0) {
    const r2 = (await client.multicall({
      allowFailure: true,
      contracts: r2Contracts as Parameters<PublicClient["multicall"]>[0]["contracts"],
    })) as MulticallResult<unknown>[];
    if (idxMap.sym !== undefined) {
      assetSymbol = ok<string>(r2[idxMap.sym] as MulticallResult<string>);
    }
    if (idxMap.dec !== undefined) {
      const decVal = ok<number | bigint>(r2[idxMap.dec] as MulticallResult<number | bigint>);
      if (decVal !== null) assetDecimals = Number(decVal);
    }
    if (idxMap.assetBal !== undefined) {
      walletAssetBalance = ok<bigint>(r2[idxMap.assetBal] as MulticallResult<bigint>);
    }
    if (idxMap.assetAllow !== undefined) {
      walletAssetAllowance = ok<bigint>(r2[idxMap.assetAllow] as MulticallResult<bigint>);
    }
    if (idxMap.admitted !== undefined) {
      admitted = ok<boolean>(r2[idxMap.admitted] as MulticallResult<boolean>);
    }
    if (idxMap.qingBal !== undefined) {
      myQingBalance = ok<bigint>(r2[idxMap.qingBal] as MulticallResult<bigint>);
    }
    const bDirect =
      idxMap.bouncerAcct !== undefined
        ? ok<boolean>(r2[idxMap.bouncerAcct] as MulticallResult<boolean>)
        : null;
    const bLau =
      idxMap.bouncerLau !== undefined
        ? ok<boolean>(r2[idxMap.bouncerLau] as MulticallResult<boolean>)
        : null;
    myBouncer = bDirect === null && bLau === null ? null : (bDirect ?? false) || (bLau ?? false);
    if (idxMap.ownerAcct !== undefined) {
      myOwner = ok<boolean>(r2[idxMap.ownerAcct] as MulticallResult<boolean>);
    }
  }

  const blockNumber = await client.getBlockNumber().catch(() => null);
  const ranked = rankLiveBoard(rawBoardRows, {
    blockNumber: blockNumber !== null ? Number(blockNumber) : 0,
    myWallet: account,
    ...(opts.resolveName ? { resolveName: opts.resolveName } : {}),
  });

  const door = evaluateRoomDoor({
    qing,
    coverCharge,
    asset,
    assetSymbol,
    assetDecimals,
    totalSupply,
    bouncerDivisor,
    gwat,
    noCrows,
    marketRateAffection,
    marketRateKnown,
    admitted,
    walletAssetBalance,
    walletAssetAllowance,
    myQingBalance,
    myBouncer,
    myOwner,
    lau,
    isBanned: opts.isBanned === true,
  });

  return {
    status: "ok",
    qing,
    blockNumber,
    fetchedAt: Date.now(),
    error: null,
    fornax,
    eris,
    tethys,
    omega,
    dione,
    totalHypobar: ranked.totalHypobar,
    totalEpibar: ranked.totalEpibar,
    reactors: ranked.reactors,
    playersPolled: polledPlayers.length,
    boardFailedReads,
    board: ranked.board,
    barEntries: ranked.barEntries,
    liveDevelopment: ranked.liveDevelopment,
    door,
    errors,
  };
}

// --- React Hook (`useTerritoryLiveState`) ------------------------------------

export interface TerritoryLiveStateHook {
  readonly state: TerritoryLiveState;
  refresh(): void;
}

export function useTerritoryLiveState(params: {
  readonly rpcUrl: string;
  readonly territory: TerritoryRecord | null;
  readonly knownPlayers: readonly PlayerRegistryEntry[];
  readonly account: Address | null;
  readonly lau: Address | null;
  readonly yue: Address | null;
  readonly isBanned: boolean;
  readonly resolveName: (wallet: string) => string;
  readonly enabled: boolean;
}): TerritoryLiveStateHook {
  const {
    rpcUrl,
    territory,
    knownPlayers,
    account,
    lau,
    yue,
    isBanned,
    resolveName,
    enabled,
  } = params;

  const client = useMemo(() => makeResilientReadClient(rpcUrl), [rpcUrl]);
  const resolveNameRef = useRef(resolveName);
  resolveNameRef.current = resolveName;

  const qingAddr = (territory?.address?.toLowerCase() ?? ZERO_ADDRESS) as Address;
  const [state, setState] = useState<TerritoryLiveState>(() => createIdleTerritoryState(qingAddr));
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!territory) {
      setState(createIdleTerritoryState(ZERO_ADDRESS));
      return;
    }
    const qing = territory.address.toLowerCase() as Address;
    if (!enabled) {
      setState({
        ...createIdleTerritoryState(qing),
        status: "error",
        error: "Offline mode (?offline=1) — click Refresh to query PulseChain",
      });
      return;
    }

    let cancelled = false;
    setState((prev) =>
      prev.qing === qing && prev.status === "ok"
        ? prev
        : { ...createIdleTerritoryState(qing), status: "loading" },
    );

    void loadTerritoryLiveState(client, territory, knownPlayers, {
      account,
      lau,
      yue,
      isBanned,
      resolveName: (w) => resolveNameRef.current(w),
    })
      .then((res) => {
        if (!cancelled) setState(res);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setState({
            ...createIdleTerritoryState(qing),
            status: "error",
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [client, territory, knownPlayers, account, lau, yue, isBanned, enabled, tick]);

  // Gentle live refresh every 24 s (~2 PulseChain blocks)
  useEffect(() => {
    if (!territory || !enabled) return;
    const id = window.setInterval(() => setTick((n) => n + 1), 24_000);
    return () => window.clearInterval(id);
  }, [territory, enabled]);

  const refresh = useCallback(() => setTick((n) => n + 1), []);
  return { state, refresh };
}
