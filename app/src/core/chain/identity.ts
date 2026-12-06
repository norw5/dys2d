import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  decodeFunctionResult,
  encodeFunctionData,
  formatUnits,
  type Address,
  type PublicClient,
} from "viem";
import { AvatarHeads, type HeadKind } from "@/world/avatars";
import {
  AFFECTION_ADDRESS,
  CHOA_ADDRESS,
  CROWS_ADDRESS,
  ERIS_ADDRESS,
  FOMALHAUTE_ADDRESS,
  FORNAX_ADDRESS,
  MULTICALL3,
  PHOBOS_QING_ADDRESS,
  TETHYS_ADDRESS,
  WITHOUT_ADDRESS,
  ZERO_ADDRESS,
  addr,
} from "./addresses";
import { makeResilientReadClient } from "./client";

/**
 * Live PulseChain Player Identity & Holdings Snapshot (anonymous Multicall3,
 * never sets `from=`):
 *  - Wallet → `CHO.GetUserTokenAddress` → LAU (`Username`, `name`, `symbol`, `Saat(0..2)`)
 *  - Wallet → `CHAN.Yan` → YUE (`name`, `symbol`)
 *  - Balances across `wallet`, `LAU`, and `YUE` for:
 *    PLS, AFFECTION, CHOA, FORNAX, ERIS, TETHYS, FOMALHAUTE, Phobos (qZů), CROWS, WITHOUT.
 *
 * Truth Contract (AGENTS.md §3.12): an all-failed Multicall throws instead of
 * fabricating zeros or "no LAU". `LAU.Username()` reverting while unset is
 * expected on-chain behavior and maps cleanly to `username = null`.
 */

const erc20BalanceAbi = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "a", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
] as const;

