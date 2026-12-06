/**
 * PixiJS v8 Visual Effects, Verticality Shadows, Destination Ring, Speech
 * Bubbles & X-Ray Silhouette Pass.
 *
 * Implements mandatory blind-spot protections (AGENTS.md §3.11):
 *  - Ground shadow pinned to `(x, groundY, z)` + dotted vertical tether &
 *    altitude badge (`▲ 4m`) + twin pixel jetpack flames when `F_FLYING`.
 *  - Crisp top-layer X-ray silhouette + nameplate + floating diegetic pixel
 *    speech bubbles whenever an avatar stands behind any tall structure.
 *  - Ambient Deep Field starfield parallax backdrop + click-to-walk pulse ring.
 */

import { Container, Graphics, Sprite, Text, TextStyle } from "pixi.js";
import { clamp } from "@/world/heightfield";
import type { ActiveSpeechBubble } from "@/sim/peerRegistry";
import { ART_PIXEL_SCALE, ELEV_SCALE, worldToScreen } from "./projection";
import { AVATAR_ANCHOR_X, AVATAR_ANCHOR_Y } from "./spriteFactory";

/** Deep Field cosmic starfield + subtle territory-tinted nebula backdrop. */
export class StarfieldBackdrop {
  readonly container = new Container();
  private readonly bg = new Graphics();
  private readonly stars = new Graphics();
  private readonly starData: Array<{
    readonly x: number;
    readonly y: number;
    readonly size: number;
    readonly alpha: number;
    readonly tintMix: number;
  }> = [];
  private width = 1280;
  private height = 720;
  private primary = 0x7fd3ff;
  private secondary = 0xffb070;
  private bgColor = 0x05070e;
  private showNebula = true;

  constructor() {
    let seed = 0x51a7f31d;
    const next = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < 160; i++) {
      this.starData.push({
        x: next(),
        y: next(),
        size: next() > 0.86 ? 2 : 1,
        alpha: 0.25 + next() * 0.6,
        tintMix: next(),
      });
    }
    this.container.addChild(this.bg);
    this.container.addChild(this.stars);
  }

  setPalette(
    primary: number,
    secondary: number,
    bgColor: number = 0x05070e,
    showNebula: boolean = true,
  ): void {
    this.primary = primary;
    this.secondary = secondary;
    this.bgColor = bgColor;
    this.showNebula = showNebula;
    this.redraw();
  }

  resize(width: number, height: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.redraw();
  }

  updateParallax(camX: number, camY: number): void {
    const px = ((-camX * 0.03) % this.width + this.width) % this.width;
    const py = ((-camY * 0.03) % this.height + this.height) % this.height;
    this.stars.position.set(Math.round(px - this.width * 0.5), Math.round(py - this.height * 0.5));
  }

  private redraw(): void {
    this.bg.clear();
    this.bg.rect(0, 0, this.width, this.height).fill(this.bgColor);
    if (this.showNebula) {
      this.bg
        .ellipse(this.width * 0.3, this.height * 0.14, this.width * 0.45, this.height * 0.26)
        .fill({ color: this.primary, alpha: 0.04 });
      this.bg
        .ellipse(this.width * 0.78, this.height * 0.22, this.width * 0.36, this.height * 0.22)
        .fill({ color: this.secondary, alpha: 0.032 });
    }

    this.stars.clear();
    for (const s of this.starData) {
      const col = s.tintMix > 0.72 ? this.primary : s.tintMix < 0.22 ? this.secondary : 0xeef4ff;
      for (const ox of [0, this.width]) {
        for (const oy of [0, this.height]) {
          this.stars
            .rect(
              Math.round(s.x * this.width + ox),
              Math.round(s.y * this.height + oy),
              s.size,
              s.size,
            )
            .fill({ color: col, alpha: s.alpha });
        }
      }
    }
  }
}

/** Pulsing pixel-art click-to-walk ground marker. */
export class DestinationRingEffect {
  readonly container = new Container();
  private readonly g = new Graphics();
  private tint = 0xa8e6ff;

  constructor() {
    this.container.addChild(this.g);
    this.container.visible = false;
  }

  setTint(color: number): void {
    this.tint = color;
  }

