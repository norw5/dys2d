/**
 * PixiJS v8 Isometric Stage, Camera Controller, Remote Peer Renderer &
 * Blind-Spot Occlusion Manager (supports both Outdoor Territories & Interiors!).
 *
 * Enforces Standing Rendering Laws (AGENTS.md §3.10–11):
 *  - `TextureStyle.defaultOptions.scaleMode = 'nearest'`, `antialias: false`, `roundPixels: true`
 *  - Back-to-front painter depth sorting (`zIndex = Math.round((x + z) * 100)`)
 *  - Automatic proximity occlusion fade (`alpha -> 0.28`) whenever the local
 *    player, any remote peer, or the hovered mouse cursor passes behind a tall structure
 *  - Dedicated top-layer X-ray silhouette + nameplate + speech bubble pass
 *  - Front-wall cutaways in Sunny's Pub interior (zero blind spots)
 *  - Smooth camera follow + mouse-wheel zoom (0.5×..2.5×) + right/middle-drag peek
 */

import { Application, CanvasSource, Container, Sprite, Texture, TextureStyle } from "pixi.js";
import type { CoreLayout } from "@/world/coreLayout";
import { DeepField, type DeepFieldParams } from "@/world/deepField";
import type { JuliaHeightfield } from "@/world/heightfield";
import type { InteriorSpec, SunnyPubSpec } from "@/world/interiors";
import type { TerritoryNeighbours } from "@/world/neighbours";
import type { TerritoryRoadNetwork } from "@/world/roads";
import type { RoomFeedState } from "@/world/roomFeed";
import { territoryGroundHeightAt, type TerritorySites } from "@/world/sites";
import type { TgLine } from "@/net/telegram";
import type { ActiveSpeechBubble, SampledRemotePeer } from "@/sim/peerRegistry";
import {
  buildCoreArchitecture,
  type BuiltArchitecture,
  type OccluderItem,
  type WellReadoutMap,
} from "./buildings";
import { buildOuterWorld, type BuiltOuterWorld } from "./outerSites";
import {
  buildSunnyPubInterior,
  type BuiltInterior,
  type InteriorClickTarget,
} from "./interiorRenderer";
import {
  buildQingHallInterior,
  buildRaveArcadeInterior,
  buildVoidPlaceInterior,
} from "./placesRenderer";
import {
  AutopilotPathEffect,
  AvatarVisualRig,
  BumpBurstEffect,
  DestinationRingEffect,
  StarfieldBackdrop,
  clampZoom,
} from "./effects";
import {
  screenToTerrainXZ,
  screenToWorldXZ,
  wireYawToIsoFacing,
  worldDepth,
  worldToScreen,
  type WorldXZ,
} from "./projection";
import {
  AvatarSpriteFactory,
  type AvatarAppearance,
  type AvatarPose,
} from "./spriteFactory";
import { bakeTerritoryTerrain } from "./terrainBaker";

export interface StageCompanionSample {
  readonly name: string;
  readonly appearance: AvatarAppearance;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly groundY: number;
  readonly wireYaw: number;
  readonly pose: AvatarPose;
  readonly animFrame: number;
  readonly bubbles: readonly ActiveSpeechBubble[];
  readonly steeringWaypoints?: ReadonlyArray<{ readonly x: number; readonly z: number }>;
}

export interface StageActorSample {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly groundY: number;
  readonly wireYaw: number;
  readonly pose: AvatarPose;
  readonly animFrame: number;
  readonly speaking?: boolean;
  readonly moveTarget: { readonly x: number; readonly z: number } | null;
  readonly bubbles?: readonly ActiveSpeechBubble[];
  readonly remotePeers?: readonly SampledRemotePeer[];
  readonly companion?: StageCompanionSample | null;
}

export interface StageHoverHint {
  readonly title: string;
  readonly subtitle: string;
  readonly screenX: number;
  readonly screenY: number;
}

export interface IsometricStageCallbacks {
  readonly onFrame: (dt: number) => StageActorSample | null;
  readonly onTerrainClick: (world: WorldXZ) => void;
  readonly onInteriorInteractiveClick?: (target: InteriorClickTarget) => void;
  readonly onZoomChange?: (zoom: number) => void;
  readonly onHoverHint?: (hint: StageHoverHint | null) => void;
}

const OCCLUDE_ALPHA = 0.28;
const OCCLUDE_PAD_X = 24;
const OCCLUDE_PAD_Y = 26;

const REMOTE_XRAY_VERIFIED: readonly [number, number, number] = [180, 232, 255];
const REMOTE_XRAY_GUEST: readonly [number, number, number] = [176, 188, 212];
const COMPANION_XRAY_RGB: readonly [number, number, number] = [226, 196, 255];
const COMPANION_NAME_HEX = "#e2c4ff";

export class IsometricStage {
  private readonly host: HTMLElement;
  private readonly callbacks: IsometricStageCallbacks;
  private app: Application | null = null;
  private destroyed = false;

  private readonly backdrop = new StarfieldBackdrop();
  private readonly worldRoot = new Container();
  private readonly terrainLayer = new Container();
  private readonly terracePadLayer = new Container();
  private readonly groundEffectsLayer = new Container();
  private readonly entityLayer = new Container();
  private readonly overheadLayer = new Container();
  private readonly xrayLayer = new Container();

