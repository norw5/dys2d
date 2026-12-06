import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useCompanionGate, useGate } from "@/core/chain/GateContext";
import type { PlayerSnapshot } from "@/core/chain/identity";
import { getPendingLau } from "@/core/chain/pendingLau";
import { useCompanionWallet, useWallet } from "@/core/wallet/WalletContext";
import type { TerritoryRegistry } from "@/world/registry";
import {
  CompanionPerceptionEngine,
  DEFAULT_PERCEPTION_COOLDOWN_MS,
  type PerceptionEvent,
} from "./companionPerception";
import {
  COMPANION_SAY_COOLDOWN_MS,
  DEFAULT_COMPANION_PERSONA,
  DEFAULT_COMPANION_VOICE_EXAMPLES,
  SayChatRateLimiter,
} from "./defaults";
import {
  DEFAULT_MODEL,
  OPENROUTER_BASE,
  loadStoredOpenRouterKey,
  resolveApiKey,
  saveStoredOpenRouterKey,
  type StreamEvent,
  type WireMessage,
} from "./openrouter";
import {
  BUILTIN_PERSONA_PACKS,
  KITSUNE_PACK_ID,
  applyAttractorPreset,
  applySocialStateUpdate,
  applyWorldEventNudge,
  createInitialSocialState,
  findEntityDossier,
  findRecentlyUsedBurnWords,
  loadActivePersonaPackId,
  loadCustomPersonaPacks,
  loadEntityDossiers,
  loadSocialState,
  parsePersonaPackImport,
  resolvePersonaPack,
  saveActivePersonaPackId,
  saveCustomPersonaPacks,
  saveEntityDossiers,
  saveSocialState,
  upsertEntityDossier,
  type EntityDossier,
  type PersonaPackSpec,
  type SocialPhysicsState,
  type SocialWorldNudgeKind,
} from "./socialEngine";
import type {
  AgentToolContext,
  WorldContextSnapshot,
  WorldMotorBridge,
} from "./tools/chainTools";
import type {
  CompanionBodyBridge,
  CompanionToolContext,
} from "./tools/companionTools";
import {
  DEFAULT_AGENT_BUDGET,
  type AgentPlan,
  type AgentRunEvent,
  type AgentSlotId,
  type AgentSlotSettings,
  type AgentSlotStatus,
  type AgentTimelineItem,
  type AgentTool,
  type CompanionSuggestion,
  type LlmTransport,
} from "./types";

type AgentRuntimeModule = typeof import("./agentRuntime");
let cachedAgentRuntimePromise: Promise<AgentRuntimeModule> | null = null;
function loadAgentRuntime(): Promise<AgentRuntimeModule> {
  if (!cachedAgentRuntimePromise) {
    cachedAgentRuntimePromise = import("./agentRuntime");
  }
  return cachedAgentRuntimePromise;
}

/**
 * Dual-Slot Agent Runtime Context (`AGENTS.md` §3.13 & §3.15).
 *
 * Runs BOTH slots **truly concurrently** with strict cross-slot isolation:
 *  - `"personal"`: Personal Dysnomia Ops Assistant ("Pocket Terminal") bound to
 *    `"player"` wallet + `"player"` `txGate`, with opt-in **Autopilot** (OFF by default).
 *  - `"companion"` (Session 9 — Guest Sidekick): Concurrent embodied sidekick with
 *    independent history, `AbortController`, OpenRouter model/temperature/maxSteps/persona,
 *    private timeline, whisper queue, debounced event-driven perception, zero write tools,
 *    and explicit human-click `"Send to Personal Ops →"` suggestion handoffs!
 */

const SETTINGS_PREFIX = "dys2d.agent.settings.v1.";

export function defaultSlotSettings(slotId: AgentSlotId): AgentSlotSettings {
  if (slotId === "companion") {
    return {
      model: DEFAULT_MODEL,
      baseUrl: OPENROUTER_BASE,
      maxSteps: 14,
      temperature: 0.75,
      streaming: true,
      reasoning: false,
      sayChatEnabled: false,
      persona: DEFAULT_COMPANION_PERSONA,
      voiceExamples: DEFAULT_COMPANION_VOICE_EXAMPLES,
      perceptionEnabled: false,
      perceptionCooldownSec: Math.round(DEFAULT_PERCEPTION_COOLDOWN_MS / 1000),
    };
  }
  return {
    model: DEFAULT_MODEL,
    baseUrl: OPENROUTER_BASE,
    maxSteps: 20,
    temperature: 0.2,
    streaming: true,
    reasoning: false,
    sayChatEnabled: false,
    persona: "",
    voiceExamples: "",
    perceptionEnabled: false,
    perceptionCooldownSec: 20,
  };
}

function loadSlotSettings(slotId: AgentSlotId): AgentSlotSettings {
  const def = defaultSlotSettings(slotId);
  if (typeof window === "undefined") return def;
  try {
    const raw = window.localStorage.getItem(`${SETTINGS_PREFIX}${slotId}`);
    if (!raw) return def;
    const j = JSON.parse(raw) as Partial<AgentSlotSettings>;
    return {
      model: typeof j.model === "string" && j.model.trim().length > 0 ? j.model.trim() : def.model,
      baseUrl:
        typeof j.baseUrl === "string" && j.baseUrl.trim().length > 0
          ? j.baseUrl.trim()
          : def.baseUrl,
      maxSteps:
        typeof j.maxSteps === "number" && Number.isFinite(j.maxSteps)
          ? Math.max(2, Math.min(64, Math.trunc(j.maxSteps)))
          : def.maxSteps,
      temperature:
        typeof j.temperature === "number" && Number.isFinite(j.temperature)
          ? Math.max(0, Math.min(1.5, Number(j.temperature.toFixed(2))))
          : def.temperature,
      streaming: typeof j.streaming === "boolean" ? j.streaming : def.streaming,
      reasoning: typeof j.reasoning === "boolean" ? j.reasoning : def.reasoning,
      sayChatEnabled: typeof j.sayChatEnabled === "boolean" ? j.sayChatEnabled : false,
      persona: typeof j.persona === "string" ? j.persona : def.persona,
      voiceExamples: typeof j.voiceExamples === "string" ? j.voiceExamples : def.voiceExamples,
      perceptionEnabled:
        typeof j.perceptionEnabled === "boolean" ? j.perceptionEnabled : def.perceptionEnabled,
      perceptionCooldownSec:
        typeof j.perceptionCooldownSec === "number" && Number.isFinite(j.perceptionCooldownSec)
          ? Math.max(10, Math.min(180, Math.trunc(j.perceptionCooldownSec)))
          : def.perceptionCooldownSec,
    };
  } catch {
    return def;
  }
}

function saveSlotSettings(slotId: AgentSlotId, s: AgentSlotSettings): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(`${SETTINGS_PREFIX}${slotId}`, JSON.stringify(s));
  } catch {
    /* ignore */
  }
}

function nextItemId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * Deterministic mock transport activated ONLY via `?agentMock=1` (or explicit
 * test injection). Runs real LangGraph tool calls against live PulseChain RPC,
 * real `txGate` DRYRUN, real PixiJS A* steering, and real Dual-Avatar Companion
 * scouting + suggestion handoff without requiring an OpenRouter key in headless CI!
 */
