/**
 * Isometric 2.5D Pixel-Art Core Architecture & Skyline Builder (PixiJS v8).
 *
 * Builds every landmark from `CoreLayout` at exact projected world coordinates:
 *  - The Room (9 individually depth-sorted curved wall panels + open +Z doorway
 *    with glowing field curtain & canopy — front panels auto-fade when you step
 *    inside so there are ZERO blind spots!)
 *  - Rod & Cone Pylons (3..9-sided tapered glass columns + live baked pixel Julia
 *    fractal plates for `c` and `c̄`)
 *  - Heart Orrery (animated crystal core + 1..6 tilted gimbal rings + orbiting
 *    beads + Development light shaft + Tier 5 Capital 48-dot halo)
 *  - 3 Wells (Fornax, Eris, Tethys with glowing rims & honest "—" labels)
 *  - WORLD Plinth, Core Plaza Rim Bollards, Development Landing Pads (Tier >= 2)
 *  - Steward NPC + Lectern
 *  - Void Monolith & Arcade Front / Sunny's Pub storefront
 *  - Skyline BarColumns (up to 24 Hypobar skyscrapers with energy-lit pixel
 *    windows & golden #1 crown beacon)
 */

import { CanvasSource, Container, Graphics, Sprite, Text, TextStyle, Texture } from "pixi.js";
import type {
  ArcadeFrontSpec,
  BarColumnSpec,
  CoreLayout,
  DevPadSpec,
  HeartSpec,
  PylonSpec,
  RoomWallPanelSpec,
  VoidMonolithSpec,
  WellSpec,
} from "@/world/coreLayout";
import { DeepField, TAU } from "@/world/deepField";
import { clamp } from "@/world/heightfield";
import {
  ART_PIXEL_SCALE,
  ELEV_SCALE,
  TILE_HALF_H,
  TILE_HALF_W,
  wireYawToIsoFacing,
  worldDepth,
  worldToScreen,
} from "./projection";
import { bakeJuliaCanvas } from "./terrainBaker";
import type { AvatarSpriteFactory } from "./spriteFactory";
import { AVATAR_ANCHOR_X, AVATAR_ANCHOR_Y } from "./spriteFactory";

export interface ScreenBox {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

/**
 * Registered tall structure participating in automatic proximity occlusion fade
 * (AGENTS.md §3.11 & docs/DESIGN.md §2).
 */
export interface OccluderItem {
  readonly id: string;
  readonly container: Container;
  readonly depth: number;
  readonly bounds: ScreenBox;
  /** Optional world-space hit radius for hover tooltip / click-to-interact. */
  readonly interactiveHint?: {
    readonly title: string;
    readonly subtitle: string;
    readonly worldX: number;
    readonly worldZ: number;
  };
  currentAlpha: number;
}

export interface WellReadout {
  /** Compact pixel-art display value (`"…"`, `"0"`, `"1.42M"`, or `"—"`). */
  readonly valueText: string;
  /** Optional subtitle override for hover tooltip. */
  readonly subtitle: string;
  /** Normalized 0..1 intensity derived from log10 balance (null = idle/unread). */
  readonly fillRatio: number | null;
}

export type WellReadoutMap = Readonly<Record<WellSpec["key"], WellReadout>>;

export interface BuiltArchitecture {
  readonly occluders: OccluderItem[];
  readonly ownedTextures: Texture[];
  readonly update: (dt: number, elapsed: number) => void;
  readonly triggerHeartBeat: () => void;
  readonly triggerPylonPulse: (side?: "rod" | "cone" | "both") => void;
  readonly setWellReadouts: (readouts: WellReadoutMap | null) => void;
  readonly updateBarColumns: (columns: readonly BarColumnSpec[], energy: number) => OccluderItem[];
  readonly getOccluders: () => OccluderItem[];
}

// --- Color & Isometric Geometry Helpers --------------------------------------

function hexNum(hexStr: string): number {
  const clean = hexStr.startsWith("#") ? hexStr.slice(1) : hexStr;
  return Number.parseInt(clean, 16) & 0xffffff;
}

export function mixHex(a: number, b: number, t: number): number {
  const u = clamp(t, 0, 1);
  const ar = (a >> 16) & 255;
  const ag = (a >> 8) & 255;
  const ab = a & 255;
  const br = (b >> 16) & 255;
  const bg = (b >> 8) & 255;
  const bb = b & 255;
  return (
    (Math.round(ar + (br - ar) * u) << 16) |
    (Math.round(ag + (bg - ag) * u) << 8) |
    Math.round(ab + (bb - ab) * u)
  );
}

export function scaleColor(col: number, factor: number): number {
  const r = clamp(Math.round(((col >> 16) & 255) * factor), 0, 255);
  const g = clamp(Math.round(((col >> 8) & 255) * factor), 0, 255);
  const b = clamp(Math.round((col & 255) * factor), 0, 255);
  return (r << 16) | (g << 8) | b;
}

export interface Pt2 {
  readonly x: number;
  readonly y: number;
}

export function proj(x: number, y: number, z: number, refY: number): Pt2 {
  const p = worldToScreen(x, y, z, refY);
  return { x: Math.round(p.sx), y: Math.round(p.sy) };
}

export function boundsFromPoints(pts: readonly Pt2[], padX: number = 6, padY: number = 6): ScreenBox {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return {
    minX: minX - padX,
    minY: minY - padY,
    maxX: maxX + padX,
    maxY: maxY + padY,
  };
}

/**
 * Draws an oriented 3D rectangular prism in exact 2:1 isometric projection
 * with automatic back-face culling (`nx + nz > 0` faces the SE camera).
 * Returns all 8 projected screen vertices so callers can compute tight occlusion bounds.
 */
export function drawIsoBox(
  g: Graphics,
  opts: {
    readonly cx: number;
    readonly cz: number;
    readonly baseY: number;
    readonly width: number;
    readonly depth: number;
    readonly height: number;
    readonly fwdX: number;
    readonly fwdZ: number;
    readonly refY: number;
    readonly topColor: number;
    readonly sideColorA: number;
    readonly sideColorB: number;
    readonly strokeColor?: number;
    readonly strokeAlpha?: number;
  },
): Pt2[] {
  const { cx, cz, baseY, width, depth, height, fwdX, fwdZ, refY } = opts;
  const hw = width * 0.5;
  const hd = depth * 0.5;
  const rx = fwdZ;
  const rz = -fwdX;

  // 4 base corners in CCW order when viewed from +Y
  const cornersXZ: Array<[number, number]> = [
    [cx - rx * hw - fwdX * hd, cz - rz * hw - fwdZ * hd], // 0: -right, -fwd
    [cx + rx * hw - fwdX * hd, cz + rz * hw - fwdZ * hd], // 1: +right, -fwd
    [cx + rx * hw + fwdX * hd, cz + rz * hw + fwdZ * hd], // 2: +right, +fwd
    [cx - rx * hw + fwdX * hd, cz - rz * hw + fwdZ * hd], // 3: -right, +fwd
  ];

  const bot = cornersXZ.map(([x, z]) => proj(x, baseY, z, refY));
  const top = cornersXZ.map(([x, z]) => proj(x, baseY + height, z, refY));

  const faces: Array<{ i0: number; i1: number; nx: number; nz: number }> = [
    { i0: 0, i1: 1, nx: -fwdX, nz: -fwdZ }, // -fwd face
    { i0: 1, i1: 2, nx: rx, nz: rz }, // +right face
    { i0: 2, i1: 3, nx: fwdX, nz: fwdZ }, // +fwd face
    { i0: 3, i1: 0, nx: -rx, nz: -rz }, // -right face
  ];

  const strokeCol = opts.strokeColor ?? 0x070910;
  const strokeAlpha = opts.strokeAlpha ?? 0.9;

  for (const f of faces) {
    // Camera sits toward (+1, +1) SE -> face is visible when normal · (1, 1) > 0
    const vis = f.nx + f.nz;
    if (vis <= -0.02) continue;
    // Shade brighter on faces angled slightly toward NW light (-1, 0) vs right shadow
    const col = f.nx - f.nz > 0 ? opts.sideColorB : opts.sideColorA;
    const b0 = bot[f.i0]!;
    const b1 = bot[f.i1]!;
    const t1 = top[f.i1]!;
    const t0 = top[f.i0]!;
    g.poly([b0.x, b0.y, b1.x, b1.y, t1.x, t1.y, t0.x, t0.y])
      .fill(col)
      .stroke({ color: strokeCol, width: 1.5, alpha: strokeAlpha });
  }

  // Roof face (always visible from elevated isometric camera)
  g.poly([
    top[0]!.x,
    top[0]!.y,
    top[1]!.x,
    top[1]!.y,
    top[2]!.x,
    top[2]!.y,
    top[3]!.x,
    top[3]!.y,
  ])
    .fill(opts.topColor)
    .stroke({ color: strokeCol, width: 1.5, alpha: strokeAlpha });

  return [...bot, ...top];
}

/** Draws a crisp `sides`-gon tapered vertical column (used for Rod/Cone pylons & rims). */
export function drawIsoCylinder(
  g: Graphics,
  opts: {
    readonly cx: number;
    readonly cz: number;
    readonly baseY: number;
    readonly bottomR: number;
    readonly topR: number;
    readonly height: number;
    readonly sides: number;
    readonly refY: number;
    readonly baseColor: number;
    readonly topColor: number;
    readonly trimColor?: number;
    readonly strokeColor?: number;
  },
): Pt2[] {
  const { cx, cz, baseY, bottomR, topR, height, sides, refY } = opts;
  const bot: Pt2[] = [];
  const top: Pt2[] = [];
  const angles: number[] = [];

  for (let i = 0; i < sides; i++) {
    const a = (TAU * i) / sides + Math.PI / sides;
    angles.push(a);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    bot.push(proj(cx + ca * bottomR, baseY, cz + sa * bottomR, refY));
    top.push(proj(cx + ca * topR, baseY + height, cz + sa * topR, refY));
  }

  const strokeCol = opts.strokeColor ?? 0x070910;

  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    const midA = angles[i]! + Math.PI / sides;
    const nx = Math.cos(midA);
    const nz = Math.sin(midA);
    if (nx + nz <= -0.05) continue;
    const shade = 0.75 + 0.35 * clamp((nx - nz * 0.5 + 1) * 0.5, 0, 1);
    const b0 = bot[i]!;
    const b1 = bot[next]!;
    const t1 = top[next]!;
    const t0 = top[i]!;
    g.poly([b0.x, b0.y, b1.x, b1.y, t1.x, t1.y, t0.x, t0.y])
      .fill(scaleColor(opts.baseColor, shade))
      .stroke({ color: strokeCol, width: 1, alpha: 0.85 });
  }