  private readonly spriteFactory = new AvatarSpriteFactory();
  private readonly destRing = new DestinationRingEffect();
  private readonly bumpBursts = new BumpBurstEffect();
  private readonly autopilotPathEffect = new AutopilotPathEffect();
  private readonly companionPathEffect = new AutopilotPathEffect({
    railColor: 0xb37cff,
    dashColor: 0xd8b4ff,
    beaconColor: 0xf7d88b,
  });
  private autopilotWaypoints: ReadonlyArray<{ readonly x: number; readonly z: number }> = [];
  private readonly playerRig: AvatarVisualRig;
  private readonly companionRig: AvatarVisualRig;
  private readonly remoteRigs = new Map<number, AvatarVisualRig>();

  private sceneMode: "none" | "territory" | "interior" = "none";
  private layout: CoreLayout | null = null;
  private heightfield: JuliaHeightfield | null = null;
  private sites: TerritorySites | null = null;
  private architecture: BuiltArchitecture | null = null;
  private outerWorld: BuiltOuterWorld | null = null;
  private territoryOccluders: OccluderItem[] = [];
  private interiorSpec: InteriorSpec | null = null;
  private builtInterior: BuiltInterior | null = null;
  private terrainTextures: Texture[] = [];
  private appearance: AvatarAppearance;
  private playerDisplayName = "YOU";
  private xrayRgb: readonly [number, number, number] = [168, 230, 255];

  // Camera state (world-stage pixels at zoom 1x)
  private camX = 0;
  private camY = 0;
  private camInitialized = false;
  private zoom = 1.0;
  private targetZoom = 1.0;
  private peekX = 0;
  private peekY = 0;
  private draggingPeek = false;
  private dragLastX = 0;
  private dragLastY = 0;
  private pointerScreenX = -9999;
  private pointerScreenY = -9999;
  private pointerInside = false;
  private elapsed = 0;
  private lastHoverId: string | null = null;

  private resizeObserver: ResizeObserver | null = null;

  constructor(
    host: HTMLElement,
    initialAppearance: AvatarAppearance,
    callbacks: IsometricStageCallbacks,
  ) {
    this.host = host;
    this.appearance = initialAppearance;
    this.callbacks = callbacks;
    this.playerRig = new AvatarVisualRig("YOU");
    this.companionRig = new AvatarVisualRig("✦ Kitsune", COMPANION_NAME_HEX, {
      companionAura: true,
    });
    this.companionRig.setVisible(false);

    this.entityLayer.sortableChildren = true;
    this.worldRoot.addChild(this.terrainLayer);
    this.worldRoot.addChild(this.terracePadLayer);
    this.worldRoot.addChild(this.groundEffectsLayer);
    this.worldRoot.addChild(this.entityLayer);
    this.worldRoot.addChild(this.overheadLayer);
    this.worldRoot.addChild(this.xrayLayer);

    this.groundEffectsLayer.addChild(this.autopilotPathEffect.container);
    this.groundEffectsLayer.addChild(this.companionPathEffect.container);
    this.groundEffectsLayer.addChild(this.destRing.container);
    this.groundEffectsLayer.addChild(this.playerRig.groundShadow);
    this.groundEffectsLayer.addChild(this.companionRig.groundShadow);
    this.entityLayer.addChild(this.playerRig.entityContainer);
    this.entityLayer.addChild(this.companionRig.entityContainer);
    this.xrayLayer.addChild(this.bumpBursts.container);
    this.xrayLayer.addChild(this.playerRig.xrayContainer);
    this.xrayLayer.addChild(this.companionRig.xrayContainer);
  }

