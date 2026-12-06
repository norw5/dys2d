/**
 * Deterministic Multi-Step Strategy & Plan Runner
 * (adapted from `dysnomia-ai-core-ng/app/src/agent/{planTools,planRunner}.ts`).
 *
 * When a user asks for a multi-step Dysnomia workflow (e.g. "quote & buy seed
 * tokens, then check Beat readiness" or "run 3 Su reactions on RatKing"), the
 * agent proposes a structured checklist via `plan_create`. Once the user clicks
 * **Approve & Run Plan**, each step executes deterministically with zero extra
 * LLM tokens while STILL routing every `sends: true` write strictly through
 * `txGate` (so Mode A/B approval modals still govern every transaction!).
 */

import type { ActorSlot, Journal } from "@/core/chain/journal";
import type {
  AgentPlan,
  AgentPlanStep,
  AgentRunEvent,
  AgentSlotId,
  AgentTool,
} from "./types";

export const PLAN_MAX_STEPS = 8;
export const PLAN_GOAL_MAX = 160;
export const PLAN_NOTE_MAX = 140;
export const PLAN_ARGS_CHAR_CAP = 1200;

const FORBIDDEN_IN_PLAN = new Set(["plan_create", "plan_get", "say_chat"]);

const BAD_LITERAL_PLACEHOLDER_RE =
  /<(tx[_-]?hash|hash|tx|txid|address|qing|lau|amount|result|output)>|(?<!\{)\{(tx[_-]?hash|hash|tx|txid)\}(?!\})|\[(tx[_-]?hash|hash|tx|txid)\]/i;

const TEMPLATE_TOKEN_RE = /\{\{\s*(prev|step(\d+))\.([A-Za-z0-9_.]+)\s*\}\}/g;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function readDottedField(obj: Record<string, unknown> | undefined, path: string): string | null {
  if (!obj) return null;
  let cur: unknown = obj;
  for (const part of path.split(".")) {
    if (!isPlainObject(cur) || !(part in cur)) return null;
    cur = cur[part];
  }
  if (typeof cur === "string" && cur.trim().length > 0) return cur;
  if (typeof cur === "number" || typeof cur === "bigint" || typeof cur === "boolean") {
    return String(cur);
  }
  return null;
}

function inspectPlanArgsForPlaceholders(
  value: unknown,
  stepIdx: number,
): string | null {
  if (typeof value === "string") {
    const bad = BAD_LITERAL_PLACEHOLDER_RE.exec(value);
    if (bad) {
      return `Step ${stepIdx + 1}: literal placeholder "${bad[0]}" is not allowed in plan args. Use "{{prev.txHash}}" / "{{step1.txHash}}" to interpolate a prior step output, or run step 1 directly before step 2.`;
    }
    for (const m of value.matchAll(TEMPLATE_TOKEN_RE)) {
      const ref = m[1] ?? "";
      const stepNum = m[2] ? Number(m[2]) : null;
      if (ref === "prev" && stepIdx === 0) {
        return `Step 1 cannot reference "{{prev.*}}" — there is no previous step.`;
      }
      if (stepNum !== null && (stepNum < 1 || stepNum > stepIdx)) {
        return `Step ${stepIdx + 1}: template "${m[0]}" must reference an earlier step (1..${stepIdx}).`;
      }
    }
    return null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const err = inspectPlanArgsForPlaceholders(item, stepIdx);
      if (err) return err;
    }
    return null;
  }
  if (isPlainObject(value)) {
    for (const v of Object.values(value)) {
      const err = inspectPlanArgsForPlaceholders(v, stepIdx);
      if (err) return err;
    }
  }
  return null;
}

/**
 * Interpolates `{{prev.field}}` and `{{stepN.field}}` templates inside plan step
 * arguments using earlier completed step outputs, failing fast if any reference
 * cannot be resolved so bogus literal placeholders can never be broadcast on-chain.
 */
