import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { parseUnits, type Address } from "viem";
import {
  encodeAffectionPi,
  encodeQingChat,
  encodeSu,
  encodeVoidChat,
  loadActionAbi,
} from "./core/chain/actions";
import { AFFECTION_ADDRESS, addr } from "./core/chain/addresses";
import {
  DEFAULT_SERVER_URL,
  NetClient,
  fetchGameLive,
  type CleanInvite,
  type GameLiveRoom,
  type NetStatus,
  type OnlinePlayerRow,
  type ServerInfo,
  type WelcomeInfo,
} from "./net/client";
import {
  BUMP_FEATURE,
  bumpDirFromYaw,
  detectPeerBumpContact,
} from "./net/bump";
import {
  INVITES_FEATURE,
  JOIN_GAME,
  buildJoinTarget,
  formatJoinWhere,
  inviteBlocker,
  resolveJoinDestination,
} from "./net/invites";
import {
  SpatialVoiceEngine,
  type MicMode,
  type VoiceEngineSnapshot,
} from "./audio/voiceEngine";
import {
  AmbientScoreSynth,
  type AmbientSynthSnapshot,
} from "./audio/ambientSynth";
import {
  EventGate,
  NetEvents,
  dedupeKey,
  eventColorHex,
  isEventRelevant,
} from "./net/events";
import { NetProto, cleanStake, flagOf, shortWallet } from "./net/proto";
import {
  NetMatch,
  checkWagerPaidOnChain,
  cleanMatchRecord,
  findFirstBlockAtOrAfter,
  parseMoveEntry,
  rememberAgreedStake,
  wagerDebt,
  type MatchKind,
} from "./games/netMatch";
import { NetTg, mergeTgLine, type TgLine } from "./net/telegram";
import {
  AutoAuthGuard,
  clearAuthToken,
  loadSavedAuthToken,
  saveAuthToken,
} from "./net/walletSignIn";
import { JournalBus } from "./core/chain/journal";
import { resolveRpc, writeSettingsRpc } from "./core/chain/rpc";
import {
  GateProvider,
  useCompanionGate,
  useGate,
  usePendingGateApproval,
} from "./core/chain/GateContext";
import {
  fmtAmt,
  fmtCompactWei,
  usePlayerSnapshot,
} from "./core/chain/identity";
import { makeResilientReadClient } from "./core/chain/client";
import {
  loadTerritoryLiveState,
  rankLiveBoard,
  useTerritoryLiveState,
  type TerritoryLiveState,
} from "./core/chain/territoryState";
import {
  WalletProvider,
  useCompanionWallet,
  useWallet,
} from "./core/wallet/WalletContext";
import type { WellReadoutMap } from "./render/buildings";
import { DeepField, TAU } from "./world/deepField";
import { HALF_M, SAMPLES, type JuliaHeightfield } from "./world/heightfield";
import { clearHeightfieldCache, loadTerritoryHeightfield } from "./world/heightfieldCache";
import { Outfits } from "./world/avatars";
import type { SolidShape } from "./world/collision";
import {
  LauNameResolver,
  NetNames,
  type LauNameRecord,
} from "./world/lauNames";
import {
  ILLINOIS_QING,
  RATKING_QING,
  SUNFLOWER_QING,
  formatDecimalGroup,
  loadTerritoryRegistry,
  syncNewQingsFromPulseChain,
  type TerritoryRecord,
  type TerritoryRegistry,
} from "./world/registry";
import {
  VOID_MONOLITH_XZ,
  arcadeDoorXZ,
  buildCoreLayout,
  zoneAt,
  type CoreLayout,
  type InteractZone,
} from "./world/coreLayout";
import {
  VEHICLE_META,
  createTerritoryGroundQuery,
  outerSiteZoneAt,
  solveTerritorySites,
  type OuterSiteInteractZone,
  type OuterSiteKind,
  type TerritorySites,
} from "./world/sites";
import {
  BORDER_ARRIVAL_INSET_M,
  BORDER_GATE_DIST_M,
  BORDER_SIDE_NAMES,
  borderArrival,
  borderGatePoint,
  findNeighbours,
  formatQingDisplayName,
  formatSignedBigIntShort,
  nearestBorder,
  type BorderSide,
  type NeighbourEntry,
  type TerritoryNeighbours,
} from "./world/neighbours";
import {
  buildTerritoryRoadNetwork,
  type TerritoryRoadNetwork,
} from "./world/roads";
import {
  FLAT_INTERIOR_GROUND,
  PUB_SPAWN,
  SUNNY_PUB_ROOM_KEY,
  VOID_CONTRACT_ADDRESS,
  VOID_ROOM_KEY,
  arcadeRoomKey,
  buildQingHallSpec,
  buildRaveArcadeSpec,
  buildSunnyPubSpec,
  buildVoidPlaceSpec,
  hallRoomKey,
  interiorZoneAt,
  type InteriorInteractZone,
  type InteriorSpec,
  type PlaceKind,
  type SunnyPubSpec,
} from "./world/interiors";
import {
  createInitialFeedState,
  extractEchoSpeakers,
  fetchRoomFeedHistory,
  fetchVoidFeedHistory,
  type RoomFeedState,
} from "./world/roomFeed";
import { screenDirToWorldXZ } from "./render/projection";
import { IsometricStage, type StageHoverHint } from "./render/stage";
import type { AvatarAppearance, AvatarPose } from "./render/spriteFactory";
import { deriveHudAccents } from "./render/terrainBaker";
import {
  CompanionController,
  loadStoredCompanionProfile,
  saveStoredCompanionProfile,
  type CompanionBehaviorMode,
  type CompanionFrameContext,
  type CompanionSnapshot,
} from "./sim/companionSim";
import { LocalPlayerSim, type GroundHeightQuery } from "./sim/localPlayer";
import { PeerRegistry, type SampledRemotePeer } from "./sim/peerRegistry";
import { SteeringController, type SteeringNavContext } from "./sim/steering";
import {
  AgentProvider,
  useAgentSystem,
  type AgentWorldHostBridge,
} from "./core/agent/agentStore";
import { fencePeerName } from "./core/agent/fence";
import type { PerceptionEvent } from "./core/agent/companionPerception";
import type {
  WorldContextSnapshot,
  WorldLandmarkInfo,
  WorldMotorBridge,
} from "./core/agent/tools/chainTools";
import type { CompanionBodyBridge } from "./core/agent/tools/companionTools";
import { JuliaMedallion } from "./ui/JuliaMedallion";
import {
  DiagnosticsPopover,
  type LiveFetchState,
  type TerrainLoadTelemetry,
} from "./ui/DiagnosticsPopover";
import { TerritoryWarpPopover } from "./ui/TerritoryWarpPopover";
import { ChatDock, type OnChainChatContext, type SayChatLine } from "./ui/ChatDock";
import { ActivityFeed, type FeedLineItem } from "./ui/ActivityFeed";
import { WalletChipButton, WalletPopover } from "./ui/WalletChip";
import { MinimapWidget, type MinimapPeerDot } from "./ui/MinimapWidget";
import type { FieldSyncStatus } from "./ui/FieldExplorerModal";
import type { ChainDrawerMode } from "./ui/ChainFeedDrawer";
import { TxApprovalModal } from "./ui/TxApprovalModal";
import type { ChainDrawerTab } from "./ui/TxJournalDrawer";
import type { ActionDeskMode } from "./ui/ActionDeskDrawer";
import type { CompanionDrawerControls } from "./ui/AgentDrawer";
import { AudioPopover, type AudioPeerRow } from "./ui/AudioPopover";
import { SocialPopover } from "./ui/SocialPopover";
import { InviteToastStack } from "./ui/InviteToastStack";
import {
  TouchControlsOverlay,
  type TouchControlState,
} from "./ui/TouchControlsOverlay";

// Session 13: Lazy-loaded heavy drawers & native `<dialog>` modals for minimal initial boot JS
const AvatarStudioPopover = lazy(() =>
  import("./ui/AvatarStudioPopover").then((m) => ({ default: m.AvatarStudioPopover })),
);
const TelegramTvDrawer = lazy(() =>
  import("./ui/TelegramTvDrawer").then((m) => ({ default: m.TelegramTvDrawer })),
);
const FieldExplorerModal = lazy(() =>
  import("./ui/FieldExplorerModal").then((m) => ({ default: m.FieldExplorerModal })),
);
const ChainFeedDrawer = lazy(() =>
  import("./ui/ChainFeedDrawer").then((m) => ({ default: m.ChainFeedDrawer })),
);
const TxJournalDrawer = lazy(() =>
  import("./ui/TxJournalDrawer").then((m) => ({ default: m.TxJournalDrawer })),
);
const ActionDeskDrawer = lazy(() =>
  import("./ui/ActionDeskDrawer").then((m) => ({ default: m.ActionDeskDrawer })),
);
const SwapDeskDrawer = lazy(() =>
  import("./ui/SwapDeskDrawer").then((m) => ({ default: m.SwapDeskDrawer })),
);
const OnboardingModal = lazy(() =>
  import("./ui/OnboardingModal").then((m) => ({ default: m.OnboardingModal })),
);
const AgentDrawer = lazy(() =>
  import("./ui/AgentDrawer").then((m) => ({ default: m.AgentDrawer })),
);
const PoolTableModal = lazy(() =>
  import("./ui/PoolTableModal").then((m) => ({ default: m.PoolTableModal })),
);
const Duel21Modal = lazy(() =>
  import("./ui/Duel21Modal").then((m) => ({ default: m.Duel21Modal })),
);
const ArcadeCabinetModal = lazy(() =>
  import("./ui/ArcadeCabinetModal").then((m) => ({ default: m.ArcadeCabinetModal })),
);

export { DEFAULT_SERVER_URL };

type OpenPanel =
  | "none"
  | "warp"
  | "studio"
  | "diag"
  | "controls"
  | "wallet"
  | "gate"
  | "agent"
  | "audio"
  | "social";
type ActivePlace = "territory" | PlaceKind;
type ExitReturnSpot = "arrival" | "room_door" | "arcade_door" | "void_monolith";

interface TelemetrySnapshot {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yawRad: number;
  readonly yawDeg: number;
  readonly pose: AvatarPose;
  readonly speed: number;
  readonly onFloor: boolean;
  readonly moveTarget: { readonly x: number; readonly z: number } | null;
}

interface InteractionCardData {
  readonly title: string;
  readonly badge: string;
  readonly lines: readonly string[];
  readonly note: string;
  readonly actionLabel?: string;
  readonly onAction?: () => void;
}

interface BorderPromptInfo {
  readonly side: BorderSide;
  readonly along: number;
  readonly neighbour: NeighbourEntry | null;
}

interface ActivePrompt {
  readonly keyHint: string;
  readonly prompt: string;
  readonly source: "territory" | "outer_site" | "border" | "interior";
  readonly territoryZone?: InteractZone;
  readonly outerSiteZone?: OuterSiteInteractZone;
  readonly borderInfo?: BorderPromptInfo;
  readonly interiorZone?: InteriorInteractZone;
}

interface PendingBorderArrival {
  readonly targetAddress: string;
  readonly side: BorderSide;
  readonly along: number;
  readonly fromName: string;
}

const DEFAULT_APPEARANCE: AvatarAppearance = {
  body: "male",
  outfit: "pilot",
  outfitSeed: 2,
  head: "bear",
  accessories: [],
};

function initialLocation(): {
  readonly address: string;
  readonly place: ActivePlace;
  readonly startOffline: boolean;
  readonly initialSite: string | null;
} {
  if (typeof window !== "undefined") {
    const sp = new URLSearchParams(window.location.search);
    const q = sp.get("qing");
    const placeParam = (sp.get("place") ?? "").trim().toLowerCase();
    const siteParam = sp.get("site");
    const offline = sp.get("offline") === "1";
    const parsedQing =
      q && /^0x[0-9a-fA-F]{40}$/.test(q.trim()) ? q.trim().toLowerCase() : ILLINOIS_QING;

    if (placeParam === "pub") {
      return { address: SUNFLOWER_QING, place: "pub", startOffline: offline, initialSite: null };
    }
    if (placeParam === "hall" || placeParam === "arcade" || placeParam === "void") {
      return { address: parsedQing, place: placeParam, startOffline: offline, initialSite: null };
    }
    return {
      address: parsedQing,
      place: "territory",
      startOffline: offline,
      initialSite: siteParam,
    };
  }
  return { address: ILLINOIS_QING, place: "territory", startOffline: false, initialSite: null };
}

function wellFillRatio(val: bigint | null): number | null {
  if (val === null) return null;
  if (val <= 0n) return 0;
  // Smooth log10 fill curve from 1e15 (0.001 token) to 1e27 (1B tokens)
  const dec = val.toString(10);
  const take = Math.min(12, dec.length);
  const lg = dec.length - take + Math.log10(Number(dec.slice(0, take)));
  return Math.max(0.08, Math.min(1, (lg - 15) / 12));
}

function buildWellReadouts(live: TerritoryLiveState): WellReadoutMap {
  if (live.status === "loading") {
    return {
      fornax: { valueText: "…", subtitle: "Hypobar per Su (Ω) · reading PulseChain…", fillRatio: null },
      eris: { valueText: "…", subtitle: "Charge base (QI) · reading PulseChain…", fillRatio: null },
      tethys: { valueText: "…", subtitle: "VITUS per Code (Dione) · reading PulseChain…", fillRatio: null },
    };
  }
  if (live.status !== "ok") {
    const why = live.error ? `RPC unavailable (${live.error})` : "unread";
    return {
      fornax: { valueText: "—", subtitle: `Hypobar per Su (Ω) · — (${why})`, fillRatio: null },
      eris: { valueText: "—", subtitle: `Charge base (QI) · — (${why})`, fillRatio: null },
      tethys: { valueText: "—", subtitle: `VITUS per Code (Dione) · — (${why})`, fillRatio: null },
    };
  }
  const fxTxt = live.fornax !== null ? fmtCompactWei(live.fornax) : "—";
  const erTxt = live.eris !== null ? fmtCompactWei(live.eris) : "—";
  const teTxt = live.tethys !== null ? fmtCompactWei(live.tethys) : "—";
  const omegaTxt = live.omega !== null ? formatDecimalGroup(live.omega) : "—";
  const dioneTxt = live.dione !== null ? formatDecimalGroup(live.dione) : "—";
  return {
    fornax: {
      valueText: fxTxt,
      subtitle: `Fornax ${fxTxt} · Ω = ${omegaTxt} Hypobar/Su`,
      fillRatio: wellFillRatio(live.fornax),
    },
    eris: {
      valueText: erTxt,
      subtitle: `Eris ${erTxt} · Charge base (QI)`,
      fillRatio: wellFillRatio(live.eris),
    },
    tethys: {
      valueText: teTxt,
      subtitle: `Tethys ${teTxt} · Dione = ${dioneTxt}`,
      fillRatio: wellFillRatio(live.tethys),
    },
  };
}

function buildTerritoryCard(
  zone: InteractZone,
  layout: CoreLayout,
  liveState?: TerritoryLiveState | null,
  onOpenGate?: () => void,
  onOpenOnboarding?: () => void,
): InteractionCardData {
  const { territory, params, development } = layout;
  const isLive = liveState?.status === "ok" && liveState.qing === territory.address;
  switch (zone.kind) {
    case "su": {
      const isCone = zone.title.includes("Cone");
      const [c0, c1] = params.c;
      const ci = isCone ? -c1 : c1;
      const omegaLine = isLive
        ? `Live Ω (Fornax / Entropy): ${liveState.omega !== null ? formatDecimalGroup(liveState.omega) : "—"} Hypobar per Su`
        : liveState?.status === "loading"
          ? "Live Ω (Fornax / Entropy): reading PulseChain…"
          : "Live Ω (Fornax / Entropy): —";
      return {
        title: zone.title,
        badge: "CHEON.Su",
        lines: [
          `Julia parameter ${isCone ? "c̄" : "c"} = ${c0.toFixed(6)} ${ci >= 0 ? "+" : "-"}${Math.abs(ci).toFixed(6)}i`,
          omegaLine,
          `${development.source === "live" ? "Live" : "Snapshot"} territory Hypobar: ${development.hypo > 0n ? formatDecimalGroup(development.hypo) : "0"} (${development.reactors} reactors)`,
        ],
        note: "Diegetic DRYRUN-first CHEON.Su execution wires directly onto this pylon in Session 7.",
        ...(onOpenGate ? { actionLabel: "Inspect Live Wells & Board", onAction: onOpenGate } : {}),
      };
    }
    case "beat":
      return {
        title: "The Heart Orrery",
        badge: "META.Beat",
        lines: [
          `Orbital rings: ${layout.heart.ringCount} of 6 (Tier ${development.tier} · ${development.tierName})`,
          `Territory Epibar energy: ${Math.round(development.energy * 100)}% (${development.source === "live" ? "live chain" : "snapshot"})`,
          "Heartbeat pulse triggered on the Orrery above you.",
        ],
        note: "Live META.Beat readiness probe & txGate execution unlock in Session 7.",
        ...(onOpenGate ? { actionLabel: "Open Chain & TxGate Drawer", onAction: onOpenGate } : {}),
      };
    case "room": {
      const door = isLive ? liveState.door : null;
      const coverText = door
        ? door.hasCover && door.coverCharge !== null
          ? `${fmtAmt(door.coverCharge, door.assetDecimals)} ${door.assetSymbol ?? "ASSET"}`
          : "Open entry (0 cover)"
        : layout.room.doorClosed
          ? `${territory.cover_charge} wei cover charge`
          : "Open entry (0 cover)";
      const admitText = door
        ? door.admitted === true
          ? "Admitted ✓"
          : door.admitted === false
            ? "Not admitted (Join required to post on-chain)"
            : "Connect wallet to check LAU admission"
        : "Reading live admission…";
      return {
        title: `${territory.name} — The Room`,
        badge: door
          ? door.admitted === true
            ? "ADMITTED ✓"
            : door.hasCover
              ? "COVER CHARGE"
              : "OPEN HALL"
          : layout.room.doorClosed
            ? "COVER CHARGE"
            : "OPEN HALL",
        lines: [
          `Room key: ${territory.address}/hall`,
          `Admission: ${coverText} · ${admitText}`,
          `Symbol: ${territory.symbol} · Founding block ${formatDecimalGroup(BigInt(Math.trunc(territory.block)))}`,
        ],
        note: "Press [E] at the door to step inside QING Hall, or inspect Door Join steps in Chain Drawer.",
        ...(onOpenGate ? { actionLabel: "Open Door & TxGate", onAction: onOpenGate } : {}),
      };
    }
    case "pub":
      return {
        title: "Sunny's Pub",
        badge: "TEHSUNFLOWRSCIOETY",
        lines: [
          `Room key: ${SUNNY_PUB_ROOM_KEY}`,
          "Inside: Sunny behind the North bar, 3 retro arcade cabinets, 9-ft Pool & Twenty-One tables, and Telegram Bridge TV.",
          "2D web players and 3D Godot players coexist in this exact room (floor y = 0.0).",
        ],
        note: "Press [E] at the door to step inside Sunny's Pub!",
      };
    case "arcade":
      return {
        title: `${territory.name} — Rave Arcade`,
        badge: "ARCADE",
        lines: [
          `Room key: ${territory.address}/arcade`,
          "Inside: Beat-synced neon floor, 19 arcade cabinets, DJ stage, Pool & Twenty-One tables.",
        ],
        note: "Press [E] at the door to step inside the Rave Arcade.",
      };
    case "void":
      return {
        title: "The Void Monolith",
        badge: "GLOBAL BOARD",
        lines: [
          `Global Room: ${VOID_ROOM_KEY}`,
          "Fomalhaute's shared LogEvent monolith standing in every territory across the Deep Field.",
        ],
        note: "Press [E] to step into The Void sanctuary.",
      };
    case "world":
      return {
        title: "WORLD Lattice Plinth",
        badge: "WORLD",
        lines: [
          `Local lattice extent: ±21 m (3 m cells around Compliment centre)`,
          `Coordinates: lat ${territory.lat.toFixed(4)}°, lon ${territory.lon.toFixed(4)}°`,
        ],
        note: "Live on-chain WORLD deployment watcher & Yeo range overlay arrive in Session 6.",
      };
    case "steward":
      return {
        title: `Steward · ${territory.name}`,
        badge: `TIER ${development.tierRoman}`,
        lines: [
          `"${territory.name} computes itself from its numbers: ${params.family} family, ${params.style} style, ${params.tier} rarity."`,
          `Development: ${development.tierName} (Tier ${development.tier})${development.block > 0 ? ` · ${development.source === "live" ? "live" : "snapshot"} block ${formatDecimalGroup(BigInt(development.block))}` : ""}.`,
          "Walk to the Rod/Cone Pylons for CHEON.Su, the Heart Orrery for META.Beat, or the Swap Hall for PulseX & YUE trades.",
        ],
        note: "New to Dysnomia? Run the 4-step Guided Onboarding wizard (LAU → Username → YUE → Play) via txGate.",
        ...(onOpenOnboarding
          ? { actionLabel: "Open Guided Onboarding →", onAction: onOpenOnboarding }
          : {}),
      };
  }
}

function buildOuterSiteCard(
  kind: OuterSiteKind,
  sites: TerritorySites,
  layout: CoreLayout,
  onWalk?: () => void,
): InteractionCardData {
  const { territory, development } = layout;
  switch (kind) {
    case "fair": {
      const f = sites.fair;
      const dist = Math.round(Math.hypot(f.x, f.z));
      const attractions =
        f.fairTier === 0
          ? "Surveyed lot · opens at Settlement (Tier II, 10,000+ Hypobar)."
          : f.fairTier === 1
            ? "Night Market: Entrance arch, midway stalls & Orbital Carousel."
            : f.fairTier === 2
              ? "Fairground: Midway games, Orbital Carousel, Rho Ferris Wheel & Pi Drop Tower."
              : "Grand Fair: Full midway, Carousel, Rho Ferris Wheel, Pi Drop Tower & Upsilon Rocket!";
      return {
        title: `Affection Fair · ${f.fairTierName}`,
        badge: `FAIR TIER ${f.fairTier}`,
        lines: [
          `Terrace centre: (${f.x.toFixed(0)}, ${f.z.toFixed(0)}) m · ${dist} m from Core · elevation ${f.terraceY.toFixed(2)} m`,
          attractions,
          `Territory Development: Tier ${development.tier} (${development.tierName}) · ${f.onLand ? "plateau verified" : "best-effort ground"}.`,
        ],
        note: "Flat terrace elevation (coreHeight + site.top + 0.12) syncs 1:1 with 3D Godot players.",
        ...(onWalk ? { actionLabel: "Walk to Fair", onAction: onWalk } : {}),
      };
    }
    case "garage": {
      const g = sites.garage;
      const names = g.bays.map((b) => VEHICLE_META[b.kind].name).join(", ");
      return {
        title: "Vehicle Pad · Garage",
        badge: "5 BAYS",
        lines: [
          `Terrace centre: (${g.x.toFixed(0)}, ${g.z.toFixed(0)}) m · radius ${g.radius} m · elevation ${g.terraceY.toFixed(2)} m`,
          `Fanned bays: ${names}.`,
          "Unlocks derive from real PulseChain identity & bar state (Phase 3).",
        ],
        note: "Exact sequential site solved immediately after Affection Fair (clear of Fair + skyline).",
        ...(onWalk ? { actionLabel: "Walk to Vehicle Pad", onAction: onWalk } : {}),
      };
    }
    case "landmark": {
      const l = sites.landmark;
      const spec = l.spec;
      if (!spec) {
        return {
          title: "Skyline Landmark Site",
          badge: "UNBUILT",
          lines: [
            `Reserved plateau spot: (${l.x.toFixed(0)}, ${l.z.toFixed(0)}) m`,
            "Wild & Outpost territories remain moonscape until Settlement (Tier II).",
          ],
          note: "Site is always pre-solved so Swap Hall never shifts when the territory grows.",
        };
      }
      return {
        title: `${spec.signName} · ${spec.title}`,
        badge: `${Math.round(spec.roof)} M · ${spec.floors}F`,
        lines: [
          `Plaza centre: (${l.x.toFixed(0)}, ${l.z.toFixed(0)}) m · elevation ${l.terraceY.toFixed(2)} m`,
          `Spire/Crown top: ${Math.round(spec.top)} m · Glass lift & sky observation deck · Landing ring ${Math.round(sites.ring.distFromTower)} m away.`,
          `Driven by ${territory.name} Hypobar floor (${development.hypo > 0n ? formatDecimalGroup(development.hypo) : "0"}).`,
        ],
        note: "Exact LandmarkPlan tier class & height matching the 3D Godot skyline.",
        ...(onWalk ? { actionLabel: "Walk to Tower Plaza", onAction: onWalk } : {}),
      };
    }
    case "ring": {
      const r = sites.ring;
      return {
        title: "Base-Jump Landing Ring",
        badge: "BULLSEYE",
        lines: [
          `Terrace centre: (${r.x.toFixed(0)}, ${r.z.toFixed(0)}) m · radius ${r.radius} m · elevation ${r.terraceY.toFixed(2)} m`,
          `Downrange distance: ${Math.round(r.distFromTower)} m from ${sites.landmark.label} (ideal target 150 m).`,
          "Three concentric lit target rings at 3 m (gold), 8 m, and 14 m.",
        ],
        note: "Connected to the tower plaza by a dedicated A* slope-weighted spur road.",
        ...(onWalk ? { actionLabel: "Walk to Landing Ring", onAction: onWalk } : {}),
      };
    }
    case "swap_hall": {
      const s = sites.swapHall;
      return {
        title: s.isLot ? "Swap Hall · Surveyed Lot" : "Swap Hall · PulseX",
        badge: s.isLot ? "FIELD TERMINALS" : "PULSEX + YUE",
        lines: [
          `Terrace centre: (${s.x.toFixed(0)}, ${s.z.toFixed(0)}) m · radius ${s.radius} m · elevation ${s.terraceY.toFixed(2)} m`,
          s.isLot
            ? "Wild lot: staked terrace with working PulseX & YUE field terminals; full pavilion rises at Outpost (Tier I)."
            : "Curved glass trading floor facing the Core, 14 m SWAP pylon, PulseX reserve quote wall & YUE desk.",
          "Real DRYRUN-first PulseX swaps & YUE Hong/Hung exchanges unlock in Session 7 (Phase 3).",
        ],
        note: "Deterministic placement avoids Fair, Garage, Landmark Tower & Ring even on Tier 0–1 QINGs.",
        ...(onWalk ? { actionLabel: "Walk to Swap Hall", onAction: onWalk } : {}),
      };
    }
  }
}