export function createScriptedVerificationTransport(): LlmTransport {
  let mockSeq = 1;
  return async function* (req): AsyncGenerator<StreamEvent, void, void> {
    const lastMsg = req.messages[req.messages.length - 1];
    const hasToolReply = lastMsg?.role === "tool";

    // Turn 2: summarize actual tool output concisely
    if (hasToolReply) {
      const toolMsgs = [];
      for (let i = req.messages.length - 1; i >= 0; i--) {
        const m = req.messages[i]!;
        if (m.role === "tool") toolMsgs.unshift(m);
        else break;
      }

      if (req.slotId === "companion") {
        const parts: string[] = [];
        for (const tm of toolMsgs) {
          try {
            const p = JSON.parse(tm.content ?? "{}") as Record<string, unknown>;
            if (p["mode"] === "DRYRUN") {
              parts.push(
                `Companion \`vault:companion\` DRYRUN via \`companionGate\`: simOk=${String(p["simOk"])}, gas=${String(p["simGas"] ?? "—")}, error=${String(p["simErrorDecoded"] ?? p["simErrorMessage"] ?? "none")} (player wallet untouched).`,
              );
            } else if (p["status"] === "sent" || p["status"] === "aborted" || p["status"] === "sim-failed") {
              parts.push(
                `Companion \`companionGate\` result: **${String(p["status"])}**${p["txHash"] ? ` (${String(p["txHash"]).slice(0, 12)}…)` : p["reason"] ? ` — ${String(p["reason"])}` : p["error"] ? ` — ${String(p["error"])}` : ""}.`,
              );
            } else if (p["account"] && p["balances"]) {
              const bal = p["balances"] as Record<string, unknown>;
              parts.push(
                `Companion vault \`${String(p["account"]).slice(0, 10)}…\`: PLS **${String(bal["plsWallet"] ?? "0")}** · LAU ${p["lau"] ? String(p["lau"]).slice(0, 10) + "…" : "not registered yet"}.`,
              );
            } else if (p["ok"] === true && p["visibility"] === "public-say") {
              parts.push(`Spoke publicly via WS #2 (\`C_AUTH\`): "${String(p["text"] ?? "")}".`);
            } else if (p["scoutedQing"]) {
              parts.push(
                `Scouted **${String(p["scoutedQing"])}** (Tier ${String(p["tier"] ?? "?")} ${String(p["tierName"] ?? "")}) · live Ω **${String(p["omega"] ?? "—")}** · ${String(p["peerCount"] ?? 0)} other player(s) in room.`,
              );
            } else if (p["queued"] === true && p["suggestionId"]) {
              parts.push(
                `Queued a 1-click **Personal Ops** handoff card: \`${String(p["title"])}\` (nothing sent automatically!).`,
              );
            } else if (p["status"] === "arrived") {
              parts.push(`Walked over to **${String(p["label"] ?? "spot")}** (${String(p["x"])}, ${String(p["z"])}).`);
            } else if (p["following"] === true) {
              parts.push(`Locked onto your shoulder at ${String(p["standOffMetres"] ?? 2.4)} m stand-off.`);
            } else if (p["emote"]) {
              parts.push(`Emote triggered: **${String(p["emote"])}**.`);
            } else if (p["omega"] !== undefined && p["name"]) {
              parts.push(
                `**${String(p["name"])}** live Ω **${String(p["omega"] ?? "—")}** · ${String(p["reactors"] ?? 0)} live reactors.`,
              );
            }
          } catch {
            /* ignore */
          }
        }
        const reply =
          parts.length > 0
            ? parts.join(" ")
            : "Checked the field beside you — ready whenever you want to explore or scout another QING!";
        for (const chunk of reply.match(/.{1,36}/g) ?? [reply]) {
          yield { kind: "text", text: chunk };
        }
        yield {
          kind: "turn",
          turn: {
            text: reply,
            reasoning: null,
            toolCalls: [],
            finishReason: "stop",
            usage: { prompt_tokens: 340, completion_tokens: 72, total_tokens: 412 },
          },
        };
        return;
      }

      const summaries = toolMsgs.map((tm) => {
        try {
          const parsed = JSON.parse(tm.content ?? "{}") as Record<string, unknown>;
          if (parsed["route"]) {
            const outObj = parsed["tokenOut"] as Record<string, unknown> | undefined;
            return `PulseX V2 route **${String(parsed["route"])}**: expected \`${String(outObj?.["expected"] ?? "—")} ${String(outObj?.["symbol"] ?? "")}\` (impact ${String(parsed["priceImpactBps"] ?? "—")} bps).`;
          }
          if (parsed["mode"] === "DRYRUN") {
            return `CHEON.Su DRYRUN via \`txGate\`: simOk=${String(parsed["simOk"])}, gas=${String(parsed["simGas"] ?? "—")}, error=${String(parsed["simErrorDecoded"] ?? "none")} (nothing broadcast).`;
          }
          if (parsed["status"] === "arrived" || parsed["status"] === "manual-yield") {
            return `Autopilot steering status: **${String(parsed["status"])}** — ${String(parsed["reason"] ?? "")}`;
          }
          if (parsed["qing"] && typeof parsed["qing"] === "object") {
            const q = parsed["qing"] as Record<string, unknown>;
            return `Standing in **${String(q["name"] ?? "")}** (Tier ${String(q["tier"] ?? "?")}) at place \`${String(parsed["place"] ?? "territory")}\`.`;
          }
          return JSON.stringify(parsed).slice(0, 220);
        } catch {
          return String(tm.content ?? "").slice(0, 180);
        }
      });

      const reply = `Verified live tool results:\n${summaries.map((s) => `- ${s}`).join("\n")}`;
      for (const chunk of reply.match(/.{1,36}/g) ?? [reply]) {
        yield { kind: "text", text: chunk };
      }
      yield {
        kind: "turn",
        turn: {
          text: reply,
          reasoning: null,
          toolCalls: [],
          finishReason: "stop",
          usage: { prompt_tokens: 420, completion_tokens: 96, total_tokens: 516 },
        },
      };
      return;
    }

    // Turn 1: route cleanly by slotId + user prompt
    const userText = (lastMsg?.content ?? "").toLowerCase();
    const available = new Set(req.tools.map((t) => t.function.name));

    if (req.slotId === "companion") {
      if (
        (userText.includes("vault") || userText.includes("snapshot") || userText.includes("onboard")) &&
        available.has("companion_get_snapshot")
      ) {
        const text = "Checking my dedicated vault:companion identity & PulseChain holdings!";
        yield { kind: "text", text };
        yield {
          kind: "turn",
          turn: {
            text,
            reasoning: null,
            toolCalls: [
              {
                id: `comp_snap_${mockSeq++}`,
                type: "function",
                function: { name: "companion_get_snapshot", arguments: "{}" },
              },
              ...(userText.includes("onboard") && available.has("companion_exec_onboarding_step")
                ? [
                    {
                      id: `comp_onb_${mockSeq++}`,
                      type: "function" as const,
                      function: {
                        name: "companion_exec_onboarding_step",
                        arguments: JSON.stringify({
                          step: "create_lau",
                          name: "Kitsune",
                          symbol: "KTS",
                          send: false,
                        }),
                      },
                    },
                  ]
                : []),
            ],
            finishReason: "tool_calls",
            usage: { prompt_tokens: 280, completion_tokens: 52, total_tokens: 332 },
          },
        };
        return;
      }

      if ((userText.includes("dryrun") || userText.includes("su")) && available.has("companion_exec_su")) {
        const wantsSend = userText.includes("send su") || userText.includes("broadcast");
        const text = wantsSend
          ? "Submitting CHEON.Su from vault:companion through companionGate for your approval!"
          : "Running a pure DRYRUN of CHEON.Su from my dedicated vault:companion via companionGate!";
        yield { kind: "text", text };
        yield {
          kind: "turn",
          turn: {
            text,
            reasoning: null,
            toolCalls: [
              {
                id: `comp_su_${mockSeq++}`,
                type: "function",
                function: {
                  name: "companion_exec_su",
                  arguments: JSON.stringify({ send: wantsSend }),
                },
              },
            ],
            finishReason: "tool_calls",
            usage: { prompt_tokens: 270, completion_tokens: 46, total_tokens: 316 },
          },
        };
        return;
      }

      if (userText.includes("say hello") && available.has("companion_say_chat")) {
        const text = "Saying hi in public room chat via WS #2!";
        yield { kind: "text", text };
        yield {
          kind: "turn",
          turn: {
            text,
            reasoning: null,
            toolCalls: [
              {
                id: `comp_say_${mockSeq++}`,
                type: "function",
                function: {
                  name: "companion_say_chat",
                  arguments: JSON.stringify({ message: "Hey everyone! Kitsune checking in from Dys2D." }),
                },
              },
            ],
            finishReason: "tool_calls",
            usage: { prompt_tokens: 240, completion_tokens: 38, total_tokens: 278 },
          },
        };
        return;
      }

      if (userText.includes("scout") && available.has("companion_scout_qing")) {
        const target = userText.includes("sun")
          ? "TehSunFlowrScioety"
          : userText.includes("illinois")
            ? "Illinois"
            : "RatKing";
        const text = `Heading over to scout ${target} on my own socket while you stay put!`;
        yield { kind: "text", text };
        yield {
          kind: "turn",
          turn: {
            text,
            reasoning: null,
            toolCalls: [
              {
                id: `comp_scout_${mockSeq++}`,
                type: "function",
                function: {
                  name: "companion_scout_qing",
                  arguments: JSON.stringify({ qing: target, place: "territory" }),
                },
              },
              {
                id: `comp_sug_${mockSeq++}`,
                type: "function",
                function: {
                  name: "suggest_personal_ops_action",
                  arguments: JSON.stringify({
                    title: `DRYRUN CHEON.Su on ${target}`,
                    summary: `Live scouting check on ${target} — hand off to Personal Ops to preview CHEON.Su via txGate without moving your avatar.`,
                    promptForPersonalOps: `DRYRUN CHEON.Su on ${target}`,
                    category: "su",
                    qingName: target,
                  }),
                },
              },
            ],
            finishReason: "tool_calls",
            usage: { prompt_tokens: 280, completion_tokens: 58, total_tokens: 338 },
          },
        };
        return;
      }

      if (userText.includes("walk") && available.has("companion_walk_to")) {
        const target = userText.includes("rod")
          ? "rod_pylon"
          : userText.includes("swap")
            ? "swap_hall"
            : userText.includes("heart")
              ? "heart"
              : "cone_pylon";
        const text = `Zipping over to ${target} to check the live Wells!`;
        yield { kind: "text", text };
        yield {
          kind: "turn",
          turn: {
            text,
            reasoning: null,
            toolCalls: [
              {
                id: `comp_walk_${mockSeq++}`,
                type: "function",
                function: {
                  name: "companion_walk_to",
                  arguments: JSON.stringify({ target, arrivalRadius: 1.4 }),
                },
              },
              {
                id: `comp_terr_${mockSeq++}`,
                type: "function",
                function: { name: "get_territory_state", arguments: "{}" },
              },
              {
                id: `comp_bub_${mockSeq++}`,
                type: "function",
                function: {
                  name: "companion_whisper_bubble",
                  arguments: JSON.stringify({ text: "Checking live Wells at the pylon!" }),
                },
              },
            ],
            finishReason: "tool_calls",
            usage: { prompt_tokens: 290, completion_tokens: 54, total_tokens: 344 },
          },
        };
        return;
      }

      if ((userText.includes("follow") || userText.includes("dance")) && available.has("companion_follow_player")) {
        const text = "Right on your shoulder — let's groove!";
        yield { kind: "text", text };
        yield {
          kind: "turn",
          turn: {
            text,
            reasoning: null,
            toolCalls: [
              {
                id: `comp_fol_${mockSeq++}`,
                type: "function",
                function: {
                  name: "companion_follow_player",
                  arguments: JSON.stringify({ standOffMetres: 2.2 }),
                },
              },
              ...(userText.includes("dance")
                ? [
                    {
                      id: `comp_emo_${mockSeq++}`,
                      type: "function" as const,
                      function: {
                        name: "companion_emote",
                        arguments: JSON.stringify({ action: "dance" }),
                      },
                    },
                  ]
                : []),
              {
                id: `comp_bub_${mockSeq++}`,
                type: "function",
                function: {
                  name: "companion_whisper_bubble",
                  arguments: JSON.stringify({ text: "Following close & vibing!" }),
                },
              },
            ],
            finishReason: "tool_calls",
            usage: { prompt_tokens: 250, completion_tokens: 46, total_tokens: 296 },
          },
        };
        return;
      }

      const text = "Scanning our current territory and live PulseChain Wells for you.";
      yield { kind: "text", text };
      yield {
        kind: "turn",
        turn: {
          text,
          reasoning: null,
          toolCalls: [
            {
              id: `comp_ctx_${mockSeq++}`,
              type: "function",
              function: { name: "get_companion_context", arguments: "{}" },
            },
            {
              id: `comp_terr_${mockSeq++}`,
              type: "function",
              function: { name: "get_territory_state", arguments: "{}" },
            },
            {
              id: `comp_bub_${mockSeq++}`,
              type: "function",
              function: {
                name: "companion_whisper_bubble",
                arguments: JSON.stringify({ text: "Scanning live Ω here…" }),
              },
            },
          ],
          finishReason: "tool_calls",
          usage: { prompt_tokens: 260, completion_tokens: 42, total_tokens: 302 },
        },
      };
      return;
    }

    // Personal Ops mock turns
    if (userText.includes("walk") && available.has("walk_to")) {
      const target = userText.includes("swap")
        ? "swap_hall"
        : userText.includes("rod")
          ? "rod_pylon"
          : userText.includes("heart")
            ? "heart"
            : "cone_pylon";
      const planText = `▸ plan: steering via 60 fps A* Autopilot to ${target}.`;
      yield { kind: "text", text: planText };
      yield {
        kind: "turn",
        turn: {
          text: planText,
          reasoning: null,
          toolCalls: [
            {
              id: `mock_walk_${mockSeq++}`,
              type: "function",
              function: {
                name: "walk_to",
                arguments: JSON.stringify({ target, arrivalRadius: 1.4 }),
              },
            },
          ],
          finishReason: "tool_calls",
          usage: { prompt_tokens: 310, completion_tokens: 42, total_tokens: 352 },
        },
      };
      return;
    }

    if (userText.includes("quote") || userText.includes("pulsex")) {
      const planText = "▸ plan: quoting 100 PLS → AFFECTION live on PulseX V2 Router02.";
      yield { kind: "text", text: planText };
      yield {
        kind: "turn",
        turn: {
          text: planText,
          reasoning: null,
          toolCalls: [
            {
              id: `mock_quote_${mockSeq++}`,
              type: "function",
              function: {
                name: "quote_pulsex_swap",
                arguments: JSON.stringify({
                  tokenIn: "PLS",
                  tokenOut: "AFFECTION",
                  amountIn: "100",
                }),
              },
            },
          ],
          finishReason: "tool_calls",
          usage: { prompt_tokens: 300, completion_tokens: 40, total_tokens: 340 },
        },
      };
      return;
    }

    if (userText.includes("su") || userText.includes("dryrun")) {
      const targetQing = userText.includes("ratking") ? "RatKing" : undefined;
      const planText = targetQing
        ? `▸ plan: running a pure DRYRUN of CHEON.Su on ${targetQing} via txGate.`
        : "▸ plan: checking current world context and running a pure DRYRUN of CHEON.Su via txGate.";
      yield { kind: "text", text: planText };
      yield {
        kind: "turn",
        turn: {
          text: planText,
          reasoning: null,
          toolCalls: [
            ...(targetQing
              ? []
              : [
                  {
                    id: `mock_ctx_${mockSeq++}`,
                    type: "function" as const,
                    function: { name: "get_world_context", arguments: "{}" },
                  },
                ]),
            {
              id: `mock_su_${mockSeq++}`,
              type: "function",
              function: {
                name: "exec_su",
                arguments: JSON.stringify({
                  ...(targetQing ? { qing: targetQing } : {}),
                  send: false,
                }),
              },
            },
          ],
          finishReason: "tool_calls",
          usage: { prompt_tokens: 320, completion_tokens: 48, total_tokens: 368 },
        },
      };
      return;
    }

    const planText = "▸ plan: inspecting live world context and Dysnomia knowledge base.";
    yield { kind: "text", text: planText };
    yield {
      kind: "turn",
      turn: {
        text: planText,
        reasoning: null,
        toolCalls: [
          {
            id: `mock_world_${mockSeq++}`,
            type: "function",
            function: { name: "get_world_context", arguments: "{}" },
          },
          {
            id: `mock_kb_${mockSeq++}`,
            type: "function",
            function: { name: "search_kb", arguments: JSON.stringify({ query: "CHEON Su Yuan Beat", k: 2 }) },
          },
        ],
        finishReason: "tool_calls",
        usage: { prompt_tokens: 280, completion_tokens: 36, total_tokens: 316 },
      },
    };
  };
}

