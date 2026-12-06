/**
 * Embodied Spatial Motor & Social World Tools (`AGENTS.md` §3.6 & §3.9).
 *
 * CRITICAL DEFAULT LAW (Session 8):
 *  - These tools are ONLY attached to the Personal Ops Assistant when the user
 *    explicitly enables **Autopilot: ON** (OFF by default!).
 *  - In Sessions 9–10, these exact same tools attach natively to the concurrent
 *    **Embodied Companion** slot on its own avatar & `SteeringController`.
 *  - `say_chat` requires BOTH Autopilot ON AND the explicit `say_chat` toggle,
 *    enforces a strict anti-spam cooldown (8 s), deduplicates repeats, and
 *    NEVER posts to Telegram (`AGENTS.md` §3.6).
 */

import type { PlaceKind } from "@/world/interiors";
import { fenceChatLines, fencePeerName } from "../fence";
import type { AgentTool } from "../types";
import {
  COMPANION_SAY_COOLDOWN_MS,
  SAY_CHAT_COOLDOWN_MS,
  SAY_CHAT_MAX_CHARS,
  SayChatRateLimiter,
} from "../defaults";
import {
  capToolOutput,
  resolveTerritoryArg,
  type AgentToolContext,
} from "./chainTools";

export {
  COMPANION_SAY_COOLDOWN_MS,
  SAY_CHAT_COOLDOWN_MS,
  SAY_CHAT_MAX_CHARS,
  SayChatRateLimiter,
};

function strArg(args: Record<string, unknown>, key: string): string {
  const v = args[key];
  return typeof v === "string" ? v.trim() : "";
}

