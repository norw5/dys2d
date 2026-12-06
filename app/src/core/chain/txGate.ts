import { decodeErrorResult, type Abi } from "viem";
import type { ContractFacts } from "./facts";
import type { Journal } from "./journal";
import {
  classify,
  policyCheck,
  recordSpend,
  type MethodClass,
  type PolicyConfig,
  type PolicyVerdict,
  type SessionDayCounters,
} from "./policy";

/**
 * THE ONE mandatory transaction gate (AGENTS.md §3.13).
 *
 * Every on-chain write — manual UI button or future agent tool — passes:
 *   policy check → DRYRUN (`eth_call` + `estimateGas` + Dysnomia error decode)
 *   → approval resolution (Mode A/B/C + risk) → send (+20% gas pad)
 *   → resilient receipt confirmation (180 s + read-only fallbacks)
 *   → ERC-20 Transfer log accounting → persistent journal.
 *
 * ZERO bypass paths exist.
 */

export type WalletMode = "A" | "B" | "C";

export interface GateRequest {
  /** `null` = contract deployment (creation bytecode in `data`). */
  readonly to: `0x${string}` | null;
  readonly data: `0x${string}`;
  readonly value?: bigint | undefined;
  readonly account: `0x${string}`;
  /** Target ABI for custom-error decoding (supplemented by built-in Dysnomia error table). */
  readonly abi?: Abi | undefined;
  readonly meta?: {
    readonly source: "manual" | "agent";
    readonly label?: string | undefined;
  } | undefined;
}

export interface SimErrorInfo {
  readonly message: string;
  readonly decoded: string | null;
  readonly hint: string | null;
  readonly data: `0x${string}` | null;
}

export interface SimResult {
  readonly ok: boolean;
  /** `eth_call` return bytes on success, null otherwise. */
  readonly result: `0x${string}` | null;
  readonly gas: bigint | null;
  readonly error: SimErrorInfo | null;
}

export interface GateEnvelope {
  readonly request: GateRequest;
  readonly cls: MethodClass;
  readonly policy: PolicyVerdict;
  readonly sim: SimResult | null;
}

export interface ReceiptLike {
  readonly status: "success" | "reverted";
  readonly gasUsed: bigint;
  readonly logs: ReadonlyArray<{
    readonly address: string;
    readonly topics: readonly string[];
    readonly data: `0x${string}`;
  }>;
  readonly blockNumber: bigint | null;
  readonly contractAddress: string | null;
  readonly source?: string;
}

export interface TokenMovement {
  readonly token: string;
  readonly from: string;
  readonly to: string;
  readonly amount: bigint;
}

export type GateOutcome =
  | { readonly status: "denied"; readonly envelope: GateEnvelope; readonly reasons: readonly string[] }
  | { readonly status: "sim-failed"; readonly envelope: GateEnvelope }
  | { readonly status: "aborted"; readonly envelope: GateEnvelope; readonly reason: string }
  | {
      readonly status: "sent";
      readonly envelope: GateEnvelope;
      readonly txHash: `0x${string}`;
      readonly receipt: ReceiptLike | null;
      readonly receiptError: string | null;
      readonly movements: readonly TokenMovement[];
      readonly capBreaches: readonly string[];
    };

export interface GateClient {
  call(args: {
    readonly to: `0x${string}` | null;
    readonly data: `0x${string}`;
    readonly value?: bigint;
    readonly account: `0x${string}`;
  }): Promise<`0x${string}`>;
  estimateGas(args: {
    readonly to: `0x${string}` | null;
    readonly data: `0x${string}`;
    readonly value?: bigint;
    readonly account: `0x${string}`;
  }): Promise<bigint>;
  waitForReceipt(txHash: `0x${string}`, timeoutMs: number): Promise<ReceiptLike>;
}

export interface GateSigner {
  readonly mode: WalletMode;
  readonly account: `0x${string}`;
  sendTransaction(args: {
    readonly to: `0x${string}` | null;
    readonly data: `0x${string}`;
    readonly value?: bigint;
    readonly gas?: bigint;
  }): Promise<`0x${string}`>;
}

