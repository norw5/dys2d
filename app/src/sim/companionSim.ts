/**
 * Projection-Agnostic Guest Sidekick Companion Controller & Second-Socket Manager
 * (`AGENTS.md` §3.4, §3.5, §3.6, §3.9).
 *
 * Operates strictly in Godot world metres `(x, y, z)` and Dysnomia wire yaw
 * (`Math.atan2(dx, dz)`). Zero PixiJS or DOM dependencies — 100% testable in Vitest.
 *
 * Key invariants:
 *  1. **Max 2 WebSocket connections (§3.6):** Manages at most ONE secondary
 *     `NetClient` (total 2 sockets alongside the player's `NetClient` vs server
 *     `max_per_ip = 8`). Connects on `summon()` (when online), cleanly disconnects
 *     on `dismiss()` or `destroy()`. Binary frames only, ≤ 10 Hz moving / 1 Hz idle.
 *  2. **Self-echo deduplication:** Exposes `getSelfEchoPeerId(playerRoomKey)` so
 *     the player's `PeerRegistry` ignores the Companion's own echoed peer ID when
 *     both share a server room (zero duplicate twin sprites!), while 3D Godot and
 *     other 2D web players still see BOTH avatars side-by-side!
 *  3. **Exact ground & terrace elevation (§3.5):** Transmits exact
 *     `territoryGroundHeightAt(x, z)` outdoors and `0.0` in all 4 interiors.
 *  4. **Zero-token 60 fps reflexes:** `follow` mode tracks the player at ~2.4 m
 *     stand-off around obstacles and automatically follows through territory warps,
 *     border crossings, and interior doorways without consuming any LLM tokens.
 */

import {
  DEFAULT_SERVER_URL,
  NetClient,
  type NetClientOptions,
  type NetStatus,
  type PlayerProfile,
  type RemotePeer,
  type SignerFn,
} from "@/net/client";
import {
  CHAT_MAX_CHARS,
  cleanText,
  cleanWallet,
  shortWallet,
  wireYawFromVelocity,
  type WireState,
} from "@/net/proto";
import {
  AutoAuthGuard,
  clearAuthToken,
  loadSavedAuthToken,
  saveAuthToken,
  type StorageLike,
} from "@/net/walletSignIn";
import type { AvatarAppearance, AvatarPose } from "@/render/spriteFactory";
import {
  isAccessoryKind,
  isBodyKind,
  isHeadKind,
  isOutfitKind,
  type AccessoryKind,
} from "@/world/avatars";
import { PLAYER_CAPSULE_RADIUS, type Vec2XZ } from "@/world/collision";
import { ARRIVAL_WIRE_YAW } from "@/world/coreLayout";
import {
  FLAT_INTERIOR_GROUND,
  SUNNY_PUB_ROOM_KEY,
  VOID_CONTRACT_ADDRESS,
  VOID_ROOM_KEY,
  arcadeRoomKey,
  hallRoomKey,
  type PlaceKind,
} from "@/world/interiors";
import { ILLINOIS_QING, SUNFLOWER_QING } from "@/world/registry";
import { LocalPlayerSim, type GroundHeightQuery } from "./localPlayer";
import {
  SPEECH_BUBBLE_FADE_MS,
  SPEECH_BUBBLE_MAX_STACK,
  type ActiveSpeechBubble,
} from "./peerRegistry";
import {
  SteeringController,
  findNearestWalkableSpot,
  type SteeringNavContext,
  type SteeringOutcome,
} from "./steering";

export type CompanionBehaviorMode = "follow" | "stay" | "wander" | "scout";
export type CompanionPlace = "territory" | PlaceKind;

export interface CompanionLocation {
  readonly qingAddress: string;
  readonly qingName: string;
  readonly place: CompanionPlace;
  readonly roomKey: string;
}

export interface CompanionFrameContext {
  readonly playerX: number;
  readonly playerY: number;
  readonly playerZ: number;
  readonly playerWireYaw: number;
  readonly playerQingAddress: string;
  readonly playerQingName: string;
  readonly playerPlace: CompanionPlace;
  readonly playerRoomKey: string;
  readonly nav: SteeringNavContext;
  readonly ground: GroundHeightQuery;
}

export interface CompanionSnapshot {
  readonly summoned: boolean;
  readonly name: string;
  readonly appearance: AvatarAppearance;
  readonly behaviorMode: CompanionBehaviorMode;
  readonly location: CompanionLocation;
  readonly sameRoomAsPlayer: boolean;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly groundY: number;
  readonly wireYaw: number;
  readonly speed: number;
  readonly onFloor: boolean;
  readonly dancing: boolean;
  readonly pose: AvatarPose;
  readonly animFrame: number;
  readonly flags: number;
  readonly anim: number;
  readonly goalLabel: string;
  readonly steeringWaypoints: readonly Vec2XZ[];
  readonly netStatus: NetStatus;
  readonly myPeerId: number;
  readonly peerCountInRoom: number;
  readonly bubbles: readonly ActiveSpeechBubble[];
  /** Bound `vault:companion` wallet address (lowercase 0x...) or "" in Guest Sidekick mode. */
  readonly walletAddress: string;
  /** Verified server-authenticated `C_AUTH` wallet on WS #2 (or "" when guest/offline). */
  readonly signedInWallet: string;
  /** True while an EIP-191 `personal_sign` C_AUTH handshake is in flight. */
  readonly signing: boolean;
  /** Last server sign-in error message, or "". */
  readonly authError: string;
  /** Clean nameplate label (chain-verified LAU username when available, else nickname / short wallet). */
  readonly displayTag: string;
}

export interface CompanionProfileStorage {
  readonly name: string;
  readonly appearance: AvatarAppearance;
}

export const COMPANION_PROFILE_STORAGE_KEY = "dys2d.companion.profile.v1";
export const COMPANION_FOLLOW_STANDOFF_M = 2.4;
export const COMPANION_BUBBLE_TTL_MS = 7_500;
const SYNTHETIC_PLAYER_PEER_ID = -999;

export const DEFAULT_COMPANION_NAME = "Kitsune";
export const DEFAULT_COMPANION_APPEARANCE: AvatarAppearance = {
  body: "male",
  outfit: "flightsuit",
  outfitSeed: 3,
  head: "fox",
  accessories: ["halo"],
};