const mc3Abi = [
  {
    type: "function",
    name: "getEthBalance",
    stateMutability: "view",
    inputs: [{ name: "a", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
] as const;

const choAbi = [
  {
    type: "function",
    name: "GetUserTokenAddress",
    stateMutability: "view",
    inputs: [{ name: "a", type: "address" }],
    outputs: [{ type: "address" }],
  },
] as const;

const chanAbi = [
  {
    type: "function",
    name: "Yan",
    stateMutability: "view",
    inputs: [{ name: "a", type: "address" }],
    outputs: [{ type: "address" }],
  },
] as const;

const lauAbi = [
  { type: "function", name: "Username", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "name", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  {
    type: "function",
    name: "Saat",
    stateMutability: "view",
    inputs: [{ name: "i", type: "uint256" }],
    outputs: [{ type: "uint64" }],
  },
] as const;

const yueAbi = [
  { type: "function", name: "name", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
] as const;

const TRACKED_ERC20S = [
  { key: "affection", address: AFFECTION_ADDRESS },
  { key: "choa", address: CHOA_ADDRESS },
  { key: "fornax", address: FORNAX_ADDRESS },
  { key: "eris", address: ERIS_ADDRESS },
  { key: "tethys", address: TETHYS_ADDRESS },
  { key: "fomalhaute", address: FOMALHAUTE_ADDRESS },
  { key: "phobos", address: PHOBOS_QING_ADDRESS },
  { key: "crows", address: CROWS_ADDRESS },
  { key: "without", address: WITHOUT_ADDRESS },
] as const;

export type TrackedTokenKey = (typeof TRACKED_ERC20S)[number]["key"] | "pls";

export interface TriBalance {
  readonly wallet: bigint;
  readonly lau: bigint;
  readonly yue: bigint;
}

export interface SaatTriple {
  readonly pole: bigint;
  readonly soul: bigint;
  readonly aura: bigint;
}

export interface PlayerSnapshot {
  readonly account: Address;
  readonly lau: Address | null;
  readonly yue: Address | null;
  readonly lauName: string | null;
  readonly lauSymbol: string | null;
  /** `null` = unset (`LAU.Username()` reverts until first set — expected, not an error). */
  readonly username: string | null;
  readonly saat: SaatTriple | null;
  readonly yueName: string | null;
  readonly yueSymbol: string | null;
  readonly headKind: HeadKind;
  readonly balances: Readonly<Record<TrackedTokenKey, TriBalance>>;
  /** CHOA Yuan = wallet + 10×LAU + 40×YUE. */
  readonly yuanChoa: bigint;
  /** True when total CROWS across wallet + LAU + YUE >= 25. */
  readonly isBouncer: boolean;
  /** True when wallet, LAU, or YUE holds any WITHOUT ban token. */
  readonly isBanned: boolean;
  readonly blockNumber: bigint | null;
  readonly fetchedAt: number;
}

type MulticallResult<T> = { status: "success"; result: T } | { status: "failure"; error: Error };

function ok<T>(r: MulticallResult<T> | undefined): T | null {
  return r && r.status === "success" ? r.result : null;
}

function failFast(results: readonly MulticallResult<unknown>[], round: string): void {
  if (results.length > 0 && results.every((r) => r.status === "failure")) {
    const first = results[0] as { status: "failure"; error: Error };
    throw new Error(`identity reads failed (${round}): ${first.error.message}`);
  }
}

function addrOrNull(a: string | null | undefined): Address | null {
  return a && a.toLowerCase() !== ZERO_ADDRESS ? (a as Address) : null;
}

export function triTotal(b: TriBalance): bigint {
  return b.wallet + b.lau + b.yue;
}

export function triYuan(b: TriBalance): bigint {
  return b.wallet + 10n * b.lau + 40n * b.yue;
}

export async function readWalletYue(client: PublicClient, wallet: Address): Promise<Address | null> {
  const yue = (await client.readContract({
    address: addr("CHAN"),
    abi: chanAbi,
    functionName: "Yan",
    args: [wallet],
  })) as string;
  return addrOrNull(yue);
}

export async function readWalletLau(client: PublicClient, wallet: Address): Promise<Address | null> {
  const lau = (await client.readContract({
    address: addr("CHO"),
    abi: choAbi,
    functionName: "GetUserTokenAddress",
    args: [wallet],
  })) as string;
  return addrOrNull(lau);
}

export async function loadPlayerSnapshot(
  client: PublicClient,
  account: Address,
): Promise<PlayerSnapshot> {
  // Round 1 — LAU/YUE discovery + wallet-side PLS & 9 Dysnomia tokens (anonymous Multicall3)
  const r1Contracts = [
    { address: addr("CHO"), abi: choAbi, functionName: "GetUserTokenAddress" as const, args: [account] as const },
    { address: addr("CHAN"), abi: chanAbi, functionName: "Yan" as const, args: [account] as const },
    { address: MULTICALL3, abi: mc3Abi, functionName: "getEthBalance" as const, args: [account] as const },
    ...TRACKED_ERC20S.map((t) => ({
      address: t.address,
      abi: erc20BalanceAbi,
      functionName: "balanceOf" as const,
      args: [account] as const,
    })),
  ];

  const r1 = (await client.multicall({
    allowFailure: true,
    contracts: r1Contracts,
  })) as MulticallResult<unknown>[];
  failFast(r1, "discovery");

  // Discovery leg (`CHO` + `CHAN` + `getEthBalance`) must not fail silently
  for (let i = 0; i < 3; i++) {
    const r = r1[i];
    if (!r || r.status === "failure") {
      throw new Error(`identity read failed (discovery[${i}]): ${r?.error.message ?? "missing"}`);
    }
  }

  const lau = addrOrNull(ok<string>(r1[0] as MulticallResult<string>));
  const yue = addrOrNull(ok<string>(r1[1] as MulticallResult<string>));

  const walletBals: Record<TrackedTokenKey, bigint> = {
    pls: ok<bigint>(r1[2] as MulticallResult<bigint>) ?? 0n,
    affection: 0n,
    choa: 0n,
    fornax: 0n,
    eris: 0n,
    tethys: 0n,
    fomalhaute: 0n,
    phobos: 0n,
    crows: 0n,
    without: 0n,
  };
  for (let i = 0; i < TRACKED_ERC20S.length; i++) {
    const t = TRACKED_ERC20S[i]!;
    walletBals[t.key] = ok<bigint>(r1[3 + i] as MulticallResult<bigint>) ?? 0n;
  }

  const lauBals: Record<TrackedTokenKey, bigint> = {
    pls: 0n,
    affection: 0n,
    choa: 0n,
    fornax: 0n,
    eris: 0n,
    tethys: 0n,
    fomalhaute: 0n,
    phobos: 0n,
    crows: 0n,
    without: 0n,
  };
  const yueBals: Record<TrackedTokenKey, bigint> = {
    pls: 0n,
    affection: 0n,
    choa: 0n,
    fornax: 0n,
    eris: 0n,
    tethys: 0n,
    fomalhaute: 0n,
    phobos: 0n,
    crows: 0n,
    without: 0n,
  };

  let username: string | null = null;
  let lauName: string | null = null;
  let lauSymbol: string | null = null;
  let saat: SaatTriple | null = null;
  let yueName: string | null = null;
  let yueSymbol: string | null = null;

  // Round 2 — LAU/YUE metadata, Saat(0..2), and entity balances
  const r2Contracts: Array<{
    address: Address;
    abi: readonly unknown[];
    functionName: string;
    args: readonly unknown[];
  }> = [];

  if (lau) {
    r2Contracts.push(
      { address: lau, abi: lauAbi, functionName: "Username", args: [] },
      { address: lau, abi: lauAbi, functionName: "name", args: [] },
      { address: lau, abi: lauAbi, functionName: "symbol", args: [] },
      { address: lau, abi: lauAbi, functionName: "Saat", args: [0n] },
      { address: lau, abi: lauAbi, functionName: "Saat", args: [1n] },
      { address: lau, abi: lauAbi, functionName: "Saat", args: [2n] },
      { address: MULTICALL3, abi: mc3Abi, functionName: "getEthBalance", args: [lau] },
      ...TRACKED_ERC20S.map((t) => ({
        address: t.address,
        abi: erc20BalanceAbi,
        functionName: "balanceOf",
        args: [lau],
      })),
    );
  }
  if (yue) {
    r2Contracts.push(
      { address: yue, abi: yueAbi, functionName: "name", args: [] },
      { address: yue, abi: yueAbi, functionName: "symbol", args: [] },
      { address: MULTICALL3, abi: mc3Abi, functionName: "getEthBalance", args: [yue] },
      ...TRACKED_ERC20S.map((t) => ({
        address: t.address,
        abi: erc20BalanceAbi,
        functionName: "balanceOf",
        args: [yue],
      })),
    );
  }

  if (r2Contracts.length > 0) {
    const r2 = (await client.multicall({
      allowFailure: true,
      contracts: r2Contracts as Parameters<PublicClient["multicall"]>[0]["contracts"],
    })) as MulticallResult<unknown>[];
    failFast(r2, "detail");

    let idx = 0;
    if (lau) {
      username = ok<string>(r2[idx] as MulticallResult<string>) ?? null;
      lauName = ok<string>(r2[idx + 1] as MulticallResult<string>) ?? null;
      lauSymbol = ok<string>(r2[idx + 2] as MulticallResult<string>) ?? null;
      const pole = ok<bigint>(r2[idx + 3] as MulticallResult<bigint>);
      const soul = ok<bigint>(r2[idx + 4] as MulticallResult<bigint>);
      const aura = ok<bigint>(r2[idx + 5] as MulticallResult<bigint>);
      if (pole !== null && soul !== null && aura !== null) {
        saat = { pole, soul, aura };
      }
      lauBals.pls = ok<bigint>(r2[idx + 6] as MulticallResult<bigint>) ?? 0n;
      idx += 7;
      for (const t of TRACKED_ERC20S) {
        lauBals[t.key] = ok<bigint>(r2[idx++] as MulticallResult<bigint>) ?? 0n;
      }
    }
    if (yue) {
      yueName = ok<string>(r2[idx] as MulticallResult<string>) ?? null;
      yueSymbol = ok<string>(r2[idx + 1] as MulticallResult<string>) ?? null;
      yueBals.pls = ok<bigint>(r2[idx + 2] as MulticallResult<bigint>) ?? 0n;
      idx += 3;
      for (const t of TRACKED_ERC20S) {
        yueBals[t.key] = ok<bigint>(r2[idx++] as MulticallResult<bigint>) ?? 0n;
      }
    }
  }

  const keys: readonly TrackedTokenKey[] = [
    "pls",
    "affection",
    "choa",
    "fornax",
    "eris",
    "tethys",
    "fomalhaute",
    "phobos",
    "crows",
    "without",
  ];
  const balances = {} as Record<TrackedTokenKey, TriBalance>;
  for (const k of keys) {
    balances[k] = { wallet: walletBals[k], lau: lauBals[k], yue: yueBals[k] };
  }

  const yuanChoa = triYuan(balances.choa);
  const isBouncer = triTotal(balances.crows) >= 25n * 10n ** 18n;
  const isBanned = triTotal(balances.without) > 0n;
  const headKind = AvatarHeads.kindFor(username ?? "", lauName ?? "", lauSymbol ?? "");
  const blockNumber = await client.getBlockNumber().catch(() => null);

  return {
    account,
    lau,
    yue,
    lauName,
    lauSymbol,
    username,
    saat,
    yueName,
    yueSymbol,
    headKind,
    balances,
    yuanChoa,
    isBouncer,
    isBanned,
    blockNumber,
    fetchedAt: Date.now(),
  };
}

// --- Guided Onboarding & Agent Payload Helpers -------------------------------

export interface OnboardingStep {
  readonly id: "wallet" | "lau" | "username" | "yue" | "register" | "qing";
  readonly label: string;
  readonly hint: string;
  readonly done: boolean;
  readonly optional?: boolean;
}

export function onboardingSteps(
  account: Address | null,
  s: PlayerSnapshot | null,
  pending: Address | null = null,
  home = false,
): readonly OnboardingStep[] {
  return [
    {
      id: "wallet",
      label: "Connect or unlock a wallet",
      hint: "Mode A (EIP-6963 browser wallet) or Mode B (local AES-GCM vault)",
      done: account !== null,
    },
    {
      id: "lau",
      label: "Create your LAU account token",
      hint: "LAUFactory.New(name, symbol)",
      done: s !== null && s.lau !== null ? true : pending !== null,
    },
    {
      id: "username",
      label: "Set your Username (≤ 12 bytes)",
      hint: "LAU.Username(string)",
      done: s !== null && s.username !== null,
    },
    {
      id: "yue",
      label: "Open your YUE vault",
      hint: "SEI.Start(LAU, name, symbol)",
      done: s !== null && s.yue !== null,
    },
    {
      id: "register",
      label: "Register wallet → LAU",
      hint: "CHOA.Play(LAU)",
      done: s !== null && s.lau !== null,
    },
    {
      id: "qing",
      label: "Optional: wrap LAU into your home QING",
      hint: "MAP.New(LAU)",
      done: home,
      optional: true,
    },
  ];
}

export const AGENT_PAYLOAD_CAP = 1536;
export const USERNAME_MAX_BYTES = 12;

export function toAgentPayload(s: PlayerSnapshot): Record<string, unknown> {
  const w = (v: bigint): string => v.toString();
  return {
    v: 1,
    acct: s.account,
    lau: s.lau,
    yue: s.yue,
    user: s.username,
    lauSym: s.lauSymbol,
    pls: [w(s.balances.pls.wallet), w(s.balances.pls.lau), w(s.balances.pls.yue)],
    a: [w(s.balances.affection.wallet), w(s.balances.affection.lau), w(s.balances.affection.yue)],
    choa: [w(s.balances.choa.wallet), w(s.balances.choa.lau), w(s.balances.choa.yue)],
    yuanChoa: w(s.yuanChoa),
    bouncer: s.isBouncer,
    banned: s.isBanned,
    blk: s.blockNumber !== null ? s.blockNumber.toString() : null,
  };
}

export function agentPayloadSize(s: PlayerSnapshot): number {
  return JSON.stringify(toAgentPayload(s)).length;
}

export function usernameError(value: string): string | null {
  const bytes = new TextEncoder().encode(value).length;
  if (bytes === 0) return "empty";
  if (bytes > USERNAME_MAX_BYTES) {
    return `${bytes} bytes > ${USERNAME_MAX_BYTES} (Username is capped at 12 bytes on-chain)`;
  }
  return null;
}

export function fmtAmt(v: bigint, decimals = 18, digits = 4): string {
  if (v === 0n) return "0";
  const s = formatUnits(v, decimals);
  const parts = s.split(".");
  const int = parts[0] ?? "0";
  const frac = parts.length > 1 ? (parts[1] ?? "") : "";
  if (frac.length === 0 || digits <= 0) return int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const cut = frac.slice(0, digits).replace(/0+$/, "");
  const intFmt = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return cut.length === 0 ? intFmt : `${intFmt}.${cut}`;
}

export function fmtCompactWei(v: bigint, decimals = 18): string {
  if (v === 0n) return "0";
  const num = Number(formatUnits(v, decimals));
  if (!Number.isFinite(num)) return fmtAmt(v, decimals, 0);
  if (num < 0.001) return "<0.001";
  if (num < 1_000) {
    return num >= 100 ? num.toFixed(1).replace(/\.0$/, "") : num.toFixed(2).replace(/\.?0+$/, "");
  }
  const units = ["", "K", "M", "B", "T", "Qa"];
  let scaled = num;
  let u = 0;
  while (scaled >= 1000 && u < units.length - 1) {
    scaled /= 1000;
    u += 1;
  }
  const str = scaled >= 100 ? scaled.toFixed(0) : scaled >= 10 ? scaled.toFixed(1) : scaled.toFixed(2);
  return `${str.replace(/\.?0+$/, "")}${units[u]}`;
}

// --- Optional Moment Probe (`CHO.GetUserSoul` + `RING.Moments`) --------------

const getUserSoulAbi = [
  { type: "function", name: "GetUserSoul", stateMutability: "view", inputs: [], outputs: [{ type: "uint64" }] },
] as const;

const momentsAbi = [
  {
    type: "function",
    name: "Moments",
    stateMutability: "view",
    inputs: [{ name: "soul", type: "uint64" }],
    outputs: [{ type: "uint256" }],
  },
] as const;

export async function readPlayerMoment(
  client: PublicClient,
  account: Address,
): Promise<{ readonly soul: bigint; readonly iota: bigint }> {
  const soulData = encodeFunctionData({ abi: getUserSoulAbi, functionName: "GetUserSoul" });
  const rawSoul = await client.call({ to: addr("CHO"), data: soulData, account });
  const soul = decodeFunctionResult({
    abi: getUserSoulAbi,
    functionName: "GetUserSoul",
    data: (rawSoul.data ?? "0x") as `0x${string}`,
  }) as unknown as bigint;
  const iota = (await client.readContract({
    address: addr("RING"),
    abi: momentsAbi,
    functionName: "Moments",
    args: [soul],
  })) as bigint;
  return { soul, iota };
}

// --- React Hook (`usePlayerSnapshot`) ----------------------------------------

export interface PlayerSnapshotState {
  readonly snapshot: PlayerSnapshot | null;
  readonly loading: boolean;
  readonly error: string | null;
  refresh(): void;
}

export function usePlayerSnapshot(
  rpcUrl: string,
  account: Address | null,
  enabled = true,
): PlayerSnapshotState {
  const client = useMemo(() => makeResilientReadClient(rpcUrl), [rpcUrl]);
  const [snapshot, setSnapshot] = useState<PlayerSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    if (!account || !enabled) {
      setSnapshot(null);
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    void loadPlayerSnapshot(client, account)
      .then((s) => {
        if (!cancelled && alive.current) setSnapshot(s);
      })
      .catch((e: unknown) => {
        if (!cancelled && alive.current) {
          setError(e instanceof Error ? e.message : String(e));
        }
      })
      .finally(() => {
        if (!cancelled && alive.current) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [client, account, enabled, tick]);

  useEffect(() => {
    if (!account || !enabled) return;
    const t = window.setInterval(() => setTick((n) => n + 1), 18_000);
    return () => window.clearInterval(t);
  }, [account, enabled]);

  const refresh = useCallback(() => setTick((n) => n + 1), []);
  return { snapshot, loading, error, refresh };
}
