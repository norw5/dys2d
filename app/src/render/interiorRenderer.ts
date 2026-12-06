/**
 * PixiJS v8 Isometric Pixel-Art Interior Renderer — Sunny's Pub (`<qing>/pub`).
 *
 * Enforces Standing Rendering Laws (AGENTS.md §3.10–11 & docs/DESIGN.md §2):
 *  - Crisp nearest-neighbor pixels (`roundPixels = true`, pixel-aligned geometry).
 *  - ZERO BLIND SPOTS via Front-Wall Cutaways:
 *      • North wall (`z = -8`, bar, backlit bottle shelves, AFFECTION ON TAP board,
 *        neon cocktail glass, sun emblem, till chalkboard) & West wall (`x = -10`,
 *        "cold affection" neon, 3 arcade cabinets, crimson booths, sunflowers)
 *        render at FULL architectural height (`5.0 m`).
 *      • South facade (`z = +8`, except open doorway `x ∈ [-1.1, 1.1]`) & East wall
 *        (`x = +10`, darts & Telegram Bridge TV pedestal) render as KNEE-HIGH
 *        CUTAWAYS (`0.45 m` brick-and-wood trim) so the entire tavern is 100% open!
 *  - Exact Godot coordinates matching `sunny_pub.gd`, `pub_room.gd`, `pub_life.gd`.
 */

import { Container, Graphics, Sprite, Text, TextStyle, type Texture } from "pixi.js";
import {
  PUB_BACK_Z,
  PUB_COUNTER_H,
  PUB_COUNTER_X0,
  PUB_COUNTER_X1,
  PUB_COUNTER_Z,
  PUB_CUTAWAY_H,
  PUB_DOOR_HALF_W,
  PUB_FRONT_Z,
  PUB_HALF_W,
  PUB_PLATFORM_H,
  PUB_STREET_BACK_Z,
  PUB_STREET_HALF_W,
  PUB_WALL_H,
  SUNNY_IDLE_BARKS,
  isInPubBarZone,
  type PubNpcSpec,
  type SunnyPubSpec,
} from "@/world/interiors";
import type { TgLine } from "@/net/telegram";
import { NetTg } from "@/net/telegram";
import type { RoomFeedState } from "@/world/roomFeed";
import { clamp } from "@/world/heightfield";
import { TAU } from "@/world/deepField";
import {
  ART_PIXEL_SCALE,
  TILE_HALF_H,
  TILE_HALF_W,
  wireYawToIsoFacing,
  worldDepth,
  worldToScreen,
} from "./projection";
import {
  AVATAR_ANCHOR_X,
  AVATAR_ANCHOR_Y,
  type AvatarPose,
  type AvatarSpriteFactory,
} from "./spriteFactory";
import type { OccluderItem, ScreenBox } from "./buildings";

export type InteriorClickTarget =
  | "telegram_tv"
  | "bar_menu"
  | "hall_board"
  | "void_monolith"
  | "void_seal"
  | "void_terminal";

export interface BuiltInterior {
  readonly occluders: OccluderItem[];
  readonly ownedTextures: Texture[];
  readonly update: (
    dt: number,
    elapsed: number,
    playerXZ: { readonly x: number; readonly z: number },
  ) => void;
  readonly setTelegramState?: (
    available: boolean,
    latestLine: TgLine | null,
    speaker?: string,
  ) => void;
  readonly triggerSunnySay?: (text: string, seconds?: number) => void;
  readonly setChainFeed?: (feed: RoomFeedState) => void;
  readonly hitTestInteractive: (stageX: number, stageY: number) => InteriorClickTarget | null;
}

interface Pt2 {
  readonly x: number;
  readonly y: number;
}

function proj(x: number, y: number, z: number): Pt2 {
  const p = worldToScreen(x, y, z, 0);
  return { x: Math.round(p.sx), y: Math.round(p.sy) };
}

