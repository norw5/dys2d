import type { ContractFacts } from "./facts";
import type { ActorSlot } from "./journal";

/**
 * Policy half of the ONE mandatory txGate (AGENTS.md §3.13 & §3.15):
 * per-token / session / rolling-UTC-day caps, destination tiers, method-risk
 * classes. Strictly instantiable & persisted per actor (`player` vs `companion`)
 * so companion spend limits NEVER share or drain player limits.
 */

export type Wei = bigint;

export interface PolicyConfig {
  /** Max sends per browser session. */
  readonly maxTxPerSession: number;
  /** Max sends per rolling UTC day. */
  readonly maxTxPerDay: number;
  /** Max native PLS value (wei) per single send. */
  readonly maxValuePerTxWei: Wei;
  /** Max native PLS value (wei) per session. */
  readonly maxValuePerSessionWei: Wei;
  /** Max native PLS value (wei) per rolling UTC day. */
  readonly maxValuePerDayWei: Wei;
  /** Unknown destinations (not in perimeter): manual sends require extra ack. */
  readonly allowUnknownDestinations: boolean;
  /** Per-token session movement caps (wei), keyed by lowercase token address. */
  readonly perTokenSessionCapWei: Readonly<Record<string, Wei>>;
}

export const DEFAULT_POLICY: PolicyConfig = {
  maxTxPerSession: 40,
  maxTxPerDay: 120,
  maxValuePerTxWei: 1_000_000n * 10n ** 18n,
  maxValuePerSessionWei: 2_500_000n * 10n ** 18n,
  maxValuePerDayWei: 5_000_000n * 10n ** 18n,
  allowUnknownDestinations: true,
  perTokenSessionCapWei: {},
};

/** Tighter default guardrails for an autonomous companion wallet (Phase 4). */
export const DEFAULT_COMPANION_POLICY: PolicyConfig = {
  maxTxPerSession: 15,
  maxTxPerDay: 40,
  maxValuePerTxWei: 100_000n * 10n ** 18n,
  maxValuePerSessionWei: 250_000n * 10n ** 18n,
  maxValuePerDayWei: 500_000n * 10n ** 18n,
  // User-deployed Dysnomia contracts (Companion's own LAU for Void Chat/Username/Withdraw,
  // QINGs, YUE desks, and PulseX Router) are outside the static perimeter table; keeping
  // this enabled lets Mode B show its explicit extra-ack approval modal instead of hard-denying.
  allowUnknownDestinations: true,
  perTokenSessionCapWei: {},
};

export type DestinationTier = "perimeter" | "unknown";

export type RiskClass =
  | "read" // view/pure — never routed through send path
  | "standard" // nonpayable, public gate, perimeter destination
  | "privileged" // owners/bouncers gate
  | "value" // payable — value caps bind
  | "unknown-contract" // destination not in perimeter
  | "unknown-method" // unknown selector on a perimeter contract
  | "deploy"; // contract creation (`to: null`)

export interface MethodClass {
  readonly risk: RiskClass;
  readonly tier: DestinationTier;
  readonly gate: string | null;
  readonly metered: boolean;
  readonly reverts: readonly string[];
  readonly contract: string | null;
  readonly functionSig: string | null;
}

export interface PolicyCheckInput {
  /** `null` = contract deployment (creation bytecode in `data`). */
  readonly to: string | null;
  readonly data: `0x${string}`;
  readonly value: Wei;
  readonly facts: ContractFacts;
}

export function classify(input: PolicyCheckInput): MethodClass {
  if (input.to === null) {
    return {
      risk: "deploy",
      tier: "unknown",
      gate: null,
      metered: false,
      reverts: [],
      contract: null,
      functionSig: null,
    };
  }
  const to = input.to.toLowerCase();
  const entry = input.facts.byAddress[to];
  if (!entry) {
    return {
      risk: "unknown-contract",
      tier: "unknown",
      gate: null,
      metered: false,
      reverts: [],
      contract: null,
      functionSig: null,
    };
  }
  const selector = input.data.slice(0, 10).toLowerCase();
  const sig = entry.bySelector[selector];
  if (!sig) {
    return {
      risk: "unknown-method",
      tier: "perimeter",
      gate: null,
      metered: false,
      reverts: [],
      contract: entry.name,
      functionSig: null,
    };
  }
  const fn = entry.contract.functions[sig];
  if (!fn) {
    return {
      risk: "unknown-method",
      tier: "perimeter",
      gate: null,
      metered: false,
      reverts: [],
      contract: entry.name,
      functionSig: null,
    };
  }
  const mut = fn.mutability;
  let risk: RiskClass;
  if (mut === "view" || mut === "pure") risk = "read";
  else if (mut === "payable") risk = "value";
  else if (
    fn.gate === "owners" ||
    fn.gate === "bouncers" ||
    fn.gate === "internal" ||
    fn.gate === "private"
  ) {
    risk = "privileged";
  } else {
    risk = "standard";
  }
  return {
    risk,
    tier: "perimeter",
    gate: fn.gate,
    metered: fn.metered,
    reverts: fn.reverts,
    contract: entry.name,
    functionSig: sig,
  };
}