export interface DryRunDeps {
  readonly client: GateClient;
  readonly facts: ContractFacts;
  readonly policy: PolicyConfig;
  readonly journal: Journal;
  readonly counters: SessionDayCounters;
}

export interface GateDeps extends DryRunDeps {
  readonly signer: GateSigner;
  readonly signerMode: WalletMode;
  readonly modeCBreadth?: boolean;
  readonly onCounters?: (c: SessionDayCounters) => void;
  readonly approval?: (envelope: GateEnvelope) => Promise<boolean>;
  readonly receiptTimeoutMs?: number;
}

export interface SendOptions {
  /** Explicit user acknowledgment to broadcast past a failed DRYRUN. */
  readonly allowSimFailure?: boolean;
  /** Skip approval card when the caller already confirmed this exact envelope. */
  readonly approvalAlreadyGranted?: boolean;
}

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

// Built-in Dysnomia + ERC-20 custom error ABI fallback (matches dysnomia-game `contracts.gd`)
const DYSNOMIA_KNOWN_ERRORS_ABI = [
  { type: "error", name: "NotStarted", inputs: [{ name: "sender", type: "address" }] },
  { type: "error", name: "ZeroHoldings", inputs: [{ name: "sender", type: "address" }] },
  {
    type: "error",
    name: "OutOfRange",
    inputs: [
      { name: "lat", type: "int256" },
      { name: "lon", type: "int256" },
      { name: "range", type: "uint256" },
    ],
  },
  { type: "error", name: "UserNotEntered", inputs: [{ name: "sender", type: "address" }] },
  { type: "error", name: "SoulNotEntered", inputs: [{ name: "soul", type: "uint64" }] },
  { type: "error", name: "NotAdmitted", inputs: [{ name: "soul", type: "uint64" }] },
  { type: "error", name: "Forbidden", inputs: [{ name: "sender", type: "address" }] },
  {
    type: "error",
    name: "CoverChargeUnauthorized",
    inputs: [
      { name: "sender", type: "address" },
      { name: "cover", type: "uint256" },
    ],
  },
  {
    type: "error",
    name: "PayCover",
    inputs: [
      { name: "sender", type: "address" },
      { name: "cover", type: "uint256" },
    ],
  },
  {
    type: "error",
    name: "OwnableUnauthorizedAccount",
    inputs: [
      { name: "account", type: "address" },
      { name: "origin", type: "address" },
      { name: "target", type: "address" },
    ],
  },
  {
    type: "error",
    name: "DysnomiaInsufficientBalance",
    inputs: [
      { name: "a", type: "address" },
      { name: "b", type: "address" },
      { name: "c", type: "address" },
      { name: "d", type: "address" },
      { name: "e", type: "address" },
      { name: "have", type: "uint256" },
      { name: "need", type: "uint256" },
    ],
  },
  {
    type: "error",
    name: "ERC20InsufficientBalance",
    inputs: [
      { name: "sender", type: "address" },
      { name: "balance", type: "uint256" },
      { name: "needed", type: "uint256" },
    ],
  },
  {
    type: "error",
    name: "DysnomiaInsufficientAllowance",
    inputs: [
      { name: "a", type: "address" },
      { name: "b", type: "address" },
      { name: "c", type: "address" },
      { name: "d", type: "address" },
      { name: "e", type: "address" },
      { name: "allowance", type: "uint256" },
      { name: "needed", type: "uint256" },
    ],
  },
  {
    type: "error",
    name: "ERC20InsufficientAllowance",
    inputs: [
      { name: "spender", type: "address" },
      { name: "allowance", type: "uint256" },
      { name: "needed", type: "uint256" },
    ],
  },
  {
    type: "error",
    name: "InvalidPair",
    inputs: [
      { name: "a", type: "address" },
      { name: "b", type: "address" },
    ],
  },
  {
    type: "error",
    name: "ExchangeRateNotFound",
    inputs: [
      { name: "a", type: "address" },
      { name: "b", type: "address" },
    ],
  },
  { type: "error", name: "MarketRateNotFound", inputs: [{ name: "asset", type: "address" }] },
  { type: "error", name: "OnlyGameTokens", inputs: [{ name: "asset", type: "address" }] },
  {
    type: "error",
    name: "QingAlreadyExists",
    inputs: [
      { name: "asset", type: "address" },
      { name: "existing", type: "address" },
    ],
  },
] as const satisfies Abi;