function boundsFromPoints(pts: readonly Pt2[], padX = 4, padY = 4): ScreenBox {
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

function drawAxisBox(
  g: Graphics,
  opts: {
    readonly x0: number;
    readonly x1: number;
    readonly z0: number;
    readonly z1: number;
    readonly y0: number;
    readonly y1: number;
    readonly topColor: number;
    readonly southColor: number; // +Z face (facing SW-ish)
    readonly eastColor: number; // +X face (facing SE-ish)
    readonly strokeColor?: number;
    readonly strokeAlpha?: number;
  },
): Pt2[] {
  const { x0, x1, z0, z1, y0, y1 } = opts;
  const strokeCol = opts.strokeColor ?? 0x0b080a;
  const strokeAlpha = opts.strokeAlpha ?? 0.85;

  const bNW = proj(x0, y0, z0);
  const bNE = proj(x1, y0, z0);
  const bSE = proj(x1, y0, z1);
  const bSW = proj(x0, y0, z1);

  const tNW = proj(x0, y1, z0);
  const tNE = proj(x1, y1, z0);
  const tSE = proj(x1, y1, z1);
  const tSW = proj(x0, y1, z1);

  // Visible faces from SE camera (+X and +Z normals)
  // +Z (South face): bSW -> bSE -> tSE -> tSW
  g.poly([bSW.x, bSW.y, bSE.x, bSE.y, tSE.x, tSE.y, tSW.x, tSW.y])
    .fill(opts.southColor)
    .stroke({ color: strokeCol, width: 1.2, alpha: strokeAlpha });

  // +X (East face): bSE -> bNE -> tNE -> tSE
  g.poly([bSE.x, bSE.y, bNE.x, bNE.y, tNE.x, tNE.y, tSE.x, tSE.y])
    .fill(opts.eastColor)
    .stroke({ color: strokeCol, width: 1.2, alpha: strokeAlpha });

  // Top face (+Y)
  g.poly([tNW.x, tNW.y, tNE.x, tNE.y, tSE.x, tSE.y, tSW.x, tSW.y])
    .fill(opts.topColor)
    .stroke({ color: strokeCol, width: 1.2, alpha: strokeAlpha });

  return [bNW, bNE, bSE, bSW, tNW, tNE, tSE, tSW];
}

function makePubText(
  text: string,
  color: number | string,
  fontSize: number = 10,
  bold: boolean = true,
): Text {
  const t = new Text({
    text,
    style: new TextStyle({
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
      fontSize,
      fontWeight: bold ? "700" : "500",
      fill: color,
      stroke: { color: 0x090608, width: 3 },
      letterSpacing: 0.4,
      align: "center",
    }),
  });
  t.anchor.set(0.5, 1);
  t.roundPixels = true;
  return t;
}

function drawSunflower(g: Graphics, cx: number, cy: number, r: number = 5): void {
  // Golden petals around brown seed center
  for (let i = 0; i < 8; i++) {
    const a = (TAU * i) / 8;
    const px = Math.round(cx + Math.cos(a) * r);
    const py = Math.round(cy + Math.sin(a) * r);
    g.rect(px - 1, py - 1, 3, 3).fill(0xffc928);
  }
  g.rect(Math.round(cx) - 2, Math.round(cy) - 2, 4, 4).fill(0x4a260d);
}

// --- Floor & Street Surface --------------------------------------------------

function buildPubFloor(spec: SunnyPubSpec, terrainLayer: Container): void {
  const g = new Graphics();

  // 1. Dark night asphalt street outside (`x ∈ [-7.5, 7.5], z ∈ [8, 17.6]`)
  const sNW = proj(-PUB_STREET_HALF_W, 0, PUB_FRONT_Z);
  const sNE = proj(PUB_STREET_HALF_W, 0, PUB_FRONT_Z);
  const sSE = proj(PUB_STREET_HALF_W, 0, PUB_STREET_BACK_Z);
  const sSW = proj(-PUB_STREET_HALF_W, 0, PUB_STREET_BACK_Z);
  g.poly([sNW.x, sNW.y, sNE.x, sNE.y, sSE.x, sSE.y, sSW.x, sSW.y])
    .fill(0x1b1d24)
    .stroke({ color: 0x2c303b, width: 2 });

  // Warm sidewalk pavement strip (`z ∈ [8.0, 11.1]`)
  const pNW = proj(-PUB_STREET_HALF_W, 0, PUB_FRONT_Z);
  const pNE = proj(PUB_STREET_HALF_W, 0, PUB_FRONT_Z);
  const pSE = proj(PUB_STREET_HALF_W, 0, PUB_FRONT_Z + 3.1);
  const pSW = proj(-PUB_STREET_HALF_W, 0, PUB_FRONT_Z + 3.1);
  g.poly([pNW.x, pNW.y, pNE.x, pNE.y, pSE.x, pSE.y, pSW.x, pSW.y]).fill(0x3a3531);

  // Subtle sidewalk flagstone seams
  for (let x = -6; x <= 6; x += 2) {
    const a = proj(x, 0, PUB_FRONT_Z);
    const b = proj(x, 0, PUB_FRONT_Z + 3.1);
    g.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ color: 0x2a2522, width: 1, alpha: 0.7 });
  }

  // Warm doorway spill light onto pavement
  const doorFloor = proj(0, 0, PUB_FRONT_Z + 0.8);
  g.ellipse(doorFloor.x, doorFloor.y, 44, 22).fill({ color: 0xffb354, alpha: 0.22 });

  // Glowing cyan exit threshold strip at street edge (`z = 16.8`)
  const exL = proj(-1.8, 0.02, PUB_STREET_BACK_Z - 0.8);
  const exR = proj(1.8, 0.02, PUB_STREET_BACK_Z - 0.8);
  g.moveTo(exL.x, exL.y)
    .lineTo(exR.x, exR.y)
    .stroke({ color: 0x8cd8ff, width: 4, alpha: 0.9 });
  const exCenter = proj(0, 0.02, PUB_STREET_BACK_Z - 1.2);
  g.ellipse(exCenter.x, exCenter.y, 38, 18).fill({ color: 0x8cd8ff, alpha: 0.14 });

  // 2. Interior warm dark-plank floor (`x ∈ [-10, 10], z ∈ [-8, 8]`)
  const rNW = proj(-PUB_HALF_W, 0, PUB_BACK_Z);
  const rNE = proj(PUB_HALF_W, 0, PUB_BACK_Z);
  const rSE = proj(PUB_HALF_W, 0, PUB_FRONT_Z);
  const rSW = proj(-PUB_HALF_W, 0, PUB_FRONT_Z);
  g.poly([rNW.x, rNW.y, rNE.x, rNE.y, rSE.x, rSE.y, rSW.x, rSW.y])
    .fill(0x3a2518)
    .stroke({ color: 0x1a100c, width: 2 });

  // Crisp wood plank seams along X
  for (let z = PUB_BACK_Z + 0.8; z < PUB_FRONT_Z; z += 0.8) {
    const a = proj(-PUB_HALF_W, 0, z);
    const b = proj(PUB_HALF_W, 0, z);
    g.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ color: 0x2a1a10, width: 1, alpha: 0.72 });
  }
  // Staggered plank cross-joints
  for (let row = 0; row < 20; row++) {
    const z0 = PUB_BACK_Z + row * 0.8;
    const z1 = z0 + 0.8;
    const offset = (row % 3) * 1.1;
    for (let x = -8.5 + offset; x < 9.5; x += 3.2) {
      const a = proj(x, 0, z0);
      const b = proj(x, 0, z1);
      g.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ color: 0x26170e, width: 1, alpha: 0.55 });
    }
  }

  // 3. Patterned Lounge Rugs (`pub_room.gd:478` — crimson-gold left, navy-cyan right)
  for (let i = 0; i < spec.lounges.length; i++) {
    const c = spec.lounges[i]!;
    const rw = 1.4;
    const rd = 1.65;
    const baseCol = i === 0 ? 0x5c1816 : 0x152238;
    const trimCol = i === 0 ? 0xd89f4e : 0x40d8ff;
    const p0 = proj(c.x - rw, 0.01, c.z - rd);
    const p1 = proj(c.x + rw, 0.01, c.z - rd);
    const p2 = proj(c.x + rw, 0.01, c.z + rd);
    const p3 = proj(c.x - rw, 0.01, c.z + rd);
    g.poly([p0.x, p0.y, p1.x, p1.y, p2.x, p2.y, p3.x, p3.y])
      .fill(baseCol)
      .stroke({ color: trimCol, width: 2, alpha: 0.85 });

    // Inner diamond weave
    const m0 = proj(c.x, 0.01, c.z - rd * 0.65);
    const m1 = proj(c.x + rw * 0.65, 0.01, c.z);
    const m2 = proj(c.x, 0.01, c.z + rd * 0.65);
    const m3 = proj(c.x - rw * 0.65, 0.01, c.z);
    g.poly([m0.x, m0.y, m1.x, m1.y, m2.x, m2.y, m3.x, m3.y]).stroke({
      color: trimCol,
      width: 1,
      alpha: 0.5,
    });
  }

  // 4. Darts throw-line oche on floor (`dart_pos.x - 2.37, dart_pos.z = -3.3`)
  const oche0 = proj(7.45, 0.01, -3.65);
  const oche1 = proj(7.45, 0.01, -2.95);
  g.moveTo(oche0.x, oche0.y).lineTo(oche1.x, oche1.y).stroke({ color: 0xe6b422, width: 2.5 });

  // 5. Warm tavern floor light pools (bar, pool table, lounges, arcade glow)
  const pools: Array<{ x: number; z: number; rx: number; ry: number; col: number; a: number }> = [
    { x: -1.0, z: -4.2, rx: 110, ry: 52, col: 0xffb35c, a: 0.14 },
    { x: 4.0, z: 1.8, rx: 86, ry: 44, col: 0xffd088, a: 0.14 },
    { x: -3.6, z: 3.2, rx: 64, ry: 34, col: 0xff8ab8, a: 0.09 },
    { x: -8.0, z: -1.3, rx: 58, ry: 36, col: 0x45d8ff, a: 0.11 },
    { x: 8.6, z: -4.9, rx: 52, ry: 28, col: 0x7cc7ff, a: 0.1 },
  ];
  for (const pl of pools) {
    const cp = proj(pl.x, 0.02, pl.z);
    g.ellipse(cp.x, cp.y, pl.rx, pl.ry).fill({ color: pl.col, alpha: pl.a });
  }

  // 6. Subtle order-spot ring at (-1.0, -4.25)
  const ord = proj(spec.bar.orderX, 0.02, spec.bar.orderZ);
  g.ellipse(ord.x, ord.y, 16, 8).stroke({ color: 0xffc966, width: 1.5, alpha: 0.65 });

  // Street exit label painted cleanly onto the curb
  const exitLabel = makePubText("EXIT · BACK TO TEHSUNFLOWRSCIOETY", 0x9ce2ff, 10, true);
  const exLabPos = proj(0, 0.2, PUB_STREET_BACK_Z - 0.55);
  exitLabel.position.set(exLabPos.x, exLabPos.y);

  terrainLayer.addChild(g);
  terrainLayer.addChild(exitLabel);
}

// --- Full-Height Back Walls (North `z = -8` & West `x = -10`) ----------------

