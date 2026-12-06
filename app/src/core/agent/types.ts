/**
 * Dual-Slot Agent Architecture Types (`AGENTS.md` §3.15 & Phase 4 Roadmap).
 *
 * Every runtime primitive (`graph.ts`, `planRunner.ts`, `agentStore.tsx`,
 * `AgentDrawer.tsx`) is parameterized by `AgentSlotId = "personal" | "companion"`
 * so Session 8's **Personal Dysnomia Ops Assistant** and Sessions 9–10's
 * concurrent **Embodied Companion** share ONE engine with strict isolation of:
 *  - conversation history & tool catalogs
 *  - OpenRouter model, turn budget & abort signals
 *  - wallets (`"player"` vs `"companion"`) & `txGate` policy/counters
 *  - untrusted public chat contexts (zero prompt-injection bleed across slots)
 */

import type { ActorSlot, Journal } from "@/core/chain/journal";
import type {
  AssistantTurn,
  StreamEvent,
  ToolSpec,
  Usage,
  WireMessage,
} from "./openrouter";

export type AgentSlotId = "personal" | "companion";

export type AgentToolCategory = "read" | "kb" | "write" | "plan" | "world" | "social";

export type AgentToolRisk = "knowledge" | "read" | "write" | "spatial" | "social";

export interface AgentTool<TCtx = unknown> {
  readonly name: string;
  readonly category: AgentToolCategory;
  readonly risk: AgentToolRisk;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  execute(args: Record<string, unknown>, ctx: TCtx): Promise<Record<string, unknown>>;
}

export function toToolSpecs<TCtx>(tools: readonly AgentTool<TCtx>[]): ToolSpec[] {
  return tools.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));
}

/**
 * Injectable LLM transport for both real OpenRouter SSE/JSON calls AND
 * deterministic Vitest / Headless Chrome scripted verification runs.
 */
export interface LlmTransportRequest {
  readonly slotId: AgentSlotId;
  readonly model: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly messages: readonly WireMessage[];
  readonly tools: readonly ToolSpec[];
  readonly streaming: boolean;
  readonly reasoning: boolean;
  readonly maxTokens: number;
  readonly temperature: number;
  readonly signal: AbortSignal;
}

export type LlmTransport = (
  req: LlmTransportRequest,
) => AsyncGenerator<StreamEvent, void, void> | Promise<AssistantTurn>;

export interface AgentRunBudget {
  readonly maxSteps: number;
  readonly maxTokens: number;
  readonly maxConsecutiveToolFailures: number;
}

export const DEFAULT_AGENT_BUDGET: AgentRunBudget = {
  maxSteps: 20,
  maxTokens: 250_000,
  maxConsecutiveToolFailures: 3,
};

export type AgentSlotStatus =
  | "idle"
  | "thinking"
  | "executing"
  | "waiting-tx"
  | "autopilot-walking"
  | "plan-pending"
  | "plan-running"
  | "error";

export type AgentPlanStepStatus = "pending" | "running" | "ok" | "error" | "skipped";

export interface AgentPlanStep {
  readonly id: string;
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly note: string;
  readonly sends: boolean;
  readonly status: AgentPlanStepStatus;
  readonly error?: string | undefined;
  readonly result?: Record<string, unknown> | undefined;
}

export interface AgentPlan {
  readonly id: string;
  readonly slotId: AgentSlotId;
  readonly goal: string;
  readonly status: "proposed" | "running" | "done" | "stopped" | "rejected";
  readonly createdAt: number;
  readonly steps: readonly AgentPlanStep[];
  readonly stopReason: string | null;
}

export type AgentRunEvent =
  | { readonly type: "turn-start"; readonly slotId: AgentSlotId }
  | { readonly type: "assistant-text-delta"; readonly slotId: AgentSlotId; readonly text: string }
  | { readonly type: "assistant-text"; readonly slotId: AgentSlotId; readonly text: string }
  | { readonly type: "assistant-reasoning"; readonly slotId: AgentSlotId; readonly text: string }
  | {
      readonly type: "tool-call";
      readonly slotId: AgentSlotId;
      readonly id: string;
      readonly name: string;
      readonly args: Record<string, unknown>;
    }
  | {
      readonly type: "tool-result";
      readonly slotId: AgentSlotId;
      readonly id: string;
      readonly name: string;
      readonly result: Record<string, unknown>;
      readonly ok: boolean;
    }
  | { readonly type: "whisper"; readonly slotId: AgentSlotId; readonly text: string }
  | { readonly type: "usage"; readonly slotId: AgentSlotId; readonly usage: Usage }
  | { readonly type: "budget-stop"; readonly slotId: AgentSlotId; readonly reason: string }
  | { readonly type: "done"; readonly slotId: AgentSlotId; readonly steps: number; readonly tokens: number }
  | { readonly type: "error"; readonly slotId: AgentSlotId; readonly message: string; readonly ownerLine?: string | undefined }
  | { readonly type: "aborted"; readonly slotId: AgentSlotId };

export interface CompanionSuggestion {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly promptForPersonalOps: string;
  readonly category: "su" | "beat" | "swap" | "yue" | "radar" | "join" | "onboarding" | "research";
  readonly qingName?: string | undefined;
  readonly createdAt: number;
  readonly handedOff?: boolean | undefined;
}

export interface AgentSlotConfig<TCtx = unknown> {
  readonly slotId: AgentSlotId;
  readonly actor: ActorSlot;
  readonly label: string;
  readonly systemPrompt: string;
  readonly contextMessages?: readonly WireMessage[] | undefined;
  readonly tools: readonly AgentTool<TCtx>[];
  readonly toolCtx: TCtx;
  readonly model: string;
  readonly baseUrl: string;
  readonly apiKey: string | null;
  readonly apiKeySource: "byok" | "dev-env" | "mock" | null;
  readonly streaming: boolean;
  readonly reasoning: boolean;
  /** Per-slot sampling temperature (e.g. `0.2` Personal Ops, `0.75` Companion RP). */
  readonly temperature?: number | undefined;
  readonly budget: AgentRunBudget;
  readonly journal: Journal;
  readonly transport?: LlmTransport | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
}

export interface AgentTimelineItem {
  readonly id: string;
  readonly at: number;
  readonly kind:
    | "user"
    | "assistant"
    | "tool"
    | "whisper"
    | "system"
    | "error"
    | "suggestion"
    | "perception";
  readonly text?: string | undefined;
  readonly reasoning?: string | undefined;
  readonly toolName?: string | undefined;
  readonly toolCallId?: string | undefined;
  readonly toolArgs?: Record<string, unknown> | undefined;
  readonly toolResult?: Record<string, unknown> | undefined;
  readonly toolOk?: boolean | undefined;
  readonly pending?: boolean | undefined;
  readonly fenced?: boolean | undefined;
  readonly suggestion?: CompanionSuggestion | undefined;
}

export interface AgentSlotSettings {
  readonly model: string;
  readonly baseUrl: string;
  readonly maxSteps: number;
  readonly temperature: number;
  readonly streaming: boolean;
  readonly reasoning: boolean;
  readonly sayChatEnabled: boolean;
  readonly persona: string;
  /** Companion-only: comma/newline-separated voice examples preventing flash-model trait looping. */
  readonly voiceExamples: string;
  /** Companion-only: opt-in debounced perception wakeups (peer arrivals, location shifts, fenced Say). */
  readonly perceptionEnabled: boolean;
  /** Companion-only: minimum seconds between autonomous perception wakeups (default 20s). */
  readonly perceptionCooldownSec: number;
}
