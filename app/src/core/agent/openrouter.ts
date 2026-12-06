import { DEV_ENV } from "virtual:dys-dev-env";

/**
 * OpenRouter BYOK Chat-Completions & SSE Streaming Client
 * (adapted from `dysnomia-ai-core-ng/app/src/agent/openrouter.ts`, `AGENTS.md` §3.14).
 *
 * Key resolution order:
 *  1. Runtime BYOK key saved in browser `localStorage` (NEVER echoed or journaled).
 *  2. Dev/test-only `app/.env` (`OPENROUTER_API_KEY` via `virtual:dys-dev-env`,
 *     structurally compiled to `{}` in production `dist/`).
 *
 * Plain chat-completions wire format over `fetch` — zero model SDK lock-in;
 * LangGraph owns only the state machine loop.
 */

export const OPENROUTER_BASE = "https://openrouter.ai/api/v1";
export const OPENROUTER_KEY_STORAGE = "dys2d.agent.openrouter.key";

export const DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash";

export interface CuratedModelPreset {
  readonly id: string;
  readonly label: string;
  readonly note: string;
}

export const CURATED_MODELS: readonly CuratedModelPreset[] = [
  {
    id: "deepseek/deepseek-v4.1-flash",
    label: "DeepSeek v4.1 Flash",
    note: "Fast, low-cost tool calling (default)",
  },
  {
    id: "deepseek/deepseek-v4.1-flash-1017",
    label: "DeepSeek v4.1 Flash (1017)",
    note: "Pinned 1017 flash snapshot",
  },
  {
    id: "z-ai/glm-5.3-flash",
    label: "GLM 5.3 Flash",
    note: "Snappy flash RP & tool execution",
  },
  {
    id: "xiaomi/mimo-v2.6-flash",
    label: "MiMo v2.6 Flash",
    note: "Lightweight companion voice & speed",
  },
  {
    id: "xiaomi/mimo-v2.6-pro",
    label: "MiMo v2.6 Pro",
    note: "Richer reasoning & nuanced persona",
  },
  {
    id: "google/gemini-2.5-flash",
    label: "Gemini 2.5 Flash",
    note: "Fast structured tool calling",
  },
  {
    id: "anthropic/claude-sonnet-4",
    label: "Claude Sonnet 4",
    note: "High-precision multi-step planning",
  },
];

export interface ToolCall {
  readonly id: string;
  readonly type: "function";
  readonly function: { readonly name: string; readonly arguments: string };
}

export interface WireMessage {
  readonly role: "system" | "user" | "assistant" | "tool";
  readonly content: string | null;
  readonly tool_calls?: readonly ToolCall[];
  readonly tool_call_id?: string;
}

export interface ToolSpec {
  readonly type: "function";
  readonly function: {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
  };
}

export interface Usage {
  readonly prompt_tokens: number;
  readonly completion_tokens: number;
  readonly total_tokens: number;
}

export interface AssistantTurn {
  readonly text: string | null;
  readonly reasoning: string | null;
  readonly toolCalls: readonly ToolCall[];
  readonly finishReason: string | null;
  readonly usage: Usage | null;
}

export type KeySource = "byok" | "dev-env";

export interface ResolvedKey {
  readonly key: string | null;
  readonly source: KeySource | null;
}

export function loadStoredOpenRouterKey(): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(OPENROUTER_KEY_STORAGE) ?? "";
  } catch {
    return "";
  }
}

export function saveStoredOpenRouterKey(key: string): void {
  if (typeof window === "undefined") return;
  try {
    const trimmed = key.trim();
    if (trimmed.length === 0) {
      window.localStorage.removeItem(OPENROUTER_KEY_STORAGE);
    } else {
      window.localStorage.setItem(OPENROUTER_KEY_STORAGE, trimmed);
    }
  } catch {
    /* localStorage unavailable */
  }
}

export function resolveApiKey(byokKey: string | null | undefined): ResolvedKey {
  const byok = byokKey?.trim();
  if (byok && byok.length > 0) return { key: byok, source: "byok" };
  const dev = DEV_ENV["OPENROUTER_API_KEY"]?.trim();
  if (dev && dev.length > 0) return { key: dev, source: "dev-env" };
  return { key: null, source: null };
}