function buildBackWalls(
  _spec: SunnyPubSpec,
  entityLayer: Container,
  updaters: Array<(dt: number, t: number) => void>,
): void {
  const cont = new Container();
  // Behind every interior entity (`depth < -10 + -8`)
  cont.zIndex = Math.round(worldDepth(-PUB_HALF_W, PUB_BACK_Z) * 100) - 500;

  const g = new Graphics();
  const brickNorth = 0x6f3e30;
  const brickWest = 0x5c3227;
  const wainscotNorth = 0x3b2419;
  const wainscotWest = 0x2f1c13;
  const trimTop = 0x4a3122;

  // 1. North Back Wall (`z = -8.0`, x ∈ [-10, 10], full height 5.0 m)
  const nBL = proj(-PUB_HALF_W, 0, PUB_BACK_Z);
  const nBR = proj(PUB_HALF_W, 0, PUB_BACK_Z);
  const nTR = proj(PUB_HALF_W, PUB_WALL_H, PUB_BACK_Z);
  const nTL = proj(-PUB_HALF_W, PUB_WALL_H, PUB_BACK_Z);
  g.poly([nBL.x, nBL.y, nBR.x, nBR.y, nTR.x, nTR.y, nTL.x, nTL.y])
    .fill(brickNorth)
    .stroke({ color: 0x1a0e0b, width: 2 });

  // Subtle brick horizontal mortar courses on North wall
  for (let y = 1.4; y < PUB_WALL_H; y += 0.48) {
    const a = proj(-PUB_HALF_W, y, PUB_BACK_Z);
    const b = proj(PUB_HALF_W, y, PUB_BACK_Z);
    g.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ color: 0x4f291f, width: 1, alpha: 0.45 });
  }

  // Plank wainscot to 1.15 m on North wall
  const nwTL = proj(-PUB_HALF_W, 1.15, PUB_BACK_Z);
  const nwTR = proj(PUB_HALF_W, 1.15, PUB_BACK_Z);
  g.poly([nBL.x, nBL.y, nBR.x, nBR.y, nwTR.x, nwTR.y, nwTL.x, nwTL.y]).fill(wainscotNorth);
  g.moveTo(nwTL.x, nwTL.y).lineTo(nwTR.x, nwTR.y).stroke({ color: 0x7a5136, width: 2.5 });

  // Top beam ledge on North wall
  const nCap0 = proj(-PUB_HALF_W - 0.25, PUB_WALL_H, PUB_BACK_Z - 0.25);
  const nCap1 = proj(PUB_HALF_W + 0.25, PUB_WALL_H, PUB_BACK_Z - 0.25);
  g.poly([nTL.x, nTL.y, nTR.x, nTR.y, nCap1.x, nCap1.y, nCap0.x, nCap0.y])
    .fill(trimTop)
    .stroke({ color: 0x120a08, width: 1.5 });

  // 2. West Back Wall (`x = -10.0`, z ∈ [-8, 8], full height 5.0 m)
  const wBN = proj(-PUB_HALF_W, 0, PUB_BACK_Z);
  const wBS = proj(-PUB_HALF_W, 0, PUB_FRONT_Z);
  const wTS = proj(-PUB_HALF_W, PUB_WALL_H, PUB_FRONT_Z);
  const wTN = proj(-PUB_HALF_W, PUB_WALL_H, PUB_BACK_Z);
  g.poly([wBN.x, wBN.y, wBS.x, wBS.y, wTS.x, wTS.y, wTN.x, wTN.y])
    .fill(brickWest)
    .stroke({ color: 0x1a0e0b, width: 2 });

  for (let y = 1.4; y < PUB_WALL_H; y += 0.48) {
    const a = proj(-PUB_HALF_W, y, PUB_BACK_Z);
    const b = proj(-PUB_HALF_W, y, PUB_FRONT_Z);
    g.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ color: 0x3e1f17, width: 1, alpha: 0.45 });
  }

  // Plank wainscot to 1.15 m on West wall
  const wwTN = proj(-PUB_HALF_W, 1.15, PUB_BACK_Z);
  const wwTS = proj(-PUB_HALF_W, 1.15, PUB_FRONT_Z);
  g.poly([wBN.x, wBN.y, wBS.x, wBS.y, wwTS.x, wwTS.y, wwTN.x, wwTN.y]).fill(wainscotWest);
  g.moveTo(wwTN.x, wwTN.y).lineTo(wwTS.x, wwTS.y).stroke({ color: 0x69452e, width: 2.5 });

  // Top beam ledge on West wall
  const wCap0 = proj(-PUB_HALF_W - 0.25, PUB_WALL_H, PUB_BACK_Z - 0.25);
  const wCap1 = proj(-PUB_HALF_W - 0.25, PUB_WALL_H, PUB_FRONT_Z + 0.2);
  g.poly([wTN.x, wTN.y, wTS.x, wTS.y, wCap1.x, wCap1.y, wCap0.x, wCap0.y])
    .fill(0x3a2519)
    .stroke({ color: 0x120a08, width: 1.5 });

  // 3. Backlit Bottle Wall on North wall (`cx = -1.0`, width `4.6 m`, y ∈ [1.25, 2.85])
  const bbL = proj(-3.3, 1.2, PUB_BACK_Z + 0.08);
  const bbR = proj(1.3, 1.2, PUB_BACK_Z + 0.08);
  const bbTR = proj(1.3, 2.85, PUB_BACK_Z + 0.08);
  const bbTL = proj(-3.3, 2.85, PUB_BACK_Z + 0.08);
  g.poly([bbL.x, bbL.y, bbR.x, bbR.y, bbTR.x, bbTR.y, bbTL.x, bbTL.y])
    .fill({ color: 0xe67028, alpha: 0.32 })
    .stroke({ color: 0x734930, width: 2 });

  // Three glowing bottle shelves + colorful pixel bottle silhouettes
  const bottleCols = [0xc96b20, 0x2f8a42, 0x3564d4, 0xd8e2ec, 0xa81f32, 0x8042bf, 0xe8b92e];
  for (let row = 0; row < 3; row++) {
    const sy = 1.32 + row * 0.5;
    const s0 = proj(-3.25, sy, PUB_BACK_Z + 0.14);
    const s1 = proj(1.25, sy, PUB_BACK_Z + 0.14);
    g.moveTo(s0.x, s0.y).lineTo(s1.x, s1.y).stroke({ color: 0xffb86c, width: 2, alpha: 0.85 });
    for (let k = 0; k < 15; k++) {
      const bx = -3.1 + k * 0.29;
      if ((row * 7 + k) % 11 === 4) continue; // gap where bottle is out pouring
      const bp = proj(bx, sy + 0.03, PUB_BACK_Z + 0.16);
      const col = bottleCols[(row * 5 + k) % bottleCols.length]!;
      const bh = 6 + ((row + k) % 3) * 2;
      g.rect(bp.x - 1, bp.y - bh, 3, bh).fill(col);
      g.rect(bp.x, bp.y - bh - 2, 1, 2).fill(col);
      g.rect(bp.x - 1, bp.y - Math.round(bh * 0.55), 3, 2).fill(0xebe2c8);
    }
  }

  // 4. "AFFECTION ON TAP" Neon-bordered Drinks Board (`cx = -1.0`, mounted high on North wall)
  const mbL = proj(-3.45, 3.35, PUB_BACK_Z + 0.1);
  const mbR = proj(1.45, 3.35, PUB_BACK_Z + 0.1);
  const mbTR = proj(1.45, 4.65, PUB_BACK_Z + 0.1);
  const mbTL = proj(-3.45, 4.65, PUB_BACK_Z + 0.1);
  g.poly([mbL.x, mbL.y, mbR.x, mbR.y, mbTR.x, mbTR.y, mbTL.x, mbTL.y])
    .fill(0x0c0e18)
    .stroke({ color: 0x40d9ff, width: 2, alpha: 0.92 });

  // Neon pink martini glass to the left of the drinks board
  const mg = proj(-4.35, 3.75, PUB_BACK_Z + 0.12);
  g.moveTo(mg.x - 7, mg.y - 8)
    .lineTo(mg.x + 7, mg.y - 8)
    .lineTo(mg.x, mg.y)
    .closePath()
    .stroke({ color: 0xff59d6, width: 2 });
  g.moveTo(mg.x, mg.y).lineTo(mg.x, mg.y + 8).stroke({ color: 0xff59d6, width: 2 });
  g.moveTo(mg.x - 5, mg.y + 8).lineTo(mg.x + 5, mg.y + 8).stroke({ color: 0xff59d6, width: 2 });
  g.rect(mg.x + 2, mg.y - 10, 3, 3).fill(0x88ff4d); // olive!

  // THE TILL chalkboard (`x = 4.85, y = 3.4, z = BACK + 0.17`)
  const tbL = proj(4.1, 2.9, PUB_BACK_Z + 0.12);
  const tbR = proj(5.6, 2.9, PUB_BACK_Z + 0.12);
  const tbTR = proj(5.6, 3.9, PUB_BACK_Z + 0.12);
  const tbTL = proj(4.1, 3.9, PUB_BACK_Z + 0.12);
  g.poly([tbL.x, tbL.y, tbR.x, tbR.y, tbTR.x, tbTR.y, tbTL.x, tbTL.y])
    .fill(0x131815)
    .stroke({ color: 0x856044, width: 2 });

  // Sunny's golden sun medallion on North wall (`x = 7.7, y = 3.7`)
  const sunP = proj(7.7, 3.7, PUB_BACK_Z + 0.14);
  for (let i = 0; i < 12; i++) {
    const a = (TAU * i) / 12;
    g.moveTo(sunP.x + Math.cos(a) * 8, sunP.y + Math.sin(a) * 8)
      .lineTo(sunP.x + Math.cos(a) * 14, sunP.y + Math.sin(a) * 14)
      .stroke({ color: 0xffcc33, width: 2 });
  }
  g.circle(sunP.x, sunP.y, 7).fill(0xffd24a).stroke({ color: 0x5c320c, width: 1 });

  // Sunflowers painted along the West wall above the booths (`z = 2.0, 2.5, 3.0`)
  for (let i = 0; i < 3; i++) {
    const sf = proj(-PUB_HALF_W + 0.12, 2.45 + 0.25 * (i % 2), 2.2 + i * 1.1);
    drawSunflower(g, sf.x, sf.y, 5);
  }

  cont.addChild(g);

  // Crisp backlit board title + West wall "cold affection" neon sign
  const boardPos = proj(-1.0, 4.25, PUB_BACK_Z + 0.18);
  const boardTitle = makePubText("AFFECTION ON TAP", 0xffcb6b, 10, true);
  boardTitle.position.set(boardPos.x, boardPos.y);
  cont.addChild(boardTitle);

  const tillPos = proj(4.85, 3.65, PUB_BACK_Z + 0.18);
  const tillLab = makePubText("THE TILL\n— Ⓐ", 0xe8e8da, 8, true);
  tillLab.position.set(tillPos.x, tillPos.y);
  cont.addChild(tillLab);

  const neonScriptPos = proj(-PUB_HALF_W + 0.15, 3.45, 4.5);
  const neonScript = makePubText("cold affection", 0xff6be0, 10, true);
  neonScript.position.set(neonScriptPos.x, neonScriptPos.y);
  cont.addChild(neonScript);

  updaters.push((_dt, t) => {
    neonScript.alpha = 0.82 + 0.18 * Math.sin(t * 2.4);
  });

  entityLayer.addChild(cont);
}