export function roomKeyForPlace(qingAddress: string, place: CompanionPlace): string {
  const norm = qingAddress.trim().toLowerCase();
  if (place === "pub") return SUNNY_PUB_ROOM_KEY;
  if (place === "void") return VOID_ROOM_KEY;
  if (place === "hall") return hallRoomKey(norm);
  if (place === "arcade") return arcadeRoomKey(norm);
  return norm;
}

export function loadStoredCompanionProfile(): CompanionProfileStorage {
  const fallback: CompanionProfileStorage = {
    name: DEFAULT_COMPANION_NAME,
    appearance: {
      ...DEFAULT_COMPANION_APPEARANCE,
      accessories: [...DEFAULT_COMPANION_APPEARANCE.accessories],
    },
  };
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(COMPANION_PROFILE_STORAGE_KEY);
    if (!raw) return fallback;
    const j = JSON.parse(raw) as Partial<{
      name: unknown;
      appearance: Partial<AvatarAppearance>;
    }>;
    const name =
      typeof j.name === "string" && j.name.trim().length > 0
        ? cleanText(j.name.trim(), 20) || DEFAULT_COMPANION_NAME
        : DEFAULT_COMPANION_NAME;
    const app = j.appearance;
    if (!app || typeof app !== "object") {
      return { name, appearance: fallback.appearance };
    }
    const accList: AccessoryKind[] = [];
    if (Array.isArray(app.accessories)) {
      for (const a of app.accessories) {
        if (typeof a === "string" && isAccessoryKind(a) && !accList.includes(a)) {
          accList.push(a);
        }
      }
    }
    return {
      name,
      appearance: {
        body: typeof app.body === "string" && isBodyKind(app.body) ? app.body : fallback.appearance.body,
        outfit:
          typeof app.outfit === "string" && isOutfitKind(app.outfit)
            ? app.outfit
            : fallback.appearance.outfit,
        outfitSeed:
          typeof app.outfitSeed === "number" && Number.isFinite(app.outfitSeed)
            ? Math.max(0, Math.min(255, Math.trunc(app.outfitSeed)))
            : fallback.appearance.outfitSeed,
        head: typeof app.head === "string" && isHeadKind(app.head) ? app.head : fallback.appearance.head,
        accessories: accList,
      },
    };
  } catch {
    return fallback;
  }
}

export function saveStoredCompanionProfile(profile: CompanionProfileStorage): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(COMPANION_PROFILE_STORAGE_KEY, JSON.stringify(profile));
  } catch {
    /* ignore */
  }
}

interface StoredSidekickBubble {
  readonly id: number;
  readonly text: string;
  readonly expiresAtMs: number;
}

export interface CompanionControllerOptions {
  readonly clientOptions?: NetClientOptions;
  readonly initialName?: string;
  readonly initialAppearance?: AvatarAppearance;
  readonly nowMs?: () => number;
  /** Optional custom storage for host+wallet-scoped 24 h `C_AUTH` session tokens (defaults to localStorage). */
  readonly authStorage?: StorageLike | null;
  /** Automatically initiate WS #2 `C_AUTH` sign-in when summoned & wallet unlocked (default `true`). */
  readonly autoSignIn?: boolean;
}

/**
 * Owns the Companion's physical simulation (`LocalPlayerSim` + `SteeringController`),
 * customizable appearance, local-only sidekick bubbles, dedicated Mode-B `C_AUTH`
 * verified public presence (`vault:companion`), and secondary `NetClient` WebSocket.
 */
export class CompanionController {
  readonly sim = new LocalPlayerSim();
  readonly steering = new SteeringController();
  readonly client: NetClient;

  private summoned = false;
  private onlineEnabled = false;
  private serverUrl = DEFAULT_SERVER_URL;
  private behaviorMode: CompanionBehaviorMode = "follow";
  private followStandOffM = COMPANION_FOLLOW_STANDOFF_M;
  private wanderRadiusM = 8.0;
  private name: string;
  private verifiedDisplayName = "";
  private appearance: AvatarAppearance;
  private walletAddress = "";
  private walletSignerFn: SignerFn | null = null;
  private signedInWallet = "";
  private signing = false;
  private pendingSignIn = false;
  private authRetryCount = 0;
  private signingTimeout: ReturnType<typeof setTimeout> | null = null;
  private authError = "";
  private activeSignInPromise: Promise<void> | null = null;
  private readonly autoSignIn: boolean;
  private readonly autoAuthGuard = new AutoAuthGuard();
  private readonly authStorage: StorageLike | null | undefined;
  private location: CompanionLocation = {
    qingAddress: ILLINOIS_QING,
    qingName: "Illinois Coin QING",
    place: "territory",
    roomKey: ILLINOIS_QING,
  };
  private jumpQueued = false;
  private walkOverrideActive = false;
  private lastSnap: CompanionSnapshot;
  private readonly bubbles: StoredSidekickBubble[] = [];
  private nextBubbleId = 1;
  private readonly clockMs: () => number;
  private readonly listeners = new Set<() => void>();
  private readonly clientUnsubs: Array<() => void> = [];

  constructor(options: CompanionControllerOptions = {}) {
    this.clockMs = options.nowMs ?? (() => performance.now());
    this.authStorage = options.authStorage;
    this.autoSignIn = options.autoSignIn ?? true;
    this.name = options.initialName ?? DEFAULT_COMPANION_NAME;
    this.appearance = options.initialAppearance
      ? {
          ...options.initialAppearance,
          accessories: [...options.initialAppearance.accessories],
        }
      : {
          ...DEFAULT_COMPANION_APPEARANCE,
          accessories: [...DEFAULT_COMPANION_APPEARANCE.accessories],
        };

    this.client = new NetClient({
      autoReconnect: true,
      ...(options.clientOptions ?? {}),
    });

    this.attachClientListeners();

    this.lastSnap = this.buildSnapshot(true, this.clockMs(), 0, "idle", 0);
  }

  private clearSigningTimeout(): void {
    if (this.signingTimeout !== null) {
      clearTimeout(this.signingTimeout);
      this.signingTimeout = null;
    }
  }