export interface AgentWorldHostBridge {
  readonly rpcUrl: string;
  readonly registry: TerritoryRegistry | null;
  readonly getSnapshot: () => PlayerSnapshot | null;
  readonly getWorldContext: () => WorldContextSnapshot;
  readonly refreshChainAndIdentity: () => void;
  readonly onSuConfirmed?: (qingAddress: string) => void;
  readonly onBeatConfirmed?: () => void;
  readonly onSunnySay?: (text: string, seconds?: number) => void;
  readonly resolveName?: (wallet: string) => string;
  readonly worldMotor: WorldMotorBridge;
  readonly onStopAutopilotSteering: (reason?: string) => void;
  readonly companionBody?: CompanionBodyBridge | undefined;
  readonly ensureCompanionSummoned?: (() => void) | undefined;
  readonly getCompanionIdentity?: (() => PlayerSnapshot | null) | undefined;
  readonly refreshCompanionIdentity?: (() => void) | undefined;
}

export interface AgentSlotApi {
  readonly slotId: AgentSlotId;
  readonly status: AgentSlotStatus;
  readonly settings: AgentSlotSettings;
  readonly updateSettings: (patch: Partial<AgentSlotSettings>) => void;
  readonly timeline: readonly AgentTimelineItem[];
  readonly streamingText: string;
  readonly activePlan: AgentPlan | null;
  readonly totalTokens: number;
  readonly activeToolCount: number;
  readonly pendingWhispers: number;
  readonly sendMessage: (text: string) => Promise<void>;
  readonly whisper: (text: string) => void;
  readonly stop: () => void;
  readonly clearHistory: () => void;
  readonly approvePlan: () => Promise<void>;
  readonly rejectPlan: () => void;
}

export interface CompanionSlotApi extends Omit<AgentSlotApi, "activePlan" | "approvePlan" | "rejectPlan"> {
  readonly slotId: "companion";
  readonly paused: boolean;
  readonly setPaused: (paused: boolean) => void;
  readonly suggestions: readonly CompanionSuggestion[];
  readonly handoffSuggestion: (suggestionId: string, autoRun?: boolean) => void;
  readonly feedPerceptionEvent: (ev: PerceptionEvent) => void;
  /** Pluggable Persona Packs (built-in public presets + local imported `.json`/`.md` packs). */
  readonly personaPacks: readonly PersonaPackSpec[];
  readonly activePersonaPack: PersonaPackSpec;
  readonly selectPersonaPack: (packId: string) => void;
  readonly importPersonaPack: (
    rawText: string,
    filename?: string,
  ) => { readonly ok: true; readonly pack: PersonaPackSpec } | { readonly ok: false; readonly error: string };
  readonly deleteCustomPersonaPack: (packId: string) => void;
  /** Continuous 5-Axis Social Physics state for the active pack. */
  readonly socialState: SocialPhysicsState;
  readonly updateSocialState: (patch: {
    readonly vectors?: Readonly<Record<string, number>> | undefined;
    readonly mood?: string | undefined;
    readonly archetype?: string | undefined;
  }) => void;
  readonly applySocialAttractor: (attractorName: string) => void;
  readonly resetSocialState: () => void;
  readonly nudgeSocialWorldEvent: (kind: SocialWorldNudgeKind) => void;
  /** Chain-verified persistent local Entity Dossiers. */
  readonly dossiers: readonly EntityDossier[];
  readonly deleteDossier: (key: string) => void;
  readonly clearDossiers: () => void;
}