  // Top polygon
  const topFlat: number[] = [];
  for (const p of top) {
    topFlat.push(p.x, p.y);
  }
  g.poly(topFlat)
    .fill(opts.topColor)
    .stroke({ color: opts.trimColor ?? strokeCol, width: 1.5, alpha: 0.9 });

  return [...bot, ...top];
}

export function makeWorldLabel(
  text: string,
  color: number | string,
  fontSize: number = 11,
  bold: boolean = true,
): Text {
  const style = new TextStyle({
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
    fontSize,
    fontWeight: bold ? "700" : "500",
    fill: color,
    stroke: { color: 0x05070e, width: 3 },
    letterSpacing: 0.6,
    align: "center",
  });
  const label = new Text({ text, style });
  label.anchor.set(0.5, 1);
  label.roundPixels = true;
  return label;
}

// --- Landmark Builders -------------------------------------------------------

function buildRoomPanels(
  layout: CoreLayout,
  entityLayer: Container,
  occluders: OccluderItem[],
  primary: number,
  updaters: Array<(dt: number, t: number) => void>,
): void {
  const refY = layout.coreHeight;
  const wallBase = 0x1a1f2e;
  const wallTop = mixHex(0x283148, primary, 0.16);
  const wallSideA = mixHex(0x202739, primary, 0.1);
  const wallSideB = mixHex(0x131724, primary, 0.06);
  const glowTint = mixHex(primary, 0xe8f6ff, 0.3);

  // Build each of the 9 Room wall panels as its OWN depth-sorted occluder
  // so walking inside the Room keeps back walls behind the player while front walls fade!
  for (const panel of layout.room.panels) {
    buildSingleRoomPanel(panel, refY, wallTop, wallSideA, wallSideB, glowTint, entityLayer, occluders);
  }

  // Doorway portal & glowing energy field at (0, coreHeight, +6.0)
  const doorCont = new Container();
  const doorDepth = worldDepth(0, layout.room.radius + 0.5);
  doorCont.zIndex = Math.round(doorDepth * 100);
  const g = new Graphics();

  // Left & right portal columns
  for (const sx of [-1, 1]) {
    drawIsoBox(g, {
      cx: sx * 2.05,
      cz: layout.room.radius + 0.55,
      baseY: refY,
      width: 0.85,
      depth: 0.85,
      height: 3.65,
      fwdX: 0,
      fwdZ: 1,
      refY,
      topColor: wallTop,
      sideColorA: wallSideA,
      sideColorB: wallSideB,
    });
  }

  // Canopy overhead
  const canopyPts = drawIsoBox(g, {
    cx: 0,
    cz: layout.room.radius + 0.75,
    baseY: refY + 3.55,
    width: 5.1,
    depth: 1.8,
    height: 0.35,
    fwdX: 0,
    fwdZ: 1,
    refY,
    topColor: wallTop,
    sideColorA: wallBase,
    sideColorB: wallSideB,
  });

  // Glowing canopy edge strip
  const eL = proj(-2.45, refY + 3.55, layout.room.radius + 1.65, refY);
  const eR = proj(2.45, refY + 3.55, layout.room.radius + 1.65, refY);
  g.moveTo(eL.x, eL.y).lineTo(eR.x, eR.y).stroke({ color: glowTint, width: 2.5, alpha: 0.95 });
  doorCont.addChild(g);

  // Shimmering translucent door field curtain (cyan open / amber-red if cover charge closed)
  const fieldCol = layout.room.doorClosed ? 0xff785a : glowTint;
  const field = new Graphics();
  const fBL = proj(-1.62, refY + 0.05, layout.room.radius + 0.2, refY);
  const fBR = proj(1.62, refY + 0.05, layout.room.radius + 0.2, refY);
  const fTR = proj(1.62, refY + 3.25, layout.room.radius + 0.2, refY);
  const fTL = proj(-1.62, refY + 3.25, layout.room.radius + 0.2, refY);
  field
    .poly([fBL.x, fBL.y, fBR.x, fBR.y, fTR.x, fTR.y, fTL.x, fTL.y])
    .fill({ color: fieldCol, alpha: 0.22 })
    .stroke({ color: fieldCol, width: 1.5, alpha: 0.75 });
  doorCont.addChild(field);

  // Crisp sign lifted cleanly above doorway canopy so avatar nameplates never collide
  const signPos = proj(0, refY + 5.75, layout.room.radius + 0.6, refY);
  const roomSign = makeWorldLabel(layout.territory.name.toUpperCase(), 0xf0f5ff, 11, true);
  roomSign.position.set(signPos.x, signPos.y);
  doorCont.addChild(roomSign);

  const subTag = makeWorldLabel(
    layout.room.doorClosed ? "THE ROOM · COVER" : "THE ROOM",
    glowTint,
    9,
    true,
  );
  subTag.position.set(signPos.x, signPos.y + 12);
  doorCont.addChild(subTag);

  entityLayer.addChild(doorCont);
  occluders.push({
    id: "room_door_canopy",
    container: doorCont,
    depth: doorDepth,
    bounds: boundsFromPoints([...canopyPts, fBL, fBR], 6, 8),
    interactiveHint: {
      title: `${layout.territory.name} · The Room`,
      subtitle: layout.room.doorClosed ? "Cover charge active" : "Open QING Hall doorway",
      worldX: 0,
      worldZ: layout.room.radius,
    },
    currentAlpha: 1,
  });

  updaters.push((_dt, t) => {
    field.alpha = 0.65 + 0.25 * Math.sin(t * 2.6);
  });
}