  private armSigningTimeout(): void {
    this.clearSigningTimeout();
    this.signingTimeout = setTimeout(() => {
      this.signingTimeout = null;
      if (this.signing && this.signedInWallet === "") {
        this.signing = false;
        this.pendingSignIn = false;
        this.authRetryCount = 0;
        this.authError = "Sign-in timed out waiting for server reply — click Sign In again.";
        this.refreshStaticSnapshot();
        this.notify();
      }
    }, 12_000);
  }

  /**
   * Idempotently binds `NetClient` lifecycle & auth handlers. Calling this on
   * `subscribe()` / `summon()` / `signInServer()` guarantees React 19
   * `<StrictMode>` unmount+remount cycles in `vite dev` can never leave the
   * controller deaf to `S_AUTH` / `S_WELCOME` replies.
   */
  private attachClientListeners(): void {
    if (this.clientUnsubs.length > 0) return;
    this.clientUnsubs.push(
      this.client.on("status", (nextStatus) => {
        if (nextStatus === "offline") {
          this.signedInWallet = "";
          if (!this.pendingSignIn) {
            this.signing = false;
            this.clearSigningTimeout();
          }
        }
        this.refreshStaticSnapshot();
        this.notify();
      }),
      this.client.on("welcome", () => {
        if (
          this.pendingSignIn &&
          this.summoned &&
          this.walletAddress !== "" &&
          this.walletSignerFn &&
          this.signedInWallet === ""
        ) {
          this.pendingSignIn = false;
          this.refreshStaticSnapshot();
          this.notify();
          void this.signInServer();
          return;
        }
        if (this.tryAutoSignInOnCurrentSocket()) {
          return;
        }
        this.refreshStaticSnapshot();
        this.notify();
      }),
      this.client.on("roomJoined", () => {
        this.refreshStaticSnapshot();
        this.notify();
      }),
      this.client.on("peerJoined", () => {
        this.refreshStaticSnapshot();
        this.notify();
      }),
      this.client.on("peerLeft", () => {
        this.refreshStaticSnapshot();
        this.notify();
      }),
      this.client.on("auth", ({ wallet, token }) => {
        const cleanW = cleanWallet(wallet);
        this.signedInWallet = cleanW;
        this.autoAuthGuard.markSignedIn(cleanW);
        this.signing = false;
        this.pendingSignIn = false;
        this.authRetryCount = 0;
        this.clearSigningTimeout();
        this.authError = "";
        if (token !== "" && cleanW !== "") {
          saveAuthToken(
            this.client.url || this.serverUrl,
            cleanW,
            token,
            this.authStorage !== undefined ? { storage: this.authStorage } : {},
          );
        }
        if (this.client.isOnline()) {
          this.client.setProfile(this.buildNetProfile());
        }
        this.refreshStaticSnapshot();
        this.notify();
      }),
      this.client.on("authFailed", (reason) => {
        const lower = reason.toLowerCase();
        if (this.walletAddress !== "") {
          clearAuthToken(
            this.client.url || this.serverUrl,
            this.walletAddress,
            this.authStorage,
          );
        }
        // Automatically retry ONCE when a stale nonce (LOGIN_TTL_S = 600s) or
        // expired cached 24 h session token was rejected and server sent a fresh nonce.
        if (
          this.authRetryCount < 1 &&
          this.client.isOnline() &&
          this.walletAddress !== "" &&
          this.walletSignerFn &&
          (lower.includes("expired") || lower.includes("token"))
        ) {
          this.authRetryCount += 1;
          this.signing = true;
          this.authError = "";
          this.armSigningTimeout();
          this.refreshStaticSnapshot();
          this.notify();
          void this.client.signIn().then((sent) => {
            if (!sent && this.signedInWallet === "") {
              this.signing = false;
              this.clearSigningTimeout();
              this.refreshStaticSnapshot();
              this.notify();
            }
          });
          return;
        }
        this.signing = false;
        this.pendingSignIn = false;
        this.authRetryCount = 0;
        this.clearSigningTimeout();
        this.authError = `Sign-in refused: ${reason}`;
        this.refreshStaticSnapshot();
        this.notify();
      }),
    );
  }

  private refreshStaticSnapshot(): void {
    this.lastSnap = this.buildSnapshot(
      this.lastSnap.sameRoomAsPlayer,
      this.clockMs(),
      this.lastSnap.speed,
      this.lastSnap.pose,
      this.lastSnap.animFrame,
      this.lastSnap.flags,
      this.lastSnap.anim,
    );
  }

