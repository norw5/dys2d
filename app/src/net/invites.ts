/**
 * Pure `"Join me"` Cross-Territory Invite & Online Roster Helpers — exact
 * parity with `dysnomia-game/scripts/net/invite_book.gd` and `invites.gd`.
 *
 * STANDING LAWS (AGENTS.md §3.2, §3.3):
 *  - Strictly feature-gated by `features.includes("invites")`.
 *  - Never trust raw `S_ONLINE.name` or `S_INVITE.from_name` — always resolve
 *    names through `LauNameResolver` (`CHO -> LAU`).
 *  - Strictly validate room addresses (no slashes, valid 0x40 hex, known QING)
 *    and door values (`"" | "room" | "arcade"`) before warping.
 */

import type { CleanInvite } from "./client";
import { cleanRoom, cleanWallet, shortWallet } from "./proto";
import { SUNFLOWER_QING } from "@/world/registry";
import type { PlaceKind } from "@/world/interiors";

export const INVITES_FEATURE = "invites";
export const INVITE_TTL_S = 90;
export const JOIN_GAME = "join";
export const JOIN_DOORS = ["", "room", "arcade"] as const;
export type JoinDoor = (typeof JOIN_DOORS)[number];

export type ActiveLocationKind = "territory" | PlaceKind;

export type JoinTargetResult =
  | { readonly ok: true; readonly room: string; readonly door: JoinDoor }
  | { readonly ok: false; readonly error: string };

export type ResolvedJoinDestination =
  | {
      readonly ok: true;
      readonly address: string;
      readonly place: ActiveLocationKind;
      readonly door: JoinDoor;
      readonly whereLabel: string;
    }
  | { readonly ok: false; readonly error: string };

/**
 * Exact parity with `Invites.blocker()` (`invites.gd:179`).
 * Returns `""` when invites and online roster are ready, otherwise the reason.
 */
export function inviteBlocker(opts: {
  readonly isOnline: boolean;
  readonly hasInvitesFeature: boolean;
  readonly signedInWallet: string;
}): string {
  if (!opts.isOnline) {
    return "Invites need the live game server (currently offline).";
  }
  if (!opts.hasInvitesFeature) {
    return "This game server does not advertise the invites feature.";
  }
  if (cleanWallet(opts.signedInWallet) === "") {
    return "Sign in to the game server with your wallet (free signature) to see online players and send Join invites.";
  }
  return "";
}

/**
 * Exact parity with `Invites.join_target()` (`invites.gd:313`):
 * Maps our current location to `(room = QING 0x..., door = "" | "room" | "arcade")`.
 * Never invites from The Void (no QING there).
 */
export function buildJoinTarget(
  activePlace: ActiveLocationKind,
  activeAddress: string,
): JoinTargetResult {
  if (activePlace === "void") {
    return {
      ok: false,
      error: "Join requests work from a territory, its QING room, or its arcade/pub — not from The Void.",
    };
  }
  const room = cleanRoom(activePlace === "pub" ? SUNFLOWER_QING : activeAddress);
  if (room === "" || room.includes("/")) {
    return {
      ok: false,
      error: "Go to a territory first: a join request brings players to your QING.",
    };
  }
  if (activePlace === "territory") {
    return { ok: true, room, door: "" };
  }
  if (activePlace === "hall") {
    return { ok: true, room, door: "room" };
  }
  // Both Rave Arcade and Sunny's Pub sit behind the `"arcade"` door in Godot!
  return { ok: true, room, door: "arcade" };
}

/** Human-readable destination matching `Invites.join_where()`. */
export function formatJoinWhere(
  territoryName: string,
  door: string,
  qingAddress: string = "",
): string {
  const cleanAddr = cleanWallet(qingAddress);
  if (door === "room") return `the QING Hall of ${territoryName}`;
  if (door === "arcade") {
    if (cleanAddr === SUNFLOWER_QING) return "Sunny's Pub";
    return `the Arcade of ${territoryName}`;
  }
  return territoryName;
}

/**
 * Validates and sanitizes an accepted `"Join me"` invite before warping.
 * Rejects malformed rooms, embedded slashes, unknown doors, or unknown QINGs.
 */
export function resolveJoinDestination(
  inv: Pick<CleanInvite, "game" | "room" | "door">,
  lookupTerritoryName: (addr: string) => string | null,
): ResolvedJoinDestination {
  if (inv.game !== JOIN_GAME) {
    return { ok: false, error: "Not a Join-me invite." };
  }
  const room = cleanRoom(inv.room);
  if (room === "" || room.includes("/")) {
    return { ok: false, error: "Invite room is not a valid QING address." };
  }
  const door = inv.door;
  if (door !== "" && door !== "room" && door !== "arcade") {
    return { ok: false, error: `Unsupported join door "${door}".` };
  }
  const territoryName = lookupTerritoryName(room);
  if (territoryName === null) {
    return {
      ok: false,
      error: `That QING (${shortWallet(room)}) is not in this client's territory registry.`,
    };
  }
  let place: ActiveLocationKind = "territory";
  if (door === "room") {
    place = "hall";
  } else if (door === "arcade") {
    place = room === SUNFLOWER_QING ? "pub" : "arcade";
  }
  return {
    ok: true,
    address: room,
    place,
    door,
    whereLabel: formatJoinWhere(territoryName, door, room),
  };
}

/** Seconds left on a pending invite (`0` once expired or settled). */
export function inviteSecondsLeft(inv: Pick<CleanInvite, "state" | "expires">, nowUnixS: number): number {
  if (inv.state !== "pending") return 0;
  return Math.max(0, Math.floor(inv.expires - nowUnixS));
}

/** Game title label matching `InviteBook.title_of`. */
export function inviteGameTitle(game: string): string {
  if (game === JOIN_GAME) return "Join me";
  if (game === "pool") return "Pool · 8-Ball";
  if (game === "cards") return "Twenty-One";
  return game;
}