function buildSingleRoomPanel(
  panel: RoomWallPanelSpec,
  refY: number,
  wallTop: number,
  wallSideA: number,
  wallSideB: number,
  glowTint: number,
  entityLayer: Container,
  occluders: OccluderItem[],
): void {
  const cont = new Container();
  const depth = worldDepth(panel.x, panel.z);
  cont.zIndex = Math.round(depth * 100);

  const g = new Graphics();
  const pts = drawIsoBox(g, {
    cx: panel.x,
    cz: panel.z,
    baseY: panel.y,
    width: panel.width,
    depth: panel.thickness,
    height: panel.height,
    fwdX: panel.outwardX,
    fwdZ: panel.outwardZ,
    refY,
    topColor: wallTop,
    sideColorA: wallSideA,
    sideColorB: wallSideB,
  });

  // Glowing clerestory strip + crown light edge on outer face
  const rx = panel.outwardZ;
  const rz = -panel.outwardX;
  const hw = panel.width * 0.45;
  const outOff = panel.thickness * 0.52;
  for (const bandY of [panel.y + 2.7, panel.y + panel.height]) {
    const p0 = proj(
      panel.x - rx * hw + panel.outwardX * outOff,
      bandY,
      panel.z - rz * hw + panel.outwardZ * outOff,
      refY,
    );
    const p1 = proj(
      panel.x + rx * hw + panel.outwardX * outOff,
      bandY,
      panel.z + rz * hw + panel.outwardZ * outOff,
      refY,
    );
    g.moveTo(p0.x, p0.y)
      .lineTo(p1.x, p1.y)
      .stroke({ color: glowTint, width: bandY > panel.y + 3 ? 2 : 1.5, alpha: 0.85 });
  }

  cont.addChild(g);
  entityLayer.addChild(cont);

  occluders.push({
    id: `room_panel_${panel.index}`,
    container: cont,
    depth,
    bounds: boundsFromPoints(pts, 4, 4),
    currentAlpha: 1,
  });
}

function buildPylon(
  pylon: PylonSpec,
  layout: CoreLayout,
  entityLayer: Container,
  occluders: OccluderItem[],
  ownedTextures: Texture[],
  updaters: Array<(dt: number, t: number) => void>,
): { readonly id: "rod" | "cone"; readonly triggerPulse: () => void } {
  const refY = layout.coreHeight;
  const tint = hexNum(pylon.colorHex);
  const cont = new Container();
  const depth = worldDepth(pylon.x, pylon.z);
  cont.zIndex = Math.round(depth * 100);

  const g = new Graphics();

  // Stepped polygonal monument plinth
  drawIsoCylinder(g, {
    cx: pylon.x,
    cz: pylon.z,
    baseY: pylon.y,
    bottomR: 2.05,
    topR: 1.9,
    height: 0.35,
    sides: pylon.sides,
    refY,
    baseColor: 0x222838,
    topColor: 0x2d354a,
    trimColor: tint,
  });
  drawIsoCylinder(g, {
    cx: pylon.x,
    cz: pylon.z,
    baseY: pylon.y + 0.35,
    bottomR: 1.55,
    topR: 1.4,
    height: 0.38,
    sides: pylon.sides,
    refY,
    baseColor: 0x1a2030,
    topColor: 0x272f44,
  });

  // Main tapered obsidian-glass shaft (height from log10(Entropy))
  const shaftPts = drawIsoCylinder(g, {
    cx: pylon.x,
    cz: pylon.z,
    baseY: pylon.y + 0.73,
    bottomR: 1.08,
    topR: 0.56,
    height: pylon.height - 0.73,
    sides: pylon.sides,
    refY,
    baseColor: mixHex(0x161c2c, tint, 0.2),
    topColor: mixHex(0x28344c, tint, 0.35),
    trimColor: tint,
  });

  // Glowing vertical energy seam running up the front of the pylon
  const seamBot = proj(pylon.x, pylon.y + 0.8, pylon.z + 0.9, refY);
  const seamTop = proj(pylon.x, pylon.y + pylon.height, pylon.z + 0.52, refY);
  g.moveTo(seamBot.x, seamBot.y)
    .lineTo(seamTop.x, seamTop.y)
    .stroke({ color: mixHex(tint, 0xffffff, 0.35), width: 2.5, alpha: 0.92 });

  // Collar bands at 38% and 72% height
  for (const frac of [0.38, 0.72]) {
    const cy = pylon.y + pylon.height * frac;
    const rad = 1.08 + (0.56 - 1.08) * frac + 0.1;
    const pL = proj(pylon.x - rad, cy, pylon.z, refY);
    const pR = proj(pylon.x + rad, cy, pylon.z, refY);
    g.moveTo(pL.x, pL.y).lineTo(pR.x, pR.y).stroke({ color: tint, width: 2, alpha: 0.7 });
  }
  cont.addChild(g);

  // Hovering baked pixel Julia fractal plate (`c` on Rod, `c̄` on Cone)
  const plateCanvas = bakeJuliaCanvas(layout.params, { mirror: pylon.mirror, size: 36 });
  const plateTex = new Texture({
    source: new CanvasSource({ resource: plateCanvas, scaleMode: "nearest" }),
  });
  ownedTextures.push(plateTex);

  const plateWrap = new Container();
  const plateBase = proj(pylon.x, pylon.y + pylon.height + 3.0, pylon.z, refY);
  plateWrap.position.set(plateBase.x, plateBase.y);

  const plateSize = 36 * ART_PIXEL_SCALE; // 72x72 crisp nearest pixels
  const frameG = new Graphics();
  frameG
    .rect(-plateSize * 0.5 - 3, -plateSize * 0.5 - 3, plateSize + 6, plateSize + 6)
    .fill(0x090c15)
    .stroke({ color: mixHex(tint, 0xffffff, 0.3), width: 2, alpha: 0.95 });
  plateWrap.addChild(frameG);

  const plateSprite = new Sprite(plateTex);
  plateSprite.anchor.set(0.5);
  plateSprite.scale.set(ART_PIXEL_SCALE);
  plateWrap.addChild(plateSprite);

  const tag = makeWorldLabel(
    `${pylon.label}\n${pylon.cReal.toFixed(4)} ${pylon.cImag >= 0 ? "+" : "-"}${Math.abs(pylon.cImag).toFixed(4)}i`,
    mixHex(tint, 0xffffff, 0.45),
    10,
    true,
  );
  tag.position.set(0, -plateSize * 0.5 - 8);
  plateWrap.addChild(tag);
  cont.addChild(plateWrap);

  const pulseG = new Graphics();
  cont.addChild(pulseG);
  const pulseBase = proj(pylon.x, pylon.y + 0.35, pylon.z, refY);
  const pulsePeak = proj(pylon.x, pylon.y + pylon.height + 0.5, pylon.z, refY);
  let pulseTimer = 0;

  updaters.push((dt, t) => {
    const phase = pylon.mirror ? Math.PI : 0;
    let lift = 0;
    if (pulseTimer > 0) {
      pulseTimer = Math.max(0, pulseTimer - dt);
      const u = 1 - pulseTimer / 1.25; // 0 -> 1
      const fade = Math.max(0, 1 - u);
      const rx = 24 + u * 88;
      const ry = rx * 0.5;
      lift = -Math.sin(u * Math.PI) * 9;
      pulseG.clear();
      pulseG
        .ellipse(pulseBase.x, pulseBase.y, rx, ry)
        .stroke({ color: mixHex(tint, 0xffffff, 0.5), width: 2.5, alpha: fade * 0.92 });
      pulseG
        .ellipse(pulseBase.x, pulseBase.y, rx * 0.62, ry * 0.62)
        .stroke({ color: tint, width: 1.8, alpha: fade * 0.72 });
      pulseG
        .moveTo(pulseBase.x, pulseBase.y)
        .lineTo(pulsePeak.x, pulsePeak.y - 16)
        .stroke({ color: mixHex(tint, 0xffffff, 0.75), width: 6 * fade + 1.5, alpha: fade * 0.78 });
    } else if (pulseG.bounds.width > 0) {
      pulseG.clear();
    }
    plateWrap.position.y = Math.round(plateBase.y + Math.sin(t * 1.4 + phase) * 3.5 + lift);
  });

  entityLayer.addChild(cont);
  occluders.push({
    id: `pylon_${pylon.id}`,
    container: cont,
    depth,
    bounds: boundsFromPoints(
      [
        ...shaftPts,
        { x: plateBase.x - plateSize * 0.5, y: plateBase.y - plateSize * 0.5 },
        { x: plateBase.x + plateSize * 0.5, y: plateBase.y + plateSize * 0.5 },
      ],
      6,
      6,
    ),
    interactiveHint: {
      title: pylon.id === "rod" ? "Rod Pylon (c)" : "Cone Pylon (c̄)",
      subtitle: `${pylon.sides}-sided · ${pylon.height.toFixed(1)} m · Su reaction`,
      worldX: pylon.x,
      worldZ: pylon.z,
    },
    currentAlpha: 1,
  });

  return {
    id: pylon.id,
    triggerPulse: () => {
      pulseTimer = 1.25;
    },
  };
}