export class OpenRouterError extends Error {
  readonly status: number | null;
  readonly classif:
    | "no-key"
    | "invalid-key"
    | "credits"
    | "rate-limit"
    | "server"
    | "network"
    | "unknown";

  constructor(
    classif: OpenRouterError["classif"],
    message: string,
    status: number | null,
  ) {
    super(message);
    this.name = "OpenRouterError";
    this.classif = classif;
    this.status = status;
  }

  ownerLine(): string {
    switch (this.classif) {
      case "no-key":
        return "No OpenRouter API key — open Agent Settings (⚙) to enter a BYOK key, or set OPENROUTER_API_KEY in app/.env for local dev.";
      case "invalid-key":
        return "OpenRouter API key rejected (401/403) — verify your BYOK key in Agent Settings.";
      case "credits":
        return "OpenRouter credits low or exhausted (402) — top up your OpenRouter balance.";
      case "rate-limit":
        return "OpenRouter rate-limited (429) — pause briefly and retry.";
      case "network":
        return "Network error reaching OpenRouter API.";
      default:
        return `OpenRouter error${this.status !== null ? ` (HTTP ${this.status})` : ""}: ${this.message}`;
    }
  }
}

function classifyStatus(status: number): OpenRouterError["classif"] {
  if (status === 401 || status === 403) return "invalid-key";
  if (status === 402) return "credits";
  if (status === 429) return "rate-limit";
  if (status >= 500) return "server";
  return "unknown";
}

async function parseErrorBody(res: Response): Promise<string> {
  try {
    const j = (await res.json()) as { error?: { message?: string } | string };
    if (typeof j.error === "string") return j.error;
    if (j.error && typeof j.error.message === "string") return j.error.message;
  } catch {
    /* non-JSON error body */
  }
  return `HTTP ${res.status}`;
}

export interface ChatOptions {
  readonly apiKey: string;
  readonly baseUrl?: string | undefined;
  readonly model: string;
  readonly messages: readonly WireMessage[];
  readonly tools?: readonly ToolSpec[] | undefined;
  readonly maxTokens?: number | undefined;
  readonly temperature?: number | undefined;
  readonly reasoning?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
}