  update(
    target: { readonly x: number; readonly y: number; readonly z: number } | null,
    refY: number,
    elapsed: number,
  ): void {
    if (!target) {
      this.container.visible = false;
      return;
    }
    this.container.visible = true;
    const p = worldToScreen(target.x, target.y, target.z, refY);
    this.container.position.set(Math.round(p.sx), Math.round(p.sy));
    const pulse = (elapsed * 1.9) % 1;
    const r = 8 + pulse * 14;
    this.g.clear();
    this.g
      .ellipse(0, 0, r, r * 0.5)
      .stroke({ color: this.tint, width: 2, alpha: (1 - pulse) * 0.9 });
    this.g
      .poly([0, -4, 8, 0, 0, 4, -8, 0])
      .fill({ color: this.tint, alpha: 0.35 })
      .stroke({ color: 0xffffff, width: 1, alpha: 0.85 });
  }
}

export interface PathTrailPalette {
  readonly railColor: number;
  readonly dashColor: number;
  readonly beaconColor: number;
}

const DEFAULT_AUTOPILOT_PALETTE: PathTrailPalette = {
  railColor: 0x5be3ff,
  dashColor: 0x7be9ff,
  beaconColor: 0xf7d88b,
};

/** Subtle isometric waypoint trail rendered when Autopilot or Companion is steering. */
export class AutopilotPathEffect {
  readonly container = new Container();
  private readonly g = new Graphics();
  private readonly palette: PathTrailPalette;

  constructor(palette: PathTrailPalette = DEFAULT_AUTOPILOT_PALETTE) {
    this.palette = palette;
    this.container.addChild(this.g);
    this.container.visible = false;
  }

  update(
    origin: { readonly x: number; readonly y: number; readonly z: number },
    waypoints: ReadonlyArray<{ readonly x: number; readonly y: number; readonly z: number }>,
    refY: number,
    elapsed: number,
  ): void {
    if (waypoints.length === 0) {
      this.container.visible = false;
      this.g.clear();
      return;
    }
    this.container.visible = true;
    this.g.clear();

    const pts = [origin, ...waypoints].map((w) => worldToScreen(w.x, w.y, w.z, refY));
    const dashOffset = (elapsed * 34) % 16;
    const { railColor, dashColor, beaconColor } = this.palette;

    // Draw dashed pixel segments between consecutive waypoints
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      const dx = b.sx - a.sx;
      const dy = b.sy - a.sy;
      const dist = Math.hypot(dx, dy);
      if (dist < 2) continue;

      // Soft under-glow rail
      this.g
        .moveTo(a.sx, a.sy)
        .lineTo(b.sx, b.sy)
        .stroke({ color: railColor, width: 3, alpha: 0.16 });

      // Animated crisp pixel dashes marching toward goal
      const step = 16;
      const dashLen = 8;
      for (let d = dashOffset - step; d < dist; d += step) {
        const s0 = Math.max(0, d);
        const s1 = Math.min(dist, d + dashLen);
        if (s1 <= s0) continue;
        const x0 = a.sx + (dx * s0) / dist;
        const y0 = a.sy + (dy * s0) / dist;
        const x1 = a.sx + (dx * s1) / dist;
        const y1 = a.sy + (dy * s1) / dist;
        this.g
          .moveTo(x0, y0)
          .lineTo(x1, y1)
          .stroke({ color: dashColor, width: 2, alpha: 0.72 });
      }
    }

    // Intermediate waypoint pips (crisp diamonds)
    for (let i = 1; i < pts.length - 1; i++) {
      const p = pts[i]!;
      this.g
        .poly([p.sx, p.sy - 3, p.sx + 5, p.sy, p.sx, p.sy + 3, p.sx - 5, p.sy])
        .fill({ color: dashColor, alpha: 0.45 })
        .stroke({ color: beaconColor, width: 1, alpha: 0.85 });
    }

    // Final goal beacon (pulsing diamond)
    const end = pts[pts.length - 1]!;
    const pulse = (elapsed * 2.1) % 1;
    const rx = 10 + pulse * 14;
    this.g
      .ellipse(end.sx, end.sy, rx, rx * 0.5)
      .stroke({ color: beaconColor, width: 2, alpha: (1 - pulse) * 0.85 });
    this.g
      .poly([end.sx, end.sy - 5, end.sx + 10, end.sy, end.sx, end.sy + 5, end.sx - 10, end.sy])
      .fill({ color: beaconColor, alpha: 0.32 })
      .stroke({ color: dashColor, width: 1.5, alpha: 0.95 });
  }
}

