/**
 * Lightweight, zero-heavy-dependency defaults & rate limiter shared by
 * `agentStore.tsx`, `AgentDrawer.tsx`, `worldTools.ts`, and `companionTools.ts`.
 *
 * Kept separate from `graph.ts` (`@langchain/langgraph`) and `knowledge.ts`
 * (66-doc BM25 KB) so initial world boot downloads zero LLM/KB runtime code.
 */

import type { CompanionBehaviorMode } from "@/sim/companionSim";

export const SAY_CHAT_COOLDOWN_MS = 8_000;
export const COMPANION_SAY_COOLDOWN_MS = 10_000;
export const SAY_CHAT_MAX_CHARS = 140;

const TELEGRAM_BLOCK_RE = /\b(telegram|tg_send|send_telegram|c_tg)\b/i;

export class SayChatRateLimiter {
  private lastSentAt = 0;
  private lastMessage = "";
  readonly cooldownMs: number;

  constructor(cooldownMs: number = SAY_CHAT_COOLDOWN_MS) {
    this.cooldownMs = Math.max(1_000, cooldownMs);
  }

  reset(): void {
    this.lastSentAt = 0;
    this.lastMessage = "";
  }

  checkAndConsume(
    rawMessage: string,
    nowMs: number = Date.now(),
  ):
    | { readonly allowed: true; readonly cleaned: string }
    | { readonly allowed: false; readonly reason: string } {
    const cleaned = rawMessage
      .replace(/[\r\n\t]+/g, " ")
      .replace(/\s{2,}/g, " ")
      .trim()
      .slice(0, SAY_CHAT_MAX_CHARS);

    if (cleaned.length === 0) {
      return { allowed: false, reason: "Message cannot be empty." };
    }
    if (TELEGRAM_BLOCK_RE.test(cleaned)) {
      return {
        allowed: false,
        reason:
          "Blocked: AI agents may never bridge or auto-post to Telegram (AGENTS.md §3.6).",
      };
    }

    const elapsed = nowMs - this.lastSentAt;
    if (this.lastSentAt > 0 && elapsed < this.cooldownMs) {
      const waitSec = Math.ceil((this.cooldownMs - elapsed) / 1000);
      return {
        allowed: false,
        reason: `Anti-spam cooldown active — wait ${waitSec}s before sending another say_chat message.`,
      };
    }
    if (
      this.lastMessage !== "" &&
      cleaned.toLowerCase() === this.lastMessage.toLowerCase() &&
      elapsed < this.cooldownMs * 3
    ) {
      return {
        allowed: false,
        reason: "Anti-spam guard: skipping duplicate say_chat line.",
      };
    }

    this.lastSentAt = nowMs;
    this.lastMessage = cleaned;
    return { allowed: true, cleaned };
  }
}

export const DEFAULT_COMPANION_PERSONA =
  "Warm, sharp-eyed field sidekick traveling through Dysnomia alongside the player. Concise, grounded in live on-chain data, playful without rambling or repeating catchphrases.";

export const DEFAULT_COMPANION_VOICE_EXAMPLES = [
  'Player: "What looks good here?" → "Illinois sits at Tier I with Ω 26 — modest yield, though the Hall has 40 recent on-chain lines. Want me to scout RatKing Capital for a bigger Ω spike?"',
  'Player: "Walk to Rod Pylon and check Wells" → "Heading over to Rod Pylon now. Live FORNAX reads 0.01 (Ω 26) — I queued a DRYRUN Su handoff card if you want Personal Ops to test it."',
  'Peer arrives in room → "Heads up — a visitor just stepped into the plaza. Staying on your shoulder unless you want me to scout ahead."',
].join("\n");

export interface CompanionModeMeta {
  readonly mode: CompanionBehaviorMode;
  readonly label: string;
  readonly hint: string;
}

export const COMPANION_MODE_OPTIONS: readonly CompanionModeMeta[] = [
  { mode: "follow", label: "Follow", hint: "Follows beside you (~2.4 m) through warps & doors" },
  { mode: "stay", label: "Stay", hint: "Holds ground here even if you leave the room" },
  { mode: "wander", label: "Wander", hint: "Gently explores nearby on its own" },
  { mode: "scout", label: "Scout", hint: "Dispatches independently to remote QINGs" },
];