export interface AgentSystemContextValue {
  readonly personal: AgentSlotApi;
  readonly companion: CompanionSlotApi;
  readonly apiKeyInput: string;
  readonly setApiKeyInput: (key: string) => void;
  readonly keySource: "byok" | "dev-env" | "mock" | null;
  readonly mockModeActive: boolean;
  readonly autopilotEnabled: boolean;
  readonly setAutopilotEnabled: (enabled: boolean) => void;
  readonly autopilotGoal: string;
  readonly setAutopilotGoal: (goal: string) => void;
  readonly notifyManualYield: (prevGoal: string) => void;
  readonly setMockTransport: (transport: LlmTransport | null) => void;
  /** Draft prompt handed off explicitly by the user clicking "Send to Personal Ops →". */
  readonly pendingPersonalDraft: string;
  readonly clearPendingPersonalDraft: () => void;
}

const AgentCtx = createContext<AgentSystemContextValue | null>(null);

export function AgentProvider({
  children,
  hostRef,
}: {
  readonly children: ReactNode;
  readonly hostRef: React.RefObject<AgentWorldHostBridge | null>;
}) {
  const wallet = useWallet();
  const companionWallet = useCompanionWallet();
  const gate = useGate();
  const companionGate = useCompanionGate();

  const [apiKeyInput, setApiKeyInputState] = useState<string>(() => loadStoredOpenRouterKey());

  // --- Shared Key & Optional Mock Transport ----------------------------------
  const initialMock = useMemo<LlmTransport | null>(() => {
    if (typeof window === "undefined") return null;
    const sp = new URLSearchParams(window.location.search);
    return sp.get("agentMock") === "1" ? createScriptedVerificationTransport() : null;
  }, []);
  const [mockTransport, setMockTransportState] = useState<LlmTransport | null>(initialMock);
  const mockTransportRef = useRef<LlmTransport | null>(initialMock);

  const setMockTransport = useCallback((t: LlmTransport | null) => {
    mockTransportRef.current = t;
    setMockTransportState(t);
  }, []);

  const setApiKeyInput = useCallback((next: string) => {
    setApiKeyInputState(next);
    saveStoredOpenRouterKey(next);
  }, []);

  const resolvedKey = useMemo(() => resolveApiKey(apiKeyInput), [apiKeyInput]);
  const keySource: "byok" | "dev-env" | "mock" | null = mockTransport
    ? "mock"
    : resolvedKey.source;

  // ===========================================================================
  // SLOT 1: PERSONAL OPS ASSISTANT ("Pocket Terminal" + Opt-In Autopilot)
  // ===========================================================================
  const [personalSettings, setPersonalSettingsState] = useState<AgentSlotSettings>(() =>
    loadSlotSettings("personal"),
  );
  // DEFAULT OFF! Personal Ops stays a non-hijacking Pocket Terminal unless explicitly toggled ON
  const [autopilotEnabled, setAutopilotEnabledState] = useState<boolean>(false);
  const [autopilotGoal, setAutopilotGoal] = useState<string>("");
  const [personalStatus, setPersonalStatus] = useState<AgentSlotStatus>("idle");
  const [personalTimeline, setPersonalTimeline] = useState<AgentTimelineItem[]>([]);
  const [personalStreamingText, setPersonalStreamingText] = useState<string>("");
  const [activePlan, setActivePlan] = useState<AgentPlan | null>(null);
  const [personalTokens, setPersonalTokens] = useState<number>(0);
  const [personalPendingWhispers, setPersonalPendingWhispers] = useState<number>(0);
  const [pendingPersonalDraft, setPendingPersonalDraft] = useState<string>("");

  const personalWireHistoryRef = useRef<WireMessage[]>([]);
  const personalWhisperQueueRef = useRef<string[]>([]);
  const personalAbortRef = useRef<AbortController | null>(null);
  const activePlanRef = useRef<AgentPlan | null>(null);
  const sayLimiterRef = useRef<SayChatRateLimiter>(new SayChatRateLimiter());
  const autopilotWorldToolsRef = useRef<readonly AgentTool<AgentToolContext>[] | null>(null);

  const updatePersonalSettings = useCallback((patch: Partial<AgentSlotSettings>) => {
    setPersonalSettingsState((prev) => {
      const next: AgentSlotSettings = { ...prev, ...patch };
      saveSlotSettings("personal", next);
      return next;
    });
  }, []);

  const setAutopilotEnabled = useCallback(
    (enabled: boolean) => {
      setAutopilotEnabledState(enabled);
      if (!enabled) {
        setAutopilotGoal("");
        hostRef.current?.onStopAutopilotSteering("Autopilot turned OFF");
      }
    },
    [hostRef],
  );

  const effectivePersonalStatus: AgentSlotStatus = useMemo(() => {
    if (gate.pendingApproval && personalStatus !== "idle") return "waiting-tx";
    if (
      autopilotEnabled &&
      autopilotGoal !== "" &&
      (personalStatus === "idle" || personalStatus === "executing")
    ) {
      return "autopilot-walking";
    }
    return personalStatus;
  }, [gate.pendingApproval, personalStatus, autopilotEnabled, autopilotGoal]);

  const getActivePersonalTools = useCallback(
    (runtime: AgentRuntimeModule): readonly AgentTool<AgentToolContext>[] => {
      if (!autopilotEnabled) {
        return runtime.PERSONAL_OPS_CHAIN_TOOLS;
      }
      if (!autopilotWorldToolsRef.current) {
        autopilotWorldToolsRef.current = runtime.buildAutopilotWorldTools(sayLimiterRef.current);
      }
      const worldTools = autopilotWorldToolsRef.current.filter(
        (t) => t.name !== "say_chat" || personalSettings.sayChatEnabled,
      );
      return [...runtime.PERSONAL_OPS_CHAIN_TOOLS, ...worldTools];
    },
    [autopilotEnabled, personalSettings.sayChatEnabled],
  );

  const personalActiveToolCount = useMemo(() => {
    if (!autopilotEnabled) return 35;
    return 35 + (personalSettings.sayChatEnabled ? 8 : 7);
  }, [autopilotEnabled, personalSettings.sayChatEnabled]);

  const buildPersonalToolContext = useCallback(
    (signal: AbortSignal, runtime: AgentRuntimeModule): AgentToolContext => {
      const host = hostRef.current;
      if (!host) {
        throw new Error("Dys2D world bridge not initialized yet.");
      }
      return {
        slotId: "personal",
        rpcUrl: host.rpcUrl,
        wallet,
        gate,
        registry: host.registry,
        getSnapshot: host.getSnapshot,
        getWorldContext: host.getWorldContext,
        refreshChainAndIdentity: host.refreshChainAndIdentity,
        ...(host.onSuConfirmed ? { onSuConfirmed: host.onSuConfirmed } : {}),
        ...(host.onBeatConfirmed ? { onBeatConfirmed: host.onBeatConfirmed } : {}),
        ...(host.onSunnySay ? { onSunnySay: host.onSunnySay } : {}),
        ...(host.resolveName ? { resolveName: host.resolveName } : {}),
        getAvailableTools: () => getActivePersonalTools(runtime),
        getCurrentPlan: () => activePlanRef.current,
        setProposedPlan: (plan) => {
          activePlanRef.current = plan;
          setActivePlan(plan);
        },
        ...(autopilotEnabled ? { worldMotor: host.worldMotor } : {}),
        sayChatEnabled: autopilotEnabled && personalSettings.sayChatEnabled,
        signal,
      };
    },
    [hostRef, wallet, gate, getActivePersonalTools, autopilotEnabled, personalSettings.sayChatEnabled],
  );

  const handlePersonalRunEvent = useCallback((ev: AgentRunEvent) => {
    switch (ev.type) {
      case "turn-start":
        setPersonalStreamingText("");
        setPersonalStatus("thinking");
        break;
      case "assistant-text-delta":
        setPersonalStreamingText((prev) => prev + ev.text);
        break;
      case "assistant-text":
        setPersonalStreamingText("");
        setPersonalTimeline((prev) => [
          ...prev,
          { id: nextItemId("asst"), at: Date.now(), kind: "assistant", text: ev.text },
        ]);
        break;
      case "assistant-reasoning":
        setPersonalTimeline((prev) => [
          ...prev,
          {
            id: nextItemId("reas"),
            at: Date.now(),
            kind: "system",
            text: `Reasoning: ${ev.text.slice(0, 600)}`,
          },
        ]);
        break;
      case "tool-call":
        setPersonalStatus(
          ev.name === "walk_to" || ev.name === "follow_player" ? "autopilot-walking" : "executing",
        );
        setPersonalTimeline((prev) => [
          ...prev,
          {
            id: nextItemId("tool"),
            at: Date.now(),
            kind: "tool",
            toolCallId: ev.id,
            toolName: ev.name,
            toolArgs: ev.args,
            pending: true,
          },
        ]);
        break;
      case "tool-result":
        setPersonalStatus("thinking");
        setPersonalTimeline((prev) =>
          prev.map((item) =>
            item.kind === "tool" && item.pending === true && item.toolCallId === ev.id
              ? {
                  ...item,
                  pending: false,
                  toolOk: ev.ok,
                  toolResult: ev.result,
                  fenced: ev.result["fenced"] === true,
                }
              : item,
          ),
        );
        break;
      case "whisper":
        setPersonalTimeline((prev) => [
          ...prev,
          { id: nextItemId("whisp"), at: Date.now(), kind: "whisper", text: ev.text },
        ]);
        break;
      case "usage":
        setPersonalTokens((prev) => prev + ev.usage.total_tokens);
        break;
      case "budget-stop":
        setPersonalTimeline((prev) => [
          ...prev,
          { id: nextItemId("stop"), at: Date.now(), kind: "system", text: `Budget stop: ${ev.reason}` },
        ]);
        break;
      case "error":
        setPersonalStreamingText("");
        setPersonalTimeline((prev) => [
          ...prev,
          {
            id: nextItemId("err"),
            at: Date.now(),
            kind: "error",
            text: ev.ownerLine ?? ev.message,
          },
        ]);
        break;
      case "aborted":
        setPersonalStreamingText("");
        setPersonalTimeline((prev) => [
          ...prev,
          { id: nextItemId("abort"), at: Date.now(), kind: "system", text: "Run stopped by user." },
        ]);
        break;
      case "done":
        setPersonalStreamingText("");
        break;
    }
  }, []);

  const stopPersonal = useCallback(() => {
    personalAbortRef.current?.abort();
    personalAbortRef.current = null;
    hostRef.current?.onStopAutopilotSteering("Stopped from Agent Drawer");
    setAutopilotGoal("");
    setPersonalStatus("idle");
  }, [hostRef]);

  const whisperPersonal = useCallback((text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    personalWhisperQueueRef.current.push(trimmed);
    setPersonalPendingWhispers(personalWhisperQueueRef.current.length);
  }, []);

  const notifyManualYield = useCallback((prevGoal: string) => {
    setAutopilotGoal("");
    setPersonalTimeline((prev) => [
      ...prev,
      {
        id: nextItemId("yield"),
        at: Date.now(),
        kind: "system",
        text: `Manual input took the wheel — paused Autopilot (${prevGoal}).`,
      },
    ]);
  }, []);

  const sendPersonalMessage = useCallback(
    async (rawText: string) => {
      const userText = rawText.trim();
      if (!userText) return;
      if (personalAbortRef.current !== null) {
        whisperPersonal(userText);
        return;
      }

      const host = hostRef.current;
      if (!host) return;

      const controller = new AbortController();
      personalAbortRef.current = controller;
      setPersonalTimeline((prev) => [
        ...prev,
        { id: nextItemId("usr"), at: Date.now(), kind: "user", text: userText },
      ]);
      setPersonalStatus("thinking");

      try {
        const runtime = await loadAgentRuntime();
        const w = host.getWorldContext();
        const snap = host.getSnapshot();
        const pending = getPendingLau(wallet.account)?.lau ?? null;
        const tools = getActivePersonalTools(runtime);
        const toolCtx = buildPersonalToolContext(controller.signal, runtime);

        const playerHomeRec = runtime.findHomeQingForLau(
          host.registry,
          snap?.lau ?? pending ?? null,
        );
        const contextMsg = runtime.buildPlayerStateMessage({
          account: wallet.account,
          walletMode: wallet.mode,
          snapshot: snap,
          pendingLau: pending,
          homeQing: playerHomeRec
            ? {
                address: playerHomeRec.address,
                name: playerHomeRec.name,
                symbol: playerHomeRec.symbol,
                waat: playerHomeRec.waat,
              }
            : null,
          currentQingAddress: w.qingAddress,
          currentQingName: w.qingName,
          currentPlace: w.place,
          playerXYZ: { x: w.playerX, y: w.playerY, z: w.playerZ },
          autopilotEnabled,
        });

        const res = await runtime.runAgentTurn({
          config: {
            slotId: "personal",
            actor: "player",
            label: "Personal Ops",
            systemPrompt: runtime.buildPersonalOpsSystemPrompt({
              autopilotEnabled,
              sayChatEnabled: personalSettings.sayChatEnabled,
              persona: personalSettings.persona,
            }),
            contextMessages: [contextMsg],
            tools,
            toolCtx,
            model: personalSettings.model,
            baseUrl: personalSettings.baseUrl,
            apiKey: resolvedKey.key,
            apiKeySource: keySource,
            streaming: personalSettings.streaming,
            reasoning: personalSettings.reasoning,
            temperature: personalSettings.temperature,
            budget: {
              ...DEFAULT_AGENT_BUDGET,
              maxSteps: personalSettings.maxSteps,
            },
            journal: gate.journal,
            ...(mockTransportRef.current ? { transport: mockTransportRef.current } : {}),
          },
          history: personalWireHistoryRef.current,
          userText,
          signal: controller.signal,
          takeWhisper: () => {
            const next = personalWhisperQueueRef.current.shift() ?? null;
            setPersonalPendingWhispers(personalWhisperQueueRef.current.length);
            return next;
          },
          onEvent: handlePersonalRunEvent,
        });

        if (res.messages.length > 0) {
          personalWireHistoryRef.current = runtime.trimWireHistory(res.messages);
        }

        if (activePlanRef.current?.status === "proposed") {
          setPersonalStatus("plan-pending");
        } else if (res.status === "error") {
          setPersonalStatus("error");
        } else {
          setPersonalStatus("idle");
        }
      } finally {
        if (personalAbortRef.current === controller) {
          personalAbortRef.current = null;
        }
      }
    },
    [
      whisperPersonal,
      hostRef,
      wallet.account,
      wallet.mode,
      getActivePersonalTools,
      buildPersonalToolContext,
      autopilotEnabled,
      personalSettings,
      resolvedKey.key,
      keySource,
      gate.journal,
      handlePersonalRunEvent,
    ],
  );

  const approvePersonalPlan = useCallback(async () => {
    const plan = activePlanRef.current;
    if (!plan || plan.status !== "proposed") return;
    if (personalAbortRef.current !== null) return;

    const controller = new AbortController();
    personalAbortRef.current = controller;
    setPersonalStatus("plan-running");
    try {
      const runtime = await loadAgentRuntime();
      const tools = getActivePersonalTools(runtime);
      const toolCtx = buildPersonalToolContext(controller.signal, runtime);
      await runtime.executeAgentPlan({
        plan,
        actor: "player",
        tools,
        toolCtx,
        journal: gate.journal,
        signal: controller.signal,
        onPlanUpdate: (next) => {
          activePlanRef.current = next;
          setActivePlan(next);
        },
        onEvent: handlePersonalRunEvent,
      });
      hostRef.current?.refreshChainAndIdentity();
      setPersonalStatus("idle");
    } finally {
      if (personalAbortRef.current === controller) {
        personalAbortRef.current = null;
      }
    }
  }, [getActivePersonalTools, buildPersonalToolContext, gate.journal, handlePersonalRunEvent, hostRef]);

  const rejectPersonalPlan = useCallback(() => {
    const plan = activePlanRef.current;
    if (!plan) return;
    const next: AgentPlan = { ...plan, status: "rejected", stopReason: "Dismissed by user" };
    activePlanRef.current = next;
    setActivePlan(null);
    setPersonalStatus("idle");
    setPersonalTimeline((prev) => [
      ...prev,
      { id: nextItemId("planrej"), at: Date.now(), kind: "system", text: `Dismissed plan: ${plan.goal}` },
    ]);
  }, []);

  const clearPersonalHistory = useCallback(() => {
    stopPersonal();
    personalWireHistoryRef.current = [];
    personalWhisperQueueRef.current = [];
    activePlanRef.current = null;
    setPersonalPendingWhispers(0);
    setActivePlan(null);
    setPersonalTimeline([]);
    setPersonalStreamingText("");
    setPersonalTokens(0);
    setPersonalStatus("idle");
  }, [stopPersonal]);

  // ===========================================================================
  // SLOT 2: CONCURRENT EMBODIED COMPANION (Session 9 Guest Sidekick -> Session 10 Full Social Companion)
  // Completely isolated history, settings, abort signal, vault:companion wallet,
  // companionGate, Say rate limiter, tools & perception!
  // ===========================================================================
  const [companionSettings, setCompanionSettingsState] = useState<AgentSlotSettings>(() =>
    loadSlotSettings("companion"),
  );
  const [companionStatus, setCompanionStatus] = useState<AgentSlotStatus>("idle");
  const [companionTimeline, setCompanionTimeline] = useState<AgentTimelineItem[]>([]);
  const [companionStreamingText, setCompanionStreamingText] = useState<string>("");
  const [companionTokens, setCompanionTokens] = useState<number>(0);
  const [companionPendingWhispers, setCompanionPendingWhispers] = useState<number>(0);
  const [companionPaused, setCompanionPaused] = useState<boolean>(false);
  const [companionSuggestions, setCompanionSuggestions] = useState<readonly CompanionSuggestion[]>([]);

  // Pluggable Persona Packs, 5-Axis Social Physics Engine & Chain-Verified Entity Dossiers
  const [customPersonaPacks, setCustomPersonaPacks] = useState<readonly PersonaPackSpec[]>(() =>
    loadCustomPersonaPacks(),
  );
  const [activePackId, setActivePackId] = useState<string>(() => loadActivePersonaPackId());
  const allPersonaPacks = useMemo<readonly PersonaPackSpec[]>(
    () => [...BUILTIN_PERSONA_PACKS, ...customPersonaPacks],
    [customPersonaPacks],
  );
  const activePersonaPack = useMemo<PersonaPackSpec>(
    () => resolvePersonaPack(activePackId, customPersonaPacks),
    [activePackId, customPersonaPacks],
  );
  const activePersonaPackRef = useRef<PersonaPackSpec>(activePersonaPack);
  activePersonaPackRef.current = activePersonaPack;

  const [socialState, setSocialState] = useState<SocialPhysicsState>(() =>
    loadSocialState(activePersonaPack.id, activePersonaPack.socialEngine),
  );
  const socialStateRef = useRef<SocialPhysicsState>(socialState);
  socialStateRef.current = socialState;

  const [dossiers, setDossiers] = useState<readonly EntityDossier[]>(() => loadEntityDossiers());
  const dossiersRef = useRef<readonly EntityDossier[]>(dossiers);
  dossiersRef.current = dossiers;

  const updateSocialState = useCallback(
    (patch: {
      readonly vectors?: Readonly<Record<string, number>> | undefined;
      readonly mood?: string | undefined;
      readonly archetype?: string | undefined;
    }): SocialPhysicsState => {
      const pack = activePersonaPackRef.current;
      const next = applySocialStateUpdate(socialStateRef.current, patch, pack.socialEngine);
      socialStateRef.current = next;
      setSocialState(next);
      saveSocialState(pack.id, next);
      return next;
    },
    [],
  );

  const applySocialAttractor = useCallback((attractorName: string) => {
    const pack = activePersonaPackRef.current;
    const next = applyAttractorPreset(socialStateRef.current, attractorName, pack.socialEngine);
    socialStateRef.current = next;
    setSocialState(next);
    saveSocialState(pack.id, next);
  }, []);

  const resetSocialState = useCallback(() => {
    const pack = activePersonaPackRef.current;
    const next = createInitialSocialState(pack.socialEngine);
    socialStateRef.current = next;
    setSocialState(next);
    saveSocialState(pack.id, next);
  }, []);

  const nudgeSocialWorldEvent = useCallback((kind: SocialWorldNudgeKind) => {
    const pack = activePersonaPackRef.current;
    if (!pack.socialEngine?.enabled) return;
    const next = applyWorldEventNudge(socialStateRef.current, kind, pack.socialEngine);
    socialStateRef.current = next;
    setSocialState(next);
    saveSocialState(pack.id, next);
  }, []);

  const saveEntityDossierEntry = useCallback(
    (input: {
      readonly entity: string;
      readonly wallet?: string | undefined;
      readonly archetype: string;
      readonly threatLevel: string;
      readonly optimalMask: string;
      readonly lore: string;
      readonly lastSeenQing?: string | undefined;
    }): EntityDossier => {
      const { dossiers: nextList, record } = upsertEntityDossier(dossiersRef.current, input);
      dossiersRef.current = nextList;
      setDossiers(nextList);
      saveEntityDossiers(nextList);
      return record;
    },
    [],
  );

  const deleteDossier = useCallback((key: string) => {
    const nextList = dossiersRef.current.filter((d) => d.key !== key);
    dossiersRef.current = nextList;
    setDossiers(nextList);
    saveEntityDossiers(nextList);
  }, []);

  const clearDossiers = useCallback(() => {
    dossiersRef.current = [];
    setDossiers([]);
    saveEntityDossiers([]);
  }, []);

  const companionSayLimiterRef = useRef<SayChatRateLimiter>(
    new SayChatRateLimiter(COMPANION_SAY_COOLDOWN_MS),
  );
  const companionWireHistoryRef = useRef<WireMessage[]>([]);
  const companionWhisperQueueRef = useRef<string[]>([]);
  const companionAbortRef = useRef<AbortController | null>(null);
  const companionPerceptionRef = useRef<CompanionPerceptionEngine>(new CompanionPerceptionEngine());

  const effectiveCompanionStatus: AgentSlotStatus = useMemo(() => {
    if (companionGate.pendingApproval && companionStatus !== "idle") return "waiting-tx";
    return companionStatus;
  }, [companionGate.pendingApproval, companionStatus]);

  const getActiveCompanionTools = useCallback(
    (
      runtime: AgentRuntimeModule,
      opts?: { readonly isPerception?: boolean; readonly signedInServer?: boolean },
    ) => {
      const hasUnlockedWallet = companionWallet.account !== null;
      const isPerceptionTurn = opts?.isPerception === true;
      const signedInServer =
        opts?.signedInServer ??
        ((hostRef.current?.companionBody?.getCompanionSnapshot().signedInWallet ?? "") !== "");
      const canPublicSay = signedInServer && companionSettings.sayChatEnabled;
      const socialCfg = activePersonaPackRef.current.socialEngine?.enabled
        ? activePersonaPackRef.current.socialEngine
        : null;
      return runtime.buildCompanionTools({
        hasUnlockedWallet,
        canPublicSay,
        isPerceptionTurn,
        sayRateLimiter: companionSayLimiterRef.current,
        socialEngineConfig: socialCfg,
      });
    },
    [companionWallet.account, companionSettings.sayChatEnabled, hostRef],
  );

  const companionActiveToolCount = useMemo(() => {
    const hasUnlockedWallet = companionWallet.account !== null;
    const signedInServer =
      (hostRef.current?.companionBody?.getCompanionSnapshot().signedInWallet ?? "") !== "";
    const canPublicSay = signedInServer && companionSettings.sayChatEnabled;
    const socialCount = activePersonaPack.socialEngine?.enabled ? 3 : 0;
    return 23 + socialCount + (canPublicSay ? 1 : 0) + (hasUnlockedWallet ? 20 : 0);
  }, [companionWallet.account, companionSettings.sayChatEnabled, activePersonaPack, hostRef]);

  const updateCompanionSettings = useCallback((patch: Partial<AgentSlotSettings>) => {
    setCompanionSettingsState((prev) => {
      const next: AgentSlotSettings = { ...prev, ...patch };
      saveSlotSettings("companion", next);
      return next;
    });
  }, []);

  const selectPersonaPack = useCallback(
    (packId: string) => {
      const pack = resolvePersonaPack(packId, customPersonaPacks);
      setActivePackId(pack.id);
      saveActivePersonaPackId(pack.id);
      activePersonaPackRef.current = pack;
      const nextSocial = loadSocialState(pack.id, pack.socialEngine);
      socialStateRef.current = nextSocial;
      setSocialState(nextSocial);
      updateCompanionSettings({
        persona: pack.systemPrompt,
        voiceExamples: pack.voiceExamples,
        ...(pack.temperature !== undefined ? { temperature: pack.temperature } : {}),
      });
      setCompanionTimeline((prev) => [
        ...prev,
        {
          id: nextItemId("pack"),
          at: Date.now(),
          kind: "system",
          text: `Switched Companion persona pack → ${pack.name}${pack.socialEngine?.enabled ? " (Social Physics Engine active)" : ""}.`,
        },
      ]);
    },
    [customPersonaPacks, updateCompanionSettings],
  );

  const importPersonaPack = useCallback(
    (rawText: string, filename?: string) => {
      const parsed = parsePersonaPackImport(rawText, filename);
      if (!parsed.ok) return parsed;
      const pack = parsed.pack;
      const nextCustom = [pack, ...customPersonaPacks.filter((p) => p.id !== pack.id)];
      setCustomPersonaPacks(nextCustom);
      saveCustomPersonaPacks(nextCustom);
      setActivePackId(pack.id);
      saveActivePersonaPackId(pack.id);
      activePersonaPackRef.current = pack;
      const nextSocial = loadSocialState(pack.id, pack.socialEngine);
      socialStateRef.current = nextSocial;
      setSocialState(nextSocial);
      updateCompanionSettings({
        persona: pack.systemPrompt,
        voiceExamples: pack.voiceExamples,
        ...(pack.temperature !== undefined ? { temperature: pack.temperature } : {}),
      });
      setCompanionTimeline((prev) => [
        ...prev,
        {
          id: nextItemId("imp"),
          at: Date.now(),
          kind: "system",
          text: `Imported local persona pack "${pack.name}"${pack.socialEngine?.enabled ? " (Social Physics Engine enabled)" : ""}. Stored locally in browser only.`,
        },
      ]);
      return { ok: true as const, pack };
    },
    [customPersonaPacks, updateCompanionSettings],
  );

  const deleteCustomPersonaPack = useCallback(
    (packId: string) => {
      const nextCustom = customPersonaPacks.filter((p) => p.id !== packId);
      setCustomPersonaPacks(nextCustom);
      saveCustomPersonaPacks(nextCustom);
      if (activePackId === packId) {
        const fallback = resolvePersonaPack(KITSUNE_PACK_ID, nextCustom);
        setActivePackId(fallback.id);
        saveActivePersonaPackId(fallback.id);
        activePersonaPackRef.current = fallback;
        const nextSocial = loadSocialState(fallback.id, fallback.socialEngine);
        socialStateRef.current = nextSocial;
        setSocialState(nextSocial);
        updateCompanionSettings({
          persona: fallback.systemPrompt,
          voiceExamples: fallback.voiceExamples,
        });
      }
    },
    [customPersonaPacks, activePackId, updateCompanionSettings],
  );

  const handleCompanionRunEvent = useCallback((ev: AgentRunEvent) => {
    switch (ev.type) {
      case "turn-start":
        setCompanionStreamingText("");
        setCompanionStatus("thinking");
        break;
      case "assistant-text-delta":
        setCompanionStreamingText((prev) => prev + ev.text);
        break;
      case "assistant-text":
        setCompanionStreamingText("");
        setCompanionTimeline((prev) => [
          ...prev,
          { id: nextItemId("casst"), at: Date.now(), kind: "assistant", text: ev.text },
        ]);
        break;
      case "assistant-reasoning":
        setCompanionTimeline((prev) => [
          ...prev,
          {
            id: nextItemId("creas"),
            at: Date.now(),
            kind: "system",
            text: `Reasoning: ${ev.text.slice(0, 600)}`,
          },
        ]);
        break;
      case "tool-call":
        setCompanionStatus(
          ev.name === "companion_walk_to" || ev.name === "companion_scout_qing"
            ? "autopilot-walking"
            : "executing",
        );
        setCompanionTimeline((prev) => [
          ...prev,
          {
            id: nextItemId("ctool"),
            at: Date.now(),
            kind: "tool",
            toolCallId: ev.id,
            toolName: ev.name,
            toolArgs: ev.args,
            pending: true,
          },
        ]);
        break;
      case "tool-result":
        setCompanionStatus("thinking");
        setCompanionTimeline((prev) =>
          prev.map((item) =>
            item.kind === "tool" && item.pending === true && item.toolCallId === ev.id
              ? {
                  ...item,
                  pending: false,
                  toolOk: ev.ok,
                  toolResult: ev.result,
                  fenced: ev.result["fenced"] === true,
                }
              : item,
          ),
        );
        break;
      case "whisper":
        setCompanionTimeline((prev) => [
          ...prev,
          { id: nextItemId("cwhisp"), at: Date.now(), kind: "whisper", text: ev.text },
        ]);
        break;
      case "usage":
        setCompanionTokens((prev) => prev + ev.usage.total_tokens);
        break;
      case "budget-stop":
        setCompanionTimeline((prev) => [
          ...prev,
          { id: nextItemId("cstop"), at: Date.now(), kind: "system", text: `Budget stop: ${ev.reason}` },
        ]);
        break;
      case "error":
        setCompanionStreamingText("");
        setCompanionTimeline((prev) => [
          ...prev,
          {
            id: nextItemId("cerr"),
            at: Date.now(),
            kind: "error",
            text: ev.ownerLine ?? ev.message,
          },
        ]);
        break;
      case "aborted":
        setCompanionStreamingText("");
        setCompanionTimeline((prev) => [
          ...prev,
          { id: nextItemId("cabort"), at: Date.now(), kind: "system", text: "Companion turn stopped." },
        ]);
        break;
      case "done":
        setCompanionStreamingText("");
        break;
    }
  }, []);

  const stopCompanion = useCallback(() => {
    companionAbortRef.current?.abort();
    companionAbortRef.current = null;
    setCompanionStatus("idle");
  }, []);

  const whisperCompanion = useCallback((text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    companionWhisperQueueRef.current.push(trimmed);
    setCompanionPendingWhispers(companionWhisperQueueRef.current.length);
  }, []);

  const runCompanionPromptInternal = useCallback(
    async (
      promptText: string,
      opts?: {
        readonly isPerception?: boolean;
        readonly perceptionLabel?: string;
        readonly perceptionFenced?: boolean;
      },
    ) => {
      const host = hostRef.current;
      const body = host?.companionBody;
      if (!host || !body) return;

      // Auto-summon sidekick seamlessly when the user messages it directly
      if (!opts?.isPerception && !body.getCompanionSnapshot().summoned) {
        host.ensureCompanionSummoned?.();
      }

      const controller = new AbortController();
      companionAbortRef.current = controller;

      if (opts?.isPerception) {
        setCompanionTimeline((prev) => [
          ...prev,
          {
            id: nextItemId("cperc"),
            at: Date.now(),
            kind: "perception",
            text: opts.perceptionLabel ?? "World perception",
            fenced: opts.perceptionFenced === true,
          },
        ]);
      } else {
        setCompanionTimeline((prev) => [
          ...prev,
          { id: nextItemId("cusr"), at: Date.now(), kind: "user", text: promptText },
        ]);
      }
      setCompanionStatus("thinking");

      try {
        const runtime = await loadAgentRuntime();
        const compSnap = body.getCompanionSnapshot();
        const playerW = host.getWorldContext();
        const isPerceptionTurn = opts?.isPerception === true;
        const hasUnlockedWallet = companionWallet.account !== null;
        const signedInServer = compSnap.signedInWallet !== "";
        const canPublicSay = signedInServer && companionSettings.sayChatEnabled;
        const activeTools = getActiveCompanionTools(runtime, {
          isPerception: isPerceptionTurn,
          signedInServer,
        });

        const activePack = activePersonaPackRef.current;
        const socialCfg = activePack.socialEngine?.enabled ? activePack.socialEngine : null;
        const recentAssistantTexts = companionWireHistoryRef.current
          .filter((m) => m.role === "assistant" && typeof m.content === "string")
          .map((m) => String(m.content));
        const lexicalBurnAvoid = findRecentlyUsedBurnWords(
          recentAssistantTexts,
          socialCfg?.lexicalBurnWords,
        );

        const toolCtx: CompanionToolContext = {
          rpcUrl: host.rpcUrl,
          registry: host.registry,
          getPlayerWorldContext: host.getWorldContext,
          body,
          ...(host.resolveName ? { resolveName: host.resolveName } : {}),
          ...(hasUnlockedWallet
            ? {
                companionWallet,
                companionGate,
                ...(host.getCompanionIdentity
                  ? { getCompanionIdentity: host.getCompanionIdentity }
                  : {}),
                ...(host.refreshCompanionIdentity
                  ? { refreshCompanionIdentity: host.refreshCompanionIdentity }
                  : {}),
                ...(host.onSuConfirmed ? { onSuConfirmed: host.onSuConfirmed } : {}),
              }
            : {}),
          publicSayEnabled: canPublicSay,
          isPerceptionTurn,
          ...(socialCfg
            ? {
                socialEngine: {
                  config: socialCfg,
                  getState: () => socialStateRef.current,
                  updateState: updateSocialState,
                  recallEntity: (query, walletAddr) =>
                    findEntityDossier(dossiersRef.current, query, walletAddr),
                  saveEntity: saveEntityDossierEntry,
                },
              }
            : {}),
          pushSuggestion: (suggestion) => {
            setCompanionSuggestions((prev) => [...prev.slice(-14), suggestion]);
            setCompanionTimeline((prev) => [
              ...prev,
              {
                id: nextItemId("csug"),
                at: Date.now(),
                kind: "suggestion",
                suggestion,
              },
            ]);
          },
          signal: controller.signal,
        };

        const compIdentity = host.getCompanionIdentity?.() ?? null;
        const compHomeRec = runtime.findHomeQingForLau(
          host.registry,
          compIdentity?.lau ?? null,
        );
        const playerSnap = host.getSnapshot();
        const playerHomeRec = runtime.findHomeQingForLau(
          host.registry,
          playerSnap?.lau ?? null,
        );
        const contextMsg = runtime.buildCompanionStateMessage({
          companion: compSnap,
          playerLocation: {
            qingAddress: playerW.qingAddress,
            qingName: playerW.qingName,
            place: playerW.place,
            roomKey:
              playerW.place === "territory"
                ? playerW.qingAddress
                : `${playerW.qingAddress}/${playerW.place}`,
          },
          playerXYZ: { x: playerW.playerX, y: playerW.playerY, z: playerW.playerZ },
          sameRoomPeers: playerW.nearbyPeers.length,
          companionIdentity: compIdentity,
          companionHomeQing: compHomeRec
            ? {
                address: compHomeRec.address,
                name: compHomeRec.name,
                symbol: compHomeRec.symbol,
                waat: compHomeRec.waat,
              }
            : null,
          playerHomeQing: playerHomeRec
            ? {
                address: playerHomeRec.address,
                name: playerHomeRec.name,
                symbol: playerHomeRec.symbol,
                waat: playerHomeRec.waat,
              }
            : null,
          companionWalletMode: companionWallet.mode,
          publicSayEnabled: canPublicSay,
          isPerceptionTurn,
          personaPackName: activePack.name,
          socialState: socialCfg ? socialStateRef.current : null,
          knownDossierCount: dossiersRef.current.length,
          lexicalBurnAvoid,
        });

        const res = await runtime.runAgentTurn({
          config: {
            slotId: "companion",
            actor: "companion",
            label: compSnap.displayTag || compSnap.name,
            systemPrompt: runtime.buildCompanionSystemPrompt({
              companionName: compSnap.displayTag || compSnap.name,
              persona: companionSettings.persona,
              voiceExamples: companionSettings.voiceExamples,
              personaPack: activePack,
              socialState: socialCfg ? socialStateRef.current : null,
              hasUnlockedWallet,
              signedInServer,
              publicSayEnabled: canPublicSay,
              isPerceptionTurn,
            }),
            contextMessages: [contextMsg],
            tools: activeTools,
            toolCtx,
            model: companionSettings.model,
            baseUrl: companionSettings.baseUrl,
            apiKey: resolvedKey.key,
            apiKeySource: keySource,
            streaming: companionSettings.streaming,
            reasoning: companionSettings.reasoning,
            temperature: companionSettings.temperature,
            budget: {
              ...DEFAULT_AGENT_BUDGET,
              maxSteps: companionSettings.maxSteps,
            },
            journal: companionGate.journal,
            ...(mockTransportRef.current ? { transport: mockTransportRef.current } : {}),
          },
          history: companionWireHistoryRef.current,
          userText: promptText,
          signal: controller.signal,
          takeWhisper: () => {
            const next = companionWhisperQueueRef.current.shift() ?? null;
            setCompanionPendingWhispers(companionWhisperQueueRef.current.length);
            return next;
          },
          onEvent: handleCompanionRunEvent,
        });

        if (res.messages.length > 0) {
          companionWireHistoryRef.current = runtime.trimWireHistory(res.messages);
        }

        setCompanionStatus(res.status === "error" ? "error" : "idle");
      } finally {
        if (companionAbortRef.current === controller) {
          companionAbortRef.current = null;
        }
      }
    },
    [
      hostRef,
      companionWallet,
      companionGate,
      companionSettings,
      getActiveCompanionTools,
      resolvedKey.key,
      keySource,
      handleCompanionRunEvent,
    ],
  );

  const sendCompanionMessage = useCallback(
    async (rawText: string) => {
      const userText = rawText.trim();
      if (!userText) return;
      if (companionAbortRef.current !== null) {
        whisperCompanion(userText);
        return;
      }
      await runCompanionPromptInternal(userText);
    },
    [whisperCompanion, runCompanionPromptInternal],
  );

  const feedPerceptionEvent = useCallback(
    (ev: PerceptionEvent) => {
      const pack = activePersonaPackRef.current;
      // Passive zero-token environmental vector nudges even if LLM perception is off!
      if (pack.socialEngine?.enabled) {
        if (ev.kind === "location_changed") {
          if (ev.place === "void") nudgeSocialWorldEvent("enter_void");
          else if (ev.place === "pub") nudgeSocialWorldEvent("enter_pub");
          else if (ev.place === "arcade") nudgeSocialWorldEvent("enter_arcade");
        } else if (ev.kind === "peer_joined") {
          nudgeSocialWorldEvent("peer_arrived");
        }
      }

      const body = hostRef.current?.companionBody;
      const compSnap = body?.getCompanionSnapshot();
      const recalledDossier =
        ev.kind === "peer_joined"
          ? findEntityDossier(dossiersRef.current, ev.peerName, ev.peerWallet ?? null)
          : ev.kind === "nearby_say_chat"
            ? findEntityDossier(dossiersRef.current, ev.speakerName, ev.speakerWallet ?? null)
            : null;

      const dispatch = companionPerceptionRef.current.evaluate(ev, {
        enabled: companionSettings.perceptionEnabled,
        paused: companionPaused,
        summoned: compSnap?.summoned ?? false,
        isRunning: companionAbortRef.current !== null,
        hasApiKey: keySource !== null,
        cooldownMs: companionSettings.perceptionCooldownSec * 1000,
        styleMode: pack.styleMode,
        recalledDossier,
        socialEngineEnabled: pack.socialEngine?.enabled === true,
      });
      if (!dispatch) return;
      void runCompanionPromptInternal(dispatch.prompt, {
        isPerception: true,
        perceptionLabel: dispatch.label,
        perceptionFenced: dispatch.fenced,
      });
    },
    [
      hostRef,
      companionSettings.perceptionEnabled,
      companionSettings.perceptionCooldownSec,
      companionPaused,
      keySource,
      runCompanionPromptInternal,
      nudgeSocialWorldEvent,
    ],
  );

  const handoffSuggestion = useCallback(
    (suggestionId: string, autoRun: boolean = false) => {
      const target = companionSuggestions.find((s) => s.id === suggestionId);
      if (!target) return;
      setCompanionSuggestions((prev) =>
        prev.map((s) => (s.id === suggestionId ? { ...s, handedOff: true } : s)),
      );
      setCompanionTimeline((prev) =>
        prev.map((item) =>
          item.kind === "suggestion" && item.suggestion?.id === suggestionId
            ? { ...item, suggestion: { ...item.suggestion, handedOff: true } }
            : item,
        ),
      );
      if (autoRun) {
        setPendingPersonalDraft("");
        void sendPersonalMessage(target.promptForPersonalOps);
      } else {
        setPendingPersonalDraft(target.promptForPersonalOps);
      }
    },
    [companionSuggestions, sendPersonalMessage],
  );

  const clearCompanionHistory = useCallback(() => {
    stopCompanion();
    companionWireHistoryRef.current = [];
    companionWhisperQueueRef.current = [];
    companionPerceptionRef.current.reset();
    setCompanionPendingWhispers(0);
    setCompanionSuggestions([]);
    setCompanionTimeline([]);
    setCompanionStreamingText("");
    setCompanionTokens(0);
    setCompanionStatus("idle");
  }, [stopCompanion]);

  const clearPendingPersonalDraft = useCallback(() => {
    setPendingPersonalDraft("");
  }, []);

  useEffect(() => {
    return () => {
      personalAbortRef.current?.abort();
      companionAbortRef.current?.abort();
    };
  }, []);

  const personal = useMemo<AgentSlotApi>(
    () => ({
      slotId: "personal",
      status: effectivePersonalStatus,
      settings: personalSettings,
      updateSettings: updatePersonalSettings,
      timeline: personalTimeline,
      streamingText: personalStreamingText,
      activePlan,
      totalTokens: personalTokens,
      activeToolCount: personalActiveToolCount,
      pendingWhispers: personalPendingWhispers,
      sendMessage: sendPersonalMessage,
      whisper: whisperPersonal,
      stop: stopPersonal,
      clearHistory: clearPersonalHistory,
      approvePlan: approvePersonalPlan,
      rejectPlan: rejectPersonalPlan,
    }),
    [
      effectivePersonalStatus,
      personalSettings,
      updatePersonalSettings,
      personalTimeline,
      personalStreamingText,
      activePlan,
      personalTokens,
      personalActiveToolCount,
      personalPendingWhispers,
      sendPersonalMessage,
      whisperPersonal,
      stopPersonal,
      clearPersonalHistory,
      approvePersonalPlan,
      rejectPersonalPlan,
    ],
  );

  const companion = useMemo<CompanionSlotApi>(
    () => ({
      slotId: "companion",
      status: effectiveCompanionStatus,
      settings: companionSettings,
      updateSettings: updateCompanionSettings,
      timeline: companionTimeline,
      streamingText: companionStreamingText,
      totalTokens: companionTokens,
      activeToolCount: companionActiveToolCount,
      pendingWhispers: companionPendingWhispers,
      paused: companionPaused,
      setPaused: setCompanionPaused,
      suggestions: companionSuggestions,
      handoffSuggestion,
      feedPerceptionEvent,
      personaPacks: allPersonaPacks,
      activePersonaPack,
      selectPersonaPack,
      importPersonaPack,
      deleteCustomPersonaPack,
      socialState,
      updateSocialState,
      applySocialAttractor,
      resetSocialState,
      nudgeSocialWorldEvent,
      dossiers,
      deleteDossier,
      clearDossiers,
      sendMessage: sendCompanionMessage,
      whisper: whisperCompanion,
      stop: stopCompanion,
      clearHistory: clearCompanionHistory,
    }),
    [
      effectiveCompanionStatus,
      companionSettings,
      updateCompanionSettings,
      companionTimeline,
      companionStreamingText,
      companionTokens,
      companionActiveToolCount,
      companionPendingWhispers,
      companionPaused,
      companionSuggestions,
      handoffSuggestion,
      feedPerceptionEvent,
      allPersonaPacks,
      activePersonaPack,
      selectPersonaPack,
      importPersonaPack,
      deleteCustomPersonaPack,
      socialState,
      updateSocialState,
      applySocialAttractor,
      resetSocialState,
      nudgeSocialWorldEvent,
      dossiers,
      deleteDossier,
      clearDossiers,
      sendCompanionMessage,
      whisperCompanion,
      stopCompanion,
      clearCompanionHistory,
    ],
  );

  const value = useMemo<AgentSystemContextValue>(
    () => ({
      personal,
      companion,
      apiKeyInput,
      setApiKeyInput,
      keySource,
      mockModeActive: mockTransport !== null,
      autopilotEnabled,
      setAutopilotEnabled,
      autopilotGoal,
      setAutopilotGoal,
      notifyManualYield,
      setMockTransport,
      pendingPersonalDraft,
      clearPendingPersonalDraft,
    }),
    [
      personal,
      companion,
      apiKeyInput,
      setApiKeyInput,
      keySource,
      mockTransport,
      autopilotEnabled,
      setAutopilotEnabled,
      autopilotGoal,
      notifyManualYield,
      setMockTransport,
      pendingPersonalDraft,
      clearPendingPersonalDraft,
    ],
  );

  return <AgentCtx.Provider value={value}>{children}</AgentCtx.Provider>;
}

export function useAgentSystem(): AgentSystemContextValue {
  const ctx = useContext(AgentCtx);
  if (!ctx) throw new Error("useAgentSystem must be used inside AgentProvider");
  return ctx;
}