// --- Interior Furniture, Bar, Cabinets, Tables & Cutaway Front Walls ---------

function buildPubFixtures(
  spec: SunnyPubSpec,
  entityLayer: Container,
  occluders: OccluderItem[],
  updaters: Array<(dt: number, t: number) => void>,
): {
  readonly barBox: ScreenBox;
  readonly tvBox: ScreenBox;
  readonly tvScreenG: Graphics;
  readonly tvStatusLabel: Text;
  readonly tvPreviewLabel: Text;
} {
  // 1. Back counter + glowing bottle fridges (`z = -7.45`)
  const backCont = new Container();
  backCont.zIndex = Math.round(worldDepth(-1.4, -7.45) * 100);
  const backG = new Graphics();
  drawAxisBox(backG, {
    x0: -5.3,
    x1: 2.5,
    z0: -7.75,
    z1: -7.15,
    y0: 0,
    y1: 0.94,
    topColor: 0x9aa4b2,
    southColor: 0x452c1f,
    eastColor: 0x321f15,
  });
  // Glowing blue fridge doors
  for (let i = 0; i < 4; i++) {
    const fx0 = -4.8 + i * 0.8;
    const f0 = proj(fx0, 0.12, -7.13);
    const f1 = proj(fx0 + 0.62, 0.12, -7.13);
    const f2 = proj(fx0 + 0.62, 0.78, -7.13);
    const f3 = proj(fx0, 0.78, -7.13);
    backG
      .poly([f0.x, f0.y, f1.x, f1.y, f2.x, f2.y, f3.x, f3.y])
      .fill({ color: 0x6ecbff, alpha: 0.35 })
      .stroke({ color: 0x95dcff, width: 1 });
  }
  // Duckboards behind the bar (`y = 0.3 m`, Sunny walks on this!)
  drawAxisBox(backG, {
    x0: PUB_COUNTER_X0,
    x1: PUB_COUNTER_X1,
    z0: -7.14,
    z1: -5.72,
    y0: 0,
    y1: PUB_PLATFORM_H,
    topColor: 0x593a27,
    southColor: 0x3b2418,
    eastColor: 0x2d1b12,
  });
  backCont.addChild(backG);
  entityLayer.addChild(backCont);

  // 2. Main Bar Counter (`x ∈ [-5.5, 3.5], z = -5.4, h = 1.1 m`)
  const barCont = new Container();
  barCont.zIndex = Math.round(worldDepth(-1.0, PUB_COUNTER_Z + 0.35) * 100);
  const barG = new Graphics();
  const barPts = drawAxisBox(barG, {
    x0: PUB_COUNTER_X0,
    x1: PUB_COUNTER_X1,
    z0: PUB_COUNTER_Z - 0.4,
    z1: PUB_COUNTER_Z + 0.46,
    y0: 0,
    y1: PUB_COUNTER_H,
    topColor: 0x8f6241,
    southColor: 0x523424,
    eastColor: 0x3b2419,
  });
  // Cyan LED lip & violet kick strip (`pub_room.gd:170`)
  const lipL = proj(PUB_COUNTER_X0 + 0.05, PUB_COUNTER_H - 0.1, PUB_COUNTER_Z + 0.47);
  const lipR = proj(PUB_COUNTER_X1 - 0.05, PUB_COUNTER_H - 0.1, PUB_COUNTER_Z + 0.47);
  barG.moveTo(lipL.x, lipL.y).lineTo(lipR.x, lipR.y).stroke({ color: 0x40d9ff, width: 2.5 });
  const kickL = proj(PUB_COUNTER_X0 + 0.05, 0.18, PUB_COUNTER_Z + 0.47);
  const kickR = proj(PUB_COUNTER_X1 - 0.05, 0.18, PUB_COUNTER_Z + 0.47);
  barG.moveTo(kickL.x, kickL.y).lineTo(kickR.x, kickR.y).stroke({ color: 0x994dff, width: 2 });

  // Chrome Beer Taps with 4 neon handles at x = -3.2
  const tapColors = [0xff59d6, 0xffbf33, 0x40d9ff, 0x66ff80];
  for (let i = 0; i < 4; i++) {
    const tx = -3.5 + i * 0.2;
    const base = proj(tx, PUB_COUNTER_H, PUB_COUNTER_Z - 0.12);
    const top = proj(tx, PUB_COUNTER_H + 0.56, PUB_COUNTER_Z - 0.12);
    barG.moveTo(base.x, base.y).lineTo(top.x, top.y).stroke({ color: 0xd2d8e2, width: 2 });
    barG.rect(top.x - 1, top.y - 4, 3, 5).fill(tapColors[i]!);
  }
  // Cash register at right end (`x = 2.95`)
  drawAxisBox(barG, {
    x0: 2.65,
    x1: 3.25,
    z0: PUB_COUNTER_Z - 0.2,
    z1: PUB_COUNTER_Z + 0.2,
    y0: PUB_COUNTER_H,
    y1: PUB_COUNTER_H + 0.42,
    topColor: 0xc99c4e,
    southColor: 0x80602e,
    eastColor: 0x5c4420,
  });

  barCont.addChild(barG);
  entityLayer.addChild(barCont);
  const barBox = boundsFromPoints(barPts, 8, 8);

  // 3. Bar Stools (`pub_room.gd:238`)
  for (let i = 0; i < spec.bar.stools.length; i++) {
    const st = spec.bar.stools[i]!;
    const stCont = new Container();
    stCont.zIndex = Math.round(worldDepth(st.x, st.z) * 100);
    const g = new Graphics();
    const foot = proj(st.x, 0, st.z);
    const seat = proj(st.x, 0.72, st.z);
    g.ellipse(foot.x, foot.y, 5, 2.5).fill(0x282b33);
    g.moveTo(foot.x, foot.y).lineTo(seat.x, seat.y).stroke({ color: 0x565c6b, width: 2 });
    g.ellipse(seat.x, seat.y, 6, 3.5)
      .fill(0x78231c)
      .stroke({ color: 0x1a0b0a, width: 1 });
    stCont.addChild(g);
    entityLayer.addChild(stCont);
  }

  // 4. Kegs (`4.85, -7.35`) & Barrel Table (`7.0, -6.0`)
  const kegCont = new Container();
  kegCont.zIndex = Math.round(worldDepth(4.85, -7.35) * 100);
  const kegG = new Graphics();
  drawAxisBox(kegG, {
    x0: 4.05,
    x1: 5.65,
    z0: -7.75,
    z1: -6.95,
    y0: 0,
    y1: 1.1,
    topColor: 0x734a2e,
    southColor: 0x54341e,
    eastColor: 0x3d2414,
  });
  kegCont.addChild(kegG);
  entityLayer.addChild(kegCont);

  const btCont = new Container();
  btCont.zIndex = Math.round(worldDepth(spec.barrelTable.x, spec.barrelTable.z) * 100);
  const btG = new Graphics();
  drawAxisBox(btG, {
    x0: spec.barrelTable.x - 0.36,
    x1: spec.barrelTable.x + 0.36,
    z0: spec.barrelTable.z - 0.36,
    z1: spec.barrelTable.z + 0.36,
    y0: 0,
    y1: 1.0,
    topColor: 0x825536,
    southColor: 0x593720,
    eastColor: 0x402616,
  });
  btCont.addChild(btG);
  entityLayer.addChild(btCont);

  // 5. Three Arcade Cabinets along West wall (`x = -9.3`)
  for (const cab of spec.cabinets) {
    const cabCont = new Container();
    cabCont.zIndex = Math.round(worldDepth(cab.x, cab.z) * 100);
    const cg = new Graphics();
    const accent = Number.parseInt(cab.accentHex.slice(1), 16) & 0xffffff;
    const pts = drawAxisBox(cg, {
      x0: cab.x - 0.42,
      x1: cab.x + 0.42,
      z0: cab.z - 0.42,
      z1: cab.z + 0.42,
      y0: 0,
      y1: 1.95,
      topColor: 0x1e2230,
      southColor: 0x151824,
      eastColor: 0x111420,
      strokeColor: accent,
      strokeAlpha: 0.7,
    });
    // Glowing CRT screen on +X face (facing East into the pub!)
    const s0 = proj(cab.x + 0.43, 1.08, cab.z - 0.28);
    const s1 = proj(cab.x + 0.43, 1.08, cab.z + 0.28);
    const s2 = proj(cab.x + 0.43, 1.62, cab.z + 0.28);
    const s3 = proj(cab.x + 0.43, 1.62, cab.z - 0.28);
    cg.poly([s0.x, s0.y, s1.x, s1.y, s2.x, s2.y, s3.x, s3.y]).fill({ color: accent, alpha: 0.72 });
    // Marquee topper glow
    const m0 = proj(cab.x + 0.43, 1.72, cab.z - 0.34);
    const m1 = proj(cab.x + 0.43, 1.72, cab.z + 0.34);
    const m2 = proj(cab.x + 0.43, 1.92, cab.z + 0.34);
    const m3 = proj(cab.x + 0.43, 1.92, cab.z - 0.34);
    cg.poly([m0.x, m0.y, m1.x, m1.y, m2.x, m2.y, m3.x, m3.y]).fill(accent);
    cabCont.addChild(cg);

    const cabLab = makePubText(cab.title.toUpperCase(), cab.accentHex, 8, true);
    const topP = proj(cab.x, 2.2, cab.z);
    cabLab.position.set(topP.x, topP.y);
    cabCont.addChild(cabLab);

    entityLayer.addChild(cabCont);
    occluders.push({
      id: `pub_cab_${cab.id}`,
      container: cabCont,
      depth: worldDepth(cab.x, cab.z),
      bounds: boundsFromPoints(pts, 4, 4),
      interactiveHint: {
        title: `${cab.title} Cabinet`,
        subtitle: cab.blurb,
        worldX: cab.x + 1.0,
        worldZ: cab.z,
      },
      currentAlpha: 1,
    });
  }

  // 6. Two West-Wall Crimson Booths (`z = 3.3, 5.7`)
  for (let i = 0; i < spec.booths.length; i++) {
    const zc = spec.booths[i]!;
    const bx = spec.boothX;
    const bCont = new Container();
    bCont.zIndex = Math.round(worldDepth(bx, zc) * 100);
    const bg = new Graphics();
    // North bench
    drawAxisBox(bg, {
      x0: bx - 0.65,
      x1: bx + 0.65,
      z0: zc - 1.0,
      z1: zc - 0.55,
      y0: 0,
      y1: 1.05,
      topColor: 0x7c1d20,
      southColor: 0x611417,
      eastColor: 0x450d0f,
    });
    // Table
    drawAxisBox(bg, {
      x0: bx - 0.52,
      x1: bx + 0.58,
      z0: zc - 0.38,
      z1: zc + 0.38,
      y0: 0.65,
      y1: 0.76,
      topColor: 0x8f6241,
      southColor: 0x5c3c26,
      eastColor: 0x452d1c,
    });
    // Glowing candle on booth table
    const cdl = proj(bx - 0.25, 0.85, zc);
    bg.rect(cdl.x - 1, cdl.y - 3, 3, 4).fill(0xffa840);
    // South bench
    drawAxisBox(bg, {
      x0: bx - 0.65,
      x1: bx + 0.65,
      z0: zc + 0.55,
      z1: zc + 1.0,
      y0: 0,
      y1: 1.05,
      topColor: 0x7c1d20,
      southColor: 0x611417,
      eastColor: 0x450d0f,
    });
    bCont.addChild(bg);
    entityLayer.addChild(bCont);
  }

  // 7. Two High-Top Tables (`(-5.9, -1.7)`, `(1.9, -1.9)`)
  for (const ht of spec.hightops) {
    const htCont = new Container();
    htCont.zIndex = Math.round(worldDepth(ht.x, ht.z) * 100);
    const g = new Graphics();
    const base = proj(ht.x, 0, ht.z);
    const top = proj(ht.x, 0.98, ht.z);
    g.ellipse(base.x, base.y, 7, 3.5).fill(0x2a2420);
    g.moveTo(base.x, base.y).lineTo(top.x, top.y).stroke({ color: 0x4d3626, width: 3 });
    g.ellipse(top.x, top.y, 12, 6)
      .fill(0x8c5f3e)
      .stroke({ color: 0x29180d, width: 1.5 });
    g.rect(top.x - 1, top.y - 4, 3, 4).fill(0xffa43b); // candle lantern
    htCont.addChild(g);
    entityLayer.addChild(htCont);
  }

  // 8. 9-Foot Pool Table (`(4.0, 1.8)`, green felt + 16 pixel balls!)
  const pt = spec.poolTable;
  const poolCont = new Container();
  poolCont.zIndex = Math.round(worldDepth(pt.x, pt.z) * 100);
  const poolG = new Graphics();
  const poolPts = drawAxisBox(poolG, {
    x0: pt.x - pt.width * 0.5,
    x1: pt.x + pt.width * 0.5,
    z0: pt.z - pt.depth * 0.5,
    z1: pt.z + pt.depth * 0.5,
    y0: 0.12,
    y1: pt.height,
    topColor: 0x5c311a,
    southColor: 0x452412,
    eastColor: 0x33190c,
  });
  // Green baize felt inset
  const f0 = proj(pt.x - 1.24, pt.height + 0.01, pt.z - 0.62);
  const f1 = proj(pt.x + 1.24, pt.height + 0.01, pt.z - 0.62);
  const f2 = proj(pt.x + 1.24, pt.height + 0.01, pt.z + 0.62);
  const f3 = proj(pt.x - 1.24, pt.height + 0.01, pt.z + 0.62);
  poolG.poly([f0.x, f0.y, f1.x, f1.y, f2.x, f2.y, f3.x, f3.y]).fill(0x136e3e);
  // Cue ball + racked balls
  const cueP = proj(pt.x - 0.68, pt.height + 0.04, pt.z);
  poolG.rect(cueP.x - 1, cueP.y - 1, 3, 3).fill(0xf5f5ee);
  const rackCols = [0xffcf24, 0x2654d9, 0xd92626, 0x1c1c20, 0x8033b8, 0xff7714];
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col <= row; col++) {
      const bx = pt.x + 0.35 + row * 0.14;
      const bz = pt.z + (col - row * 0.5) * 0.14;
      const bp = proj(bx, pt.height + 0.04, bz);
      poolG.rect(bp.x - 1, bp.y - 1, 3, 3).fill(rackCols[(row * 3 + col) % rackCols.length]!);
    }
  }
  poolCont.addChild(poolG);
  const poolLab = makePubText("POOL · 8-BALL", 0x9cf0bf, 9, true);
  const poolTop = proj(pt.x, pt.height + 0.6, pt.z);
  poolLab.position.set(poolTop.x, poolTop.y);
  poolCont.addChild(poolLab);
  entityLayer.addChild(poolCont);
  occluders.push({
    id: "pub_pool_table",
    container: poolCont,
    depth: worldDepth(pt.x, pt.z),
    bounds: boundsFromPoints(poolPts, 4, 4),
    interactiveHint: {
      title: "9-Foot Pool Table",
      subtitle: "Cross-client 8-Ball arrives in Phase 5",
      worldX: pt.x,
      worldZ: pt.z,
    },
    currentAlpha: 1,
  });

  // 9. Round Twenty-One Card Table (`(-3.6, 3.2)`, crimson felt + cards)
  const ct = spec.cardTable;
  const cardCont = new Container();
  cardCont.zIndex = Math.round(worldDepth(ct.x, ct.z) * 100);
  const cardG = new Graphics();
  const ctBase = proj(ct.x, 0, ct.z);
  const ctTop = proj(ct.x, ct.height, ct.z);
  cardG.ellipse(ctBase.x, ctBase.y, 12, 6).fill(0x281912);
  cardG.moveTo(ctBase.x, ctBase.y).lineTo(ctTop.x, ctTop.y).stroke({ color: 0x452616, width: 6 });
  cardG
    .ellipse(ctTop.x, ctTop.y, ct.radius * TILE_HALF_W * 1.12, ct.radius * TILE_HALF_H * 1.12)
    .fill(0x522a16)
    .stroke({ color: 0x1a0c06, width: 1.5 });
  cardG
    .ellipse(ctTop.x, ctTop.y - 1, ct.radius * TILE_HALF_W * 0.94, ct.radius * TILE_HALF_H * 0.94)
    .fill(0x6b141c);
  // Crisp miniature playing cards on the felt
  for (const [ox, oz] of [
    [-0.25, 0.18],
    [-0.12, 0.2],
    [0.2, 0.18],
    [0.32, 0.2],
  ] as const) {
    const cp = proj(ct.x + ox, ct.height + 0.02, ct.z + oz);
    cardG.rect(cp.x - 2, cp.y - 2, 4, 5).fill(0xf6f3ea).stroke({ color: 0x22222a, width: 0.7 });
  }
  cardCont.addChild(cardG);
  const cardLab = makePubText("TWENTY-ONE", 0xffb3be, 9, true);
  cardLab.position.set(ctTop.x, ctTop.y - 16);
  cardCont.addChild(cardLab);
  entityLayer.addChild(cardCont);

  // 10. Two Sofa Lounges flanking the entrance (`(-4.6, 6.3)` and `(4.9, 6.3)`)
  for (let i = 0; i < spec.lounges.length; i++) {
    const c = spec.lounges[i]!;
    for (const dz of [-1.1, 1.1]) {
      const sfCont = new Container();
      sfCont.zIndex = Math.round(worldDepth(c.x, c.z + dz) * 100);
      const sg = new Graphics();
      drawAxisBox(sg, {
        x0: c.x - 0.9,
        x1: c.x + 0.9,
        z0: c.z + dz - 0.4,
        z1: c.z + dz + 0.4,
        y0: 0,
        y1: 0.72,
        topColor: i === 0 ? 0x6b3a2e : 0x2d405e,
        southColor: i === 0 ? 0x522a20 : 0x203047,
        eastColor: i === 0 ? 0x3b1d16 : 0x162233,
      });
      sfCont.addChild(sg);
      entityLayer.addChild(sfCont);
    }
    // Low round coffee table in the middle of each lounge
    const ltCont = new Container();
    ltCont.zIndex = Math.round(worldDepth(c.x, c.z) * 100);
    const ltg = new Graphics();
    const ltTop = proj(c.x, 0.46, c.z);
    ltg.ellipse(ltTop.x, ltTop.y, 11, 5.5).fill(0x7d5134).stroke({ color: 0x26150c, width: 1 });
    ltg.rect(ltTop.x - 1, ltTop.y - 3, 2, 3).fill(0xffaa44);
    ltCont.addChild(ltg);
    entityLayer.addChild(ltCont);
  }

  // 11. KNEE-HIGH CUTAWAY EAST WALL (`x = +10.0`, height 0.45 m — ZERO BLIND SPOTS!)
  const eastCut = new Container();
  eastCut.zIndex = Math.round(worldDepth(PUB_HALF_W, 0) * 100);
  const eastG = new Graphics();
  drawAxisBox(eastG, {
    x0: PUB_HALF_W - 0.15,
    x1: PUB_HALF_W + 0.15,
    z0: PUB_BACK_Z,
    z1: PUB_FRONT_Z,
    y0: 0,
    y1: PUB_CUTAWAY_H,
    topColor: 0x875542,
    southColor: 0x5c3428,
    eastColor: 0x45261d,
  });
  // Cutaway floor-level dartboard badge on East trim (`z = -3.3`)
  const dartP = proj(PUB_HALF_W - 0.05, PUB_CUTAWAY_H + 0.25, -3.3);
  eastG.circle(dartP.x, dartP.y, 5).fill(0x16161c).stroke({ color: 0xe63b3b, width: 1.5 });
  eastG.circle(dartP.x, dartP.y, 2).fill(0x28b85a);
  eastCut.addChild(eastG);
  entityLayer.addChild(eastCut);

  // 12. Cutaway Desk-Mounted TELEGRAM BRIDGE TV (`(9.79, -4.9)` on East wall cutaway!)
  const tvCont = new Container();
  tvCont.zIndex = Math.round(worldDepth(spec.telegramTv.x, spec.telegramTv.z) * 100) + 40;
  const tvPedG = new Graphics();
  const tvBasePts = drawAxisBox(tvPedG, {
    x0: spec.telegramTv.x - 0.32,
    x1: spec.telegramTv.x + 0.18,
    z0: spec.telegramTv.z - 1.35,
    z1: spec.telegramTv.z + 1.35,
    y0: 0,
    y1: 0.92,
    topColor: 0x1e2536,
    southColor: 0x131722,
    eastColor: 0x0d1018,
    strokeColor: 0x7cc7ff,
    strokeAlpha: 0.65,
  });
  tvCont.addChild(tvPedG);

  // Screen surface mounted cleanly facing the room above the cutaway pedestal
  const tvScreenG = new Graphics();
  tvCont.addChild(tvScreenG);

  const tvTopP = proj(spec.telegramTv.x + 0.35, 2.05, spec.telegramTv.z);
  const tvStatusLabel = makePubText("TELEGRAM TV · STANDBY", 0xffcb6b, 9, true);
  tvStatusLabel.position.set(tvTopP.x + 12, tvTopP.y - 12);
  tvCont.addChild(tvStatusLabel);

  const tvPreviewLabel = makePubText("Click or [E] to view", 0x9cb2cc, 8, false);
  tvPreviewLabel.position.set(tvTopP.x + 12, tvTopP.y);
  tvCont.addChild(tvPreviewLabel);

  entityLayer.addChild(tvCont);
  const tvBox = boundsFromPoints(
    [...tvBasePts, { x: tvTopP.x - 42, y: tvTopP.y - 36 }, { x: tvTopP.x + 42, y: tvTopP.y + 8 }],
    6,
    6,
  );

  // 13. KNEE-HIGH CUTAWAY SOUTH FACADE (`z = +8.0`, open doorway `x ∈ [-1.1, +1.1]`)
  // Split into left wing (`[-10, -1.1]`) and right wing (`[1.1, 10]`) so walking
  // through the doorway depth-sorts cleanly with zero wall occlusion!
  const leftFacade = new Container();
  leftFacade.zIndex = Math.round(worldDepth(-5.55, PUB_FRONT_Z) * 100);
  const lfG = new Graphics();
  drawAxisBox(lfG, {
    x0: -PUB_HALF_W,
    x1: -PUB_DOOR_HALF_W,
    z0: PUB_FRONT_Z - 0.2,
    z1: PUB_FRONT_Z + 0.2,
    y0: 0,
    y1: PUB_CUTAWAY_H,
    topColor: 0x8f5944,
    southColor: 0x6b3d2d,
    eastColor: 0x4d2a1f,
  });
  // Door jamb pillar (left)
  drawAxisBox(lfG, {
    x0: -PUB_DOOR_HALF_W - 0.35,
    x1: -PUB_DOOR_HALF_W,
    z0: PUB_FRONT_Z - 0.24,
    z1: PUB_FRONT_Z + 0.24,
    y0: 0,
    y1: 1.25,
    topColor: 0x996b45,
    southColor: 0x6b472d,
    eastColor: 0x4a301d,
  });
  // Left sunflower planter on sidewalk (`(-4.2, 8.75)`)
  drawAxisBox(lfG, {
    x0: -5.5,
    x1: -2.9,
    z0: PUB_FRONT_Z + 0.5,
    z1: PUB_FRONT_Z + 1.0,
    y0: 0,
    y1: 0.45,
    topColor: 0x59361e,
    southColor: 0x452614,
    eastColor: 0x331b0d,
  });
  for (let i = 0; i < 4; i++) {
    const sx = -5.1 + i * 0.6;
    const stem0 = proj(sx, 0.45, PUB_FRONT_Z + 0.75);
    const stem1 = proj(sx, 1.25 + (i % 2) * 0.16, PUB_FRONT_Z + 0.75);
    lfG.moveTo(stem0.x, stem0.y).lineTo(stem1.x, stem1.y).stroke({ color: 0x3a7d28, width: 2 });
    drawSunflower(lfG, stem1.x, stem1.y, 4);
  }
  leftFacade.addChild(lfG);
  entityLayer.addChild(leftFacade);

  const rightFacade = new Container();
  rightFacade.zIndex = Math.round(worldDepth(5.55, PUB_FRONT_Z) * 100);
  const rfG = new Graphics();
  drawAxisBox(rfG, {
    x0: PUB_DOOR_HALF_W,
    x1: PUB_HALF_W,
    z0: PUB_FRONT_Z - 0.2,
    z1: PUB_FRONT_Z + 0.2,
    y0: 0,
    y1: PUB_CUTAWAY_H,
    topColor: 0x8f5944,
    southColor: 0x6b3d2d,
    eastColor: 0x4d2a1f,
  });
  // Door jamb pillar (right)
  drawAxisBox(rfG, {
    x0: PUB_DOOR_HALF_W,
    x1: PUB_DOOR_HALF_W + 0.35,
    z0: PUB_FRONT_Z - 0.24,
    z1: PUB_FRONT_Z + 0.24,
    y0: 0,
    y1: 1.25,
    topColor: 0x996b45,
    southColor: 0x6b472d,
    eastColor: 0x4a301d,
  });
  // Right sunflower planter (`(+4.2, 8.75)`)
  drawAxisBox(rfG, {
    x0: 2.9,
    x1: 5.5,
    z0: PUB_FRONT_Z + 0.5,
    z1: PUB_FRONT_Z + 1.0,
    y0: 0,
    y1: 0.45,
    topColor: 0x59361e,
    southColor: 0x452614,
    eastColor: 0x331b0d,
  });
  for (let i = 0; i < 4; i++) {
    const sx = 3.3 + i * 0.6;
    const stem0 = proj(sx, 0.45, PUB_FRONT_Z + 0.75);
    const stem1 = proj(sx, 1.25 + (i % 2) * 0.16, PUB_FRONT_Z + 0.75);
    rfG.moveTo(stem0.x, stem0.y).lineTo(stem1.x, stem1.y).stroke({ color: 0x3a7d28, width: 2 });
    drawSunflower(rfG, stem1.x, stem1.y, 4);
  }
  rightFacade.addChild(rfG);

  // Red neon "OPEN" sign tucked cleanly above the right planter (never blocking interior!)
  const openPos = proj(4.2, 1.75, PUB_FRONT_Z + 0.25);
  const openBadge = makePubText("OPEN", 0xff4238, 10, true);
  openBadge.position.set(openPos.x, openPos.y);
  rightFacade.addChild(openBadge);
  entityLayer.addChild(rightFacade);

  // Subtle doorway welcome sign mounted low along curb / threshold (`z = 8.4`)
  const signCont = new Container();
  signCont.zIndex = Math.round(worldDepth(0, PUB_FRONT_Z + 0.4) * 100) + 10;
  const pubSign = makePubText("☀ SUNNY'S PUB ☀", 0xffcf4d, 12, true);
  const signP = proj(0, 1.6, PUB_FRONT_Z + 0.25);
  pubSign.position.set(signP.x, signP.y);
  signCont.addChild(pubSign);
  entityLayer.addChild(signCont);

  // 14. Street side curb strips (low 0.22 m borders so street looks framed)
  const curbCont = new Container();
  curbCont.zIndex = Math.round(worldDepth(-PUB_STREET_HALF_W, PUB_STREET_BACK_Z) * 100) - 20;
  const curbG = new Graphics();
  drawAxisBox(curbG, {
    x0: -PUB_STREET_HALF_W - 0.2,
    x1: -PUB_STREET_HALF_W,
    z0: PUB_FRONT_Z,
    z1: PUB_STREET_BACK_Z,
    y0: 0,
    y1: 0.24,
    topColor: 0x303442,
    southColor: 0x20232e,
    eastColor: 0x1a1d26,
  });
  drawAxisBox(curbG, {
    x0: PUB_STREET_HALF_W,
    x1: PUB_STREET_HALF_W + 0.2,
    z0: PUB_FRONT_Z,
    z1: PUB_STREET_BACK_Z,
    y0: 0,
    y1: 0.24,
    topColor: 0x303442,
    southColor: 0x20232e,
    eastColor: 0x1a1d26,
  });
  curbCont.addChild(curbG);
  entityLayer.addChild(curbCont);

  updaters.push((_dt, t) => {
    openBadge.alpha = 0.78 + 0.22 * Math.sin(t * 3.8);
  });

  return { barBox, tvBox, tvScreenG, tvStatusLabel, tvPreviewLabel };
}