/**
 * Full avatar visual rig (shared by Local Player & every Remote Peer):
 *  - Ground verticality shadow (pinned to exact `groundY`)
 *  - Dotted altitude tether, `▲ Xm` badge & pixel jetpack flames when `F_FLYING`
 *  - Crisp pixel sprite in the depth-sorted entity layer
 *  - Dedicated top-layer X-ray silhouette + nameplate + diegetic speech bubbles
 */
export class AvatarVisualRig {
  readonly entityContainer = new Container();
  readonly groundShadow = new Graphics();
  readonly xrayContainer = new Container();

  readonly sprite = new Sprite();
  readonly xraySprite = new Sprite();
  private readonly tether = new Graphics();
  private readonly jetpackFlame = new Graphics();
  private readonly nameTag: Text;
  private readonly altTag: Text;
  private readonly bubbleStack = new Container();

  private xrayAlpha = 0;
  private baseName = "";
  private baseColorHex = "#a8e6ff";
  private readonly companionAura: boolean;
  private lastSpeaking = false;
  private lastBubbleSig = "";
  private bubbleCards: Array<{ readonly id: number; readonly wrap: Container }> = [];
  private recoilTime = 0;
  private recoilDur = 0.24;
  private recoilScreenX = 0;
  private recoilScreenY = 0;

  constructor(
    name: string,
    accentHex: string = "#a8e6ff",
    opts?: { readonly companionAura?: boolean },
  ) {
    this.baseName = name;
    this.baseColorHex = accentHex;
    this.companionAura = opts?.companionAura === true;

    this.sprite.anchor.set(AVATAR_ANCHOR_X, AVATAR_ANCHOR_Y);
    this.sprite.scale.set(ART_PIXEL_SCALE);
    this.sprite.roundPixels = true;
    this.entityContainer.addChild(this.tether);
    this.entityContainer.addChild(this.jetpackFlame);
    this.entityContainer.addChild(this.sprite);

    this.xraySprite.anchor.set(AVATAR_ANCHOR_X, AVATAR_ANCHOR_Y);
    this.xraySprite.scale.set(ART_PIXEL_SCALE);
    this.xraySprite.roundPixels = true;
    this.xraySprite.alpha = 0;
    this.xrayContainer.addChild(this.xraySprite);

    this.nameTag = new Text({
      text: name,
      style: new TextStyle({
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
        fontSize: 10,
        fontWeight: "700",
        fill: accentHex,
        stroke: { color: 0x05070e, width: 3 },
        letterSpacing: 0.4,
      }),
    });
    this.nameTag.anchor.set(0.5, 1);
    this.nameTag.roundPixels = true;
    this.xrayContainer.addChild(this.nameTag);

    this.altTag = new Text({
      text: "",
      style: new TextStyle({
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
        fontSize: 9,
        fontWeight: "700",
        fill: 0xffd27a,
        stroke: { color: 0x05070e, width: 3 },
      }),
    });
    this.altTag.anchor.set(0.5, 1);
    this.altTag.visible = false;
    this.xrayContainer.addChild(this.altTag);

    this.xrayContainer.addChild(this.bubbleStack);
  }

  setVisible(visible: boolean): void {
    this.entityContainer.visible = visible;
    this.groundShadow.visible = visible;
    this.xrayContainer.visible = visible;
  }

  /** Triggers a brief pixel recoil/shake when this avatar is bumped (`C_BUMP` / `S_BUMP`). */
  triggerRecoil(worldDirX: number, worldDirZ: number, level: number = 2): void {
    const sx = worldDirX - worldDirZ;
    const sy = (worldDirX + worldDirZ) * 0.5;
    const len = Math.hypot(sx, sy) || 1;
    const amp = level >= 2 ? 7.5 : 4.2;
    this.recoilScreenX = (sx / len) * amp;
    this.recoilScreenY = (sy / len) * amp;
    this.recoilDur = level >= 2 ? 0.28 : 0.18;
    this.recoilTime = this.recoilDur;
  }