export interface PolicyVerdict {
  readonly allowed: boolean;
  readonly reasons: readonly string[];
  readonly risk: RiskClass;
  readonly tier: DestinationTier;
  /** Sends to unknown contracts/methods, deploys, or privileged gates require extra ack. */
  readonly requiresExtraAck: boolean;
}

export interface SessionDayCounters {
  readonly sessionTx: number;
  readonly sessionValueWei: Wei;
  readonly dayKey: string; // UTC yyyy-mm-dd
  readonly dayTx: number;
  readonly dayValueWei: Wei;
  /** Net token-out movements per session keyed by lowercase token address. */
  readonly tokenOutWei: Readonly<Record<string, Wei>>;
}

export function dayKeyOf(t: Date): string {
  return t.toISOString().slice(0, 10);
}

/** Rolling UTC-day aware counter initializer. */
export function freshCounters(now: Date, previous?: SessionDayCounters | null): SessionDayCounters {
  const key = dayKeyOf(now);
  if (previous && previous.dayKey === key) return previous;
  return {
    sessionTx: 0,
    sessionValueWei: 0n,
    dayKey: key,
    dayTx: 0,
    dayValueWei: 0n,
    tokenOutWei: {},
  };
}

export function policyCheck(
  input: PolicyCheckInput,
  policy: PolicyConfig,
  counters: SessionDayCounters,
): PolicyVerdict {
  const mc = classify(input);
  const reasons: string[] = [];
  let requiresExtraAck = false;

  if (mc.risk === "read") {
    reasons.push("read-only call routed through the send path — use DRYRUN/CALL instead");
  }
  if (mc.risk === "unknown-contract") {
    requiresExtraAck = true;
    if (!policy.allowUnknownDestinations) {
      reasons.push("destination is not in the perimeter and unknown destinations are disabled");
    }
  }
  if (mc.risk === "deploy") {
    requiresExtraAck = true;
    if (!policy.allowUnknownDestinations) {
      reasons.push("contract deployment disabled — unknown destinations are disabled");
    }
  }
  if (mc.risk === "unknown-method") requiresExtraAck = true;
  if (mc.risk === "privileged") requiresExtraAck = true;

  if (input.value > policy.maxValuePerTxWei) {
    reasons.push(
      `value ${input.value.toString()} exceeds per-tx cap ${policy.maxValuePerTxWei.toString()}`,
    );
  }
  if (counters.sessionTx >= policy.maxTxPerSession) {
    reasons.push(`session tx cap reached (${policy.maxTxPerSession})`);
  }
  if (counters.dayTx >= policy.maxTxPerDay) {
    reasons.push(`daily tx cap reached (${policy.maxTxPerDay})`);
  }
  if (counters.sessionValueWei + input.value > policy.maxValuePerSessionWei) {
    reasons.push("session PLS-value cap would be exceeded");
  }
  if (counters.dayValueWei + input.value > policy.maxValuePerDayWei) {
    reasons.push("daily PLS-value cap would be exceeded");
  }

  return {
    allowed: reasons.length === 0,
    reasons,
    risk: mc.risk,
    tier: mc.tier,
    requiresExtraAck,
  };
}