interface WellVisualHandle {
  readonly well: WellSpec;
  readonly rimC: Pt2;
  readonly col: number;
  readonly spire: Graphics;
  readonly label: Text;
  readonly occluderIndex: number;
}

function drawWellSpire(spire: Graphics, rimC: Pt2, col: number, fillRatio: number | null): void {
  spire.clear();
  const h = fillRatio === null ? 26 : Math.round(18 + clamp(fillRatio, 0, 1) * 42);
  spire
    .rect(rimC.x - 4, rimC.y - h, 8, h)
    .fill({ color: col, alpha: fillRatio === null ? 0.34 : 0.45 });
  spire
    .rect(rimC.x - 2, rimC.y - (h + 4), 4, h + 4)
    .fill({ color: mixHex(col, 0xffffff, 0.5), alpha: fillRatio === null ? 0.5 : 0.72 });
}

function buildWell(
  well: WellSpec,
  refY: number,
  entityLayer: Container,
  occluders: OccluderItem[],
  updaters: Array<(dt: number, t: number) => void>,
): WellVisualHandle {
  const col = hexNum(well.colorHex);
  const cont = new Container();
  const depth = worldDepth(well.x, well.z);
  cont.zIndex = Math.round(depth * 100);

  const g = new Graphics();
  const pts = drawIsoCylinder(g, {
    cx: well.x,
    cz: well.z,
    baseY: well.y,
    bottomR: 1.5,
    topR: 1.35,
    height: 0.65,
    sides: 10,
    refY,
    baseColor: 0x202636,
    topColor: scaleColor(col, 0.35),
    trimColor: col,
  });

  // Glowing rim ellipse & subtle core crystal beam
  const rimC = proj(well.x, well.y + 0.65, well.z, refY);
  g.ellipse(rimC.x, rimC.y, 1.35 * TILE_HALF_W * 0.92, 1.35 * TILE_HALF_H * 0.92)
    .fill({ color: col, alpha: 0.26 })
    .stroke({ color: col, width: 2, alpha: 0.9 });
  cont.addChild(g);

  // Pulsing translucent well spire (dynamically scales when live PulseChain balances arrive)
  const spire = new Graphics();
  drawWellSpire(spire, rimC, col, null);
  cont.addChild(spire);

  const lab = makeWorldLabel(`${well.label}\n…`, col, 10, true);
  lab.position.set(rimC.x, rimC.y - 34);
  cont.addChild(lab);

  updaters.push((_dt, t) => {
    spire.alpha = 0.65 + 0.3 * Math.sin(t * 2.1 + well.angleDeg);
  });

  entityLayer.addChild(cont);
  const occluderIndex = occluders.length;
  occluders.push({
    id: `well_${well.key}`,
    container: cont,
    depth,
    bounds: boundsFromPoints([...pts, { x: rimC.x, y: rimC.y - 36 }], 4, 4),
    interactiveHint: {
      title: `${well.label} Well`,
      subtitle: `${well.what} · reading PulseChain…`,
      worldX: well.x,
      worldZ: well.z,
    },
    currentAlpha: 1,
  });

  return { well, rimC, col, spire, label: lab, occluderIndex };
}

function buildWorldPlinth(
  layout: CoreLayout,
  entityLayer: Container,
  occluders: OccluderItem[],
): void {
  const refY = layout.coreHeight;
  const wp = layout.worldPlinth;
  const gold = 0xffd27a;
  const cont = new Container();
  const depth = worldDepth(wp.x, wp.z);
  cont.zIndex = Math.round(depth * 100);

  const g = new Graphics();
  // Stepped base
  drawIsoBox(g, {
    cx: wp.x,
    cz: wp.z,
    baseY: wp.y,
    width: 2.4,
    depth: 2.4,
    height: 0.32,
    fwdX: 0,
    fwdZ: 1,
    refY,
    topColor: 0x292f42,
    sideColorA: 0x1b202e,
    sideColorB: 0x131722,
  });

  // Obsidian prism obelisk
  const basePts = drawIsoBox(g, {
    cx: wp.x,
    cz: wp.z,
    baseY: wp.y + 0.32,
    width: 1.15,
    depth: 1.15,
    height: 1.6,
    fwdX: 0,
    fwdZ: 1,
    refY,
    topColor: 0x1e2230,
    sideColorA: 0x141724,
    sideColorB: 0x0d0f18,
  });

  // Pyramidal gold-rimmed cap
  const apex = proj(wp.x, wp.y + 2.85, wp.z, refY);
  const cL = proj(wp.x - 0.58, wp.y + 1.92, wp.z + 0.58, refY);
  const cF = proj(wp.x + 0.58, wp.y + 1.92, wp.z + 0.58, refY);
  const cR = proj(wp.x + 0.58, wp.y + 1.92, wp.z - 0.58, refY);
  g.poly([cL.x, cL.y, cF.x, cF.y, apex.x, apex.y])
    .fill(0x282636)
    .stroke({ color: gold, width: 1.5 });
  g.poly([cF.x, cF.y, cR.x, cR.y, apex.x, apex.y])
    .fill(0x1b1926)
    .stroke({ color: gold, width: 1.5 });

  cont.addChild(g);

  const lab = makeWorldLabel("WORLD\nPLINTH", gold, 10, true);
  lab.position.set(apex.x, apex.y - 8);
  cont.addChild(lab);

  entityLayer.addChild(cont);
  occluders.push({
    id: "world_plinth",
    container: cont,
    depth,
    bounds: boundsFromPoints([...basePts, apex], 6, 6),
    interactiveHint: {
      title: "WORLD Plinth",
      subtitle: "Local WORLD lattice (±21 m)",
      worldX: wp.x,
      worldZ: wp.z,
    },
    currentAlpha: 1,
  });
}

