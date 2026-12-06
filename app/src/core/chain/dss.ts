/**
 * DysnomiaSelfSnipe (`DSS`) Atomic World-Channel Bundler Helper & Per-Wallet Store
 * (ported from `dysnomia-ai-core-ng/app/src/chain/dssDesk.ts` & `state/dssStore.ts`).
 *
 * FORK-PINNED SEMANTICS:
 *  - Every owner action on a LAU meters 1 unit (`1e18`) into the LAU's own publicly
 *    purchasable pool at 1 Ⓐ/unit. Plain `LAU.Chat(text)` opens a front-run window
 *    between your chat line and your self-purchase.
 *  - Fixed `DSS` (`DysnomiaSelfSnipe` with the 1-line constructor fix; runtime byte-pinned)
 *    bundles `LAU.Chat(text)` + `AFFECTION.transferFrom(owner, dss, 1e18)` +
 *    `LAU.Purchase(AFFECTION, 1e18)` + forward to owner ATOMICALLY in one tx.
 *  - `DSS` exposes NO view getters (`owner()`, `LAU()`). Address must be captured from
 *    the creation receipt / CREATE1 prediction or adopted after structural validation
 *    (byte-for-byte `DSS_FIXED_RUNTIME` + storage slot `0x0` owner + slot `0x1` LAU).
 *  - Stored strictly keyed by lowercase deployer wallet address so Player and Companion
 *    wallets never collide (`AGENTS.md` §3.15).
 */

import {
  encodeFunctionData,
  getContractAddress,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import dssFixedCreationHex from "@/core/data/dss_fixed.creation.hex?raw";
import dssFixedRuntimeHex from "@/core/data/dss_fixed.runtime.hex?raw";

/** Verified fixed creation bytecode (takes `address _lau` as 32-byte ABI ctor arg). */
export const DSS_FIXED_CREATION = (
  "0x" + dssFixedCreationHex.trim().replace(/^0x/i, "")
) as Hex;

/** Verified fixed runtime bytecode (constant across all deploys; LAU lives in slot 1). */
export const DSS_FIXED_RUNTIME = (
  "0x" + dssFixedRuntimeHex.trim().replace(/^0x/i, "")
).toLowerCase() as Hex;

export const AFFECTION_UNIT = 10n ** 18n;

export const DSS_ABI = [
  {
    type: "function",
    name: "chatAndSnipe",
    stateMutability: "nonpayable",
    inputs: [{ name: "text", type: "string" }],
    outputs: [],
  },
  {
    type: "function",
    name: "chat",
    stateMutability: "nonpayable",
    inputs: [{ name: "text", type: "string" }],
    outputs: [],
  },
  {
    type: "function",
    name: "withdrawLAU",
    stateMutability: "payable",
    inputs: [{ name: "amount", type: "uint256" }],
    outputs: [],
  },
] as const;

// --- Calldata Encoders -------------------------------------------------------

export function encodeDssDeploy(lau: Address): Hex {
  return (DSS_FIXED_CREATION + lau.slice(2).toLowerCase().padStart(64, "0")) as Hex;
}

export function encodeDssChatAndSnipe(text: string): Hex {
  return encodeFunctionData({ abi: DSS_ABI, functionName: "chatAndSnipe", args: [text] });
}

export function encodeDssChat(text: string): Hex {
  return encodeFunctionData({ abi: DSS_ABI, functionName: "chat", args: [text] });
}

export function encodeDssWithdrawLau(amount: bigint): Hex {
  return encodeFunctionData({ abi: DSS_ABI, functionName: "withdrawLAU", args: [amount] });
}

// --- CREATE1 Prediction & Receipt / Lagging-RPC Resolution -------------------

export async function predictDssAddress(
  client: Pick<PublicClient, "getTransactionCount">,
  account: Address,
): Promise<Address> {
  const nonce = await client.getTransactionCount({ address: account });
  return getContractAddress({ opcode: "CREATE", from: account, nonce: BigInt(nonce) });
}

export function captureDssFromReceipt(outcome: {
  readonly status: string;
  readonly receipt?: { readonly contractAddress?: string | null } | null;
}): Address | null {
  if (outcome.status !== "sent") return null;
  const a = outcome.receipt?.contractAddress;
  return typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a) ? (a as Address) : null;
}

export interface DssDeploymentResolution {
  readonly address: Address | null;
  readonly source: "receipt" | "predicted" | null;
  readonly note: string;
}

