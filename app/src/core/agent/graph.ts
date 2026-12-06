import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import {
  OpenRouterError,
  chatCompletion,
  chatCompletionStream,
  type AssistantTurn,
  type StreamEvent,
  type ToolCall,
  type WireMessage,
} from "./openrouter";
import {
  toToolSpecs,
  type AgentRunEvent,
  type AgentSlotConfig,
  type AgentTool,
  type LlmTransportRequest,
} from "./types";

/**
 * Parameterized Dual-Slot LangGraph Tool-Calling Loop
 * (adapted from `dysnomia-ai-core-ng/app/src/agent/graph.ts`).
 *
 * Completely parameterized by `AgentSlotConfig`:
 *  - `slotId` ("personal" | "companion")
 *  - `systemPrompt` & per-turn `contextMessages`
 *  - explicit `tools` list (strictly enforced at BOTH schema & execution seams!)
 *  - `model`, `baseUrl`, `apiKey`, `streaming`, `reasoning`
 *  - optional injectable `transport` (deterministic Vitest & headless verification)
 *  - live mid-run `takeWhisper()` drain at every model boundary without resetting history
 *  - strict `maxSteps`, `maxTokens`, `maxConsecutiveToolFailures`, and `AbortSignal` guards.
 */

const AgentGraphState = Annotation.Root({
  messages: Annotation<WireMessage[]>({
    reducer: (_prev, next) => next,
    default: () => [],
  }),
  step: Annotation<number>({
    reducer: (_prev, next) => next,
    default: () => 0,
  }),
});

function parseToolArgs(raw: string): Record<string, unknown> {
  if (raw.trim().length === 0) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : { value: parsed };
  } catch {
    return { _unparsable: raw.slice(0, 200) };
  }
}

export interface RunAgentTurnOptions<TCtx = unknown> {
  readonly config: AgentSlotConfig<TCtx>;
  readonly history: readonly WireMessage[];
  readonly userText: string;
  readonly signal: AbortSignal;
  readonly takeWhisper?: (() => string | null) | null | undefined;
  readonly onEvent?: ((ev: AgentRunEvent) => void) | undefined;
}

export interface RunAgentTurnResult {
  readonly messages: WireMessage[];
  readonly steps: number;
  readonly tokens: number;
  readonly toolCalls: Array<{
    readonly name: string;
    readonly args: Record<string, unknown>;
    readonly ok: boolean;
    readonly result: Record<string, unknown>;
  }>;
  readonly status: "done" | "budget-stop" | "error" | "aborted";
  readonly error: string | null;
}

function isAsyncIterable(v: unknown): v is AsyncIterable<StreamEvent> {
  return (
    typeof v === "object" &&
    v !== null &&
    Symbol.asyncIterator in v &&
    typeof (v as Record<symbol, unknown>)[Symbol.asyncIterator] === "function"
  );
}

/**
 * Executes one user turn through the compiled LangGraph `model <-> tools` graph.
 */