  async init(): Promise<void> {
    TextureStyle.defaultOptions.scaleMode = "nearest";

    const app = new Application();
    await app.init({
      background: 0x05070e,
      antialias: false,
      roundPixels: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      autoDensity: true,
      resizeTo: this.host,
      powerPreference: "high-performance",
    });

    if (this.destroyed) {
      app.destroy(true, { children: true });
      return;
    }

    this.app = app;
    const canvas = app.canvas;
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.display = "block";
    canvas.style.imageRendering = "pixelated";
    canvas.style.touchAction = "none";
    canvas.tabIndex = 0;
    this.host.appendChild(canvas);

    app.stage.addChild(this.backdrop.container);
    app.stage.addChild(this.worldRoot);
    this.backdrop.resize(app.screen.width, app.screen.height);

    this.bindInputListeners(canvas);

    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => {
        if (!this.app) return;
        this.app.resize();
        this.backdrop.resize(this.app.screen.width, this.app.screen.height);
      });
      this.resizeObserver.observe(this.host);
    }

    app.ticker.add((ticker) => {
      const dt = Math.min(0.05, ticker.deltaMS / 1000);
      this.tick(dt);
    });
  }

  setAppearance(appearance: AvatarAppearance): void {
    this.appearance = appearance;
  }

  setPlayerName(name: string): void {
    this.playerDisplayName = name;
    const primaryHex =
      this.sceneMode === "interior"
        ? this.interiorAccentHex()
        : (this.layout?.primaryHex ?? "#a8e6ff");
    this.playerRig.setName(name, primaryHex);
  }

  private interiorAccentHex(): string {
    const spec = this.interiorSpec;
    if (!spec) return "#a8e6ff";
    if (spec.placeKind === "pub") return "#ffd27a";
    if (spec.placeKind === "hall") return spec.primaryHex;
    if (spec.placeKind === "arcade") return spec.style.uvHex[0];
    return "#b9a6ff";
  }

  setZoom(nextZoom: number): void {
    this.targetZoom = clampZoom(nextZoom);
    this.callbacks.onZoomChange?.(this.targetZoom);
  }

  adjustZoom(delta: number): void {
    this.setZoom(this.targetZoom + delta);
  }

  recenterCamera(): void {
    this.peekX = 0;
    this.peekY = 0;
  }

  /** Smoothly pans the temporary peek camera offset to inspect a world `(x, z)` spot. */
  peekAtWorldXZ(x: number, z: number): void {
    const refY = this.currentRefY();
    const y = this.groundHeightAtXZ(x, z);
    const pt = worldToScreen(x, y, z, refY);
    this.peekX = pt.sx - this.camX;
    this.peekY = pt.sy - 24 - this.camY;
  }

  triggerHeartBeat(): void {
    this.architecture?.triggerHeartBeat();
  }

  triggerPylonPulse(side: "rod" | "cone" | "both" = "both"): void {
    this.architecture?.triggerPylonPulse(side);
  }

  /** Plays a crisp pixel knock-spark & avatar recoil ripple when a bump occurs. */
  triggerBumpEffect(opts: {
    readonly target: "local" | number;
    readonly x: number;
    readonly y: number;
    readonly z: number;
    readonly dirX: number;
    readonly dirZ: number;
    readonly level: number;
  }): void {
    this.bumpBursts.trigger(opts.x, opts.y, opts.z, opts.dirX, opts.dirZ, opts.level);
    if (opts.target === "local") {
      this.playerRig.triggerRecoil(opts.dirX, opts.dirZ, opts.level);
    } else {
      this.remoteRigs.get(opts.target)?.triggerRecoil(opts.dirX, opts.dirZ, opts.level);
    }
  }

  setPubTelegramState(available: boolean, latestLine: TgLine | null, speaker?: string): void {
    this.builtInterior?.setTelegramState?.(available, latestLine, speaker);
  }

  triggerSunnySay(text: string, seconds?: number): void {
    this.builtInterior?.triggerSunnySay?.(text, seconds);
  }

  setInteriorChainFeed(feed: RoomFeedState): void {
    this.builtInterior?.setChainFeed?.(feed);
  }

  /** Renders a cyan-gold isometric waypoint trail on the ground while Autopilot is steering. */
  setAutopilotPath(
    waypoints: ReadonlyArray<{ readonly x: number; readonly z: number }>,
  ): void {
    this.autopilotWaypoints = waypoints;
  }

  /**
   * Seamlessly upgrades the live territory's `BarColumns` skyscrapers and 3 Well
   * reservoir labels/spires in-place when real-time PulseChain `TerritoryState` arrives —
   * zero terrain re-bake and zero camera jump!
   */
  updateLiveTerritoryOverlay(
    nextLayout: CoreLayout | null,
    wellReadouts: WellReadoutMap | null,
  ): void {
    if (this.sceneMode !== "territory" || !this.architecture) return;
    this.architecture.setWellReadouts(wellReadouts);
    if (nextLayout && this.layout && nextLayout.territory.address === this.layout.territory.address) {
      this.layout = nextLayout;
      this.architecture.updateBarColumns(
        nextLayout.barColumns,
        nextLayout.development.energy,
      );
    }
    this.territoryOccluders = [
      ...this.architecture.getOccluders(),
      ...(this.outerWorld?.occluders ?? []),
    ];
  }

  /**
   * Mounts an outdoor territory's baked Julia terrain + A* roads + Core Cluster +
   * Outer Sites (Fair, Garage, Landmark, Ring, SwapHall) + Border Force Field Gates,
   * disposing any previous scene's GPU textures.
   */
  loadTerritory(
    layout: CoreLayout,
    heightfield: JuliaHeightfield,
    sites?: TerritorySites | null,
    roads?: TerritoryRoadNetwork | null,
    neighbours?: TerritoryNeighbours | null,
  ): void {
    this.clearScene();

    this.sceneMode = "territory";
    this.layout = layout;
    this.heightfield = heightfield;
    this.sites = sites ?? null;
    this.interiorSpec = null;
    this.builtInterior = null;
    this.camInitialized = false;
    this.peekX = 0;
    this.peekY = 0;

    const primary = DeepField.rgbToUint24(layout.params.color);
    const secondary = DeepField.rgbToUint24(layout.params.color2);
    this.xrayRgb = [
      Math.min(255, Math.round(layout.params.color[0] * 185 + 70)),
      Math.min(255, Math.round(layout.params.color[1] * 185 + 70)),
      Math.min(255, Math.round(layout.params.color[2] * 185 + 70)),
    ];

    this.backdrop.setPalette(primary, secondary, 0x05070e);
    this.destRing.setTint(primary);
    this.playerRig.setName(this.playerDisplayName, layout.primaryHex);

    const baked = bakeTerritoryTerrain(
      heightfield,
      layout.params,
      layout.development.tier,
      this.sites,
      roads ?? null,
    );
    for (const layer of [baked.outer, baked.core]) {
      const tex = new Texture({
        source: new CanvasSource({
          resource: layer.canvas,
          scaleMode: "nearest",
        }),
      });
      this.terrainTextures.push(tex);
      const spr = new Sprite(tex);
      spr.position.set(layer.worldOffsetX, layer.worldOffsetY);
      spr.scale.set(layer.displayScale);
      spr.roundPixels = true;
      this.terrainLayer.addChild(spr);
    }

    this.architecture = buildCoreArchitecture(
      layout,
      this.entityLayer,
      this.overheadLayer,
      this.spriteFactory,
    );

    if (this.sites && roads && neighbours) {
      this.outerWorld = buildOuterWorld({
        layout,
        sites: this.sites,
        roads,
        neighbours,
        groundAt: (x, z) => territoryGroundHeightAt(x, z, heightfield, this.sites),
        groundEffectsLayer: this.terracePadLayer,
        entityLayer: this.entityLayer,
      });
    } else {
      this.outerWorld = null;
    }

    this.territoryOccluders = [
      ...this.architecture.occluders,
      ...(this.outerWorld?.occluders ?? []),
    ];
  }

  /**
   * Mounts any of the 4 walk-in interior places (`pub`, `hall`, `arcade`, `void`)
   * with zero-blind-spot South & East cutaways and exact `floor_y = 0.0`.
   */
  loadInterior(spec: InteriorSpec, params?: DeepFieldParams | null): void {
    this.clearScene();

    this.sceneMode = "interior";
    this.interiorSpec = spec;
    this.architecture = null;
    this.camInitialized = false;
    this.peekX = 0;
    this.peekY = 0;

    if (spec.placeKind === "pub") {
      this.xrayRgb = [255, 212, 132];
      this.backdrop.setPalette(0xffb85c, 0x45d8ff, 0x07060b, false);
      this.destRing.setTint(0xffcf6b);
      this.playerRig.setName(this.playerDisplayName, "#ffd27a");
      this.builtInterior = buildSunnyPubInterior(
        spec,
        this.terrainLayer,
        this.entityLayer,
        this.overheadLayer,
        this.spriteFactory,
      );
      return;
    }

    if (spec.placeKind === "hall") {
      const p =
        params ??
        DeepField.params("0", spec.qingAddress);
      const primary = DeepField.rgbToUint24(p.color);
      const secondary = DeepField.rgbToUint24(p.color2);
      this.xrayRgb = [
        Math.min(255, Math.round(p.color[0] * 185 + 70)),
        Math.min(255, Math.round(p.color[1] * 185 + 70)),
        Math.min(255, Math.round(p.color[2] * 185 + 70)),
      ];
      this.backdrop.setPalette(primary, secondary, 0x050812, false);
      this.destRing.setTint(primary);
      this.playerRig.setName(this.playerDisplayName, spec.primaryHex);
      this.builtInterior = buildQingHallInterior(
        spec,
        p,
        this.terrainLayer,
        this.entityLayer,
        this.overheadLayer,
        this.spriteFactory,
      );
      return;
    }

    if (spec.placeKind === "arcade") {
      const uv0 = spec.style.uvUint[0];
      const uv1 = spec.style.uvUint[1];
      this.xrayRgb = [215, 168, 255];
      this.backdrop.setPalette(uv0, uv1, 0x04020a, false);
      this.destRing.setTint(uv0);
      this.playerRig.setName(this.playerDisplayName, spec.style.uvHex[0]);
      this.builtInterior = buildRaveArcadeInterior(
        spec,
        this.terrainLayer,
        this.entityLayer,
        this.overheadLayer,
        this.spriteFactory,
      );
      return;
    }

    // The Void (global floating glass sanctuary in cosmic abyss)
    this.xrayRgb = [194, 174, 255];
    this.backdrop.setPalette(0x8a6bff, 0x70d8ff, 0x04020c, false);
    this.destRing.setTint(0x9b82ff);
    this.playerRig.setName(this.playerDisplayName, "#c4b5ff");
    this.builtInterior = buildVoidPlaceInterior(
      spec,
      this.terrainLayer,
      this.entityLayer,
      this.overheadLayer,
      this.spriteFactory,
    );
  }

  /** Convenience wrapper preserving Session 3's Sunny's Pub entry point. */
  loadSunnyPub(spec: SunnyPubSpec): void {
    this.loadInterior(spec);
  }

  private clearRemoteRigs(): void {
    for (const rig of this.remoteRigs.values()) {
      this.groundEffectsLayer.removeChild(rig.groundShadow);
      this.entityLayer.removeChild(rig.entityContainer);
      this.xrayLayer.removeChild(rig.xrayContainer);
      rig.destroy();
    }
    this.remoteRigs.clear();
  }

  private clearScene(): void {
    this.clearRemoteRigs();
    this.bumpBursts.clear();

    for (const child of this.terrainLayer.removeChildren()) {
      child.destroy({ children: true });
    }
    for (const child of this.terracePadLayer.removeChildren()) {
      child.destroy({ children: true });
    }
    for (const tex of this.terrainTextures) {
      tex.destroy(true);
    }
    this.terrainTextures = [];

    if (this.architecture) {
      for (const tex of this.architecture.ownedTextures) {
        tex.destroy(true);
      }
      this.architecture = null;
    }
    this.outerWorld = null;
    this.territoryOccluders = [];
    this.sites = null;

    if (this.builtInterior) {
      for (const tex of this.builtInterior.ownedTextures) {
        tex.destroy(true);
      }
      this.builtInterior = null;
    }

    // Remove scene architecture while preserving the persistent local player & companion rigs
    for (const child of [...this.entityLayer.children]) {
      if (
        child !== this.playerRig.entityContainer &&
        child !== this.companionRig.entityContainer
      ) {
        this.entityLayer.removeChild(child);
        child.destroy({ children: true });
      }
    }
    for (const child of this.overheadLayer.removeChildren()) {
      child.destroy({ children: true });
    }
    this.lastHoverId = null;
    this.callbacks.onHoverHint?.(null);
  }

  private bindInputListeners(canvas: HTMLCanvasElement): void {
    const onContextMenu = (e: MouseEvent) => e.preventDefault();
    const activeTouches = new Map<number, { x: number; y: number }>();
    let touchTapId: number | null = null;
    let touchStartX = 0;
    let touchStartY = 0;
    let touchMovedBeyondTap = false;
    let lastPinchDist = 0;
    let lastPinchMidX = 0;
    let lastPinchMidY = 0;

    const triggerGroundOrInteractiveTap = (clientX: number, clientY: number) => {
      const rect = canvas.getBoundingClientRect();
      const localX = clientX - rect.left;
      const localY = clientY - rect.top;
      const worldStage = this.canvasToWorldStage(localX, localY);

      if (this.sceneMode === "interior" && this.builtInterior) {
        const hit = this.builtInterior.hitTestInteractive(worldStage.x, worldStage.y);
        if (hit) {
          this.callbacks.onInteriorInteractiveClick?.(hit);
          return;
        }
        const picked = screenToWorldXZ(worldStage.x, worldStage.y, 0, 0);
        this.callbacks.onTerrainClick(picked);
        return;
      }

      if (this.sceneMode === "territory" && this.layout && this.heightfield) {
        const picked = screenToTerrainXZ(
          worldStage.x,
          worldStage.y,
          (x, z) => this.groundHeightAtXZ(x, z),
          this.layout.coreHeight,
          this.layout.coreHeight,
        );
        this.callbacks.onTerrainClick(picked);
      }
    };

    const onPointerDown = (e: PointerEvent) => {
      canvas.focus();

      // Multi-touch path: single-finger tap-to-walk / drag-peek, two-finger pinch-zoom + pan
      if (e.pointerType === "touch") {
        activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        try {
          canvas.setPointerCapture(e.pointerId);
        } catch {
          /* ignore synthetic pointer events */
        }
        if (activeTouches.size === 1) {
          touchTapId = e.pointerId;
          touchStartX = e.clientX;
          touchStartY = e.clientY;
          touchMovedBeyondTap = false;
          this.dragLastX = e.clientX;
          this.dragLastY = e.clientY;
        } else if (activeTouches.size === 2) {
          // Entering 2-finger pinch gesture: cancel pending tap-to-walk
          touchTapId = null;
          touchMovedBeyondTap = true;
          const pts = [...activeTouches.values()];
          lastPinchDist = Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y);
          lastPinchMidX = (pts[0]!.x + pts[1]!.x) * 0.5;
          lastPinchMidY = (pts[0]!.y + pts[1]!.y) * 0.5;
        }
        return;
      }

      if (e.button === 2 || e.button === 1) {
        this.draggingPeek = true;
        this.dragLastX = e.clientX;
        this.dragLastY = e.clientY;
        canvas.setPointerCapture(e.pointerId);
        return;
      }
      if (e.button !== 0) return;

      triggerGroundOrInteractiveTap(e.clientX, e.clientY);
    };

    const onPointerMove = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      this.pointerScreenX = e.clientX - rect.left;
      this.pointerScreenY = e.clientY - rect.top;
      this.pointerInside = e.pointerType !== "touch";

      if (e.pointerType === "touch" && activeTouches.has(e.pointerId)) {
        activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (activeTouches.size >= 2) {
          const pts = [...activeTouches.values()];
          const dist = Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y);
          const midX = (pts[0]!.x + pts[1]!.x) * 0.5;
          const midY = (pts[0]!.y + pts[1]!.y) * 0.5;
          if (lastPinchDist > 8 && dist > 8) {
            const ratio = dist / lastPinchDist;
            this.targetZoom = Math.max(0.5, Math.min(2.5, this.targetZoom * ratio));
            this.callbacks.onZoomChange?.(this.targetZoom);
          }
          this.peekX -= (midX - lastPinchMidX) / this.zoom;
          this.peekY -= (midY - lastPinchMidY) / this.zoom;
          lastPinchDist = dist;
          lastPinchMidX = midX;
          lastPinchMidY = midY;
          return;
        }
        if (activeTouches.size === 1) {
          if (!touchMovedBeyondTap && Math.hypot(e.clientX - touchStartX, e.clientY - touchStartY) > 14) {
            touchMovedBeyondTap = true;
          }
          if (touchMovedBeyondTap) {
            this.peekX -= (e.clientX - this.dragLastX) / this.zoom;
            this.peekY -= (e.clientY - this.dragLastY) / this.zoom;
          }
          this.dragLastX = e.clientX;
          this.dragLastY = e.clientY;
        }
        return;
      }

      if (this.draggingPeek) {
        const dx = (e.clientX - this.dragLastX) / this.zoom;
        const dy = (e.clientY - this.dragLastY) / this.zoom;
        this.peekX -= dx;
        this.peekY -= dy;
        this.dragLastX = e.clientX;
        this.dragLastY = e.clientY;
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (e.pointerType === "touch") {
        const wasTap = touchTapId === e.pointerId && !touchMovedBeyondTap && activeTouches.size === 1;
        activeTouches.delete(e.pointerId);
        if (canvas.hasPointerCapture(e.pointerId)) {
          canvas.releasePointerCapture(e.pointerId);
        }
        if (activeTouches.size < 2) {
          lastPinchDist = 0;
        }
        if (activeTouches.size === 0) {
          touchTapId = null;
          touchMovedBeyondTap = false;
        }
        if (wasTap) {
          triggerGroundOrInteractiveTap(e.clientX, e.clientY);
        }
        return;
      }

      if (this.draggingPeek) {
        this.draggingPeek = false;
        if (canvas.hasPointerCapture(e.pointerId)) {
          canvas.releasePointerCapture(e.pointerId);
        }
      }
    };

    const onPointerCancel = (e: PointerEvent) => {
      activeTouches.delete(e.pointerId);
      if (activeTouches.size === 0) {
        touchTapId = null;
        touchMovedBeyondTap = false;
        lastPinchDist = 0;
      }
      this.draggingPeek = false;
    };

    const onPointerLeave = () => {
      this.pointerInside = false;
      this.draggingPeek = false;
      if (this.lastHoverId !== null) {
        this.lastHoverId = null;
        this.callbacks.onHoverHint?.(null);
      }
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const step = e.deltaY > 0 ? -0.15 : 0.15;
      this.adjustZoom(step);
    };

    canvas.addEventListener("contextmenu", onContextMenu);
    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", onPointerCancel);
    canvas.addEventListener("pointerleave", onPointerLeave);
    canvas.addEventListener("wheel", onWheel, { passive: false });

    this.unbindInput = () => {
      canvas.removeEventListener("contextmenu", onContextMenu);
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerCancel);
      canvas.removeEventListener("pointerleave", onPointerLeave);
      canvas.removeEventListener("wheel", onWheel);
    };
  }

  private unbindInput: (() => void) | null = null;

  private canvasToWorldStage(cx: number, cy: number): { readonly x: number; readonly y: number } {
    const sw = this.app?.screen.width ?? 1;
    const sh = this.app?.screen.height ?? 1;
    return {
      x: (cx - sw * 0.5) / this.zoom + (this.camX + this.peekX),
      y: (cy - sh * 0.5) / this.zoom + (this.camY + this.peekY),
    };
  }

  private groundHeightAtXZ(x: number, z: number): number {
    if (this.sceneMode === "interior") return 0.0;
    return this.heightfield
      ? territoryGroundHeightAt(x, z, this.heightfield, this.sites)
      : 0.0;
  }

  private currentRefY(): number {
    if (this.sceneMode === "interior") return 0.0;
    return this.layout?.coreHeight ?? 0.0;
  }

  private tick(dt: number): void {
    if (!this.app) return;
    this.elapsed += dt;

    const actor = this.callbacks.onFrame(dt);
    if (!actor || this.sceneMode === "none") return;

    const refY = this.currentRefY();

    // 1. Update animated world or interior architecture
    if (this.sceneMode === "territory") {
      this.architecture?.update(dt, this.elapsed);
      this.outerWorld?.update(dt, this.elapsed);
    } else if (this.sceneMode === "interior") {
      this.builtInterior?.update(dt, this.elapsed, { x: actor.x, z: actor.z });
    }

    // 2. Smooth zoom & camera follow (snaps peek back when moving!)
    const zoomRate = 1 - Math.exp(-dt * 12);
    this.zoom += (this.targetZoom - this.zoom) * zoomRate;

    const actorScreen = worldToScreen(actor.x, actor.groundY, actor.z, refY);
    if (!this.camInitialized) {
      this.camX = actorScreen.sx;
      this.camY = actorScreen.sy - 24;
      this.camInitialized = true;
    } else {
      const followRate = 1 - Math.exp(-dt * 9);
      this.camX += (actorScreen.sx - this.camX) * followRate;
      this.camY += (actorScreen.sy - 24 - this.camY) * followRate;
    }

    if (!this.draggingPeek && (actor.pose === "walk" || actor.moveTarget !== null)) {
      const snapRate = 1 - Math.exp(-dt * 7);
      this.peekX *= 1 - snapRate;
      this.peekY *= 1 - snapRate;
      if (Math.hypot(this.peekX, this.peekY) < 0.5) {
        this.peekX = 0;
        this.peekY = 0;
      }
    }

    const sw = this.app.screen.width;
    const sh = this.app.screen.height;
    const viewCenterX = this.camX + this.peekX;
    const viewCenterY = this.camY + this.peekY;

    this.worldRoot.scale.set(this.zoom);
    this.worldRoot.position.set(
      Math.round(sw * 0.5 - viewCenterX * this.zoom),
      Math.round(sh * 0.5 - viewCenterY * this.zoom),
    );
    this.backdrop.updateParallax(viewCenterX, viewCenterY);

    // 3. Click-to-walk destination ring & Opt-In Autopilot waypoint trail
    const targetWithY = actor.moveTarget
      ? {
          x: actor.moveTarget.x,
          y: this.groundHeightAtXZ(actor.moveTarget.x, actor.moveTarget.z),
          z: actor.moveTarget.z,
        }
      : null;
    this.destRing.update(targetWithY, refY, this.elapsed);

    if (this.autopilotWaypoints.length > 0) {
      const trailWithY = this.autopilotWaypoints.map((wp) => ({
        x: wp.x,
        y: this.groundHeightAtXZ(wp.x, wp.z),
        z: wp.z,
      }));
      this.autopilotPathEffect.update(
        { x: actor.x, y: actor.groundY, z: actor.z },
        trailWithY,
        refY,
        this.elapsed,
      );
    } else {
      this.autopilotPathEffect.update(
        { x: actor.x, y: actor.groundY, z: actor.z },
        [],
        refY,
        this.elapsed,
      );
    }

    // 4. Automatic Proximity Occlusion Fade (local + ALL remote peers + cursor!)
    const remotePeers = actor.remotePeers ?? [];
    const occluders: readonly OccluderItem[] =
      this.sceneMode === "territory"
        ? this.territoryOccluders
        : (this.builtInterior?.occluders ?? []);

    const makeActorBox = (x: number, y: number, z: number) => {
      const pt = worldToScreen(x, y, z, refY);
      return {
        depth: worldDepth(x, z),
        minX: pt.sx - OCCLUDE_PAD_X,
        maxX: pt.sx + OCCLUDE_PAD_X,
        minY: pt.sy - 56 - OCCLUDE_PAD_Y * 0.5,
        maxY: pt.sy + 8,
      };
    };

    const playerBox = makeActorBox(actor.x, actor.y, actor.z);
    const comp = actor.companion ?? null;
    const companionBox = comp ? makeActorBox(comp.x, comp.y, comp.z) : null;
    const peerBoxes = remotePeers.map((p) => ({
      id: p.id,
      box: makeActorBox(p.x, p.y, p.z),
      occluded: false,
    }));

    let pointerWorld: { readonly x: number; readonly y: number } | null = null;
    let pointerDepth = Number.NEGATIVE_INFINITY;
    if (this.pointerInside) {
      pointerWorld = this.canvasToWorldStage(this.pointerScreenX, this.pointerScreenY);
      const hoveredXZ =
        this.sceneMode === "interior"
          ? screenToWorldXZ(pointerWorld.x, pointerWorld.y, 0, 0)
          : screenToTerrainXZ(
              pointerWorld.x,
              pointerWorld.y,
              (x, z) => this.groundHeightAtXZ(x, z),
              refY,
              refY,
              3,
            );
      pointerDepth = worldDepth(hoveredXZ.x, hoveredXZ.z);
    }

    let playerOccluded = false;
    let companionOccluded = false;
    let hoveredOccluder: OccluderItem | null = null;
    const fadeRate = 1 - Math.exp(-dt * 12);

    for (const occ of occluders) {
      const b = occ.bounds;
      const overlapsPlayer =
        playerBox.depth < occ.depth &&
        playerBox.maxX >= b.minX &&
        playerBox.minX <= b.maxX &&
        playerBox.maxY >= b.minY &&
        playerBox.minY <= b.maxY;

      const overlapsCompanion =
        companionBox !== null &&
        companionBox.depth < occ.depth &&
        companionBox.maxX >= b.minX &&
        companionBox.minX <= b.maxX &&
        companionBox.maxY >= b.minY &&
        companionBox.minY <= b.maxY;

      let overlapsAnyPeer = false;
      for (const pb of peerBoxes) {
        if (
          pb.box.depth < occ.depth &&
          pb.box.maxX >= b.minX &&
          pb.box.minX <= b.maxX &&
          pb.box.maxY >= b.minY &&
          pb.box.minY <= b.maxY
        ) {
          pb.occluded = true;
          overlapsAnyPeer = true;
        }
      }

      const cursorOver =
        pointerWorld !== null &&
        pointerWorld.x >= b.minX &&
        pointerWorld.x <= b.maxX &&
        pointerWorld.y >= b.minY &&
        pointerWorld.y <= b.maxY;
      const cursorBehind = cursorOver && pointerDepth < occ.depth - 0.5;

      if (overlapsPlayer) {
        playerOccluded = true;
      }
      if (overlapsCompanion) {
        companionOccluded = true;
      }
      if (cursorOver && occ.interactiveHint) {
        if (!hoveredOccluder || occ.depth > hoveredOccluder.depth) {
          hoveredOccluder = occ;
        }
      }

      const targetAlpha =
        overlapsPlayer || overlapsCompanion || overlapsAnyPeer || cursorBehind ? OCCLUDE_ALPHA : 1.0;
      occ.currentAlpha += (targetAlpha - occ.currentAlpha) * fadeRate;
      occ.container.alpha = occ.currentAlpha;
    }

    const nextHoverId = hoveredOccluder?.id ?? null;
    if (nextHoverId !== this.lastHoverId) {
      this.lastHoverId = nextHoverId;
      if (hoveredOccluder?.interactiveHint && this.pointerInside) {
        this.callbacks.onHoverHint?.({
          title: hoveredOccluder.interactiveHint.title,
          subtitle: hoveredOccluder.interactiveHint.subtitle,
          screenX: this.pointerScreenX,
          screenY: this.pointerScreenY,
        });
      } else {
        this.callbacks.onHoverHint?.(null);
      }
    }

    // 5. Update local player pixel sprite + X-ray silhouette + ground shadow + bubbles
    const facing = wireYawToIsoFacing(actor.wireYaw);
    const pair = this.spriteFactory.getTextures(
      this.appearance,
      facing,
      actor.pose,
      actor.animFrame,
      this.xrayRgb,
    );
    this.playerRig.sprite.texture = pair.sprite;
    this.playerRig.xraySprite.texture = pair.xray;
    this.playerRig.updateTransform({
      x: actor.x,
      y: actor.y,
      z: actor.z,
      groundY: actor.groundY,
      refY,
      occluded: playerOccluded,
      dt,
      speaking: actor.speaking === true,
      elapsed: this.elapsed,
      ...(actor.bubbles ? { bubbles: actor.bubbles } : {}),
    });

    this.bumpBursts.update(dt, refY);

    // 5b. Local Embodied Guest Sidekick Companion rig (iridescent violet-gold aura + X-ray + local bubbles)
    if (comp) {
      this.companionRig.setVisible(true);
      this.companionRig.setName(`✦ ${comp.name}`, COMPANION_NAME_HEX);
      const compPair = this.spriteFactory.getTextures(
        comp.appearance,
        wireYawToIsoFacing(comp.wireYaw),
        comp.pose,
        comp.animFrame,
        COMPANION_XRAY_RGB,
      );
      this.companionRig.sprite.texture = compPair.sprite;
      this.companionRig.xraySprite.texture = compPair.xray;
      this.companionRig.updateTransform({
        x: comp.x,
        y: comp.y,
        z: comp.z,
        groundY: comp.groundY,
        refY,
        occluded: companionOccluded,
        dt,
        elapsed: this.elapsed,
        bubbles: comp.bubbles,
      });

      const compWps = comp.steeringWaypoints ?? [];
      if (compWps.length > 0) {
        this.companionPathEffect.update(
          { x: comp.x, y: comp.groundY, z: comp.z },
          compWps.map((wp) => ({
            x: wp.x,
            y: this.groundHeightAtXZ(wp.x, wp.z),
            z: wp.z,
          })),
          refY,
          this.elapsed,
        );
      } else {
        this.companionPathEffect.update({ x: comp.x, y: comp.groundY, z: comp.z }, [], refY, this.elapsed);
      }
    } else {
      this.companionRig.setVisible(false);
      this.companionPathEffect.update({ x: actor.x, y: actor.groundY, z: actor.z }, [], refY, this.elapsed);
    }

    // 6. Sync remote peer AvatarVisualRigs (NetInterp poses, chain names, flying flames, speech bubbles!)
    const seenIds = new Set<number>();
    for (let i = 0; i < remotePeers.length; i++) {
      const peer = remotePeers[i]!;
      seenIds.add(peer.id);
      let rig = this.remoteRigs.get(peer.id);
      const nameCol = peer.guest ? "#9ea9be" : "#dbeafe";
      if (!rig) {
        rig = new AvatarVisualRig(peer.tagText, nameCol);
        this.remoteRigs.set(peer.id, rig);
        this.groundEffectsLayer.addChild(rig.groundShadow);
        this.entityLayer.addChild(rig.entityContainer);
        this.xrayLayer.addChild(rig.xrayContainer);
      } else {
        rig.setName(peer.tagText, nameCol);
      }

      const peerPair = this.spriteFactory.getTextures(
        peer.appearance,
        wireYawToIsoFacing(peer.wireYaw),
        peer.pose,
        peer.animFrame,
        peer.guest ? REMOTE_XRAY_GUEST : REMOTE_XRAY_VERIFIED,
      );
      rig.sprite.texture = peerPair.sprite;
      rig.xraySprite.texture = peerPair.xray;

      const peerGroundY = this.groundHeightAtXZ(peer.x, peer.z);
      const isOccluded = peerBoxes[i]?.occluded ?? false;

      rig.updateTransform({
        x: peer.x,
        y: peer.y,
        z: peer.z,
        groundY: peerGroundY,
        refY,
        occluded: isOccluded,
        dt,
        flying: peer.flying,
        speaking: peer.speaking,
        elapsed: this.elapsed,
        bubbles: peer.bubbles,
      });
    }

    // Remove departed peer rigs cleanly
    for (const [id, rig] of this.remoteRigs) {
      if (!seenIds.has(id)) {
        this.groundEffectsLayer.removeChild(rig.groundShadow);
        this.entityLayer.removeChild(rig.entityContainer);
        this.xrayLayer.removeChild(rig.xrayContainer);
        rig.destroy();
        this.remoteRigs.delete(id);
      }
    }
  }

  get activeInteriorSpec(): InteriorSpec | null {
    return this.interiorSpec;
  }

  destroy(): void {
    this.destroyed = true;
    this.unbindInput?.();
    this.unbindInput = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.clearScene();
    this.spriteFactory.destroy();
    this.bumpBursts.destroy();
    this.playerRig.destroy();
    this.companionRig.destroy();
    if (this.app) {
      this.app.destroy(true, { children: true });
      this.app = null;
    }
  }
}