export function resolvePlanStepArgs(
  rawArgs: Record<string, unknown>,
  completedResults: readonly (Record<string, unknown> | undefined)[],
  stepIdx: number,
): { readonly ok: true; readonly args: Record<string, unknown> } | { readonly ok: false; readonly error: string } {
  const resolveVal = (val: unknown): { ok: true; value: unknown } | { ok: false; error: string } => {
    if (typeof val === "string") {
      const bad = BAD_LITERAL_PLACEHOLDER_RE.exec(val);
      if (bad) {
        return { ok: false, error: `Refused literal placeholder "${bad[0]}" in step arguments.` };
      }
      let unresolved: string | null = null;
      const replaced = val.replace(TEMPLATE_TOKEN_RE, (full, ref: string, stepNumStr: string | undefined, field: string) => {
        const targetIdx =
          ref === "prev" ? stepIdx - 1 : stepNumStr ? Number(stepNumStr) - 1 : -1;
        const src = targetIdx >= 0 ? completedResults[targetIdx] : undefined;
        const resolved = readDottedField(src, field);
        if (resolved === null) {
          unresolved = `Template "${full}" could not resolve "${field}" from step ${targetIdx + 1} result.`;
          return full;
        }
        return resolved;
      });
      if (unresolved) return { ok: false, error: unresolved };
      if (/\{\{[^}]+\}\}/.test(replaced)) {
        return { ok: false, error: `Unresolved template syntax remained in "${replaced}".` };
      }
      return { ok: true, value: replaced };
    }
    if (Array.isArray(val)) {
      const out: unknown[] = [];
      for (const item of val) {
        const r = resolveVal(item);
        if (!r.ok) return r;
        out.push(r.value);
      }
      return { ok: true, value: out };
    }
    if (isPlainObject(val)) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val)) {
        const r = resolveVal(v);
        if (!r.ok) return r;
        out[k] = r.value;
      }
      return { ok: true, value: out };
    }
    return { ok: true, value: val };
  };

  const res = resolveVal(rawArgs);
  if (!res.ok) return res;
  return { ok: true, args: res.value as Record<string, unknown> };
}

export function validatePlanProposal<TCtx>(
  goalRaw: unknown,
  stepsRaw: unknown,
  availableTools: readonly AgentTool<TCtx>[],
):
  | {
      readonly ok: true;
      readonly goal: string;
      readonly steps: Array<{
        readonly tool: string;
        readonly args: Record<string, unknown>;
        readonly note: string;
        readonly sends: boolean;
      }>;
    }
  | { readonly ok: false; readonly error: string } {
  const goal = typeof goalRaw === "string" ? goalRaw.trim() : "";
  if (goal.length === 0) return { ok: false, error: "Plan goal is required." };
  if (goal.length > PLAN_GOAL_MAX) {
    return { ok: false, error: `Plan goal exceeds ${PLAN_GOAL_MAX} chars.` };
  }
  if (!Array.isArray(stepsRaw) || stepsRaw.length === 0) {
    return { ok: false, error: "Plan requires at least one step." };
  }
  if (stepsRaw.length > PLAN_MAX_STEPS) {
    return { ok: false, error: `Plan exceeds max ${PLAN_MAX_STEPS} steps.` };
  }

  const allowedNames = new Set(availableTools.map((t) => t.name));
  const out: Array<{
    tool: string;
    args: Record<string, unknown>;
    note: string;
    sends: boolean;
  }> = [];

  for (let i = 0; i < stepsRaw.length; i++) {
    const raw = stepsRaw[i];
    if (!isPlainObject(raw)) {
      return { ok: false, error: `Step ${i + 1} must be an object.` };
    }
    const tool = typeof raw["tool"] === "string" ? raw["tool"].trim() : "";
    if (!tool) return { ok: false, error: `Step ${i + 1}: tool name is required.` };
    if (FORBIDDEN_IN_PLAN.has(tool)) {
      return { ok: false, error: `Step ${i + 1}: "${tool}" cannot be scripted inside a plan.` };
    }
    if (!allowedNames.has(tool)) {
      return {
        ok: false,
        error: `Step ${i + 1}: tool "${tool}" is not enabled in this mode.`,
      };
    }
    const args = isPlainObject(raw["args"]) ? raw["args"] : {};
    if ("send" in args) {
      return {
        ok: false,
        error: `Step ${i + 1}: do not include "send" inside args; use the step-level "sends" boolean.`,
      };
    }
    if (JSON.stringify(args).length > PLAN_ARGS_CHAR_CAP) {
      return { ok: false, error: `Step ${i + 1}: args exceed ${PLAN_ARGS_CHAR_CAP} chars.` };
    }
    const placeholderErr = inspectPlanArgsForPlaceholders(args, i);
    if (placeholderErr) {
      return { ok: false, error: placeholderErr };
    }
    const note = typeof raw["note"] === "string" ? raw["note"].trim() : "";
    if (note.length > PLAN_NOTE_MAX) {
      return { ok: false, error: `Step ${i + 1}: note exceeds ${PLAN_NOTE_MAX} chars.` };
    }
    out.push({ tool, args, note, sends: raw["sends"] === true });
  }

  return { ok: true, goal, steps: out };
}