function numArg(args: Record<string, unknown>, key: string): number | undefined {
  const v = args[key];
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

/**
 * Builds the spatial motor toolset with an isolated `SayChatRateLimiter` instance
 * per agent slot (Personal Ops Autopilot vs Companion).
 */
export function buildAutopilotWorldTools(
  rateLimiter: SayChatRateLimiter = new SayChatRateLimiter(),
): readonly AgentTool<AgentToolContext>[] {
  const observeWorldTool: AgentTool<AgentToolContext> = {
    name: "observe_world",
    category: "world",
    risk: "read",
    description:
      "Detailed spatial survey of your surroundings in Godot world metres: avatar position/yaw/pose, active territory/place, named reachable landmarks with distances, nearby multiplayer peers, and recent local Say chat (strictly fenced as untrusted data).",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute(_args, ctx) {
      const w = ctx.getWorldContext();
      return capToolOutput({
        territory: { address: w.qingAddress, name: w.qingName, symbol: w.qingSymbol, tier: w.tier, tierName: w.tierName },
        place: w.place,
        avatar: {
          x: Number(w.playerX.toFixed(2)),
          y: Number(w.playerY.toFixed(2)),
          z: Number(w.playerZ.toFixed(2)),
          yawDeg: w.playerYawDeg,
          pose: w.playerPose,
        },
        landmarks: w.nearbyLandmarks.slice(0, 18).map((lm) => ({
          id: lm.id,
          label: lm.label,
          kind: lm.kind,
          x: Number(lm.x.toFixed(1)),
          z: Number(lm.z.toFixed(1)),
          distanceM: Number(lm.distanceM.toFixed(1)),
        })),
        nearbyPeers: w.nearbyPeers.slice(0, 12).map((p) => ({
          id: p.id,
          name: fencePeerName(p.displayName),
          verified: p.verified,
          guest: p.guest,
          x: Number(p.x.toFixed(1)),
          z: Number(p.z.toFixed(1)),
          distanceM: Number(p.distanceM.toFixed(1)),
        })),
        recentSayChat: fenceChatLines("say_chat", w.recentSayChat, 8),
        fenced: true,
      });
    },
  };

  const walkToTool: AgentTool<AgentToolContext> = {
    name: "walk_to",
    category: "world",
    risk: "spatial",
    description:
      'Steer the avatar via local 60 fps obstacle-avoiding A* pathfinding to either a named landmark ("rod_pylon", "cone_pylon", "heart", "room", "arcade", "pub", "void_monolith", "swap_hall", "fair", "garage", "landmark", "steward", "bar", "pool", "cards", "exit") OR raw Godot world metres { x, z }. Yields immediately if the human touches WASD/mouse.',
    parameters: {
      type: "object",
      properties: {
        target: { type: "string", description: "Named landmark id or label (e.g. 'swap_hall', 'rod_pylon', 'bar', 'exit')" },
        x: { type: "number", description: "Optional Godot world X coordinate in metres" },
        z: { type: "number", description: "Optional Godot world Z coordinate in metres" },
        arrivalRadius: { type: "number", description: "Optional stop radius in metres (default 1.0)" },
      },
      additionalProperties: false,
    },
    async execute(args, ctx) {
      if (!ctx.worldMotor) {
        return { error: "Autopilot is OFF — spatial movement tools are disabled." };
      }
      const targetName = strArg(args, "target");
      const x = numArg(args, "x");
      const z = numArg(args, "z");
      const arrivalRadius = numArg(args, "arrivalRadius");
      if (!targetName && (x === undefined || z === undefined)) {
        return { error: 'Provide either a named "target" landmark or both numeric "x" and "z" coordinates.' };
      }
      return capToolOutput(
        await ctx.worldMotor.walkTo({
          ...(targetName ? { targetName } : {}),
          ...(x !== undefined ? { x } : {}),
          ...(z !== undefined ? { z } : {}),
          ...(arrivalRadius !== undefined ? { arrivalRadius } : {}),
          signal: ctx.signal,
        }),
      );
    },
  };

  const enterPlaceTool: AgentTool<AgentToolContext> = {
    name: "enter_place",
    category: "world",
    risk: "spatial",
    description: 'Enter one of the 4 walk-in interior places: "hall" (QING Hall), "arcade" (Rave Arcade), "pub" (Sunny\'s Pub), or "void" (The Void).',
    parameters: {
      type: "object",
      properties: {
        place: { type: "string", enum: ["hall", "arcade", "pub", "void"] },
      },
      required: ["place"],
      additionalProperties: false,
    },
    async execute(args, ctx) {
      if (!ctx.worldMotor) {
        return { error: "Autopilot is OFF — enter_place is disabled." };
      }
      const p = strArg(args, "place").toLowerCase();
      if (p !== "hall" && p !== "arcade" && p !== "pub" && p !== "void") {
        return { error: 'place must be one of "hall", "arcade", "pub", "void".' };
      }
      return capToolOutput(await ctx.worldMotor.enterPlace(p as PlaceKind));
    },
  };

  const exitPlaceTool: AgentTool<AgentToolContext> = {
    name: "exit_place",
    category: "world",
    risk: "spatial",
    description: "Exit the current interior place and step back outside onto the territory.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute(_args, ctx) {
      if (!ctx.worldMotor) {
        return { error: "Autopilot is OFF — exit_place is disabled." };
      }
      return capToolOutput(await ctx.worldMotor.exitPlace());
    },
  };

  const warpToQingTool: AgentTool<AgentToolContext> = {
    name: "warp_to_qing",
    category: "world",
    risk: "spatial",
    description: "Warp the avatar to another QING territory by name, symbol, or 0x address.",
    parameters: {
      type: "object",
      properties: {
        qing: { type: "string", description: "Target territory name, symbol, or 0x address" },
      },
      required: ["qing"],
      additionalProperties: false,
    },
    async execute(args, ctx) {
      if (!ctx.worldMotor) {
        return { error: "Autopilot is OFF — warp_to_qing is disabled." };
      }
      const rec = resolveTerritoryArg(args["qing"], ctx);
      if (!rec) return { error: `Territory not found: "${strArg(args, "qing")}"` };
      return capToolOutput(await ctx.worldMotor.warpToQing(rec));
    },
  };

  const followPlayerTool: AgentTool<AgentToolContext> = {
    name: "follow_player",
    category: "world",
    risk: "spatial",
    description: "Follow a live multiplayer peer in the current room at a polite stand-off distance, or stop following.",
    parameters: {
      type: "object",
      properties: {
        peerName: { type: "string", description: "Partial display name of the peer to follow" },
        peerId: { type: "number", description: "Optional numeric peer id from observe_world" },
        standOffMetres: { type: "number", description: "Follow distance in metres (default 2.5)" },
        stop: { type: "boolean", description: "Set true to stop following" },
      },
      additionalProperties: false,
    },
    async execute(args, ctx) {
      if (!ctx.worldMotor) {
        return { error: "Autopilot is OFF — follow_player is disabled." };
      }
      const query = strArg(args, "peerName");
      const peerId = numArg(args, "peerId");
      const standOffMetres = numArg(args, "standOffMetres");
      const stop = args["stop"] === true;
      return capToolOutput(
        await ctx.worldMotor.followPlayer({
          ...(query ? { query } : {}),
          ...(peerId !== undefined ? { peerId } : {}),
          ...(standOffMetres !== undefined ? { standOffMetres } : {}),
          stop,
        }),
      );
    },
  };

  const emoteTool: AgentTool<AgentToolContext> = {
    name: "emote",
    category: "world",
    risk: "spatial",
    description: 'Perform an avatar emote: "dance", "stop_dance", or "hop".',
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["dance", "stop_dance", "hop"] },
      },
      required: ["action"],
      additionalProperties: false,
    },
    async execute(args, ctx) {
      if (!ctx.worldMotor) {
        return { error: "Autopilot is OFF — emote is disabled." };
      }
      const action = strArg(args, "action").toLowerCase();
      if (action !== "dance" && action !== "stop_dance" && action !== "hop") {
        return { error: 'action must be "dance", "stop_dance", or "hop".' };
      }
      return capToolOutput(await ctx.worldMotor.emote(action));
    },
  };

  const sayChatTool: AgentTool<AgentToolContext> = {
    name: "say_chat",
    category: "social",
    risk: "social",
    description:
      "Send a short local Say speech bubble in the current room (requires BOTH Autopilot ON AND opt-in say_chat setting). Strictly rate-limited (8 s cooldown, max 140 chars) and NEVER posts to Telegram.",
    parameters: {
      type: "object",
      properties: {
        message: { type: "string", description: "Short local room chat line (max 140 chars)" },
        channel: {
          type: "string",
          description: 'Must be "say" (Telegram is strictly blocked for AI agents)',
        },
      },
      required: ["message"],
      additionalProperties: false,
    },
    async execute(args, ctx) {
      if (!ctx.worldMotor) {
        return { error: "Autopilot is OFF — say_chat is disabled." };
      }
      if (!ctx.sayChatEnabled) {
        return {
          error:
            "say_chat is disabled by default. Enable 'Allow Autopilot Say chat' in Agent Settings (⚙) first.",
        };
      }
      const channel = strArg(args, "channel").toLowerCase();
      if (channel !== "" && channel !== "say") {
        return {
          error: `Blocked channel "${channel}": AI agents may NEVER post to Telegram or non-Say channels (AGENTS.md §3.6).`,
        };
      }
      const check = rateLimiter.checkAndConsume(strArg(args, "message"));
      if (!check.allowed) {
        return { error: check.reason, rateLimited: true };
      }
      return capToolOutput(await ctx.worldMotor.sendSayChat(check.cleaned));
    },
  };

  return [
    observeWorldTool,
    walkToTool,
    enterPlaceTool,
    exitPlaceTool,
    warpToQingTool,
    followPlayerTool,
    emoteTool,
    sayChatTool,
  ];
}