// --- Animated PubLife NPCs (Sunny + 7 Coexistence Regulars) ------------------

interface LivePubNpc {
  readonly spec: PubNpcSpec;
  readonly container: Container;
  readonly shadow: Graphics;
  readonly sprite: Sprite;
  readonly nameTag: Text | null;
  x: number;
  y: number;
  z: number;
  yaw: number;
  stopIdx: number;
  pauseT: number;
  animClock: number;
}

function buildPubNpcs(
  spec: SunnyPubSpec,
  entityLayer: Container,
  overheadLayer: Container,
  spriteFactory: AvatarSpriteFactory,
): {
  readonly updateNpcs: (
    dt: number,
    elapsed: number,
    playerXZ: { readonly x: number; readonly z: number },
  ) => void;
  readonly triggerSunnySay: (text: string, seconds?: number) => void;
} {
  const npcs: LivePubNpc[] = [];
  const xrayTint: readonly [number, number, number] = [255, 212, 128];

  for (const n of spec.npcs) {
    const cont = new Container();
    const shadow = new Graphics();
    shadow.ellipse(0, 1, 11, 5).fill({ color: 0x080506, alpha: 0.45 });
    cont.addChild(shadow);

    const spr = new Sprite();
    spr.anchor.set(AVATAR_ANCHOR_X, AVATAR_ANCHOR_Y);
    spr.scale.set(n.id === "sunny" ? ART_PIXEL_SCALE * 1.06 : ART_PIXEL_SCALE);
    spr.roundPixels = true;
    cont.addChild(spr);

    let nameTag: Text | null = null;
    if (n.name !== "") {
      nameTag = makePubText(n.name.toUpperCase(), 0xffd27a, 10, true);
      nameTag.position.set(0, -60);
      cont.addChild(nameTag);
    }

    entityLayer.addChild(cont);
    npcs.push({
      spec: n,
      container: cont,
      shadow,
      sprite: spr,
      nameTag,
      x: n.x,
      y: n.y,
      z: n.z,
      yaw: n.wireYaw,
      stopIdx: n.id === "sunny" ? 1 : 0,
      pauseT: n.id === "sunny" ? 4.0 : 3.0,
      animClock: 0,
    });
  }

  // Sunny's warm floating diegetic tavern speech bubble (drawn cleanly on overheadLayer)
  const sunnyBubble = new Container();
  const bubbleBg = new Graphics();
  const bubbleText = new Text({
    text: "",
    style: new TextStyle({
      fontFamily: "Inter, system-ui, -apple-system, sans-serif",
      fontSize: 11,
      fontWeight: "600",
      fill: 0xfff3d4,
      wordWrap: true,
      wordWrapWidth: 210,
      align: "center",
    }),
  });
  bubbleText.anchor.set(0.5, 1);
  bubbleText.roundPixels = true;
  sunnyBubble.addChild(bubbleBg);
  sunnyBubble.addChild(bubbleText);
  sunnyBubble.visible = false;
  overheadLayer.addChild(sunnyBubble);

  let bubbleTimer = 0;
  let greeted = false;
  let idleBarkT = 24.0;
  let idleBarkIdx = 0;

  const setSunnyBubble = (msg: string, seconds: number = 6.5): void => {
    bubbleText.text = msg;
    const padX = 10;
    const padY = 6;
    const w = Math.max(40, Math.round(bubbleText.width) + padX * 2);
    const h = Math.max(20, Math.round(bubbleText.height) + padY * 2);
    bubbleText.position.set(0, -padY - 5);
    bubbleBg.clear();
    bubbleBg
      .roundRect(-w * 0.5, -h - 5, w, h, 5)
      .fill({ color: 0x160f0d, alpha: 0.9 })
      .stroke({ color: 0xffc857, width: 1.5, alpha: 0.85 });
    bubbleBg.poly([-5, -5, 5, -5, 0, 1]).fill({ color: 0x160f0d, alpha: 0.9 });
    sunnyBubble.visible = true;
    sunnyBubble.alpha = 1;
    bubbleTimer = seconds;
  };

  const updateNpcs = (
    dt: number,
    elapsed: number,
    playerXZ: { readonly x: number; readonly z: number },
  ): void => {
    const insideRoom = playerXZ.z < PUB_FRONT_Z - 0.2;
    const playerAtBar = isInPubBarZone(playerXZ.x, playerXZ.z);

    if (insideRoom && !greeted) {
      greeted = true;
      setSunnyBubble(SUNNY_IDLE_BARKS[0]!, 7.5);
    } else if (insideRoom) {
      idleBarkT -= dt;
      if (idleBarkT <= 0 && bubbleTimer <= 0) {
        idleBarkIdx = (idleBarkIdx + 1) % SUNNY_IDLE_BARKS.length;
        setSunnyBubble(SUNNY_IDLE_BARKS[idleBarkIdx]!, 7.0);
        idleBarkT = 32.0;
      }
    }

    if (bubbleTimer > 0) {
      bubbleTimer -= dt;
      sunnyBubble.alpha = bubbleTimer < 0.8 ? clamp(bubbleTimer / 0.8, 0, 1) : 1;
      if (bubbleTimer <= 0) {
        sunnyBubble.visible = false;
      }
    }

    for (const npc of npcs) {
      let pose: AvatarPose = npc.spec.seated ? "crouch" : "idle";

      if (npc.spec.id === "sunny") {
        // Sunny attends the player when at the bar, otherwise works the bar stops
        let targetX = npc.x;
        let targetZ = npc.z;
        if (playerAtBar) {
          targetX = clamp(playerXZ.x, PUB_COUNTER_X0 + 0.6, PUB_COUNTER_X1 - 0.6);
          targetZ = -6.25;
        } else if (npc.spec.waypoints && npc.spec.waypoints.length > 0) {
          const wp = npc.spec.waypoints[npc.stopIdx]!;
          targetX = wp.x;
          targetZ = wp.z;
        }

        const dx = targetX - npc.x;
        const dz = targetZ - npc.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 0.08) {
          const speed = Math.min(1.5, dist * 3.0);
          npc.x += (dx / dist) * speed * dt;
          npc.z += (dz / dist) * speed * dt;
          npc.yaw = Math.atan2(dx, dz);
          pose = "walk";
          npc.animClock += dt * 5.2;
        } else if (playerAtBar) {
          npc.yaw = Math.atan2(playerXZ.x - npc.x, playerXZ.z - npc.z);
          npc.animClock += dt * 1.8;
        } else {
          npc.yaw = npc.stopIdx === 3 ? Math.PI : 0;
          npc.pauseT -= dt;
          if (npc.pauseT <= 0 && npc.spec.waypoints) {
            npc.stopIdx = (npc.stopIdx + 1) % npc.spec.waypoints.length;
            npc.pauseT = 4.2 + (npc.stopIdx % 3) * 1.4;
          }
          npc.animClock += dt * 1.5;
        }

        const sunnyPt = proj(npc.x, npc.y, npc.z);
        sunnyBubble.position.set(sunnyPt.x, sunnyPt.y - 84);
      } else if (npc.spec.waypoints && npc.spec.waypoints.length > 0) {
        // Pacing dog patron loop
        if (npc.pauseT > 0) {
          npc.pauseT -= dt;
          npc.animClock += dt * 1.4;
        } else {
          const wp = npc.spec.waypoints[npc.stopIdx]!;
          const dx = wp.x - npc.x;
          const dz = wp.z - npc.z;
          const dist = Math.hypot(dx, dz);
          if (dist < 0.2) {
            npc.stopIdx = (npc.stopIdx + 1) % npc.spec.waypoints.length;
            npc.pauseT = 4.0 + (npc.stopIdx % 2) * 2.5;
          } else {
            npc.x += (dx / dist) * 1.1 * dt;
            npc.z += (dz / dist) * 1.1 * dt;
            npc.yaw = Math.atan2(dx, dz);
            pose = "walk";
            npc.animClock += dt * 4.8;
          }
        }
      } else {
        npc.animClock = elapsed * 1.2 + npc.spec.outfitSeed;
      }

      const pair = spriteFactory.getTextures(
        {
          body: npc.spec.body,
          outfit: npc.spec.outfit,
          outfitSeed: npc.spec.outfitSeed,
          head: npc.spec.head,
          accessories: [],
        },
        wireYawToIsoFacing(npc.yaw),
        pose,
        Math.floor(npc.animClock),
        xrayTint,
      );
      npc.sprite.texture = pair.sprite;

      const pt = proj(npc.x, npc.y, npc.z);
      npc.container.position.set(pt.x, pt.y);
      npc.container.zIndex = Math.round(worldDepth(npc.x, npc.z) * 100);
    }
  };

  return { updateNpcs, triggerSunnySay: setSunnyBubble };
}