async function postChatWithReasoningFallback(
  url: string,
  opts: ChatOptions,
  body: Record<string, unknown>,
): Promise<Response> {
  const f = opts.fetchImpl ?? fetch;
  const doPost = async (payload: Record<string, unknown>): Promise<Response> => {
    try {
      return await f(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${opts.apiKey}`,
        },
        body: JSON.stringify(payload),
        ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
      });
    } catch (e) {
      if (opts.signal?.aborted) throw new OpenRouterError("network", "aborted", null);
      throw new OpenRouterError("network", e instanceof Error ? e.message : String(e), null);
    }
  };

  let res = await doPost(body);
  if (!res.ok) {
    const errMsg = await parseErrorBody(res);
    // Graceful compatibility with mandatory-reasoning models (e.g. z-ai/glm-5.3-flash)
    if (
      res.status === 400 &&
      opts.reasoning === false &&
      /reasoning.*mandatory|cannot be disabled/i.test(errMsg)
    ) {
      const retryBody = { ...body };
      delete retryBody.reasoning;
      // Mandatory-reasoning models (e.g. z-ai/glm-5.3-flash) spend hidden reasoning tokens
      // out of max_tokens; ensure enough headroom so visible content is never truncated empty.
      const prevMax = typeof retryBody.max_tokens === "number" ? retryBody.max_tokens : 2048;
      retryBody.max_tokens = Math.max(prevMax, 3600);
      res = await doPost(retryBody);
      if (!res.ok) {
        throw new OpenRouterError(classifyStatus(res.status), await parseErrorBody(res), res.status);
      }
      return res;
    }
    throw new OpenRouterError(classifyStatus(res.status), errMsg, res.status);
  }
  return res;
}

export async function chatCompletion(opts: ChatOptions): Promise<AssistantTurn> {
  const base = (opts.baseUrl?.trim() || OPENROUTER_BASE).replace(/\/+$/, "");
  const url = `${base}/chat/completions`;
  const body: Record<string, unknown> = {
    model: opts.model,
    messages: opts.messages,
    stream: false,
  };
  if (opts.tools !== undefined && opts.tools.length > 0) {
    body.tools = opts.tools;
    body.tool_choice = "auto";
  }
  if (opts.maxTokens !== undefined) body.max_tokens = opts.maxTokens;
  if (opts.temperature !== undefined) body.temperature = opts.temperature;
  if (opts.reasoning !== undefined) body.reasoning = { enabled: opts.reasoning };

  const res = await postChatWithReasoningFallback(url, opts, body);

  const j = (await res.json()) as {
    choices?: Array<{
      message?: { content?: string | null; reasoning?: string | null; tool_calls?: ToolCall[] };
      finish_reason?: string | null;
    }>;
    usage?: Usage;
  };
  const choice = j.choices?.[0];
  return {
    text: choice?.message?.content ?? null,
    reasoning:
      typeof choice?.message?.reasoning === "string" && choice.message.reasoning.length > 0
        ? choice.message.reasoning
        : null,
    toolCalls: choice?.message?.tool_calls ?? [],
    finishReason: choice?.finish_reason ?? null,
    usage: j.usage ?? null,
  };
}

export type StreamEvent =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "reasoning"; readonly text: string }
  | { readonly kind: "turn"; readonly turn: AssistantTurn };

function abortTripwire(signal: AbortSignal | undefined): Promise<never> | null {
  if (signal === undefined) return null;
  return new Promise((_resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("aborted", "AbortError"));
      return;
    }
    signal.addEventListener(
      "abort",
      () => reject(new DOMException("aborted", "AbortError")),
      { once: true },
    );
  });
}

export async function* chatCompletionStream(
  opts: ChatOptions,
): AsyncGenerator<StreamEvent, void, void> {
  const base = (opts.baseUrl?.trim() || OPENROUTER_BASE).replace(/\/+$/, "");
  const url = `${base}/chat/completions`;
  const body: Record<string, unknown> = {
    model: opts.model,
    messages: opts.messages,
    stream: true,
  };
  if (opts.tools !== undefined && opts.tools.length > 0) {
    body.tools = opts.tools;
    body.tool_choice = "auto";
  }
  if (opts.maxTokens !== undefined) body.max_tokens = opts.maxTokens;
  if (opts.temperature !== undefined) body.temperature = opts.temperature;
  if (opts.reasoning !== undefined) body.reasoning = { enabled: opts.reasoning };

  const res = await postChatWithReasoningFallback(url, opts, body);
  if (res.body === null) {
    throw new OpenRouterError("server", "Stream response carried no body", res.status);
  }

  let text = "";
  let reasoning: string | null = null;
  let finishReason: string | null = null;
  let usage: Usage | null = null;
  const toolAcc = new Map<number, { id: string; name: string; args: string }>();

  function* handleLine(raw: string): Generator<StreamEvent> {
    const line = raw.trim();
    if (line.length === 0 || line.startsWith(":")) return;
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (data === "[DONE]") return;
    let j: {
      choices?: Array<{
        delta?: {
          content?: string | null;
          reasoning?: string | null;
          tool_calls?: Array<{
            index?: number;
            id?: string;
            function?: { name?: string; arguments?: string };
          } | null>;
        } | null;
        finish_reason?: string | null;
      }>;
      usage?: Usage;
    };
    try {
      j = JSON.parse(data) as typeof j;
    } catch {
      return;
    }
    const choice = j.choices?.[0];
    const delta = choice?.delta;
    if (typeof delta?.content === "string" && delta.content.length > 0) {
      text += delta.content;
      yield { kind: "text", text: delta.content };
    }
    if (typeof delta?.reasoning === "string" && delta.reasoning.length > 0) {
      reasoning = ((reasoning as string | null) ?? "") + delta.reasoning;
      yield { kind: "reasoning", text: delta.reasoning };
    }
    if (Array.isArray(delta?.tool_calls)) {
      for (const tc of delta.tool_calls) {
        if (tc === null || typeof tc !== "object") continue;
        const idx = typeof tc.index === "number" ? tc.index : 0;
        const cur = toolAcc.get(idx) ?? { id: "", name: "", args: "" };
        if (typeof tc.id === "string" && tc.id.length > 0) cur.id = tc.id;
        if (typeof tc.function?.name === "string" && tc.function.name.length > 0) {
          cur.name = tc.function.name;
        }
        if (typeof tc.function?.arguments === "string") {
          cur.args += tc.function.arguments;
        }
        toolAcc.set(idx, cur);
      }
    }
    if (typeof choice?.finish_reason === "string" && choice.finish_reason.length > 0) {
      finishReason = choice.finish_reason;
    }
    if (j.usage !== undefined && typeof j.usage.total_tokens === "number") {
      usage = j.usage;
    }
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  const tripwire = abortTripwire(opts.signal);
  try {
    let doneSentinel = false;
    readLoop: for (;;) {
      const read = reader.read();
      const step = tripwire !== null ? await Promise.race([read, tripwire]) : await read;
      if (opts.signal?.aborted) throw new DOMException("aborted", "AbortError");
      if (step.done) break;
      buf += decoder.decode(step.value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, nl).replace(/\r$/, "");
        buf = buf.slice(nl + 1);
        yield* handleLine(line);
        if (line.trim() === "data: [DONE]") {
          doneSentinel = true;
          break readLoop;
        }
      }
    }
    if (!doneSentinel && buf.trim().length > 0) {
      yield* handleLine(buf.replace(/\r$/, ""));
    }
  } catch (e) {
    if (opts.signal?.aborted || (e instanceof Error && e.name === "AbortError")) {
      throw new OpenRouterError("network", "aborted", null);
    }
    throw new OpenRouterError("network", e instanceof Error ? e.message : String(e), null);
  } finally {
    void reader.cancel().catch(() => {
      /* already closed */
    });
  }

  const finalReasoning = reasoning as string | null;
  yield {
    kind: "turn",
    turn: {
      text: text.length > 0 ? text : null,
      reasoning: finalReasoning !== null && finalReasoning.length > 0 ? finalReasoning : null,
      toolCalls: [...toolAcc.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, v]) => ({
          id: v.id || `call_${Math.random().toString(36).slice(2, 8)}`,
          type: "function" as const,
          function: { name: v.name, arguments: v.args },
        })),
      finishReason,
      usage,
    },
  };
}

export interface ModelInfo {
  readonly id: string;
  readonly name: string | null;
  readonly contextLength: number | null;
}

/**
 * Fetches the live OpenRouter model catalog (`GET /models`) for on-demand
 * model discovery inside Agent Settings (`⚙`).
 */
export async function fetchModels(
  opts: {
    readonly baseUrl?: string | undefined;
    readonly fetchImpl?: typeof fetch | undefined;
    readonly signal?: AbortSignal | undefined;
  } = {},
): Promise<ModelInfo[]> {
  const f = opts.fetchImpl ?? fetch;
  const base = (opts.baseUrl?.trim() || OPENROUTER_BASE).replace(/\/+$/, "");
  const url = `${base}/models`;
  let res: Response;
  try {
    res = await f(url, {
      method: "GET",
      ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
    });
  } catch (e) {
    throw new OpenRouterError("network", e instanceof Error ? e.message : String(e), null);
  }
  if (!res.ok) {
    throw new OpenRouterError(classifyStatus(res.status), await parseErrorBody(res), res.status);
  }
  const j = (await res.json()) as {
    data?: Array<{ id?: string; name?: string; context_length?: number }>;
  };
  const out: ModelInfo[] = [];
  for (const m of j.data ?? []) {
    if (typeof m.id === "string" && m.id.length > 0) {
      out.push({
        id: m.id,
        name: typeof m.name === "string" ? m.name : null,
        contextLength: typeof m.context_length === "number" ? m.context_length : null,
      });
    }
  }
  out.sort((a, b) => a.id.localeCompare(b.id));
  return out;
}