  subscribe(listener: () => void): () => void {
    this.attachClientListeners();
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const fn of this.listeners) {
      fn();
    }
  }

  isSummoned(): boolean {
    return this.summoned;
  }

  getBehaviorMode(): CompanionBehaviorMode {
    return this.behaviorMode;
  }

  getLocation(): CompanionLocation {
    return this.location;
  }

  getName(): string {
    return this.name;
  }

  getDisplayTag(): string {
    if (this.verifiedDisplayName !== "") {
      return this.verifiedDisplayName;
    }
    if (this.signedInWallet !== "") {
      return `${this.name} · ${shortWallet(this.signedInWallet)}`;
    }
    return this.name;
  }

  getWalletAddress(): string {
    return this.walletAddress;
  }

  getSignedInWallet(): string {
    return this.signedInWallet;
  }

  getAppearance(): AvatarAppearance {
    return this.appearance;
  }

  getSnapshot(): CompanionSnapshot {
    return this.lastSnap;
  }

  /**
   * Binds or clears the Companion's dedicated `vault:companion` wallet signer
   * (`personal_sign`) on its secondary `NetClient` (`WS #2`) and restores any
   * host+wallet-scoped 24 h `C_AUTH` session token independently of the player.
   */
  setWalletSigner(walletAddress: string, signMessage: SignerFn | null): void {
    const cleanW = cleanWallet(walletAddress);
    const prevWallet = this.walletAddress;
    this.walletAddress = cleanW;
    this.walletSignerFn = signMessage;
    this.authError = "";

    if (cleanW === "" || !signMessage) {
      if (prevWallet !== "") {
        this.autoAuthGuard.resetForWallet(prevWallet);
      }
      this.verifiedDisplayName = "";
      this.client.setSigner("", null);
      if (this.signedInWallet !== "") {
        this.signedInWallet = "";
        this.signing = false;
        if (this.summoned && this.onlineEnabled) {
          const url = this.client.url || this.serverUrl || DEFAULT_SERVER_URL;
          this.client.disconnect();
          this.client.join(this.location.roomKey, this.buildNetProfile());
          this.client.connect(url);
        }
      }
      this.refreshStaticSnapshot();
      this.notify();
      return;
    }

    if (prevWallet !== "" && prevWallet !== cleanW) {
      this.autoAuthGuard.resetForWallet(prevWallet);
      this.verifiedDisplayName = "";
      if (this.signedInWallet !== "" && this.signedInWallet !== cleanW) {
        this.signedInWallet = "";
        if (this.summoned && this.onlineEnabled) {
          this.client.disconnect();
        }
      }
    }

    this.client.setSigner(cleanW, signMessage);
    const targetUrl = this.client.url || this.serverUrl || DEFAULT_SERVER_URL;
    if (this.autoAuthGuard.canRestoreSavedToken(cleanW)) {
      const savedTok = loadSavedAuthToken(
        targetUrl,
        cleanW,
        this.authStorage !== undefined ? { storage: this.authStorage } : {},
      );
      if (savedTok !== "") {
        this.client.useToken(targetUrl, savedTok);
      }
    }
    if (this.summoned && this.onlineEnabled && this.client.status === "offline") {
      this.client.join(this.location.roomKey, this.buildNetProfile());
      this.client.connect(targetUrl);
    } else if (this.tryAutoSignInOnCurrentSocket()) {
      return;
    }
    this.refreshStaticSnapshot();
    this.notify();
  }

  /**
   * Automatically triggers WS #2 `C_AUTH` sign-in when Companion is summoned,
   * online, and `vault:companion` is unlocked — respecting saved 24 h tokens
   * and explicit Sign Out.
   */
  private tryAutoSignInOnCurrentSocket(): boolean {
    if (
      !this.autoSignIn ||
      !this.summoned ||
      !this.onlineEnabled ||
      this.walletAddress === "" ||
      !this.walletSignerFn
    ) {
      return false;
    }
    const targetUrl = this.client.url || this.serverUrl || DEFAULT_SERVER_URL;
    if (
      !this.autoAuthGuard.shouldAutoSignIn({
        serverUrl: targetUrl,
        walletAddress: this.walletAddress,
        isOnline: this.client.isOnline(),
        signedInWallet: this.signedInWallet || this.client.wallet,
        isSigning: this.signing || this.client.isSigning(),
        isTokenPending: this.client.isTokenPending(),
      })
    ) {
      return false;
    }
    this.autoAuthGuard.markAutoSignInStarted(targetUrl, this.walletAddress);
    void this.signInServer();
    return true;
  }

  /**
   * Updates the Companion's chain-verified LAU username (and optionally its
   * deterministic `AvatarHeads`/`Outfits` appearance) and pushes `C_PROFILE`.
   */
  setVerifiedIdentity(opts: {
    readonly displayName: string;
    readonly appearance?: AvatarAppearance | undefined;
  }): void {
    const clean = cleanText(opts.displayName.trim(), 28);
    let changed = false;
    if (clean !== this.verifiedDisplayName) {
      this.verifiedDisplayName = clean;
      changed = true;
    }
    if (opts.appearance) {
      this.appearance = {
        ...opts.appearance,
        accessories: [...opts.appearance.accessories],
      };
      changed = true;
    }
    if (!changed) return;
    if (this.summoned && this.client.isOnline()) {
      this.client.setProfile(this.buildNetProfile());
    }
    this.refreshStaticSnapshot();
    this.notify();
  }

  /**
   * Signs the Companion's secondary `NetClient` (`WS #2`) into the game server
   * via locally-constructed EIP-191 `personal_sign` (`C_AUTH`, AGENTS.md §3.3).
   */
  async signInServer(): Promise<void> {
    this.attachClientListeners();
    if (this.activeSignInPromise !== null) {
      return this.activeSignInPromise;
    }
    if (!this.summoned) {
      this.authError = "Summon the Companion before signing into the game server.";
      this.refreshStaticSnapshot();
      this.notify();
      return;
    }
    if (this.walletAddress === "" || !this.walletSignerFn) {
      this.authError = "Unlock vault:companion first to sign in.";
      this.refreshStaticSnapshot();
      this.notify();
      return;
    }
    if (this.signedInWallet === this.walletAddress) {
      return;
    }

    this.autoAuthGuard.markManualSignIn(this.walletAddress);
    this.client.setSigner(this.walletAddress, this.walletSignerFn);

    // If WS #2 was just summoned and is still connecting, queue sign-in to fire
    // automatically the instant `S_WELCOME` completes instead of failing immediately.
    if (!this.client.isOnline()) {
      this.pendingSignIn = true;
      this.signing = true;
      this.authError = "";
      this.armSigningTimeout();
      if (this.client.status === "offline") {
        this.onlineEnabled = true;
        this.client.setAutoReconnect(true);
        this.client.join(this.location.roomKey, this.buildNetProfile());
        this.client.connect(this.serverUrl || DEFAULT_SERVER_URL);
      }
      this.refreshStaticSnapshot();
      this.notify();
      return;
    }

    this.pendingSignIn = false;
    this.authRetryCount = 0;
    this.authError = "";
    this.signing = true;
    this.armSigningTimeout();
    this.refreshStaticSnapshot();
    this.notify();

    const p = (async () => {
      const sent = await this.client.signIn();
      if (!sent && this.signedInWallet === "" && !this.client.isSigning()) {
        this.signing = false;
        this.clearSigningTimeout();
        this.refreshStaticSnapshot();
        this.notify();
      }
    })();
    this.activeSignInPromise = p;
    try {
      await p;
    } finally {
      if (this.activeSignInPromise === p) {
        this.activeSignInPromise = null;
      }
    }
  }

  /**
   * Signs the Companion's secondary socket out (clearing ONLY the Companion's
   * host+wallet-scoped session token, never touching the player's token!) and
   * reconnects cleanly as a Guest if online & summoned.
   */
  signOutServer(): void {
    const targetUrl = this.client.url || this.serverUrl || DEFAULT_SERVER_URL;
    if (this.walletAddress !== "") {
      this.autoAuthGuard.markExplicitSignOut(this.walletAddress);
      clearAuthToken(targetUrl, this.walletAddress, this.authStorage);
    }
    if (this.signedInWallet !== "" && this.signedInWallet !== this.walletAddress) {
      this.autoAuthGuard.markExplicitSignOut(this.signedInWallet);
      clearAuthToken(targetUrl, this.signedInWallet, this.authStorage);
    }
    this.signedInWallet = "";
    this.signing = false;
    this.pendingSignIn = false;
    this.authRetryCount = 0;
    this.clearSigningTimeout();
    this.authError = "";
    this.client.useToken(targetUrl, "");

    if (this.summoned && this.onlineEnabled) {
      this.client.disconnect();
      if (this.walletAddress !== "" && this.walletSignerFn) {
        this.client.setSigner(this.walletAddress, this.walletSignerFn);
      }
      this.client.join(this.location.roomKey, this.buildNetProfile());
      this.client.connect(targetUrl);
    }
    this.refreshStaticSnapshot();
    this.notify();
  }

  /**
   * Transmits a verified public `C_CHAT` Say line over the Companion's own
   * secondary WebSocket (`WS #2`) AND floats a local diegetic bubble so both
   * 3D Godot peers and the local 2D player see it cleanly with zero duplicate echo.
   */
  sendPublicSay(
    rawText: string,
  ): { readonly ok: true; readonly text: string } | { readonly ok: false; readonly reason: string } {
    const text = cleanText(rawText, CHAT_MAX_CHARS);
    if (text === "") {
      return { ok: false, reason: "Message cannot be empty." };
    }
    if (!this.summoned) {
      return { ok: false, reason: "Companion is dismissed." };
    }
    if (!this.client.isOnline()) {
      return { ok: false, reason: "Companion WebSocket (#2) is offline." };
    }
    if (this.client.wallet === "" || this.signedInWallet === "") {
      return {
        ok: false,
        reason: "Companion must be signed into the game server (C_AUTH) to speak in public Say chat.",
      };
    }
    const sent = this.client.sendChat(text);
    if (!sent) {
      return { ok: false, reason: "Failed to transmit C_CHAT packet on Companion socket." };
    }
    this.pushBubble(text, COMPANION_BUBBLE_TTL_MS);
    this.refreshStaticSnapshot();
    this.notify();
    return { ok: true, text };
  }

  /**
   * Returns the Companion's own server-assigned peer ID when it is connected to
   * the SAME room as the player so `PeerRegistry` can suppress self-echo duplication.
   */
  getSelfEchoPeerId(playerRoomKey: string): number | null {
    if (!this.summoned) return null;
    if (this.client.myId < 0) return null;
    if (this.location.roomKey !== playerRoomKey) return null;
    return this.client.myId;
  }

  /** Lists live remote peers seen by the Companion in its OWN current room (excluding the player if passed). */
  getPeersInCompanionRoom(excludePeerId?: number): readonly RemotePeer[] {
    const out: RemotePeer[] = [];
    for (const peer of this.client.peers.values()) {
      if (excludePeerId !== undefined && peer.id === excludePeerId) continue;
      out.push(peer);
    }
    return out;
  }

  private buildNetProfile(): PlayerProfile {
    return {
      name: this.verifiedDisplayName !== "" ? this.verifiedDisplayName : this.name,
      head: this.appearance.head,
      acc: [...this.appearance.accessories],
      body: this.appearance.body,
    };
  }

  /**
   * Synchronizes online preference & server URL with the main client.
   * Companion ONLY opens its secondary WebSocket when BOTH `summoned` and `onlineEnabled`.
   */
  setOnlineConfig(onlineEnabled: boolean, serverUrl: string = DEFAULT_SERVER_URL): void {
    const cleanUrl = serverUrl.trim() || DEFAULT_SERVER_URL;
    const urlChanged = cleanUrl !== this.serverUrl;
    this.onlineEnabled = onlineEnabled;
    this.serverUrl = cleanUrl;

    if (!this.summoned) return;

    if (!onlineEnabled) {
      this.client.setAutoReconnect(false);
      this.client.disconnect();
      this.refreshStaticSnapshot();
      this.notify();
      return;
    }

    this.client.setAutoReconnect(true);
    if (urlChanged || this.client.status === "offline") {
      if (this.walletAddress !== "" && this.autoAuthGuard.canRestoreSavedToken(this.walletAddress)) {
        const savedTok = loadSavedAuthToken(
          this.serverUrl,
          this.walletAddress,
          this.authStorage !== undefined ? { storage: this.authStorage } : {},
        );
        if (savedTok !== "") {
          this.client.useToken(this.serverUrl, savedTok);
        }
      }
      this.client.join(this.location.roomKey, this.buildNetProfile());
      this.client.connect(this.serverUrl);
      this.refreshStaticSnapshot();
      this.notify();
    }
  }

  /**
   * Summons the Companion beside the player in the current territory or interior,
   * optionally connecting its dedicated second `NetClient` WebSocket (and restoring
   * its saved 24 h `C_AUTH` token BEFORE `C_JOIN` if `vault:companion` is unlocked).
   */
  summon(
    ctx: CompanionFrameContext,
    opts?: { readonly onlineEnabled?: boolean; readonly serverUrl?: string },
  ): void {
    if (opts?.onlineEnabled !== undefined) this.onlineEnabled = opts.onlineEnabled;
    if (opts?.serverUrl !== undefined) {
      this.serverUrl = opts.serverUrl.trim() || DEFAULT_SERVER_URL;
    }

    this.summoned = true;
    this.attachClientListeners();
    this.behaviorMode = "follow";
    this.walkOverrideActive = false;
    this.placeBesidePlayer(ctx);

    if (this.onlineEnabled) {
      this.client.setAutoReconnect(true);
      if (this.walletAddress !== "" && this.walletSignerFn) {
        this.client.setSigner(this.walletAddress, this.walletSignerFn);
        if (this.autoAuthGuard.canRestoreSavedToken(this.walletAddress)) {
          const savedTok = loadSavedAuthToken(
            this.serverUrl,
            this.walletAddress,
            this.authStorage !== undefined ? { storage: this.authStorage } : {},
          );
          if (savedTok !== "") {
            this.client.useToken(this.serverUrl, savedTok);
          }
        }
      }
      this.client.join(this.location.roomKey, this.buildNetProfile());
      if (this.client.status === "offline") {
        this.client.connect(this.serverUrl);
      } else {
        this.tryAutoSignInOnCurrentSocket();
      }
      this.client.sendState(
        { x: this.sim.x, y: this.sim.y, z: this.sim.z },
        this.sim.wireYaw,
        this.sim.toWireState().flags,
        this.sim.toWireState().anim,
        true,
      );
    }

    this.pushBubble(`Ready beside you!`, 5_500);
    this.lastSnap = this.buildSnapshot(true, this.clockMs(), 0, "idle", 0);
    this.notify();
  }

  /**
   * Dismisses the Companion and cleanly disconnects its secondary WebSocket.
   */
  dismiss(): void {
    if (!this.summoned) return;
    this.summoned = false;
    this.pendingSignIn = false;
    this.signing = false;
    this.authRetryCount = 0;
    this.clearSigningTimeout();
    this.walkOverrideActive = false;
    this.steering.cancel("Companion dismissed", { x: this.sim.x, z: this.sim.z });
    this.bubbles.length = 0;
    this.client.setAutoReconnect(false);
    this.client.disconnect();
    this.lastSnap = this.buildSnapshot(false, this.clockMs(), 0, "idle", 0);
    this.notify();
  }

  setName(rawName: string): void {
    const clean = cleanText(rawName.trim(), 20) || DEFAULT_COMPANION_NAME;
    this.name = clean;
    if (this.summoned && this.client.isOnline()) {
      this.client.setProfile(this.buildNetProfile());
    }
    this.refreshStaticSnapshot();
    this.notify();
  }

  setAppearance(next: AvatarAppearance): void {
    this.appearance = {
      ...next,
      accessories: [...next.accessories],
    };
    if (this.summoned && this.client.isOnline()) {
      this.client.setProfile(this.buildNetProfile());
    }
    this.refreshStaticSnapshot();
    this.notify();
  }

  /**
   * Shows a private, local-only diegetic sidekick thought/speech bubble above the
   * Companion sprite — zero public room chat spam (`AGENTS.md` §3.6).
   */
  pushBubble(rawText: string, ttlMs: number = COMPANION_BUBBLE_TTL_MS): boolean {
    const text = cleanText(rawText, 160);
    if (!text) return false;
    const now = this.clockMs();
    this.bubbles.push({
      id: this.nextBubbleId++,
      text,
      expiresAtMs: now + Math.max(1_500, ttlMs),
    });
    while (this.bubbles.length > SPEECH_BUBBLE_MAX_STACK) {
      this.bubbles.shift();
    }
    return true;
  }

  setBehaviorMode(
    mode: CompanionBehaviorMode,
    ctx?: CompanionFrameContext,
    opts?: { readonly standOffMetres?: number; readonly wanderRadius?: number },
  ): void {
    this.behaviorMode = mode;
    this.walkOverrideActive = false;
    if (opts?.standOffMetres !== undefined) {
      this.followStandOffM = Math.max(1.4, Math.min(8.0, opts.standOffMetres));
    }
    if (opts?.wanderRadius !== undefined) {
      this.wanderRadiusM = Math.max(2.5, Math.min(28.0, opts.wanderRadius));
    }

    if (!this.summoned) {
      this.notify();
      return;
    }

    if (mode === "stay") {
      this.steering.cancel("Holding position", { x: this.sim.x, z: this.sim.z });
      this.sim.clearMoveTarget();
    } else if (mode === "follow") {
      if (ctx) {
        if (this.location.roomKey !== ctx.playerRoomKey) {
          this.placeBesidePlayer(ctx);
        } else {
          this.ensureFollowSteering(ctx.nav);
        }
      }
    } else if (mode === "wander") {
      if (ctx && this.location.roomKey === ctx.playerRoomKey) {
        const radius = ctx.nav.isInterior ? Math.min(this.wanderRadiusM, 4.5) : this.wanderRadiusM;
        this.steering.wander(
          { x: this.sim.x, z: this.sim.z },
          this.sim.x,
          this.sim.z,
          radius,
          ctx.nav,
          "Wandering nearby",
        );
      } else {
        this.steering.cancel("Wandering remotely", { x: this.sim.x, z: this.sim.z });
      }
    }
    // "scout" preserves its remote room or awaits scoutRoom()
    this.notify();
  }

  /** Immediately recalls the Companion to the player's room in `follow` mode. */
  comeHere(ctx: CompanionFrameContext): void {
    if (!this.summoned) {
      this.summon(ctx);
      return;
    }
    this.behaviorMode = "follow";
    this.walkOverrideActive = false;
    this.placeBesidePlayer(ctx);
    this.pushBubble("Right back with you!", 4_500);
    this.notify();
  }

  /**
   * Moves the Companion independently to another QING territory or interior room
   * without touching the player's position or room!
   */
  scoutRoom(params: {
    readonly qingAddress: string;
    readonly qingName: string;
    readonly place: CompanionPlace;
    readonly spawnX?: number;
    readonly spawnZ?: number;
    readonly groundY?: number;
  }): CompanionLocation {
    const normAddr =
      params.place === "pub"
        ? SUNFLOWER_QING
        : params.place === "void"
          ? VOID_CONTRACT_ADDRESS
          : params.qingAddress.trim().toLowerCase();
    const roomKey = roomKeyForPlace(normAddr, params.place);
    const prevKey = this.location.roomKey;

    this.behaviorMode = "scout";
    this.walkOverrideActive = false;
    this.steering.cancel("Scouting remote room", { x: this.sim.x, z: this.sim.z });
    this.sim.clearMoveTarget();

    const spawnX = params.spawnX ?? 0;
    const spawnZ = params.spawnZ ?? (params.place === "territory" ? 16 : 5.5);
    const groundY = params.place === "territory" ? (params.groundY ?? 0.0) : 0.0;

    this.sim.spawnAt(spawnX, spawnZ, { heightAt: () => groundY }, ARRIVAL_WIRE_YAW);
    this.location = {
      qingAddress: normAddr,
      qingName: params.qingName,
      place: params.place,
      roomKey,
    };

    if (this.summoned && prevKey !== roomKey) {
      this.client.join(roomKey, this.buildNetProfile());
      this.client.sendState(
        { x: this.sim.x, y: this.sim.y, z: this.sim.z },
        this.sim.wireYaw,
        this.sim.toWireState().flags,
        this.sim.toWireState().anim,
        true,
      );
    }

    this.notify();
    return this.location;
  }

  /**
   * Walks the Companion's own avatar via 60 fps A* to a target `(x, z)` inside the
   * shared room. Temporarily overrides follow/wander and switches to `stay` on
   * arrival so the Companion remains where you sent it.
   */
  async walkTo(
    target: Vec2XZ,
    ctx: CompanionFrameContext,
    opts?: {
      readonly label?: string;
      readonly arrivalRadius?: number;
      readonly signal?: AbortSignal;
    },
  ): Promise<SteeringOutcome> {
    if (!this.summoned) {
      this.summon(ctx);
    }
    if (this.location.roomKey !== ctx.playerRoomKey) {
      this.placeBesidePlayer(ctx);
    }
    this.walkOverrideActive = true;
    const outcome = await this.steering.walkTo(
      { x: this.sim.x, z: this.sim.z },
      target,
      ctx.nav,
      {
        label: opts?.label ?? `(${target.x.toFixed(1)}, ${target.z.toFixed(1)})`,
        arrivalRadius: opts?.arrivalRadius ?? 1.15,
        allowSprint: !ctx.nav.isInterior,
        ...(opts?.signal ? { signal: opts.signal } : {}),
      },
    );
    this.walkOverrideActive = false;
    if (outcome.status === "arrived") {
      this.behaviorMode = "stay";
    }
    this.notify();
    return outcome;
  }

  emote(action: "dance" | "stop_dance" | "hop"): { readonly emote: string; readonly dancing: boolean } {
    if (action === "dance") {
      if (!this.sim.dancing) this.sim.toggleDance();
      return { emote: "dance", dancing: this.sim.dancing };
    }
    if (action === "stop_dance") {
      if (this.sim.dancing) this.sim.toggleDance();
      return { emote: "stop_dance", dancing: this.sim.dancing };
    }
    this.jumpQueued = true;
    return { emote: "hop", dancing: this.sim.dancing };
  }

  /**
   * Places the Companion respectfully beside the player at a clear walkable tile,
   * joining the player's server room if changed, and snapping to exact ground `y`.
   */
  private placeBesidePlayer(ctx: CompanionFrameContext): void {
    const prevRoom = this.location.roomKey;
    const roomChanged = prevRoom !== ctx.playerRoomKey;
    this.location = {
      qingAddress: ctx.playerQingAddress,
      qingName: ctx.playerQingName,
      place: ctx.playerPlace,
      roomKey: ctx.playerRoomKey,
    };

    // Spawn ~2.2 m to the player's right-rear shoulder so we never block doorway triggers
    const sideAngle = ctx.playerWireYaw + Math.PI * 0.65;
    const rawCandidate: Vec2XZ = {
      x: ctx.playerX + Math.sin(sideAngle) * 2.2,
      z: ctx.playerZ + Math.cos(sideAngle) * 2.2,
    };
    const safeSpot =
      findNearestWalkableSpot(rawCandidate, ctx.nav, PLAYER_CAPSULE_RADIUS + 0.12, 8.0) ??
      findNearestWalkableSpot(
        { x: ctx.playerX, z: ctx.playerZ },
        ctx.nav,
        PLAYER_CAPSULE_RADIUS + 0.05,
        4.0,
      ) ?? { x: ctx.playerX, z: ctx.playerZ };

    const ground = ctx.playerPlace === "territory" ? ctx.ground : FLAT_INTERIOR_GROUND;
    const facePlayerYaw =
      Math.hypot(ctx.playerX - safeSpot.x, ctx.playerZ - safeSpot.z) > 0.1
        ? wireYawFromVelocity(ctx.playerX - safeSpot.x, ctx.playerZ - safeSpot.z)
        : ctx.playerWireYaw;

    this.sim.spawnAt(safeSpot.x, safeSpot.z, ground, facePlayerYaw);
    this.steering.cancel("Synced with player room", safeSpot);
    if (this.behaviorMode === "follow") {
      this.ensureFollowSteering(ctx.nav);
    }

    if (roomChanged && this.summoned) {
      this.client.join(ctx.playerRoomKey, this.buildNetProfile());
      this.client.sendState(
        { x: this.sim.x, y: this.sim.y, z: this.sim.z },
        this.sim.wireYaw,
        this.sim.toWireState().flags,
        this.sim.toWireState().anim,
        true,
      );
    }
  }

  private ensureFollowSteering(nav: SteeringNavContext): void {
    if (this.steering.getMode() !== "follow_peer") {
      this.steering.followPeer(
        { x: this.sim.x, z: this.sim.z },
        SYNTHETIC_PLAYER_PEER_ID,
        nav,
        {
          peerName: "Player",
          standOffMetres: this.followStandOffM,
          allowSprint: !nav.isInterior,
        },
      );
    }
  }

  /**
   * Advances the Companion 60 fps simulation, room sync, A* steering, local bubbles,
   * and throttled binary `C_STATE` heartbeat.
   */
  step(dtRaw: number, ctx: CompanionFrameContext): CompanionSnapshot {
    const dt = Math.min(0.05, Math.max(0, dtRaw));
    const nowMs = this.clockMs();

    if (!this.summoned) {
      this.lastSnap = this.buildSnapshot(false, nowMs, 0, "idle", 0);
      return this.lastSnap;
    }

    // 1. In `follow` mode, automatically follow player across warps, borders & all 4 interior doorways!
    if (
      this.behaviorMode === "follow" &&
      !this.walkOverrideActive &&
      this.location.roomKey !== ctx.playerRoomKey
    ) {
      this.placeBesidePlayer(ctx);
      this.notify();
    }

    const sameRoom = this.location.roomKey === ctx.playerRoomKey;
    const jumpPressed = this.jumpQueued;
    this.jumpQueued = false;

    if (!sameRoom) {
      // Companion is holding or scouting in a DIFFERENT room — keep exact 1 Hz C_STATE heartbeat there
      const ws: WireState = this.sim.toWireState();
      this.client.sendState(ws.pos, ws.yaw, ws.flags, ws.anim);
      this.lastSnap = this.buildSnapshot(false, nowMs, 0, this.sim.dancing ? "dance" : "idle", 0);
      return this.lastSnap;
    }

    // 2. Same room as player: maintain mode-specific 60 fps steering
    if (!this.walkOverrideActive) {
      if (this.behaviorMode === "follow") {
        // If player jumped far across a 724m territory instantaneously (e.g. site spawn), catch up gracefully
        const distToPlayer = Math.hypot(ctx.playerX - this.sim.x, ctx.playerZ - this.sim.z);
        if (distToPlayer > 75 && !ctx.nav.isInterior) {
          this.placeBesidePlayer(ctx);
        } else {
          this.ensureFollowSteering(ctx.nav);
        }
      } else if (this.behaviorMode === "wander" && this.steering.getMode() !== "wander") {
        const radius = ctx.nav.isInterior ? Math.min(this.wanderRadiusM, 4.5) : this.wanderRadiusM;
        this.steering.wander(
          { x: this.sim.x, z: this.sim.z },
          this.sim.x,
          this.sim.z,
          radius,
          ctx.nav,
          "Wandering nearby",
        );
      } else if (this.behaviorMode === "stay" && this.steering.isActive()) {
        this.steering.cancel("Staying put", { x: this.sim.x, z: this.sim.z });
      }
    }

    const steer = this.steering.step(
      dt,
      { x: this.sim.x, z: this.sim.z },
      ctx.nav,
      false, // Player WASD NEVER yields the Companion!
      (peerId) =>
        peerId === SYNTHETIC_PLAYER_PEER_ID
          ? { id: SYNTHETIC_PLAYER_PEER_ID, x: ctx.playerX, z: ctx.playerZ, displayName: "Player" }
          : null,
    );

    const ground = ctx.playerPlace === "territory" ? ctx.ground : FLAT_INTERIOR_GROUND;
    const simSnap = this.sim.step(
      dt,
      {
        moveDirX: steer.active ? steer.moveDirX : 0,
        moveDirZ: steer.active ? steer.moveDirZ : 0,
        sprint: steer.active ? steer.sprint : false,
        crouch: false,
        jumpPressed,
      },
      ground,
      ctx.nav.solids,
      ctx.nav.halfBound,
      ctx.nav.circleBoundRadius,
    );

    // Polite sidekick gaze: when stationary in `follow` mode, turn to face the player
    if (
      this.behaviorMode === "follow" &&
      !this.walkOverrideActive &&
      simSnap.speed < 0.25 &&
      !simSnap.dancing
    ) {
      const dx = ctx.playerX - this.sim.x;
      const dz = ctx.playerZ - this.sim.z;
      if (Math.hypot(dx, dz) > 0.35) {
        this.sim.wireYaw = wireYawFromVelocity(dx, dz);
      }
    }

    // 3. Transmit exact Godot (x, y, z) + wire yaw = Math.atan2(dx, dz) on Companion's own NetClient!
    this.client.sendState(
      { x: this.sim.x, y: this.sim.y, z: this.sim.z },
      this.sim.wireYaw,
      simSnap.flags,
      simSnap.anim,
    );

    this.lastSnap = this.buildSnapshot(
      true,
      nowMs,
      simSnap.speed,
      simSnap.pose,
      simSnap.animFrame,
      simSnap.flags,
      simSnap.anim,
    );
    return this.lastSnap;
  }

  private pruneBubbles(nowMs: number): ActiveSpeechBubble[] {
    let write = 0;
    const out: ActiveSpeechBubble[] = [];
    for (let i = 0; i < this.bubbles.length; i++) {
      const b = this.bubbles[i]!;
      const rem = b.expiresAtMs - nowMs;
      if (rem <= 0) continue;
      this.bubbles[write++] = b;
      const alpha = rem < SPEECH_BUBBLE_FADE_MS ? rem / SPEECH_BUBBLE_FADE_MS : 1.0;
      out.push({ id: b.id, text: b.text, alpha });
    }
    this.bubbles.length = write;
    return out;
  }

  private buildSnapshot(
    sameRoomAsPlayer: boolean,
    nowMs: number,
    speed: number,
    pose: AvatarPose,
    animFrame: number,
    flags: number = this.sim.toWireState().flags,
    anim: number = this.sim.toWireState().anim,
  ): CompanionSnapshot {
    return {
      summoned: this.summoned,
      name: this.name,
      appearance: this.appearance,
      behaviorMode: this.behaviorMode,
      location: this.location,
      sameRoomAsPlayer,
      x: this.sim.x,
      y: this.sim.y,
      z: this.sim.z,
      groundY: this.sim.groundY,
      wireYaw: this.sim.wireYaw,
      speed,
      onFloor: this.sim.onFloor,
      dancing: this.sim.dancing,
      pose,
      animFrame,
      flags,
      anim,
      goalLabel: this.steering.getGoalLabel(),
      steeringWaypoints: this.walkOverrideActive ? this.steering.getRemainingWaypoints() : [],
      netStatus: this.client.status,
      myPeerId: this.client.myId,
      peerCountInRoom: this.client.peers.size,
      bubbles: this.pruneBubbles(nowMs),
      walletAddress: this.walletAddress,
      signedInWallet: this.signedInWallet,
      signing: this.signing,
      authError: this.authError,
      displayTag: this.getDisplayTag(),
    };
  }

  destroy(): void {
    this.clearSigningTimeout();
    this.pendingSignIn = false;
    this.signing = false;
    this.dismiss();
    for (const off of this.clientUnsubs) off();
    this.clientUnsubs.length = 0;
    this.listeners.clear();
  }
}