// --- Public Entry Point: Build Complete Sunny's Pub Interior -----------------

export function buildSunnyPubInterior(
  spec: SunnyPubSpec,
  terrainLayer: Container,
  entityLayer: Container,
  overheadLayer: Container,
  spriteFactory: AvatarSpriteFactory,
): BuiltInterior {
  const occluders: OccluderItem[] = [];
  const ownedTextures: Texture[] = [];
  const updaters: Array<(dt: number, t: number) => void> = [];

  buildPubFloor(spec, terrainLayer);
  buildBackWalls(spec, entityLayer, updaters);
  const { barBox, tvBox, tvScreenG, tvStatusLabel, tvPreviewLabel } = buildPubFixtures(
    spec,
    entityLayer,
    occluders,
    updaters,
  );
  const { updateNpcs, triggerSunnySay } = buildPubNpcs(
    spec,
    entityLayer,
    overheadLayer,
    spriteFactory,
  );

  // Subtle Dysnomia cyan/violet overhead fairy-light & chandelier glint (non-blocking!)
  const ambientG = new Graphics();
  const chanP = proj(-1.0, 4.1, -2.7);
  ambientG.ellipse(chanP.x, chanP.y, 18, 9).stroke({ color: 0xc99c4a, width: 1.5, alpha: 0.4 });
  for (let i = 0; i < 6; i++) {
    const a = (TAU * i) / 6;
    const cx = Math.round(chanP.x + Math.cos(a) * 14);
    const cy = Math.round(chanP.y + Math.sin(a) * 7);
    ambientG.rect(cx - 1, cy, 2, 7).fill({ color: i % 2 === 0 ? 0x45e0ff : 0xb366ff, alpha: 0.55 });
  }
  overheadLayer.addChild(ambientG);

  const drawTvFace = (available: boolean, latestLine: TgLine | null, speaker?: string): void => {
    const tv = spec.telegramTv;
    const p0 = proj(tv.x - 0.12, 0.96, tv.z - 1.2);
    const p1 = proj(tv.x - 0.12, 0.96, tv.z + 1.2);
    const p2 = proj(tv.x - 0.12, 1.82, tv.z + 1.2);
    const p3 = proj(tv.x - 0.12, 1.82, tv.z - 1.2);

    tvScreenG.clear();
    tvScreenG
      .poly([p0.x, p0.y, p1.x, p1.y, p2.x, p2.y, p3.x, p3.y])
      .fill(available ? 0x0b1628 : 0x100c0f)
      .stroke({ color: available ? 0x7cc7ff : 0x705845, width: 2, alpha: 0.95 });

    if (available) {
      tvStatusLabel.text = "SUNNY'S PUB · TELEGRAM LIVE";
      tvStatusLabel.style.fill = 0x7cc7ff;
      if (latestLine) {
        const who = speaker ?? NetTg.speaker(latestLine);
        tvPreviewLabel.text = `${who}: ${NetTg.clip(latestLine.text, 28)}`;
        tvPreviewLabel.style.fill = 0xe8f4ff;
      } else {
        tvPreviewLabel.text = "Connected · listening for lines";
        tvPreviewLabel.style.fill = 0x9cb2cc;
      }
    } else {
      tvStatusLabel.text = "TELEGRAM TV · —";
      tvStatusLabel.style.fill = 0xd9a86c;
      tvPreviewLabel.text = "Bridge offline on server";
      tvPreviewLabel.style.fill = 0x8f9ab0;
    }
  };

  drawTvFace(false, null);

  return {
    occluders,
    ownedTextures,
    update: (dt, elapsed, playerXZ) => {
      for (const fn of updaters) {
        fn(dt, elapsed);
      }
      updateNpcs(dt, elapsed, playerXZ);
    },
    setTelegramState: drawTvFace,
    triggerSunnySay,
    hitTestInteractive: (sx, sy) => {
      if (sx >= tvBox.minX && sx <= tvBox.maxX && sy >= tvBox.minY && sy <= tvBox.maxY) {
        return "telegram_tv";
      }
      if (sx >= barBox.minX && sx <= barBox.maxX && sy >= barBox.minY && sy <= barBox.maxY) {
        return "bar_menu";
      }
      return null;
    },
  };
}