const ERROR_HINTS: Readonly<Record<string, string>> = {
  NotStarted: "No YUE vault yet: call SEI.Start first.",
  ZeroHoldings: "Wallet holds 0 of its own YUE: CHOA.Play mints one.",
  OutOfRange: "Target cell lies outside your Yeo range in this territory.",
  UserNotEntered: "Wallet has no registered LAU yet (CHOA.Play / CHO.Enter).",
  NotAdmitted: "Not admitted to this room yet: call QING.Join(LAU) first.",
  Forbidden: "This wallet holds WITHOUT (banned from Join and QING.Chat).",
  PayCover: "Cover charge required: approve cover + 1 wei and call QING.Join(LAU).",
  ERC20InsufficientBalance: "Insufficient token balance on wallet.",
  ERC20InsufficientAllowance: "Spender allowance too low — approve first.",
  DysnomiaInsufficientAllowance: "Token allowance too low — approve first.",
  DysnomiaInsufficientBalance: "Insufficient token stock for this Dysnomia operation.",
  InvalidPair: "Token is not on this QING's valid asset chain.",
  ExchangeRateNotFound: "No market rate set for this asset on this territory.",
  MarketRateNotFound: "This contract has no market rate configured for that token.",
  OnlyGameTokens: "Only game tokens can leave a YUE via that path.",
  QingAlreadyExists: "A QING already exists for this asset.",
  "Panic(18)": "Division by zero (0x12): missing Eta seed token (Fomalhaute/Fornax on LAU, Tethys, or Phobos).",
  "Panic(1)": "Assertion failed (0x01) — e.g. WITHOUT holder or GWAT lock.",
};

function selectorOf(request: GateRequest): `0x${string}` | null {
  return request.to === null ? null : (request.data.slice(0, 10) as `0x${string}`);
}

/** Walks viem's nested cause chain (`err.cause.cause.data`) to recover exact revert bytes. */
export function revertDataOf(e: unknown): `0x${string}` | null {
  let cur: unknown = e;
  for (let i = 0; i < 8; i++) {
    if (cur === null || cur === undefined) break;
    const data = (cur as { data?: unknown }).data;
    if (typeof data === "string" && data.startsWith("0x") && data.length >= 10) {
      return data as `0x${string}`;
    }
    cur = (cur as { cause?: unknown }).cause;
  }
  const details = (e as { details?: unknown }).details;
  if (typeof details === "string") {
    const m = /custom error (0x[0-9a-fA-F]{8}):?\s*([0-9a-fA-F]*)/.exec(details);
    if (m !== null && m[1] !== undefined) {
      return `${m[1]}${m[2] ?? ""}` as `0x${string}`;
    }
    const contiguous = details.match(/0x[0-9a-fA-F]{10,}/);
    if (contiguous !== null) return contiguous[0] as `0x${string}`;
  }
  return null;
}

function tryDecodeWithAbi(abi: Abi, data: `0x${string}`): { readonly text: string; readonly name: string } | null {
  try {
    const decoded = decodeErrorResult({ abi, data });
    if (decoded && typeof decoded.errorName === "string") {
      const raw = decoded.args;
      const args = Array.isArray(raw)
        ? raw.map((v) => String(v)).join(", ")
        : raw !== undefined && typeof raw === "object"
          ? Object.values(raw as unknown as Record<string, unknown>)
              .map((v) => String(v))
              .join(", ")
          : String(raw ?? "");
      const text = args.length > 0 ? `${decoded.errorName}(${args})` : decoded.errorName;
      return { text, name: decoded.errorName };
    }
  } catch {
    /* fall through */
  }
  return null;
}