  setName(name: string, colorHex: string): void {
    if (name === this.baseName && colorHex === this.baseColorHex) return;
    this.baseName = name;
    this.baseColorHex = colorHex;
    this.refreshNameTag(this.lastSpeaking);
  }

  private refreshNameTag(speaking: boolean): void {
    this.lastSpeaking = speaking;
    this.nameTag.text = speaking ? `◉ ${this.baseName}` : this.baseName;
    this.nameTag.style.fill = speaking ? "#74ffb5" : this.baseColorHex;
  }

  updateBubbles(bubbles: readonly ActiveSpeechBubble[], anchorX: number, anchorY: number): void {
    const sig = bubbles.map((b) => `${b.id}:${b.text}`).join("\0");
    if (sig !== this.lastBubbleSig) {
      this.lastBubbleSig = sig;
      for (const old of this.bubbleStack.removeChildren()) {
        old.destroy({ children: true });
      }
      this.bubbleCards = [];

      let stackY = 0;
      // Stack newest closest to avatar head, older above it
      for (let i = bubbles.length - 1; i >= 0; i--) {
        const b = bubbles[i]!;
        const wrap = new Container();
        const txt = new Text({
          text: b.text,
          style: new TextStyle({
            fontFamily: "Inter, system-ui, -apple-system, sans-serif",
            fontSize: 11,
            fontWeight: "600",
            fill: 0xf4f8ff,
            wordWrap: true,
            wordWrapWidth: 210,
            align: "center",
          }),
        });
        txt.anchor.set(0.5, 1);
        txt.roundPixels = true;

        const padX = 9;
        const padY = 5;
        const w = Math.max(34, Math.round(txt.width) + padX * 2);
        const h = Math.max(18, Math.round(txt.height) + padY * 2);
        const tail = i === bubbles.length - 1 ? 5 : 0;

        const bg = new Graphics();
        const bubbleFill = this.companionAura ? 0x150f28 : 0x0b101d;
        const bubbleStroke = this.companionAura ? 0xd7beff : 0x8cd8ff;
        bg.roundRect(-w * 0.5, -h - tail, w, h, 5)
          .fill({ color: bubbleFill, alpha: 0.94 })
          .stroke({ color: bubbleStroke, width: 1.2, alpha: 0.85 });
        if (tail > 0) {
          bg.poly([-4, -tail, 4, -tail, 0, 1]).fill({ color: bubbleFill, alpha: 0.94 });
        }
        txt.position.set(0, -padY - tail);
        wrap.addChild(bg);
        wrap.addChild(txt);
        wrap.position.set(0, stackY);
        this.bubbleStack.addChild(wrap);
        this.bubbleCards.push({ id: b.id, wrap });
        stackY -= h + tail + 4;
      }
    }

    this.bubbleStack.visible = bubbles.length > 0;
    this.bubbleStack.position.set(anchorX, anchorY);
    for (const card of this.bubbleCards) {
      const match = bubbles.find((b) => b.id === card.id);
      if (match) {
        card.wrap.alpha = match.alpha;
      }
    }
  }