function buildInteriorCard(
  zone: InteriorInteractZone,
  spec: InteriorSpec,
  feed?: RoomFeedState | null,
  liveState?: TerritoryLiveState | null,
  onOpenGate?: () => void,
): InteractionCardData {
  if (spec.placeKind === "pub") {
    switch (zone.kind) {
      case "bar_menu":
        return {
          title: "Sunny's Bar — AFFECTION on Tap",
          badge: "SUNNY'S PUB",
          lines: spec.drinks.map((d) => `${d.name} (${d.priceText}) — ${d.blurb}`),
          note: "AFFECTION ops mint into AFFECTION's own reserve. On-chain DRYRUN drink pours & House Su unlock in Session 7.",
        };
      case "pub_cabinet": {
        const cab = spec.cabinets.find((c) => c.id === zone.meta) ?? spec.cabinets[0]!;
        return {
          title: `${cab.title} · Arcade Cabinet`,
          badge: "PLAYABLE CRT",
          lines: [
            cab.blurb,
            `Cabinet mounted on Sunny's Pub West wall at (${cab.x.toFixed(1)}, ${cab.z.toFixed(1)}).`,
          ],
          note: "Press E to play on the 320×240 Deep Field CRT or check the live Daily Challenge board.",
        };
      }
      case "pub_pool":
        return {
          title: "9-Foot Pool Table · 8-Ball",
          badge: "CROSS-CLIENT GAME",
          lines: [
            "Exact 2.54 × 1.27 m integer-physics table at (4.0, 1.8) matching 3D Godot Sunny's Pub.",
            "Play Solo Practice vs House AI or head-to-head via Online & Invites [P].",
          ],
          note: "Deterministic PoolSim replay ensures identical shots across 2D web and 3D Godot.",
        };
      case "pub_cards":
        return {
          title: "Twenty-One Card Table",
          badge: "DUEL21",
          lines: [
            "Round crimson card table at (-3.6, 3.2) dealt deterministically from PulseChain block hashes.",
            "Play Solo Practice or challenge signed-in players via Online & Invites [P].",
          ],
          note: "Optional honour-bound Ⓐ wagers settle strictly DRYRUN-first through TxGate.",
        };
      default:
        return {
          title: zone.title,
          badge: "SUNNY'S PUB",
          lines: [zone.prompt],
          note: "",
        };
    }
  }

  if (spec.placeKind === "hall") {
    if (zone.kind === "hall_door_console") {
      const door = liveState?.status === "ok" && liveState.qing === spec.qingAddress ? liveState.door : null;
      const hasCover = door ? door.hasCover : spec.coverCharge !== "" && spec.coverCharge !== "0";
      return {
        title: `${spec.territoryName} · Door & Admission`,
        badge: door
          ? door.admitted === true
            ? "ADMITTED ✓"
            : hasCover
              ? "COVER CHARGE"
              : "OPEN DOOR"
          : hasCover
            ? "COVER CHARGE"
            : "OPEN DOOR",
        lines: [
          `Room key: ${spec.roomKey}`,
          `Cover charge: ${
            door
              ? door.hasCover && door.coverCharge !== null
                ? `${fmtAmt(door.coverCharge, door.assetDecimals)} ${door.assetSymbol ?? "ASSET"}`
                : "None (0 cover — open admission)"
              : hasCover
                ? `${spec.coverCharge} wei`
                : "None (0 cover — open admission)"
          }`,
          door
            ? `Live status: ${door.admitted === true ? "Admitted ✓" : door.admitted === false ? "Not admitted — Join via TxGate" : "Connect wallet to inspect LAU admission"}`
            : `Founding block: ${formatDecimalGroup(BigInt(Math.max(0, Math.trunc(spec.foundingBlock))))} · Symbol: ${spec.territorySymbol || "—"}`,
        ],
        note: door?.chatBlocker || "Live QING.Admitted(LAU) status & DRYRUN Join are available in the Chain & TxGate drawer.",
        ...(onOpenGate ? { actionLabel: "Open Room Door & TxGate", onAction: onOpenGate } : {}),
      };
    }
    if (zone.kind === "hall_echo") {
      const idx = Number.parseInt(zone.meta ?? "0", 10) || 0;
      const speakers = feed ? extractEchoSpeakers(feed.lines, 6) : [];
      const sp = speakers[idx];
      if (sp) {
        const badgeTxt = sp.badge === "og" ? " ✓ OG" : sp.badge === "imposter" ? " ⚠ imposter" : "";
        return {
          title: `Speaker Echo · ${sp.name}${badgeTxt}`,
          badge: `PEDESTAL #${idx + 1}`,
          lines: [
            `"${sp.latestText}"`,
            `Latest block: ${formatDecimalGroup(BigInt(sp.latestBlock))} · ${sp.lineCount} recent line${sp.lineCount === 1 ? "" : "s"} in this room`,
            `Soul ${sp.soul} · Aura ${sp.aura}`,
          ],
          note: "Echoes materialize directly from this QING's verified PulseChain LogEvent speakers.",
        };
      }
      return {
        title: `Speaker Echo Pedestal #${idx + 1}`,
        badge: feed?.status === "loading" ? "READING…" : "DORMANT",
        lines: [
          feed?.status === "loading"
            ? "Reading this QING's LogEvent speakers from PulseChain…"
            : feed?.status === "error"
              ? "PulseChain RPC unavailable (—). Refresh the North board to retry."
              : "No recent speaker occupies this crystalline echo plinth yet.",
        ],
        note: "Six echoes circle the Julia floor inlay representing the room's latest on-chain voices.",
      };
    }
  }

  if (spec.placeKind === "arcade") {
    if (zone.kind === "arcade_cabinet") {
      const cab = spec.cabinets.find((c) => c.entry.id === zone.meta) ?? spec.cabinets[0]!;
      return {
        title: cab.entry.title,
        badge: cab.entry.playable ? "PLAYABLE CRT" : "FOLKLORE CARTRIDGE",
        lines: [
          cab.entry.blurb,
          `Position: ${cab.wall === "west" ? "West wall" : "East cutaway desk"} (${cab.x.toFixed(1)}, ${cab.z.toFixed(1)}) · ${spec.territoryName} Arcade`,
          cab.entry.playable
            ? "Press E to launch the browser CRT, play Void Lanes / Bar Raiser / Entropy Drift, or check Daily & Cabinet boards."
            : "Folklore art cartridge runs free on the Folklore framebuffer.",
        ],
        note: "Optional 1 Ⓐ arcade credits settle DRYRUN-first through TxGate.",
      };
    }
    if (zone.kind === "arcade_dj") {
      return {
        title: `${spec.territoryName} · DJ Booth`,
        badge: `${spec.style.bpm} BPM`,
        lines: [
          `Territory-seeded RaveStyle: ${spec.style.floorPattern} floor · ${spec.style.wallPattern} UV walls · ${spec.style.laserCount} lasers`,
          `Resident DJ head: ${spec.style.djHead} · ${spec.dancers.length} crowd dancers synced to the kick.`,
          `Deterministic from ${spec.territoryName}'s address & Deep Field emblem — identical for every 2D & 3D visitor.`,
        ],
        note: "WebAudio synthesized RaveTrack audio arrives in Phase 5.",
      };
    }
    if (zone.kind === "arcade_credits") {
      return {
        title: "Ⓐ Arcade Credits & Daily Challenge",
        badge: "DAILY · 1 Ⓐ",
        lines: [
          `Location: (-8.2, 8.6) · Paid credits go directly to ${spec.territoryName}'s QING contract.`,
          "19 cabinets line the hall (10 West upright + 9 East cutaway desks for zero blind spots).",
        ],
        note: "Press E to open the live Daily Challenge board & playable retro CRT.",
      };
    }
    if (zone.kind === "arcade_pool") {
      return {
        title: "9-Foot Pool Table · 8-Ball",
        badge: "CROSS-CLIENT GAME",
        lines: [
          "Exact club indigo-felt table at (-5.6, 5.4) matching 3D Godot Rave Arcade.",
          "Play Solo Practice vs House AI or live NetMatch against 2D web & 3D Godot players.",
        ],
        note: "Deterministic integer PoolSim guarantees identical replay digests.",
      };
    }
    if (zone.kind === "arcade_cards") {
      return {
        title: "Twenty-One Card Table",
        badge: "DUEL21",
        lines: [
          "Round card table at (5.8, 5.4) matching 3D Godot Rave Arcade.",
          "Deterministic SHA-256 block-hash card deals for Solo Practice and live NetMatch.",
        ],
        note: "Challenge signed-in players from Online & Invites [P].",
      };
    }
  }

  if (spec.placeKind === "void" && zone.kind === "void_echo") {
    const idx = Number.parseInt(zone.meta ?? "0", 10) || 0;
    const speakers = feed ? extractEchoSpeakers(feed.lines, 6) : [];
    const sp = speakers[idx];
    if (sp) {
      const badgeTxt = sp.badge === "og" ? " ✓ OG" : sp.badge === "imposter" ? " ⚠ imposter" : "";
      return {
        title: `Void Echo · ${sp.name}${badgeTxt}`,
        badge: `RIM #${idx + 1}`,
        lines: [
          `"${sp.latestText}"`,
          `Latest block: ${formatDecimalGroup(BigInt(sp.latestBlock))} · Fomalhaute global Void log`,
          `Soul ${sp.soul} · Aura ${sp.aura}`,
        ],
        note: "Six Void echoes stand around the glass rim representing recent LAU.Chat speakers.",
      };
    }
    return {
      title: `Void Rim Echo #${idx + 1}`,
      badge: feed?.status === "loading" ? "READING…" : "DORMANT",
      lines: [
        feed?.status === "loading"
          ? "Reading Fomalhaute's global log from PulseChain…"
          : "No recent Void speaker currently fills this rim pedestal.",
      ],
      note: "Walk up to the obsidian Monolith and press [E] to inspect the full Fomalhaute log.",
    };
  }

  return {
    title: zone.title,
    badge: spec.placeKind.toUpperCase(),
    lines: [zone.prompt],
    note: "",
  };
}

export function App() {
  const journal = useMemo(() => new JournalBus(true), []);
  const agentHostRef = useRef<AgentWorldHostBridge | null>(null);
  const [rpcUrl, setRpcUrl] = useState<string>(() => resolveRpc().url);

  const handleRpcUrlChange = useCallback((nextUrl: string) => {
    const clean = nextUrl.trim();
    if (clean === "") return;
    writeSettingsRpc(clean);
    setRpcUrl(clean);
  }, []);

  return (
    <WalletProvider rpcUrl={rpcUrl} journal={journal}>
      <GateProvider rpcUrl={rpcUrl} journal={journal}>
        <AgentProvider hostRef={agentHostRef}>
          <Dys2DWorldApp
            rpcUrl={rpcUrl}
            onRpcUrlChange={handleRpcUrlChange}
            agentHostRef={agentHostRef}
          />
        </AgentProvider>
      </GateProvider>
    </WalletProvider>
  );
}