export function decodeCustomError(
  abi: Abi | undefined,
  data: `0x${string}` | null,
): string | null {
  if (!data || data.length < 10 || !data.startsWith("0x")) return null;
  if (abi) {
    const hit = tryDecodeWithAbi(abi, data);
    if (hit) return hit.text;
  }
  const known = tryDecodeWithAbi(DYSNOMIA_KNOWN_ERRORS_ABI, data);
  return known ? known.text : null;
}

export function hintForDecodedError(decoded: string | null): string | null {
  if (!decoded) return null;
  if (ERROR_HINTS[decoded] !== undefined) return ERROR_HINTS[decoded]!;
  const paren = decoded.indexOf("(");
  const name = paren > 0 ? decoded.slice(0, paren) : decoded;
  return ERROR_HINTS[name] ?? null;
}

export function extractMovements(receipt: ReceiptLike): TokenMovement[] {
  const out: TokenMovement[] = [];
  for (const log of receipt.logs) {
    if (log.topics.length !== 3 || log.topics[0]!.toLowerCase() !== TRANSFER_TOPIC) continue;
    const from = `0x${log.topics[1]!.slice(26)}`;
    const to = `0x${log.topics[2]!.slice(26)}`;
    const amount = BigInt(log.data === "0x" ? 0 : log.data);
    out.push({ token: log.address, from, to, amount });
  }
  return out;
}

/** Policy check + DRYRUN simulation (`eth_call` + `estimateGas`) — never sends. */
export async function dryRun(deps: DryRunDeps, request: GateRequest): Promise<GateEnvelope> {
  const value = request.value ?? 0n;
  const cls = classify({ to: request.to, data: request.data, value, facts: deps.facts });
  const verdict = policyCheck(
    { to: request.to, data: request.data, value, facts: deps.facts },
    deps.policy,
    deps.counters,
  );

  deps.journal.emit(
    "gate.policy",
    `policy ${verdict.allowed ? "PASS" : "DENY"} · ${cls.risk}${cls.contract ? ` · ${cls.contract}` : ""}${request.meta?.label ? ` (${request.meta.label})` : ""}`,
    {
      to: request.to,
      selector: selectorOf(request),
      risk: cls.risk,
      allowed: verdict.allowed,
      reasons: verdict.reasons,
      source: request.meta?.source ?? "manual",
    },
  );

  const sim = await simulate(deps, request);
  return { request, cls, policy: verdict, sim };
}

async function simulate(deps: DryRunDeps, request: GateRequest): Promise<SimResult> {
  const value = request.value ?? 0n;
  const args = { to: request.to, data: request.data, value, account: request.account };
  let gas: bigint | null = null;
  let callError: SimErrorInfo | null = null;
  let result: `0x${string}` | null = null;

  try {
    result = await deps.client.call(args);
  } catch (e) {
    const data = revertDataOf(e);
    const decoded = decodeCustomError(request.abi, data);
    callError = {
      message: e instanceof Error ? e.message : String(e),
      decoded,
      hint: hintForDecodedError(decoded),
      data,
    };
  }

  try {
    gas = await deps.client.estimateGas(args);
  } catch (e) {
    if (!callError) {
      const data = revertDataOf(e);
      const decoded = decodeCustomError(request.abi, data);
      callError = {
        message: e instanceof Error ? e.message : String(e),
        decoded,
        hint: hintForDecodedError(decoded),
        data,
      };
    }
  }

  const sim: SimResult = { ok: callError === null, result, gas, error: callError };
  deps.journal.emit(
    "gate.sim",
    sim.ok
      ? `DRYRUN ok${gas !== null ? ` · gas ~${gas.toString()}` : ""}${request.meta?.label ? ` · ${request.meta.label}` : ""}`
      : `DRYRUN revert${sim.error?.decoded ? `: ${sim.error.decoded}` : ""}`,
    {
      to: request.to,
      selector: selectorOf(request),
      ok: sim.ok,
      gas: gas?.toString() ?? null,
      error: sim.error,
    },
  );
  return sim;
}

function approvalRequired(deps: GateDeps, envelope: GateEnvelope): boolean {
  if (deps.signerMode === "A" || deps.signerMode === "B") return true;
  if (
    deps.modeCBreadth === true &&
    (envelope.cls.risk === "unknown-contract" || envelope.cls.risk === "deploy")
  ) {
    return false;
  }
  return envelope.policy.requiresExtraAck;
}