/** Post-receipt accounting: updates value spend & net token-out movements against caps. */
export function recordSpend(
  counters: SessionDayCounters,
  value: Wei,
  tokenMovements: ReadonlyArray<{
    readonly token: string;
    readonly from: string;
    readonly to: string;
    readonly amount: Wei;
  }>,
  account: string,
  policy: PolicyConfig,
): { readonly counters: SessionDayCounters; readonly breaches: readonly string[] } {
  const tokenOutWei: Record<string, Wei> = { ...counters.tokenOutWei };
  const breaches: string[] = [];
  const acct = account.toLowerCase();

  for (const m of tokenMovements) {
    if (m.from.toLowerCase() !== acct) continue;
    const key = m.token.toLowerCase();
    const out = (tokenOutWei[key] ?? 0n) + m.amount;
    tokenOutWei[key] = out;
    const cap = policy.perTokenSessionCapWei[key];
    if (cap !== undefined && out > cap) {
      breaches.push(
        `session cap exceeded for token ${key}: ${out.toString()} > ${cap.toString()}`,
      );
    }
  }

  const next: SessionDayCounters = {
    ...counters,
    sessionTx: counters.sessionTx + 1,
    dayTx: counters.dayTx + 1,
    sessionValueWei: counters.sessionValueWei + value,
    dayValueWei: counters.dayValueWei + value,
    tokenOutWei,
  };

  return { counters: next, breaches };
}

// --- Actor-Isolated Policy Persistence (`player` vs `companion`) -------------

interface StoredPolicy {
  maxTxPerSession: number;
  maxTxPerDay: number;
  maxValuePerTxWei: string;
  maxValuePerSessionWei: string;
  maxValuePerDayWei: string;
  allowUnknownDestinations: boolean;
  perTokenSessionCapWei: Record<string, string>;
}

export function policyStorageKey(actor: ActorSlot): string {
  return `dys2d.policy.${actor}.v1`;
}

export function defaultPolicyForActor(actor: ActorSlot): PolicyConfig {
  return actor === "companion" ? DEFAULT_COMPANION_POLICY : DEFAULT_POLICY;
}

export function loadPolicyForActor(actor: ActorSlot): PolicyConfig {
  const fallbackPolicy = defaultPolicyForActor(actor);
  try {
    if (typeof window === "undefined") return fallbackPolicy;
    const raw = window.localStorage.getItem(policyStorageKey(actor));
    if (!raw) return fallbackPolicy;
    const s = JSON.parse(raw) as Partial<StoredPolicy>;
    return {
      maxTxPerSession:
        typeof s.maxTxPerSession === "number" && s.maxTxPerSession > 0
          ? Math.trunc(s.maxTxPerSession)
          : fallbackPolicy.maxTxPerSession,
      maxTxPerDay:
        typeof s.maxTxPerDay === "number" && s.maxTxPerDay > 0
          ? Math.trunc(s.maxTxPerDay)
          : fallbackPolicy.maxTxPerDay,
      maxValuePerTxWei:
        typeof s.maxValuePerTxWei === "string"
          ? BigInt(s.maxValuePerTxWei)
          : fallbackPolicy.maxValuePerTxWei,
      maxValuePerSessionWei:
        typeof s.maxValuePerSessionWei === "string"
          ? BigInt(s.maxValuePerSessionWei)
          : fallbackPolicy.maxValuePerSessionWei,
      maxValuePerDayWei:
        typeof s.maxValuePerDayWei === "string"
          ? BigInt(s.maxValuePerDayWei)
          : fallbackPolicy.maxValuePerDayWei,
      allowUnknownDestinations:
        typeof s.allowUnknownDestinations === "boolean"
          ? s.allowUnknownDestinations
          : fallbackPolicy.allowUnknownDestinations,
      perTokenSessionCapWei: Object.fromEntries(
        Object.entries(s.perTokenSessionCapWei ?? {}).map(([k, v]) => [k, BigInt(v)]),
      ),
    };
  } catch {
    return fallbackPolicy;
  }
}

export function savePolicyForActor(actor: ActorSlot, p: PolicyConfig): void {
  const s: StoredPolicy = {
    maxTxPerSession: p.maxTxPerSession,
    maxTxPerDay: p.maxTxPerDay,
    maxValuePerTxWei: p.maxValuePerTxWei.toString(),
    maxValuePerSessionWei: p.maxValuePerSessionWei.toString(),
    maxValuePerDayWei: p.maxValuePerDayWei.toString(),
    allowUnknownDestinations: p.allowUnknownDestinations,
    perTokenSessionCapWei: Object.fromEntries(
      Object.entries(p.perTokenSessionCapWei).map(([k, v]) => [k, v.toString()]),
    ),
  };
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(policyStorageKey(actor), JSON.stringify(s));
    }
  } catch {
    /* storage unavailable */
  }
}