function buildVoidMonolith(
  mono: VoidMonolithSpec,
  refY: number,
  entityLayer: Container,
  occluders: OccluderItem[],
  updaters: Array<(dt: number, t: number) => void>,
): void {
  const ice = 0xa8e6ff;
  const cont = new Container();
  const depth = worldDepth(mono.x, mono.z);
  cont.zIndex = Math.round(depth * 100);

  const g = new Graphics();
  // Dark stepped base
  drawIsoBox(g, {
    cx: mono.x,
    cz: mono.z,
    baseY: mono.y,
    width: mono.width + 1.4,
    depth: mono.depth + 1.4,
    height: 0.38,
    fwdX: mono.fwdX,
    fwdZ: mono.fwdZ,
    refY,
    topColor: 0x202636,
    sideColorA: 0x141824,
    sideColorB: 0x0d1018,
  });

  // Towering jet-black obsidian monolith slab
  const pts = drawIsoBox(g, {
    cx: mono.x,
    cz: mono.z,
    baseY: mono.y + 0.38,
    width: mono.width,
    depth: mono.depth,
    height: mono.height,
    fwdX: mono.fwdX,
    fwdZ: mono.fwdZ,
    refY,
    topColor: ice,
    sideColorA: 0x0b0e18,
    sideColorB: 0x06080f,
    strokeColor: 0x2b4258,
  });
  cont.addChild(g);

  // Subtle etched glowing rune lines on the face
  const glow = new Graphics();
  const topC = proj(mono.x, mono.y + mono.height + 0.4, mono.z, refY);
  const midC = proj(mono.x, mono.y + mono.height * 0.56, mono.z, refY);
  glow
    .moveTo(midC.x - 10, midC.y - 6)
    .lineTo(midC.x + 10, midC.y - 1)
    .moveTo(midC.x - 8, midC.y + 4)
    .lineTo(midC.x + 8, midC.y + 8)
    .moveTo(midC.x - 6, midC.y + 14)
    .lineTo(midC.x + 6, midC.y + 17)
    .stroke({ color: ice, width: 1.5, alpha: 0.65 });
  cont.addChild(glow);

  const lab = makeWorldLabel("THE VOID", ice, 11, true);
  lab.position.set(topC.x, topC.y - 10);
  cont.addChild(lab);

  updaters.push((_dt, t) => {
    glow.alpha = 0.55 + 0.35 * Math.sin(t * 1.9);
  });

  entityLayer.addChild(cont);
  occluders.push({
    id: "void_monolith",
    container: cont,
    depth,
    bounds: boundsFromPoints(pts, 6, 8),
    interactiveHint: {
      title: "The Void Monolith",
      subtitle: "Global Fomalhaute board · step through",
      worldX: mono.x,
      worldZ: mono.z,
    },
    currentAlpha: 1,
  });
}

function buildArcadeOrPubFront(
  arc: ArcadeFrontSpec,
  refY: number,
  primary: number,
  entityLayer: Container,
  occluders: OccluderItem[],
  updaters: Array<(dt: number, t: number) => void>,
): void {
  const cont = new Container();
  const depth = worldDepth(arc.centerX, arc.centerZ);
  cont.zIndex = Math.round(depth * 100);

  const isPub = arc.isPub;
  const signCol = isPub ? 0xffc842 : mixHex(primary, 0xff4ccc, 0.5);
  const winCol = isPub ? 0xffbe66 : 0x6b8cff;
  const wallTop = isPub ? 0x452b1d : 0x252936;
  const wallSideA = isPub ? 0x5c3926 : 0x1e222f;
  const wallSideB = isPub ? 0x3b2417 : 0x141722;

  const g = new Graphics();

  // Stepped forecourt pad in front of the door
  drawIsoBox(g, {
    cx: arc.frontX + arc.fwdX * 1.5,
    cz: arc.frontZ + arc.fwdZ * 1.5,
    baseY: arc.y,
    width: 9.0,
    depth: 3.0,
    height: 0.16,
    fwdX: arc.fwdX,
    fwdZ: arc.fwdZ,
    refY,
    topColor: isPub ? 0x382820 : 0x262a38,
    sideColorA: 0x191c26,
    sideColorB: 0x12141c,
    strokeColor: signCol,
    strokeAlpha: 0.45,
  });

  // Main 11×6×7 m building block
  const pts = drawIsoBox(g, {
    cx: arc.centerX,
    cz: arc.centerZ,
    baseY: arc.y,
    width: arc.width,
    depth: arc.depth,
    height: arc.height,
    fwdX: arc.fwdX,
    fwdZ: arc.fwdZ,
    refY,
    topColor: wallTop,
    sideColorA: wallSideA,
    sideColorB: wallSideB,
  });

  // Roof cornice lip
  drawIsoBox(g, {
    cx: arc.centerX,
    cz: arc.centerZ,
    baseY: arc.y + arc.height,
    width: arc.width + 0.5,
    depth: arc.depth + 0.5,
    height: 0.36,
    fwdX: arc.fwdX,
    fwdZ: arc.fwdZ,
    refY,
    topColor: isPub ? 0x2e1d14 : 0x313646,
    sideColorA: isPub ? 0x25170f : 0x242834,
    sideColorB: isPub ? 0x1a100a : 0x181b24,
  });

  // Architectural trim along front-facing facade (+fwd faces Core, which faces NW,
  // while the SE-visible side faces show cozy/cyberpunk accent windows too!)
  const rx = arc.fwdZ;
  const rz = -arc.fwdX;

  // Draw glowing side facade windows & roofline neon trim (never overdrawing behind-roof door ring!)
  const neonG = new Graphics();

  // Glowing cornice trim line on the roof front edge facing the Core
  const roofFL = proj(
    arc.frontX - rx * (arc.width * 0.48),
    arc.y + arc.height + 0.38,
    arc.frontZ - rz * (arc.width * 0.48),
    refY,
  );
  const roofFR = proj(
    arc.frontX + rx * (arc.width * 0.48),
    arc.y + arc.height + 0.38,
    arc.frontZ + rz * (arc.width * 0.48),
    refY,
  );
  neonG
    .moveTo(roofFL.x, roofFL.y)
    .lineTo(roofFR.x, roofFR.y)
    .stroke({ color: signCol, width: 3, alpha: 0.95 });

  // Warm/neon bay windows on the camera-visible outer flanks (-fwd & -right)
  for (const offset of [-2.4, 0, 2.4]) {
    const wx = arc.centerX - arc.fwdX * (arc.depth * 0.51) + rx * offset;
    const wz = arc.centerZ - arc.fwdZ * (arc.depth * 0.51) + rz * offset;
    const w0 = proj(wx - rx * 0.85, arc.y + 1.2, wz - rz * 0.85, refY);
    const w1 = proj(wx + rx * 0.85, arc.y + 1.2, wz + rz * 0.85, refY);
    const w2 = proj(wx + rx * 0.85, arc.y + 3.4, wz + rz * 0.85, refY);
    const w3 = proj(wx - rx * 0.85, arc.y + 3.4, wz - rz * 0.85, refY);
    neonG
      .poly([w0.x, w0.y, w1.x, w1.y, w2.x, w2.y, w3.x, w3.y])
      .fill({ color: winCol, alpha: 0.65 })
      .stroke({ color: 0x0b0d14, width: 1.5 });
  }

  // Sunny's Pub iconic twin neon sun emblems on the roofline!
  if (isPub) {
    for (const side of [-3.6, 3.6]) {
      const sp = proj(
        arc.frontX + rx * side,
        arc.y + arc.height + 1.55,
        arc.frontZ + rz * side,
        refY,
      );
      neonG.circle(sp.x, sp.y, 7).fill(0xffcf3c).stroke({ color: 0xff8c1a, width: 2 });
    }
  }

  // Ground-level doorway approach chevron drawn BEFORE building block so it stays on the forecourt!
  const doorSpot = proj(arc.doorX, arc.y + 0.35, arc.doorZ, refY);
  const forecourtMarker = new Graphics();
  forecourtMarker
    .ellipse(doorSpot.x, doorSpot.y, 20, 10)
    .fill({ color: signCol, alpha: 0.22 })
    .stroke({ color: signCol, width: 1.5, alpha: 0.8 });

  cont.addChild(forecourtMarker);
  cont.addChild(g);
  cont.addChild(neonG);

  const marqueePos = proj(arc.frontX, arc.y + arc.height + 2.05, arc.frontZ, refY);
  const titleLab = makeWorldLabel(arc.title, signCol, 13, true);
  titleLab.position.set(marqueePos.x, marqueePos.y);
  cont.addChild(titleLab);

  const subLab = makeWorldLabel(
    isPub ? "☀ BAR · POOL · CARDS · TG TV" : "ARCADE · POOL · CARDS",
    0xeef3ff,
    9,
    false,
  );
  subLab.position.set(marqueePos.x, marqueePos.y + 13);
  cont.addChild(subLab);

  updaters.push((_dt, t) => {
    neonG.alpha = 0.82 + 0.16 * Math.sin(t * (isPub ? 1.8 : 4.2));
  });

  entityLayer.addChild(cont);
  occluders.push({
    id: "arcade_front",
    container: cont,
    depth,
    bounds: boundsFromPoints([...pts, marqueePos], 10, 12),
    interactiveHint: {
      title: arc.title,
      subtitle: arc.subtitle,
      worldX: arc.doorX,
      worldZ: arc.doorZ,
    },
    currentAlpha: 1,
  });
}

