import {
  decodeAbiParameters,
  decodeFunctionResult,
  encodeFunctionData,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { loadAbi } from "./abiLoad";
import { AFFECTION_ADDRESS, ZERO_ADDRESS, addr } from "./addresses";
import { usernameError } from "./identity";
import { decodeCustomError, hintForDecodedError, revertDataOf } from "./txGate";

/**
 * Canonical Dysnomia On-Chain Action Encoders, Live `RING.Eta()` Readiness
 * Probe & Sunny's Pub Bar Tab (`AGENTS.md` §3.12–§3.13).
 *
 * Every calldata builder here targets exact PulseChain Dysnomia function
 * selectors verified against `dysnomia-game/scripts/chain/contracts.gd` and
 * our canonical solc ABIs in `src/core/abi/*.json`.
 *
 * Nothing here broadcasts transactions — callers MUST pass every write through
 * `gate.dryRun(...)` / `gate.send(...)`.
 */

// --- Minimal Canonical Write ABIs (verified 1:1 with solc ABIs & contracts.gd) ---

const CHEON_ACTION_ABI = [
  {
    type: "function",
    name: "Su",
    stateMutability: "nonpayable",
    inputs: [{ name: "Qing", type: "address" }],
    outputs: [
      { name: "Charge", type: "uint256" },
      { name: "Hypobar", type: "uint256" },
      { name: "Epibar", type: "uint256" },
    ],
  },
] as const;

const META_ACTION_ABI = [
  {
    type: "function",
    name: "Beat",
    stateMutability: "nonpayable",
    inputs: [{ name: "QingWaat", type: "uint256" }],
    outputs: [
      { name: "Dione", type: "uint256" },
      { name: "Charge", type: "uint256" },
      { name: "Deimos", type: "uint256" },
      { name: "Yeo", type: "uint256" },
    ],
  },
] as const;

const QING_ACTION_ABI = [
  {
    type: "function",
    name: "Chat",
    stateMutability: "nonpayable",
    inputs: [
      { name: "UserToken", type: "address" },
      { name: "MSG", type: "string" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "Join",
    stateMutability: "nonpayable",
    inputs: [{ name: "UserToken", type: "address" }],
    outputs: [],
  },
] as const;

const LAU_ACTION_ABI = [
  {
    type: "function",
    name: "Chat",
    stateMutability: "nonpayable",
    inputs: [{ name: "MSG", type: "string" }],
    outputs: [],
  },
  {
    type: "function",
    name: "Username",
    stateMutability: "nonpayable",
    inputs: [{ name: "newUsername", type: "string" }],
    outputs: [],
  },
  {
    type: "function",
    name: "Username",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "string" }],
  },
] as const;

const LAU_FACTORY_ACTION_ABI = [
  {
    type: "function",
    name: "New",
    stateMutability: "nonpayable",
    inputs: [
      { name: "name", type: "string" },
      { name: "symbol", type: "string" },
    ],
    outputs: [{ name: "", type: "address" }],
  },
] as const;

const CHO_ACTION_ABI = [
  {
    type: "function",
    name: "Enter",
    stateMutability: "nonpayable",
    inputs: [{ name: "UserToken", type: "address" }],
    outputs: [],
  },
] as const;

const SEI_ACTION_ABI = [
  {
    type: "function",
    name: "Start",
    stateMutability: "nonpayable",
    inputs: [
      { name: "LauToken", type: "address" },
      { name: "name", type: "string" },
      { name: "symbol", type: "string" },
    ],
    outputs: [{ name: "", type: "address" }],
  },
] as const;

const CHOA_ACTION_ABI = [
  {
    type: "function",
    name: "Play",
    stateMutability: "nonpayable",
    inputs: [{ name: "UserToken", type: "address" }],
    outputs: [],
  },
  {
    type: "function",
    name: "Chat",
    stateMutability: "nonpayable",
    inputs: [
      { name: "Qing", type: "address" },
      { name: "MSG", type: "string" },
    ],
    outputs: [],
  },
] as const;

const ERC20_ACTION_ABI = [
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "value", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "transfer",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "value", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
] as const;

/** Exact AFFECTION bar op selectors verified live in `dysnomia-game/scripts/chain/contracts.gd`. */
const AFFECTION_OPS_ABI = [
  { type: "function", name: "Pi", stateMutability: "nonpayable", inputs: [], outputs: [] },
  { type: "function", name: "Rho", stateMutability: "nonpayable", inputs: [], outputs: [] },
  { type: "function", name: "Generate", stateMutability: "nonpayable", inputs: [], outputs: [] },
  {
    type: "function",
    name: "Alpha",
    stateMutability: "nonpayable",
    inputs: [{ name: "seed", type: "uint64" }],
    outputs: [],
  },
  {
    type: "function",
    name: "Beta",
    stateMutability: "nonpayable",
    inputs: [{ name: "seed", type: "uint64" }],
    outputs: [],
  },
  {
    type: "function",
    name: "Upsilon",
    stateMutability: "nonpayable",
    inputs: [
      { name: "seed", type: "uint64" },
      { name: "phi", type: "bool" },
    ],
    outputs: [],
  },
] as const;

const RING_ETA_ABI = [
  {
    type: "function",
    name: "Eta",
    stateMutability: "nonpayable",
    inputs: [],
    outputs: [
      { name: "Dione", type: "uint256" },
      { name: "Iota", type: "uint256" },
      { name: "Chao", type: "uint256" },
      { name: "Chi", type: "uint256" },
    ],
  },
] as const;

// --- Calldata Encoders -------------------------------------------------------

export function encodeSu(qingAddress: Address): Hex {
  return encodeFunctionData({
    abi: CHEON_ACTION_ABI,
    functionName: "Su",
    args: [qingAddress],
  });
}

export function encodeBeat(waat: bigint): Hex {
  return encodeFunctionData({
    abi: META_ACTION_ABI,
    functionName: "Beat",
    args: [waat],
  });
}

export function encodeQingChat(lauAddress: Address, message: string): Hex {
  return encodeFunctionData({
    abi: QING_ACTION_ABI,
    functionName: "Chat",
    args: [lauAddress, message],
  });
}

export function encodeChoaChat(qingAddress: Address, message: string): Hex {
  return encodeFunctionData({
    abi: CHOA_ACTION_ABI,
    functionName: "Chat",
    args: [qingAddress, message],
  });
}

export function encodeVoidChat(message: string): Hex {
  return encodeFunctionData({
    abi: LAU_ACTION_ABI,
    functionName: "Chat",
    args: [message],
  });
}

export function encodeQingJoin(lauAddress: Address): Hex {
  return encodeFunctionData({
    abi: QING_ACTION_ABI,
    functionName: "Join",
    args: [lauAddress],
  });
}

export function encodeErc20Approve(spender: Address, value: bigint): Hex {
  return encodeFunctionData({
    abi: ERC20_ACTION_ABI,
    functionName: "approve",
    args: [spender, value],
  });
}

export function encodeErc20Transfer(to: Address, value: bigint): Hex {
  return encodeFunctionData({
    abi: ERC20_ACTION_ABI,
    functionName: "transfer",
    args: [to, value],
  });
}

export function encodeCreateLau(name: string, symbol: string): Hex {
  return encodeFunctionData({
    abi: LAU_FACTORY_ACTION_ABI,
    functionName: "New",
    args: [name, symbol],
  });
}

export function encodeChoEnter(lauAddress: Address): Hex {
  return encodeFunctionData({
    abi: CHO_ACTION_ABI,
    functionName: "Enter",
    args: [lauAddress],
  });
}

export function encodeSetUsername(username: string): Hex {
  const err = usernameError(username);
  if (err !== null) {
    throw new Error(`Invalid username: ${err}`);
  }
  return encodeFunctionData({
    abi: [LAU_ACTION_ABI[1]],
    functionName: "Username",
    args: [username],
  });
}

export function encodeStartYue(lauAddress: Address, name: string, symbol: string): Hex {
  return encodeFunctionData({
    abi: SEI_ACTION_ABI,
    functionName: "Start",
    args: [lauAddress, name, symbol],
  });
}

export function encodeChoaPlay(lauAddress: Address): Hex {
  return encodeFunctionData({
    abi: CHOA_ACTION_ABI,
    functionName: "Play",
    args: [lauAddress],
  });
}

// --- AFFECTION Ops & Sunny's Pub Bar Tab (`bar_tab.gd` + `prices.gd`) --------

export const BAR_SEED_MAX = 999_999_999;
export const AFFECTION_OP_NOTE =
  "AFFECTION ops mint into AFFECTION's own reserve; they don't move your bars, Charge or range. For bar growth, order The House Su.";

export function clampBarSeed(seed: number): bigint {
  const n = Number.isFinite(seed) ? Math.trunc(seed) : 0;
  return BigInt(Math.max(0, Math.min(BAR_SEED_MAX, n)));
}

export function encodeAffectionPi(): Hex {
  return encodeFunctionData({ abi: AFFECTION_OPS_ABI, functionName: "Pi" });
}

export function encodeAffectionRho(): Hex {
  return encodeFunctionData({ abi: AFFECTION_OPS_ABI, functionName: "Rho" });
}

export function encodeAffectionGenerate(): Hex {
  return encodeFunctionData({ abi: AFFECTION_OPS_ABI, functionName: "Generate" });
}

export function encodeAffectionAlpha(seed: number): Hex {
  return encodeFunctionData({
    abi: AFFECTION_OPS_ABI,
    functionName: "Alpha",
    args: [clampBarSeed(seed)],
  });
}

export function encodeAffectionBeta(seed: number): Hex {
  return encodeFunctionData({
    abi: AFFECTION_OPS_ABI,
    functionName: "Beta",
    args: [clampBarSeed(seed)],
  });
}

export function encodeAffectionUpsilon(seed: number, phi: boolean): Hex {
  return encodeFunctionData({
    abi: AFFECTION_OPS_ABI,
    functionName: "Upsilon",
    args: [clampBarSeed(seed), phi],
  });
}

/** Exact `TicketCode.encode(item, plays, whole)` parity for Sunny's Pub house rounds & drinks. */
export function encodeTicketWei(item: number, plays: number, wholeAffection: number): bigint {
  const safeItem = Math.max(0, Math.min(99, Math.trunc(item)));
  const safePlays = Math.max(1, Math.min(99, Math.trunc(plays)));
  const safeWhole = Math.max(0, Math.trunc(wholeAffection));
  const lowCode = safePlays <= 1 ? safeItem : safePlays * 100 + safeItem;
  return BigInt(safeWhole) * 10n ** 18n + BigInt(lowCode);
}

export type SunnyDrinkId =
  | "pi_shot"
  | "rho_rocks"
  | "generator_lager"
  | "alpha_sour"
  | "beta_blocker"
  | "upsilon_fizz"
  | "house_su"
  | "house_round";

export interface SunnyBarDrinkItem {
  readonly id: SunnyDrinkId;
  readonly kind: "op" | "su" | "round";
  readonly name: string;
  readonly sig: string;
  readonly blurb: string;
  readonly colorHex: string;
  readonly itemCode: number;
  readonly roundPriceAffection: number;
  readonly takesSeed: boolean;
  readonly takesPhi: boolean;
  readonly sunnyPourLine: string;
}

export const SUNNY_BAR_DRINKS: readonly SunnyBarDrinkItem[] = [
  {
    id: "pi_shot",
    kind: "op",
    name: "Pi Shot",
    sig: "Pi()",
    blurb: "AFFECTION.Pi(), neat — crisp permissionless reserve pour.",
    colorHex: "#ffb82e",
    itemCode: 21,
    roundPriceAffection: 1,
    takesSeed: false,
    takesPhi: false,
    sunnyPourLine: "One Pi Shot, neat — straight from AFFECTION's tap!",
  },
  {
    id: "rho_rocks",
    kind: "op",
    name: "Rho on the Rocks",
    sig: "Rho()",
    blurb: "AFFECTION.Rho() poured slow over regolith ice.",
    colorHex: "#f2731a",
    itemCode: 22,
    roundPriceAffection: 1,
    takesSeed: false,
    takesPhi: false,
    sunnyPourLine: "Rho on the Rocks! Hear that regolith crackle.",
  },
  {
    id: "generator_lager",
    kind: "op",
    name: "Generator Lager",
    sig: "Generate()",
    blurb: "AFFECTION.Generate(), drawn fresh from the copper tap.",
    colorHex: "#ffad1f",
    itemCode: 23,
    roundPriceAffection: 1,
    takesSeed: false,
    takesPhi: false,
    sunnyPourLine: "Cold Generator Lager coming right down the oak!",
  },
  {
    id: "alpha_sour",
    kind: "op",
    name: "Alpha Sour",
    sig: "Alpha(uint64)",
    blurb: "AFFECTION.Alpha(seed), shaken bright with your lucky number.",
    colorHex: "#8cff4d",
    itemCode: 24,
    roundPriceAffection: 2,
    takesSeed: true,
    takesPhi: false,
    sunnyPourLine: "Alpha Sour, shaken to your lucky seed — cheers!",
  },
  {
    id: "beta_blocker",
    kind: "op",
    name: "Beta Blocker",
    sig: "Beta(uint64)",
    blurb: "AFFECTION.Beta(seed), tall cobalt highball.",
    colorHex: "#408cff",
    itemCode: 25,
    roundPriceAffection: 2,
    takesSeed: true,
    takesPhi: false,
    sunnyPourLine: "One tall Beta Blocker — cool as deep-field glass.",
  },
  {
    id: "upsilon_fizz",
    kind: "op",
    name: "Upsilon Fizz",
    sig: "Upsilon(uint64,bool)",
    blurb: "AFFECTION.Upsilon(seed, phi), sparkling with or without a twist of phi.",
    colorHex: "#ff4dd9",
    itemCode: 26,
    roundPriceAffection: 2,
    takesSeed: true,
    takesPhi: true,
    sunnyPourLine: "Upsilon Fizz! Watch the starlight rise in the glass.",
  },
  {
    id: "house_su",
    kind: "su",
    name: "The House Su",
    sig: "Su(address)",
    blurb: "CHEON.Su(TehSunFlowrScioety QING): grows your real Hypobar & Epibar here + 1 YUE.",
    colorHex: "#ffd94d",
    itemCode: 27,
    roundPriceAffection: 2,
    takesSeed: false,
    takesPhi: false,
    sunnyPourLine: "The House Su! Your TehSunFlowrScioety bars just climbed on-chain!",
  },
  {
    id: "house_round",
    kind: "round",
    name: "Round for the House",
    sig: "transfer(address,uint256)",
    blurb: "Sends 1 Ⓐ (+20 wei house-round code) directly to TehSunFlowrScioety QING's till.",
    colorHex: "#ffcb6b",
    itemCode: 20,
    roundPriceAffection: 1,
    takesSeed: false,
    takesPhi: false,
    sunnyPourLine: "A ROUND FOR THE WHOLE PUB! Raise your glasses to TehSunFlowrScioety!",
  },
];

export interface BuiltDrinkCall {
  readonly to: Address;
  readonly data: Hex;
  readonly callText: string;
  readonly label: string;
}

export function buildSunnyDrinkCall(
  drink: SunnyBarDrinkItem,
  qingAddress: Address,
  seed: number,
  phi: boolean,
): BuiltDrinkCall {
  const safeSeed = Number(clampBarSeed(seed));
  switch (drink.id) {
    case "pi_shot":
      return {
        to: AFFECTION_ADDRESS,
        data: encodeAffectionPi(),
        callText: "AFFECTION.Pi()",
        label: `Sunny's Pub · ${drink.name}`,
      };
    case "rho_rocks":
      return {
        to: AFFECTION_ADDRESS,
        data: encodeAffectionRho(),
        callText: "AFFECTION.Rho()",
        label: `Sunny's Pub · ${drink.name}`,
      };
    case "generator_lager":
      return {
        to: AFFECTION_ADDRESS,
        data: encodeAffectionGenerate(),
        callText: "AFFECTION.Generate()",
        label: `Sunny's Pub · ${drink.name}`,
      };
    case "alpha_sour":
      return {
        to: AFFECTION_ADDRESS,
        data: encodeAffectionAlpha(safeSeed),
        callText: `AFFECTION.Alpha(${safeSeed})`,
        label: `Sunny's Pub · ${drink.name} (${safeSeed})`,
      };
    case "beta_blocker":
      return {
        to: AFFECTION_ADDRESS,
        data: encodeAffectionBeta(safeSeed),
        callText: `AFFECTION.Beta(${safeSeed})`,
        label: `Sunny's Pub · ${drink.name} (${safeSeed})`,
      };
    case "upsilon_fizz":
      return {
        to: AFFECTION_ADDRESS,
        data: encodeAffectionUpsilon(safeSeed, phi),
        callText: `AFFECTION.Upsilon(${safeSeed}, ${phi ? "true" : "false"})`,
        label: `Sunny's Pub · ${drink.name}`,
      };
    case "house_su":
      return {
        to: addr("CHEON"),
        data: encodeSu(qingAddress),
        callText: `CHEON.Su(${qingAddress.slice(0, 6)}…${qingAddress.slice(-4)})`,
        label: "Sunny's Pub · The House Su (CHEON.Su)",
      };
    case "house_round": {
      const amountWei = encodeTicketWei(drink.itemCode, 1, drink.roundPriceAffection);
      return {
        to: AFFECTION_ADDRESS,
        data: encodeErc20Transfer(qingAddress, amountWei),
        callText: `AFFECTION.transfer(QING, 1 Ⓐ + 20 wei)`,
        label: "Sunny's Pub · Round for the House (1 Ⓐ)",
      };
    }
  }
}

// --- Decoded Return Previews for Su & Beat DRYRUNs ---------------------------

export interface DecodedSuReturn {
  readonly charge: bigint;
  readonly hypobarAfter: bigint;
  readonly epibarAfter: bigint;
}

export function decodeSuReturn(result: Hex | null): DecodedSuReturn | null {
  if (!result || result.length < 2 + 64 * 3) return null;
  try {
    const out = decodeFunctionResult({
      abi: CHEON_ACTION_ABI,
      functionName: "Su",
      data: result,
    }) as readonly [bigint, bigint, bigint];
    return {
      charge: out[0],
      hypobarAfter: out[1],
      epibarAfter: out[2],
    };
  } catch {
    return null;
  }
}

export interface DecodedBeatReturn {
  readonly dione: bigint;
  readonly charge: bigint;
  readonly deimos: bigint;
  readonly yeo: bigint;
}

export function decodeBeatReturn(result: Hex | null): DecodedBeatReturn | null {
  if (!result || result.length < 2 + 64 * 4) return null;
  try {
    const out = decodeFunctionResult({
      abi: META_ACTION_ABI,
      functionName: "Beat",
      data: result,
    }) as readonly [bigint, bigint, bigint, bigint];
    return {
      dione: out[0],
      charge: out[1],
      deimos: out[2],
      yeo: out[3],
    };
  } catch {
    return null;
  }
}

// --- Live Simulated `RING.Eta()` Beat Readiness (`venueState.ts` parity) -----

export type EtaSlots = readonly [bigint, bigint, bigint, bigint];

export const ETA_NO_LINEAGE_SELECTOR = "0x12efd467"; // NotStarted(address)
export const ETA_ZERO_HOLDINGS_SELECTOR = "0x98aaa293"; // ZeroHoldings(address)

export function isFreshEta(slots: EtaSlots): boolean {
  return slots[0] === 14n && slots[1] === 0n && slots[2] === 0n && slots[3] === 0n;
}

export function isEtaReady(slots: EtaSlots): boolean {
  // Both META.Beat divisors (Iota slot 1 AND Chao slot 2) must be nonzero
  return slots[1] !== 0n && slots[2] !== 0n;
}

export function isEtaNoLineageError(e: unknown): boolean {
  const data = revertDataOf(e);
  if (data && data.toLowerCase().startsWith(ETA_NO_LINEAGE_SELECTOR)) return true;
  const msg = e instanceof Error ? e.message : String(e);
  return msg.toLowerCase().includes(ETA_NO_LINEAGE_SELECTOR) || msg.includes("NotStarted");
}

export function isEtaZeroHoldingsError(e: unknown): boolean {
  const data = revertDataOf(e);
  if (data && data.toLowerCase().startsWith(ETA_ZERO_HOLDINGS_SELECTOR)) return true;
  const msg = e instanceof Error ? e.message : String(e);
  return msg.toLowerCase().includes(ETA_ZERO_HOLDINGS_SELECTOR) || msg.includes("ZeroHoldings");
}

export type BeatReadinessStatus =
  | "no-wallet"
  | "ready"
  | "unseeded"
  | "not-started"
  | "zero-holdings"
  | "error";

export interface BeatReadinessResult {
  readonly status: BeatReadinessStatus;
  readonly slots: EtaSlots | null;
  readonly summary: string;
  readonly detail: string;
}

export function classifyEtaResult(slots: EtaSlots): BeatReadinessResult {
  if (isEtaReady(slots)) {
    return {
      status: "ready",
      slots,
      summary: "READY — both Beat divisors (Iota & Chao) are nonzero",
      detail: `Simulated RING.Eta() = [${slots.map((s) => s.toString()).join(", ")}]. META.Beat(Waat) will not divide by zero.`,
    };
  }
  if (isFreshEta(slots)) {
    return {
      status: "unseeded",
      slots,
      summary: "UNSEEDED (14, 0, 0, 0) — Beat would panic 0x12",
      detail:
        "Hold the 4 seed tokens to wake Eta: Fomalhaute + Fornax on your LAU, plus Tethys (CHO) + Phobos (qZů) on wallet/LAU/YUE.",
    };
  }
  return {
    status: "unseeded",
    slots,
    summary: "PARTIALLY SEEDED — zero divisor in Iota or Chao (Beat would panic 0x12)",
    detail: `Simulated RING.Eta() = [${slots.map((s) => s.toString()).join(", ")}]. Both slot 1 (Iota) and slot 2 (Chao) must be nonzero.`,
  };
}

export function classifyEtaError(err: unknown): BeatReadinessResult {
  if (isEtaNoLineageError(err)) {
    return {
      status: "not-started",
      slots: null,
      summary: "NO YUE VAULT (NotStarted 0x12efd467)",
      detail: "Open your YUE vault (SEI.Start) and complete onboarding before pulsing Beat.",
    };
  }
  if (isEtaZeroHoldingsError(err)) {
    return {
      status: "zero-holdings",
      slots: null,
      summary: "ZERO YUE HOLDINGS (ZeroHoldings 0x98aaa293)",
      detail: "Wallet holds 0 of its own YUE token. Run CHOA.Play(LAU) to mint your first YUE.",
    };
  }
  const data = revertDataOf(err);
  const decoded = decodeCustomError(undefined, data);
  const hint = hintForDecodedError(decoded);
  return {
    status: "error",
    slots: null,
    summary: decoded ? `RING.Eta() reverted: ${decoded}` : "RING.Eta() probe failed (—)",
    detail: hint ?? (err instanceof Error ? err.message : String(err)),
  };
}

let cachedRingEtaAbi: Promise<Abi> | null = null;

/** Runs a simulated `RING.Eta()` call from `account` (explicit preview; never sends). */
export async function readBeatReadiness(
  client: PublicClient,
  account: Address | null,
): Promise<BeatReadinessResult> {
  if (!account) {
    return {
      status: "no-wallet",
      slots: null,
      summary: "Connect or unlock a wallet to probe RING.Eta()",
      detail: "RING.Eta() simulates from your wallet address to check Beat readiness.",
    };
  }
  try {
    if (!cachedRingEtaAbi) {
      cachedRingEtaAbi = loadAbi("RING.json").catch(() => RING_ETA_ABI as unknown as Abi);
    }
    const abi = await cachedRingEtaAbi;
    const data = encodeFunctionData({ abi: RING_ETA_ABI, functionName: "Eta" });
    const raw = await client.call({ to: addr("RING"), data, account });
    const hex = (raw.data ?? "0x") as Hex;
    const decoded = decodeFunctionResult({
      abi,
      functionName: "Eta",
      data: hex,
    }) as readonly [bigint, bigint, bigint, bigint];
    const slots: EtaSlots = [
      decoded[0] ?? 0n,
      decoded[1] ?? 0n,
      decoded[2] ?? 0n,
      decoded[3] ?? 0n,
    ];
    return classifyEtaResult(slots);
  } catch (err) {
    return classifyEtaError(err);
  }
}

/**
 * Probes `LAU.Username()` directly on a pre-registration `pendingLau` contract
 * (`Username()` reverting while unset maps cleanly to `null`).
 */
export async function readPendingLauUsername(
  client: PublicClient,
  lau: Address | null,
): Promise<string | null> {
  if (!lau || lau.toLowerCase() === ZERO_ADDRESS) return null;
  try {
    const u = (await client.readContract({
      address: lau,
      abi: [LAU_ACTION_ABI[2]],
      functionName: "Username",
    })) as string;
    const trimmed = u.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

const EXTRA_ACTION_ABI = [
  {
    type: "function",
    name: "transfer",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "Withdraw",
    stateMutability: "nonpayable",
    inputs: [
      { name: "what", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "Purchase",
    stateMutability: "nonpayable",
    inputs: [
      { name: "_t", type: "address" },
      { name: "_a", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "Redeem",
    stateMutability: "nonpayable",
    inputs: [
      { name: "_t", type: "address" },
      { name: "_a", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "New",
    stateMutability: "nonpayable",
    inputs: [{ name: "Integrative", type: "address" }],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "Take",
    stateMutability: "nonpayable",
    inputs: [{ name: "qing", type: "address" }],
    outputs: [],
  },
] as const;

export const NEW_QING_TOPIC =
  "0x692bc76be0a4b0d71d90e36ee97b1f3c4141095ea3c22b01b9f620da2e4b5e2e" as const;

export function encodeLauWithdraw(what: Address, amount: bigint): Hex {
  return encodeFunctionData({
    abi: EXTRA_ACTION_ABI,
    functionName: "Withdraw",
    args: [what, amount],
  });
}

export function encodeQingPurchase(token: Address, amount: bigint): Hex {
  return encodeFunctionData({
    abi: EXTRA_ACTION_ABI,
    functionName: "Purchase",
    args: [token, amount],
  });
}

export function encodeQingRedeem(token: Address, amount: bigint): Hex {
  return encodeFunctionData({
    abi: EXTRA_ACTION_ABI,
    functionName: "Redeem",
    args: [token, amount],
  });
}

export function encodeMapNew(asset: Address): Hex {
  return encodeFunctionData({
    abi: EXTRA_ACTION_ABI,
    functionName: "New",
    args: [asset],
  });
}

export function encodeDoTake(qing: Address): Hex {
  return encodeFunctionData({
    abi: EXTRA_ACTION_ABI,
    functionName: "Take",
    args: [qing],
  });
}

export function decodeNewQingFromLogs(
  logs: ReadonlyArray<{ readonly topics: readonly Hex[]; readonly data: Hex }>,
): { readonly qing: Address; readonly asset: Address; readonly waat: bigint } | null {
  for (const log of logs) {
    if ((log.topics[0] ?? "").toLowerCase() !== NEW_QING_TOPIC) continue;
    try {
      const [qing, asset, waat] = decodeAbiParameters(
        [
          { type: "address", name: "Qing" },
          { type: "address", name: "Integrative" },
          { type: "uint256", name: "Waat" },
        ],
        log.data,
      );
      return { qing, asset, waat };
    } catch {
      /* continue */
    }
  }
  return null;
}

/** Lazy-loads the matching canonical solc ABI for custom error decoding in `txGate`. */
export async function loadActionAbi(
  file:
    | "CHEON.json"
    | "META.json"
    | "QING.json"
    | "LAU.json"
    | "LAUFactory.json"
    | "CHO.json"
    | "SEI.json"
    | "CHOA.json"
    | "YUE.json"
    | "MAP.json"
    | "IERC20.json",
): Promise<Abi | undefined> {
  try {
    return await loadAbi(file);
  } catch {
    return undefined;
  }
}