  updateTransform(opts: {
    readonly x: number;
    readonly y: number;
    readonly z: number;
    readonly groundY: number;
    readonly refY: number;
    readonly occluded: boolean;
    readonly dt: number;
    readonly flying?: boolean;
    readonly speaking?: boolean;
    readonly elapsed?: number;
    readonly bubbles?: readonly ActiveSpeechBubble[];
  }): { readonly sx: number; readonly sy: number; readonly depth: number } {
    const { x, y, z, groundY, refY, occluded, dt } = opts;
    const flying = opts.flying ?? false;
    const speaking = opts.speaking ?? false;
    const elapsed = opts.elapsed ?? 0;

    if (speaking !== this.lastSpeaking) {
      this.refreshNameTag(speaking);
    }

    const deltaY = Math.max(0, y - groundY);
    const displayY = groundY + Math.min(deltaY, 24.0);

    const groundPt = worldToScreen(x, groundY, z, refY);
    const bodyPt = worldToScreen(x, displayY, z, refY);
    const gx = Math.round(groundPt.sx);
    const gy = Math.round(groundPt.sy);
    let rx = 0;
    let ry = 0;
    if (this.recoilTime > 0) {
      this.recoilTime = Math.max(0, this.recoilTime - dt);
      const frac = this.recoilTime / Math.max(0.01, this.recoilDur);
      const wobble = Math.sin(frac * Math.PI * 2.5) * frac;
      rx = Math.round(this.recoilScreenX * wobble);
      ry = Math.round(this.recoilScreenY * wobble - Math.sin(frac * Math.PI) * 3);
    }
    const bx = Math.round(bodyPt.sx) + rx;
    const by = Math.round(bodyPt.sy) + ry;

    // 1. Ground verticality shadow (+ speaking wave rings & Companion iridescent aura!)
    const shadowScale = clamp(1.0 - deltaY * 0.045, 0.42, 1.0);
    const shadowAlpha = clamp(0.56 - deltaY * 0.03, 0.2, 0.56);
    this.groundShadow.clear();
    if (speaking) {
      // Crisp expanding emerald-mint pixel speaking wave rings around the talker's feet
      for (let w = 0; w < 2; w++) {
        const phase = (elapsed * 1.45 + w * 0.5) % 1;
        const ringR = Math.round((13 + phase * 18) * shadowScale);
        const ringAlpha = (1 - phase) * 0.85;
        this.groundShadow
          .ellipse(gx, gy + 1, ringR, Math.round(ringR * 0.5))
          .stroke({ color: 0x74ffb5, width: w === 0 ? 2 : 1.5, alpha: ringAlpha });
      }
      this.groundShadow
        .ellipse(gx, gy + 1, Math.round(15 * shadowScale), Math.round(7.5 * shadowScale))
        .fill({ color: 0x52f29b, alpha: 0.14 });
    }
    if (this.companionAura) {
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 2.8);
      const rxOuter = Math.round((18 + pulse * 3) * shadowScale);
      const ryOuter = Math.round((9 + pulse * 1.5) * shadowScale);
      this.groundShadow
        .ellipse(gx, gy + 1, rxOuter, ryOuter)
        .fill({ color: 0xb985ff, alpha: 0.14 + pulse * 0.07 })
        .stroke({ color: 0xd7beff, width: 1.5, alpha: 0.62 + pulse * 0.22 });
      this.groundShadow
        .ellipse(gx, gy + 1, Math.round(14 * shadowScale), Math.round(7 * shadowScale))
        .stroke({ color: 0xf7d88b, width: 1, alpha: 0.55 + (1 - pulse) * 0.25 });
    }
    this.groundShadow
      .ellipse(gx, gy + 1, Math.round(13 * shadowScale), Math.round(6 * shadowScale))
      .fill({ color: 0x03050a, alpha: shadowAlpha });

    // 2. Dotted verticality tether & altitude chip when airborne/flying
    this.tether.clear();
    let altBadgeVisible = false;
    if (deltaY > 0.6 || flying) {
      const dropPx = gy - by;
      for (let d = 4; d < dropPx - 2; d += 6) {
        this.tether
          .rect(-1, d, 2, 3)
          .fill({ color: flying ? 0x70e5ff : 0xffd27a, alpha: 0.72 });
      }
      if (deltaY > 1.2 || flying) {
        altBadgeVisible = true;
        this.altTag.visible = true;
        this.altTag.text = flying ? `▲ ${Math.max(1, Math.round(deltaY))}m · FLY` : `▲ ${Math.round(deltaY)}m`;
        this.altTag.style.fill = flying ? 0x7ce8ff : 0xffd27a;
        this.altTag.position.set(bx, by - 71);
      } else {
        this.altTag.visible = false;
      }
    } else {
      this.altTag.visible = false;
    }

    // 3. Twin pixel jetpack flames when peer has F_FLYING flag set
    this.jetpackFlame.clear();
    if (flying) {
      const flicker = 4 + Math.round(Math.abs(Math.sin(elapsed * 26)) * 5);
      for (const ox of [-5, 3]) {
        this.jetpackFlame.rect(ox, -2, 3, flicker).fill(0x5ae2ff);
        this.jetpackFlame.rect(ox + 1, 0, 2, Math.max(2, flicker - 2)).fill(0xffe178);
      }
    }

    // 4. Entity container position & exact back-to-front depth sort
    this.entityContainer.position.set(bx, by);
    this.entityContainer.zIndex = Math.round(bodyPt.depth * 100);