function buildBarColumn(
  col: BarColumnSpec,
  refY: number,
  primary: number,
  energy: number,
  entityLayer: Container,
  occluders: OccluderItem[],
  updaters: Array<(dt: number, t: number) => void>,
): Container {
  const cont = new Container();
  const depth = worldDepth(col.x, col.z);
  cont.zIndex = Math.round(depth * 100);

  const fwdX = Math.sin(col.rotY);
  const fwdZ = Math.cos(col.rotY);
  const rx = fwdZ;
  const rz = -fwdX;

  const g = new Graphics();

  // Stepped dark metal podium + glowing base band
  drawIsoBox(g, {
    cx: col.x,
    cz: col.z,
    baseY: col.y,
    width: col.width + 1.3,
    depth: col.width + 1.3,
    height: 1.7,
    fwdX,
    fwdZ,
    refY,
    topColor: 0x22283a,
    sideColorA: 0x161b28,
    sideColorB: 0x0f121c,
    strokeColor: primary,
    strokeAlpha: 0.45,
  });

  // Main skyscraper shaft
  const bodyPts = drawIsoBox(g, {
    cx: col.x,
    cz: col.z,
    baseY: col.y + 1.7,
    width: col.width,
    depth: col.width,
    height: Math.max(1.5, col.height - 1.7),
    fwdX,
    fwdZ,
    refY,
    topColor: mixHex(0x28324c, primary, 0.25),
    sideColorA: mixHex(0x141a29, primary, 0.14),
    sideColorB: mixHex(0x0d111d, primary, 0.08),
  });

  // Pixel-art lit floor windows across the camera-facing walls!
  const hw = col.width * 0.5;
  const winDensity = 0.28 + energy * 0.58;
  const winCol = col.isLeader ? 0xffd27a : mixHex(primary, 0xe8f6ff, 0.4);
  const winDim = mixHex(primary, 0x26324c, 0.6);

  const visibleWalls: Array<{ nx: number; nz: number; tx: number; tz: number }> = [
    { nx: fwdX, nz: fwdZ, tx: rx, tz: rz },
    { nx: -fwdX, nz: -fwdZ, tx: rx, tz: rz },
    { nx: rx, nz: rz, tx: fwdX, tz: fwdZ },
    { nx: -rx, nz: -rz, tx: fwdX, tz: fwdZ },
  ].filter((w) => w.nx + w.nz > 0.05);

  const floorCount = Math.min(col.floors, 16);
  for (let f = 0; f < floorCount; f++) {
    const wy = col.y + 2.3 + f * 2.85;
    if (wy > col.y + col.height - 0.8) break;
    for (let wi = 0; wi < visibleWalls.length; wi++) {
      const wall = visibleWalls[wi]!;
      const colsPerFloor = col.isLeader ? 4 : 3;
      for (let c = 0; c < colsPerFloor; c++) {
        // Deterministic hash per window pane
        const h = ((col.seed * 31 + f * 97 + wi * 19 + c * 53) >>> 0) % 100;
        if (h / 100 > winDensity) continue;
        const frac = (c + 0.5) / colsPerFloor - 0.5;
        const span = col.width * 0.74;
        const wx = col.x + wall.nx * (hw + 0.04) + wall.tx * (frac * span);
        const wz = col.z + wall.nz * (hw + 0.04) + wall.tz * (frac * span);
        const p = proj(wx, wy, wz, refY);
        const lit = h < 18 ? 0xfff3d4 : h % 3 === 0 ? winCol : winDim;
        g.rect(p.x - 2, p.y - 3, 4, 4).fill({ color: lit, alpha: 0.9 });
      }
    }
  }
  cont.addChild(g);

  // Leader #1 rotating golden crown halo & beacon
  const roofCenter = proj(col.x, col.y + col.height + 0.8, col.z, refY);
  if (col.isLeader) {
    const crown = new Graphics();
    crown.position.set(roofCenter.x, roofCenter.y - 8);
    crown
      .ellipse(0, 0, 22, 10)
      .stroke({ color: 0xffd27a, width: 2.5, alpha: 0.95 })
      .circle(0, -4, 4)
      .fill(0xfff1bf);
    cont.addChild(crown);

    updaters.push((_dt, t) => {
      crown.position.y = Math.round(roofCenter.y - 8 + Math.sin(t * 2.2) * 3);
      crown.alpha = 0.8 + 0.2 * Math.sin(t * 3.4);
    });
  }

  // Only label podium (#1–#3) cleanly so the skyline never turns into label soup
  if (col.rank < 3) {
    const lab = makeWorldLabel(
      col.isLeader ? `${col.label}\n${col.subLabel}` : col.label,
      col.isLeader ? 0xffd27a : 0xdce7fa,
      col.isLeader ? 10 : 9,
      col.isLeader,
    );
    lab.position.set(roofCenter.x, roofCenter.y - (col.isLeader ? 24 : 10));
    cont.addChild(lab);
  }

  entityLayer.addChild(cont);
  occluders.push({
    id: `bar_col_${col.rank}`,
    container: cont,
    depth,
    bounds: boundsFromPoints([...bodyPts, { x: roofCenter.x, y: roofCenter.y - 26 }], 6, 8),
    interactiveHint: {
      title: col.label,
      subtitle: `${col.subLabel} · ${col.height.toFixed(0)} m`,
      worldX: col.x,
      worldZ: col.z,
    },
    currentAlpha: 1,
  });
  return cont;
}