function Dys2DWorldApp({
  rpcUrl,
  onRpcUrlChange,
  agentHostRef,
}: {
  readonly rpcUrl: string;
  readonly onRpcUrlChange: (url: string) => void;
  readonly agentHostRef: React.RefObject<AgentWorldHostBridge | null>;
}) {
  const bootLoc = useMemo(() => initialLocation(), []);
  const wallet = useWallet();
  const companionWallet = useCompanionWallet();
  const gate = useGate();
  const companionGate = useCompanionGate();
  const agent = useAgentSystem();
  const { pending: pendingApproval, resolve: resolveApproval } = usePendingGateApproval();

  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<IsometricStage | null>(null);
  const playerSimRef = useRef<LocalPlayerSim>(new LocalPlayerSim());
  const steeringRef = useRef<SteeringController>(new SteeringController());
  const companionCtrlRef = useRef<CompanionController | null>(null);
  if (companionCtrlRef.current === null) {
    const storedComp = loadStoredCompanionProfile();
    companionCtrlRef.current = new CompanionController({
      initialName: storedComp.name,
      initialAppearance: storedComp.appearance,
    });
  }
  const [companionSnap, setCompanionSnap] = useState<CompanionSnapshot>(() =>
    companionCtrlRef.current!.getSnapshot(),
  );
  const companionWalletRef = useRef<string>("");
  const companionAppearanceCustomizedRef = useRef<boolean>(false);
  const [minimapCompanion, setMinimapCompanion] = useState<{
    readonly x: number;
    readonly z: number;
    readonly label: string;
  } | null>(null);
  const feedPerceptionRef = useRef<(ev: PerceptionEvent) => void>(() => undefined);
  feedPerceptionRef.current = agent.companion.feedPerceptionEvent;
  const nudgeSocialRef = useRef<typeof agent.companion.nudgeSocialWorldEvent>(() => undefined);
  nudgeSocialRef.current = agent.companion.nudgeSocialWorldEvent;
  const remotePeersRef = useRef<readonly SampledRemotePeer[]>([]);
  const layoutRef = useRef<CoreLayout | null>(null);
  const heightfieldRef = useRef<JuliaHeightfield | null>(null);
  const sitesRef = useRef<TerritorySites | null>(null);
  const roadsRef = useRef<TerritoryRoadNetwork | null>(null);
  const neighboursRef = useRef<TerritoryNeighbours>({});
  const groundQueryRef = useRef<GroundHeightQuery | null>(null);
  const territorySolidsRef = useRef<readonly SolidShape[]>([]);
  const pubSpecRef = useRef<SunnyPubSpec>(buildSunnyPubSpec());
  const activeInteriorSpecRef = useRef<InteriorSpec | null>(null);
  const activePlaceRef = useRef<ActivePlace>(bootLoc.place);
  const pendingPlaceEntryRef = useRef<PlaceKind | null>(
    bootLoc.place === "territory" ? null : bootLoc.place,
  );
  const pendingReturnSpotRef = useRef<ExitReturnSpot>("arrival");
  const voidReturnAddressRef = useRef<string>(bootLoc.address);
  const pendingBorderArrivalRef = useRef<PendingBorderArrival | null>(null);
  const borderCrossCooldownUntilRef = useRef<number>(0);
  const initialSiteSpawnRef = useRef<string | null>(bootLoc.initialSite);
  const loadedTerritoryAddrRef = useRef<string>("");
  const chainFeedAbortRef = useRef<AbortController | null>(null);
  const explorerOpenRef = useRef<boolean>(false);

  // Multiplayer & chain-verified identity core refs
  const clientRef = useRef<NetClient | null>(null);
  const lauResolverRef = useRef<LauNameResolver>(new LauNameResolver());
  const peerRegistryRef = useRef<PeerRegistry | null>(null);
  if (peerRegistryRef.current === null) {
    peerRegistryRef.current = new PeerRegistry(lauResolverRef.current);
  }
  const eventGateRef = useRef<EventGate>(new EventGate());

  // Keyboard & touch state kept in refs for 60 fps zero-re-render input polling
  const touchInputRef = useRef<TouchControlState>({
    screenDx: 0,
    screenDy: 0,
    sprint: false,
  });
  const [coarsePointer, setCoarsePointer] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    try {
      return (
        window.matchMedia("(pointer: coarse)").matches ||
        (typeof navigator !== "undefined" && navigator.maxTouchPoints > 0)
      );
    } catch {
      return false;
    }
  });
  const [touchControlsMode, setTouchControlsMode] = useState<"auto" | "on" | "off">(() => {
    try {
      const saved = window.localStorage.getItem("dys2d.touchOverlay.v1");
      if (saved === "on" || saved === "off" || saved === "auto") return saved;
    } catch {
      /* ignore storage errors */
    }
    return "auto";
  });
  const touchOverlayEnabled =
    touchControlsMode === "on" || (touchControlsMode === "auto" && coarsePointer);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(pointer: coarse)");
    const sync = () => {
      setCoarsePointer(mq.matches || (typeof navigator !== "undefined" && navigator.maxTouchPoints > 0));
    };
    mq.addEventListener?.("change", sync);
    return () => mq.removeEventListener?.("change", sync);
  }, []);

  const handleTouchControlsMode = useCallback((next: "auto" | "on" | "off") => {
    setTouchControlsMode(next);
    try {
      window.localStorage.setItem("dys2d.touchOverlay.v1", next);
    } catch {
      /* ignore */
    }
    if (next === "off") {
      touchInputRef.current.screenDx = 0;
      touchInputRef.current.screenDy = 0;
      touchInputRef.current.sprint = false;
    }
  }, []);
  const keysRef = useRef<Set<string>>(new Set());
  const jumpQueuedRef = useRef<boolean>(false);

  // Registry & active territory/place state
  const [registry, setRegistry] = useState<TerritoryRegistry | null>(null);
  const [registryLoaded, setRegistryLoaded] = useState<boolean>(false);
  const registryRef = useRef<TerritoryRegistry | null>(null);
  const [activeAddress, setActiveAddress] = useState<string>(bootLoc.address);
  const [activePlace, setActivePlace] = useState<ActivePlace>(bootLoc.place);
  const [activeInteriorSpec, setActiveInteriorSpec] = useState<InteriorSpec | null>(null);
  const [layout, setLayout] = useState<CoreLayout | null>(null);
  const [heightfield, setHeightfield] = useState<JuliaHeightfield | null>(null);
  const [sites, setSites] = useState<TerritorySites | null>(null);
  const [roads, setRoads] = useState<TerritoryRoadNetwork | null>(null);
  const [neighbours, setNeighbours] = useState<TerritoryNeighbours>({});
  const [minimapOpen, setMinimapOpen] = useState<boolean>(() =>
    typeof window === "undefined" ? true : window.innerWidth > 820,
  );
  const [minimapPeers, setMinimapPeers] = useState<readonly MinimapPeerDot[]>([]);
  const [loadingMsg, setLoadingMsg] = useState<string>("Loading Dysnomia registry…");
  const [loadProgress, setLoadProgress] = useState<number>(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [terrainTelemetry, setTerrainTelemetry] = useState<TerrainLoadTelemetry | null>(null);

  // Field Explorer & MAP.NewQing sync state
  const [explorerOpen, setExplorerOpen] = useState<boolean>(false);
  const [syncStatus, setSyncStatus] = useState<FieldSyncStatus>({
    state: "idle",
    headBlock: -1,
    addedCount: 0,
    error: "",
  });

  // Read-only PulseChain Room / Void LogEvent feed + interactive drawers
  const [chainFeed, setChainFeed] = useState<RoomFeedState>(() =>
    createInitialFeedState("room", bootLoc.address, "idle"),
  );
  const chainFeedRef = useRef<RoomFeedState>(chainFeed);
  const [chainDrawer, setChainDrawer] = useState<ChainDrawerMode | null>(null);
  const [actionDesk, setActionDesk] = useState<ActionDeskMode | null>(null);
  const [swapDeskOpen, setSwapDeskOpen] = useState<boolean>(false);
  const [onboardingOpen, setOnboardingOpen] = useState<boolean>(false);
  const onboardingOpenRef = useRef<boolean>(false);
  onboardingOpenRef.current = onboardingOpen;
  const [chainChatBusy, setChainChatBusy] = useState<boolean>(false);

  // Visual & HUD state
  const [appearance, setAppearance] = useState<AvatarAppearance>(DEFAULT_APPEARANCE);
  const appearanceCustomizedRef = useRef<boolean>(false);
  const appearanceRef = useRef<AvatarAppearance>(DEFAULT_APPEARANCE);
  const [openPanel, setOpenPanel] = useState<OpenPanel>("none");
  const [zoom, setZoom] = useState<number>(1.0);
  const [nearPrompt, setNearPrompt] = useState<ActivePrompt | null>(null);
  const [activeCard, setActiveCard] = useState<InteractionCardData | null>(null);
  const [tvDrawerOpen, setTvDrawerOpen] = useState<boolean>(false);
  const [hoverHint, setHoverHint] = useState<StageHoverHint | null>(null);
  const [bannerVisible, setBannerVisible] = useState<boolean>(false);
  const [bannerOverride, setBannerOverride] = useState<{
    readonly eyebrow: string;
    readonly title: string;
  } | null>(null);
  const [telemetry, setTelemetry] = useState<TelemetrySnapshot>({
    x: 0,
    y: 0,
    z: 16,
    yawRad: Math.PI,
    yawDeg: 180,
    pose: "idle",
    speed: 0,
    onFloor: true,
    moveTarget: null,
  });

  // Multiplayer, Wallet, Chat, Telegram & Activity Feed state
  const [serverUrl, setServerUrl] = useState<string>(DEFAULT_SERVER_URL);
  const serverUrlRef = useRef<string>(DEFAULT_SERVER_URL);
  const [onlineEnabled, setOnlineEnabled] = useState<boolean>(!bootLoc.startOffline);
  const [netStatus, setNetStatus] = useState<NetStatus>("offline");
  const [welcome, setWelcome] = useState<WelcomeInfo | null>(null);
  const [rttMs, setRttMs] = useState<number | null>(null);
  const [wsInfo, setWsInfo] = useState<ServerInfo | null>(null);
  const [liveState, setLiveState] = useState<LiveFetchState>({ kind: "idle" });
  const [peerCount, setPeerCount] = useState<number>(0);

  // Wallet & game-server auth state (wallet itself lives in WalletProvider!)
  const connectedWalletRef = useRef<string>("");
  const walletSignMessageRef = useRef<(message: string) => Promise<string | null>>(
    wallet.signMessage,
  );
  walletSignMessageRef.current = wallet.signMessage;
  const autoAuthGuardRef = useRef<AutoAuthGuard>(new AutoAuthGuard());
  const autoSigningRef = useRef<boolean>(false);
  const [signedInWallet, setSignedInWallet] = useState<string>("");
  const signedInWalletRef = useRef<string>("");
  const [signing, setSigning] = useState<boolean>(false);
  const [authError, setAuthError] = useState<string>("");
  const [myLauRecord, setMyLauRecord] = useState<LauNameRecord | null>(null);
  const [lauBoardTick, setLauBoardTick] = useState<number>(0);
  const [chainReadsEnabled, setChainReadsEnabled] = useState<boolean>(!bootLoc.startOffline);
  const [gateDrawerTab, setGateDrawerTab] = useState<ChainDrawerTab>("territory");
  const pendingApprovalRef = useRef<boolean>(false);
  pendingApprovalRef.current = pendingApproval !== null;

  // Live PulseChain Player & Companion Identity + TerritoryState (`Wells`, `Room Door`, `BarColumns`)
  const identityState = usePlayerSnapshot(rpcUrl, wallet.account, chainReadsEnabled);
  const companionIdentityState = usePlayerSnapshot(
    rpcUrl,
    companionWallet.account,
    chainReadsEnabled,
  );
  const companionIdentityRef = useRef(companionIdentityState.snapshot);
  companionIdentityRef.current = companionIdentityState.snapshot;
  const activeTerritoryRecord = useMemo(
    () => registry?.get(activeAddress) ?? registry?.get(ILLINOIS_QING) ?? null,
    [registry, activeAddress],
  );
  const knownPlayers = useMemo(() => registry?.players ?? [], [registry]);
  const territoryLive = useTerritoryLiveState({
    rpcUrl,
    territory: activeTerritoryRecord,
    knownPlayers,
    account: wallet.account,
    lau: identityState.snapshot?.lau ?? null,
    yue: identityState.snapshot?.yue ?? null,
    isBanned: identityState.snapshot?.isBanned ?? false,
    resolveName: (w) => lauResolverRef.current.display(w),
    enabled: chainReadsEnabled,
  });
  const territoryLiveRef = useRef<TerritoryLiveState>(territoryLive.state);
  territoryLiveRef.current = territoryLive.state;

  // Chat, Telegram & Activity Feed state
  const [sayLines, setSayLines] = useState<readonly SayChatLine[]>([]);
  const sayLinesRef = useRef<readonly SayChatLine[]>([]);
  sayLinesRef.current = sayLines;
  const [tgLines, setTgLines] = useState<readonly TgLine[]>([]);
  const [tgStatusNote, setTgStatusNote] = useState<string>("");
  const [activityItems, setActivityItems] = useState<readonly FeedLineItem[]>([]);
  const [chatFocusSignal, setChatFocusSignal] = useState<number>(0);

  // Session 11: Spatial WebAudio Voice, Procedural Ambient Synth, Bumps & Social Invites
  const voiceEngineRef = useRef<SpatialVoiceEngine | null>(null);
  const voiceTransmittingRef = useRef<boolean>(false);
  const ambientSynthRef = useRef<AmbientScoreSynth | null>(null);
  const bumpCooldownRef = useRef<Map<number, number>>(new Map());
  if (voiceEngineRef.current === null) {
    voiceEngineRef.current = new SpatialVoiceEngine({
      onEncodedFrame: (seq, codec, payload) => {
        clientRef.current?.sendVoice(seq, codec, payload);
      },
      onSpeakingChange: (tx) => {
        voiceTransmittingRef.current = tx;
      },
      onStateChange: (snap) => {
        setVoiceSnap(snap);
      },
    });
  }
  if (ambientSynthRef.current === null) {
    ambientSynthRef.current = new AmbientScoreSynth(
      () => voiceEngineRef.current?.ensureAudioContext() ?? Promise.resolve(null),
      (snap) => {
        setAmbientSnap(snap);
      },
    );
  }
  const [voiceSnap, setVoiceSnap] = useState<VoiceEngineSnapshot>(() =>
    voiceEngineRef.current!.getSnapshot(),
  );
  const [ambientSnap, setAmbientSnap] = useState<AmbientSynthSnapshot>(() =>
    ambientSynthRef.current!.getSnapshot(),
  );
  const [audioRoomPeers, setAudioRoomPeers] = useState<readonly AudioPeerRow[]>([]);

  const [onlineStatus, setOnlineStatus] = useState<"idle" | "loading" | "ok" | "error">("idle");
  const [onlineError, setOnlineError] = useState<string>("");
  const [onlineRows, setOnlineRows] = useState<readonly OnlinePlayerRow[]>([]);
  const [invitesMap, setInvitesMap] = useState<Readonly<Record<string, CleanInvite>>>({});
  const [dismissedInviteToasts, setDismissedInviteToasts] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [inviteNotice, setInviteNotice] = useState<string>("");
  const handledJoinAcceptRef = useRef<Set<string>>(new Set());
  const selectTerritoryRef = useRef<(address: string, place?: PlaceKind) => void>(() => undefined);

  // Session 12: Cross-client Mini-Games (`NetMatch`, Pool, Twenty-One & Arcade CRT)
  const [poolModalOpen, setPoolModalOpen] = useState(false);
  const [duel21ModalOpen, setDuel21ModalOpen] = useState(false);
  const [arcadeModalState, setArcadeModalState] = useState<{
    readonly open: boolean;
    readonly gameId: string;
    readonly tab: "play" | "daily" | "board";
  }>({ open: false, gameId: "void_lanes", tab: "play" });
  const gameModalOpenRef = useRef<boolean>(false);
  gameModalOpenRef.current = poolModalOpen || duel21ModalOpen || arcadeModalState.open;

  const matchesRef = useRef<Map<string, NetMatch>>(new Map());
  const [matchVersion, setMatchVersion] = useState<number>(0);
  const [selectedMatchId, setSelectedMatchId] = useState<string | null>(null);
  const lastServerBootRef = useRef<string>("");
  const lastMoveMatchRef = useRef<string>("");
  const replayingMatchesRef = useRef<Set<string>>(new Set());
  const sentResultMatchesRef = useRef<Set<string>>(new Set());
  const autoOpenedMatchesRef = useRef<Set<string>>(new Set());
  const satMatchIdsRef = useRef<Set<string>>(new Set());
  const rpcUrlRef = useRef<string>(rpcUrl);
  rpcUrlRef.current = rpcUrl;

  const nearPromptRef = useRef<ActivePrompt | null>(null);
  const lastTelemetrySyncRef = useRef<number>(0);
  const bannerTimerRef = useRef<number | null>(null);
  const nextLineIdRef = useRef<number>(1);
  const activeAddressRef = useRef<string>(bootLoc.address);

  const activeRoomKey =
    activePlace === "pub"
      ? SUNNY_PUB_ROOM_KEY
      : activePlace === "hall"
        ? hallRoomKey(activeAddress)
        : activePlace === "arcade"
          ? arcadeRoomKey(activeAddress)
          : activePlace === "void"
            ? VOID_ROOM_KEY
            : activeAddress;

  // Keep refs synced for frame-loop and WS event callbacks
  useEffect(() => {
    registryRef.current = registry;
  }, [registry]);

  useEffect(() => {
    chainFeedRef.current = chainFeed;
  }, [chainFeed]);

  useEffect(() => {
    explorerOpenRef.current = explorerOpen;
  }, [explorerOpen]);

  useEffect(() => {
    appearanceRef.current = appearance;
  }, [appearance]);

  useEffect(() => {
    serverUrlRef.current = serverUrl;
  }, [serverUrl]);

  useEffect(() => {
    activeAddressRef.current = activeAddress;
  }, [activeAddress]);

  const showArrivalBanner = useCallback((override?: { eyebrow: string; title: string }) => {
    setBannerOverride(override ?? null);
    setBannerVisible(true);
    if (bannerTimerRef.current !== null) {
      window.clearTimeout(bannerTimerRef.current);
    }
    bannerTimerRef.current = window.setTimeout(() => {
      setBannerVisible(false);
    }, 2800);
  }, []);

  const buildLocalProfile = useCallback(
    (app: AvatarAppearance) => {
      const w = connectedWalletRef.current;
      const rec = w !== "" ? lauResolverRef.current.peek(w) : null;
      return {
        name: w !== "" ? NetNames.shown(w, rec) : "",
        head: app.head,
        acc: [...app.accessories],
        body: app.body,
      };
    },
    [],
  );

  // Sync live Telegram status to Sunny's Pub East-wall TV whenever lines or connection change
  const syncPubTv = useCallback((lines: readonly TgLine[]) => {
    const client = clientRef.current;
    const avail = client?.hasTelegram() ?? false;
    const latest = lines.length > 0 ? lines[lines.length - 1]! : null;
    const speaker = latest
      ? NetTg.speaker(latest, (w) => lauResolverRef.current.display(w))
      : undefined;
    stageRef.current?.setPubTelegramState(avail, latest, speaker);
  }, []);

  // Load read-only PulseChain LogEvent history for QING Hall or The Void
  const loadChainFeedForPlace = useCallback(
    (kind: "hall" | "void", territory?: TerritoryRecord | null, forceOnline = false) => {
      chainFeedAbortRef.current?.abort();
      const ctrl = new AbortController();
      chainFeedAbortRef.current = ctrl;

      const emitter =
        kind === "void"
          ? "0x7ae73c498a308247be73688c09c96b3fd06ddb84"
          : (territory?.address ?? activeAddressRef.current);

      if (bootLoc.startOffline && !forceOnline) {
        const offlineState: RoomFeedState = {
          mode: kind === "void" ? "void" : "room",
          emitter,
          status: "error",
          lines: [],
          headBlock: -1,
          scannedFrom: -1,
          partial: false,
          error: "Offline mode (?offline=1) — click Refresh to query PulseChain",
        };
        chainFeedRef.current = offlineState;
        setChainFeed(offlineState);
        stageRef.current?.setInteriorChainFeed(offlineState);
        return;
      }

      const loadingState = createInitialFeedState(
        kind === "void" ? "void" : "room",
        emitter,
        "loading",
      );
      chainFeedRef.current = loadingState;
      setChainFeed(loadingState);
      stageRef.current?.setInteriorChainFeed(loadingState);

      const promise =
        kind === "void"
          ? fetchVoidFeedHistory({ signal: ctrl.signal })
          : fetchRoomFeedHistory(emitter, territory?.block, { signal: ctrl.signal });

      void promise.then((result) => {
        if (ctrl.signal.aborted) return;
        chainFeedRef.current = result;
        setChainFeed(result);
        stageRef.current?.setInteriorChainFeed(result);
      });
    },
    [bootLoc.startOffline],
  );

  const enterInteriorPlace = useCallback(
    (kind: PlaceKind, targetTerritory?: TerritoryRecord | null) => {
      const reg = registryRef.current;
      const curTerritory =
        targetTerritory ??
        layoutRef.current?.territory ??
        reg?.get(activeAddressRef.current) ??
        reg?.get(ILLINOIS_QING) ??
        null;

      let spec: InteriorSpec;
      let bannerEyebrow: string;
      let bannerTitle: string;
      let placeEventRoom: string;

      if (kind === "pub") {
        spec = pubSpecRef.current;
        bannerEyebrow = "TEHSUNFLOWRSCIOETY · INTERIOR (FLOOR Y = 0.0)";
        bannerTitle = "SUNNY'S PUB";
        placeEventRoom = SUNFLOWER_QING;
      } else if (kind === "hall") {
        if (!curTerritory) return;
        spec = buildQingHallSpec(curTerritory);
        bannerEyebrow = `${curTerritory.symbol || "QING"} · THE ROOM (FLOOR Y = 0.0)`;
        bannerTitle = `${curTerritory.name} · Hall`;
        placeEventRoom = curTerritory.address;
      } else if (kind === "arcade") {
        if (!curTerritory) return;
        spec = buildRaveArcadeSpec(curTerritory);
        bannerEyebrow = `RAVE HALL · ${spec.style.bpm} BPM (FLOOR Y = 0.0)`;
        bannerTitle = `${curTerritory.name} · Arcade`;
        placeEventRoom = curTerritory.address;
      } else {
        const retAddr = activeAddressRef.current;
        voidReturnAddressRef.current = retAddr;
        const retName =
          curTerritory?.name ??
          reg?.get(retAddr)?.name ??
          "Illinois Coin QING";
        spec = buildVoidPlaceSpec(retName);
        bannerEyebrow = "GLOBAL FOMALHAUTE BOARD · FLOOR Y = 0.0 · R = 9 M";
        bannerTitle = "THE VOID";
        placeEventRoom = VOID_CONTRACT_ADDRESS;
      }

      chainFeedAbortRef.current?.abort();
      activeInteriorSpecRef.current = spec;
      setActiveInteriorSpec(spec);
      activePlaceRef.current = kind;
      setActivePlace(kind);
      setActiveCard(null);
      setTvDrawerOpen(false);
      setChainDrawer(null);
      setActionDesk(null);
      setSwapDeskOpen(false);
      setNearPrompt(null);
      nearPromptRef.current = null;

      playerSimRef.current.spawnAt(
        spec.spawn.x,
        spec.spawn.z,
        FLAT_INTERIOR_GROUND,
        spec.spawn.wireYaw,
      );
      const params = curTerritory ? DeepField.forTerritory(curTerritory) : null;
      stageRef.current?.loadInterior(spec, params);

      if (kind === "pub") {
        syncPubTv(tgLines);
      } else if (kind === "hall") {
        loadChainFeedForPlace("hall", curTerritory);
      } else if (kind === "void") {
        loadChainFeedForPlace("void", null);
      }

      showArrivalBanner({
        eyebrow: bannerEyebrow,
        title: bannerTitle,
      });

      const client = clientRef.current;
      if (client) {
        client.join(spec.roomKey, buildLocalProfile(appearanceRef.current));
        client.sendPlace(kind, placeEventRoom);
      }

      feedPerceptionRef.current({
        kind: "location_changed",
        qingName: curTerritory?.name ?? bannerTitle,
        place: kind,
        tierName: layoutRef.current?.development.tierName ?? "Interior",
      });
    },
    [buildLocalProfile, loadChainFeedForPlace, showArrivalBanner, syncPubTv, tgLines],
  );

  const exitInteriorPlace = useCallback(() => {
    const prevPlace = activePlaceRef.current;
    if (prevPlace === "territory") return;

    chainFeedAbortRef.current?.abort();
    const targetAddr =
      prevPlace === "pub"
        ? SUNFLOWER_QING
        : prevPlace === "void"
          ? voidReturnAddressRef.current
          : activeAddressRef.current;

    const returnSpot: ExitReturnSpot =
      prevPlace === "hall"
        ? "room_door"
        : prevPlace === "void"
          ? "void_monolith"
          : "arcade_door";

    activeInteriorSpecRef.current = null;
    setActiveInteriorSpec(null);
    activePlaceRef.current = "territory";
    setActivePlace("territory");
    setActiveCard(null);
    setTvDrawerOpen(false);
    setChainDrawer(null);
    setActionDesk(null);
    setSwapDeskOpen(false);
    setNearPrompt(null);
    nearPromptRef.current = null;

    const curLayout = layoutRef.current;
    const curHf = heightfieldRef.current;
    const curGround = groundQueryRef.current ?? curHf;

    if (curLayout && curHf && curGround && curLayout.territory.address === targetAddr) {
      if (returnSpot === "room_door") {
        playerSimRef.current.spawnAt(0.0, 7.2, curGround, 0.0);
      } else if (returnSpot === "void_monolith") {
        const vx = VOID_MONOLITH_XZ.x + 2.2;
        const vz = VOID_MONOLITH_XZ.z - 1.5;
        playerSimRef.current.spawnAt(vx, vz, curGround, Math.atan2(-vx, -vz));
      } else {
        const door = arcadeDoorXZ();
        playerSimRef.current.spawnAt(door.x, door.z, curGround, Math.atan2(-door.x, -door.z));
      }

      stageRef.current?.loadTerritory(
        curLayout,
        curHf,
        sitesRef.current,
        roadsRef.current,
        neighboursRef.current,
      );
      showArrivalBanner();
      const client = clientRef.current;
      if (client) {
        client.join(targetAddr, buildLocalProfile(appearanceRef.current));
      }
      feedPerceptionRef.current({
        kind: "location_changed",
        qingName: curLayout.territory.name,
        place: "territory",
        tierName: curLayout.development.tierName,
      });
    } else {
      pendingReturnSpotRef.current = returnSpot;
      loadedTerritoryAddrRef.current = "";
      setActiveAddress(targetAddr);
    }
  }, [buildLocalProfile, showArrivalBanner]);

  const initiateBorderCross = useCallback(
    (side: BorderSide, along: number, neighbour: NeighbourEntry, fromName: string) => {
      const now = performance.now();
      if (now < borderCrossCooldownUntilRef.current) return;
      borderCrossCooldownUntilRef.current = now + 1200;
      pendingBorderArrivalRef.current = {
        targetAddress: neighbour.address,
        side,
        along,
        fromName,
      };
      setActiveCard(null);
      setNearPrompt(null);
      nearPromptRef.current = null;
      playerSimRef.current.clearMoveTarget();
      setActiveAddress(neighbour.address);
    },
    [],
  );

  // 1. Subscribe to chain-verified LAU resolutions (for local avatar, chat & live BarColumns)
  useEffect(() => {
    const unsubLau = lauResolverRef.current.subscribe((walletAddr, rec) => {
      if (walletAddr === connectedWalletRef.current) {
        setMyLauRecord(rec);
        const tag = NetNames.tag(walletAddr, false, rec);
        stageRef.current?.setPlayerName(tag);

        if (!appearanceCustomizedRef.current && rec.state === "ok") {
          const outfit = Outfits.forIdentity(walletAddr);
          const derived: AvatarAppearance = {
            body: appearanceRef.current.body,
            outfit: outfit.kind,
            outfitSeed: outfit.seed,
            head: rec.head,
            accessories: [...rec.acc],
          };
          setAppearance(derived);
          clientRef.current?.setProfile({
            name: NetNames.shown(walletAddr, rec),
            head: derived.head,
            acc: [...derived.accessories],
            body: derived.body,
          });
        }
      }

      // Resolve Companion's own chain-verified LAU username & AvatarHeads/Outfits!
      if (walletAddr === companionWalletRef.current && companionCtrlRef.current) {
        const compCtrl = companionCtrlRef.current;
        const verifiedName = rec.state === "ok" && rec.username !== "" ? rec.username : "";
        let derivedApp: AvatarAppearance | undefined;
        if (!companionAppearanceCustomizedRef.current && rec.state === "ok") {
          const outfit = Outfits.forIdentity(walletAddr);
          derivedApp = {
            body: compCtrl.getAppearance().body,
            outfit: outfit.kind,
            outfitSeed: outfit.seed,
            head: rec.head,
            accessories: [...rec.acc],
          };
        }
        if (verifiedName !== "" || derivedApp) {
          compCtrl.setVerifiedIdentity({
            displayName: verifiedName,
            ...(derivedApp ? { appearance: derivedApp } : {}),
          });
        }
      }

      // If this resolved wallet is on the active live skyline board, online roster, or invites, refresh labels
      setLauBoardTick((n) => n + 1);

      // Upgrade any recent Say chat lines for this newly chain-resolved wallet
      const resolvedName = NetNames.shown(walletAddr, rec);
      setSayLines((prev) => {
        let changed = false;
        const next = prev.map((line) => {
          if (line.senderWallet === walletAddr && line.senderName !== resolvedName) {
            changed = true;
            return { ...line, senderName: resolvedName };
          }
          return line;
        });
        return changed ? next : prev;
      });
    });

    return () => {
      unsubLau();
    };
  }, []);

  // 1b. Sync active wallet (Mode A / Mode B / Mode C) → NetClient unified `signMessage`,
  //     24 h token restore, and automatic default `C_AUTH` sign-in (with 1-prompt-per-session guard).
  const tryAutoSignInPlayer = useCallback((client: NetClient | null) => {
    if (!client || !client.isOnline()) return;
    const addrLower = connectedWalletRef.current;
    if (addrLower === "") return;
    const targetUrl = client.url || serverUrlRef.current || DEFAULT_SERVER_URL;
    client.setSigner(addrLower, (msg) => walletSignMessageRef.current(msg));

    if (autoAuthGuardRef.current.canRestoreSavedToken(addrLower)) {
      const savedTok = loadSavedAuthToken(targetUrl, addrLower);
      if (savedTok !== "" && client.wallet === "" && !client.isTokenPending()) {
        client.useToken(targetUrl, savedTok);
        return;
      }
    }

    if (
      !autoAuthGuardRef.current.shouldAutoSignIn({
        serverUrl: targetUrl,
        walletAddress: addrLower,
        isOnline: client.isOnline(),
        signedInWallet: signedInWalletRef.current || client.wallet,
        isSigning: client.isSigning(),
        isTokenPending: client.isTokenPending(),
      })
    ) {
      return;
    }

    autoAuthGuardRef.current.markAutoSignInStarted(targetUrl, addrLower);
    autoSigningRef.current = true;
    setAuthError("");
    setSigning(true);
    void client.signIn().then((sent) => {
      if (!sent && !client.isSigning() && client.wallet === "") {
        autoSigningRef.current = false;
        setSigning(false);
      }
    });
  }, []);

  useEffect(() => {
    const prevAddr = connectedWalletRef.current;
    const addrLower = wallet.account?.toLowerCase() ?? "";
    connectedWalletRef.current = addrLower;
    setAuthError("");

    const client = clientRef.current;
    if (addrLower === "") {
      if (prevAddr !== "") {
        autoAuthGuardRef.current.resetForWallet(prevAddr);
      }
      setMyLauRecord(null);
      stageRef.current?.setPlayerName("YOU");
      client?.setSigner("", null);
      if (signedInWalletRef.current !== "" && client) {
        const url = client.url || serverUrlRef.current || DEFAULT_SERVER_URL;
        signedInWalletRef.current = "";
        setSignedInWallet("");
        client.useToken(url, "");
        if (client.status !== "offline") {
          client.disconnect();
          client.join(
            activePlaceRef.current === "pub"
              ? SUNNY_PUB_ROOM_KEY
              : activePlaceRef.current === "hall"
                ? hallRoomKey(activeAddressRef.current)
                : activePlaceRef.current === "arcade"
                  ? arcadeRoomKey(activeAddressRef.current)
                  : activePlaceRef.current === "void"
                    ? VOID_ROOM_KEY
                    : activeAddressRef.current,
          );
          client.connect(url);
        }
      }
      return;
    }

    if (prevAddr !== "" && prevAddr !== addrLower) {
      autoAuthGuardRef.current.resetForWallet(prevAddr);
      if (signedInWalletRef.current !== "" && signedInWalletRef.current !== addrLower && client) {
        const url = client.url || serverUrlRef.current || DEFAULT_SERVER_URL;
        signedInWalletRef.current = "";
        setSignedInWallet("");
        client.useToken(url, "");
        if (client.status !== "offline") {
          client.disconnect();
          client.connect(url);
        }
      }
    }

    const rec = lauResolverRef.current.record(addrLower);
    setMyLauRecord(rec);
    stageRef.current?.setPlayerName(NetNames.tag(addrLower, false, rec));

    if (client) {
      client.setSigner(addrLower, (msg) => walletSignMessageRef.current(msg));
      const targetUrl = client.url || serverUrlRef.current || DEFAULT_SERVER_URL;
      if (autoAuthGuardRef.current.canRestoreSavedToken(addrLower)) {
        const savedTok = loadSavedAuthToken(targetUrl, addrLower);
        if (savedTok !== "") {
          client.useToken(targetUrl, savedTok);
        }
      }
      if (client.isOnline()) {
        tryAutoSignInPlayer(client);
      }
    }
  }, [wallet.account, wallet.mode, wallet.signMessage, tryAutoSignInPlayer]);

  // 1b-ii. Sync dedicated Companion wallet (`vault:companion`) → CompanionController WS #2 `C_AUTH` & LAU lookup
  useEffect(() => {
    const compCtrl = companionCtrlRef.current;
    if (!compCtrl) return;
    const addrLower = companionWallet.account?.toLowerCase() ?? "";
    companionWalletRef.current = addrLower;

    if (addrLower === "") {
      compCtrl.setWalletSigner("", null);
      return;
    }

    compCtrl.setWalletSigner(addrLower, (msg) => companionWallet.signMessage(msg));
    const rec = lauResolverRef.current.record(addrLower);
    if (rec && rec.state === "ok" && rec.username !== "") {
      const outfit = Outfits.forIdentity(addrLower);
      compCtrl.setVerifiedIdentity({
        displayName: rec.username,
        ...(!companionAppearanceCustomizedRef.current
          ? {
              appearance: {
                body: compCtrl.getAppearance().body,
                outfit: outfit.kind,
                outfitSeed: outfit.seed,
                head: rec.head,
                accessories: [...rec.acc],
              },
            }
          : {}),
      });
    }
  }, [companionWallet.account, companionWallet.mode, companionWallet.signMessage]);

  // Keep Companion verified display name synced if live `usePlayerSnapshot` discovers a new LAU username
  useEffect(() => {
    const compCtrl = companionCtrlRef.current;
    const snap = companionIdentityState.snapshot;
    if (!compCtrl || !snap || !snap.username) return;
    compCtrl.setVerifiedIdentity({ displayName: snap.username });
  }, [companionIdentityState.snapshot]);

  // 1c. Live PulseChain TerritoryState → upgrade BarColumns skyscrapers & 3 Wells in-place!
  useEffect(() => {
    const live = territoryLive.state;
    const curLayout = layoutRef.current;
    const curHf = heightfieldRef.current;
    if (!curLayout || !curHf) return;
    if (live.qing !== curLayout.territory.address) return;

    const wellReadouts = buildWellReadouts(live);

    if (live.status !== "ok") {
      stageRef.current?.updateLiveTerritoryOverlay(null, wellReadouts);
      return;
    }

    // Trigger LAU username lookups for the top 16 live skyline leaders
    for (const row of live.board.slice(0, 16)) {
      lauResolverRef.current.record(row.wallet);
    }

    // Re-label live board with freshest chain-verified LAU names
    const reRanked = rankLiveBoard(live.board, {
      blockNumber: live.blockNumber !== null ? Number(live.blockNumber) : 0,
      myWallet: connectedWalletRef.current || null,
      resolveName: (w) => lauResolverRef.current.display(w),
    });

    // Upgrade CoreLayout with real-time chain-verified BarColumns & Development tier
    const liveDev = reRanked.liveDevelopment;
    const upgraded = buildCoreLayout(
      curLayout.territory,
      curLayout.params,
      curHf,
      liveDev,
      reRanked.barEntries,
    );
    layoutRef.current = upgraded;
    if (sitesRef.current) {
      territorySolidsRef.current = [...upgraded.solids, ...sitesRef.current.solids];
    } else {
      territorySolidsRef.current = upgraded.solids;
    }
    setLayout(upgraded);
    stageRef.current?.updateLiveTerritoryOverlay(upgraded, wellReadouts);
  }, [territoryLive.state, lauBoardTick]);

  // 2. Load static JSON snapshots once
  useEffect(() => {
    let cancelled = false;
    loadTerritoryRegistry()
      .then((reg) => {
        if (!cancelled) {
          registryRef.current = reg;
          setRegistry(reg);
          setRegistryLoaded(true);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Optional live `MAP.NewQing` catch-up scan from PulseChain (triggered in Field Explorer)
  const handleSyncNewQings = useCallback(async () => {
    const curReg = registryRef.current;
    if (!curReg) return;
    setSyncStatus({
      state: "syncing",
      headBlock: -1,
      addedCount: 0,
      error: "",
    });
    const res = await syncNewQingsFromPulseChain(curReg);
    if (res.registry !== curReg) {
      registryRef.current = res.registry;
      setRegistry(res.registry);
    }
    setSyncStatus({
      state: res.ok ? "ok" : "error",
      headBlock: res.headBlock,
      addedCount: res.addedCount,
      error: res.error,
    });
  }, []);

  // 3. Refresh live server/room telemetry via binary WS `S_INFO` first (zero CORS noise),
  //    falling back to public `/api/game-live` only on explicit refresh while offline.
  const refreshGameLive = useCallback(async (allowHttpFallback: boolean = false) => {
    const client = clientRef.current;
    if (client?.hasFeature("info")) {
      setLiveState((prev) => (prev.kind === "ok" ? prev : { kind: "loading" }));
      const info = await client.requestInfo();
      if (info) {
        setWsInfo(info);
        setLiveState({
          kind: "ok",
          data: {
            status: "online",
            server: info.server,
            live: {
              players: info.players,
              signedIn: info.signedIn,
              guests: Math.max(0, info.players - info.signedIn),
              connections: info.connections,
              uptimeS: info.uptimeS,
              rooms: info.rooms,
              boards: info.boards,
            },
          },
        });
        return;
      }
    }
    if (!allowHttpFallback) return;
    setLiveState((prev) => (prev.kind === "ok" ? prev : { kind: "loading" }));
    try {
      const data = await fetchGameLive({ timeoutMs: 8_000 });
      setLiveState({ kind: "ok", data });
    } catch (err) {
      setLiveState({
        kind: "error",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }, []);

  useEffect(() => {
    if (bootLoc.startOffline) return;
    const id = window.setInterval(() => {
      void refreshGameLive(false);
    }, 30_000);
    return () => window.clearInterval(id);
  }, [bootLoc.startOffline, refreshGameLive]);

  // 4. Initialize Live Binary `NetClient` & attach `PeerRegistry`
  useEffect(() => {
    const client = new NetClient({ autoReconnect: true });
    clientRef.current = client;
    const detachPeers = peerRegistryRef.current?.attach(client);

    const pushSystemSay = (text: string) => {
      setSayLines((prev) => [
        ...prev.slice(-79),
        {
          id: nextLineIdRef.current++,
          senderName: "server",
          senderWallet: "",
          isSelf: false,
          isSystem: true,
          text,
          tsMs: Date.now(),
        },
      ]);
    };

    const unsubs = [
      client.on("status", (next) => {
        setNetStatus(next);
        if (next === "offline") {
          setWelcome(null);
          setRttMs(null);
          setWsInfo(null);
          setSignedInWallet("");
          signedInWalletRef.current = "";
          setPeerCount(0);
          setTgLines([]);
          setOnlineRows([]);
          setOnlineStatus("idle");
          setOnlineError("");
          voiceEngineRef.current?.clearPeers();
          voiceEngineRef.current?.setCanTransmit(false);
          stageRef.current?.setPubTelegramState(false, null);
        }
      }),
      client.on("welcome", (w) => {
        // Detect server restart via boot ID change: live in-memory games are abandoned cleanly
        if (w.boot !== "" && lastServerBootRef.current !== "" && w.boot !== lastServerBootRef.current) {
          let abandonedAny = false;
          for (const nm of matchesRef.current.values()) {
            if (!nm.over() && !nm.m.abandoned && !nm.m.disputed) {
              nm.m.abandoned = true;
              nm.rec.status = "abandoned";
              abandonedAny = true;
            }
          }
          setInvitesMap((prev) => {
            const next: Record<string, CleanInvite> = {};
            for (const [k, inv] of Object.entries(prev)) {
              next[k] = inv.state === "pending" ? { ...inv, state: "expired" } : inv;
            }
            return next;
          });
          if (abandonedAny) {
            setMatchVersion((v) => v + 1);
            pushSystemSay("Game server restarted — active table matches were closed with nothing owed.");
          }
        }
        if (w.boot !== "") {
          lastServerBootRef.current = w.boot;
        }
        setWelcome(w);
        setTgLines([]);
        voiceEngineRef.current?.setVoiceRadius(w.voiceRadius);
        stageRef.current?.setPubTelegramState(w.features.includes("telegram"), null);
        if (w.features.includes("info")) {
          void client.requestInfo().then((info) => {
            if (info) setWsInfo(info);
          });
        }
        // Automatic default `C_AUTH` sign-in when a wallet is already connected/unlocked
        if (connectedWalletRef.current !== "" && client.wallet === "") {
          tryAutoSignInPlayer(client);
        }
      }),
      client.on("pong", ({ rttMs: rtt }) => setRttMs(rtt)),
      client.on("info", (info) => {
        setWsInfo(info);
        setLiveState({
          kind: "ok",
          data: {
            status: "online",
            server: info.server,
            live: {
              players: info.players,
              signedIn: info.signedIn,
              guests: Math.max(0, info.players - info.signedIn),
              connections: info.connections,
              uptimeS: info.uptimeS,
              rooms: info.rooms,
              boards: info.boards,
            },
          },
        });
      }),
      client.on("peerJoined", (peer) => {
        const compId = companionCtrlRef.current?.client.myId ?? -1;
        if (compId >= 0 && peer.id === compId) {
          peerRegistryRef.current?.setIgnoredPeerIds([compId]);
          setPeerCount(peerRegistryRef.current?.visiblePeerCount ?? Math.max(0, client.peers.size - 1));
          return;
        }
        setPeerCount(peerRegistryRef.current?.visiblePeerCount ?? client.peers.size);
        const peerName =
          peer.wallet !== "" && !peer.guest
            ? lauResolverRef.current.display(peer.wallet)
            : `guest #${peer.id}`;
        feedPerceptionRef.current({
          kind: "peer_joined",
          peerId: peer.id,
          peerName,
          ...(peer.wallet !== "" && !peer.guest ? { peerWallet: peer.wallet } : {}),
          guest: peer.guest || peer.wallet === "",
          roomLabel:
            activePlaceRef.current === "territory"
              ? (layoutRef.current?.territory.name ?? activeAddressRef.current)
              : activePlaceRef.current,
        });
      }),
      client.on("peerLeft", (id) => {
        voiceEngineRef.current?.removePeer(id);
        bumpCooldownRef.current.delete(id);
        setPeerCount(peerRegistryRef.current?.visiblePeerCount ?? client.peers.size);
      }),
      client.on("roomJoined", () => {
        voiceEngineRef.current?.clearPeers();
        bumpCooldownRef.current.clear();
        setPeerCount(peerRegistryRef.current?.visiblePeerCount ?? client.peers.size);
        if (client.hasFeature("info")) {
          void client.requestInfo().then((info) => {
            if (info) setWsInfo(info);
          });
        }
      }),
      client.on("voice", ({ id, codec, data }) => {
        if (peerRegistryRef.current?.isPeerIgnored(id)) return;
        const rawPeer = client.peers.get(id);
        const sampled = remotePeersRef.current.find((p) => p.id === id) ?? null;
        const walletAddr = rawPeer?.wallet ?? sampled?.wallet ?? "";
        const engine = voiceEngineRef.current;
        if (!engine) return;
        const res = engine.ingestRemoteVoice({
          peerId: id,
          wallet: walletAddr,
          codec,
          data,
          peerPos: sampled ? { x: sampled.x, y: sampled.y, z: sampled.z } : null,
        });
        if (res.rms > 0.001) {
          peerRegistryRef.current?.markPeerVoiceActive(id, performance.now());
        }
      }),
      client.on("bump", ({ targetId, yaw, level }) => {
        if (peerRegistryRef.current?.isPeerIgnored(targetId)) return;
        const dir = bumpDirFromYaw(yaw);
        if (targetId === client.myId) {
          const applied = playerSimRef.current.applyBumpStagger(
            dir.x,
            dir.z,
            level,
            performance.now(),
          );
          if (applied) {
            nudgeSocialRef.current("bumped");
            steeringRef.current.yieldToManualInput({
              x: playerSimRef.current.x,
              z: playerSimRef.current.z,
            });
            stageRef.current?.triggerBumpEffect({
              target: "local",
              x: playerSimRef.current.x,
              y: playerSimRef.current.y,
              z: playerSimRef.current.z,
              dirX: dir.x,
              dirZ: dir.z,
              level,
            });
          }
          return;
        }
        const hitPeer = remotePeersRef.current.find((p) => p.id === targetId);
        if (hitPeer) {
          stageRef.current?.triggerBumpEffect({
            target: targetId,
            x: hitPeer.x,
            y: hitPeer.y,
            z: hitPeer.z,
            dirX: dir.x,
            dirZ: dir.z,
            level,
          });
        }
      }),
      client.on("onlineList", ({ ok, rows, error }) => {
        if (ok) {
          for (const row of rows) {
            lauResolverRef.current.record(row.wallet);
          }
          setOnlineRows(rows);
          setOnlineStatus("ok");
          setOnlineError("");
        } else {
          setOnlineRows([]);
          setOnlineStatus("error");
          setOnlineError(error || "—");
        }
      }),
      client.on("invite", (inv) => {
        lauResolverRef.current.record(inv.from);
        lauResolverRef.current.record(inv.to);
        setInvitesMap((prev) => ({ ...prev, [inv.id]: inv }));

        const me = signedInWalletRef.current;
        if (inv.state === "accepted" && inv.game === JOIN_GAME && me !== "" && inv.to === me) {
          if (!handledJoinAcceptRef.current.has(inv.id)) {
            handledJoinAcceptRef.current.add(inv.id);
            const resolved = resolveJoinDestination(
              inv,
              (addr) => registryRef.current?.get(addr)?.name ?? null,
            );
            if (resolved.ok) {
              const sender = lauResolverRef.current.display(inv.from);
              pushSystemSay(`Joined ${sender} → warping to ${resolved.whereLabel}`);
              setInviteNotice(`Warping to ${resolved.whereLabel}…`);
              selectTerritoryRef.current(
                resolved.address,
                resolved.place === "territory" ? undefined : resolved.place,
              );
            } else {
              setInviteNotice(resolved.error);
              pushSystemSay(`Join warp blocked: ${resolved.error}`);
            }
          }
        } else if (inv.state === "accepted" && inv.game === JOIN_GAME && me !== "" && inv.from === me) {
          const guestName = lauResolverRef.current.display(inv.to);
          pushSystemSay(`${guestName} accepted your Join me invite and is on the way.`);
        } else if (inv.state === "pending" && inv.game === JOIN_GAME && me !== "" && inv.to === me) {
          const sender = lauResolverRef.current.display(inv.from);
          const terrName = registryRef.current?.get(inv.room)?.name ?? shortWallet(inv.room);
          const where = formatJoinWhere(terrName, inv.door, inv.room);
          pushSystemSay(`${sender} invites you to join them at ${where} (open Social [P]).`);
        } else if (
          inv.state === "pending" &&
          (inv.game === "pool" || inv.game === "cards") &&
          me !== "" &&
          inv.to === me
        ) {
          const sender = lauResolverRef.current.display(inv.from);
          const gameLabel = inv.game === "pool" ? "8-Ball Pool" : "Twenty-One";
          pushSystemSay(
            `${sender} challenges you to ${gameLabel}${inv.stake ? ` (${inv.stake} Ⓐ)` : ""} — open Social [P] to accept.`,
          );
        }
      }),
      client.on("match", (rawRec) => {
        const cleaned = cleanMatchRecord(rawRec);
        if (cleaned.id === "") return;
        for (const pw of cleaned.players) {
          if (pw !== "") lauResolverRef.current.record(pw);
        }
        let nm = matchesRef.current.get(cleaned.id);
        const fresh = nm === undefined;
        if (!nm) {
          nm = new NetMatch(cleaned);
          matchesRef.current.set(cleaned.id, nm);
        } else {
          for (let i = nm.rec.log.length; i < cleaned.log.length; i++) {
            nm.rec.log.push(cleaned.log[i]!);
          }
          nm.rec.status = cleaned.status;
          if (cleaned.result) nm.rec.result = cleaned.result;
        }
        // Always display chain-verified LAU names rather than raw server claims (AGENTS.md §3.3)
        nm.m.names[0] = lauResolverRef.current.display(nm.m.players[0]);
        nm.m.names[1] = lauResolverRef.current.display(nm.m.players[1]);

        if (cleaned.status === "disputed" && !nm.m.disputed) {
          nm.m.disputed = true;
          pushSystemSay(
            `Match #${cleaned.id}: tables replayed differently — disputed, nobody owes anything.`,
          );
        } else if (cleaned.status === "abandoned" && !nm.over() && !nm.m.abandoned) {
          nm.m.abandoned = true;
          pushSystemSay(`Match #${cleaned.id} was abandoned due to inactivity.`);
        } else if (cleaned.status === "over" && flagOf(cleaned.result?.["agreed"])) {
          nm.m.agreed = true;
        }

        setMatchVersion((v) => v + 1);
        void replayMatchRef.current(cleaned.id);

        const me = signedInWalletRef.current;
        if (
          fresh &&
          cleaned.status === "live" &&
          me !== "" &&
          nm.indexOf(me) >= 0 &&
          !autoOpenedMatchesRef.current.has(cleaned.id)
        ) {
          const ageMs = Date.now() - cleaned.created;
          if (ageMs < 120_000) {
            autoOpenedMatchesRef.current.add(cleaned.id);
            setSelectedMatchId(cleaned.id);
            if (!satMatchIdsRef.current.has(cleaned.id)) {
              satMatchIdsRef.current.add(cleaned.id);
              client.sendMove(cleaned.id, "sit");
            }
            if (nm.m.kind === "pool") {
              setPoolModalOpen(true);
            } else {
              setDuel21ModalOpen(true);
            }
          }
        }
      }),
      client.on("matchMove", ({ matchId, move }) => {
        const nm = matchesRef.current.get(matchId);
        const mv = parseMoveEntry(move);
        if (!nm || !mv) return;
        if (mv.seq === nm.rec.log.length + 1) {
          nm.rec.log.push(mv);
          void replayMatchRef.current(matchId);
        }
      }),
      client.on("refused", ({ what, error }) => {
        const msg = `Server refused ${what || "request"}: ${error || "—"}`;
        setInviteNotice(msg);
        pushSystemSay(msg);
        if (what === "move" && error === "No such game." && lastMoveMatchRef.current !== "") {
          const lost = matchesRef.current.get(lastMoveMatchRef.current);
          if (lost && !lost.over() && !lost.m.abandoned) {
            lost.m.abandoned = true;
            lost.rec.status = "abandoned";
            setMatchVersion((v) => v + 1);
          }
        }
      }),
      client.on("auth", ({ wallet, token }) => {
        autoSigningRef.current = false;
        autoAuthGuardRef.current.markSignedIn(wallet);
        setSignedInWallet(wallet);
        signedInWalletRef.current = wallet;
        setSigning(false);
        setAuthError("");
        if (token !== "") {
          saveAuthToken(client.url, wallet, token);
        }
        const rec = lauResolverRef.current.record(wallet);
        const tag = NetNames.tag(wallet, false, rec);
        stageRef.current?.setPlayerName(tag);
        client.setProfile({
          name: NetNames.shown(wallet, rec),
          head: appearanceRef.current.head,
          acc: [...appearanceRef.current.accessories],
          body: appearanceRef.current.body,
        });
        pushSystemSay(`Signed in as ${tag}`);
      }),
      client.on("authFailed", (reason) => {
        const lower = reason.toLowerCase();
        const activeW = connectedWalletRef.current;
        if (activeW !== "") {
          clearAuthToken(client.url, activeW);
        }
        // If a cached 24 h token expired or was rejected on reconnect, fall back ONCE
        // automatically to fresh EIP-191 sign-in (guarded against repeated prompts).
        if (
          activeW !== "" &&
          (lower.includes("token") || lower.includes("expired")) &&
          autoAuthGuardRef.current.shouldAutoSignIn({
            serverUrl: client.url || serverUrlRef.current || DEFAULT_SERVER_URL,
            walletAddress: activeW,
            isOnline: client.isOnline(),
            signedInWallet: signedInWalletRef.current || client.wallet,
            isSigning: client.isSigning(),
            isTokenPending: client.isTokenPending(),
          })
        ) {
          tryAutoSignInPlayer(client);
          return;
        }
        const wasAuto = autoSigningRef.current;
        autoSigningRef.current = false;
        setSigning(false);
        setAuthError(
          wasAuto && lower.includes("refused")
            ? "Auto sign-in declined — click Sign In anytime."
            : `Sign-in refused: ${reason}`,
        );
      }),
      client.on("chat", (ev) => {
        const cleanBody = NetProto.cleanText(ev.text, 200);
        if (cleanBody === "") return;
        const isSelf = ev.id === client.myId;
        const compCtrl = companionCtrlRef.current;
        const compId = compCtrl?.client.myId ?? -1;
        const compSignedW = compCtrl?.getSignedInWallet() ?? "";
        const isCompanionEcho =
          !isSelf &&
          ((compId >= 0 && ev.id === compId) ||
            (compSignedW !== "" && ev.wallet !== "" && ev.wallet.toLowerCase() === compSignedW));

        if (isSelf) {
          peerRegistryRef.current?.pushLocalSpeech(cleanBody, performance.now());
        }
        // SECURITY LAW (AGENTS.md §3.3): NEVER display untrusted ev.name!
        const senderName = isCompanionEcho
          ? `✦ ${compCtrl?.getDisplayTag() ?? "Companion"}`
          : ev.wallet !== ""
            ? lauResolverRef.current.display(ev.wallet)
            : `guest #${ev.id}`;
        setSayLines((prev) => [
          ...prev.slice(-79),
          {
            id: nextLineIdRef.current++,
            senderName,
            senderWallet: ev.wallet,
            isSelf,
            ...(isCompanionEcho ? { isCompanion: true } : {}),
            text: cleanBody,
            tsMs: Date.now(),
          },
        ]);
        // NEVER feed player's own chat OR Companion's own echoed S_CHAT into Companion perception!
        if (!isSelf && !isCompanionEcho) {
          feedPerceptionRef.current({
            kind: "nearby_say_chat",
            speakerName: senderName,
            ...(ev.wallet !== "" ? { speakerWallet: ev.wallet } : {}),
            text: cleanBody,
            roomLabel:
              activePlaceRef.current === "territory"
                ? (layoutRef.current?.territory.name ?? activeAddressRef.current)
                : activePlaceRef.current,
          });
        }
      }),
      client.on("notice", ({ text }) => {
        if (text !== "") {
          pushSystemSay(text);
        }
      }),
      client.on("event", (ev) => {
        const me = signedInWalletRef.current;
        const here = activeAddressRef.current;
        if (!isEventRelevant(ev, me, here)) return;
        const nowS = Date.now() / 1000;
        if (!eventGateRef.current.admit(dedupeKey(ev), nowS)) return;

        const text = NetEvents.format(ev, {
          me,
          name: (w) => lauResolverRef.current.display(w),
          place: (roomAddr) => registryRef.current?.get(roomAddr)?.name ?? shortWallet(roomAddr),
        });
        if (text === "") return;

        setActivityItems((prev) => [
          ...prev.slice(-14),
          {
            id: nextLineIdRef.current++,
            text,
            colorHex: eventColorHex(ev.k),
            createdAtMs: Date.now(),
          },
        ]);
      }),
      client.on("tgHistory", (lines) => {
        setTgLines(lines);
        const latest = lines.length > 0 ? lines[lines.length - 1]! : null;
        const speaker = latest
          ? NetTg.speaker(latest, (w) => lauResolverRef.current.display(w))
          : undefined;
        stageRef.current?.setPubTelegramState(client.hasTelegram(), latest, speaker);
      }),
      client.on("tgLine", (line) => {
        setTgLines((prev) => {
          const next = mergeTgLine(prev, line);
          const speaker = NetTg.speaker(line, (w) => lauResolverRef.current.display(w));
          stageRef.current?.setPubTelegramState(client.hasTelegram(), line, speaker);
          return next;
        });
      }),
      client.on("tgStatus", (st) => {
        if (!st.ok && st.error !== "") {
          setTgStatusNote(
            st.retryS > 0 ? `${st.error} (retry in ${st.retryS}s)` : st.error,
          );
        } else {
          setTgStatusNote("");
        }
      }),
    ];

    if (!bootLoc.startOffline) {
      const bootRoomKey =
        bootLoc.place === "pub"
          ? SUNNY_PUB_ROOM_KEY
          : bootLoc.place === "hall"
            ? hallRoomKey(bootLoc.address)
            : bootLoc.place === "arcade"
              ? arcadeRoomKey(bootLoc.address)
              : bootLoc.place === "void"
                ? VOID_ROOM_KEY
                : bootLoc.address;
      if (
        connectedWalletRef.current !== "" &&
        autoAuthGuardRef.current.canRestoreSavedToken(connectedWalletRef.current)
      ) {
        client.setSigner(connectedWalletRef.current, (msg) => walletSignMessageRef.current(msg));
        const savedTok = loadSavedAuthToken(DEFAULT_SERVER_URL, connectedWalletRef.current);
        if (savedTok !== "") {
          client.useToken(DEFAULT_SERVER_URL, savedTok);
        }
      }
      client.join(bootRoomKey, {
        name: "",
        head: DEFAULT_APPEARANCE.head,
        acc: [...DEFAULT_APPEARANCE.accessories],
        body: DEFAULT_APPEARANCE.body,
      });
      client.connect(DEFAULT_SERVER_URL);
    }

    return () => {
      detachPeers?.();
      for (const off of unsubs) off();
      client.disconnect();
      clientRef.current = null;
    };
  }, [bootLoc.address, bootLoc.place, bootLoc.startOffline, tryAutoSignInPlayer]);

  // 4b. Sync Guest Sidekick Companion controller lifecycle & online config (max 2 WS total!)
  useEffect(() => {
    const ctrl = companionCtrlRef.current;
    if (!ctrl) return;
    const unsub = ctrl.subscribe(() => {
      const snap = ctrl.getSnapshot();
      setCompanionSnap(snap);
      const echoId = ctrl.getSelfEchoPeerId(
        activePlaceRef.current === "pub"
          ? SUNNY_PUB_ROOM_KEY
          : activePlaceRef.current === "hall"
            ? hallRoomKey(activeAddressRef.current)
            : activePlaceRef.current === "arcade"
              ? arcadeRoomKey(activeAddressRef.current)
              : activePlaceRef.current === "void"
                ? VOID_ROOM_KEY
                : activeAddressRef.current,
      );
      peerRegistryRef.current?.setIgnoredPeerIds(echoId !== null ? [echoId] : []);
      if (clientRef.current) {
        setPeerCount(peerRegistryRef.current?.visiblePeerCount ?? clientRef.current.peers.size);
      }
    });
    return () => {
      unsub();
    };
  }, []);

  useEffect(() => {
    companionCtrlRef.current?.setOnlineConfig(onlineEnabled, serverUrl);
  }, [onlineEnabled, serverUrl]);

  useEffect(() => {
    // React 19 <StrictMode> runs unmount+remount on initial dev mount while keeping refs alive:
    // recreate audio engines if previously torn down and only dismiss WS #2 on cleanup.
    if (voiceEngineRef.current === null) {
      voiceEngineRef.current = new SpatialVoiceEngine({
        onEncodedFrame: (seq, codec, payload) => {
          clientRef.current?.sendVoice(seq, codec, payload);
        },
        onSpeakingChange: (tx) => {
          voiceTransmittingRef.current = tx;
        },
        onStateChange: (snap) => {
          setVoiceSnap(snap);
        },
      });
    }
    if (ambientSynthRef.current === null) {
      ambientSynthRef.current = new AmbientScoreSynth(
        () => voiceEngineRef.current?.ensureAudioContext() ?? Promise.resolve(null),
        (snap) => {
          setAmbientSnap(snap);
        },
      );
    }
    return () => {
      companionCtrlRef.current?.dismiss();
      ambientSynthRef.current?.destroy();
      ambientSynthRef.current = null;
      voiceEngineRef.current?.destroy();
      voiceEngineRef.current = null;
    };
  }, []);

  // 4c. Keep SpatialVoiceEngine transmit eligibility & AmbientScoreSynth scene synced
  useEffect(() => {
    voiceEngineRef.current?.setCanTransmit(netStatus === "online" && signedInWallet !== "");
  }, [netStatus, signedInWallet]);

  useEffect(() => {
    const synth = ambientSynthRef.current;
    if (!synth) return;
    if (activePlace === "pub") {
      synth.setScene({ mode: "pub", label: "Sunny's Pub" });
    } else if (activePlace === "void") {
      synth.setScene({ mode: "void", label: "The Void" });
    } else if (activePlace === "arcade") {
      synth.setScene({
        mode: "arcade",
        label: layout?.territory.name ? `${layout.territory.name} Arcade` : "Rave Arcade",
        raveStyle: activeInteriorSpec?.placeKind === "arcade" ? activeInteriorSpec.style : null,
      });
    } else if (activePlace === "hall") {
      synth.setScene({
        mode: "hall",
        label: layout?.territory.name ? `${layout.territory.name} Hall` : "QING Hall",
        params: layout?.params ?? null,
      });
    } else {
      synth.setScene({
        mode: "territory",
        label: layout?.territory.name ?? "Deep Field",
        params: layout?.params ?? null,
      });
    }
  }, [activePlace, activeInteriorSpec, layout]);

  // 5. Mount PixiJS v8 IsometricStage once
  useEffect(() => {
    const host = canvasHostRef.current;
    if (!host) return;

    const stage = new IsometricStage(host, DEFAULT_APPEARANCE, {
      onFrame: (dt) => {
        const place = activePlaceRef.current;
        const keys = keysRef.current;
        const touch = touchInputRef.current;
        let screenDx = touch.screenDx;
        let screenDy = touch.screenDy;
        if (keys.has("KeyW") || keys.has("ArrowUp")) screenDy -= 1;
        if (keys.has("KeyS") || keys.has("ArrowDown")) screenDy += 1;
        if (keys.has("KeyA") || keys.has("ArrowLeft")) screenDx -= 1;
        if (keys.has("KeyD") || keys.has("ArrowRight")) screenDx += 1;

        const worldDir = screenDirToWorldXZ(screenDx, screenDy);
        const hasManualKey = Math.abs(screenDx) > 1e-4 || Math.abs(screenDy) > 1e-4;
        const jumpPressed = jumpQueuedRef.current;
        jumpQueuedRef.current = false;

        let snap;
        if (place !== "territory") {
          const spec = activeInteriorSpecRef.current ?? pubSpecRef.current;
          const navCtx: SteeringNavContext = {
            solids: spec.solids,
            halfBound: spec.halfBound,
            circleBoundRadius: spec.circleBoundRadius,
            isInterior: true,
          };
          const steer = steeringRef.current.step(
            dt,
            { x: playerSimRef.current.x, z: playerSimRef.current.z },
            navCtx,
            hasManualKey,
            (peerId) => remotePeersRef.current.find((p) => p.id === peerId) ?? null,
          );
          stage.setAutopilotPath(steer.active ? steer.waypoints : []);

          snap = playerSimRef.current.step(
            dt,
            {
              moveDirX: steer.active ? steer.moveDirX : worldDir.dx,
              moveDirZ: steer.active ? steer.moveDirZ : worldDir.dz,
              sprint: steer.active
                ? steer.sprint
                : keys.has("ShiftLeft") || keys.has("ShiftRight") || touch.sprint,
              crouch: !steer.active && (keys.has("ControlLeft") || keys.has("ControlRight")),
              jumpPressed,
              speaking: voiceTransmittingRef.current,
            },
            FLAT_INTERIOR_GROUND,
            spec.solids,
            spec.halfBound,
            spec.circleBoundRadius,
          );

          const iz = interiorZoneAt(snap.x, snap.z, spec);
          const prev = nearPromptRef.current;
          if ((iz?.id ?? "") !== (prev?.interiorZone?.id ?? "") || prev?.source !== "interior") {
            const nextPrompt: ActivePrompt | null = iz
              ? {
                  keyHint: iz.keyHint,
                  prompt: iz.prompt,
                  source: "interior",
                  interiorZone: iz,
                }
              : null;
            nearPromptRef.current = nextPrompt;
            setNearPrompt(nextPrompt);
          }
        } else {
          const curLayout = layoutRef.current;
          const curHf = heightfieldRef.current;
          const curGround = groundQueryRef.current ?? curHf;
          if (!curLayout || !curHf || !curGround) return null;

          const navCtx: SteeringNavContext = {
            solids: territorySolidsRef.current,
            halfBound: HALF_M,
            roads: roadsRef.current,
            isInterior: false,
          };
          const steer = steeringRef.current.step(
            dt,
            { x: playerSimRef.current.x, z: playerSimRef.current.z },
            navCtx,
            hasManualKey,
            (peerId) => remotePeersRef.current.find((p) => p.id === peerId) ?? null,
          );
          stage.setAutopilotPath(steer.active ? steer.waypoints : []);

          snap = playerSimRef.current.step(
            dt,
            {
              moveDirX: steer.active ? steer.moveDirX : worldDir.dx,
              moveDirZ: steer.active ? steer.moveDirZ : worldDir.dz,
              sprint: steer.active
                ? steer.sprint
                : keys.has("ShiftLeft") || keys.has("ShiftRight") || touch.sprint,
              crouch: !steer.active && (keys.has("ControlLeft") || keys.has("ControlRight")),
              jumpPressed,
              speaking: voiceTransmittingRef.current,
            },
            curGround,
            territorySolidsRef.current,
            HALF_M,
          );

          // Seamless border crossing when walking across ±362 m into a neighbouring QING
          const curNeighbours = neighboursRef.current;
          const border = nearestBorder(snap.x, snap.z);
          const borderNeighbour = curNeighbours[border.side] ?? null;
          if (borderNeighbour && border.insideM <= 0.65) {
            initiateBorderCross(border.side, border.along, borderNeighbour, curLayout.territory.name);
          }

          // Proximity prompt priority: Core zones -> Outer sites -> Border gates
          const tz = zoneAt(snap.x, snap.z, curLayout);
          const oz = tz ? null : outerSiteZoneAt(snap.x, snap.z, sitesRef.current);
          const nearBorderGate = !tz && !oz && border.insideM <= 12.0;

          const prev = nearPromptRef.current;
          let nextPrompt: ActivePrompt | null = null;
          if (tz) {
            nextPrompt = {
              keyHint: tz.keyHint,
              prompt: tz.prompt,
              source: "territory",
              territoryZone: tz,
            };
          } else if (oz) {
            nextPrompt = {
              keyHint: oz.keyHint,
              prompt: oz.prompt,
              source: "outer_site",
              outerSiteZone: oz,
            };
          } else if (nearBorderGate) {
            const sideName = BORDER_SIDE_NAMES[border.side];
            nextPrompt = {
              keyHint: borderNeighbour ? "E" : "·",
              prompt: borderNeighbour
                ? `Cross ${sideName} border → ${formatQingDisplayName(borderNeighbour.territory)}`
                : `Edge of the map · no QING lies ${sideName}`,
              source: "border",
              borderInfo: {
                side: border.side,
                along: border.along,
                neighbour: borderNeighbour,
              },
            };
          }

          const prevKey =
            prev === null
              ? ""
              : `${prev.source}:${prev.territoryZone?.kind ?? ""}:${prev.territoryZone?.title ?? ""}:${prev.outerSiteZone?.kind ?? ""}:${prev.borderInfo?.side ?? ""}:${prev.borderInfo?.neighbour?.address ?? ""}`;
          const nextKey =
            nextPrompt === null
              ? ""
              : `${nextPrompt.source}:${nextPrompt.territoryZone?.kind ?? ""}:${nextPrompt.territoryZone?.title ?? ""}:${nextPrompt.outerSiteZone?.kind ?? ""}:${nextPrompt.borderInfo?.side ?? ""}:${nextPrompt.borderInfo?.neighbour?.address ?? ""}`;

          if (prevKey !== nextKey) {
            nearPromptRef.current = nextPrompt;
            setNearPrompt(nextPrompt);
          }
        }

        // Transmit exact Godot `(x, y, z)` + wire `yaw = atan2(dx, dz)` (`C_STATE`, 10 Hz / 1 Hz)
        clientRef.current?.sendState(
          { x: snap.x, y: snap.y, z: snap.z },
          snap.wireYaw,
          snap.flags,
          snap.anim,
        );

        // Step Guest Sidekick Companion 60 fps physical sim & secondary WebSocket heartbeat
        const curRoomKey =
          place === "pub"
            ? SUNNY_PUB_ROOM_KEY
            : place === "hall"
              ? hallRoomKey(activeAddressRef.current)
              : place === "arcade"
                ? arcadeRoomKey(activeAddressRef.current)
                : place === "void"
                  ? VOID_ROOM_KEY
                  : activeAddressRef.current;
        const compNav: SteeringNavContext =
          place !== "territory"
            ? {
                solids: (activeInteriorSpecRef.current ?? pubSpecRef.current).solids,
                halfBound: (activeInteriorSpecRef.current ?? pubSpecRef.current).halfBound,
                circleBoundRadius: (activeInteriorSpecRef.current ?? pubSpecRef.current)
                  .circleBoundRadius,
                isInterior: true,
              }
            : {
                solids: territorySolidsRef.current,
                halfBound: HALF_M,
                roads: roadsRef.current,
                isInterior: false,
              };
        const compGround: GroundHeightQuery =
          place !== "territory"
            ? FLAT_INTERIOR_GROUND
            : (groundQueryRef.current ?? heightfieldRef.current ?? FLAT_INTERIOR_GROUND);
        const compFrameCtx: CompanionFrameContext = {
          playerX: snap.x,
          playerY: snap.y,
          playerZ: snap.z,
          playerWireYaw: snap.wireYaw,
          playerQingAddress: activeAddressRef.current,
          playerQingName:
            layoutRef.current?.territory.name ??
            registryRef.current?.get(activeAddressRef.current)?.name ??
            shortWallet(activeAddressRef.current),
          playerPlace: place,
          playerRoomKey: curRoomKey,
          nav: compNav,
          ground: compGround,
        };
        const compStepSnap = companionCtrlRef.current?.step(dt, compFrameCtx) ?? null;

        // Deduplicate Companion's own echoed peer ID when both share the same server room
        const selfEchoId = companionCtrlRef.current?.getSelfEchoPeerId(curRoomKey) ?? null;
        peerRegistryRef.current?.setIgnoredPeerIds(selfEchoId !== null ? [selfEchoId] : []);

        const nowMs = performance.now();
        const remotePeers = peerRegistryRef.current?.sampleAll(nowMs, dt) ?? [];
        remotePeersRef.current = remotePeers;
        const localBubbles = peerRegistryRef.current?.sampleLocalBubbles(nowMs) ?? [];

        // Spatial WebAudio listener & peer positions in exact Godot world metres (AGENTS.md §3.9)
        voiceEngineRef.current?.updateSpatialPositions(
          { x: snap.x, y: snap.y, z: snap.z },
          remotePeers,
        );

        // Close-range player-to-peer bump detection (strictly feature-gated by `"bump"`, AGENTS.md §3.2)
        const netClient = clientRef.current;
        if (netClient?.hasFeature(BUMP_FEATURE) && remotePeers.length > 0 && !snap.staggering) {
          const hit = detectPeerBumpContact(
            { x: snap.x, y: snap.y, z: snap.z },
            { x: snap.vx, z: snap.vz },
            remotePeers,
            bumpCooldownRef.current,
            nowMs,
          );
          if (hit) {
            if (netClient.sendBump(hit.targetId, hit.yaw, hit.level)) {
              const targetPeer = remotePeers.find((p) => p.id === hit.targetId);
              if (targetPeer) {
                stage.triggerBumpEffect({
                  target: hit.targetId,
                  x: targetPeer.x,
                  y: targetPeer.y,
                  z: targetPeer.z,
                  dirX: hit.dir.x,
                  dirZ: hit.dir.z,
                  level: hit.level,
                });
              }
            }
          }
        }

        if (nowMs - lastTelemetrySyncRef.current > 100) {
          lastTelemetrySyncRef.current = nowMs;
          const deg = Math.round((((snap.wireYaw % TAU) + TAU) % TAU) * (180 / Math.PI)) % 360;
          setTelemetry({
            x: snap.x,
            y: snap.y,
            z: snap.z,
            yawRad: snap.wireYaw,
            yawDeg: deg,
            pose: snap.pose,
            speed: snap.speed,
            onFloor: snap.onFloor,
            moveTarget: snap.moveTarget,
          });
          setAudioRoomPeers(peerRegistryRef.current?.listVisiblePeers(nowMs) ?? []);
          setMinimapPeers(
            remotePeers.map((p) => ({
              id: p.id,
              x: p.x,
              z: p.z,
              guest: p.guest,
              label: p.tagText,
            })),
          );
          if (compStepSnap && compStepSnap.summoned && compStepSnap.sameRoomAsPlayer) {
            setMinimapCompanion({
              x: compStepSnap.x,
              z: compStepSnap.z,
              label: `✦ ${compStepSnap.displayTag} (${compStepSnap.behaviorMode})`,
            });
          } else {
            setMinimapCompanion(null);
          }
        }

        return {
          x: snap.x,
          y: snap.y,
          z: snap.z,
          groundY: snap.groundY,
          wireYaw: snap.wireYaw,
          pose: snap.pose,
          animFrame: snap.animFrame,
          speaking: snap.speaking,
          moveTarget: snap.moveTarget,
          bubbles: localBubbles,
          remotePeers,
          companion:
            compStepSnap && compStepSnap.summoned && compStepSnap.sameRoomAsPlayer
              ? {
                  name: compStepSnap.displayTag,
                  appearance: compStepSnap.appearance,
                  x: compStepSnap.x,
                  y: compStepSnap.y,
                  z: compStepSnap.z,
                  groundY: compStepSnap.groundY,
                  wireYaw: compStepSnap.wireYaw,
                  pose: compStepSnap.pose,
                  animFrame: compStepSnap.animFrame,
                  bubbles: compStepSnap.bubbles,
                  steeringWaypoints: compStepSnap.steeringWaypoints,
                }
              : null,
        };
      },
      onTerrainClick: (world) => {
        setActiveCard(null);
        steeringRef.current.yieldToManualInput({
          x: playerSimRef.current.x,
          z: playerSimRef.current.z,
        });
        playerSimRef.current.setMoveTarget(world.x, world.z);
      },
      onInteriorInteractiveClick: (target) => {
        if (target === "telegram_tv") {
          setActiveCard(null);
          setChainDrawer(null);
          setTvDrawerOpen(true);
        } else if (target === "bar_menu") {
          setTvDrawerOpen(false);
          setChainDrawer(null);
          setActiveCard(null);
          setSwapDeskOpen(false);
          stageRef.current?.triggerSunnySay(
            "What'll it be? Every pour is a real AFFECTION call on PulseChain.",
            7.0,
          );
          setActionDesk({ kind: "sunny_bar", qingAddress: SUNFLOWER_QING as Address });
        } else if (target === "hall_board") {
          const spec = activeInteriorSpecRef.current;
          setActiveCard(null);
          setTvDrawerOpen(false);
          setChainDrawer({
            kind: "board",
            title:
              spec && spec.placeKind === "hall"
                ? `${spec.territoryName} · The Room`
                : "QING Hall · The Room",
            feed: chainFeedRef.current,
          });
        } else if (target === "void_monolith") {
          setActiveCard(null);
          setTvDrawerOpen(false);
          setChainDrawer({
            kind: "board",
            title: "The Void · Fomalhaute Global Log",
            feed: chainFeedRef.current,
          });
        } else if (target === "void_seal") {
          setActiveCard(null);
          setTvDrawerOpen(false);
          setChainDrawer({ kind: "seal" });
        } else if (target === "void_terminal") {
          setActiveCard(null);
          setTvDrawerOpen(false);
          setChainDrawer({ kind: "scenes" });
        }
      },
      onZoomChange: (z) => setZoom(z),
      onHoverHint: (hint) => setHoverHint(hint),
    });

    stageRef.current = stage;
    let alive = true;
    void stage.init().then(() => {
      if (!alive) return;
      if (activePlaceRef.current !== "territory" && activeInteriorSpecRef.current) {
        const spec = activeInteriorSpecRef.current;
        playerSimRef.current.spawnAt(
          spec.spawn.x,
          spec.spawn.z,
          FLAT_INTERIOR_GROUND,
          spec.spawn.wireYaw,
        );
        const params = layoutRef.current?.params ?? null;
        stage.loadInterior(spec, params);
        if (spec.placeKind === "hall" || spec.placeKind === "void") {
          stage.setInteriorChainFeed(chainFeedRef.current);
        }
      } else if (activePlaceRef.current === "pub") {
        activeInteriorSpecRef.current = pubSpecRef.current;
        playerSimRef.current.spawnAt(
          PUB_SPAWN.x,
          PUB_SPAWN.z,
          FLAT_INTERIOR_GROUND,
          PUB_SPAWN.wireYaw,
        );
        stage.loadInterior(pubSpecRef.current);
      } else if (layoutRef.current && heightfieldRef.current) {
        stage.loadTerritory(
          layoutRef.current,
          heightfieldRef.current,
          sitesRef.current,
          roadsRef.current,
          neighboursRef.current,
        );
      }
    });

    return () => {
      alive = false;
      stage.destroy();
      stageRef.current = null;
    };
  }, []);

  // Sync live avatar customizations straight into PixiJS stage & broadcast `C_PROFILE`
  const handleAppearanceChange = useCallback(
    (next: AvatarAppearance) => {
      appearanceCustomizedRef.current = true;
      setAppearance(next);
      clientRef.current?.setProfile(buildLocalProfile(next));
    },
    [buildLocalProfile],
  );

  useEffect(() => {
    stageRef.current?.setAppearance(appearance);
  }, [appearance]);

  // 6. Compute/load territory heightfield + build Core Layout whenever activeAddress changes
  useEffect(() => {
    const reg = registryRef.current;
    if (!registryLoaded || !reg) return;
    const record = reg.get(activeAddress) ?? reg.get(ILLINOIS_QING);
    if (!record) {
      setLoadError(`Territory not found: ${activeAddress}`);
      return;
    }
    if (loadedTerritoryAddrRef.current === record.address && pendingPlaceEntryRef.current === null) {
      return;
    }

    let cancelled = false;
    setLoadError(null);
    setActiveCard(null);
    setTvDrawerOpen(false);
    setChainDrawer(null);
    setActionDesk(null);
    setSwapDeskOpen(false);
    setLoadingMsg(`Shaping ${record.name}…`);
    setLoadProgress(0.05);

    void loadTerritoryHeightfield(record, {
      samples: SAMPLES,
      onProgress: (p) => {
        if (!cancelled) setLoadProgress(p);
      },
    })
      .then((res) => {
        if (cancelled) return;
        const latestReg = registryRef.current ?? reg;
        const params = DeepField.forTerritory(record);
        const curLive = territoryLiveRef.current;
        const liveMatches = curLive.status === "ok" && curLive.qing === record.address;
        const dev = liveMatches && curLive.liveDevelopment
          ? curLive.liveDevelopment
          : latestReg.getDevelopment(record.address);
        const built = buildCoreLayout(
          record,
          params,
          res.heightfield,
          dev,
          liveMatches ? curLive.barEntries : undefined,
        );
        const solvedSites = solveTerritorySites(res.heightfield, dev, record.name);
        const solvedNeighbours = findNeighbours(record, latestReg.all());
        const solvedRoads = buildTerritoryRoadNetwork(
          (x, z) => res.heightfield.heightAt(x, z),
          solvedSites,
          solvedNeighbours,
        );
        const groundQuery = createTerritoryGroundQuery(res.heightfield, solvedSites);
        const combinedSolids: SolidShape[] = [...built.solids, ...solvedSites.solids];

        loadedTerritoryAddrRef.current = record.address;
        layoutRef.current = built;
        heightfieldRef.current = res.heightfield;
        sitesRef.current = solvedSites;
        roadsRef.current = solvedRoads;
        neighboursRef.current = solvedNeighbours;
        groundQueryRef.current = groundQuery;
        territorySolidsRef.current = combinedSolids;

        setLayout(built);
        setHeightfield(res.heightfield);
        setSites(solvedSites);
        setRoads(solvedRoads);
        setNeighbours(solvedNeighbours);
        setLoadingMsg("");
        setLoadProgress(1);
        setTerrainTelemetry({
          label: record.name,
          source: res.fromCache,
          elapsedMs: res.elapsedMs,
          coreHeight: res.heightfield.coreHeight,
          samples: res.heightfield.n,
        });

        const pendingPlace = pendingPlaceEntryRef.current;
        if (pendingPlace !== null) {
          pendingPlaceEntryRef.current = null;
          if (pendingPlace !== "pub" || record.address === SUNFLOWER_QING) {
            enterInteriorPlace(pendingPlace, record);
            return;
          }
        }

        activeInteriorSpecRef.current = null;
        setActiveInteriorSpec(null);
        activePlaceRef.current = "territory";
        setActivePlace("territory");

        let customBanner: { eyebrow: string; title: string } | undefined;
        const borderArr = pendingBorderArrivalRef.current;
        const returnSpot = pendingReturnSpotRef.current;
        pendingReturnSpotRef.current = "arrival";
        const initSite = initialSiteSpawnRef.current;
        initialSiteSpawnRef.current = null;

        if (borderArr && borderArr.targetAddress === record.address) {
          pendingBorderArrivalRef.current = null;
          const landing = borderArrival(borderArr.side, borderArr.along, BORDER_ARRIVAL_INSET_M);
          playerSimRef.current.spawnAt(landing.x, landing.z, groundQuery, landing.wireYaw);
          customBanner = {
            eyebrow: `CROSSED ${BORDER_SIDE_NAMES[landing.entrySide].toUpperCase()} BORDER FROM ${borderArr.fromName.toUpperCase()}`,
            title: record.name,
          };
        } else if (returnSpot === "room_door") {
          playerSimRef.current.spawnAt(0.0, 7.2, groundQuery, 0.0);
        } else if (returnSpot === "void_monolith") {
          const vx = VOID_MONOLITH_XZ.x + 2.2;
          const vz = VOID_MONOLITH_XZ.z - 1.5;
          playerSimRef.current.spawnAt(vx, vz, groundQuery, Math.atan2(-vx, -vz));
        } else if (returnSpot === "arcade_door") {
          const door = arcadeDoorXZ();
          playerSimRef.current.spawnAt(
            door.x,
            door.z,
            groundQuery,
            Math.atan2(-door.x, -door.z),
          );
        } else if (initSite) {
          if (initSite === "fair") {
            playerSimRef.current.spawnAt(solvedSites.fair.x, solvedSites.fair.z + 18, groundQuery, Math.PI);
          } else if (initSite === "garage") {
            playerSimRef.current.spawnAt(solvedSites.garage.x, solvedSites.garage.z, groundQuery, Math.PI);
          } else if (initSite === "landmark" && solvedSites.landmark.built) {
            playerSimRef.current.spawnAt(solvedSites.landmark.x, solvedSites.landmark.z + 24, groundQuery, Math.PI);
          } else if (initSite === "ring" && solvedSites.ring.built) {
            playerSimRef.current.spawnAt(solvedSites.ring.x, solvedSites.ring.z, groundQuery, Math.PI);
          } else if (initSite === "swap") {
            playerSimRef.current.spawnAt(
              solvedSites.swapHall.x + solvedSites.swapHall.fwdX * 12,
              solvedSites.swapHall.z + solvedSites.swapHall.fwdZ * 12,
              groundQuery,
              Math.atan2(-solvedSites.swapHall.fwdX, -solvedSites.swapHall.fwdZ),
            );
          } else if (
            initSite === "border_n" ||
            initSite === "border_e" ||
            initSite === "border_s" ||
            initSite === "border_w"
          ) {
            const side = initSite.slice(7) as BorderSide;
            const g = borderGatePoint(side, BORDER_GATE_DIST_M - 8);
            playerSimRef.current.spawnAt(g.x, g.z, groundQuery, Math.atan2(g.x, g.z));
          } else {
            playerSimRef.current.spawnAtArrival(groundQuery);
          }
        } else {
          playerSimRef.current.spawnAtArrival(groundQuery);
        }

        stageRef.current?.loadTerritory(
          built,
          res.heightfield,
          solvedSites,
          solvedRoads,
          solvedNeighbours,
        );
        if (curLive.qing === record.address) {
          stageRef.current?.updateLiveTerritoryOverlay(null, buildWellReadouts(curLive));
        }
        showArrivalBanner(customBanner);

        const client = clientRef.current;
        if (client) {
          client.join(record.address, buildLocalProfile(appearanceRef.current));
        }
        feedPerceptionRef.current({
          kind: "location_changed",
          qingName: record.name,
          place: "territory",
          tierName: dev.tierName,
          ...(curLive.status === "ok" && curLive.qing === record.address && curLive.omega !== null
            ? { omegaText: formatDecimalGroup(curLive.omega) }
            : {}),
        });
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadingMsg("");
          setLoadError(err instanceof Error ? err.message : String(err));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [registryLoaded, activeAddress, buildLocalProfile, enterInteriorPlace, showArrivalBanner]);

  const handleSelectTerritory = useCallback(
    (address: string, place?: PlaceKind) => {
      setOpenPanel("none");
      setExplorerOpen(false);
      const norm = address.trim().toLowerCase();

      if (place === "void" || norm === VOID_CONTRACT_ADDRESS) {
        enterInteriorPlace("void");
        return;
      }

      if (place === "pub") {
        if (activeAddressRef.current === SUNFLOWER_QING && layoutRef.current) {
          enterInteriorPlace("pub", layoutRef.current.territory);
        } else {
          pendingPlaceEntryRef.current = "pub";
          loadedTerritoryAddrRef.current = "";
          setActiveAddress(SUNFLOWER_QING);
        }
        return;
      }

      if (place === "hall" || place === "arcade") {
        if (activeAddressRef.current === norm && layoutRef.current) {
          enterInteriorPlace(place, layoutRef.current.territory);
        } else {
          pendingPlaceEntryRef.current = place;
          loadedTerritoryAddrRef.current = "";
          setActiveAddress(norm);
        }
        return;
      }

      pendingPlaceEntryRef.current = null;
      if (activePlaceRef.current !== "territory" && norm === activeAddressRef.current) {
        exitInteriorPlace();
        return;
      }
      activeInteriorSpecRef.current = null;
      setActiveInteriorSpec(null);
      activePlaceRef.current = "territory";
      setActivePlace("territory");
      loadedTerritoryAddrRef.current = "";
      setActiveAddress(norm);
    },
    [enterInteriorPlace, exitInteriorPlace],
  );
  selectTerritoryRef.current = handleSelectTerritory;

  const handleInteract = useCallback(() => {
    const prompt = nearPromptRef.current;
    if (!prompt) return;

    if (prompt.source === "interior" && prompt.interiorZone) {
      const iz = prompt.interiorZone;
      const spec = activeInteriorSpecRef.current ?? pubSpecRef.current;
      if (iz.kind === "place_exit") {
        exitInteriorPlace();
        return;
      }
      if (iz.kind === "telegram_tv") {
        setActiveCard(null);
        setChainDrawer(null);
        setTvDrawerOpen(true);
        return;
      }
      if (iz.kind === "hall_board") {
        setActiveCard(null);
        setTvDrawerOpen(false);
        setChainDrawer({
          kind: "board",
          title:
            spec.placeKind === "hall" ? `${spec.territoryName} · The Room` : "QING Hall · The Room",
          feed: chainFeedRef.current,
        });
        return;
      }
      if (iz.kind === "hall_cipher") {
        const rec = layoutRef.current?.territory ?? registryRef.current?.get(activeAddressRef.current);
        if (rec) {
          setActiveCard(null);
          setTvDrawerOpen(false);
          setChainDrawer({ kind: "cipher", territory: rec });
        }
        return;
      }
      if (iz.kind === "void_monolith") {
        setActiveCard(null);
        setTvDrawerOpen(false);
        setChainDrawer({
          kind: "board",
          title: "The Void · Fomalhaute Global Log",
          feed: chainFeedRef.current,
        });
        return;
      }
      if (iz.kind === "void_seal") {
        setActiveCard(null);
        setTvDrawerOpen(false);
        setChainDrawer({ kind: "seal" });
        return;
      }
      if (iz.kind === "void_terminal") {
        setActiveCard(null);
        setTvDrawerOpen(false);
        setChainDrawer({ kind: "scenes" });
        return;
      }
      if (iz.kind === "bar_menu") {
        setActiveCard(null);
        setTvDrawerOpen(false);
        setChainDrawer(null);
        setSwapDeskOpen(false);
        stageRef.current?.triggerSunnySay(
          "AFFECTION on tap! Pi Shot, Alpha Sour, or The House Su — take your pick.",
          7.0,
        );
        setActionDesk({ kind: "sunny_bar", qingAddress: SUNFLOWER_QING as Address });
        return;
      }
      if (iz.kind === "pub_pool" || iz.kind === "arcade_pool") {
        setActiveCard(null);
        setTvDrawerOpen(false);
        setChainDrawer(null);
        setActionDesk(null);
        setSwapDeskOpen(false);
        setOpenPanel("none");
        const me = signedInWalletRef.current;
        for (const nm of matchesRef.current.values()) {
          if (
            nm.m.kind === "pool" &&
            !nm.over() &&
            !nm.m.abandoned &&
            me !== "" &&
            nm.indexOf(me) >= 0
          ) {
            setSelectedMatchId(nm.id());
            if (!satMatchIdsRef.current.has(nm.id())) {
              satMatchIdsRef.current.add(nm.id());
              clientRef.current?.sendMove(nm.id(), "sit");
            }
            break;
          }
        }
        setPoolModalOpen(true);
        return;
      }
      if (iz.kind === "pub_cards" || iz.kind === "arcade_cards") {
        setActiveCard(null);
        setTvDrawerOpen(false);
        setChainDrawer(null);
        setActionDesk(null);
        setSwapDeskOpen(false);
        setOpenPanel("none");
        const me = signedInWalletRef.current;
        for (const nm of matchesRef.current.values()) {
          if (
            nm.m.kind === "cards" &&
            !nm.over() &&
            !nm.m.abandoned &&
            me !== "" &&
            nm.indexOf(me) >= 0
          ) {
            setSelectedMatchId(nm.id());
            if (!satMatchIdsRef.current.has(nm.id())) {
              satMatchIdsRef.current.add(nm.id());
              clientRef.current?.sendMove(nm.id(), "sit");
            }
            break;
          }
        }
        setDuel21ModalOpen(true);
        return;
      }
      if (iz.kind === "pub_cabinet" || iz.kind === "arcade_cabinet" || iz.kind === "arcade_credits") {
        setActiveCard(null);
        setTvDrawerOpen(false);
        setChainDrawer(null);
        setActionDesk(null);
        setSwapDeskOpen(false);
        setOpenPanel("none");
        setArcadeModalState({
          open: true,
          gameId: iz.kind === "arcade_credits" ? "" : (iz.meta ?? "void_lanes"),
          tab: iz.kind === "arcade_credits" ? "daily" : "play",
        });
        return;
      }
      setActiveCard(
        buildInteriorCard(iz, spec, chainFeedRef.current, territoryLiveRef.current, () => {
          setActiveCard(null);
          setGateDrawerTab("territory");
          setOpenPanel("gate");
        }),
      );
      return;
    }

    if (prompt.source === "outer_site" && prompt.outerSiteZone) {
      if (prompt.outerSiteZone.kind === "swap_hall") {
        setActiveCard(null);
        setActionDesk(null);
        setChainDrawer(null);
        setTvDrawerOpen(false);
        setSwapDeskOpen(true);
        return;
      }
      const curLayout = layoutRef.current;
      const curSites = sitesRef.current;
      if (curLayout && curSites) {
        setActiveCard(buildOuterSiteCard(prompt.outerSiteZone.kind, curSites, curLayout));
      }
      return;
    }

    if (prompt.source === "border" && prompt.borderInfo) {
      const { side, along, neighbour } = prompt.borderInfo;
      const curLayout = layoutRef.current;
      if (neighbour && curLayout) {
        setActiveCard({
          title: `${BORDER_SIDE_NAMES[side].toUpperCase()} Border · ${formatQingDisplayName(neighbour.territory)}`,
          badge: `${neighbour.territory.symbol || "QING"} · CHEBYSHEV`,
          lines: [
            `Nearest QING ${BORDER_SIDE_NAMES[side]} in HECKE's 256-bit (lat, lon) plane.`,
            `Raw offset: Δlat ${formatSignedBigIntShort(neighbour.dlat)}, Δlon ${formatSignedBigIntShort(neighbour.dlon)} units.`,
            `Crossing lands you at ±356 m on ${neighbour.territory.name}'s opposite edge.`,
          ],
          note: "You can also walk straight across the border at ±362 m to cross seamlessly.",
          actionLabel: `Cross into ${neighbour.territory.name}`,
          onAction: () => {
            initiateBorderCross(side, along, neighbour, curLayout.territory.name);
          },
        });
      }
      return;
    }

    const zone = prompt.territoryZone;
    const curLayout = layoutRef.current;
    if (!zone || !curLayout) return;

    if (zone.kind === "pub") {
      enterInteriorPlace("pub", curLayout.territory);
      return;
    }
    if (zone.kind === "room") {
      enterInteriorPlace("hall", curLayout.territory);
      return;
    }
    if (zone.kind === "arcade") {
      enterInteriorPlace("arcade", curLayout.territory);
      return;
    }
    if (zone.kind === "void") {
      enterInteriorPlace("void", curLayout.territory);
      return;
    }
    if (zone.kind === "su") {
      setActiveCard(null);
      setSwapDeskOpen(false);
      setChainDrawer(null);
      setTvDrawerOpen(false);
      setActionDesk({
        kind: "su",
        pylonSide: zone.title.includes("Cone") ? "cone" : "rod",
        pylonTitle: zone.title,
      });
      return;
    }
    if (zone.kind === "beat") {
      stageRef.current?.triggerHeartBeat();
      setActiveCard(null);
      setSwapDeskOpen(false);
      setChainDrawer(null);
      setTvDrawerOpen(false);
      setActionDesk({ kind: "beat" });
      return;
    }
    setActiveCard(
      buildTerritoryCard(
        zone,
        curLayout,
        territoryLiveRef.current,
        () => {
          setActiveCard(null);
          setGateDrawerTab("territory");
          setOpenPanel("gate");
        },
        () => {
          setActiveCard(null);
          setOnboardingOpen(true);
        },
      ),
    );
  }, [enterInteriorPlace, exitInteriorPlace, initiateBorderCross]);

  // 7. Global keyboard shortcuts & movement bindings
  useEffect(() => {
    const isTypingTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || target.isContentEditable;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (
        explorerOpenRef.current ||
        pendingApprovalRef.current ||
        onboardingOpenRef.current ||
        gameModalOpenRef.current
      ) {
        return;
      }
      if (e.code === "Escape") {
        setOpenPanel("none");
        setActiveCard(null);
        setTvDrawerOpen(false);
        setChainDrawer(null);
        setActionDesk(null);
        setSwapDeskOpen(false);
        return;
      }
      if (isTypingTarget(e.target)) return;

      if (
        e.code === "ArrowUp" ||
        e.code === "ArrowDown" ||
        e.code === "ArrowLeft" ||
        e.code === "ArrowRight" ||
        e.code === "Space"
      ) {
        e.preventDefault();
      }

      keysRef.current.add(e.code);

      if (e.repeat) return;

      if (e.code === "KeyT") {
        e.preventDefault();
        setChatFocusSignal((n) => n + 1);
      } else if (e.code === "Space") {
        jumpQueuedRef.current = true;
      } else if (e.code === "Digit1") {
        playerSimRef.current.toggleDance();
      } else if (e.code === "KeyE") {
        handleInteract();
      } else if (e.code === "KeyC") {
        stageRef.current?.recenterCamera();
      } else if (e.code === "KeyN") {
        setMinimapOpen((v) => !v);
      } else if (e.code === "KeyF") {
        setOpenPanel("none");
        setExplorerOpen((v) => {
          const next = !v;
          if (next) void refreshGameLive();
          return next;
        });
      } else if (e.code === "KeyM") {
        setOpenPanel((cur) => {
          const next = cur === "warp" ? "none" : "warp";
          if (next === "warp") void refreshGameLive();
          return next;
        });
      } else if (e.code === "KeyG") {
        setOpenPanel((cur) => (cur === "gate" ? "none" : "gate"));
      } else if (e.code === "KeyK") {
        setOpenPanel((cur) => (cur === "agent" ? "none" : "agent"));
      } else if (e.code === "KeyP") {
        setOpenPanel((cur) => {
          const next = cur === "social" ? "none" : "social";
          if (next === "social" && clientRef.current?.isOnline() && clientRef.current.wallet !== "") {
            setOnlineStatus("loading");
            clientRef.current.requestOnline();
          }
          return next;
        });
      } else if (e.code === "KeyV") {
        const eng = voiceEngineRef.current;
        if (eng) {
          const st = eng.getSnapshot();
          if (st.micStatus === "ready") {
            eng.setPttHeld(true);
          } else {
            // Open Audio controls so the user explicitly enables mic (zero surprise permission prompts)
            setOpenPanel("audio");
          }
        }
      } else if (e.code === "Equal" || e.code === "NumpadAdd") {
        stageRef.current?.adjustZoom(0.2);
      } else if (e.code === "Minus" || e.code === "NumpadSubtract") {
        stageRef.current?.adjustZoom(-0.2);
      } else if (e.code === "Digit0") {
        stageRef.current?.setZoom(1.0);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      keysRef.current.delete(e.code);
      if (e.code === "KeyV") {
        voiceEngineRef.current?.setPttHeld(false);
      }
    };

    const onBlur = () => {
      keysRef.current.clear();
      voiceEngineRef.current?.setPttHeld(false);
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [handleInteract, refreshGameLive]);

  // 8. Unified Game-Server Sign-In (`C_AUTH`, works across Modes A, B & C via `wallet.signMessage`)
  const handleSignInServer = useCallback(async () => {
    const client = clientRef.current;
    if (!client || !client.isOnline()) {
      setAuthError("Connect to the game server before signing in.");
      return;
    }
    const addrLower = wallet.account?.toLowerCase() ?? "";
    if (addrLower === "") {
      setOpenPanel("wallet");
      return;
    }
    autoAuthGuardRef.current.markManualSignIn(addrLower);
    autoSigningRef.current = false;
    client.setSigner(addrLower, (msg) => wallet.signMessage(msg));
    setAuthError("");
    setSigning(true);
    const sent = await client.signIn();
    if (!sent && !client.isSigning() && client.wallet === "") {
      setSigning(false);
    }
  }, [wallet]);

  const handleSignOutServer = useCallback(() => {
    const prev = connectedWalletRef.current;
    const client = clientRef.current;
    autoSigningRef.current = false;
    if (prev !== "") {
      autoAuthGuardRef.current.markExplicitSignOut(prev);
    }
    if (prev !== "" && client) {
      clearAuthToken(client.url || serverUrlRef.current, prev);
    }
    signedInWalletRef.current = "";
    setSignedInWallet("");
    setAuthError("");

    if (client) {
      const url = client.url || serverUrlRef.current || DEFAULT_SERVER_URL;
      client.useToken(url, "");
      client.setSigner("", null);
      if (onlineEnabled) {
        client.disconnect();
        client.join(activeRoomKey, buildLocalProfile(appearanceRef.current));
        client.connect(url);
      }
    }
  }, [activeRoomKey, buildLocalProfile, onlineEnabled]);

  const handleToggleOnline = useCallback(() => {
    const client = clientRef.current;
    if (!client) return;
    if (onlineEnabled || netStatus !== "offline") {
      setOnlineEnabled(false);
      client.setAutoReconnect(false);
      client.disconnect();
    } else {
      setOnlineEnabled(true);
      client.setAutoReconnect(true);
      const url = serverUrl.trim() || DEFAULT_SERVER_URL;
      const w = connectedWalletRef.current;
      if (w !== "" && autoAuthGuardRef.current.canRestoreSavedToken(w)) {
        const savedTok = loadSavedAuthToken(url, w);
        if (savedTok !== "") {
          client.useToken(url, savedTok);
        }
      }
      client.join(activeRoomKey, buildLocalProfile(appearanceRef.current));
      client.connect(url);
    }
  }, [activeRoomKey, buildLocalProfile, netStatus, onlineEnabled, serverUrl]);

  const handlePingInfo = useCallback(() => {
    const client = clientRef.current;
    if (!client || !client.isOnline()) return;
    client.sendPing();
    void client.requestInfo().then((info) => {
      if (info) setWsInfo(info);
    });
  }, []);

  const handleClearCache = useCallback(async () => {
    await clearHeightfieldCache();
    setTerrainTelemetry(null);
  }, []);

  const handleSendSay = useCallback((text: string): boolean => {
    const client = clientRef.current;
    if (!client || !client.isOnline() || client.wallet === "") return false;
    return client.sendChat(text);
  }, []);

  const handleSendTelegram = useCallback((text: string): boolean => {
    const client = clientRef.current;
    if (!client || !client.hasTelegram() || client.wallet === "") return false;
    return client.sendTg(text);
  }, []);

  const handleRequestSignInFromChat = useCallback(() => {
    if (connectedWalletRef.current !== "" && netStatus === "online") {
      void handleSignInServer();
    } else {
      setOpenPanel("wallet");
    }
  }, [handleSignInServer, netStatus]);

  const handleRefreshOnline = useCallback(() => {
    const client = clientRef.current;
    const blocker = inviteBlocker({
      isOnline: client?.isOnline() ?? false,
      hasInvitesFeature: client?.hasFeature(INVITES_FEATURE) ?? false,
      signedInWallet: signedInWalletRef.current,
    });
    if (blocker !== "" || !client) {
      setOnlineStatus("idle");
      return;
    }
    setOnlineStatus("loading");
    setOnlineError("");
    client.requestOnline();
  }, []);

  const handleSendJoinInvite = useCallback(
    (targetWallet: string) => {
      const client = clientRef.current;
      const blocker = inviteBlocker({
        isOnline: client?.isOnline() ?? false,
        hasInvitesFeature: client?.hasFeature(INVITES_FEATURE) ?? false,
        signedInWallet: signedInWalletRef.current,
      });
      if (blocker !== "" || !client) {
        setInviteNotice(blocker || "Offline");
        return;
      }
      const target = buildJoinTarget(activePlaceRef.current, activeAddressRef.current);
      if (!target.ok) {
        setInviteNotice(target.error);
        return;
      }
      const cleanTo = targetWallet.trim().toLowerCase();
      if (cleanTo === "" || cleanTo === signedInWalletRef.current) {
        setInviteNotice("Pick another player.");
        return;
      }
      const ok = client.invite(cleanTo, JOIN_GAME, "", target.room, target.door);
      setInviteNotice(
        ok
          ? `Sent Join me invite to ${lauResolverRef.current.display(cleanTo)}.`
          : "Could not send invite right now.",
      );
    },
    [],
  );

  const handleRecheckWager = useCallback((matchId: string) => {
    const nm = matchesRef.current.get(matchId);
    if (!nm || !wagerDebt(nm.m)) return;
    const readClient = makeResilientReadClient(rpcUrlRef.current);
    void checkWagerPaidOnChain(readClient, nm.m).then((res) => {
      nm.m.endBlock = res.endBlock;
      nm.m.paid = res.paid;
      nm.m.paidBlock = res.paidBlock;
      nm.m.checkedBlock = res.checkedBlock;
      nm.m.checkNote = res.note;
      setMatchVersion((v) => v + 1);
    });
  }, []);

  const replayMatchRef = useRef<(id: string) => Promise<void>>(async () => undefined);
  const replayMatch = useCallback(
    async (id: string) => {
      if (replayingMatchesRef.current.has(id)) return;
      const nm = matchesRef.current.get(id);
      if (!nm) return;
      replayingMatchesRef.current.add(id);
      const readClient = makeResilientReadClient(rpcUrlRef.current);
      try {
        while (true) {
          if (nm.needsBlock() >= 0) {
            const anchor = nm.needsBlock();
            nm.m.waiting = `Waiting for deal block (timestamp ≥ ${anchor})…`;
            setMatchVersion((v) => v + 1);
            const blk = await findFirstBlockAtOrAfter(readClient, anchor);
            if (!blk.ok) {
              nm.m.waiting = `${blk.error} (retrying in 6 s)`;
              setMatchVersion((v) => v + 1);
              window.setTimeout(() => {
                void replayMatchRef.current(id);
              }, 6000);
              break;
            }
            nm.deal(blk);
            nm.m.waiting = "";
            setMatchVersion((v) => v + 1);
            continue;
          }
          if (nm.applied >= nm.rec.log.length) break;
          const e = nm.rec.log[nm.applied]!;
          const anchor = nm.hashAnchor(e);
          let blk: { hash?: string; number?: number } = {};
          if (anchor >= 0) {
            nm.m.waiting = `Waiting for hit card block (timestamp ≥ ${anchor})…`;
            setMatchVersion((v) => v + 1);
            const res = await findFirstBlockAtOrAfter(readClient, anchor);
            if (!res.ok) {
              nm.m.waiting = `${res.error} (retrying in 6 s)`;
              setMatchVersion((v) => v + 1);
              window.setTimeout(() => {
                void replayMatchRef.current(id);
              }, 6000);
              break;
            }
            blk = res;
          }
          const isLatestPoolShot =
            nm.m.kind === "pool" && e.op === "shot" && nm.applied === nm.rec.log.length - 1;
          nm.apply(e, blk, isLatestPoolShot ? 14 : 0);
          nm.m.waiting = "";
          setMatchVersion((v) => v + 1);
        }
      } finally {
        replayingMatchesRef.current.delete(id);
      }

      if (nm.over()) {
        const client = clientRef.current;
        const winIdx = nm.winnerIndex();
        if (
          client &&
          client.isOnline() &&
          client.wallet !== "" &&
          nm.indexOf(client.wallet) >= 0 &&
          (winIdx === 0 || winIdx === 1 || winIdx === 2) &&
          !sentResultMatchesRef.current.has(id)
        ) {
          sentResultMatchesRef.current.add(id);
          client.sendResult(id, winIdx, nm.digest());
        }
        if (wagerDebt(nm.m)) {
          handleRecheckWager(id);
        }
      }
    },
    [handleRecheckWager],
  );
  replayMatchRef.current = replayMatch;

  const handleSendGameInvite = useCallback(
    (targetWallet: string, game: MatchKind, stakeText: string) => {
      const client = clientRef.current;
      const blocker = inviteBlocker({
        isOnline: client?.isOnline() ?? false,
        hasInvitesFeature: client?.hasFeature(INVITES_FEATURE) ?? false,
        signedInWallet: signedInWalletRef.current,
      });
      if (blocker !== "" || !client) {
        setInviteNotice(blocker || "Offline");
        return;
      }
      const cleaned = cleanStake(stakeText);
      if (cleaned === "!") {
        setInviteNotice("Stake must be a number of Ⓐ like 5 or 0.25 (or blank for free).");
        return;
      }
      const target = buildJoinTarget(activePlaceRef.current, activeAddressRef.current);
      if (!target.ok) {
        setInviteNotice("Go to a territory or pub/arcade first to open a table.");
        return;
      }
      const cleanTo = targetWallet.trim().toLowerCase();
      if (cleanTo === "" || cleanTo === signedInWalletRef.current) {
        setInviteNotice("Pick another player.");
        return;
      }
      const ok = client.invite(cleanTo, game, cleaned, target.room, "arcade");
      const label = game === "pool" ? "8-Ball Pool" : "Twenty-One";
      setInviteNotice(
        ok
          ? `Sent ${label}${cleaned ? ` (${cleaned} Ⓐ)` : ""} challenge to ${lauResolverRef.current.display(cleanTo)}.`
          : "Could not send challenge right now.",
      );
    },
    [],
  );

  const handleSendMatchMove = useCallback(
    (matchId: string, op: string, args: readonly number[] = []): boolean => {
      const client = clientRef.current;
      if (!client || !client.isOnline() || client.wallet === "") return false;
      lastMoveMatchRef.current = matchId;
      return client.sendMove(matchId, op, args);
    },
    [],
  );

  const handleConfirmStake = useCallback(
    (matchId: string, ok: boolean): boolean => {
      const nm = matchesRef.current.get(matchId);
      const sent = handleSendMatchMove(matchId, ok ? "stake_ok" : "stake_no");
      if (sent && ok && nm && signedInWalletRef.current !== "") {
        rememberAgreedStake(matchId, signedInWalletRef.current, nm.m.stakeText);
      }
      return sent;
    },
    [handleSendMatchMove],
  );

  const handleOpenMatchTable = useCallback((matchId: string) => {
    const nm = matchesRef.current.get(matchId);
    if (!nm) return;
    setSelectedMatchId(matchId);
    setOpenPanel("none");
    if (
      !nm.over() &&
      !nm.m.abandoned &&
      signedInWalletRef.current !== "" &&
      nm.indexOf(signedInWalletRef.current) >= 0 &&
      !satMatchIdsRef.current.has(matchId)
    ) {
      satMatchIdsRef.current.add(matchId);
      clientRef.current?.sendMove(matchId, "sit");
    }
    if (nm.m.kind === "pool") {
      setDuel21ModalOpen(false);
      setPoolModalOpen(true);
    } else {
      setPoolModalOpen(false);
      setDuel21ModalOpen(true);
    }
  }, []);

  const handleAnswerInvite = useCallback(
    (id: string, answer: "accept" | "decline" | "cancel") => {
      const client = clientRef.current;
      if (!client || !client.hasFeature(INVITES_FEATURE)) {
        setInviteNotice("Server does not support invites right now.");
        return;
      }
      client.answerInvite(id, answer);
      setDismissedInviteToasts((prev) => {
        const next = new Set(prev);
        next.add(id);
        return next;
      });
    },
    [],
  );

  const handleEnableMic = useCallback(() => {
    void voiceEngineRef.current?.enableMic();
  }, []);

  const handleDisableMic = useCallback(() => {
    voiceEngineRef.current?.disableMic();
  }, []);

  const handleMicModeChange = useCallback((mode: MicMode) => {
    voiceEngineRef.current?.setMicMode(mode);
  }, []);

  const handlePttPressChange = useCallback((held: boolean) => {
    voiceEngineRef.current?.setPttHeld(held);
  }, []);

  const handleToggleAmbient = useCallback(() => {
    const synth = ambientSynthRef.current;
    if (!synth) return;
    void synth.setEnabled(!synth.getSnapshot().enabled);
  }, []);

  const handleUnlockAudio = useCallback(() => {
    void voiceEngineRef.current?.ensureAudioContext();
  }, []);

  // Merge live rooms from `/api/game-live` and `S_INFO` for Field Warp badges
  const liveRooms = useMemo<readonly GameLiveRoom[]>(() => {
    if (wsInfo && wsInfo.rooms.length > 0) return wsInfo.rooms;
    if (liveState.kind === "ok") return liveState.data.live.rooms;
    return [];
  }, [wsInfo, liveState]);

  // Dynamic territory-adaptive CSS custom properties across outdoor territories & all 4 interiors
  const themeVars = useMemo<CSSProperties>(() => {
    if (activePlace === "pub") {
      return {
        "--territory-primary": "#ffcb6b",
        "--territory-secondary": "#4ce0ff",
        "--territory-primary-rgb": "255, 203, 107",
        "--territory-secondary-rgb": "76, 224, 255",
      } as CSSProperties;
    }
    if (activePlace === "void") {
      return {
        "--territory-primary": "#b496ff",
        "--territory-secondary": "#8cd8ff",
        "--territory-primary-rgb": "180, 150, 255",
        "--territory-secondary-rgb": "140, 216, 255",
      } as CSSProperties;
    }
    if (activePlace === "arcade" && activeInteriorSpec?.placeKind === "arcade") {
      const c1 = activeInteriorSpec.style.uvUint[0];
      const c2 = activeInteriorSpec.style.uvUint[1];
      return {
        "--territory-primary": activeInteriorSpec.style.uvHex[0],
        "--territory-secondary": activeInteriorSpec.style.uvHex[1],
        "--territory-primary-rgb": `${(c1 >>> 16) & 255}, ${(c1 >>> 8) & 255}, ${c1 & 255}`,
        "--territory-secondary-rgb": `${(c2 >>> 16) & 255}, ${(c2 >>> 8) & 255}, ${c2 & 255}`,
      } as CSSProperties;
    }
    const accents = layout
      ? deriveHudAccents(layout.params)
      : {
          primary: "#8cd8ff",
          secondary: "#ffb974",
          primaryRgb: "140, 216, 255",
          secondaryRgb: "255, 185, 116",
        };
    return {
      "--territory-primary": accents.primary,
      "--territory-secondary": accents.secondary,
      "--territory-primary-rgb": accents.primaryRgb,
      "--territory-secondary-rgb": accents.secondaryRgb,
    } as CSSProperties;
  }, [activeInteriorSpec, activePlace, layout]);

  const togglePanel = (panel: OpenPanel) => {
    const next = openPanel === panel ? "none" : panel;
    setOpenPanel(next);
    if (next === "diag" || next === "warp") {
      void refreshGameLive();
      if (clientRef.current?.hasFeature("info")) {
        void clientRef.current.requestInfo().then((info) => {
          if (info) setWsInfo(info);
        });
      }
    }
    if (next === "wallet") {
      wallet.refreshProviders();
    }
    if (next === "social") {
      handleRefreshOnline();
    }
  };

  const hasTelegram = welcome?.features.includes("telegram") ?? false;
  const hasInvitesFeature = welcome?.features.includes(INVITES_FEATURE) ?? false;
  const hasDailyFeature = welcome?.features.includes("daily") ?? false;
  const allInvites = useMemo(() => Object.values(invitesMap), [invitesMap]);
  const allMatches = useMemo(() => {
    void matchVersion;
    return Array.from(matchesRef.current.values());
  }, [matchVersion]);
  const activePoolMatch = useMemo(() => {
    void matchVersion;
    if (selectedMatchId) {
      const sel = matchesRef.current.get(selectedMatchId);
      if (sel && sel.m.kind === "pool") return sel;
    }
    for (const nm of matchesRef.current.values()) {
      if (nm.m.kind === "pool" && !nm.over() && !nm.m.abandoned) return nm;
    }
    return null;
  }, [matchVersion, selectedMatchId]);
  const activeDuel21Match = useMemo(() => {
    void matchVersion;
    if (selectedMatchId) {
      const sel = matchesRef.current.get(selectedMatchId);
      if (sel && sel.m.kind === "cards") return sel;
    }
    for (const nm of matchesRef.current.values()) {
      if (nm.m.kind === "cards" && !nm.over() && !nm.m.abandoned) return nm;
    }
    return null;
  }, [matchVersion, selectedMatchId]);
  const pendingIncomingInvites = useMemo(() => {
    const me = signedInWallet.toLowerCase();
    if (me === "") return [];
    const nowS = Math.floor(Date.now() / 1000);
    return allInvites.filter(
      (inv) =>
        inv.state === "pending" &&
        inv.to === me &&
        (inv.expires <= 0 || inv.expires > nowS),
    );
  }, [allInvites, signedInWallet]);
  const resolveTerritoryLabel = useCallback(
    (addr: string) => registry?.get(addr)?.name ?? shortWallet(addr),
    [registry],
  );
  // Keep `lauBoardTick` subscribed for verified Social/Invite/Audio name re-renders
  void lauBoardTick;
  const roomDisplayLabel =
    activePlace === "pub"
      ? "Sunny's Pub"
      : activePlace === "void"
        ? "The Void"
        : activePlace === "hall"
          ? `${layout?.territory.name ?? shortWallet(activeAddress)} · Hall`
          : activePlace === "arcade"
            ? `${layout?.territory.name ?? shortWallet(activeAddress)} · Arcade`
            : (layout?.territory.name ?? shortWallet(activeAddress));

  const crestPrimaryTitle =
    activePlace === "pub"
      ? "Sunny's Pub"
      : activePlace === "void"
        ? "The Void"
        : activePlace === "hall"
          ? `${layout?.territory.name ?? "QING"} · Hall`
          : activePlace === "arcade"
            ? `${layout?.territory.name ?? "QING"} · Arcade`
            : layout
              ? layout.territory.name
              : "Dys2D";

  const crestSubtitle =
    activePlace === "pub"
      ? `TEHSUNFLOWRSCIOETY · ${peerCount + (netStatus === "online" ? 1 : 0)} HERE`
      : activePlace === "void"
        ? `GLOBAL FOMALHAUTE BOARD · ${peerCount + (netStatus === "online" ? 1 : 0)} HERE`
        : activePlace === "hall"
          ? `THE ROOM · ${chainFeed.status === "ok" ? `${chainFeed.lines.length} ON-CHAIN` : chainFeed.status === "loading" ? "READING…" : "—"}`
          : activePlace === "arcade"
            ? `RAVE HALL · ${activeInteriorSpec?.placeKind === "arcade" ? `${activeInteriorSpec.style.bpm} BPM` : "ARCADE"} · 19 CABS`
            : layout
              ? `TIER ${layout.development.tierRoman} · ${layout.development.tierName.toUpperCase()}${layout.development.source === "live" ? " · CHAIN" : ""} · ${netStatus === "online" ? `${peerCount + 1} LIVE` : "LOCAL"}`
              : "Initializing…";

  // Re-label live territory board with freshly resolved PulseChain LAU usernames
  const resolvedTerritoryLive = useMemo<TerritoryLiveState>(() => {
    const live = territoryLive.state;
    if (live.status !== "ok" || live.board.length === 0) return live;
    const myW = wallet.account?.toLowerCase() ?? "";
    const board = live.board.map((row) => {
      const wNorm = row.wallet.toLowerCase();
      return {
        ...row,
        displayName: lauResolverRef.current.display(wNorm),
        isSelf: myW !== "" && wNorm === myW,
      };
    });
    return { ...live, board };
  }, [territoryLive.state, lauBoardTick, wallet.account]);

  const resolvedChainDrawer: ChainDrawerMode | null =
    chainDrawer?.kind === "board"
      ? { ...chainDrawer, feed: chainFeed }
      : chainDrawer;

  const refreshChainAndIdentity = useCallback(() => {
    setChainReadsEnabled(true);
    territoryLive.refresh();
    identityState.refresh();
  }, [territoryLive, identityState]);

  const handleSendChainChatFromDock = useCallback(
    async (text: string): Promise<boolean> => {
      const account = wallet.account;
      const lau = identityState.snapshot?.lau ?? null;
      if (!account || !lau) return false;
      const isVoid = activePlaceRef.current === "void";
      setChainChatBusy(true);
      try {
        const abi = await loadActionAbi(isVoid ? "LAU.json" : "QING.json");
        const target = isVoid ? lau : (activeAddressRef.current as Address);
        const data = isVoid ? encodeVoidChat(text) : encodeQingChat(lau, text);
        const out = await gate.send({
          to: target,
          data,
          account,
          ...(abi ? { abi } : {}),
          meta: {
            source: "manual",
            label: isVoid ? "Post LAU.Chat (Void)" : "Post QING.Chat (Hall)",
          },
        });
        if (out.status === "sent" && (!out.receipt || out.receipt.status === "success")) {
          if (isVoid) {
            loadChainFeedForPlace("void", null, true);
          } else if (activePlaceRef.current === "hall") {
            loadChainFeedForPlace("hall", layoutRef.current?.territory ?? null, true);
          }
          refreshChainAndIdentity();
          return true;
        }
        return false;
      } finally {
        setChainChatBusy(false);
      }
    },
    [wallet.account, identityState.snapshot?.lau, gate, loadChainFeedForPlace, refreshChainAndIdentity],
  );

  const chatDockChainContext = useMemo<OnChainChatContext | null>(() => {
    if (activePlace !== "hall" && activePlace !== "void") return null;
    const isVoid = activePlace === "void";
    const snap = identityState.snapshot;
    const door = !isVoid ? resolvedTerritoryLive.door : null;
    let blocker: string | null = null;
    if (!wallet.account) {
      blocker = "Connect wallet to post permanently on-chain";
    } else if (!snap?.lau) {
      blocker = "Registered LAU required (open Onboarding)";
    } else if (!snap?.username) {
      blocker = "Set LAU.Username (≤ 12 bytes) first";
    } else if (!isVoid && snap.isBanned) {
      blocker = "WITHOUT held — banned from QING.Chat";
    } else if (!isVoid && door && door.admitted === false) {
      blocker = "Cover charge required — open board to Join";
    }
    return {
      mode: isVoid ? "void" : "room",
      label: isVoid ? "Void ⛓" : "Room ⛓",
      feed: chainFeed,
      canPost: blocker === null,
      blocker,
      sending: chainChatBusy,
      onSendChain: handleSendChainChatFromDock,
      onOpenBoardDrawer: () => {
        setActiveCard(null);
        setActionDesk(null);
        setSwapDeskOpen(false);
        setChainDrawer({
          kind: "board",
          title: isVoid
            ? "The Void · Fomalhaute Global Log"
            : `${layout?.territory.name ?? "QING"} · The Room`,
          feed: chainFeed,
        });
      },
    };
  }, [
    activePlace,
    identityState.snapshot,
    resolvedTerritoryLive.door,
    wallet.account,
    chainFeed,
    chainChatBusy,
    handleSendChainChatFromDock,
    layout?.territory.name,
  ]);

  useEffect(() => {
    steeringRef.current.setOnManualYield((prevGoal) => {
      stageRef.current?.setAutopilotPath([]);
      agent.notifyManualYield(prevGoal);
    });
    return () => steeringRef.current.setOnManualYield(null);
  }, [agent]);

  // Helper: enumerate reachable named landmarks in the current territory or interior
  const collectWorldLandmarks = useCallback((): WorldLandmarkInfo[] => {
    const sim = playerSimRef.current;
    const place = activePlaceRef.current;
    const out: WorldLandmarkInfo[] = [];

    if (place !== "territory") {
      const spec = activeInteriorSpecRef.current ?? pubSpecRef.current;
      for (const z of spec.interactZones) {
        out.push({
          id: z.id,
          label: z.title,
          kind: z.kind,
          x: z.x,
          z: z.z,
          distanceM: Math.hypot(z.x - sim.x, z.z - sim.z),
        });
      }
      out.sort((a, b) => a.distanceM - b.distanceM);
      return out;
    }

    const curLayout = layoutRef.current;
    const curSites = sitesRef.current;
    if (curLayout) {
      const add = (id: string, label: string, kind: string, x: number, z: number) => {
        out.push({ id, label, kind, x, z, distanceM: Math.hypot(x - sim.x, z - sim.z) });
      };
      add("rod_pylon", "Rod Pylon (Su)", "su", curLayout.pylons[0].x, curLayout.pylons[0].z + 2.0);
      add("cone_pylon", "Cone Pylon (Su)", "su", curLayout.pylons[1].x, curLayout.pylons[1].z + 2.0);
      add("heart", "Heart Orrery (Beat)", "beat", curLayout.heart.x, curLayout.heart.z + 2.8);
      add("room", "QING Hall Door", "room", curLayout.room.doorX, curLayout.room.doorZ + 1.2);
      add(
        curLayout.arcadeFront.isPub ? "pub" : "arcade",
        curLayout.arcadeFront.title,
        curLayout.arcadeFront.isPub ? "pub" : "arcade",
        curLayout.arcadeFront.doorX,
        curLayout.arcadeFront.doorZ,
      );
      add(
        "void_monolith",
        "Void Monolith",
        "void",
        curLayout.voidMonolith.x + 2.2,
        curLayout.voidMonolith.z - 1.5,
      );
      add("steward", "Territory Steward", "steward", curLayout.steward.x, curLayout.steward.z + 1.5);
      add(
        "world_plinth",
        "WORLD Plinth",
        "world",
        curLayout.worldPlinth.x,
        curLayout.worldPlinth.z + 2.0,
      );
      for (const well of curLayout.wells) {
        add(`${well.key}_well`, `${well.label} Well`, "well", well.x, well.z + 2.4);
      }
      if (curSites) {
        add(
          "swap_hall",
          "Swap Hall (PulseX & YUE)",
          "swap_hall",
          curSites.swapHall.x + curSites.swapHall.fwdX * 8,
          curSites.swapHall.z + curSites.swapHall.fwdZ * 8,
        );
        add("fair", "Affection Fair", "fair", curSites.fair.x, curSites.fair.z + 12);
        add("garage", "Garage Vehicle Pad", "garage", curSites.garage.x, curSites.garage.z + 6);
        add(
          "landmark",
          curSites.landmark.kind ? `Skyline ${curSites.landmark.kind}` : "Skyline Landmark",
          "landmark",
          curSites.landmark.x,
          curSites.landmark.z + 20,
        );
        add("ring", "Landing Ring", "ring", curSites.ring.x, curSites.ring.z);
      }
      for (const side of ["n", "e", "s", "w"] as const) {
        const pt = borderGatePoint(side, BORDER_GATE_DIST_M - 8);
        const nb = neighboursRef.current[side];
        const sideLabel = BORDER_SIDE_NAMES[side];
        add(
          `${sideLabel}_border`,
          nb ? `${sideLabel} Border (${nb.territory.name})` : `${sideLabel} Border`,
          "border",
          pt.x,
          pt.z,
        );
      }
    }
    out.sort((a, b) => a.distanceM - b.distanceM);
    return out;
  }, []);

  const getAgentWorldContext = useCallback((): WorldContextSnapshot => {
    const sim = playerSimRef.current;
    const curLayout = layoutRef.current;
    const rec =
      curLayout?.territory ??
      registryRef.current?.get(activeAddressRef.current) ??
      null;
    const deg = Math.round((((sim.wireYaw % TAU) + TAU) % TAU) * (180 / Math.PI)) % 360;
    const peers = remotePeersRef.current
      .map((p) => ({
        id: p.id,
        displayName: p.displayName,
        verified: p.verifiedName,
        guest: p.guest,
        x: p.x,
        y: p.y,
        z: p.z,
        distanceM: Math.hypot(p.x - sim.x, p.z - sim.z),
      }))
      .sort((a, b) => a.distanceM - b.distanceM);

    return {
      qingAddress: rec?.address ?? activeAddressRef.current,
      qingName: rec?.name ?? shortWallet(activeAddressRef.current),
      qingSymbol: rec?.symbol ?? "QING",
      qingWaat: rec?.waat ?? "0",
      place: activePlaceRef.current,
      tier: curLayout?.development.tier ?? 0,
      tierName: curLayout?.development.tierName ?? "Wild",
      playerX: sim.x,
      playerY: sim.y,
      playerZ: sim.z,
      playerYawDeg: deg,
      playerPose: sim.dancing ? "dance" : sim.crouching ? "crouch" : sim.onFloor ? "idle" : "hop",
      liveTerritoryState: territoryLiveRef.current,
      nearbyLandmarks: collectWorldLandmarks(),
      nearbyPeers: peers,
      recentSayChat: sayLinesRef.current
        .filter((l) => !l.isSystem)
        .slice(-10)
        .map((l) => ({ speaker: l.senderName, text: l.text, atMs: l.tsMs })),
    };
  }, [collectWorldLandmarks]);

  const buildCurrentNavContext = useCallback((): SteeringNavContext => {
    if (activePlaceRef.current !== "territory") {
      const spec = activeInteriorSpecRef.current ?? pubSpecRef.current;
      return {
        solids: spec.solids,
        halfBound: spec.halfBound,
        circleBoundRadius: spec.circleBoundRadius,
        isInterior: true,
      };
    }
    return {
      solids: territorySolidsRef.current,
      halfBound: HALF_M,
      roads: roadsRef.current,
      isInterior: false,
    };
  }, []);

  const worldMotor = useMemo<WorldMotorBridge>(
    () => ({
      async walkTo(args) {
        const sim = playerSimRef.current;
        const nav = buildCurrentNavContext();
        let targetX = args.x;
        let targetZ = args.z;
        let label =
          args.x !== undefined && args.z !== undefined
            ? `(${args.x.toFixed(1)}, ${args.z.toFixed(1)})`
            : "target";

        if (args.targetName) {
          const q = args.targetName.trim().toLowerCase().replace(/[\s-]+/g, "_");
          const lms = collectWorldLandmarks();
          const hit =
            lms.find((l) => l.id.toLowerCase() === q) ??
            lms.find((l) => l.kind.toLowerCase() === q) ??
            lms.find(
              (l) =>
                l.id.toLowerCase().includes(q) ||
                l.label.toLowerCase().includes(args.targetName!.trim().toLowerCase()),
            );
          if (!hit) {
            return {
              error: `Unknown landmark "${args.targetName}". Available nearby: ${lms
                .slice(0, 8)
                .map((l) => l.id)
                .join(", ")}`,
            };
          }
          targetX = hit.x;
          targetZ = hit.z;
          label = hit.label;
        }

        if (targetX === undefined || targetZ === undefined) {
          return { error: "Missing walk_to destination coordinates." };
        }

        agent.setAutopilotGoal(`Walking to ${label}`);
        const outcome = await steeringRef.current.walkTo(
          { x: sim.x, z: sim.z },
          { x: targetX, z: targetZ },
          nav,
          {
            label,
            arrivalRadius: args.arrivalRadius ?? 1.1,
            ...(args.signal ? { signal: args.signal } : {}),
          },
        );
        agent.setAutopilotGoal("");
        stageRef.current?.setAutopilotPath([]);
        return {
          status: outcome.status,
          label,
          x: Number(outcome.x.toFixed(2)),
          z: Number(outcome.z.toFixed(2)),
          distanceRemaining: outcome.distanceRemaining,
          reason: outcome.reason,
        };
      },
      async enterPlace(place) {
        steeringRef.current.cancel("Entering interior place", {
          x: playerSimRef.current.x,
          z: playerSimRef.current.z,
        });
        agent.setAutopilotGoal("");
        if (place === "pub") {
          handleSelectTerritory(SUNFLOWER_QING, "pub");
        } else if (place === "void") {
          handleSelectTerritory(VOID_CONTRACT_ADDRESS, "void");
        } else {
          handleSelectTerritory(activeAddressRef.current, place);
        }
        return { entered: place, status: "ok" };
      },
      async exitPlace() {
        if (activePlaceRef.current === "territory") {
          return { noop: true, note: "Already outdoors on the territory." };
        }
        steeringRef.current.cancel("Exiting interior", {
          x: playerSimRef.current.x,
          z: playerSimRef.current.z,
        });
        agent.setAutopilotGoal("");
        exitInteriorPlace();
        return { exitedTo: activeAddressRef.current, status: "ok" };
      },
      async warpToQing(territory) {
        steeringRef.current.cancel("Warping territory", {
          x: playerSimRef.current.x,
          z: playerSimRef.current.z,
        });
        agent.setAutopilotGoal("");
        handleSelectTerritory(territory.address);
        return {
          warpedTo: territory.name,
          address: territory.address,
          status: "ok",
        };
      },
      async followPlayer(args) {
        const sim = playerSimRef.current;
        if (args.stop) {
          steeringRef.current.cancel("Stopped following", { x: sim.x, z: sim.z });
          agent.setAutopilotGoal("");
          return { following: false, status: "stopped" };
        }
        const peers = remotePeersRef.current;
        const target =
          args.peerId !== undefined
            ? peers.find((p) => p.id === args.peerId)
            : args.query
              ? peers.find((p) =>
                  p.displayName.toLowerCase().includes(args.query!.trim().toLowerCase()),
                )
              : peers[0];
        if (!target) {
          return { error: "No matching live peer found in this room." };
        }
        const nav = buildCurrentNavContext();
        steeringRef.current.followPeer({ x: sim.x, z: sim.z }, target.id, nav, {
          peerName: target.displayName,
          standOffMetres: args.standOffMetres ?? 2.5,
        });
        agent.setAutopilotGoal(`Following ${target.displayName}`);
        return {
          following: true,
          peerId: target.id,
          standOffMetres: args.standOffMetres ?? 2.5,
        };
      },
      async emote(action) {
        const sim = playerSimRef.current;
        if (action === "dance") {
          if (!sim.dancing) sim.toggleDance();
          return { emote: "dance", dancing: sim.dancing };
        }
        if (action === "stop_dance") {
          if (sim.dancing) sim.toggleDance();
          return { emote: "stop_dance", dancing: sim.dancing };
        }
        jumpQueuedRef.current = true;
        return { emote: "hop", queued: true };
      },
      async sendSayChat(message) {
        const ok = handleSendSay(message);
        if (!ok) {
          return {
            error: "Cannot send Say chat — connect online and sign in to the game server first.",
          };
        }
        return { sent: true, channel: "say", message };
      },
    }),
    [
      agent,
      buildCurrentNavContext,
      collectWorldLandmarks,
      exitInteriorPlace,
      handleSelectTerritory,
      handleSendSay,
    ],
  );

  const buildCompanionFrameCtxNow = useCallback((): CompanionFrameContext => {
    const sim = playerSimRef.current;
    const place = activePlaceRef.current;
    const curAddr = activeAddressRef.current;
    const roomKey =
      place === "pub"
        ? SUNNY_PUB_ROOM_KEY
        : place === "hall"
          ? hallRoomKey(curAddr)
          : place === "arcade"
            ? arcadeRoomKey(curAddr)
            : place === "void"
              ? VOID_ROOM_KEY
              : curAddr;
    return {
      playerX: sim.x,
      playerY: sim.y,
      playerZ: sim.z,
      playerWireYaw: sim.wireYaw,
      playerQingAddress: curAddr,
      playerQingName:
        layoutRef.current?.territory.name ??
        registryRef.current?.get(curAddr)?.name ??
        shortWallet(curAddr),
      playerPlace: place,
      playerRoomKey: roomKey,
      nav: buildCurrentNavContext(),
      ground:
        place !== "territory"
          ? FLAT_INTERIOR_GROUND
          : (groundQueryRef.current ?? heightfieldRef.current ?? FLAT_INTERIOR_GROUND),
    };
  }, [buildCurrentNavContext]);

  const ensureCompanionSummoned = useCallback(() => {
    const ctrl = companionCtrlRef.current;
    if (!ctrl || ctrl.isSummoned()) return;
    ctrl.summon(buildCompanionFrameCtxNow(), {
      onlineEnabled,
      serverUrl: serverUrlRef.current,
    });
    setCompanionSnap(ctrl.getSnapshot());
  }, [buildCompanionFrameCtxNow, onlineEnabled]);

  const companionBody = useMemo<CompanionBodyBridge>(
    () => ({
      getCompanionSnapshot() {
        return companionCtrlRef.current!.getSnapshot();
      },
      getCompanionPeers() {
        const ctrl = companionCtrlRef.current!;
        const playerId = clientRef.current?.myId;
        const peers = ctrl.getPeersInCompanionRoom(playerId !== undefined && playerId >= 0 ? playerId : undefined);
        return peers.map((p) => {
          const guest = p.guest || p.wallet === "";
          const rec = guest ? null : lauResolverRef.current.record(p.wallet);
          return {
            id: p.id,
            displayName: guest ? `guest #${p.id}` : NetNames.shown(p.wallet, rec),
            verified: !guest && NetNames.hasName(p.wallet, rec),
            guest,
          };
        });
      },
      async walkTo(args) {
        const ctrl = companionCtrlRef.current!;
        const frameCtx = buildCompanionFrameCtxNow();
        let targetX = args.x;
        let targetZ = args.z;
        let label =
          args.x !== undefined && args.z !== undefined
            ? `(${args.x.toFixed(1)}, ${args.z.toFixed(1)})`
            : "target";

        if (args.targetName) {
          const q = args.targetName.trim().toLowerCase().replace(/[\s-]+/g, "_");
          const lms = collectWorldLandmarks();
          const hit =
            lms.find((l) => l.id.toLowerCase() === q) ??
            lms.find((l) => l.kind.toLowerCase() === q) ??
            lms.find(
              (l) =>
                l.id.toLowerCase().includes(q) ||
                l.label.toLowerCase().includes(args.targetName!.trim().toLowerCase()),
            );
          if (!hit) {
            return {
              error: `Unknown landmark "${args.targetName}". Nearby: ${lms
                .slice(0, 8)
                .map((l) => l.id)
                .join(", ")}`,
            };
          }
          targetX = hit.x;
          targetZ = hit.z;
          label = hit.label;
        }
        if (targetX === undefined || targetZ === undefined) {
          return { error: "Missing walk destination coordinates." };
        }
        const outcome = await ctrl.walkTo({ x: targetX, z: targetZ }, frameCtx, {
          label,
          arrivalRadius: args.arrivalRadius ?? 1.25,
          ...(args.signal ? { signal: args.signal } : {}),
        });
        return {
          status: outcome.status,
          label,
          x: Number(outcome.x.toFixed(2)),
          z: Number(outcome.z.toFixed(2)),
          distanceRemaining: outcome.distanceRemaining,
          reason: outcome.reason,
        };
      },
      async followPlayer(standOffMetres) {
        const ctrl = companionCtrlRef.current!;
        const frameCtx = buildCompanionFrameCtxNow();
        if (!ctrl.isSummoned()) {
          ctrl.summon(frameCtx, { onlineEnabled, serverUrl: serverUrlRef.current });
        }
        ctrl.setBehaviorMode("follow", frameCtx, {
          ...(standOffMetres !== undefined ? { standOffMetres } : {}),
        });
        return {
          following: true,
          mode: "follow",
          standOffMetres: standOffMetres ?? 2.4,
          sameRoomAsPlayer: true,
        };
      },
      async stayHere() {
        const ctrl = companionCtrlRef.current!;
        ctrl.setBehaviorMode("stay", buildCompanionFrameCtxNow());
        return { mode: "stay", location: ctrl.getLocation() };
      },
      async wander(radiusMetres) {
        const ctrl = companionCtrlRef.current!;
        ctrl.setBehaviorMode("wander", buildCompanionFrameCtxNow(), {
          ...(radiusMetres !== undefined ? { wanderRadius: radiusMetres } : {}),
        });
        return { mode: "wander", radiusMetres: radiusMetres ?? 8.0 };
      },
      async scoutQing(territory, place = "territory") {
        const ctrl = companionCtrlRef.current!;
        const frameCtx = buildCompanionFrameCtxNow();
        if (!ctrl.isSummoned()) {
          ctrl.summon(frameCtx, { onlineEnabled, serverUrl: serverUrlRef.current });
        }
        const loc = ctrl.scoutRoom({
          qingAddress: territory.address,
          qingName: territory.name,
          place,
        });

        // Give secondary NetClient a brief beat to receive S_ROOM / S_PEER if online,
        // and simultaneously query live PulseChain Wells & Ω for the scouted QING!
        const waitPeersPromise = ctrl.client.isOnline()
          ? new Promise<void>((resolve) => window.setTimeout(resolve, 420))
          : Promise.resolve();

        const liveChainPromise = (async () => {
          try {
            const client = makeResilientReadClient(rpcUrl);
            const known = registryRef.current?.players ?? [];
            return await loadTerritoryLiveState(client, territory, known, {
              account: null,
              lau: null,
              yue: null,
              isBanned: false,
              resolveName: (w) => lauResolverRef.current.display(w),
            });
          } catch {
            return null;
          }
        })();

        const [, live] = await Promise.all([waitPeersPromise, liveChainPromise]);
        const dev = live?.liveDevelopment ?? registryRef.current?.getDevelopment(territory.address);
        const excludeId =
          loc.roomKey === frameCtx.playerRoomKey && clientRef.current && clientRef.current.myId >= 0
            ? clientRef.current.myId
            : undefined;
        const rawPeers = ctrl.getPeersInCompanionRoom(excludeId);
        const fencedPeers = rawPeers.slice(0, 10).map((p) => {
          const guest = p.guest || p.wallet === "";
          const name = guest ? `guest #${p.id}` : lauResolverRef.current.display(p.wallet);
          return { id: p.id, name: fencePeerName(name), guest };
        });

        return {
          scoutedQing: territory.name,
          symbol: territory.symbol,
          address: territory.address,
          place,
          roomKey: loc.roomKey,
          tier: dev?.tier ?? 0,
          tierName: dev?.tierName ?? "Wild",
          omega: live?.status === "ok" && live.omega !== null ? live.omega.toString() : "—",
          dione: live?.status === "ok" && live.dione !== null ? live.dione.toString() : "—",
          fornax: live?.status === "ok" && live.fornax !== null ? fmtAmt(live.fornax, 18, 4) : "—",
          reactors: live?.status === "ok" ? live.reactors : (dev?.reactors ?? 0),
          peerCount: rawPeers.length,
          peers: fencedPeers,
          fenced: fencedPeers.length > 0,
          playerMoved: false,
          note: "Companion scouted independently via its own socket while the player stayed in place.",
        };
      },
      async enterPlace(place) {
        const ctrl = companionCtrlRef.current!;
        const frameCtx = buildCompanionFrameCtxNow();
        if (!ctrl.isSummoned()) {
          ctrl.summon(frameCtx, { onlineEnabled, serverUrl: serverUrlRef.current });
        }
        const curLoc = ctrl.getLocation();
        const targetAddr =
          place === "pub"
            ? SUNFLOWER_QING
            : place === "void"
              ? VOID_CONTRACT_ADDRESS
              : curLoc.qingAddress;
        const targetName =
          place === "pub"
            ? "Sunny's Pub"
            : place === "void"
              ? "The Void"
              : curLoc.qingName;
        const loc = ctrl.scoutRoom({ qingAddress: targetAddr, qingName: targetName, place });
        return { entered: place, roomKey: loc.roomKey, playerMoved: false };
      },
      async exitPlace() {
        const ctrl = companionCtrlRef.current!;
        const curLoc = ctrl.getLocation();
        if (curLoc.place === "territory") {
          return { noop: true, note: "Companion is already outdoors on the territory." };
        }
        const targetAddr =
          curLoc.place === "pub"
            ? SUNFLOWER_QING
            : curLoc.place === "void"
              ? activeAddressRef.current
              : curLoc.qingAddress;
        const name = registryRef.current?.get(targetAddr)?.name ?? curLoc.qingName;
        const loc = ctrl.scoutRoom({ qingAddress: targetAddr, qingName: name, place: "territory" });
        return { exitedTo: name, roomKey: loc.roomKey, playerMoved: false };
      },
      async emote(action) {
        const ctrl = companionCtrlRef.current!;
        return ctrl.emote(action);
      },
      async whisperBubble(text, ttlMs) {
        const ctrl = companionCtrlRef.current!;
        const shown = ctrl.pushBubble(text, ttlMs);
        return { shown, text, visibility: "local-only" };
      },
      async sendPublicSay(message) {
        const ctrl = companionCtrlRef.current!;
        const res = ctrl.sendPublicSay(message);
        if (!res.ok) {
          return { ok: false, error: res.reason };
        }
        return { ok: true, text: res.text, visibility: "public-say", roomKey: ctrl.getLocation().roomKey };
      },
    }),
    [buildCompanionFrameCtxNow, collectWorldLandmarks, onlineEnabled, rpcUrl],
  );

  // Quick helper: fund Companion vault with native PLS from Player wallet strictly via `playerGate`
  const handleFundCompanionGas = useCallback(
    async (amountPls: string, dryRunOnly: boolean): Promise<string> => {
      const from = wallet.account;
      const to = companionWallet.account;
      if (!from) return "Connect or unlock your Player wallet first.";
      if (!to) return "Unlock vault:companion first.";
      let valueWei: bigint;
      try {
        valueWei = parseUnits(amountPls.trim(), 18);
        if (valueWei <= 0n) throw new Error("Amount must be > 0 PLS");
      } catch {
        return `Invalid PLS amount: "${amountPls}"`;
      }
      const req = {
        to,
        data: "0x" as const,
        value: valueWei,
        account: from,
        meta: {
          source: "manual" as const,
          label: `Fund Companion Gas (${amountPls.trim()} PLS → ${shortWallet(to)})`,
        },
      };
      if (dryRunOnly) {
        const env = await gate.dryRun(req);
        return env.sim?.ok
          ? `DRYRUN PASS · gas ~${env.sim.gas?.toLocaleString() ?? "21,000"} · policy ${env.policy.allowed ? "PASS" : `DENY (${env.policy.reasons[0] ?? ""})`}`
          : `DRYRUN REVERT · ${env.sim?.error?.decoded ?? env.sim?.error?.message ?? "failed"}`;
      }
      const out = await gate.send(req);
      if (out.status === "no-signer") return "Player wallet signer unavailable.";
      if (out.status === "denied") return `Policy denied: ${out.reasons.join("; ")}`;
      if (out.status === "sim-failed") {
        return `DRYRUN failed: ${out.envelope.sim?.error?.decoded ?? out.envelope.sim?.error?.message ?? "insufficient PLS"}`;
      }
      if (out.status === "aborted") return `Aborted: ${out.reason}`;
      setChainReadsEnabled(true);
      identityState.refresh();
      companionIdentityState.refresh();
      return out.receipt
        ? `Funded ${amountPls.trim()} PLS · tx ${out.txHash.slice(0, 12)}… (${out.receipt.status})`
        : `Broadcast ${out.txHash.slice(0, 12)}… (${out.receiptError ?? "pending"})`;
    },
    [wallet.account, companionWallet.account, gate, identityState, companionIdentityState],
  );

  // Quick Companion txGate preview/probe helper inside Companion 🔐 Wallet panel
  const handleRunCompanionProbe = useCallback(
    async (kind: "dryrun_su" | "send_pi"): Promise<string> => {
      const compAddr = companionWallet.account;
      if (!compAddr) return "Unlock vault:companion first.";
      if (kind === "dryrun_su") {
        const qing = (activeAddressRef.current || ILLINOIS_QING) as Address;
        const abi = await loadActionAbi("CHEON.json");
        const env = await companionGate.dryRun({
          to: addr("CHEON"),
          data: encodeSu(qing),
          account: compAddr,
          ...(abi ? { abi } : {}),
          meta: { source: "manual", label: `Companion DRYRUN · CHEON.Su(${shortWallet(qing)})` },
        });
        return env.sim?.ok
          ? `Companion DRYRUN PASS · gas ~${env.sim.gas?.toLocaleString() ?? "—"} (not broadcast)`
          : `Companion DRYRUN REVERT · ${env.sim?.error?.decoded ?? env.sim?.error?.message ?? "failed"}${env.sim?.error?.hint ? ` — ${env.sim.error.hint}` : ""}`;
      }
      // `send_pi`: AFFECTION.Pi() is a permissionless perimeter contract call routed strictly through companionGate
      const out = await companionGate.send({
        to: AFFECTION_ADDRESS,
        data: encodeAffectionPi(),
        account: compAddr,
        meta: { source: "manual", label: "Companion · AFFECTION.Pi() (Gate Test)" },
      });
      if (out.status === "no-signer") return "Unlock vault:companion first.";
      if (out.status === "denied") return `Companion policy denied: ${out.reasons.join("; ")}`;
      if (out.status === "sim-failed") {
        return `Companion DRYRUN blocked send: ${out.envelope.sim?.error?.decoded ?? out.envelope.sim?.error?.message ?? "simulation failed"}`;
      }
      if (out.status === "aborted") return `Companion approval rejected: ${out.reason}`;
      companionIdentityState.refresh();
      return `Companion tx ${out.txHash.slice(0, 12)}… (${out.receipt?.status ?? "pending"})`;
    },
    [companionWallet.account, companionGate, companionIdentityState],
  );

  const companionDrawerControls = useMemo<CompanionDrawerControls>(
    () => ({
      snapshot: companionSnap,
      wallet: companionWallet,
      gate: companionGate,
      identity: companionIdentityState,
      onSummon: () => {
        const ctrl = companionCtrlRef.current;
        if (!ctrl) return;
        ctrl.summon(buildCompanionFrameCtxNow(), {
          onlineEnabled,
          serverUrl: serverUrlRef.current,
        });
        setCompanionSnap(ctrl.getSnapshot());
      },
      onDismiss: () => {
        const ctrl = companionCtrlRef.current;
        if (!ctrl) return;
        ctrl.dismiss();
        setCompanionSnap(ctrl.getSnapshot());
        setMinimapCompanion(null);
      },
      onSetBehaviorMode: (mode: CompanionBehaviorMode) => {
        const ctrl = companionCtrlRef.current;
        if (!ctrl) return;
        ctrl.setBehaviorMode(mode, buildCompanionFrameCtxNow());
        setCompanionSnap(ctrl.getSnapshot());
      },
      onComeHere: () => {
        const ctrl = companionCtrlRef.current;
        if (!ctrl) return;
        ctrl.comeHere(buildCompanionFrameCtxNow());
        setCompanionSnap(ctrl.getSnapshot());
      },
      onSetName: (nextName: string) => {
        const ctrl = companionCtrlRef.current;
        if (!ctrl) return;
        ctrl.setName(nextName);
        saveStoredCompanionProfile({
          name: ctrl.getName(),
          appearance: ctrl.getAppearance(),
        });
        setCompanionSnap(ctrl.getSnapshot());
      },
      onSetAppearance: (nextApp: AvatarAppearance) => {
        const ctrl = companionCtrlRef.current;
        if (!ctrl) return;
        companionAppearanceCustomizedRef.current = true;
        ctrl.setAppearance(nextApp);
        saveStoredCompanionProfile({
          name: ctrl.getName(),
          appearance: ctrl.getAppearance(),
        });
        setCompanionSnap(ctrl.getSnapshot());
      },
      onSignInServer: () => {
        const ctrl = companionCtrlRef.current;
        if (!ctrl) return;
        if (!ctrl.isSummoned()) {
          ctrl.summon(buildCompanionFrameCtxNow(), {
            onlineEnabled: true,
            serverUrl: serverUrlRef.current,
          });
        }
        void ctrl.signInServer();
      },
      onSignOutServer: () => {
        companionCtrlRef.current?.signOutServer();
      },
      onRefreshIdentity: () => {
        setChainReadsEnabled(true);
        companionIdentityState.refresh();
      },
      onFundGasFromPlayer: handleFundCompanionGas,
      onRunCompanionProbe: handleRunCompanionProbe,
    }),
    [
      companionSnap,
      companionWallet,
      companionGate,
      companionIdentityState,
      buildCompanionFrameCtxNow,
      onlineEnabled,
      handleFundCompanionGas,
      handleRunCompanionProbe,
    ],
  );

  // Sync live world host bridge ref for AgentProvider
  agentHostRef.current = {
    rpcUrl,
    registry,
    getSnapshot: () => identityState.snapshot,
    getWorldContext: getAgentWorldContext,
    refreshChainAndIdentity,
    onSuConfirmed: (qingAddress) => {
      if (qingAddress.toLowerCase() === activeAddressRef.current.toLowerCase()) {
        stageRef.current?.triggerPylonPulse("both");
      }
    },
    onBeatConfirmed: () => {
      stageRef.current?.triggerHeartBeat();
    },
    onSunnySay: (text, secs) => {
      stageRef.current?.triggerSunnySay(text, secs);
    },
    resolveName: (w) => lauResolverRef.current.display(w),
    worldMotor,
    onStopAutopilotSteering: (reason) => {
      steeringRef.current.cancel(reason ?? "Autopilot stopped", {
        x: playerSimRef.current.x,
        z: playerSimRef.current.z,
      });
      stageRef.current?.setAutopilotPath([]);
    },
    companionBody,
    ensureCompanionSummoned,
    getCompanionIdentity: () => companionIdentityRef.current,
    refreshCompanionIdentity: () => {
      setChainReadsEnabled(true);
      companionIdentityState.refresh();
    },
  };

  return (
    <div
      className={touchOverlayEnabled ? "app-shell has-touch-controls" : "app-shell"}
      style={themeVars}
    >
      {/* Subtle atmospheric top-edge territory rim glow */}
      <div className="atmosphere-rim" aria-hidden="true" />

      {/* Full-bleed PixiJS v8 Isometric Pixel World */}
      <div ref={canvasHostRef} className="world-viewport" />

      {/* Loading veil during initial off-thread heightfield compute */}
      {loadingMsg !== "" && (
        <div className="loading-veil" role="status" aria-live="polite">
          <div className="loading-card">
            <span className="loading-eyebrow">DEEP FIELD · JULIA v4</span>
            <p className="loading-text">{loadingMsg}</p>
            <div className="loading-bar-track">
              <div
                className="loading-bar-fill"
                style={{ width: `${Math.max(8, Math.round(loadProgress * 100))}%` }}
              />
            </div>
          </div>
        </div>
      )}

      {loadError !== null && (
        <div className="error-toast" role="alert">
          {loadError}
        </div>
      )}

      {/* HUD Layer — Canvas-First Minimalism */}
      <div className="hud-layer">
        {/* TOP-LEFT: Territory Crest Pill + Quick-Switch Strip + Quiet Activity Feed */}
        <div className="hud-top-left">
          <div className="crest-row">
            <button
              type="button"
              className="atelier-glass crest-pill"
              onClick={() => togglePanel("warp")}
              aria-expanded={openPanel === "warp"}
              title="Switch Territory [M]"
            >
              {layout ? (
                <JuliaMedallion params={layout.params} size={36} />
              ) : (
                <span className="medallion-placeholder" />
              )}
              <span className="crest-text">
                <span className="crest-name">{crestPrimaryTitle}</span>
                <span className="crest-sub">{crestSubtitle}</span>
              </span>
              <span className="crest-kbd mono">M</span>
            </button>

            {activePlace !== "territory" && (
              <button
                type="button"
                className="atelier-glass exit-pub-chip"
                onClick={exitInteriorPlace}
                title="Return outside to territory"
              >
                ← Outside
              </button>
            )}
          </div>

          <nav className="quick-jump-bar" aria-label="Quick territories">
            {[
              { addr: ILLINOIS_QING, label: "Illinois", place: undefined },
              { addr: RATKING_QING, label: "RatKing Capital", place: undefined },
              { addr: SUNFLOWER_QING, label: "TehSunFlowr", place: undefined },
              { addr: SUNFLOWER_QING, label: "☀ Sunny's Pub", place: "pub" as const },
              { addr: VOID_CONTRACT_ADDRESS, label: "◈ The Void", place: "void" as const },
            ].map((q) => {
              const isActive =
                q.place === "pub"
                  ? activePlace === "pub"
                  : q.place === "void"
                    ? activePlace === "void"
                    : activePlace === "territory" && activeAddress === q.addr;
              return (
                <button
                  key={`${q.addr}:${q.place ?? "out"}`}
                  type="button"
                  className={isActive ? "quick-chip is-active" : "quick-chip"}
                  onClick={() => handleSelectTerritory(q.addr, q.place)}
                >
                  {q.label}
                </button>
              );
            })}
          </nav>

          {openPanel === "warp" && registry && (
            <TerritoryWarpPopover
              registry={registry}
              activeAddress={activeAddress}
              activeRoomKey={activeRoomKey}
              liveRooms={liveRooms}
              busy={loadingMsg !== ""}
              onSelect={handleSelectTerritory}
              onOpenExplorer={() => {
                setOpenPanel("none");
                setExplorerOpen(true);
                void refreshGameLive();
              }}
              onRefreshLive={() => void refreshGameLive()}
              onClose={() => setOpenPanel("none")}
            />
          )}

          {/* Quiet auto-fading Live Activity Feed (`S_EVENT`) */}
          {openPanel !== "warp" && <ActivityFeed items={activityItems} />}
        </div>

        {/* TOP-RIGHT: Wallet Chip + Map + Avatar Studio + Controls + Live Status Pill */}
        <div className="hud-top-right">
          <div className="dock-row">
            <WalletChipButton
              wallet={wallet}
              signedInWallet={signedInWallet}
              lauRecord={myLauRecord}
              isOpen={openPanel === "wallet"}
              onClick={() => togglePanel("wallet")}
            />
            <button
              type="button"
              className={
                openPanel === "agent"
                  ? "atelier-glass dock-btn is-agent-btn is-active"
                  : agent.autopilotEnabled ||
                      agent.personal.status !== "idle" ||
                      agent.companion.status !== "idle" ||
                      companionSnap.summoned
                    ? "atelier-glass dock-btn is-agent-btn is-live"
                    : "atelier-glass dock-btn is-agent-btn"
              }
              onClick={() => togglePanel("agent")}
              aria-expanded={openPanel === "agent"}
              title="Dual-Slot AI Agents: Personal Ops & Guest Sidekick Companion [K]"
            >
              <span
                className={
                  agent.autopilotEnabled
                    ? "agent-dock-orb is-autopilot"
                    : agent.personal.status !== "idle" || agent.companion.status !== "idle"
                      ? "agent-dock-orb is-busy"
                      : companionSnap.summoned
                        ? "agent-dock-orb is-companion"
                        : "agent-dock-orb"
                }
              />
              Agent
            </button>
            <button
              type="button"
              className={
                openPanel === "gate"
                  ? "atelier-glass dock-btn is-active"
                  : "atelier-glass dock-btn"
              }
              onClick={() => togglePanel("gate")}
              aria-expanded={openPanel === "gate"}
              title="Live Territory Chain State, TxGate Journal & Policy [G]"
            >
              <span
                className={
                  territoryLive.state.status === "ok"
                    ? "chain-dot is-live"
                    : territoryLive.state.status === "loading"
                      ? "chain-dot is-loading"
                      : "chain-dot"
                }
              />
              Chain
            </button>
            <button
              type="button"
              className={
                explorerOpen
                  ? "atelier-glass dock-btn is-active"
                  : "atelier-glass dock-btn"
              }
              onClick={() => {
                setOpenPanel("none");
                setExplorerOpen(true);
                void refreshGameLive();
              }}
              aria-expanded={explorerOpen}
              title="Open 942-QING Field Explorer [F]"
            >
              Field
            </button>
            {activePlace === "territory" && (
              <button
                type="button"
                className={
                  minimapOpen && openPanel === "none"
                    ? "atelier-glass dock-btn is-active"
                    : "atelier-glass dock-btn"
                }
                onClick={() => {
                  setOpenPanel("none");
                  setMinimapOpen((v) => !v);
                }}
                aria-expanded={minimapOpen}
                title="Toggle Territory Minimap [N]"
              >
                Map
              </button>
            )}
            <button
              type="button"
              className={
                openPanel === "social"
                  ? "atelier-glass dock-btn is-active"
                  : pendingIncomingInvites.length > 0
                    ? "atelier-glass dock-btn is-live"
                    : "atelier-glass dock-btn"
              }
              onClick={() => togglePanel("social")}
              aria-expanded={openPanel === "social"}
              title="Online Roster & Join Me Invites [P]"
            >
              Social
              {pendingIncomingInvites.length > 0 && (
                <span className="dock-count-badge">{pendingIncomingInvites.length}</span>
              )}
            </button>
            <button
              type="button"
              className={
                voiceSnap.transmitting
                  ? "atelier-glass dock-btn is-ptt-live"
                  : openPanel === "audio"
                    ? "atelier-glass dock-btn is-active"
                    : ambientSnap.enabled || voiceSnap.micStatus === "ready"
                      ? "atelier-glass dock-btn is-live"
                      : "atelier-glass dock-btn"
              }
              onClick={() => togglePanel("audio")}
              onPointerDown={() => {
                if (voiceSnap.micStatus === "ready" && voiceSnap.micMode === "ptt") {
                  handlePttPressChange(true);
                }
              }}
              onPointerUp={() => handlePttPressChange(false)}
              onPointerLeave={() => handlePttPressChange(false)}
              aria-expanded={openPanel === "audio"}
              title="Spatial Voice [V] & Procedural Ambient Synth"
            >
              <span
                className={
                  voiceSnap.transmitting
                    ? "audio-dock-dot is-speaking"
                    : ambientSnap.enabled
                      ? "audio-dock-dot is-synth"
                      : voiceSnap.micStatus === "ready"
                        ? "audio-dock-dot is-ready"
                        : "audio-dock-dot"
                }
              />
              {voiceSnap.transmitting ? "PTT" : ambientSnap.enabled ? "♪ Audio" : "Audio"}
            </button>
            <button
              type="button"
              className={
                openPanel === "studio"
                  ? "atelier-glass dock-btn is-active"
                  : "atelier-glass dock-btn"
              }
              onClick={() => togglePanel("studio")}
              aria-expanded={openPanel === "studio"}
            >
              Avatar
            </button>
            <button
              type="button"
              className={
                openPanel === "controls"
                  ? "atelier-glass dock-btn is-active"
                  : "atelier-glass dock-btn"
              }
              onClick={() => togglePanel("controls")}
              aria-expanded={openPanel === "controls"}
              title="Controls & Camera"
            >
              Keys
            </button>
            <button
              type="button"
              className={
                openPanel === "diag"
                  ? "atelier-glass status-pill is-active"
                  : "atelier-glass status-pill"
              }
              onClick={() => togglePanel("diag")}
              aria-expanded={openPanel === "diag"}
              title="Live WebSocket & Heightfield Diagnostics"
            >
              <span className={`status-orb orb-${netStatus}`} />
              <span className="mono">
                {netStatus === "online"
                  ? rttMs !== null
                    ? `${rttMs} ms`
                    : "ONLINE"
                  : netStatus === "connecting"
                    ? "…"
                    : "OFFLINE"}
              </span>
            </button>
          </div>

          {openPanel === "agent" && (
            <Suspense fallback={null}>
              <AgentDrawer
                wallet={wallet}
                gate={gate}
                currentQingName={layout?.territory.name ?? shortWallet(activeAddress)}
                currentPlace={activePlace}
                companion={companionDrawerControls}
                onOpenWallet={() => setOpenPanel("wallet")}
                onOpenPolicy={() => {
                  setGateDrawerTab("policy");
                  setOpenPanel("gate");
                }}
                onClose={() => setOpenPanel("none")}
              />
            </Suspense>
          )}

          {openPanel === "wallet" && (
            <WalletPopover
              wallet={wallet}
              gate={gate}
              identityState={identityState}
              signedInWallet={signedInWallet}
              signing={signing}
              authError={authError}
              netStatus={netStatus}
              onlineEnabled={onlineEnabled}
              lauRecord={myLauRecord}
              onSignInServer={() => void handleSignInServer()}
              onSignOutServer={handleSignOutServer}
              onToggleOnline={handleToggleOnline}
              onOpenGateDrawer={() => {
                setGateDrawerTab("policy");
                setOpenPanel("gate");
              }}
              onOpenOnboarding={() => {
                setOpenPanel("none");
                setOnboardingOpen(true);
              }}
              onClose={() => setOpenPanel("none")}
            />
          )}

          {openPanel === "gate" && (
            <Suspense fallback={null}>
              <TxJournalDrawer
                initialTab={gateDrawerTab}
                registry={registry}
                territory={layout?.territory ?? activeTerritoryRecord}
                liveState={resolvedTerritoryLive}
                rpcUrl={rpcUrl}
                onRpcUrlChange={onRpcUrlChange}
                wallet={wallet}
                gate={gate}
                companionGate={companionGate}
                onWarpTerritory={(addr) => handleSelectTerritory(addr)}
                onOpenSwapDesk={() => {
                  setActiveCard(null);
                  setActionDesk(null);
                  setChainDrawer(null);
                  setSwapDeskOpen(true);
                }}
                onOpenOnboarding={() => setOnboardingOpen(true)}
                onRefreshTerritory={() => {
                  setChainReadsEnabled(true);
                  territoryLive.refresh();
                }}
                onRefreshIdentity={() => {
                  setChainReadsEnabled(true);
                  identityState.refresh();
                }}
                onClose={() => setOpenPanel("none")}
              />
            </Suspense>
          )}

          {openPanel === "audio" && (
            <AudioPopover
              netStatus={netStatus}
              signedInWallet={signedInWallet}
              voice={voiceSnap}
              ambient={ambientSnap}
              roomPeers={audioRoomPeers}
              onEnableMic={handleEnableMic}
              onDisableMic={handleDisableMic}
              onMicModeChange={handleMicModeChange}
              onPttPressChange={handlePttPressChange}
              onVoiceVolumeChange={(v) => voiceEngineRef.current?.setVoiceVolume(v)}
              onToggleMuteOthers={() =>
                voiceEngineRef.current?.setMuteOthers(!voiceSnap.muteOthers)
              }
              onTogglePeerMute={(key) => voiceEngineRef.current?.togglePeerMuted(key)}
              onToggleAmbient={handleToggleAmbient}
              onAmbientVolumeChange={(v) => ambientSynthRef.current?.setVolume(v)}
              onUnlockAudio={handleUnlockAudio}
              onRequestSignIn={handleRequestSignInFromChat}
              onClose={() => setOpenPanel("none")}
            />
          )}

          {openPanel === "social" && (
            <SocialPopover
              isOnline={netStatus === "online"}
              hasInvitesFeature={hasInvitesFeature}
              signedInWallet={signedInWallet}
              activePlace={activePlace}
              activeAddress={activeAddress}
              onlineStatus={onlineStatus}
              onlineError={onlineError}
              onlineRows={onlineRows}
              invites={allInvites}
              matches={allMatches}
              inviteNotice={inviteNotice}
              resolveChainName={(w) => lauResolverRef.current.display(w)}
              resolveTerritoryName={resolveTerritoryLabel}
              onRefreshOnline={handleRefreshOnline}
              onSendJoinInvite={handleSendJoinInvite}
              onSendGameInvite={handleSendGameInvite}
              onAnswerInvite={handleAnswerInvite}
              onOpenMatchTable={handleOpenMatchTable}
              onRequestSignIn={handleRequestSignInFromChat}
              onClose={() => setOpenPanel("none")}
            />
          )}

          {openPanel === "studio" && (
            <Suspense fallback={null}>
              <AvatarStudioPopover
                appearance={appearance}
                onChange={handleAppearanceChange}
                onClose={() => setOpenPanel("none")}
              />
            </Suspense>
          )}

          {openPanel === "diag" && (
            <DiagnosticsPopover
              serverUrl={serverUrl}
              onServerUrlChange={setServerUrl}
              status={netStatus}
              welcome={welcome}
              rttMs={rttMs}
              wsInfo={wsInfo}
              liveState={liveState}
              terrainTelemetry={terrainTelemetry}
              onToggleConnect={handleToggleOnline}
              onPingInfo={handlePingInfo}
              onRefreshLive={() => void refreshGameLive()}
              onClearCache={() => void handleClearCache()}
              onClose={() => setOpenPanel("none")}
            />
          )}

          {openPanel === "controls" && (
            <section className="atelier-popover controls-popover" aria-label="Controls Guide">
              <header className="popover-head">
                <div>
                  <h2 className="popover-title">Exploration Controls</h2>
                  <p className="popover-sub">Keyboard-only or Mouse-only</p>
                </div>
                <button
                  type="button"
                  className="icon-close"
                  onClick={() => setOpenPanel("none")}
                  aria-label="Close controls"
                >
                  ×
                </button>
              </header>
              <dl className="controls-list">
                <dt><kbd>W A S D</kbd> / Arrows</dt>
                <dd>Walk screen-aligned isometric</dd>
                <dt>Left-Click Floor</dt>
                <dd>Click-to-walk / click Pub TV or bar</dd>
                <dt><kbd>Shift</kbd> / <kbd>Ctrl</kbd></dt>
                <dd>Sprint (14 m/s) / Crouch (3 m/s)</dd>
                <dt><kbd>Space</kbd></dt>
                <dd>Lunar triple-hop</dd>
                <dt><kbd>T</kbd> / <kbd>Tab</kbd></dt>
                <dd>Focus chat / cycle Say &amp; Telegram</dd>
                <dt><kbd>V</kbd> / <kbd>P</kbd></dt>
                <dd>Push-to-Talk spatial voice / Online &amp; Invites</dd>
                <dt><kbd>1</kbd></dt>
                <dd>Toggle Dance emote</dd>
                <dt><kbd>E</kbd></dt>
                <dd>Enter doors, order at bar, inspect</dd>
                <dt>Wheel / <kbd>+</kbd> <kbd>-</kbd></dt>
                <dd>Zoom (0.5× .. 2.5×, <kbd>0</kbd> reset)</dd>
                <dt>Right-Drag / <kbd>C</kbd></dt>
                <dd>Temporary peek / recenter</dd>
                <dt><kbd>M</kbd> / <kbd>F</kbd> / <kbd>N</kbd> / <kbd>G</kbd> / <kbd>K</kbd></dt>
                <dd>Warp / Field Explorer / Minimap / Chain &amp; TxGate / AI Agent</dd>
                <dt>Touch / Pinch</dt>
                <dd>Tap floor to walk · 1-finger drag peek · 2-finger pinch zoom</dd>
              </dl>
              <div className="controls-touch-row">
                <span className="controls-touch-label">Touch Thumbstick</span>
                <div className="controls-touch-pills" role="group" aria-label="Touch controls visibility">
                  {(["auto", "on", "off"] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      className={touchControlsMode === mode ? "mini-pill-btn is-primary" : "mini-pill-btn"}
                      onClick={() => handleTouchControlsMode(mode)}
                    >
                      {mode.toUpperCase()}
                    </button>
                  ))}
                </div>
              </div>
            </section>
          )}

          {/* Collapsible Pixel Atelier Minimap (outdoors when no top-right popover is open) */}
          {activePlace === "territory" &&
            openPanel === "none" &&
            minimapOpen &&
            layout &&
            heightfield &&
            sites &&
            roads && (
              <MinimapWidget
                layout={layout}
                heightfield={heightfield}
                sites={sites}
                roads={roads}
                neighbours={neighbours}
                playerX={telemetry.x}
                playerZ={telemetry.z}
                playerYawRad={telemetry.yawRad}
                moveTarget={telemetry.moveTarget}
                peers={minimapPeers}
                companion={minimapCompanion}
                onWalkTo={(wx, wz) => {
                  setActiveCard(null);
                  playerSimRef.current.setMoveTarget(wx, wz);
                }}
                onPeekAt={(wx, wz) => {
                  stageRef.current?.peekAtWorldXZ(wx, wz);
                }}
                onInspectSite={(kind) => {
                  if (kind === "swap_hall") {
                    setActiveCard(null);
                    setActionDesk(null);
                    setChainDrawer(null);
                    setSwapDeskOpen(true);
                    return;
                  }
                  const dest =
                    kind === "fair"
                      ? { x: sites.fair.x, z: sites.fair.z + 10 }
                      : kind === "garage"
                        ? { x: sites.garage.x, z: sites.garage.z }
                        : kind === "landmark"
                          ? { x: sites.landmark.x, z: sites.landmark.z + 20 }
                          : kind === "ring"
                            ? { x: sites.ring.x, z: sites.ring.z }
                            : {
                                x: sites.swapHall.x + sites.swapHall.fwdX * 10,
                                z: sites.swapHall.z + sites.swapHall.fwdZ * 10,
                              };
                  setActiveCard(
                    buildOuterSiteCard(kind, sites, layout, () => {
                      setActiveCard(null);
                      stageRef.current?.recenterCamera();
                      playerSimRef.current.setMoveTarget(dest.x, dest.z);
                    }),
                  );
                }}
                onCollapse={() => setMinimapOpen(false)}
              />
            )}
        </div>

        {/* UNOBTRUSIVE TOP-CENTER AUTOPILOT PILL (only while Autopilot is actively steering) */}
        {agent.autopilotEnabled && agent.autopilotGoal !== "" && (
          <div className="atelier-glass autopilot-banner" role="status" aria-live="polite">
            <span className="autopilot-beacon" aria-hidden="true" />
            <span className="mono autopilot-text">
              AUTOPILOT · {agent.autopilotGoal}
            </span>
            <button
              type="button"
              className="autopilot-take-wheel-btn"
              onClick={() => {
                steeringRef.current.yieldToManualInput({
                  x: playerSimRef.current.x,
                  z: playerSimRef.current.z,
                });
                agent.setAutopilotEnabled(false);
              }}
            >
              Take Wheel
            </button>
          </div>
        )}

        {/* CINEMATIC TERRITORY / PLACE ARRIVAL BANNER */}
        {(layout || bannerOverride) && (
          <div
            className={bannerVisible ? "arrival-banner is-visible" : "arrival-banner"}
            aria-hidden={!bannerVisible}
          >
            <div className="arrival-inner">
              {layout && (
                <JuliaMedallion params={layout.params} size={44} className="arrival-medallion" />
              )}
              <div className="arrival-copy">
                <span className="arrival-eyebrow">
                  {bannerOverride
                    ? bannerOverride.eyebrow
                    : layout
                      ? `TIER ${layout.development.tierRoman} · ${layout.development.tierName.toUpperCase()} · ${layout.params.family.toUpperCase()} · ${layout.params.tier.toUpperCase()}`
                      : ""}
                </span>
                <h1 className="arrival-title">
                  {bannerOverride ? bannerOverride.title : layout?.territory.name}
                </h1>
              </div>
            </div>
            <div className="arrival-rule" />
          </div>
        )}

        {/* HOVER LANDMARK TOOLTIP */}
        {hoverHint &&
          !activeCard &&
          !tvDrawerOpen &&
          !resolvedChainDrawer &&
          !actionDesk &&
          !swapDeskOpen && (
          <div
            className="hover-tooltip"
            style={{
              left: `${Math.min(window.innerWidth - 240, hoverHint.screenX + 16)}px`,
              top: `${Math.max(16, hoverHint.screenY - 12)}px`,
            }}
          >
            <div className="hover-tooltip-title">{hoverHint.title}</div>
            <div className="hover-tooltip-sub">{hoverHint.subtitle}</div>
          </div>
        )}

        {/* SUNNY'S PUB TELEGRAM BRIDGE TV DRAWER */}
        {tvDrawerOpen && (
          <Suspense fallback={null}>
            <TelegramTvDrawer
              available={hasTelegram}
              isOnline={netStatus === "online"}
              signedInWallet={signedInWallet}
              lines={tgLines}
              statusNote={tgStatusNote}
              resolveChainName={(w) => lauResolverRef.current.display(w)}
              onSend={handleSendTelegram}
              onRequestSignIn={handleRequestSignInFromChat}
              onClose={() => setTvDrawerOpen(false)}
            />
          </Suspense>
        )}

        {/* QING HALL / THE VOID ON-CHAIN LOG & COMPOSER DRAWER */}
        {resolvedChainDrawer && !tvDrawerOpen && (
          <Suspense fallback={null}>
            <ChainFeedDrawer
              mode={resolvedChainDrawer}
              wallet={wallet}
              gate={gate}
              snapshot={identityState.snapshot}
              roomDoor={resolvedTerritoryLive.door}
              onOpenWallet={() => setOpenPanel("wallet")}
              onOpenOnboarding={() => setOnboardingOpen(true)}
              onRefreshChain={refreshChainAndIdentity}
              {...(resolvedChainDrawer.kind === "board"
                ? {
                    onRefreshFeed: () => {
                      if (activePlaceRef.current === "void") {
                        loadChainFeedForPlace("void", null, true);
                      } else if (activePlaceRef.current === "hall") {
                        loadChainFeedForPlace("hall", layoutRef.current?.territory ?? null, true);
                      }
                    },
                  }
                : {})}
              onClose={() => setChainDrawer(null)}
            />
          </Suspense>
        )}

        {/* DIEGETIC ON-CHAIN ACTION DESKS (Rod/Cone Su · Heart Beat · Sunny's Pub Bar) */}
        {actionDesk && !tvDrawerOpen && !resolvedChainDrawer && !swapDeskOpen && (
          <Suspense fallback={null}>
            <ActionDeskDrawer
              mode={actionDesk}
              territory={layout?.territory ?? activeTerritoryRecord}
              liveState={resolvedTerritoryLive}
              rpcUrl={rpcUrl}
              wallet={wallet}
              gate={gate}
              identityState={identityState}
              onOpenWallet={() => setOpenPanel("wallet")}
              onOpenOnboarding={() => {
                setActionDesk(null);
                setOnboardingOpen(true);
              }}
              onOpenSwapDesk={() => {
                setActionDesk(null);
                setSwapDeskOpen(true);
              }}
              onSuConfirmed={(side) => stageRef.current?.triggerPylonPulse(side)}
              onBeatConfirmed={() => stageRef.current?.triggerHeartBeat()}
              onSunnySay={(text, secs) => stageRef.current?.triggerSunnySay(text, secs)}
              onRefreshAll={refreshChainAndIdentity}
              onClose={() => setActionDesk(null)}
            />
          </Suspense>
        )}

        {/* SWAP HALL — PULSEX V2 & YUE HONG/HUNG EXCHANGE DESK */}
        {swapDeskOpen && !tvDrawerOpen && !resolvedChainDrawer && (
          <Suspense fallback={null}>
            <SwapDeskDrawer
              territory={layout?.territory ?? activeTerritoryRecord}
              liveState={resolvedTerritoryLive}
              knownPlayers={knownPlayers}
              rpcUrl={rpcUrl}
              wallet={wallet}
              gate={gate}
              snapshot={identityState.snapshot}
              onOpenWallet={() => setOpenPanel("wallet")}
              onRefreshAll={refreshChainAndIdentity}
              onClose={() => setSwapDeskOpen(false)}
            />
          </Suspense>
        )}

        {/* DIEGETIC INTERACTION CARD (when pressing [E] at a landmark / table) */}
        {activeCard && !tvDrawerOpen && !resolvedChainDrawer && !actionDesk && !swapDeskOpen && (
          <aside className="atelier-popover interact-card" role="dialog" aria-label={activeCard.title}>
            <header className="popover-head">
              <div>
                <span className="interact-badge">{activeCard.badge}</span>
                <h2 className="popover-title">{activeCard.title}</h2>
              </div>
              <button
                type="button"
                className="icon-close"
                onClick={() => setActiveCard(null)}
                aria-label="Dismiss"
              >
                ×
              </button>
            </header>
            <ul className="interact-lines">
              {activeCard.lines.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
            {activeCard.note !== "" && <p className="interact-note">{activeCard.note}</p>}
            {activeCard.actionLabel && activeCard.onAction && (
              <div className="interact-actions">
                <button
                  type="button"
                  className="action-btn"
                  onClick={activeCard.onAction}
                >
                  {activeCard.actionLabel}
                </button>
              </div>
            )}
          </aside>
        )}

        {/* BOTTOM-CENTER: Tactile [E] Keycap Proximity Prompt */}
        {nearPrompt &&
          !activeCard &&
          !tvDrawerOpen &&
          !resolvedChainDrawer &&
          !actionDesk &&
          !swapDeskOpen && (
          <button
            type="button"
            className="atelier-glass keycap-prompt"
            onClick={handleInteract}
          >
            <kbd className="keycap-badge">{nearPrompt.keyHint}</kbd>
            <span className="keycap-text">{nearPrompt.prompt}</span>
          </button>
        )}

        {/* BOTTOM-LEFT: Auto-Quiet Social Chat Dock (`Say`, `Telegram`) */}
        <div className="hud-bottom-left">
          <ChatDock
            netStatus={netStatus}
            signedInWallet={signedInWallet}
            hasTelegram={hasTelegram}
            roomLabel={roomDisplayLabel}
            peerCount={peerCount}
            sayLines={sayLines}
            tgLines={tgLines}
            chainContext={chatDockChainContext}
            resolveChainName={(w) => lauResolverRef.current.display(w)}
            focusSignal={chatFocusSignal}
            onSendSay={handleSendSay}
            onSendTelegram={handleSendTelegram}
            onRequestSignIn={handleRequestSignInFromChat}
          />
        </div>

        {/* BOTTOM-RIGHT: Quiet Tabular Telemetry & Quick Action Strip */}
        <div className="hud-bottom-right">
          <div className="atelier-glass telemetry-pill">
            <span className="mono telem-coords" title="Godot world metres (x, y, z) & wire yaw">
              {telemetry.x.toFixed(1)}, {telemetry.y.toFixed(1)}, {telemetry.z.toFixed(1)}
              <span className="telem-sep">·</span>
              {telemetry.yawDeg}°
            </span>
            <span className="telem-divider" />
            <button
              type="button"
              className={telemetry.pose === "dance" ? "telem-btn is-active" : "telem-btn"}
              onClick={() => playerSimRef.current.toggleDance()}
              title="Dance [1]"
            >
              Dance
            </button>
            <button
              type="button"
              className="telem-btn"
              onClick={() => stageRef.current?.recenterCamera()}
              title="Recenter Camera [C]"
            >
              Center
            </button>
            <div className="zoom-controls">
              <button
                type="button"
                className="telem-icon-btn"
                onClick={() => stageRef.current?.adjustZoom(-0.2)}
                aria-label="Zoom out"
              >
                −
              </button>
              <span className="mono zoom-readout">{zoom.toFixed(1)}×</span>
              <button
                type="button"
                className="telem-icon-btn"
                onClick={() => stageRef.current?.adjustZoom(0.2)}
                aria-label="Zoom in"
              >
                +
              </button>
            </div>
          </div>
        </div>
        {/* Mobile / Tablet Floating Virtual Thumbstick & Action Cluster */}
        <TouchControlsOverlay
          visible={
            touchOverlayEnabled &&
            openPanel === "none" &&
            !tvDrawerOpen &&
            !resolvedChainDrawer &&
            !actionDesk &&
            !swapDeskOpen &&
            !explorerOpen &&
            !onboardingOpen &&
            !poolModalOpen &&
            !duel21ModalOpen &&
            !arcadeModalState.open &&
            pendingApproval === null
          }
          nearPromptLabel={nearPrompt?.prompt ?? null}
          nearPromptKeyHint={nearPrompt?.keyHint ?? null}
          showPtt={voiceSnap.micStatus === "ready" && voiceSnap.micMode === "ptt"}
          pttActive={voiceSnap.transmitting}
          onVectorChange={(dx, dy) => {
            touchInputRef.current.screenDx = dx;
            touchInputRef.current.screenDy = dy;
          }}
          onSprintChange={(sprinting) => {
            touchInputRef.current.sprint = sprinting;
          }}
          onJump={() => {
            jumpQueuedRef.current = true;
          }}
          onInteract={handleInteract}
          onPttChange={handlePttPressChange}
        />
      </div>

      {/* Accessible Persistent "Join me" & Table Game Invite Toast Notifications */}
      <InviteToastStack
        pendingInvites={pendingIncomingInvites}
        dismissedIds={dismissedInviteToasts}
        modalOpen={
          explorerOpen ||
          onboardingOpen ||
          pendingApproval !== null ||
          poolModalOpen ||
          duel21ModalOpen ||
          arcadeModalState.open
        }
        resolveChainName={(w) => lauResolverRef.current.display(w)}
        resolveTerritoryName={resolveTerritoryLabel}
        onAccept={(id) => handleAnswerInvite(id, "accept")}
        onDecline={(id) => handleAnswerInvite(id, "decline")}
        onDismissToast={(id) =>
          setDismissedInviteToasts((prev) => {
            const next = new Set(prev);
            next.add(id);
            return next;
          })
        }
      />

      {/* Session 12: Cross-Client 8-Ball Pool Modal (`<dialog>` native top-layer, lazy) */}
      {poolModalOpen && (
        <Suspense fallback={null}>
          <PoolTableModal
            open={poolModalOpen}
            venueTitle={activePlace === "pub" ? "Sunny's Pub" : `${layout?.territory.name ?? "Rave"} Arcade`}
            venueTheme={activePlace === "pub" ? "pub" : "arcade"}
            signedInWallet={signedInWallet}
            activeMatch={activePoolMatch}
            matchVersion={matchVersion}
            wallet={wallet}
            gate={gate}
            resolveChainName={(w) => lauResolverRef.current.display(w)}
            onSendMove={handleSendMatchMove}
            onConfirmStake={handleConfirmStake}
            onRecheckWager={handleRecheckWager}
            onOpenSocial={() => {
              setPoolModalOpen(false);
              setOpenPanel("social");
              handleRefreshOnline();
            }}
            onClose={() => setPoolModalOpen(false)}
          />
        </Suspense>
      )}

      {/* Session 12: Cross-Client Twenty-One (`Duel21`) Modal (`<dialog>` native top-layer, lazy) */}
      {duel21ModalOpen && (
        <Suspense fallback={null}>
          <Duel21Modal
            open={duel21ModalOpen}
            venueTitle={activePlace === "pub" ? "Sunny's Pub" : `${layout?.territory.name ?? "Rave"} Arcade`}
            signedInWallet={signedInWallet}
            activeMatch={activeDuel21Match}
            matchVersion={matchVersion}
            wallet={wallet}
            gate={gate}
            resolveChainName={(w) => lauResolverRef.current.display(w)}
            onSendMove={handleSendMatchMove}
            onConfirmStake={handleConfirmStake}
            onRecheckWager={handleRecheckWager}
            onOpenSocial={() => {
              setDuel21ModalOpen(false);
              setOpenPanel("social");
              handleRefreshOnline();
            }}
            onClose={() => setDuel21ModalOpen(false)}
          />
        </Suspense>
      )}

      {/* Session 12–13: Playable 320×240 Retro Arcade CRT & 6-Game Daily Challenge Modal (lazy) */}
      {arcadeModalState.open && clientRef.current && (
        <Suspense fallback={null}>
          <ArcadeCabinetModal
            open={arcadeModalState.open}
            initialGameId={arcadeModalState.gameId}
            initialTab={arcadeModalState.tab}
            qingAddress={activePlace === "pub" ? SUNFLOWER_QING : activeAddress}
            venueTitle={activePlace === "pub" ? "Sunny's Pub" : `${layout?.territory.name ?? "Rave"} Arcade`}
            rpcUrl={rpcUrl}
            netClient={clientRef.current}
            isOnline={netStatus === "online"}
            hasDailyFeature={hasDailyFeature}
            signedInWallet={signedInWallet}
            wallet={wallet}
            gate={gate}
            resolveChainName={(w) => lauResolverRef.current.display(w)}
            onRequestSignIn={handleRequestSignInFromChat}
            onClose={() => setArcadeModalState((prev) => ({ ...prev, open: false }))}
          />
        </Suspense>
      )}

      {/* Full 942+ QING Field Explorer Modal (`<dialog>` native top-layer, lazy) */}
      {explorerOpen && registry && (
        <Suspense fallback={null}>
          <FieldExplorerModal
            open={explorerOpen}
            registry={registry}
            rpcUrl={rpcUrl}
            activeAddress={activeAddress}
            activePlace={activePlace}
            liveRooms={liveRooms}
            syncStatus={syncStatus}
            busy={loadingMsg !== ""}
            onWarpTerritory={(addr) => handleSelectTerritory(addr)}
            onWarpPub={() => handleSelectTerritory(SUNFLOWER_QING, "pub")}
            onWarpVoid={() => handleSelectTerritory(VOID_CONTRACT_ADDRESS, "void")}
            onSyncNewQings={() => void handleSyncNewQings()}
            onRefreshLive={() => void refreshGameLive()}
            onClose={() => setExplorerOpen(false)}
          />
        </Suspense>
      )}

      {/* Guided Dysnomia On-Chain Onboarding Wizard (`<dialog>` native top-layer, lazy) */}
      {onboardingOpen && (
        <Suspense fallback={null}>
          <OnboardingModal
            open={onboardingOpen}
            rpcUrl={rpcUrl}
            wallet={wallet}
            gate={gate}
            identityState={identityState}
            onOpenWallet={() => setOpenPanel("wallet")}
            onClose={() => setOnboardingOpen(false)}
          />
        </Suspense>
      )}

      {/* Mandatory `txGate` Transaction Approval Modal (`<dialog>` native top-layer) */}
      <TxApprovalModal
        pending={pendingApproval}
        walletMode={pendingApproval?.actor === "companion" ? companionWallet.mode : wallet.mode}
        policy={pendingApproval?.actor === "companion" ? companionGate.policy : gate.policy}
        counters={pendingApproval?.actor === "companion" ? companionGate.counters : gate.counters}
        onResolve={resolveApproval}
      />
    </div>
  );
}