export function createProposedPlan(
  slotId: AgentSlotId,
  goal: string,
  steps: ReadonlyArray<{
    readonly tool: string;
    readonly args: Record<string, unknown>;
    readonly note: string;
    readonly sends: boolean;
  }>,
): AgentPlan {
  const id = `plan_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  return {
    id,
    slotId,
    goal,
    status: "proposed",
    createdAt: Date.now(),
    stopReason: null,
    steps: steps.map((s, i) => ({
      id: `${id}_s${i + 1}`,
      tool: s.tool,
      args: s.args,
      note: s.note,
      sends: s.sends,
      status: "pending",
    })),
  };
}

function sendSatisfied(result: Record<string, unknown>): boolean {
  return result["status"] === "sent" || result["noop"] === true;
}

export async function executeAgentPlan<TCtx>(params: {
  readonly plan: AgentPlan;
  readonly actor: ActorSlot;
  readonly tools: readonly AgentTool<TCtx>[];
  readonly toolCtx: TCtx;
  readonly journal: Journal;
  readonly signal: AbortSignal;
  readonly onPlanUpdate: (next: AgentPlan) => void;
  readonly onEvent?: ((ev: AgentRunEvent) => void) | undefined;
}): Promise<AgentPlan> {
  const { actor, tools, toolCtx, journal, signal, onPlanUpdate, onEvent } = params;
  const toolMap = new Map(tools.map((t) => [t.name, t]));
  let current: AgentPlan = { ...params.plan, status: "running", stopReason: null };
  onPlanUpdate(current);

  journal.emit(
    "agent.plan",
    `[${current.slotId}] plan running: ${current.goal} (${current.steps.length} steps)`,
    { planId: current.id, steps: current.steps.length },
    actor,
  );

  let stopReason: string | null = null;
  const steps: AgentPlanStep[] = [...current.steps];
  const completedResults: Array<Record<string, unknown> | undefined> = [];

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!;
    if (signal.aborted) {
      stopReason = "Stopped by user";
      break;
    }

    steps[i] = { ...step, status: "running" };
    current = { ...current, steps: [...steps] };
    onPlanUpdate(current);

    const callId = `${current.id}_s${i + 1}`;
    const resolved = resolvePlanStepArgs(step.args, completedResults, i);
    if (!resolved.ok) {
      steps[i] = { ...step, status: "error", error: resolved.error };
      for (let j = i + 1; j < steps.length; j++) {
        steps[j] = { ...steps[j]!, status: "skipped" };
      }
      stopReason = `Step ${i + 1} (${step.tool}): ${resolved.error}`;
      break;
    }
    const args: Record<string, unknown> = step.sends
      ? { ...resolved.args, send: true }
      : { ...resolved.args };
    onEvent?.({ type: "tool-call", slotId: current.slotId, id: callId, name: step.tool, args });

    const tool = toolMap.get(step.tool);
    let result: Record<string, unknown>;
    let threw = false;
    try {
      if (!tool) throw new Error(`Tool "${step.tool}" is not available in this mode.`);
      result = await tool.execute(args, toolCtx);
    } catch (e) {
      threw = true;
      result = { error: e instanceof Error ? e.message : String(e) };
    }

    const errStr = typeof result["error"] === "string" && result["error"].length > 0 ? result["error"] : null;
    const ok = !threw && errStr === null && (!step.sends || sendSatisfied(result));

    onEvent?.({
      type: "tool-result",
      slotId: current.slotId,
      id: callId,
      name: step.tool,
      result,
      ok,
    });

    if (!ok) {
      const why =
        errStr ??
        (step.sends
          ? `Send step did not confirm (status: ${String(result["status"] ?? "unknown")})`
          : "Step failed");
      steps[i] = { ...step, status: "error", error: why, result };
      for (let j = i + 1; j < steps.length; j++) {
        steps[j] = { ...steps[j]!, status: "skipped" };
      }
      stopReason = `Step ${i + 1} (${step.tool}): ${why}`;
      break;
    }

    completedResults[i] = result;
    steps[i] = { ...step, status: "ok", result };
    current = { ...current, steps: [...steps] };
    onPlanUpdate(current);
  }

  const finalPlan: AgentPlan = {
    ...current,
    steps,
    status: stopReason !== null ? "stopped" : "done",
    stopReason,
  };
  onPlanUpdate(finalPlan);
  journal.emit(
    "agent.plan",
    stopReason === null
      ? `[${finalPlan.slotId}] plan done (${steps.length}/${steps.length} steps)`
      : `[${finalPlan.slotId}] plan stopped: ${stopReason}`,
    { planId: finalPlan.id, status: finalPlan.status, stopReason },
    actor,
  );
  return finalPlan;
}