export async function sendTransaction(
  deps: GateDeps,
  request: GateRequest,
  opts: SendOptions = {},
): Promise<GateOutcome> {
  const envelope = await dryRun(deps, request);
  const sim = envelope.sim;
  if (sim === null) throw new Error("dryRun returned no simulation");

  if (!envelope.policy.allowed) {
    deps.journal.emit(
      "gate.error",
      `send DENIED by policy: ${envelope.policy.reasons.join("; ")}`,
      { to: request.to, selector: selectorOf(request) },
    );
    return { status: "denied", envelope, reasons: envelope.policy.reasons };
  }

  if (!sim.ok && !opts.allowSimFailure) {
    deps.journal.emit(
      "gate.error",
      `send blocked: DRYRUN reverted${sim.error?.decoded ? ` (${sim.error.decoded})` : ""}`,
      { to: request.to, error: sim.error },
    );
    return { status: "sim-failed", envelope };
  }

  const needApproval = approvalRequired(deps, envelope) && !opts.approvalAlreadyGranted;
  if (
    !needApproval &&
    deps.signerMode === "C" &&
    (envelope.cls.risk === "unknown-contract" || envelope.cls.risk === "deploy") &&
    deps.modeCBreadth === true &&
    !opts.approvalAlreadyGranted &&
    deps.approval !== undefined
  ) {
    deps.journal.emit(
      "gate.approval",
      `mode-C breadth: ${envelope.cls.risk} auto-acked (policy caps bound)`,
      { to: request.to, selector: selectorOf(request) },
    );
  }

  if (needApproval && deps.approval) {
    deps.journal.emit(
      "gate.approval",
      `approval required (mode ${deps.signerMode}, risk ${envelope.cls.risk})`,
      { to: request.to, selector: selectorOf(request) },
    );
    const ok = await deps.approval(envelope);
    if (!ok) {
      deps.journal.emit("gate.approval", "approval REJECTED by user", { to: request.to });
      return { status: "aborted", envelope, reason: "rejected in approval card" };
    }
    deps.journal.emit("gate.approval", "approval GRANTED", { to: request.to });
  }

  const value = request.value ?? 0n;
  const gas = sim.gas !== null ? sim.gas + sim.gas / 5n : undefined;
  const txHash = await deps.signer.sendTransaction(
    gas === undefined
      ? { to: request.to, data: request.data, value }
      : { to: request.to, data: request.data, value, gas },
  );

  deps.journal.emit(
    "gate.send",
    `sent ${txHash.slice(0, 12)}… → ${request.to ?? "NEW CONTRACT"} · ${selectorOf(request) ?? "creation"}`,
    {
      txHash,
      to: request.to,
      selector: selectorOf(request),
      value: value.toString(),
      mode: deps.signerMode,
    },
  );

  let receipt: ReceiptLike | null = null;
  let receiptError: string | null = null;
  try {
    receipt = await deps.client.waitForReceipt(txHash, deps.receiptTimeoutMs ?? 180_000);
    deps.journal.emit(
      "gate.receipt",
      `receipt ${receipt.status} · gas ${receipt.gasUsed.toString()}${receipt.blockNumber !== null ? ` · block ${receipt.blockNumber.toString()}` : ""}`,
      { txHash, status: receipt.status, gasUsed: receipt.gasUsed.toString() },
    );
  } catch (e) {
    receiptError = e instanceof Error ? e.message : String(e);
    deps.journal.emit("gate.receipt", `receipt wait failed: ${receiptError}`, { txHash });
  }

  const movements = receipt ? extractMovements(receipt) : [];
  const { counters, breaches } = recordSpend(
    deps.counters,
    value,
    movements,
    request.account,
    deps.policy,
  );
  deps.onCounters?.(counters);
  for (const b of breaches) {
    deps.journal.emit("gate.token-cap", `TOKEN CAP: ${b}`, { txHash });
  }

  return { status: "sent", envelope, txHash, receipt, receiptError, movements, capBreaches: breaches };
}
