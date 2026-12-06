/**
 * PixiJS v8 Isometric Pixel-Art Interior Renderers for:
 *  - **QING Hall** (`<qing>/hall`)
 *  - **Rave Arcade** (`<qing>/arcade`)
 *  - **The Void** (`0x965b…ff08/void`, global)
 *
 * Enforces Standing Rendering Laws (AGENTS.md §3.10–11):
 *  - Crisp nearest-neighbor pixels (`scaleMode = "nearest"`, `roundPixels = true`).
 *  - ZERO BLIND SPOTS:
 *      • South (`+Z`) and East (`+X`) walls render strictly as knee-high `0.45 m`
 *        cutaways in QING Hall & Rave Arcade.
 *      • East-wall arcade cabinets render at cutaway desk height (`0.68 m`).
 *      • Tall central landmarks (The Void's 6 m Monolith) participate in automatic
 *        proximity occlusion fade (`alpha -> 0.28`) + top-layer X-ray silhouettes.
 */

import {
  CanvasSource,
  Container,
  Graphics,
  Sprite,
  Text,
  TextStyle,
  Texture,
} from "pixi.js";
import type { DeepFieldParams } from "@/world/deepField";
import { TAU } from "@/world/deepField";
import { clamp } from "@/world/heightfield";
import type {
  QingHallSpec,
  RaveArcadeSpec,
  VoidPlaceSpec,
} from "@/world/interiors";
import {
  extractEchoSpeakers,
  formatBlockAge,
  type ChainChatLine,
  type RoomFeedState,
} from "@/world/roomFeed";
import { formatDecimalGroup } from "@/world/registry";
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
import { bakeJuliaCanvas } from "./terrainBaker";
import type { OccluderItem, ScreenBox } from "./buildings";
import type { BuiltInterior, InteriorClickTarget } from "./interiorRenderer";

interface Pt2 {
  readonly x: number;
  readonly y: number;
}

function proj(x: number, y: number, z: number): Pt2 {
  const p = worldToScreen(x, y, z, 0);
  return { x: Math.round(p.sx), y: Math.round(p.sy) };
}