export async function resolveDssDeployment(
  client: Pick<PublicClient, "getCode">,
  predicted: Address | null,
  receiptAddress: string | null,
  opts: {
    readonly attempts?: number;
    readonly delayMs?: number;
    readonly validate?: (address: Address) => Promise<boolean>;
  } = {},
): Promise<DssDeploymentResolution> {
  if (typeof receiptAddress === "string" && /^0x[0-9a-fA-F]{40}$/.test(receiptAddress)) {
    return { address: receiptAddress as Address, source: "receipt", note: "creation receipt" };
  }
  if (predicted === null) {
    return {
      address: null,
      source: null,
      note: "Creation receipt carried no contractAddress and no CREATE1 prediction was available — adopt the address via dss_setup(address) once confirmed.",
    };
  }
  const attempts = Math.max(1, opts.attempts ?? 6);
  const delayMs = Math.max(0, opts.delayMs ?? 1_500);
  for (let i = 0; i < attempts; i++) {
    try {
      const code = await client.getCode({ address: predicted });
      if (typeof code === "string" && code !== "0x") {
        if (opts.validate !== undefined) {
          const ok = await opts.validate(predicted).catch(() => false);
          if (!ok) {
            return {
              address: null,
              source: null,
              note: "Predicted CREATE1 address carries code that is not the fixed DSS (account nonce moved) — adopt the real receipt address via dss_setup(address).",
            };
          }
        }
        return {
          address: predicted,
          source: "predicted",
          note: "Receipt lacked contractAddress; predicted CREATE1 address carries verified fixed DSS code.",
        };
      }
    } catch {
      /* lagging node — retry */
    }
    if (i < attempts - 1 && delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  return {
    address: null,
    source: null,
    note: "Receipt lacked contractAddress and predicted CREATE1 address has no code yet — adopt via dss_setup(address) once confirmed.",
  };
}

// --- Structural Validation (Runtime + Slot 0 Owner + Slot 1 LAU) -------------

export interface DssValidation {
  readonly ok: boolean;
  readonly code: "match" | "mismatch" | "empty" | "unreadable";
  readonly owner: Address | null;
  readonly ownerMatches: boolean | null;
  readonly lau: Address | null;
  readonly lauMatches: boolean | null;
  readonly reason: string | null;
}

function slotAddress(slot: string | null | undefined): Address | null {
  if (typeof slot !== "string") return null;
  const hex = slot.replace(/^0x/i, "");
  if (hex.length !== 64) return null;
  return `0x${hex.slice(24)}` as Address;
}

export async function validateDss(
  client: Pick<PublicClient, "getCode" | "getStorageAt">,
  address: Address,
  account: Address,
  lau: Address,
): Promise<DssValidation> {
  const base = {
    owner: null,
    ownerMatches: null,
    lau: null,
    lauMatches: null,
  } as const;

  let code: string | undefined;
  try {
    code = await client.getCode({ address });
  } catch (e) {
    return {
      ...base,
      ok: false,
      code: "unreadable",
      reason: `could not read code at ${address}: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
  if (typeof code !== "string" || code === "0x") {
    return {
      ...base,
      ok: false,
      code: "empty",
      reason: "no contract code at that address (wrong chain, or not deployed)",
    };
  }
  if (code.toLowerCase() !== DSS_FIXED_RUNTIME) {
    return {
      ...base,
      ok: false,
      code: "mismatch",
      reason: "contract bytecode does not match the fixed DSS runtime",
    };
  }

  let ownerSlot: string | undefined;
  let lauSlot: string | undefined;
  try {
    [ownerSlot, lauSlot] = await Promise.all([
      client.getStorageAt({ address, slot: "0x0" }),
      client.getStorageAt({ address, slot: "0x1" }),
    ]);
  } catch (e) {
    return {
      ...base,
      ok: false,
      code: "match",
      reason: `runtime matches fixed DSS, but owner/LAU storage slots were unreadable: ${e instanceof Error ? e.message : String(e)}`,
    };
  }

  const owner = slotAddress(ownerSlot);
  const bound = slotAddress(lauSlot);
  const ownerMatches = owner !== null && owner.toLowerCase() === account.toLowerCase();
  const lauMatches = bound !== null && bound.toLowerCase() === lau.toLowerCase();
  const reasons: string[] = [];
  if (!ownerMatches) {
    reasons.push(`DSS owner is ${owner ?? "unreadable"}, not active account ${account}`);
  }
  if (!lauMatches) {
    reasons.push(`DSS binds LAU ${bound ?? "unreadable"}, not your LAU ${lau}`);
  }

  return {
    ok: ownerMatches && lauMatches,
    code: "match",
    owner,
    ownerMatches,
    lau: bound,
    lauMatches,
    reason: reasons.length > 0 ? reasons.join("; ") : null,
  };
}

// --- Per-Wallet Persistence (`localStorage`, isolated per deployer address) --

const DSS_STORAGE_KEY = "dys2d.dss.v1";

export interface DssRecord {
  readonly dss: Address;
  readonly lau: Address;
  readonly txHash: string | null;
  readonly source: "deploy" | "import";
  readonly t: number;
}

type DssMap = Record<string, DssRecord>;

function readStorageMap(): DssMap {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(DSS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as DssMap)
      : {};
  } catch {
    return {};
  }
}

let memoryMap: DssMap = readStorageMap();

function persistMap(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(DSS_STORAGE_KEY, JSON.stringify(memoryMap));
  } catch {
    /* storage unavailable */
  }
}

export function getStoredDss(account: Address | string | null | undefined): DssRecord | null {
  if (!account) return null;
  const key = account.trim().toLowerCase();
  return memoryMap[key] ?? null;
}

export function setStoredDss(account: Address, record: Omit<DssRecord, "t">): void {
  const key = account.toLowerCase();
  memoryMap = {
    ...memoryMap,
    [key]: { ...record, t: Date.now() },
  };
  persistMap();
}

export function clearStoredDss(account: Address): void {
  const key = account.toLowerCase();
  if (!(key in memoryMap)) return;
  const next = { ...memoryMap };
  delete next[key];
  memoryMap = next;
  persistMap();
}

/** Test-only helper to restore a clean slate between Vitest cases. */
export function resetDssStoreForTests(): void {
  memoryMap = {};
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(DSS_STORAGE_KEY);
    } catch {
      /* ignore */
    }
  }
}