    // 5. Smooth X-ray silhouette fade when occluded behind any tall building
    const targetXray = occluded ? 0.92 : 0.0;
    const rate = 1 - Math.exp(-dt * 14);
    this.xrayAlpha += (targetXray - this.xrayAlpha) * rate;
    this.xraySprite.alpha = this.xrayAlpha;
    this.xraySprite.visible = this.xrayAlpha > 0.02;
    this.xraySprite.position.set(bx, by);

    // Nameplate & floating speech bubbles always stay readable above architecture
    this.nameTag.position.set(bx, by - 58);
    const bubbleTopY = altBadgeVisible ? by - 84 : by - 72;
    this.updateBubbles(opts.bubbles ?? [], bx, bubbleTopY);

    return { sx: bx, sy: by, depth: bodyPt.depth };
  }

  destroy(): void {
    this.entityContainer.destroy({ children: true });
    this.groundShadow.destroy();
    this.xrayContainer.destroy({ children: true });
  }
}

export function clampZoom(z: number): number {
  return clamp(z, 0.35, 2.5);
}

interface ActiveBumpBurst {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly dirX: number;
  readonly dirZ: number;
  readonly level: number;
  age: number;
  readonly duration: number;
}

/** Crisp retro pixel bump-knock spark burst + isometric shockwave ripple (`C_BUMP`/`S_BUMP`). */
export class BumpBurstEffect {
  readonly container = new Container();
  private readonly g = new Graphics();
  private readonly bursts: ActiveBumpBurst[] = [];

  constructor() {
    this.container.addChild(this.g);
  }

  trigger(
    x: number,
    y: number,
    z: number,
    dirX: number,
    dirZ: number,
    level: number,
  ): void {
    this.bursts.push({
      x,
      y,
      z,
      dirX,
      dirZ,
      level,
      age: 0,
      duration: level >= 2 ? 0.46 : 0.34,
    });
    if (this.bursts.length > 16) {
      this.bursts.shift();
    }
  }

  clear(): void {
    this.bursts.length = 0;
    this.g.clear();
  }

  update(dt: number, refY: number): void {
    this.g.clear();
    if (this.bursts.length === 0) return;

    let write = 0;
    for (let i = 0; i < this.bursts.length; i++) {
      const b = this.bursts[i]!;
      b.age += dt;
      if (b.age >= b.duration) continue;
      this.bursts[write++] = b;

      const t = b.age / b.duration;
      const alpha = (1 - t) * 0.92;
      const pt = worldToScreen(b.x, b.y, b.z, refY);
      const cx = Math.round(pt.sx);
      const cy = Math.round(pt.sy);

      // Expanding amber-white isometric shock ring at feet
      const r = 10 + t * (b.level >= 2 ? 26 : 18);
      this.g
        .ellipse(cx, cy, r, r * 0.5)
        .stroke({ color: b.level >= 2 ? 0xffc86b : 0xa8e6ff, width: 2, alpha });

      // Crisp 6-ray pixel knock sparks around waist height (-24 px)
      const sparkOriginY = cy - 22;
      const pushScreenX = b.dirX - b.dirZ;
      const pushScreenY = (b.dirX + b.dirZ) * 0.5;
      const baseAngle = Math.atan2(pushScreenY, pushScreenX);
      const sparkCount = b.level >= 2 ? 6 : 4;
      for (let k = 0; k < sparkCount; k++) {
        const spread = ((k / Math.max(1, sparkCount - 1)) - 0.5) * 1.9;
        const ang = baseAngle + spread;
        const dist = 6 + t * (b.level >= 2 ? 24 : 16);
        const sx = Math.round(cx + Math.cos(ang) * dist);
        const sy = Math.round(sparkOriginY + Math.sin(ang) * dist * 0.72);
        const sz = k % 2 === 0 ? 3 : 2;
        this.g
          .rect(sx, sy, sz, sz)
          .fill({ color: k % 2 === 0 ? 0xfff3c4 : 0xffa857, alpha });
      }
    }
    this.bursts.length = write;
  }

  destroy(): void {
    this.bursts.length = 0;
    this.container.destroy({ children: true });
  }
}

export const SHADOW_ELEV_SCALE = ELEV_SCALE;