function boundsFromPoints(pts: readonly Pt2[], padX = 6, padY = 6): ScreenBox {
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

function hitBox(box: ScreenBox, sx: number, sy: number): boolean {
  return sx >= box.minX && sx <= box.maxX && sy >= box.minY && sy <= box.maxY;
}

function hexToUint(hex: string, fallback: number = 0x8cd8ff): number {
  const clean = hex.trim().replace(/^#/, "");
  const n = Number.parseInt(clean, 16);
  return Number.isFinite(n) ? n & 0xffffff : fallback;
}

function mixUint(a: number, b: number, t: number): number {
  const u = clamp(t, 0, 1);
  const ar = (a >>> 16) & 255;
  const ag = (a >>> 8) & 255;
  const ab = a & 255;
  const br = (b >>> 16) & 255;
  const bg = (b >>> 8) & 255;
  const bb = b & 255;
  const r = Math.round(ar + (br - ar) * u);
  const g = Math.round(ag + (bg - ag) * u);
  const bl = Math.round(ab + (bb - ab) * u);
  return (r << 16) | (g << 8) | bl;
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
    readonly southColor: number;
    readonly eastColor: number;
    readonly strokeColor?: number;
    readonly strokeAlpha?: number;
  },
): Pt2[] {
  const { x0, x1, z0, z1, y0, y1 } = opts;
  const strokeCol = opts.strokeColor ?? 0x070a12;
  const strokeAlpha = opts.strokeAlpha ?? 0.85;

  const bNW = proj(x0, y0, z0);
  const bNE = proj(x1, y0, z0);
  const bSE = proj(x1, y0, z1);
  const bSW = proj(x0, y0, z1);

  const tNW = proj(x0, y1, z0);
  const tNE = proj(x1, y1, z0);
  const tSE = proj(x1, y1, z1);
  const tSW = proj(x0, y1, z1);

  g.poly([bSW.x, bSW.y, bSE.x, bSE.y, tSE.x, tSE.y, tSW.x, tSW.y])
    .fill(opts.southColor)
    .stroke({ color: strokeCol, width: 1.2, alpha: strokeAlpha });

  g.poly([bSE.x, bSE.y, bNE.x, bNE.y, tNE.x, tNE.y, tSE.x, tSE.y])
    .fill(opts.eastColor)
    .stroke({ color: strokeCol, width: 1.2, alpha: strokeAlpha });

  g.poly([tNW.x, tNW.y, tNE.x, tNE.y, tSE.x, tSE.y, tSW.x, tSW.y])
    .fill(opts.topColor)
    .stroke({ color: strokeCol, width: 1.2, alpha: strokeAlpha });

  return [bNW, bNE, bSE, bSW, tNW, tNE, tSE, tSW];
}

function makePlaceText(
  text: string,
  color: number | string,
  fontSize: number = 10,
  bold: boolean = true,
  align: "left" | "center" = "center",
): Text {
  const t = new Text({
    text,
    style: new TextStyle({
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
      fontSize,
      fontWeight: bold ? "700" : "500",
      fill: color,
      stroke: { color: 0x060810, width: 3 },
      letterSpacing: 0.4,
      align,
    }),
  });
  t.anchor.set(align === "center" ? 0.5 : 0, 1);
  t.roundPixels = true;
  return t;
}

/**
 * Projects a square pixel-art Julia canvas directly onto an exact 2:1 isometric
 * floor diamond canvas so the QING Hall floor inlay stays razor-sharp nearest-neighbor.
 */
function bakeIsoJuliaDiamond(params: DeepFieldParams, sizeM: number): {
  readonly canvas: HTMLCanvasElement;
  readonly width: number;
  readonly height: number;
} {
  const srcSize = 96;
  const src = bakeJuliaCanvas(params, { size: srcSize, circularMask: false });
  const srcCtx = src.getContext("2d");

  const halfW = Math.round(sizeM * TILE_HALF_W);
  const halfH = Math.round(sizeM * TILE_HALF_H);
  const width = halfW * 2 + 4;
  const height = halfH * 2 + 4;
  const cx = width * 0.5;
  const cy = height * 0.5;

  const dst = document.createElement("canvas");
  dst.width = width;
  dst.height = height;
  const dstCtx = dst.getContext("2d");
  if (!srcCtx || !dstCtx) {
    return { canvas: dst, width, height };
  }

  const srcData = srcCtx.getImageData(0, 0, srcSize, srcSize).data;
  const dstImg = dstCtx.createImageData(width, height);
  const dstData = dstImg.data;
  const accent = params.color;
  const rimR = Math.min(255, Math.round(accent[0] * 210 + 45));
  const rimG = Math.min(255, Math.round(accent[1] * 210 + 45));
  const rimB = Math.min(255, Math.round(accent[2] * 210 + 45));

  for (let py = 0; py < height; py++) {
    const dy = (py - cy) / halfH; // (x + z) / sizeM in [-1, 1]
    for (let px = 0; px < width; px++) {
      const dx = (px - cx) / halfW; // (x - z) / sizeM in [-1, 1]
      const u = (dx + dy) * 0.5; // x / sizeM in [-0.5, 0.5]
      const v = (dy - dx) * 0.5; // z / sizeM in [-0.5, 0.5]
      if (Math.abs(u) > 0.5 || Math.abs(v) > 0.5) continue;

      const idx = (py * width + px) * 4;
      const edgeDist = 0.5 - Math.max(Math.abs(u), Math.abs(v));
      if (edgeDist < 0.025) {
        dstData[idx] = rimR;
        dstData[idx + 1] = rimG;
        dstData[idx + 2] = rimB;
        dstData[idx + 3] = 240;
        continue;
      }

      const sx = clamp(Math.floor((u + 0.5) * srcSize), 0, srcSize - 1);
      const sy = clamp(Math.floor((v + 0.5) * srcSize), 0, srcSize - 1);
      const sIdx = (sy * srcSize + sx) * 4;
      dstData[idx] = srcData[sIdx]!;
      dstData[idx + 1] = srcData[sIdx + 1]!;
      dstData[idx + 2] = srcData[sIdx + 2]!;
      dstData[idx + 3] = 244;
    }
  }

  dstCtx.putImageData(dstImg, 0, 0);
  return { canvas: dst, width, height };
}

function clipText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

// =============================================================================
// 1. QING HALL RENDERER (`<qing>/hall`)
// =============================================================================

export function buildQingHallInterior(
  spec: QingHallSpec,
  params: DeepFieldParams,
  terrainLayer: Container,
  entityLayer: Container,
  overheadLayer: Container,
  spriteFactory: AvatarSpriteFactory,
): BuiltInterior {
  const occluders: OccluderItem[] = [];
  const ownedTextures: Texture[] = [];
  const primary = hexToUint(spec.primaryHex, 0x8cd8ff);
  const secondary = hexToUint(spec.secondaryHex, 0xffb974);
  const H = spec.bounds.half; // 10.0
  const wallH = spec.bounds.wallHeight; // 5.0
  const cutH = spec.bounds.cutawayHeight; // 0.45

  // 1. Sci-Fi Metallic Floor (`[-10, 10] × [-10, 10]`)
  const floorG = new Graphics();
  const fNW = proj(-H, 0, -H);
  const fNE = proj(H, 0, -H);
  const fSE = proj(H, 0, H);
  const fSW = proj(-H, 0, H);
  floorG
    .poly([fNW.x, fNW.y, fNE.x, fNE.y, fSE.x, fSE.y, fSW.x, fSW.y])
    .fill(0x161d2b)
    .stroke({ color: mixUint(0x28344c, primary, 0.3), width: 2 });

  // Inner dark plates (`[-6, 6] × [-6, 6]`, matching `qing_hall.gd:111`)
  const iNW = proj(-6, 0, -6);
  const iNE = proj(6, 0, -6);
  const iSE = proj(6, 0, 6);
  const iSW = proj(-6, 0, 6);
  floorG
    .poly([iNW.x, iNW.y, iNE.x, iNE.y, iSE.x, iSE.y, iSW.x, iSW.y])
    .fill(0x0f1420)
    .stroke({ color: primary, width: 1.5, alpha: 0.45 });

  // 4 m Astra modular floor seams (`-6, -2, +2, +6`)
  for (const gCoord of [-6, -2, 2, 6]) {
    const a1 = proj(gCoord, 0, -H);
    const b1 = proj(gCoord, 0, H);
    floorG.moveTo(a1.x, a1.y).lineTo(b1.x, b1.y).stroke({ color: 0x263147, width: 1, alpha: 0.65 });
    const a2 = proj(-H, 0, gCoord);
    const b2 = proj(H, 0, gCoord);
    floorG.moveTo(a2.x, a2.y).lineTo(b2.x, b2.y).stroke({ color: 0x263147, width: 1, alpha: 0.65 });
  }

  // Subtle floor light wash from the North LogEvent board & doorway
  const boardWash = proj(0, 0.02, -7.2);
  floorG.ellipse(boardWash.x, boardWash.y, 130, 48).fill({ color: primary, alpha: 0.1 });

  // Glowing cyan exit threshold (`x ∈ [-1.8, 1.8], z = +9.85`)
  const exL = proj(-1.8, 0.02, H - 0.15);
  const exR = proj(1.8, 0.02, H - 0.15);
  floorG.moveTo(exL.x, exL.y).lineTo(exR.x, exR.y).stroke({ color: 0x8cd8ff, width: 4, alpha: 0.92 });
  const exGlow = proj(0, 0.02, H - 0.65);
  floorG.ellipse(exGlow.x, exGlow.y, 44, 20).fill({ color: 0x8cd8ff, alpha: 0.16 });
  terrainLayer.addChild(floorG);

  // 2. Glowing Pixel Julia Set Floor Inlay (`7.6 × 7.6 m` centered at `(0, 0)`)
  const isoJulia = bakeIsoJuliaDiamond(params, spec.emblem.size);
  const juliaTex = new Texture({
    source: new CanvasSource({
      resource: isoJulia.canvas,
      scaleMode: "nearest",
    }),
  });
  ownedTextures.push(juliaTex);
  const juliaSprite = new Sprite(juliaTex);
  juliaSprite.anchor.set(0.5, 0.5);
  const centerPt = proj(0, 0.02, 0);
  juliaSprite.position.set(centerPt.x, centerPt.y);
  juliaSprite.roundPixels = true;
  terrainLayer.addChild(juliaSprite);

  const exitLab = makePlaceText(`EXIT · ${spec.territoryName.toUpperCase()}`, 0x9ce2ff, 9, true);
  const exLabP = proj(0, 0.05, H + 1.15);
  exitLab.position.set(exLabP.x, exLabP.y);
  terrainLayer.addChild(exitLab);

  // 3. Full-Height Back Walls (North `z = -10` & West `x = -10`, `h = 5.0 m`)
  const backCont = new Container();
  backCont.zIndex = Math.round(worldDepth(-H, -H) * 100) - 500;
  const backG = new Graphics();

  // North back wall
  const nBL = proj(-H, 0, -H);
  const nBR = proj(H, 0, -H);
  const nTR = proj(H, wallH, -H);
  const nTL = proj(-H, wallH, -H);
  backG
    .poly([nBL.x, nBL.y, nBR.x, nBR.y, nTR.x, nTR.y, nTL.x, nTL.y])
    .fill(mixUint(0x161d2e, primary, 0.09))
    .stroke({ color: 0x090c14, width: 2 });

  // West back wall
  const wBN = proj(-H, 0, -H);
  const wBS = proj(-H, 0, H);
  const wTS = proj(-H, wallH, H);
  const wTN = proj(-H, wallH, -H);
  backG
    .poly([wBN.x, wBN.y, wBS.x, wBS.y, wTS.x, wTS.y, wTN.x, wTN.y])
    .fill(mixUint(0x121826, primary, 0.07))
    .stroke({ color: 0x090c14, width: 2 });

  // Architectural Astra wall ribs & glowing horizontal light strips
  for (const x of [-6, -2, 2, 6]) {
    const a = proj(x, 0, -H);
    const b = proj(x, wallH, -H);
    backG.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ color: 0x26334d, width: 1.5, alpha: 0.7 });
  }
  for (const z of [-6, -2, 2, 6]) {
    const a = proj(-H, 0, z);
    const b = proj(-H, wallH, z);
    backG.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ color: 0x222e45, width: 1.5, alpha: 0.7 });
  }
  // Upper territory-colored LED cornice trim
  const nLed0 = proj(-H, wallH - 0.25, -H);
  const nLed1 = proj(H, wallH - 0.25, -H);
  backG.moveTo(nLed0.x, nLed0.y).lineTo(nLed1.x, nLed1.y).stroke({ color: primary, width: 2.5, alpha: 0.85 });
  const wLed0 = proj(-H, wallH - 0.25, -H);
  const wLed1 = proj(-H, wallH - 0.25, H);
  backG.moveTo(wLed0.x, wLed0.y).lineTo(wLed1.x, wLed1.y).stroke({ color: secondary, width: 2.5, alpha: 0.75 });

  // Glowing West deep-space observation window (`z ∈ [-2, 2], y ∈ [1.3, 3.6]`)
  const win0 = proj(-H + 0.08, 1.3, -2.0);
  const win1 = proj(-H + 0.08, 1.3, 2.0);
  const win2 = proj(-H + 0.08, 3.6, 2.0);
  const win3 = proj(-H + 0.08, 3.6, -2.0);
  backG
    .poly([win0.x, win0.y, win1.x, win1.y, win2.x, win2.y, win3.x, win3.y])
    .fill(0x060a16)
    .stroke({ color: primary, width: 2, alpha: 0.8 });
  // Tiny stars inside the West window
  for (let i = 0; i < 12; i++) {
    const t1 = ((i * 37) % 100) / 100;
    const t2 = ((i * 53 + 17) % 100) / 100;
    const sp = proj(-H + 0.1, 1.55 + t1 * 1.8, -1.7 + t2 * 3.4);
    backG.rect(sp.x, sp.y, i % 3 === 0 ? 2 : 1, i % 3 === 0 ? 2 : 1).fill(i % 2 === 0 ? 0xeef4ff : primary);
  }

  // Top parapet cap along North & West walls
  const nCap0 = proj(-H - 0.25, wallH, -H - 0.25);
  const nCap1 = proj(H + 0.25, wallH, -H - 0.25);
  backG
    .poly([nTL.x, nTL.y, nTR.x, nTR.y, nCap1.x, nCap1.y, nCap0.x, nCap0.y])
    .fill(0x28334a)
    .stroke({ color: 0x090c14, width: 1.2 });
  const wCap1 = proj(-H - 0.25, wallH, H + 0.2);
  backG
    .poly([wTN.x, wTN.y, wTS.x, wTS.y, wCap1.x, wCap1.y, nCap0.x, nCap0.y])
    .fill(0x20293d)
    .stroke({ color: 0x090c14, width: 1.2 });

  // 4. North Wall Live On-Chain LogEvent Board (`z = -9.25`, width `13.6 m`)
  const bHalfW = spec.board.width * 0.5; // 6.8 m
  const bY0 = 0.55;
  const bY1 = 4.55;
  const bz = spec.board.z;
  const brd0 = proj(-bHalfW, bY0, bz);
  const brd1 = proj(bHalfW, bY0, bz);
  const brd2 = proj(bHalfW, bY1, bz);
  const brd3 = proj(-bHalfW, bY1, bz);

  backG
    .poly([brd0.x, brd0.y, brd1.x, brd1.y, brd2.x, brd2.y, brd3.x, brd3.y])
    .fill(0x070b15)
    .stroke({ color: primary, width: 2.5, alpha: 0.95 });

  // Subtle scanline rules across the board face
  for (let row = 1; row <= 6; row++) {
    const ry = bY0 + ((bY1 - bY0) * row) / 7;
    const ra = proj(-bHalfW + 0.3, ry, bz + 0.04);
    const rb = proj(bHalfW - 0.3, ry, bz + 0.04);
    backG.moveTo(ra.x, ra.y).lineTo(rb.x, rb.y).stroke({ color: primary, width: 1, alpha: 0.12 });
  }
  backCont.addChild(backG);

  const boardBox = boundsFromPoints([brd0, brd1, brd2, brd3], 10, 10);

  // Header & live on-chain line display mounted cleanly on the North board projection panel
  const headPos = proj(1.2, bY1 + 1.45, bz + 0.05);
  const boardHeader = makePlaceText(`${spec.territoryName.toUpperCase()} · THE ROOM`, spec.primaryHex, 12, true);
  boardHeader.position.set(headPos.x, headPos.y);
  backCont.addChild(boardHeader);

  const subPos = proj(1.2, bY1 + 0.88, bz + 0.05);
  const boardSub = makePlaceText("ON-CHAIN LOGEVENT BOARD · CLICK OR [E] TO READ", 0x99abc8, 8, false);
  boardSub.position.set(subPos.x, subPos.y);
  backCont.addChild(boardSub);

  const boardLinesContainer = new Container();
  const boardAnchor = proj(1.8, 2.0, bz + 0.1);
  boardLinesContainer.position.set(boardAnchor.x, boardAnchor.y);
  backCont.addChild(boardLinesContainer);

  const boardHoloBg = new Graphics();
  boardHoloBg
    .roundRect(-132, -46, 264, 92, 5)
    .fill({ color: 0x060a14, alpha: 0.88 })
    .stroke({ color: primary, width: 1.4, alpha: 0.78 });
  boardLinesContainer.addChild(boardHoloBg);

  const boardStatusText = new Text({
    text: "Reading this room's LogEvent lines from PulseChain…",
    style: new TextStyle({
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
      fontSize: 9,
      fontWeight: "600",
      fill: 0xc8d8f0,
      stroke: { color: 0x050810, width: 2.5 },
      wordWrap: true,
      wordWrapWidth: 244,
      align: "center",
      lineHeight: 15,
    }),
  });
  boardStatusText.anchor.set(0.5, 0.5);
  boardStatusText.roundPixels = true;
  boardLinesContainer.addChild(boardStatusText);

  entityLayer.addChild(backCont);

  // 5. West Astra Columns (full height) & East Cutaway Column Stubs
  for (let i = 0; i < spec.columns.length; i++) {
    const col = spec.columns[i]!;
    const isEast = col.x > 0;
    const colH = isEast ? cutH + 0.35 : wallH - 0.1;
    const cCont = new Container();
    cCont.zIndex = Math.round(worldDepth(col.x, col.z) * 100);
    const cg = new Graphics();
    drawAxisBox(cg, {
      x0: col.x - 0.38,
      x1: col.x + 0.38,
      z0: col.z - 0.38,
      z1: col.z + 0.38,
      y0: 0,
      y1: colH,
      topColor: 0x354463,
      southColor: 0x243047,
      eastColor: 0x1a2336,
      strokeColor: primary,
      strokeAlpha: 0.45,
    });
    cCont.addChild(cg);
    entityLayer.addChild(cCont);
  }

  // 6. KNEE-HIGH CUTAWAY EAST (`x = +10`) & SOUTH (`z = +10`) WALLS (ZERO BLIND SPOTS!)
  const eastCut = new Container();
  eastCut.zIndex = Math.round(worldDepth(H, 0) * 100);
  const eastG = new Graphics();
  drawAxisBox(eastG, {
    x0: H - 0.16,
    x1: H + 0.16,
    z0: -H,
    z1: H,
    y0: 0,
    y1: cutH,
    topColor: mixUint(0x2a3650, primary, 0.25),
    southColor: 0x1a2234,
    eastColor: 0x121826,
    strokeColor: primary,
    strokeAlpha: 0.45,
  });
  eastCut.addChild(eastG);
  entityLayer.addChild(eastCut);

  const doorHW = spec.bounds.doorHalfW;
  const southLeft = new Container();
  southLeft.zIndex = Math.round(worldDepth(-(H + doorHW) * 0.5, H) * 100);
  const slG = new Graphics();
  drawAxisBox(slG, {
    x0: -H,
    x1: -doorHW,
    z0: H - 0.16,
    z1: H + 0.16,
    y0: 0,
    y1: cutH,
    topColor: mixUint(0x2a3650, primary, 0.25),
    southColor: 0x1c2538,
    eastColor: 0x121826,
    strokeColor: primary,
    strokeAlpha: 0.45,
  });
  // Door jamb (left)
  drawAxisBox(slG, {
    x0: -doorHW - 0.35,
    x1: -doorHW,
    z0: H - 0.22,
    z1: H + 0.22,
    y0: 0,
    y1: 1.35,
    topColor: 0x456085,
    southColor: 0x263954,
    eastColor: 0x1a283d,
    strokeColor: 0x8cd8ff,
    strokeAlpha: 0.8,
  });
  southLeft.addChild(slG);
  entityLayer.addChild(southLeft);

  const southRight = new Container();
  southRight.zIndex = Math.round(worldDepth((H + doorHW) * 0.5, H) * 100);
  const srG = new Graphics();
  drawAxisBox(srG, {
    x0: doorHW,
    x1: H,
    z0: H - 0.16,
    z1: H + 0.16,
    y0: 0,
    y1: cutH,
    topColor: mixUint(0x2a3650, primary, 0.25),
    southColor: 0x1c2538,
    eastColor: 0x121826,
    strokeColor: primary,
    strokeAlpha: 0.45,
  });
  // Door jamb (right)
  drawAxisBox(srG, {
    x0: doorHW,
    x1: doorHW + 0.35,
    z0: H - 0.22,
    z1: H + 0.22,
    y0: 0,
    y1: 1.35,
    topColor: 0x456085,
    southColor: 0x263954,
    eastColor: 0x1a283d,
    strokeColor: 0x8cd8ff,
    strokeAlpha: 0.8,
  });
  southRight.addChild(srG);
  entityLayer.addChild(southRight);

  // 7. Twin Consoles flanking the South Door (`(±3.2, 8.6)`)
  for (const cfg of [
    { pos: spec.consoles.cipher, label: "CIPHER", col: 0xc27cff, id: "hall_cipher" },
    { pos: spec.consoles.doorInfo, label: "DOOR", col: 0x6ee7ff, id: "hall_door" },
  ] as const) {
    const cont = new Container();
    cont.zIndex = Math.round(worldDepth(cfg.pos.x, cfg.pos.z) * 100);
    const cg = new Graphics();
    drawAxisBox(cg, {
      x0: cfg.pos.x - 0.5,
      x1: cfg.pos.x + 0.5,
      z0: cfg.pos.z - 0.36,
      z1: cfg.pos.z + 0.36,
      y0: 0,
      y1: 1.02,
      topColor: 0x24314a,
      southColor: 0x172033,
      eastColor: 0x111826,
      strokeColor: cfg.col,
      strokeAlpha: 0.75,
    });
    const scr = proj(cfg.pos.x, 1.04, cfg.pos.z);
    cg.ellipse(scr.x, scr.y, 10, 5).fill({ color: cfg.col, alpha: 0.55 });
    cont.addChild(cg);

    const lab = makePlaceText(cfg.label, cfg.col, 8, true);
    const labP = proj(cfg.pos.x, 1.55, cfg.pos.z);
    lab.position.set(labP.x, labP.y);
    cont.addChild(lab);
    entityLayer.addChild(cont);
  }

  // 8. 6 Floating Speaker Echo Pedestals (`r = 5.4 m` arc)
  const echoNodes: Array<{
    readonly spot: (typeof spec.echoSpots)[number];
    readonly container: Container;
    readonly ringG: Graphics;
    readonly sprite: Sprite;
    readonly label: Text;
    readonly baseY: number;
  }> = [];

  for (const spot of spec.echoSpots) {
    const cont = new Container();
    const p = proj(spot.x, 0, spot.z);
    cont.position.set(p.x, p.y);
    cont.zIndex = Math.round(worldDepth(spot.x, spot.z) * 100);

    const ringG = new Graphics();
    ringG
      .ellipse(0, 0, 14, 7)
      .fill({ color: primary, alpha: 0.14 })
      .stroke({ color: primary, width: 1.4, alpha: 0.65 });
    ringG.ellipse(0, -3, 9, 4.5).stroke({ color: secondary, width: 1, alpha: 0.5 });
    cont.addChild(ringG);

    const spr = new Sprite();
    spr.anchor.set(AVATAR_ANCHOR_X, AVATAR_ANCHOR_Y);
    spr.scale.set(ART_PIXEL_SCALE * 0.94);
    spr.alpha = 0.78;
    spr.visible = false;
    spr.roundPixels = true;
    cont.addChild(spr);

    const label = makePlaceText("", 0xdbeafe, 8.5, true);
    label.position.set(0, -54);
    label.visible = false;
    cont.addChild(label);

    entityLayer.addChild(cont);
    echoNodes.push({ spot, container: cont, ringG, sprite: spr, label, baseY: p.y });
  }

  // Overhead subtle ceiling scan-light halo
  const haloG = new Graphics();
  const cHalo = proj(0, 4.5, 0);
  haloG.ellipse(cHalo.x, cHalo.y, 48, 22).stroke({ color: primary, width: 1.5, alpha: 0.25 });
  overheadLayer.addChild(haloG);

  const xrayRgb: readonly [number, number, number] = [168, 230, 255];

  const applyChainFeed = (feed: RoomFeedState): void => {
    if (feed.status === "loading") {
      boardStatusText.text = "Reading this room's LogEvent lines from PulseChain…";
      boardStatusText.style.fill = 0x8ea4c8;
    } else if (feed.status === "error") {
      boardStatusText.text = `Room history unavailable: —\n${clipText(feed.error || "PulseChain RPC unreachable", 58)}`;
      boardStatusText.style.fill = 0xd99b66;
    } else if (feed.lines.length === 0) {
      boardStatusText.text =
        "No on-chain LogEvent lines in this room yet.\nEvery QING is a permanent PulseChain board.";
      boardStatusText.style.fill = 0x94a8c7;
    } else {
      const latest = feed.lines.slice(-4);
      const formatted = latest
        .map((l) => {
          const mark = l.badge === "og" ? " ✓" : l.badge === "imposter" ? " ⚠" : "";
          const age = formatBlockAge(l.block, feed.headBlock);
          return `${clipText(l.name || "?", 12)}${mark}: ${clipText(l.text, 24)} [${age}]`;
        })
        .join("\n");
      boardStatusText.text = formatted;
      boardStatusText.style.fill = 0xe8f3ff;
    }

    // Populate the 6 Speaker Echo pedestals from real recent on-chain speakers
    const speakers = extractEchoSpeakers(feed.lines, echoNodes.length);
    for (let i = 0; i < echoNodes.length; i++) {
      const node = echoNodes[i]!;
      const sp = speakers[i];
      if (!sp) {
        node.sprite.visible = false;
        node.label.visible = false;
        continue;
      }
      const pair = spriteFactory.getTextures(
        {
          body: sp.body,
          outfit: sp.outfit,
          outfitSeed: sp.outfitSeed,
          head: sp.head,
          accessories: [],
        },
        wireYawToIsoFacing(node.spot.wireYaw),
        "idle",
        0,
        xrayRgb,
      );
      node.sprite.texture = pair.sprite;
      node.sprite.visible = true;
      node.label.text = `${sp.name}${sp.badge === "og" ? " ✓" : sp.badge === "imposter" ? " ⚠" : ""}`;
      node.label.style.fill = sp.colorHex;
      node.label.visible = true;
    }
  };

  return {
    occluders,
    ownedTextures,
    update: (_dt, elapsed) => {
      for (let i = 0; i < echoNodes.length; i++) {
        const node = echoNodes[i]!;
        if (node.sprite.visible) {
          node.sprite.position.y = Math.round(Math.sin(elapsed * 2.2 + i * 1.1) * 2.5) - 4;
        }
        node.ringG.alpha = 0.65 + 0.3 * Math.sin(elapsed * 2.0 + i * 0.9);
      }
    },
    setChainFeed: applyChainFeed,
    hitTestInteractive: (sx, sy): InteriorClickTarget | null => {
      if (hitBox(boardBox, sx, sy)) return "hall_board";
      return null;
    },
  };
}