function buildDevPad(
  pad: DevPadSpec,
  refY: number,
  primary: number,
  entityLayer: Container,
  occluders: OccluderItem[],
): void {
  const cont = new Container();
  const depth = worldDepth(pad.x, pad.z);
  cont.zIndex = Math.round(depth * 100);

  const g = new Graphics();
  const c = proj(pad.x, pad.y + 0.08, pad.z, refY);
  // Circular landing pad & glowing ring
  g.ellipse(c.x, c.y, 2.7 * TILE_HALF_W, 2.7 * TILE_HALF_H)
    .fill(0x1f2535)
    .stroke({ color: 0x3b445e, width: 2 });
  g.ellipse(c.x, c.y, 1.75 * TILE_HALF_W, 1.75 * TILE_HALF_H).stroke({
    color: primary,
    width: 2,
    alpha: 0.85,
  });

  // 4 corner beacons
  for (let k = 0; k < 4; k++) {
    const a = (TAU * k) / 4 + Math.PI * 0.25;
    const lp = proj(pad.x + Math.cos(a) * 2.3, pad.y + 0.25, pad.z + Math.sin(a) * 2.3, refY);
    g.rect(lp.x - 2, lp.y - 4, 4, 4).fill(mixHex(primary, 0xffffff, 0.4));
  }

  // Supply crate, barrel & access terminal
  const cratePts = drawIsoBox(g, {
    cx: pad.crate.x,
    cz: pad.crate.z,
    baseY: pad.y,
    width: 1.35,
    depth: 1.35,
    height: 1.25,
    fwdX: 0,
    fwdZ: 1,
    refY,
    topColor: 0x3a435a,
    sideColorA: 0x2a3144,
    sideColorB: 0x1e2433,
  });
  drawIsoCylinder(g, {
    cx: pad.barrel.x,
    cz: pad.barrel.z,
    baseY: pad.y,
    bottomR: 0.48,
    topR: 0.48,
    height: 1.15,
    sides: 8,
    refY,
    baseColor: 0x333c50,
    topColor: 0x4b5670,
    trimColor: primary,
  });
  drawIsoBox(g, {
    cx: pad.accessPoint.x,
    cz: pad.accessPoint.z,
    baseY: pad.y,
    width: 1.0,
    depth: 0.8,
    height: 1.7,
    fwdX: 0,
    fwdZ: 1,
    refY,
    topColor: 0x2c3448,
    sideColorA: 0x202738,
    sideColorB: 0x161b28,
    strokeColor: primary,
    strokeAlpha: 0.6,
  });

  cont.addChild(g);
  entityLayer.addChild(cont);

  occluders.push({
    id: `dev_pad_${pad.side}`,
    container: cont,
    depth,
    bounds: boundsFromPoints(cratePts, 8, 8),
    currentAlpha: 1,
  });
}

function buildStewardNpc(
  layout: CoreLayout,
  entityLayer: Container,
  spriteFactory: AvatarSpriteFactory,
  updaters: Array<(dt: number, t: number) => void>,
): void {
  const st = layout.steward;
  const refY = layout.coreHeight;
  const cont = new Container();
  const depth = worldDepth(st.x, st.z);
  cont.zIndex = Math.round(depth * 100);

  const g = new Graphics();
  // Lectern beside the Steward
  drawIsoBox(g, {
    cx: st.lecternX,
    cz: st.lecternZ,
    baseY: st.y,
    width: 0.85,
    depth: 0.75,
    height: 1.25,
    fwdX: -0.34,
    fwdZ: 0.94,
    refY,
    topColor: 0x2c364d,
    sideColorA: 0x1e2536,
    sideColorB: 0x141926,
    strokeColor: 0xa8e6ff,
    strokeAlpha: 0.65,
  });

  const basePt = proj(st.x, st.y, st.z, refY);
  // Soft ground shadow under Steward
  g.ellipse(basePt.x, basePt.y + 1, 13, 6).fill({ color: 0x03050a, alpha: 0.55 });
  cont.addChild(g);

  const facing = wireYawToIsoFacing(st.wireYaw);
  const appearance = {
    body: "male" as const,
    outfit: "robe" as const,
    outfitSeed: 3, // exact act_loop.gd:214
    head: "bear" as const,
    accessories: ["halo" as const],
  };

  const spr = new Sprite(spriteFactory.getTextures(appearance, facing, "idle", 0).sprite);
  spr.anchor.set(AVATAR_ANCHOR_X, AVATAR_ANCHOR_Y);
  spr.scale.set(ART_PIXEL_SCALE);
  spr.position.set(basePt.x, basePt.y);
  cont.addChild(spr);

  const lab = makeWorldLabel("STEWARD", 0xa8e6ff, 10, true);
  lab.position.set(basePt.x, basePt.y - 62);
  cont.addChild(lab);

  let frameTimer = 0;
  updaters.push((dt) => {
    frameTimer += dt;
    const f = Math.floor(frameTimer * 1.4) % 2;
    spr.texture = spriteFactory.getTextures(appearance, facing, "idle", f).sprite;
  });

  entityLayer.addChild(cont);
}

function buildHeartOrrery(
  heart: HeartSpec,
  layout: CoreLayout,
  overheadLayer: Container,
  primary: number,
  secondary: number,
  updaters: Array<(dt: number, t: number) => void>,
): { readonly triggerBeat: () => void } {
  const refY = layout.coreHeight;
  const center = proj(heart.x, heart.y, heart.z, refY);
  const root = new Container();
  root.position.set(center.x, center.y);

  // Tier >= 1 vertical additive light shaft rising from above the Heart
  const shaftG = new Graphics();
  if (heart.shaftHeight > 0) {
    const hPx = Math.min(460, Math.round(heart.shaftHeight * ELEV_SCALE * 0.6));
    shaftG
      .poly([-14, -18, 14, -18, 28, -18 - hPx, -28, -18 - hPx])
      .fill({ color: primary, alpha: 0.07 });
    shaftG
      .poly([-6, -18, 6, -18, 12, -18 - hPx, -12, -18 - hPx])
      .fill({ color: mixHex(primary, 0xffffff, 0.4), alpha: 0.13 });
  }
  root.addChild(shaftG);

  // Tier 5 Capital: orbiting 48-dot halo high above the Heart
  const haloG = new Graphics();
  root.addChild(haloG);

  // Dynamic gimbal rings + crystal + shockwave drawn cleanly each frame
  const orreryG = new Graphics();
  root.addChild(orreryG);

  const c = layout.params.c;
  const theta = Math.atan2(c[1], c[0]);
  const GOLDEN = 2.399963;

  let beatEnergy = 0;
  let shockProgress = 1;

  updaters.push((dt, t) => {
    beatEnergy = Math.max(0, beatEnergy - dt * 0.9);
    if (shockProgress < 1) {
      shockProgress = Math.min(1, shockProgress + dt * 0.85);
    }

    const bob = Math.sin(t * 0.8) * 3.5;
    root.position.y = Math.round(center.y + bob);

    orreryG.clear();
    const b2 = beatEnergy * beatEnergy;
    const speed = 0.4 + 1.3 * heart.energy;

    // Expanding Beat shockwave ring
    if (shockProgress < 1) {
      const r = 18 + shockProgress * 150;
      orreryG
        .ellipse(0, 0, r, r * 0.5)
        .stroke({ color: mixHex(primary, 0xffffff, 0.4), width: 2.5, alpha: (1 - shockProgress) * 0.85 });
    }

    // 1..6 tilted gimbal rings with orbiting beads (HeartOrrery parity)
    for (let i = 0; i < heart.ringCount; i++) {
      const rad = (2.1 + 0.55 * i) * 10.5 * (1 + 0.08 * b2);
      const tilt = ((18 + 14 * (i % 4)) * Math.PI) / 180 * (i % 2 === 0 ? 1 : -1);
      const spin = t * (0.35 + 0.09 * i) * (i % 2 === 0 ? 1 : -1) * speed + theta + GOLDEN * i;
      const rx = rad;
      const ry = rad * (0.42 + 0.18 * Math.abs(Math.sin(tilt)));
      const rot = tilt * 0.65;
      const cr = Math.cos(rot);
      const sr = Math.sin(rot);

      // Draw crisp segmented ring polyline
      const segs = 28;
      for (let s = 0; s <= segs; s++) {
        const a = (TAU * s) / segs;
        const ex = Math.cos(a) * rx;
        const ey = Math.sin(a) * ry;
        const px = ex * cr - ey * sr;
        const py = ex * sr + ey * cr;
        if (s === 0) orreryG.moveTo(px, py);
        else orreryG.lineTo(px, py);
      }
      orreryG.stroke({
        color: mixHex(primary, 0xdce7ff, 0.4),
        width: 1.5,
        alpha: 0.42 + 0.35 * heart.energy + 0.25 * b2,
      });

      // Orbiting bead on the ring
      const bx0 = Math.cos(spin) * rx;
      const by0 = Math.sin(spin) * ry;
      const bx = bx0 * cr - by0 * sr;
      const by = bx0 * sr + by0 * cr;
      orreryG.circle(bx, by, 2.5 + (i % 2)).fill(mixHex(secondary, 0xffffff, 0.35));
    }

    // Faceted icosahedron crystal core
    const sc = 1 + 0.16 * b2 + 0.03 * Math.sin(t * 1.6);
    const cw = 12 * sc;
    const ch = 18 * sc;
    orreryG
      .poly([0, -ch, cw, 0, 0, ch, -cw, 0])
      .fill({ color: mixHex(0x141a2b, primary, 0.35), alpha: 0.9 })
      .stroke({ color: mixHex(primary, 0xffffff, 0.45), width: 2 });
    orreryG
      .poly([0, -ch, cw * 0.45, -2, 0, ch, -cw * 0.45, -2])
      .fill({ color: mixHex(primary, 0xffffff, 0.55), alpha: 0.45 + 0.4 * b2 });
    orreryG.circle(0, 0, 5 * sc).fill(mixHex(primary, 0xffffff, 0.72));

    // Tier 5 Capital orbiting 48-dot halo high overhead
    if (heart.hasCapitalHalo) {
      haloG.clear();
      const haloY = -140;
      const n = 48;
      for (let i = 0; i < n; i++) {
        const a = (TAU * i) / n + t * 0.12;
        const hx = Math.cos(a) * 145;
        const hy = haloY + Math.sin(a) * 44;
        const r = i % 4 === 0 ? 2.5 : 1.4;
        haloG.circle(hx, hy, r).fill({
          color: mixHex(primary, 0xffffff, 0.55),
          alpha: 0.55 + 0.35 * Math.sin(a * 2 + t),
        });
      }
    }
  });

  overheadLayer.addChild(root);

  return {
    triggerBeat: () => {
      beatEnergy = 1.0;
      shockProgress = 0.0;
    },
  };
}