export async function runAgentTurn<TCtx>(
  opts: RunAgentTurnOptions<TCtx>,
): Promise<RunAgentTurnResult> {
  const { config, signal } = opts;
  const { slotId, journal } = config;
  const emit = (ev: AgentRunEvent): void => {
    opts.onEvent?.(ev);
  };

  // Validate API key unless a custom mock transport is injected
  const key = config.apiKey;
  if (key === null && config.transport === undefined) {
    const err = new OpenRouterError("no-key", "No OpenRouter API key configured", null);
    emit({ type: "error", slotId, message: err.message, ownerLine: err.ownerLine() });
    return {
      messages: [],
      steps: 0,
      tokens: 0,
      toolCalls: [],
      status: "error",
      error: err.ownerLine(),
    };
  }

  const toolMap = new Map<string, AgentTool<TCtx>>();
  for (const t of config.tools) {
    toolMap.set(t.name, t);
  }
  const specs = toToolSpecs(config.tools);

  const systemMessages: WireMessage[] = [
    { role: "system", content: config.systemPrompt },
    ...(config.contextMessages ?? []),
  ];
  const userMsg: WireMessage = { role: "user", content: opts.userText };
  const initialMessages: WireMessage[] = [...systemMessages, ...opts.history, userMsg];

  let tokens = 0;
  let consecutiveFailures = 0;
  let status: RunAgentTurnResult["status"] = "done";
  let streamedPartial: string | null = null;
  const toolCallLog: Array<{
    name: string;
    args: Record<string, unknown>;
    ok: boolean;
    result: Record<string, unknown>;
  }> = [];

  journal.emit(
    "agent.turn",
    `[${slotId}] turn start · model ${config.model} · tools ${config.tools.length}`,
    { slotId, model: config.model, keySource: config.apiKeySource, tools: config.tools.length },
    config.actor,
  );
  emit({ type: "turn-start", slotId });

  const invokeModel = async (messages: readonly WireMessage[]): Promise<AssistantTurn> => {
    const req: LlmTransportRequest = {
      slotId,
      model: config.model,
      baseUrl: config.baseUrl,
      apiKey: key ?? "mock-key",
      messages,
      tools: specs,
      streaming: config.streaming,
      reasoning: config.reasoning,
      maxTokens: 2048,
      temperature:
        typeof config.temperature === "number" && Number.isFinite(config.temperature)
          ? Math.max(0, Math.min(2, config.temperature))
          : config.slotId === "companion"
            ? 0.75
            : 0.2,
      signal,
    };

    if (config.transport !== undefined) {
      const res = config.transport(req);
      if (isAsyncIterable(res)) {
        let finalized: AssistantTurn | null = null;
        for await (const ev of res) {
          if (signal.aborted) throw new DOMException("aborted", "AbortError");
          if (ev.kind === "text" && ev.text.length > 0) {
            streamedPartial = (streamedPartial ?? "") + ev.text;
            emit({ type: "assistant-text-delta", slotId, text: ev.text });
          } else if (ev.kind === "turn") {
            finalized = ev.turn;
          }
        }
        if (finalized === null) {
          throw new OpenRouterError("server", "Transport stream ended without finalized turn", null);
        }
        return finalized;
      }
      return await res;
    }

    if (config.streaming) {
      let finalized: AssistantTurn | null = null;
      for await (const ev of chatCompletionStream({
        apiKey: req.apiKey,
        baseUrl: req.baseUrl,
        model: req.model,
        messages: req.messages,
        tools: req.tools,
        maxTokens: req.maxTokens,
        temperature: req.temperature,
        reasoning: req.reasoning,
        signal,
        ...(config.fetchImpl !== undefined ? { fetchImpl: config.fetchImpl } : {}),
      })) {
        if (ev.kind === "text" && ev.text.length > 0) {
          streamedPartial = (streamedPartial ?? "") + ev.text;
          emit({ type: "assistant-text-delta", slotId, text: ev.text });
        } else if (ev.kind === "turn") {
          finalized = ev.turn;
        }
      }
      if (finalized === null) {
        throw new OpenRouterError("server", "OpenRouter stream ended without a finalized turn", null);
      }
      return finalized;
    }

    return chatCompletion({
      apiKey: req.apiKey,
      baseUrl: req.baseUrl,
      model: req.model,
      messages: req.messages,
      tools: req.tools,
      maxTokens: req.maxTokens,
      temperature: req.temperature,
      reasoning: req.reasoning,
      signal,
      ...(config.fetchImpl !== undefined ? { fetchImpl: config.fetchImpl } : {}),
    });
  };

  const graph = new StateGraph(AgentGraphState)
    .addNode("model", async (state) => {
      if (signal.aborted) throw new DOMException("aborted", "AbortError");

      if (config.budget.maxTokens > 0 && tokens > config.budget.maxTokens) {
        const reason = `Token budget reached (${tokens} > ${config.budget.maxTokens})`;
        journal.emit("agent.spend", `[${slotId}] budget stop: ${reason}`, { slotId }, config.actor);
        emit({ type: "budget-stop", slotId, reason });
        status = "budget-stop";
        return {
          messages: [
            ...state.messages,
            { role: "assistant", content: `[Budget stop — ${reason}]` },
          ],
          step: state.step + 1,
        };
      }

      // Drain any operator mid-run whispers cleanly at this model boundary
      let msgs = state.messages;
      if (opts.takeWhisper) {
        const whispers: string[] = [];
        for (let w = opts.takeWhisper(); w !== null; w = opts.takeWhisper()) {
          whispers.push(w);
        }
        if (whispers.length > 0) {
          msgs = [
            ...state.messages,
            {
              role: "system",
              content: `[OPERATOR WHISPER — mid-run steer for this turn; weigh it while preserving all safety & txGate rules]: ${whispers.join(" | ")}`,
            },
          ];
          for (const w of whispers) {
            emit({ type: "whisper", slotId, text: w });
          }
          journal.emit(
            "agent.turn",
            `[${slotId}] delivered ${whispers.length} mid-run whisper(s)`,
            { slotId, count: whispers.length },
            config.actor,
          );
        }
      }

      streamedPartial = null;
      const turn = await invokeModel(msgs);

      if (turn.usage !== null) {
        tokens += turn.usage.total_tokens;
        emit({ type: "usage", slotId, usage: turn.usage });
        journal.emit(
          "agent.spend",
          `[${slotId}] +${turn.usage.total_tokens} tok (run ${tokens})`,
          {
            slotId,
            prompt: turn.usage.prompt_tokens,
            completion: turn.usage.completion_tokens,
            runTotal: tokens,
          },
          config.actor,
        );
      }

      const assistantMsg: WireMessage =
        turn.toolCalls.length > 0
          ? { role: "assistant", content: turn.text, tool_calls: turn.toolCalls }
          : { role: "assistant", content: turn.text };

      if (config.reasoning && turn.reasoning !== null && turn.reasoning.length > 0) {
        emit({ type: "assistant-reasoning", slotId, text: turn.reasoning });
      }
      if (turn.text !== null && turn.text.length > 0) {
        emit({ type: "assistant-text", slotId, text: turn.text });
      }

      return { messages: [...msgs, assistantMsg], step: state.step + 1 };
    })
    .addNode("tools", async (state) => {
      const last = state.messages[state.messages.length - 1]!;
      const calls: readonly ToolCall[] = last.tool_calls ?? [];
      const out: WireMessage[] = [...state.messages];

      for (const call of calls) {
        if (signal.aborted) throw new DOMException("aborted", "AbortError");
        const args = parseToolArgs(call.function.arguments);
        emit({ type: "tool-call", slotId, id: call.id, name: call.function.name, args });
        journal.emit(
          "agent.tool",
          `[${slotId}] tool ${call.function.name}`,
          { slotId, tool: call.function.name, args: Object.keys(args) },
          config.actor,
        );

        let result: Record<string, unknown>;
        let ok = true;
        const tool = toolMap.get(call.function.name);
        if (!tool) {
          // Strict capability boundary: tools outside this slot's active catalog
          // (e.g. walk_to while Autopilot is OFF) NEVER execute!
          ok = false;
          result = {
            error: `Tool "${call.function.name}" is not available in this slot/mode.`,
          };
        } else {
          try {
            result = await tool.execute(args, config.toolCtx);
            if (typeof result["error"] === "string" && result["error"].length > 0) {
              ok = false;
            }
          } catch (err) {
            ok = false;
            result = { error: err instanceof Error ? err.message : String(err) };
          }
        }

        emit({ type: "tool-result", slotId, id: call.id, name: call.function.name, result, ok });
        journal.emit(
          "agent.tool",
          `[${slotId}] tool ${call.function.name} ${ok ? "ok" : "ERR"}`,
          { slotId, tool: call.function.name, ok },
          config.actor,
        );
        toolCallLog.push({ name: call.function.name, args, ok, result });
        if (ok) consecutiveFailures = 0;
        else consecutiveFailures += 1;

        out.push({
          role: "tool",
          content: JSON.stringify(result),
          tool_call_id: call.id,
        });
      }

      if (
        config.budget.maxConsecutiveToolFailures > 0 &&
        consecutiveFailures >= config.budget.maxConsecutiveToolFailures
      ) {
        const reason = `Stopped after ${consecutiveFailures} consecutive tool failures`;
        journal.emit("agent.spend", `[${slotId}] ${reason}`, { slotId }, config.actor);
        emit({ type: "budget-stop", slotId, reason });
        status = "budget-stop";
        return {
          messages: [...out, { role: "assistant", content: `[Safety stop — ${reason}]` }],
        };
      }

      return { messages: out };
    })
    .addEdge(START, "model")
    .addConditionalEdges("model", (state) => {
      if (status === "budget-stop") return END;
      const last = state.messages[state.messages.length - 1]!;
      if ((last.tool_calls?.length ?? 0) === 0) return END;
      if (config.budget.maxSteps > 0 && state.step >= config.budget.maxSteps) {
        const reason = `Step limit reached (${state.step}/${config.budget.maxSteps} model turns)`;
        journal.emit("agent.spend", `[${slotId}] budget stop: ${reason}`, { slotId }, config.actor);
        emit({ type: "budget-stop", slotId, reason });
        status = "budget-stop";
        return END;
      }
      return "tools";
    })
    .addConditionalEdges("tools", () => (status === "budget-stop" ? END : "model"))
    .compile();

  try {
    const recursionLimit = config.budget.maxSteps > 0 ? config.budget.maxSteps * 2 + 6 : 256;
    const finalState = await graph.invoke(
      { messages: initialMessages, step: 0 },
      { recursionLimit },
    );
    emit({ type: "done", slotId, steps: finalState.step, tokens });
    journal.emit(
      "agent.turn",
      `[${slotId}] turn done · ${finalState.step} turns · ${tokens} tok · ${toolCallLog.length} tools · ${status}`,
      { slotId, steps: finalState.step, tokens, toolCalls: toolCallLog.length, status },
      config.actor,
    );
    return {
      messages: finalState.messages,
      steps: finalState.step,
      tokens,
      toolCalls: toolCallLog,
      status,
      error: null,
    };
  } catch (e) {
    const partial = streamedPartial as string | null;
    const partialMsg: WireMessage[] =
      partial !== null && partial.trim().length > 0
        ? [{ role: "assistant", content: partial }]
        : [];
    if (signal.aborted || (e instanceof Error && e.name === "AbortError")) {
      emit({ type: "aborted", slotId });
      journal.emit("agent.abort", `[${slotId}] run aborted`, { slotId }, config.actor);
      return {
        messages: [...initialMessages, ...partialMsg],
        steps: 0,
        tokens,
        toolCalls: toolCallLog,
        status: "aborted",
        error: null,
      };
    }
    const msg =
      e instanceof OpenRouterError
        ? e.ownerLine()
        : e instanceof Error
          ? e.message
          : String(e);
    journal.emit("agent.error", `[${slotId}] run error: ${msg}`, { slotId }, config.actor);
    emit({
      type: "error",
      slotId,
      message: msg,
      ...(e instanceof OpenRouterError ? { ownerLine: e.ownerLine() } : {}),
    });
    return {
      messages: [...initialMessages, ...partialMsg],
      steps: 0,
      tokens,
      toolCalls: toolCallLog,
      status: "error",
      error: msg,
    };
  }
}

export const HISTORY_WINDOW = 18;

/** Strips rebuilt system messages and retains a clean sliding tail without orphaned tool replies. */
export function trimWireHistory(messages: readonly WireMessage[]): WireMessage[] {
  const nonSystem = messages.filter((m) => m.role !== "system");
  if (nonSystem.length <= HISTORY_WINDOW) return nonSystem;
  let start = nonSystem.length - HISTORY_WINDOW;
  // Never start a history slice on a dangling "tool" role message
  while (start < nonSystem.length && nonSystem[start]?.role === "tool") {
    start++;
  }
  return nonSystem.slice(start);
}