// =============================================================================
// 2. RAVE ARCADE RENDERER (`<qing>/arcade` — `rave_hall.gd` + `rave_style.gd`)
// =============================================================================

interface LiveDancer {
  readonly spec: RaveArcadeSpec["dancers"][number];
  readonly container: Container;
  readonly sprite: Sprite;
  x: number;
  z: number;
  targetX: number;
  targetZ: number;
  yaw: number;
  walkMode: boolean;
  nextDriftBeat: number;
  animClock: number;
}

export function buildRaveArcadeInterior(
  spec: RaveArcadeSpec,
  terrainLayer: Container,
  entityLayer: Container,
  overheadLayer: Container,
  spriteFactory: AvatarSpriteFactory,
): BuiltInterior {
  const occluders: OccluderItem[] = [];
  const ownedTextures: Texture[] = [];
  const hx = spec.bounds.hx; // 12.0
  const hz = spec.bounds.hz; // 10.0
  const wallH = spec.bounds.wallHeight; // 5.0
  const cutH = spec.bounds.cutawayHeight; // 0.45
  const uv0 = spec.style.uvUint[0];
  const uv1 = spec.style.uvUint[1];
  const uv2 = spec.style.uvUint[2];
  const uvColors = [uv0, uv1, uv2] as const;
  const bpm = spec.style.bpm;

  // 1. Club Floor (`[-12, 12] × [-10, 10]`)
  const baseFloorG = new Graphics();
  const fNW = proj(-hx, 0, -hz);
  const fNE = proj(hx, 0, -hz);
  const fSE = proj(hx, 0, hz);
  const fSW = proj(-hx, 0, hz);
  baseFloorG
    .poly([fNW.x, fNW.y, fNE.x, fNE.y, fSE.x, fSE.y, fSW.x, fSW.y])
    .fill(0x0b0716)
    .stroke({ color: 0x3b1d70, width: 2 });

  // Subtle UV floor grid lines
  for (let x = -hx + 2; x < hx; x += 2) {
    const a = proj(x, 0, -hz);
    const b = proj(x, 0, hz);
    baseFloorG.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ color: 0x1c1236, width: 1, alpha: 0.7 });
  }
  for (let z = -hz + 2; z < hz; z += 2) {
    const a = proj(-hx, 0, z);
    const b = proj(hx, 0, z);
    baseFloorG.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ color: 0x1c1236, width: 1, alpha: 0.7 });
  }

  // Cabinet UV glow pools on the floor
  for (const cab of spec.cabinets) {
    const cp = proj(cab.playX - (cab.wall === "west" ? 0.55 : -0.55), 0.01, cab.z);
    baseFloorG.ellipse(cp.x, cp.y, 16, 8).fill({ color: hexToUint(cab.accentHex, uv0), alpha: 0.14 });
  }

  // Glowing cyan exit threshold (`z = +9.85`)
  const exL = proj(-1.2, 0.02, hz - 0.15);
  const exR = proj(1.2, 0.02, hz - 0.15);
  baseFloorG.moveTo(exL.x, exL.y).lineTo(exR.x, exR.y).stroke({ color: 0x8cd8ff, width: 4, alpha: 0.92 });
  terrainLayer.addChild(baseFloorG);

  // Beat-synced animated dance floor (`[-6..6, -6.4..1.6]`, 12×8 tiles)
  const danceFloorG = new Graphics();
  terrainLayer.addChild(danceFloorG);

  const exitLab = makePlaceText(`OUT TO ${spec.territoryName.toUpperCase()}`, 0x8cd8ff, 9, true);
  const exLabP = proj(0, 0.25, hz + 0.35);
  exitLab.position.set(exLabP.x, exLabP.y);
  terrainLayer.addChild(exitLab);

  // 2. Full-Height UV-Painted Back Walls (North `z = -10` & West `x = -12`)
  const backCont = new Container();
  backCont.zIndex = Math.round(worldDepth(-hx, -hz) * 100) - 500;
  const backG = new Graphics();

  const nBL = proj(-hx, 0, -hz);
  const nBR = proj(hx, 0, -hz);
  const nTR = proj(hx, wallH, -hz);
  const nTL = proj(-hx, wallH, -hz);
  backG
    .poly([nBL.x, nBL.y, nBR.x, nBR.y, nTR.x, nTR.y, nTL.x, nTL.y])
    .fill(0x0f091d)
    .stroke({ color: 0x25144a, width: 2 });

  const wBN = proj(-hx, 0, -hz);
  const wBS = proj(-hx, 0, hz);
  const wTS = proj(-hx, wallH, hz);
  const wTN = proj(-hx, wallH, -hz);
  backG
    .poly([wBN.x, wBN.y, wBS.x, wBS.y, wTS.x, wTS.y, wTN.x, wTN.y])
    .fill(0x0b0616)
    .stroke({ color: 0x25144a, width: 2 });

  // UV wall pattern motifs along the West wall & North flanks
  for (let i = 0; i < 8; i++) {
    const zc = -hz + 1.5 + i * 2.4;
    const col = uvColors[i % 3]!;
    if (spec.style.wallPattern === "stripes" || spec.style.wallPattern === "hypobar") {
      const a = proj(-hx + 0.08, 2.3, zc);
      const b = proj(-hx + 0.08, 2.8 + (i % 3) * 0.55, zc);
      backG.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ color: col, width: 3, alpha: 0.72 });
    } else if (spec.style.wallPattern === "circuit") {
      const a = proj(-hx + 0.08, 2.6 + (i % 2) * 0.8, zc - 0.6);
      const b = proj(-hx + 0.08, 2.6 + (i % 2) * 0.8, zc + 0.6);
      backG.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ color: col, width: 2, alpha: 0.7 });
      backG.rect(b.x - 1, b.y - 1, 3, 3).fill(col);
    } else {
      const sp = proj(-hx + 0.08, 2.5 + ((i * 7) % 10) * 0.16, zc);
      backG.circle(sp.x, sp.y, 4 + (i % 3)).fill({ color: col, alpha: 0.55 });
    }
  }

  // Fluorescent skirting & upper wash rails (`rave_hall.gd:133-136`)
  const wSk0 = proj(-hx + 0.1, 0.12, -hz + 0.3);
  const wSk1 = proj(-hx + 0.1, 0.12, hz - 0.3);
  backG.moveTo(wSk0.x, wSk0.y).lineTo(wSk1.x, wSk1.y).stroke({ color: uv0, width: 2, alpha: 0.9 });
  const wHi0 = proj(-hx + 0.1, 3.2, -hz + 0.3);
  const wHi1 = proj(-hx + 0.1, 3.2, hz - 0.3);
  backG.moveTo(wHi0.x, wHi0.y).lineTo(wHi1.x, wHi1.y).stroke({ color: uv1, width: 2, alpha: 0.8 });
  const nHi0 = proj(-hx + 0.3, 4.4, -hz + 0.1);
  const nHi1 = proj(hx - 0.3, 4.4, -hz + 0.1);
  backG.moveTo(nHi0.x, nHi0.y).lineTo(nHi1.x, nHi1.y).stroke({ color: uv2, width: 2, alpha: 0.7 });

  // LED EQ Wall frame behind DJ (`x ∈ [-4.5, 4.5], z = -9.8, y ∈ [0.95, 3.9]`)
  const led0 = proj(-4.5, 0.95, -hz + 0.2);
  const led1 = proj(4.5, 0.95, -hz + 0.2);
  const led2 = proj(4.5, 3.9, -hz + 0.2);
  const led3 = proj(-4.5, 3.9, -hz + 0.2);
  backG
    .poly([led0.x, led0.y, led1.x, led1.y, led2.x, led2.y, led3.x, led3.y])
    .fill(0x080412)
    .stroke({ color: uv0, width: 2, alpha: 0.9 });
  backCont.addChild(backG);

  const ledEqG = new Graphics();
  backCont.addChild(ledEqG);

  const arcSignP = proj(0, 5.15, -hz + 0.25);
  const arcSign = makePlaceText(`ARCADE · ${spec.territoryName.toUpperCase()}`, spec.style.uvHex[0], 13, true);
  arcSign.position.set(arcSignP.x, arcSignP.y);
  backCont.addChild(arcSign);

  entityLayer.addChild(backCont);

  // 3. DJ Stage (`9.0 × 3.0 m`, `h = 0.45 m`), Booth, Turntables & Speaker Stacks
  const stageCont = new Container();
  stageCont.zIndex = Math.round(worldDepth(0, spec.stage.frontZ) * 100) - 20;
  const stageG = new Graphics();
  drawAxisBox(stageG, {
    x0: -4.5,
    x1: 4.5,
    z0: -hz,
    z1: spec.stage.frontZ,
    y0: 0,
    y1: spec.stage.height,
    topColor: 0x171229,
    southColor: 0x110c1f,
    eastColor: 0x0b0814,
    strokeColor: uv1,
    strokeAlpha: 0.8,
  });
  // Neon front lip of DJ stage
  const stLip0 = proj(-4.5, spec.stage.height, spec.stage.frontZ);
  const stLip1 = proj(4.5, spec.stage.height, spec.stage.frontZ);
  stageG.moveTo(stLip0.x, stLip0.y).lineTo(stLip1.x, stLip1.y).stroke({ color: uv1, width: 3 });

  // Twin Speaker Stacks (`(±4.0, -8.6)`)
  for (const spk of spec.stage.speakers) {
    drawAxisBox(stageG, {
      x0: spk.x - 0.55,
      x1: spk.x + 0.55,
      z0: spk.z - 0.45,
      z1: spk.z + 0.45,
      y0: spec.stage.height,
      y1: spec.stage.height + 2.35,
      topColor: 0x161420,
      southColor: 0x0d0b14,
      eastColor: 0x09070e,
      strokeColor: uv2,
      strokeAlpha: 0.75,
    });
    for (let k = 0; k < 2; k++) {
      const woofer = proj(spk.x, spec.stage.height + 0.65 + k * 1.0, spk.z + 0.46);
      stageG.circle(woofer.x, woofer.y, 7).fill(0x1f1c2e).stroke({ color: uvColors[k + 1]!, width: 1.5 });
      stageG.circle(woofer.x, woofer.y, 2.5).fill(uvColors[k]!);
    }
  }
  stageCont.addChild(stageG);
  entityLayer.addChild(stageCont);

  // DJ Booth in front of the DJ (`z = -7.45`)
  const boothCont = new Container();
  boothCont.zIndex = Math.round(worldDepth(spec.stage.boothX, spec.stage.boothZ) * 100) + 15;
  const boothG = new Graphics();
  drawAxisBox(boothG, {
    x0: -1.7,
    x1: 1.7,
    z0: spec.stage.boothZ - 0.35,
    z1: spec.stage.boothZ + 0.35,
    y0: spec.stage.height,
    y1: spec.stage.height + 1.05,
    topColor: 0x201a36,
    southColor: 0x140e24,
    eastColor: 0x0e0a1a,
    strokeColor: uv0,
    strokeAlpha: 0.9,
  });
  // Glowing neon deck platters on top of booth
  for (const sx of [-1.0, 1.0]) {
    const dk = proj(sx, spec.stage.height + 1.08, spec.stage.boothZ);
    boothG.ellipse(dk.x, dk.y, 8, 4).fill(0x0c0b12).stroke({ color: uv2, width: 1.4 });
  }
  const bpmTag = makePlaceText(`${bpm} BPM`, spec.style.uvHex[1], 8.5, true);
  const bpmP = proj(0, spec.stage.height + 0.72, spec.stage.boothZ + 0.42);
  bpmTag.position.set(bpmP.x, bpmP.y);
  boothCont.addChild(boothG);
  boothCont.addChild(bpmTag);
  entityLayer.addChild(boothCont);

  // Animated Pixel DJ standing behind the decks (`(0, 0.45, -8.2)`)
  const djCont = new Container();
  djCont.zIndex = Math.round(worldDepth(spec.stage.djX, spec.stage.djZ) * 100);
  const djSprite = new Sprite();
  djSprite.anchor.set(AVATAR_ANCHOR_X, AVATAR_ANCHOR_Y);
  djSprite.scale.set(ART_PIXEL_SCALE * 1.04);
  djSprite.roundPixels = true;
  djCont.addChild(djSprite);
  const djLab = makePlaceText("DJ", spec.style.uvHex[0], 9, true);
  djLab.position.set(0, -60);
  djCont.addChild(djLab);
  entityLayer.addChild(djCont);

  // 4. 19 Arcade Cabinets: 10 Full-Height West (`x = -11.3`), 9 Cutaway East (`x = +11.3`)!
  const cabScreenGraphics: Array<{
    readonly g: Graphics;
    readonly cab: RaveArcadeSpec["cabinets"][number];
    readonly accent: number;
  }> = [];

  for (const cab of spec.cabinets) {
    const cabCont = new Container();
    cabCont.zIndex = Math.round(worldDepth(cab.x, cab.z) * 100);
    const cg = new Graphics();
    const accent = hexToUint(cab.accentHex, uv0);
    // ZERO BLIND SPOTS (AGENTS.md §3.11): East-wall cabinets are cutaway desk height (0.68 m)!
    const cabH = cab.cutaway ? 0.68 : 1.92;
    const pts = drawAxisBox(cg, {
      x0: cab.x - 0.4,
      x1: cab.x + 0.4,
      z0: cab.z - 0.4,
      z1: cab.z + 0.4,
      y0: 0,
      y1: cabH,
      topColor: cab.cutaway ? mixUint(0x18142b, accent, 0.28) : 0x1a172e,
      southColor: 0x110e21,
      eastColor: 0x0c0a18,
      strokeColor: accent,
      strokeAlpha: 0.78,
    });
    cabCont.addChild(cg);

    const scrG = new Graphics();
    cabCont.addChild(scrG);
    cabScreenGraphics.push({ g: scrG, cab, accent });

    if (!cab.cutaway && cab.index % 2 === 0) {
      const lab = makePlaceText(clipText(cab.entry.title.toUpperCase(), 12), cab.accentHex, 7.5, true);
      const lp = proj(cab.x, cabH + 0.25, cab.z);
      lab.position.set(lp.x, lp.y);
      cabCont.addChild(lab);
    }

    entityLayer.addChild(cabCont);
    occluders.push({
      id: `arcade_cab_${cab.entry.id}`,
      container: cabCont,
      depth: worldDepth(cab.x, cab.z),
      bounds: boundsFromPoints(pts, 4, 4),
      interactiveHint: {
        title: cab.entry.title,
        subtitle: cab.entry.playable ? "1 Ⓐ arcade cabinet · [E] inspect" : "Folklore art cartridge · [E] inspect",
        worldX: cab.playX,
        worldZ: cab.playZ,
      },
      currentAlpha: 1,
    });
  }

  // 5. Pool Table (`(-5.6, 5.4)`, club indigo felt) & Twenty-One Card Table (`(5.8, 5.4)`)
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
    topColor: 0x262140,
    southColor: 0x1a152e,
    eastColor: 0x120f22,
    strokeColor: uv1,
    strokeAlpha: 0.7,
  });
  const pf0 = proj(pt.x - 1.24, pt.height + 0.01, pt.z - 0.62);
  const pf1 = proj(pt.x + 1.24, pt.height + 0.01, pt.z - 0.62);
  const pf2 = proj(pt.x + 1.24, pt.height + 0.01, pt.z + 0.62);
  const pf3 = proj(pt.x - 1.24, pt.height + 0.01, pt.z + 0.62);
  poolG.poly([pf0.x, pf0.y, pf1.x, pf1.y, pf2.x, pf2.y, pf3.x, pf3.y]).fill(0x211b78);
  const cueP = proj(pt.x - 0.68, pt.height + 0.04, pt.z);
  poolG.rect(cueP.x - 1, cueP.y - 1, 3, 3).fill(0xf5f5ff);
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col <= row; col++) {
      const bp = proj(pt.x + 0.35 + row * 0.14, pt.height + 0.04, pt.z + (col - row * 0.5) * 0.14);
      poolG.rect(bp.x - 1, bp.y - 1, 3, 3).fill(uvColors[(row + col) % 3]!);
    }
  }
  poolCont.addChild(poolG);
  const poolLab = makePlaceText("POOL · 8-BALL", spec.style.uvHex[0], 8.5, true);
  const poolTop = proj(pt.x, pt.height + 0.55, pt.z);
  poolLab.position.set(poolTop.x, poolTop.y);
  poolCont.addChild(poolLab);
  entityLayer.addChild(poolCont);
  occluders.push({
    id: "arcade_pool_table",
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

  const ct = spec.cardTable;
  const cardCont = new Container();
  cardCont.zIndex = Math.round(worldDepth(ct.x, ct.z) * 100);
  const cardG = new Graphics();
  const ctBase = proj(ct.x, 0, ct.z);
  const ctTop = proj(ct.x, ct.height, ct.z);
  cardG.ellipse(ctBase.x, ctBase.y, 12, 6).fill(0x120d22);
  cardG.moveTo(ctBase.x, ctBase.y).lineTo(ctTop.x, ctTop.y).stroke({ color: 0x2a2048, width: 6 });
  cardG
    .ellipse(ctTop.x, ctTop.y, ct.radius * TILE_HALF_W * 1.12, ct.radius * TILE_HALF_H * 1.12)
    .fill(0x231b3d)
    .stroke({ color: uv2, width: 1.5, alpha: 0.85 });
  cardG
    .ellipse(ctTop.x, ctTop.y - 1, ct.radius * TILE_HALF_W * 0.94, ct.radius * TILE_HALF_H * 0.94)
    .fill(0x521235);
  for (const [ox, oz] of [
    [-0.22, 0.16],
    [-0.08, 0.18],
    [0.18, 0.16],
    [0.32, 0.18],
  ] as const) {
    const cp = proj(ct.x + ox, ct.height + 0.02, ct.z + oz);
    cardG.rect(cp.x - 2, cp.y - 2, 4, 5).fill(0xf7f5ff);
  }
  cardCont.addChild(cardG);
  const cardLab = makePlaceText("TWENTY-ONE", spec.style.uvHex[2], 8.5, true);
  cardLab.position.set(ctTop.x, ctTop.y - 16);
  cardCont.addChild(cardLab);
  entityLayer.addChild(cardCont);

  // 6. Credits Counter (`(-8.2, 8.6)`) & Cutaway South/East Walls (`h = 0.45 m`)
  const credCont = new Container();
  credCont.zIndex = Math.round(worldDepth(spec.creditsCounter.x, spec.creditsCounter.z) * 100);
  const credG = new Graphics();
  drawAxisBox(credG, {
    x0: spec.creditsCounter.x - 1.5,
    x1: spec.creditsCounter.x + 1.5,
    z0: spec.creditsCounter.z - 0.35,
    z1: spec.creditsCounter.z + 0.35,
    y0: 0,
    y1: 0.92,
    topColor: 0x20183a,
    southColor: 0x130e24,
    eastColor: 0x0d0919,
    strokeColor: uv0,
    strokeAlpha: 0.85,
  });
  credCont.addChild(credG);
  const credLab = makePlaceText("Ⓐ CREDITS · 1 Ⓐ", spec.style.uvHex[0], 8.5, true);
  const credP = proj(spec.creditsCounter.x, 1.4, spec.creditsCounter.z);
  credLab.position.set(credP.x, credP.y);
  credCont.addChild(credLab);
  entityLayer.addChild(credCont);

  const eastCut = new Container();
  eastCut.zIndex = Math.round(worldDepth(hx, 0) * 100);
  const eastG = new Graphics();
  drawAxisBox(eastG, {
    x0: hx - 0.14,
    x1: hx + 0.14,
    z0: -hz,
    z1: hz,
    y0: 0,
    y1: cutH,
    topColor: 0x241747,
    southColor: 0x150d2b,
    eastColor: 0x0e081f,
    strokeColor: uv0,
    strokeAlpha: 0.55,
  });
  eastCut.addChild(eastG);
  entityLayer.addChild(eastCut);

  const doorHW = spec.bounds.doorHalfW;
  for (const [x0, x1] of [
    [-hx, -doorHW],
    [doorHW, hx],
  ] as const) {
    const swCont = new Container();
    swCont.zIndex = Math.round(worldDepth((x0 + x1) * 0.5, hz) * 100);
    const swG = new Graphics();
    drawAxisBox(swG, {
      x0,
      x1,
      z0: hz - 0.14,
      z1: hz + 0.14,
      y0: 0,
      y1: cutH,
      topColor: 0x241747,
      southColor: 0x150d2b,
      eastColor: 0x0e081f,
      strokeColor: uv1,
      strokeAlpha: 0.55,
    });
    swCont.addChild(swG);
    entityLayer.addChild(swCont);
  }

  // 7. Animated Crowd Dancers (8 deterministic RaveStyle avatars)
  const dancers: LiveDancer[] = [];
  const xrayTint: readonly [number, number, number] = [210, 165, 255];
  for (const d of spec.dancers) {
    const cont = new Container();
    const sh = new Graphics();
    sh.ellipse(0, 1, 10, 4.5).fill({ color: 0x05020a, alpha: 0.55 });
    cont.addChild(sh);
    const spr = new Sprite();
    spr.anchor.set(AVATAR_ANCHOR_X, AVATAR_ANCHOR_Y);
    spr.scale.set(ART_PIXEL_SCALE);
    spr.roundPixels = true;
    cont.addChild(spr);
    entityLayer.addChild(cont);

    dancers.push({
      spec: d,
      container: cont,
      sprite: spr,
      x: d.x,
      z: d.z,
      targetX: d.x,
      targetZ: d.z,
      yaw: Math.PI,
      walkMode: false,
      nextDriftBeat: 8 + Math.floor(d.phase * 16),
      animClock: d.phase * 8,
    });
  }

  // 8. Overhead Mirror Ball, Sweeping Lasers & Volumetric Spot Cones
  const beamsG = new Graphics();
  overheadLayer.addChild(beamsG);

  const mirrorBallP = proj(0, 4.3, (spec.danceFloor.minZ + spec.danceFloor.maxZ) * 0.5);
  const laserOriginP = proj(0, 3.3, -hz + 1.0);
  const floorPatternBase = ["checker", "ripple", "sparkle", "bars"].indexOf(spec.style.floorPattern);

  let lastBeatPaint = -1;

  return {
    occluders,
    ownedTextures,
    update: (dt, elapsed, playerXZ) => {
      const beats = elapsed * (bpm / 60);
      const beatIdx = Math.floor(beats);
      const ph = beats - beatIdx;
      const kick = Math.exp(-ph * 5.0);
      const bar = Math.floor(beats / 4);
      const pat = (Math.max(0, floorPatternBase) + Math.floor(bar / 8)) % 4;

      // Redraw beat-synced dance floor & cabinet CRT flicker at ~20 Hz for snappy club pulse
      if (Math.floor(elapsed * 20) !== lastBeatPaint) {
        lastBeatPaint = Math.floor(elapsed * 20);
        danceFloorG.clear();
        const df = spec.danceFloor;
        for (let ix = 0; ix < 12; ix++) {
          const x0 = df.minX + ix;
          const x1 = x0 + 1;
          for (let iz = 0; iz < 8; iz++) {
            const z0 = df.minZ + iz;
            const z1 = z0 + 1;

            let intensity = 0.2;
            let colorIdx = (ix + iz + bar) % 3;
            if (pat === 0) {
              // Checker
              const on = ((ix + iz + beatIdx) & 1) === 0;
              intensity = on ? 0.34 + 0.38 * kick : 0.1;
              colorIdx = (ix + bar) % 3;
            } else if (pat === 1) {
              // Ripple from center
              const r = Math.hypot(ix - 5.5, iz - 3.5);
              const wave = 0.5 + 0.5 * Math.sin(r * 1.15 - beats * 2.2);
              intensity = 0.12 + 0.52 * wave * (0.65 + 0.35 * kick);
              colorIdx = Math.floor(r + bar) % 3;
            } else if (pat === 2) {
              // Sparkle
              const h = ((ix * 73 + iz * 131 + beatIdx * 29) & 15) / 15;
              intensity = h > 0.62 ? 0.42 + 0.36 * kick : 0.09;
              colorIdx = (ix * 3 + iz + beatIdx) % 3;
            } else {
              // Bars radiating from DJ stage
              const rowPhase = Math.abs(((iz + beatIdx) % 8) - 3.5) / 3.5;
              intensity = 0.14 + (1 - rowPhase) * (0.4 + 0.3 * kick);
              colorIdx = (iz + bar) % 3;
            }

            const p0 = proj(x0 + 0.05, 0.01, z0 + 0.05);
            const p1 = proj(x1 - 0.05, 0.01, z0 + 0.05);
            const p2 = proj(x1 - 0.05, 0.01, z1 - 0.05);
            const p3 = proj(x0 + 0.05, 0.01, z1 - 0.05);
            danceFloorG
              .poly([p0.x, p0.y, p1.x, p1.y, p2.x, p2.y, p3.x, p3.y])
              .fill({ color: uvColors[colorIdx]!, alpha: intensity });
          }
        }

        // LED EQ Wall behind DJ
        ledEqG.clear();
        for (let col = 0; col < 16; col++) {
          const bx0 = -4.25 + col * 0.53;
          const bx1 = bx0 + 0.42;
          const level =
            0.22 +
            0.52 * (0.5 + 0.5 * Math.sin(beats * 2.6 + col * 0.65)) * (0.6 + 0.4 * kick);
          const topY = 1.05 + level * 2.7;
          const e0 = proj(bx0, 1.05, -hz + 0.24);
          const e1 = proj(bx1, 1.05, -hz + 0.24);
          const e2 = proj(bx1, topY, -hz + 0.24);
          const e3 = proj(bx0, topY, -hz + 0.24);
          ledEqG
            .poly([e0.x, e0.y, e1.x, e1.y, e2.x, e2.y, e3.x, e3.y])
            .fill({ color: uvColors[(col + bar) % 3]!, alpha: 0.72 });
        }

        // Cabinet CRT screen attract glow
        for (let i = 0; i < cabScreenGraphics.length; i++) {
          const item = cabScreenGraphics[i]!;
          const c = item.cab;
          item.g.clear();
          const pulse = 0.58 + 0.34 * Math.sin(beats * 1.5 + i * 0.9);
          if (!c.cutaway) {
            // West upright CRT facing +X
            const s0 = proj(c.x + 0.41, 1.02, c.z - 0.26);
            const s1 = proj(c.x + 0.41, 1.02, c.z + 0.26);
            const s2 = proj(c.x + 0.41, 1.54, c.z + 0.26);
            const s3 = proj(c.x + 0.41, 1.54, c.z - 0.26);
            item.g.poly([s0.x, s0.y, s1.x, s1.y, s2.x, s2.y, s3.x, s3.y]).fill({
              color: item.accent,
              alpha: pulse,
            });
            const m0 = proj(c.x + 0.41, 1.66, c.z - 0.32);
            const m1 = proj(c.x + 0.41, 1.66, c.z + 0.32);
            const m2 = proj(c.x + 0.41, 1.88, c.z + 0.32);
            const m3 = proj(c.x + 0.41, 1.88, c.z - 0.32);
            item.g.poly([m0.x, m0.y, m1.x, m1.y, m2.x, m2.y, m3.x, m3.y]).fill(item.accent);
          } else {
            // East cutaway tabletop screen (`y = 0.69`, zero occlusion!)
            const t0 = proj(c.x - 0.26, 0.7, c.z - 0.26);
            const t1 = proj(c.x + 0.26, 0.7, c.z - 0.26);
            const t2 = proj(c.x + 0.26, 0.7, c.z + 0.26);
            const t3 = proj(c.x - 0.26, 0.7, c.z + 0.26);
            item.g.poly([t0.x, t0.y, t1.x, t1.y, t2.x, t2.y, t3.x, t3.y]).fill({
              color: item.accent,
              alpha: pulse,
            });
          }
        }
      }

      // Overhead sweeping laser fan & mirror ball sparkle
      beamsG.clear();
      const laserCount = spec.style.laserCount;
      for (let i = 0; i < laserCount; i++) {
        const u = i / Math.max(1, laserCount - 1) - 0.5;
        const sway = Math.sin(beats * Math.PI * 0.25 + i * 0.6) * 2.2 * (bar % 2 === 0 ? 1 : -1);
        const endX = u * 16.0 + sway;
        const endZ = 3.5 + Math.sin(beats * 0.7 + i) * 2.5;
        const endP = proj(endX, 0.2, endZ);
        const flick = (beats * 2 + i * 0.25) % 1 < 0.75 ? 0.32 : 0.1;
        beamsG
          .moveTo(laserOriginP.x, laserOriginP.y)
          .lineTo(endP.x, endP.y)
          .stroke({ color: uvColors[(i + bar) % 3]!, width: 1.8, alpha: flick });
      }
      // Subtle mirror ball
      beamsG
        .circle(mirrorBallP.x, mirrorBallP.y, 9)
        .fill({ color: 0xcbd5f5, alpha: 0.78 })
        .stroke({ color: uv0, width: 1.5, alpha: 0.8 });
      for (let k = 0; k < 5; k++) {
        const a = beats * 0.4 + (TAU * k) / 5;
        const sx = Math.round(mirrorBallP.x + Math.cos(a) * 5);
        const sy = Math.round(mirrorBallP.y + Math.sin(a) * 4);
        beamsG.rect(sx, sy, 2, 2).fill(0xffffff);
      }

      // Animate DJ behind the decks
      const djX = spec.stage.djX + Math.sin(beats * Math.PI * 0.25) * 0.48;
      const djDip = -0.05 * kick;
      const djPair = spriteFactory.getTextures(
        {
          body: "male",
          outfit: spec.stage.djOutfit,
          outfitSeed: spec.stage.djOutfitSeed,
          head: spec.stage.djHead,
          accessories: [],
        },
        wireYawToIsoFacing(Math.sin(beats * Math.PI * 0.5) * 0.3),
        "dance",
        Math.floor(beats * 2),
        xrayTint,
      );
      djSprite.texture = djPair.sprite;
      const djPt = proj(djX, spec.stage.height + djDip, spec.stage.djZ);
      djCont.position.set(djPt.x, djPt.y);

      // Animate 8 dancing crowd avatars (drift + make way for player)
      const df = spec.danceFloor;
      for (let i = 0; i < dancers.length; i++) {
        const d = dancers[i]!;
        const awayX = d.x - playerXZ.x;
        const awayZ = d.z - playerXZ.z;
        const awayDist = Math.hypot(awayX, awayZ);
        if (awayDist < 0.95) {
          const nx = awayDist > 0.05 ? awayX / awayDist : 1;
          const nz = awayDist > 0.05 ? awayZ / awayDist : 0;
          d.targetX = clamp(d.x + nx * 1.4, df.minX + 0.8, df.maxX - 0.8);
          d.targetZ = clamp(d.z + nz * 1.4, df.minZ + 0.8, df.maxZ - 0.5);
          d.walkMode = true;
        } else if (beats >= d.nextDriftBeat) {
          d.nextDriftBeat = beats + 12 + ((i * 5) % 9);
          const ang = beats * 0.7 + d.spec.phase * TAU;
          d.targetX = clamp(d.spec.x + Math.cos(ang) * 1.6, df.minX + 0.8, df.maxX - 0.8);
          d.targetZ = clamp(d.spec.z + Math.sin(ang) * 1.4, df.minZ + 0.8, df.maxZ - 0.5);
          d.walkMode = true;
        }

        let pose: AvatarPose = "dance";
        if (d.walkMode) {
          const dx = d.targetX - d.x;
          const dz = d.targetZ - d.z;
          const dist = Math.hypot(dx, dz);
          if (dist < 0.14) {
            d.walkMode = false;
          } else {
            const spd = Math.min(1.25, dist * 3.0);
            d.x += (dx / dist) * spd * dt;
            d.z += (dz / dist) * spd * dt;
            d.yaw = Math.atan2(dx, dz);
            pose = "walk";
            d.animClock += dt * 5.2;
          }
        }
        if (!d.walkMode) {
          d.yaw = Math.atan2(djX - d.x, spec.stage.djZ - d.z) + Math.sin(beats * 0.5 + d.spec.phase * TAU) * 0.5;
          d.animClock = beats * 2 + d.spec.phase * 4;
        }

        const pair = spriteFactory.getTextures(
          {
            body: d.spec.body,
            outfit: d.spec.outfit,
            outfitSeed: d.spec.outfitSeed,
            head: d.spec.head,
            accessories: [],
          },
          wireYawToIsoFacing(d.yaw),
          pose,
          Math.floor(d.animClock),
          xrayTint,
        );
        d.sprite.texture = pair.sprite;
        const dipY = pose === "dance" ? -0.05 * kick : 0;
        const pt = proj(d.x, dipY, d.z);
        d.container.position.set(pt.x, pt.y);
        d.container.zIndex = Math.round(worldDepth(d.x, d.z) * 100);
      }
    },
    hitTestInteractive: () => null,
  };
}

// =============================================================================
// 3. THE VOID RENDERER (`0x965b…ff08/void`, global — `void_place.gd`)
// =============================================================================

interface OrbitPlaque {
  readonly container: Container;
  readonly ringRadius: number;
  readonly ringHeight: number;
  readonly baseAngle: number;
  readonly baseAlpha: number;
}

export function buildVoidPlaceInterior(
  spec: VoidPlaceSpec,
  terrainLayer: Container,
  entityLayer: Container,
  overheadLayer: Container,
  spriteFactory: AvatarSpriteFactory,
): BuiltInterior {
  const occluders: OccluderItem[] = [];
  const ownedTextures: Texture[] = [];
  const R = spec.platformRadius; // 9.0 m
  const isoRx = R * Math.SQRT2 * TILE_HALF_W;
  const isoRy = R * Math.SQRT2 * TILE_HALF_H;
  const center = proj(0, 0, 0);

  // 1. Floating Abyssal Motes & Orbit Guide Rings (`terrainLayer`)
  const abyssG = new Graphics();
  // Subtle concentric cosmic orbit tracks for the 3 message rings (`12.5, 19, 27`)
  for (let i = 0; i < spec.orbitRings.length; i++) {
    const ring = spec.orbitRings[i]!;
    const rRx = ring.radius * Math.SQRT2 * TILE_HALF_W;
    const rRy = ring.radius * Math.SQRT2 * TILE_HALF_H;
    const cY = proj(0, ring.height * 0.25, 0).y;
    abyssG.ellipse(center.x, cY, rRx, rRy).stroke({
      color: 0x7c5cff,
      width: 1,
      alpha: 0.16 - i * 0.04,
    });
  }

  // Soft violet under-glow beneath the glass sanctuary disc
  abyssG.ellipse(center.x, center.y + 12, isoRx * 1.08, isoRy * 1.12).fill({
    color: 0x6236ff,
    alpha: 0.14,
  });

  // Beveled dark-glass disc underside (`y = -0.35 m`)
  const underCenter = proj(0, -0.35, 0);
  abyssG
    .ellipse(underCenter.x, underCenter.y, isoRx * 0.96, isoRy * 0.96)
    .fill({ color: 0x090714, alpha: 0.92 })
    .stroke({ color: 0x3b2a73, width: 2 });

  // Main circular dark-glass floor disc (`r = 9.0 m`)
  abyssG
    .ellipse(center.x, center.y, isoRx, isoRy)
    .fill({ color: 0x100d20, alpha: 0.9 })
    .stroke({ color: 0x9b82ff, width: 2.8, alpha: 0.95 });

  // Concentric etched rings on the glass (`r = 3.0 m` and `5.5 m`, exact `void_place.gd:158`)
  for (const er of [3.0, 5.5]) {
    abyssG
      .ellipse(center.x, center.y, er * Math.SQRT2 * TILE_HALF_W, er * Math.SQRT2 * TILE_HALF_H)
      .stroke({ color: 0x8d72ff, width: 1.2, alpha: 0.42 });
  }

  // Subtle compass starlight spokes etched into glass
  for (let i = 0; i < 8; i++) {
    const a = (TAU * i) / 8;
    const p0 = proj(Math.cos(a) * 3.0, 0.01, Math.sin(a) * 3.0);
    const p1 = proj(Math.cos(a) * (R - 0.2), 0.01, Math.sin(a) * (R - 0.2));
    abyssG.moveTo(p0.x, p0.y).lineTo(p1.x, p1.y).stroke({ color: 0x6a55b8, width: 1, alpha: 0.24 });
  }

  // Glowing ice-cyan Return Portal ring at `(0, 7.8)`
  const portP = proj(spec.exit.x, 0.02, spec.exit.z + 0.5);
  abyssG
    .ellipse(portP.x, portP.y, 38, 18)
    .fill({ color: 0x7ce2ff, alpha: 0.2 })
    .stroke({ color: 0x8cd8ff, width: 2.5, alpha: 0.95 });
  terrainLayer.addChild(abyssG);

  // Drifting abyssal motes animated on `terrainLayer`
  const motesG = new Graphics();
  const motesData: Array<{ readonly x: number; readonly y: number; readonly speed: number; readonly phase: number; readonly col: number }> = [];
  for (let i = 0; i < 48; i++) {
    const a = (TAU * i) / 48 + (i % 7) * 0.2;
    const dist = 10.5 + ((i * 19) % 18);
    const mp = proj(Math.cos(a) * dist, 0, Math.sin(a) * dist);
    motesData.push({
      x: mp.x,
      y: mp.y,
      speed: 8 + (i % 5) * 4,
      phase: (i * 17) % 100,
      col: i % 3 === 0 ? 0x8cd8ff : 0xb38eff,
    });
  }
  terrainLayer.addChild(motesG);

  const portalLabel = makePlaceText(`BACK TO ${spec.returnTerritoryName.toUpperCase()}`, 0x8cd8ff, 9.5, true);
  const portLabP = proj(0, 0.05, spec.exit.z + 1.85);
  portalLabel.position.set(portLabP.x, portLabP.y);
  terrainLayer.addChild(portalLabel);

  // 2. Towering Obsidian Monolith at `(0, -3.0)` (`2.4 × 0.5 × 6.0 m`, occluder-enabled!)
  const mono = spec.monolith;
  const monoCont = new Container();
  monoCont.zIndex = Math.round(worldDepth(mono.x, mono.z) * 100);
  const monoG = new Graphics();
  const monoPts = drawAxisBox(monoG, {
    x0: mono.x - mono.width * 0.5,
    x1: mono.x + mono.width * 0.5,
    z0: mono.z - mono.depth * 0.5,
    z1: mono.z + mono.depth * 0.5,
    y0: 0,
    y1: mono.height,
    topColor: 0x161a2e,
    southColor: 0x090b14,
    eastColor: 0x05060c,
    strokeColor: 0x8cd8ff,
    strokeAlpha: 0.72,
  });
  // Glowing ice crown rim along the top of the monolith
  const mCrown0 = proj(mono.x - mono.width * 0.52, mono.height + 0.04, mono.z + mono.depth * 0.52);
  const mCrown1 = proj(mono.x + mono.width * 0.52, mono.height + 0.04, mono.z + mono.depth * 0.52);
  monoG.moveTo(mCrown0.x, mCrown0.y).lineTo(mCrown1.x, mCrown1.y).stroke({ color: 0x8cd8ff, width: 3 });

  // Vertical glowing ice-violet fissures running down the South face
  const fissureG = new Graphics();
  monoCont.addChild(monoG);
  monoCont.addChild(fissureG);

  const monoTitle = makePlaceText("THE VOID", 0x8cd8ff, 11, true);
  const monoTitleP = proj(mono.x, mono.height - 0.65, mono.z + 0.3);
  monoTitle.position.set(monoTitleP.x, monoTitleP.y);
  monoCont.addChild(monoTitle);

  const monoFaceText = new Text({
    text: "Fomalhaute's log\nReading…",
    style: new TextStyle({
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
      fontSize: 8,
      fontWeight: "600",
      fill: 0xb9cced,
      stroke: { color: 0x04050a, width: 2.5 },
      wordWrap: true,
      wordWrapWidth: 96,
      align: "center",
    }),
  });
  monoFaceText.anchor.set(0.5, 0.5);
  monoFaceText.roundPixels = true;
  const monoFaceP = proj(mono.x, 3.1, mono.z + 0.35);
  monoFaceText.position.set(monoFaceP.x, monoFaceP.y);
  monoCont.addChild(monoFaceText);

  entityLayer.addChild(monoCont);
  const monoBox = boundsFromPoints(monoPts, 8, 8);
  occluders.push({
    id: "void_monolith",
    container: monoCont,
    depth: worldDepth(mono.x, mono.z),
    bounds: monoBox,
    interactiveHint: {
      title: "The Void Monolith",
      subtitle: "Fomalhaute's global on-chain log · Click or [E] to read",
      worldX: 0,
      worldZ: -1.4,
    },
    currentAlpha: 1,
  });

  // 3. The Seal Pedestal (`(-5.6, 1.2)`) with rotating 9-symbol ouroboros ring
  const sealCont = new Container();
  sealCont.zIndex = Math.round(worldDepth(spec.seal.x, spec.seal.z) * 100);
  const sealBaseG = new Graphics();
  const sealBaseP = proj(spec.seal.x, 0, spec.seal.z);
  const sealTopP = proj(spec.seal.x, 1.15, spec.seal.z);
  sealBaseG.ellipse(sealBaseP.x, sealBaseP.y, 10, 5).fill(0x281e47).stroke({ color: 0x9f8cff, width: 1.5 });
  sealBaseG.moveTo(sealBaseP.x, sealBaseP.y).lineTo(sealTopP.x, sealTopP.y).stroke({ color: 0x6f5bc2, width: 5 });
  sealCont.addChild(sealBaseG);

  const sealRingG = new Graphics();
  const sealRingCenter = proj(spec.seal.x, 1.85, spec.seal.z);
  sealRingG.position.set(sealRingCenter.x, sealRingCenter.y);
  sealCont.addChild(sealRingG);

  const sealLab = makePlaceText("THE SEAL", 0xc0b3ff, 9, true);
  sealLab.position.set(sealRingCenter.x, sealRingCenter.y - 20);
  sealCont.addChild(sealLab);
  entityLayer.addChild(sealCont);
  const sealBox = boundsFromPoints(
    [
      { x: sealRingCenter.x - 18, y: sealRingCenter.y - 24 },
      { x: sealRingCenter.x + 18, y: sealBaseP.y + 8 },
    ],
    6,
    6,
  );

  // 4. Seven Scenes Terminal Slab (`(5.6, 1.2)`)
  const term = spec.terminal;
  const termCont = new Container();
  termCont.zIndex = Math.round(worldDepth(term.x, term.z) * 100);
  const termG = new Graphics();
  const termPts = drawAxisBox(termG, {
    x0: term.x - 0.45,
    x1: term.x + 0.45,
    z0: term.z - 0.24,
    z1: term.z + 0.24,
    y0: 0,
    y1: 1.38,
    topColor: 0x261d40,
    southColor: 0x161029,
    eastColor: 0x0e0a1c,
    strokeColor: 0xc46bff,
    strokeAlpha: 0.85,
  });
  const scrP = proj(term.x, 0.96, term.z + 0.26);
  termG.rect(scrP.x - 8, scrP.y - 6, 16, 10).fill({ color: 0xc46bff, alpha: 0.78 });
  termCont.addChild(termG);

  const termLab = makePlaceText("SEVEN SCENES", 0xd59cff, 9, true);
  const termLabP = proj(term.x, 1.85, term.z);
  termLab.position.set(termLabP.x, termLabP.y);
  termCont.addChild(termLab);
  entityLayer.addChild(termCont);
  const termBox = boundsFromPoints(termPts, 8, 10);

  // 5. 6 Rim Speaker Echoes (`r = 7.4 m`)
  const echoNodes: Array<{
    readonly spot: (typeof spec.echoSpots)[number];
    readonly container: Container;
    readonly sprite: Sprite;
    readonly label: Text;
  }> = [];

  for (const spot of spec.echoSpots) {
    const cont = new Container();
    const p = proj(spot.x, 0, spot.z);
    cont.position.set(p.x, p.y);
    cont.zIndex = Math.round(worldDepth(spot.x, spot.z) * 100);

    const plinth = new Graphics();
    plinth.ellipse(0, 0, 10, 5).fill({ color: 0x9b7cff, alpha: 0.18 }).stroke({ color: 0x9b7cff, width: 1.2, alpha: 0.55 });
    cont.addChild(plinth);

    const spr = new Sprite();
    spr.anchor.set(AVATAR_ANCHOR_X, AVATAR_ANCHOR_Y);
    spr.scale.set(ART_PIXEL_SCALE * 0.92);
    spr.alpha = 0.74;
    spr.visible = false;
    spr.roundPixels = true;
    cont.addChild(spr);

    const label = makePlaceText("", 0xd8ccff, 8, true);
    label.position.set(0, -52);
    label.visible = false;
    cont.addChild(label);

    entityLayer.addChild(cont);
    echoNodes.push({ spot, container: cont, sprite: spr, label });
  }

  // 6. 3 Slowly Orbiting On-Chain Message Rings (`r = 12.5, 19.0, 27.0 m`)
  const orbitRoot = new Container();
  overheadLayer.addChild(orbitRoot);
  let orbitPlaques: OrbitPlaque[] = [];
  let spin = 0;

  const rebuildOrbitRings = (lines: readonly ChainChatLine[]): void => {
    for (const old of orbitRoot.removeChildren()) {
      old.destroy({ children: true });
    }
    orbitPlaques = [];

    const newest = [...lines.slice(-24)].reverse();
    let idx = 0;
    for (let ringIdx = 0; ringIdx < spec.orbitRings.length; ringIdx++) {
      const ring = spec.orbitRings[ringIdx]!;
      for (let k = 0; k < ring.maxLines; k++) {
        if (idx >= newest.length) return;
        const line = newest[idx]!;
        const baseAngle = (TAU * k) / ring.maxLines + ringIdx * 0.4;
        const baseAlpha = clamp(0.95 - idx / 28.0, 0.34, 0.95);
        const badge = line.badge === "og" ? " ✓" : line.badge === "imposter" ? " ⚠" : "";
        const labelStr = `${line.name || "?"}${badge}\n${clipText(line.text, 44)}\nblk ${formatDecimalGroup(BigInt(Math.max(0, line.block)))}`;

        const plaque = new Container();
        const txt = new Text({
          text: labelStr,
          style: new TextStyle({
            fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
            fontSize: ringIdx === 0 ? 9 : ringIdx === 1 ? 8.5 : 8,
            fontWeight: "600",
            fill: ringIdx === 0 ? 0xe7dfff : 0xbdaee8,
            wordWrap: true,
            wordWrapWidth: 164,
            align: "center",
            lineHeight: 12,
          }),
        });
        txt.anchor.set(0.5, 0.5);
        txt.roundPixels = true;

        const w = Math.max(82, Math.round(txt.width) + 14);
        const h = Math.max(32, Math.round(txt.height) + 10);
        const bg = new Graphics();
        bg.roundRect(-w * 0.5, -h * 0.5, w, h, 4)
          .fill({ color: 0x0b0718, alpha: 0.78 })
          .stroke({ color: ringIdx === 0 ? 0xa38cff : 0x6752a8, width: 1.1, alpha: 0.72 });
        plaque.addChild(bg);
        plaque.addChild(txt);
        plaque.alpha = baseAlpha;
        orbitRoot.addChild(plaque);

        orbitPlaques.push({
          container: plaque,
          ringRadius: ring.radius,
          ringHeight: ring.height,
          baseAngle,
          baseAlpha,
        });
        idx += 1;
      }
    }
  };

  const xrayTint: readonly [number, number, number] = [188, 160, 255];

  const applyChainFeed = (feed: RoomFeedState): void => {
    if (feed.status === "loading") {
      monoFaceText.text = "Fomalhaute's log\nReading…";
      monoFaceText.style.fill = 0x9aaad0;
      rebuildOrbitRings([]);
    } else if (feed.status === "error") {
      monoFaceText.text = "Fomalhaute's log\n— (RPC offline)";
      monoFaceText.style.fill = 0xd99b66;
      rebuildOrbitRings([]);
    } else if (feed.lines.length === 0) {
      monoFaceText.text = "Fomalhaute's log\nNo lines in range";
      monoFaceText.style.fill = 0x9aaad0;
      rebuildOrbitRings([]);
    } else {
      const latest = feed.lines[feed.lines.length - 1]!;
      monoFaceText.text = `${latest.name || "?"}:\n${clipText(latest.text, 56)}\nblk ${latest.block}`;
      monoFaceText.style.fill = 0xdbeafe;
      rebuildOrbitRings(feed.lines);
    }

    // Populate the 6 rim speaker echoes from real Void voices
    const speakers = extractEchoSpeakers(feed.lines, echoNodes.length);
    for (let i = 0; i < echoNodes.length; i++) {
      const node = echoNodes[i]!;
      const sp = speakers[i];
      if (!sp) {
        node.sprite.visible = false;
        node.label.visible = false;
        continue;
      }
      const pair = spriteFactory.getTextures(
        {
          body: sp.body,
          outfit: sp.outfit,
          outfitSeed: sp.outfitSeed,
          head: sp.head,
          accessories: [],
        },
        wireYawToIsoFacing(node.spot.wireYaw),
        "idle",
        0,
        xrayTint,
      );
      node.sprite.texture = pair.sprite;
      node.sprite.visible = true;
      node.label.text = `${sp.name}${sp.badge === "og" ? " ✓" : sp.badge === "imposter" ? " ⚠" : ""}`;
      node.label.style.fill = sp.colorHex;
      node.label.visible = true;
    }
  };

  return {
    occluders,
    ownedTextures,
    update: (dt, elapsed) => {
      spin += dt * 0.025;

      // Orbit the 3 rings of real Fomalhaute on-chain messages around the Void disc
      for (let i = 0; i < orbitPlaques.length; i++) {
        const pl = orbitPlaques[i]!;
        const a = pl.baseAngle + spin;
        const wx = Math.cos(a) * pl.ringRadius;
        const wz = Math.sin(a) * pl.ringRadius;
        const wy = pl.ringHeight + 0.4 * Math.sin(a * 3.0);
        const pt = proj(wx, wy, wz);
        pl.container.position.set(pt.x, pt.y);
        // Slightly dimmer when drifting directly across the front foreground so player stays readable
        const frontDim = wx + wz > 12 ? 0.65 : 1.0;
        pl.container.alpha = pl.baseAlpha * frontDim;
      }

      // Rotating 9-symbol Seal ouroboros ring
      sealRingG.clear();
      sealRingG.circle(0, 0, 12).stroke({ color: 0xa48cff, width: 2, alpha: 0.9 });
      for (let i = 0; i < 9; i++) {
        const a = (TAU * i) / 9 + spin * 4.0;
        const nx = Math.round(Math.cos(a) * 12);
        const ny = Math.round(Math.sin(a) * 12);
        sealRingG.rect(nx - 1, ny - 1, 3, 3).fill(i % 3 === 0 ? 0x8cd8ff : 0xd0beff);
      }

      // Monolith glowing ice fissures pulse
      fissureG.clear();
      const pulse = 0.45 + 0.35 * Math.sin(elapsed * 1.9);
      const f0 = proj(mono.x - 0.55, 0.6, mono.z + 0.28);
      const f1 = proj(mono.x - 0.45, 5.2, mono.z + 0.28);
      const f2 = proj(mono.x + 0.55, 0.8, mono.z + 0.28);
      const f3 = proj(mono.x + 0.48, 5.0, mono.z + 0.28);
      fissureG.moveTo(f0.x, f0.y).lineTo(f1.x, f1.y).stroke({ color: 0x8cd8ff, width: 1.5, alpha: pulse });
      fissureG.moveTo(f2.x, f2.y).lineTo(f3.x, f3.y).stroke({ color: 0xb08aff, width: 1.5, alpha: pulse });

      // Upward drifting abyssal motes
      motesG.clear();
      for (const m of motesData) {
        const rise = ((elapsed * m.speed + m.phase) % 140) - 40;
        const alpha = 0.22 + 0.45 * (1 - Math.abs(rise - 30) / 80);
        motesG.rect(m.x, Math.round(m.y - rise), 2, 2).fill({ color: m.col, alpha: clamp(alpha, 0.08, 0.65) });
      }
    },
    setChainFeed: applyChainFeed,
    hitTestInteractive: (sx, sy): InteriorClickTarget | null => {
      if (hitBox(monoBox, sx, sy)) return "void_monolith";
      if (hitBox(sealBox, sx, sy)) return "void_seal";
      if (hitBox(termBox, sx, sy)) return "void_terminal";
      return null;
    },
  };
}