function buildPlazaBollards(
  layout: CoreLayout,
  entityLayer: Container,
  primary: number,
): void {
  const refY = layout.coreHeight;
  const glow = mixHex(primary, 0xffffff, 0.4);
  for (let i = 0; i < layout.bollards.length; i++) {
    const b = layout.bollards[i]!;
    const cont = new Container();
    cont.zIndex = Math.round(worldDepth(b.x, b.z) * 100);
    const p = proj(b.x, refY, b.z, refY);
    const g = new Graphics();
    g.rect(p.x - 2, p.y - 11, 4, 11).fill(0x283044).stroke({ color: 0x090b12, width: 1 });
    g.rect(p.x - 2, p.y - 13, 4, 2).fill(glow);
    cont.addChild(g);
    entityLayer.addChild(cont);
  }
}

// --- Public Scene Builder ----------------------------------------------------

export function buildCoreArchitecture(
  layout: CoreLayout,
  entityLayer: Container,
  overheadLayer: Container,
  spriteFactory: AvatarSpriteFactory,
): BuiltArchitecture {
  const primary = DeepField.rgbToUint24(layout.params.color);
  const secondary = DeepField.rgbToUint24(layout.params.color2);
  const baseOccluders: OccluderItem[] = [];
  let barOccluders: OccluderItem[] = [];
  let barContainers: Container[] = [];
  let barUpdaters: Array<(dt: number, t: number) => void> = [];
  const ownedTextures: Texture[] = [];
  const baseUpdaters: Array<(dt: number, t: number) => void> = [];
  const wellHandles = new Map<WellSpec["key"], WellVisualHandle>();

  buildPlazaBollards(layout, entityLayer, primary);
  buildRoomPanels(layout, entityLayer, baseOccluders, primary, baseUpdaters);

  const pylonHandles: Array<{ readonly id: "rod" | "cone"; readonly triggerPulse: () => void }> = [];
  for (const pylon of layout.pylons) {
    pylonHandles.push(
      buildPylon(pylon, layout, entityLayer, baseOccluders, ownedTextures, baseUpdaters),
    );
  }
  for (const well of layout.wells) {
    const h = buildWell(well, layout.coreHeight, entityLayer, baseOccluders, baseUpdaters);
    wellHandles.set(well.key, h);
  }
  buildWorldPlinth(layout, entityLayer, baseOccluders);

  for (const pad of layout.devPads) {
    buildDevPad(pad, layout.coreHeight, primary, entityLayer, baseOccluders);
  }

  buildStewardNpc(layout, entityLayer, spriteFactory, baseUpdaters);
  buildVoidMonolith(layout.voidMonolith, layout.coreHeight, entityLayer, baseOccluders, baseUpdaters);
  buildArcadeOrPubFront(
    layout.arcadeFront,
    layout.coreHeight,
    primary,
    entityLayer,
    baseOccluders,
    baseUpdaters,
  );

  const rebuildBarColumns = (columns: readonly BarColumnSpec[], energy: number): OccluderItem[] => {
    for (const c of barContainers) {
      c.parent?.removeChild(c);
      c.destroy({ children: true });
    }
    barContainers = [];
    barOccluders = [];
    barUpdaters = [];
    for (const col of columns) {
      const c = buildBarColumn(
        col,
        layout.coreHeight,
        primary,
        energy,
        entityLayer,
        barOccluders,
        barUpdaters,
      );
      barContainers.push(c);
    }
    return [...baseOccluders, ...barOccluders];
  };

  const occluders = rebuildBarColumns(layout.barColumns, layout.development.energy);

  const heartCtl = buildHeartOrrery(
    layout.heart,
    layout,
    overheadLayer,
    primary,
    secondary,
    baseUpdaters,
  );

  const setWellReadouts = (readouts: WellReadoutMap | null) => {
    for (const [key, handle] of wellHandles.entries()) {
      const r = readouts?.[key];
      if (!r) {
        handle.label.text = `${handle.well.label}\n—`;
        drawWellSpire(handle.spire, handle.rimC, handle.col, null);
        handle.label.position.set(handle.rimC.x, handle.rimC.y - 34);
        const occ = baseOccluders[handle.occluderIndex];
        if (occ) {
          baseOccluders[handle.occluderIndex] = {
            ...occ,
            interactiveHint: {
              title: `${handle.well.label} Well`,
              subtitle: `${handle.well.what} · —`,
              worldX: handle.well.x,
              worldZ: handle.well.z,
            },
          };
        }
        continue;
      }
      handle.label.text = `${handle.well.label}\n${r.valueText}`;
      drawWellSpire(handle.spire, handle.rimC, handle.col, r.fillRatio);
      const hPx =
        r.fillRatio === null ? 26 : Math.round(18 + clamp(r.fillRatio, 0, 1) * 42);
      handle.label.position.set(handle.rimC.x, handle.rimC.y - hPx - 8);
      const occ = baseOccluders[handle.occluderIndex];
      if (occ) {
        baseOccluders[handle.occluderIndex] = {
          ...occ,
          interactiveHint: {
            title: `${handle.well.label} Well`,
            subtitle: r.subtitle,
            worldX: handle.well.x,
            worldZ: handle.well.z,
          },
        };
      }
    }
  };

  return {
    occluders,
    ownedTextures,
    update: (dt, elapsed) => {
      for (let i = 0; i < baseUpdaters.length; i++) {
        baseUpdaters[i]!(dt, elapsed);
      }
      for (let i = 0; i < barUpdaters.length; i++) {
        barUpdaters[i]!(dt, elapsed);
      }
    },
    triggerHeartBeat: heartCtl.triggerBeat,
    triggerPylonPulse: (side = "both") => {
      for (const h of pylonHandles) {
        if (side === "both" || h.id === side) {
          h.triggerPulse();
        }
      }
    },
    setWellReadouts,
    updateBarColumns: rebuildBarColumns,
    getOccluders: () => [...baseOccluders, ...barOccluders],
  };
}
