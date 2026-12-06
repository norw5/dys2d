/**
 * Isometric 2.5D Pixel-Art Outer Sites, Streetlamps & Border Force Field Gates (PixiJS v8).
 *
 * Renders the full 724 m territory beyond the Core Plaza:
 *  - Crisp flat circular terrace pads & glowing rims on `groundEffectsLayer`
 *  - Affection Fair (Tier 0 Surveyed Lot -> Tier 1 Night Market + Orbital Carousel
 *    -> Tier 2 Fairground + animated Ferris Wheel & Drop Tower -> Tier 3 Grand Fair + Upsilon Rocket)
 *  - Garage Vehicle Pad (5 fanned bays: Rover, Hoverbike, Skimmer, Hopper, Crawler)
 *  - Tier-Responsive Skyline Landmark Supertall (Tier 2 Sky Inn, Tier 3 Grand Hotel,
 *    Tier 4 Twisted Supertall, Tier 5 Capital Burj spire + glass lift + Landing Ring)
 *  - Swap Hall (Tier 0 Surveyed Lot -> Tier 1+ curved-glass PulseX pavilion + SWAP pylon)
 *  - Road Streetlamps (low marker posts Tier 0–1, lit 5.5 m lamps Tier >= 2)
 *  - N/E/S/W Border Force Field Gates at ±358 m tinted in each neighbour's real DeepField color
 */

import { Container, Graphics } from "pixi.js";
import type { CoreLayout } from "@/world/coreLayout";
import { DeepField, TAU } from "@/world/deepField";
import { clamp } from "@/world/heightfield";
import {
  BORDER_GATE_DIST_M,
  BORDER_SIDES,
  BORDER_SIDE_NAMES,
  borderOutward,
  formatQingDisplayName,
  type TerritoryNeighbours,
} from "@/world/neighbours";
import type { TerritoryRoadNetwork } from "@/world/roads";
import {
  SWAP_HALL_BACK,
  SWAP_HALL_BULGE,
  SWAP_HALL_DOOR_HALF,
  SWAP_HALL_H,
  SWAP_HALL_SIDE_FRONT,
  SWAP_HALL_W,
  type FairSiteResolved,
  type GarageSiteResolved,
  type LandmarkSiteResolved,
  type RingSiteResolved,
  type SwapHallSiteResolved,
  type TerraceFootprint,
  type TerritorySites,
  type VehicleKind,
} from "@/world/sites";
import {
  boundsFromPoints,
  drawIsoBox,
  drawIsoCylinder,
  makeWorldLabel,
  mixHex,
  proj,
  scaleColor,
  type OccluderItem,
  type Pt2,
} from "./buildings";
import { ELEV_SCALE, worldDepth } from "./projection";

export interface BuiltOuterWorld {
  readonly occluders: OccluderItem[];
  readonly update: (dt: number, elapsed: number) => void;
}

const GOLD = 0xffd27a;
const ICE = 0xa8e6ff;

/** Compresses extreme 100–600 m supertall heights smoothly so spires shine on screen. */
function visualTowerH(metres: number): number {
  if (metres <= 56) return metres;
  return 56 + Math.pow(metres - 56, 0.66) * 1.85;
}

function drawProjectedDisc(
  g: Graphics,
  cx: number,
  cz: number,
  y: number,
  radius: number,
  refY: number,
  segments: number,
  fillCol: number,
  fillAlpha: number,
  strokeCol?: number,
  strokeW: number = 2,
  strokeAlpha: number = 0.9,
): void {
  const flat: number[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (TAU * i) / segments;
    const p = proj(cx + Math.cos(a) * radius, y, cz + Math.sin(a) * radius, refY);
    flat.push(p.x, p.y);
  }
  const poly = g.poly(flat);
  if (fillAlpha > 0) {
    poly.fill({ color: fillCol, alpha: fillAlpha });
  }
  if (strokeCol !== undefined) {
    poly.stroke({ color: strokeCol, width: strokeW, alpha: strokeAlpha });
  }
}

function drawTerraceBasePad(
  terrace: TerraceFootprint,
  refY: number,
  primary: number,
  groundEffectsLayer: Container,
): void {
  const g = new Graphics();
  const baseFill = mixHex(0x161c2a, primary, 0.08);
  const innerFill = mixHex(0x1c2436, primary, 0.1);
  const rimCol = terrace.kind === "ring" ? GOLD : mixHex(primary, 0xe8f6ff, 0.35);

  // Subtle embankment drop ring slightly beneath terrace edge
  drawProjectedDisc(
    g,
    terrace.x,
    terrace.z,
    terrace.terraceY - 0.35,
    terrace.radius + 1.2,
    refY,
    40,
    0x090c16,
    0.72,
  );
  // Flat engineered terrace top
  drawProjectedDisc(
    g,
    terrace.x,
    terrace.z,
    terrace.terraceY,
    terrace.radius,
    refY,
    48,
    baseFill,
    0.92,
    rimCol,
    2.2,
    0.88,
  );
  // Subtle inner architectural ring
  drawProjectedDisc(
    g,
    terrace.x,
    terrace.z,
    terrace.terraceY + 0.02,
    terrace.radius * 0.72,
    refY,
    36,
    innerFill,
    0.42,
    rimCol,
    1.2,
    0.32,
  );

  groundEffectsLayer.addChild(g);
}

// --- 1. Affection Fair (FairSite) --------------------------------------------

const FAIR_UX = -0.78086;
const FAIR_UZ = 0.62469;
const FAIR_VX = 0.62469;
const FAIR_VZ = 0.78086;

function fairPoint(fair: FairSiteResolved, s: number, w: number): { readonly x: number; readonly z: number } {
  return {
    x: fair.x + FAIR_UX * s + FAIR_VX * w,
    z: fair.z + FAIR_UZ * s + FAIR_VZ * w,
  };
}

function buildAffectionFair(
  fair: FairSiteResolved,
  refY: number,
  primary: number,
  secondary: number,
  groundEffectsLayer: Container,
  entityLayer: Container,
  occluders: OccluderItem[],
  updaters: Array<(dt: number, t: number) => void>,
): void {
  const baseY = fair.terraceY;

  // Boardwalk midway & central plaza pavers on ground layer (Tier >= 1)
  if (fair.fairTier >= 1) {
    const gPad = new Graphics();
    const bwPts: number[] = [];
    for (const [s, w] of [
      [-34, -4.0],
      [-34, 4.0],
      [0, 4.0],
      [0, -4.0],
    ] as const) {
      const pt = fairPoint(fair, s, w);
      const sp = proj(pt.x, baseY + 0.03, pt.z, refY);
      bwPts.push(sp.x, sp.y);
    }
    gPad
      .poly(bwPts)
      .fill({ color: 0x262938, alpha: 0.9 })
      .stroke({ color: GOLD, width: 1.5, alpha: 0.55 });
    drawProjectedDisc(gPad, fair.x, fair.z, baseY + 0.04, 13.5, refY, 36, 0x232a3c, 0.92, GOLD, 1.8, 0.75);
    groundEffectsLayer.addChild(gPad);
  }

  // Tier 0: Surveyed Lot (stakes, tape, work floodlight & sign)
  if (fair.fairTier === 0) {
    const cont = new Container();
    cont.zIndex = Math.round(worldDepth(fair.x, fair.z) * 100);
    const g = new Graphics();
    const stakePts: Pt2[] = [];
    for (let i = 0; i < 8; i++) {
      const a = (TAU * i) / 8;
      const sx = fair.x + Math.cos(a) * 24;
      const sz = fair.z + Math.sin(a) * 24;
      const bot = proj(sx, baseY, sz, refY);
      const top = proj(sx, baseY + 1.5, sz, refY);
      stakePts.push(top);
      g.moveTo(bot.x, bot.y).lineTo(top.x, top.y).stroke({ color: GOLD, width: 2.5 });
      g.circle(top.x, top.y, 2.5).fill(0xfff2c2);
    }
    for (let i = 0; i < 8; i++) {
      const p0 = stakePts[i]!;
      const p1 = stakePts[(i + 1) % 8]!;
      g.moveTo(p0.x, p0.y).lineTo(p1.x, p1.y).stroke({ color: primary, width: 1.5, alpha: 0.72 });
    }
    // Work floodlight mast at center
    const mastPts = drawIsoCylinder(g, {
      cx: fair.x,
      cz: fair.z,
      baseY,
      bottomR: 0.35,
      topR: 0.2,
      height: 7.0,
      sides: 6,
      refY,
      baseColor: 0x3b4458,
      topColor: GOLD,
    });
    const signP = proj(fair.x, baseY + 8.4, fair.z, refY);
    const label = makeWorldLabel("AFFECTION FAIR · SURVEYED LOT\nOpens at Settlement development", GOLD, 10, true);
    label.position.set(signP.x, signP.y);
    cont.addChild(g, label);
    entityLayer.addChild(cont);
    occluders.push({
      id: "fair_survey_lot",
      container: cont,
      depth: worldDepth(fair.x, fair.z),
      bounds: boundsFromPoints([...mastPts, signP], 20, 12),
      interactiveHint: {
        title: "Affection Fair · Surveyed Lot",
        subtitle: "Grow this QING to Settlement (Tier II) to open the Night Market",
        worldX: fair.x,
        worldZ: fair.z,
      },
      currentAlpha: 1,
    });
    return;
  }

  // Tier >= 1: Entrance Arch at s = -34
  {
    const archC = fairPoint(fair, -34, 0);
    const archL = fairPoint(fair, -34, -5.4);
    const archR = fairPoint(fair, -34, 5.4);
    const cont = new Container();
    const depth = worldDepth(archC.x, archC.z);
    cont.zIndex = Math.round(depth * 100);
    const g = new Graphics();

    const pL = drawIsoCylinder(g, {
      cx: archL.x,
      cz: archL.z,
      baseY,
      bottomR: 0.7,
      topR: 0.5,
      height: 8.2,
      sides: 8,
      refY,
      baseColor: 0x9e1830,
      topColor: GOLD,
    });
    const pR = drawIsoCylinder(g, {
      cx: archR.x,
      cz: archR.z,
      baseY,
      bottomR: 0.7,
      topR: 0.5,
      height: 8.2,
      sides: 8,
      refY,
      baseColor: 0x9e1830,
      topColor: GOLD,
    });
    const tL = proj(archL.x, baseY + 8.2, archL.z, refY);
    const tM = proj(archC.x, baseY + 10.6, archC.z, refY);
    const tR = proj(archR.x, baseY + 8.2, archR.z, refY);
    g.moveTo(tL.x, tL.y)
      .quadraticCurveTo(tM.x, tM.y - 10, tR.x, tR.y)
      .stroke({ color: GOLD, width: 4, alpha: 0.95 });
    g.moveTo(tL.x, tL.y + 5)
      .quadraticCurveTo(tM.x, tM.y - 4, tR.x, tR.y + 5)
      .stroke({ color: 0xff4f8b, width: 2, alpha: 0.9 });

    const sign = makeWorldLabel(
      `AFFECTION FAIR · ${fair.fairTierName.toUpperCase()}`,
      GOLD,
      11,
      true,
    );
    sign.position.set(tM.x, tM.y - 14);
    cont.addChild(g, sign);
    entityLayer.addChild(cont);

    occluders.push({
      id: "fair_arch",
      container: cont,
      depth,
      bounds: boundsFromPoints([...pL, ...pR, tM], 10, 14),
      interactiveHint: {
        title: `Affection Fair · ${fair.fairTierName}`,
        subtitle: "Midway games, Orbital Carousel & rides",
        worldX: archC.x,
        worldZ: archC.z,
      },
      currentAlpha: 1,
    });
  }

  // Tier >= 1: Colorful Midway Carnival Stalls along the boardwalk
  const stallPalette: readonly [number, number][] = [
    [0xc8264c, 0xffd27a],
    [0x2482c8, 0x9ce8ff],
    [0x8636b8, 0xff9ad5],
    [0x1f8e6a, 0xa8f5d4],
  ];
  const stallPositions: readonly [number, number][] =
    fair.fairTier >= 2
      ? [
          [-26, -7.8],
          [-18, -7.8],
          [-26, 7.8],
          [-18, 7.8],
        ]
      : [
          [-22, -7.8],
          [-22, 7.8],
        ];
  for (let i = 0; i < stallPositions.length; i++) {
    const [s, w] = stallPositions[i]!;
    const pos = fairPoint(fair, s, w);
    const [tentCol, trimCol] = stallPalette[i % stallPalette.length]!;
    const cont = new Container();
    const depth = worldDepth(pos.x, pos.z);
    cont.zIndex = Math.round(depth * 100);
    const g = new Graphics();

    const boxPts = drawIsoBox(g, {
      cx: pos.x,
      cz: pos.z,
      baseY,
      width: 4.8,
      depth: 3.4,
      height: 2.9,
      fwdX: w < 0 ? FAIR_VX : -FAIR_VX,
      fwdZ: w < 0 ? FAIR_VZ : -FAIR_VZ,
      refY,
      topColor: tentCol,
      sideColorA: 0x2a2434,
      sideColorB: 0x1a1724,
    });
    // Striped peaked carnival canopy roof
    const apex = proj(pos.x, baseY + 4.9, pos.z, refY);
    const c0 = proj(pos.x - 2.6, baseY + 2.9, pos.z - 2.2, refY);
    const c1 = proj(pos.x + 2.6, baseY + 2.9, pos.z - 2.2, refY);
    const c2 = proj(pos.x + 2.6, baseY + 2.9, pos.z + 2.2, refY);
    const c3 = proj(pos.x - 2.6, baseY + 2.9, pos.z + 2.2, refY);
    g.poly([c0.x, c0.y, c1.x, c1.y, apex.x, apex.y]).fill(tentCol).stroke({ color: 0x090b12, width: 1 });
    g.poly([c1.x, c1.y, c2.x, c2.y, apex.x, apex.y]).fill(trimCol).stroke({ color: 0x090b12, width: 1 });
    g.poly([c2.x, c2.y, c3.x, c3.y, apex.x, apex.y]).fill(scaleColor(tentCol, 0.85)).stroke({ color: 0x090b12, width: 1 });
    g.poly([c3.x, c3.y, c0.x, c0.y, apex.x, apex.y]).fill(scaleColor(trimCol, 0.85)).stroke({ color: 0x090b12, width: 1 });
    g.circle(apex.x, apex.y - 2, 2.2).fill(GOLD);

    cont.addChild(g);
    entityLayer.addChild(cont);
    occluders.push({
      id: `fair_stall_${i}`,
      container: cont,
      depth,
      bounds: boundsFromPoints([...boxPts, apex], 4, 4),
      currentAlpha: 1,
    });
  }

  // Tier >= 1: Animated Orbital Carousel at Fair Center (0, 0)
  {
    const cont = new Container();
    const depth = worldDepth(fair.x, fair.z);
    cont.zIndex = Math.round(depth * 100);
    const staticG = new Graphics();
    const animG = new Graphics();

    const basePts = drawIsoCylinder(staticG, {
      cx: fair.x,
      cz: fair.z,
      baseY,
      bottomR: 5.2,
      topR: 5.0,
      height: 0.6,
      sides: 12,
      refY,
      baseColor: 0x3a2a4a,
      topColor: 0x4c3560,
      trimColor: GOLD,
    });
    drawIsoCylinder(staticG, {
      cx: fair.x,
      cz: fair.z,
      baseY: baseY + 0.6,
      bottomR: 1.0,
      topR: 0.85,
      height: 4.8,
      sides: 8,
      refY,
      baseColor: 0xb63258,
      topColor: GOLD,
      trimColor: GOLD,
    });

    // Conical striped carousel canopy
    const roofPts: Pt2[] = [];
    const apex = proj(fair.x, baseY + 8.6, fair.z, refY);
    for (let i = 0; i < 12; i++) {
      const a0 = (TAU * i) / 12;
      const a1 = (TAU * (i + 1)) / 12;
      const p0 = proj(fair.x + Math.cos(a0) * 5.6, baseY + 5.2, fair.z + Math.sin(a0) * 5.6, refY);
      const p1 = proj(fair.x + Math.cos(a1) * 5.6, baseY + 5.2, fair.z + Math.sin(a1) * 5.6, refY);
      roofPts.push(p0);
      const col = i % 2 === 0 ? 0xd93860 : 0xffd27a;
      staticG
        .poly([p0.x, p0.y, p1.x, p1.y, apex.x, apex.y])
        .fill(col)
        .stroke({ color: 0x0b0e18, width: 1 });
    }
    staticG.circle(apex.x, apex.y - 3, 3.5).fill(0xfff5d0);

    const lab = makeWorldLabel("ORBITAL CAROUSEL", 0xffdf99, 9, true);
    lab.position.set(apex.x, apex.y - 12);

    cont.addChild(staticG, animG, lab);
    entityLayer.addChild(cont);

    const podCols = [0x6ef2ff, 0xff75b5, 0xffd27a, 0x80ffaa, 0xc09eff, 0xff9b66];
    updaters.push((_dt, t) => {
      animG.clear();
      for (let i = 0; i < 6; i++) {
        const a = t * 0.75 + (TAU * i) / 6;
        const bob = 1.7 + 0.55 * Math.sin(t * 2.6 + i * 1.1);
        const px = fair.x + Math.cos(a) * 3.7;
        const pz = fair.z + Math.sin(a) * 3.7;
        const poleTop = proj(px, baseY + 5.1, pz, refY);
        const poleBot = proj(px, baseY + 0.65, pz, refY);
        const pod = proj(px, baseY + bob, pz, refY);
        animG.moveTo(poleBot.x, poleBot.y).lineTo(poleTop.x, poleTop.y).stroke({ color: GOLD, width: 1.5, alpha: 0.75 });
        animG.rect(pod.x - 4, pod.y - 4, 8, 6).fill(podCols[i % podCols.length]!).stroke({ color: 0x090c14, width: 1 });
      }
    });

    occluders.push({
      id: "fair_carousel",
      container: cont,
      depth,
      bounds: boundsFromPoints([...basePts, ...roofPts, apex], 6, 8),
      interactiveHint: {
        title: "Orbital Carousel",
        subtitle: "Affection Fair · Centre Plaza",
        worldX: fair.x,
        worldZ: fair.z,
      },
      currentAlpha: 1,
    });
  }

  // Tier >= 2: Animated Rho Ferris Wheel + Pi Drop Tower
  if (fair.fairTier >= 2) {
    // Rho Ferris Wheel at s = -3, w = -24
    const wf = fairPoint(fair, -3.0, -24.0);
    const wCont = new Container();
    const wDepth = worldDepth(wf.x, wf.z);
    wCont.zIndex = Math.round(wDepth * 100);
    const frameG = new Graphics();
    const wheelG = new Graphics();

    const hubH = 17.5;
    const wheelR = 13.5;
    const hub = proj(wf.x, baseY + hubH, wf.z, refY);
    const legOffsets: readonly [number, number][] = [
      [-4.2, -3.6],
      [4.2, -3.6],
      [-4.2, 3.6],
      [4.2, 3.6],
    ];
    const legPts: Pt2[] = [hub];
    for (const [lx, lz] of legOffsets) {
      const foot = proj(wf.x + lx, baseY, wf.z + lz, refY);
      legPts.push(foot);
      frameG.moveTo(foot.x, foot.y).lineTo(hub.x, hub.y).stroke({ color: 0x7b89a8, width: 3.5 });
      frameG.moveTo(foot.x, foot.y).lineTo(hub.x, hub.y).stroke({ color: 0xd0dbf2, width: 1.2, alpha: 0.7 });
    }
    const wLab = makeWorldLabel("RHO FERRIS WHEEL", mixHex(primary, 0xffffff, 0.4), 10, true);
    wLab.position.set(hub.x, hub.y - wheelR * ELEV_SCALE * 0.85 - 14);
    wCont.addChild(frameG, wheelG, wLab);
    entityLayer.addChild(wCont);

    // Wheel plane runs along midway U vector for dramatic isometric visibility
    const gondolaCols = [0xff5e8e, 0x62e6ff, 0xffd27a, 0x99ff99, 0xc78cff, 0xff9f59];
    updaters.push((_dt, t) => {
      wheelG.clear();
      const spin = t * 0.32;
      const rimPts: Pt2[] = [];
      for (let i = 0; i < 12; i++) {
        const a = spin + (TAU * i) / 12;
        const ca = Math.cos(a) * wheelR;
        const sa = Math.sin(a) * wheelR;
        const gx = wf.x + FAIR_UX * ca;
        const gz = wf.z + FAIR_UZ * ca;
        const gy = baseY + hubH + sa;
        const pt = proj(gx, gy, gz, refY);
        rimPts.push(pt);
        // Spoke
        wheelG.moveTo(hub.x, hub.y).lineTo(pt.x, pt.y).stroke({ color: primary, width: 1.5, alpha: 0.72 });
      }
      // Outer glowing rim polygon
      const rimFlat: number[] = [];
      for (const p of rimPts) rimFlat.push(p.x, p.y);
      wheelG.poly(rimFlat).stroke({ color: GOLD, width: 3, alpha: 0.95 });
      wheelG.poly(rimFlat).stroke({ color: 0xffffff, width: 1, alpha: 0.65 });

      // Gondola cabins hanging upright at every spoke vertex
      for (let i = 0; i < rimPts.length; i++) {
        const p = rimPts[i]!;
        const col = gondolaCols[i % gondolaCols.length]!;
        wheelG.moveTo(p.x, p.y).lineTo(p.x, p.y + 4).stroke({ color: 0xd0d8e8, width: 1.5 });
        wheelG.rect(p.x - 5, p.y + 4, 10, 7).fill(col).stroke({ color: 0x080b14, width: 1.5 });
        wheelG.rect(p.x - 3, p.y + 5, 6, 3).fill(0xfff5d6);
      }
      // Glowing hub medallion
      wheelG.circle(hub.x, hub.y, 7).fill(0x1b2133).stroke({ color: GOLD, width: 2.5 });
      wheelG.circle(hub.x, hub.y, 3).fill(mixHex(secondary, 0xffffff, 0.3));
    });

    occluders.push({
      id: "fair_ferris_wheel",
      container: wCont,
      depth: wDepth,
      bounds: boundsFromPoints(
        [
          ...legPts,
          { x: hub.x - 140, y: hub.y - 190 },
          { x: hub.x + 140, y: hub.y + 90 },
        ],
        8,
        8,
      ),
      interactiveHint: {
        title: "Rho Ferris Wheel",
        subtitle: "Affection Fair · Town+ attraction",
        worldX: wf.x,
        worldZ: wf.z,
      },
      currentAlpha: 1,
    });

    // Pi Drop Tower at s = -1, w = +22.5
    const df = fairPoint(fair, -1.0, 22.5);
    const dCont = new Container();
    const dDepth = worldDepth(df.x, df.z);
    dCont.zIndex = Math.round(dDepth * 100);
    const towerG = new Graphics();
    const carG = new Graphics();

    const dtH = 26.0;
    const tPts = drawIsoCylinder(towerG, {
      cx: df.x,
      cz: df.z,
      baseY,
      bottomR: 1.8,
      topR: 1.15,
      height: dtH,
      sides: 6,
      refY,
      baseColor: 0x2b344c,
      topColor: 0xff5a7a,
      trimColor: GOLD,
    });
    const dtTop = proj(df.x, baseY + dtH + 1.5, df.z, refY);
    const dtLab = makeWorldLabel("PI DROP TOWER", 0xff94b0, 9, true);
    dtLab.position.set(dtTop.x, dtTop.y - 8);
    dCont.addChild(towerG, carG, dtLab);
    entityLayer.addChild(dCont);

    updaters.push((_dt, t) => {
      carG.clear();
      const cycle = (t % 7.5) / 7.5;
      let frac: number;
      if (cycle < 0.62) {
        frac = cycle / 0.62; // slow climb
      } else if (cycle < 0.78) {
        frac = 1.0; // tense pause at summit
      } else {
        const drop = (cycle - 0.78) / 0.22;
        frac = Math.max(0, 1.0 - drop * drop); // thrilling freefall drop!
      }
      const cy = baseY + 1.4 + frac * (dtH - 3.6);
      const cp = proj(df.x, cy, df.z, refY);
      carG
        .ellipse(cp.x, cp.y, 26, 11)
        .fill({ color: 0xff4f7b, alpha: 0.92 })
        .stroke({ color: GOLD, width: 2 });
    });

    occluders.push({
      id: "fair_drop_tower",
      container: dCont,
      depth: dDepth,
      bounds: boundsFromPoints([...tPts, dtTop], 14, 10),
      interactiveHint: {
        title: "Pi Drop Tower",
        subtitle: "26 m vertical drop ride",
        worldX: df.x,
        worldZ: df.z,
      },
      currentAlpha: 1,
    });
  }

  // Tier >= 3 (Grand Fair): Upsilon Rocket on its launch pad at s = 27, w = 12
  if (fair.fairTier >= 3) {
    const rf = fairPoint(fair, 27.0, 12.0);
    const rCont = new Container();
    const rDepth = worldDepth(rf.x, rf.z);
    rCont.zIndex = Math.round(rDepth * 100);
    const rG = new Graphics();
    const glowG = new Graphics();

    const padPts = drawIsoCylinder(rG, {
      cx: rf.x,
      cz: rf.z,
      baseY,
      bottomR: 4.6,
      topR: 4.0,
      height: 0.9,
      sides: 8,
      refY,
      baseColor: 0x262c3d,
      topColor: 0x353f57,
      trimColor: ICE,
    });
    // 4 retro rocket fins
    for (let i = 0; i < 4; i++) {
      const a = (TAU * i) / 4 + Math.PI / 4;
      const fx = rf.x + Math.cos(a) * 2.5;
      const fz = rf.z + Math.sin(a) * 2.5;
      const p0 = proj(rf.x + Math.cos(a) * 1.1, baseY + 6.5, rf.z + Math.sin(a) * 1.1, refY);
      const p1 = proj(fx, baseY + 1.1, fz, refY);
      const p2 = proj(rf.x + Math.cos(a) * 1.1, baseY + 1.1, rf.z + Math.sin(a) * 1.1, refY);
      rG.poly([p0.x, p0.y, p1.x, p1.y, p2.x, p2.y]).fill(0xc42847).stroke({ color: 0x090b12, width: 1.5 });
    }
    const hullPts = drawIsoCylinder(rG, {
      cx: rf.x,
      cz: rf.z,
      baseY: baseY + 1.6,
      bottomR: 1.65,
      topR: 1.15,
      height: 15.5,
      sides: 10,
      refY,
      baseColor: 0xd0d8e8,
      topColor: 0xc42847,
      trimColor: GOLD,
    });
    // Nosecone
    const nL = proj(rf.x - 1.1, baseY + 17.1, rf.z + 0.4, refY);
    const nR = proj(rf.x + 1.1, baseY + 17.1, rf.z - 0.4, refY);
    const nose = proj(rf.x, baseY + 23.0, rf.z, refY);
    rG.poly([nL.x, nL.y, nR.x, nR.y, nose.x, nose.y]).fill(0xd93052).stroke({ color: 0x090b12, width: 1.5 });
    // Porthole window
    const port = proj(rf.x + 0.5, baseY + 12.2, rf.z + 0.9, refY);
    rG.circle(port.x, port.y, 5).fill(0x5be8ff).stroke({ color: GOLD, width: 2 });

    const rLab = makeWorldLabel("UPSILON ROCKET", ICE, 10, true);
    rLab.position.set(nose.x, nose.y - 10);
    rCont.addChild(glowG, rG, rLab);
    entityLayer.addChild(rCont);

    const engPt = proj(rf.x, baseY + 1.1, rf.z, refY);
    updaters.push((_dt, t) => {
      glowG.clear();
      const pulse = 0.55 + 0.35 * Math.sin(t * 5.2);
      glowG.ellipse(engPt.x, engPt.y + 4, 22, 10).fill({ color: 0x5be8ff, alpha: 0.25 * pulse });
      glowG.ellipse(engPt.x, engPt.y + 2, 12, 6).fill({ color: GOLD, alpha: 0.45 * pulse });
    });

    occluders.push({
      id: "fair_rocket",
      container: rCont,
      depth: rDepth,
      bounds: boundsFromPoints([...padPts, ...hullPts, nose], 12, 12),
      interactiveHint: {
        title: "Upsilon Rocket",
        subtitle: "Grand Fair headliner launchpad",
        worldX: rf.x,
        worldZ: rf.z,
      },
      currentAlpha: 1,
    });
  }
}

// --- 2. Garage Pad (GarageSite) ----------------------------------------------

function drawVehicleSilhouette(
  g: Graphics,
  kind: VehicleKind,
  wx: number,
  wz: number,
  baseY: number,
  yaw: number,
  refY: number,
  primary: number,
): Pt2[] {
  const fwdX = Math.sin(yaw);
  const fwdZ = Math.cos(yaw);
  const accent = mixHex(primary, 0xffffff, 0.3);

  switch (kind) {
    case "rover": {
      const pts = drawIsoBox(g, {
        cx: wx,
        cz: wz,
        baseY: baseY + 0.45,
        width: 2.1,
        depth: 3.1,
        height: 0.85,
        fwdX,
        fwdZ,
        refY,
        topColor: 0x9aa6bd,
        sideColorA: 0x6c778f,
        sideColorB: 0x4b5368,
      });
      const cab = drawIsoBox(g, {
        cx: wx,
        cz: wz,
        baseY: baseY + 1.3,
        width: 1.5,
        depth: 1.4,
        height: 0.65,
        fwdX,
        fwdZ,
        refY,
        topColor: accent,
        sideColorA: 0x3b4d66,
        sideColorB: 0x263244,
      });
      return [...pts, ...cab];
    }
    case "hoverbike": {
      const pts = drawIsoBox(g, {
        cx: wx,
        cz: wz,
        baseY: baseY + 0.8,
        width: 0.95,
        depth: 2.6,
        height: 0.55,
        fwdX,
        fwdZ,
        refY,
        topColor: mixHex(primary, GOLD, 0.45),
        sideColorA: 0x2e3952,
        sideColorB: 0x1d2438,
        strokeColor: accent,
      });
      const p = proj(wx, baseY + 0.15, wz, refY);
      g.ellipse(p.x, p.y, 18, 9).fill({ color: ICE, alpha: 0.28 });
      return pts;
    }
    case "skimmer": {
      const pts = drawIsoBox(g, {
        cx: wx,
        cz: wz,
        baseY: baseY + 0.55,
        width: 2.0,
        depth: 3.1,
        height: 0.55,
        fwdX,
        fwdZ,
        refY,
        topColor: 0x5bd4ff,
        sideColorA: 0x2a4663,
        sideColorB: 0x1b2e45,
      });
      return pts;
    }
    case "hopper": {
      const pts = drawIsoCylinder(g, {
        cx: wx,
        cz: wz,
        baseY: baseY + 0.75,
        bottomR: 1.25,
        topR: 0.95,
        height: 1.55,
        sides: 8,
        refY,
        baseColor: 0xd9a84e,
        topColor: ICE,
        trimColor: GOLD,
      });
      // Quad landing skids
      for (let i = 0; i < 4; i++) {
        const a = (TAU * i) / 4 + Math.PI / 4;
        const hip = proj(wx + Math.cos(a) * 1.0, baseY + 0.85, wz + Math.sin(a) * 1.0, refY);
        const foot = proj(wx + Math.cos(a) * 1.65, baseY + 0.05, wz + Math.sin(a) * 1.65, refY);
        g.moveTo(hip.x, hip.y).lineTo(foot.x, foot.y).stroke({ color: 0x8e9bb5, width: 2.2 });
      }
      return pts;
    }
    case "crawler": {
      const pts = drawIsoBox(g, {
        cx: wx,
        cz: wz,
        baseY: baseY + 0.3,
        width: 3.1,
        depth: 4.4,
        height: 1.35,
        fwdX,
        fwdZ,
        refY,
        topColor: 0x5c6882,
        sideColorA: 0x3b4459,
        sideColorB: 0x282f40,
      });
      const deck = drawIsoBox(g, {
        cx: wx + fwdX * 0.6,
        cz: wz + fwdZ * 0.6,
        baseY: baseY + 1.65,
        width: 2.4,
        depth: 1.8,
        height: 0.9,
        fwdX,
        fwdZ,
        refY,
        topColor: GOLD,
        sideColorA: 0x2d435c,
        sideColorB: 0x1e2c3e,
      });
      return [...pts, ...deck];
    }
  }
}

function buildGaragePad(
  garage: GarageSiteResolved,
  refY: number,
  primary: number,
  groundEffectsLayer: Container,
  entityLayer: Container,
  occluders: OccluderItem[],
  updaters: Array<(dt: number, t: number) => void>,
): void {
  const baseY = garage.terraceY;
  const gSideX = -garage.outwardZ;
  const gSideZ = garage.outwardX;

  // Draw the 5 circular vehicle bay rings onto groundEffectsLayer
  const bayGroundG = new Graphics();
  for (const bay of garage.bays) {
    const r = bay.kind === "crawler" ? 3.2 : 2.5;
    drawProjectedDisc(bayGroundG, bay.worldX, bay.worldZ, baseY + 0.03, r, refY, 24, 0x1d2536, 0.9, ICE, 2, 0.8);
  }
  groundEffectsLayer.addChild(bayGroundG);

  // Twin flanking floodlight masts + "VEHICLE PAD" gantry header at entrance side
  {
    const signX = garage.x - garage.outwardX * 12.0;
    const signZ = garage.z - garage.outwardZ * 12.0;
    const cont = new Container();
    const depth = worldDepth(garage.x, garage.z);
    cont.zIndex = Math.round(depth * 100);
    const g = new Graphics();
    const pts: Pt2[] = [];

    for (const s of [-1, 1] as const) {
      const mx = garage.x + garage.outwardX * 2.0 + gSideX * s * 13.5;
      const mz = garage.z + garage.outwardZ * 2.0 + gSideZ * s * 13.5;
      const mPts = drawIsoCylinder(g, {
        cx: mx,
        cz: mz,
        baseY,
        bottomR: 0.25,
        topR: 0.16,
        height: 7.0,
        sides: 6,
        refY,
        baseColor: 0x525d73,
        topColor: 0xfff4d6,
        trimColor: primary,
      });
      pts.push(...mPts);
    }

    const headPt = proj(signX, baseY + 5.6, signZ, refY);
    const lab = makeWorldLabel("VEHICLE PAD · 5 BAYS", ICE, 11, true);
    lab.position.set(headPt.x, headPt.y);
    cont.addChild(g, lab);
    entityLayer.addChild(cont);

    occluders.push({
      id: "garage_masts",
      container: cont,
      depth,
      bounds: boundsFromPoints([...pts, headPt], 8, 8),
      interactiveHint: {
        title: "Vehicle Pad · Garage",
        subtitle: "5 moon vehicles: Rover, Hoverbike, Skimmer, Hopper, Crawler",
        worldX: garage.x,
        worldZ: garage.z,
      },
      currentAlpha: 1,
    });
  }

  // Individual depth-sorted vehicle silhouettes in each bay
  for (let i = 0; i < garage.bays.length; i++) {
    const bay = garage.bays[i]!;
    const cont = new Container();
    const depth = worldDepth(bay.worldX, bay.worldZ);
    cont.zIndex = Math.round(depth * 100);
    const vG = new Graphics();
    const pts = drawVehicleSilhouette(vG, bay.kind, bay.worldX, bay.worldZ, baseY, bay.yaw, refY, primary);

    const tagP = proj(bay.worldX, baseY + (bay.kind === "crawler" ? 3.5 : 2.8), bay.worldZ, refY);
    const tag = makeWorldLabel(bay.kind.toUpperCase(), 0xd4eaff, 9, true);
    tag.position.set(tagP.x, tagP.y);
    cont.addChild(vG, tag);
    entityLayer.addChild(cont);

    // Hover vehicles bob gently above their bay rings
    if (bay.kind === "hoverbike" || bay.kind === "skimmer" || bay.kind === "hopper") {
      updaters.push((_dt, t) => {
        vG.position.y = Math.round(Math.sin(t * 2.4 + i * 1.4) * 2.2);
      });
    }

    occluders.push({
      id: `garage_bay_${bay.kind}`,
      container: cont,
      depth,
      bounds: boundsFromPoints([...pts, tagP], 6, 6),
      interactiveHint: {
        title: bay.name,
        subtitle: "Vehicle Pad bay · Press [E] to inspect",
        worldX: bay.worldX,
        worldZ: bay.worldZ,
      },
      currentAlpha: 1,
    });
  }
}

// --- 3. Skyline Landmark Supertall & Landing Ring ----------------------------

function buildLandmarkAndRing(
  landmark: LandmarkSiteResolved,
  ring: RingSiteResolved,
  energy: number,
  refY: number,
  primary: number,
  secondary: number,
  groundEffectsLayer: Container,
  entityLayer: Container,
  occluders: OccluderItem[],
  updaters: Array<(dt: number, t: number) => void>,
): void {
  if (!landmark.built || !landmark.spec) {
    return;
  }

  const spec = landmark.spec;
  const baseY = landmark.terraceY;
  const visRoof = visualTowerH(spec.roof);
  const visTop = visualTowerH(spec.top);
  const scaleH = visRoof / Math.max(1, spec.roof);

  const cosY = Math.cos(landmark.rotY);
  const sinY = Math.sin(landmark.rotY);
  const localToWorld = (lx: number, lz: number): { readonly x: number; readonly z: number } => ({
    x: landmark.x + lx * cosY + lz * sinY,
    z: landmark.z - lx * sinY + lz * cosY,
  });

  // Main Tower Container (participates in automatic proximity occlusion fade!)
  const cont = new Container();
  const depth = worldDepth(landmark.x, landmark.z);
  cont.zIndex = Math.round(depth * 100);
  const g = new Graphics();
  const allPts: Pt2[] = [];

  const bodyTop = mixHex(0x283650, primary, 0.3);
  const bodyA = mixHex(0x1e2940, primary, 0.22);
  const bodyB = mixHex(0x131b2c, primary, 0.14);
  const glowTint = mixHex(primary, 0xffffff, 0.35);
  const winCol = mixHex(GOLD, mixHex(primary, 0xffffff, 0.45), 0.35);

  if (spec.kind === "inn") {
    const podC = localToWorld(0, -2);
    allPts.push(
      ...drawIsoBox(g, {
        cx: podC.x,
        cz: podC.z,
        baseY,
        width: 26,
        depth: 24,
        height: 12 * scaleH,
        fwdX: sinY,
        fwdZ: cosY,
        refY,
        topColor: bodyTop,
        sideColorA: bodyA,
        sideColorB: bodyB,
      }),
      ...drawIsoBox(g, {
        cx: landmark.x,
        cz: landmark.z,
        baseY,
        width: 20,
        depth: 20,
        height: visRoof,
        fwdX: sinY,
        fwdZ: cosY,
        refY,
        topColor: mixHex(bodyTop, glowTint, 0.25),
        sideColorA: bodyA,
        sideColorB: bodyB,
      }),
    );
  } else if (spec.kind === "hotel") {
    // Stepped outer wings + central grand hotel slab
    for (const side of [-1, 1] as const) {
      const w2 = localToWorld(side * 24, -6);
      const w1 = localToWorld(side * 18, -3);
      allPts.push(
        ...drawIsoBox(g, {
          cx: w2.x,
          cz: w2.z,
          baseY,
          width: 10,
          depth: 10,
          height: visRoof * 0.45,
          fwdX: sinY,
          fwdZ: cosY,
          refY,
          topColor: bodyTop,
          sideColorA: bodyA,
          sideColorB: bodyB,
        }),
        ...drawIsoBox(g, {
          cx: w1.x,
          cz: w1.z,
          baseY,
          width: 12,
          depth: 12,
          height: visRoof * 0.72,
          fwdX: sinY,
          fwdZ: cosY,
          refY,
          topColor: bodyTop,
          sideColorA: bodyA,
          sideColorB: bodyB,
        }),
      );
    }
    allPts.push(
      ...drawIsoBox(g, {
        cx: landmark.x,
        cz: landmark.z,
        baseY,
        width: 30,
        depth: 14,
        height: visRoof,
        fwdX: sinY,
        fwdZ: cosY,
        refY,
        topColor: mixHex(bodyTop, glowTint, 0.28),
        sideColorA: bodyA,
        sideColorB: bodyB,
      }),
    );
  } else if (spec.kind === "supertall") {
    // 12 twisting tapering tiers + open glowing crown + halo
    const tiers = 12;
    const segH = visRoof / tiers;
    for (let i = 0; i < tiers; i++) {
      const f = (i + 0.5) / tiers;
      const w = 26 * (1 - 0.35 * f);
      const yaw = landmark.rotY + ((45 * Math.PI) / 180) * f;
      allPts.push(
        ...drawIsoBox(g, {
          cx: landmark.x,
          cz: landmark.z,
          baseY: baseY + i * segH,
          width: w,
          depth: w,
          height: segH + 0.25,
          fwdX: Math.sin(yaw),
          fwdZ: Math.cos(yaw),
          refY,
          topColor: mixHex(bodyTop, glowTint, f * 0.35),
          sideColorA: mixHex(bodyA, primary, f * 0.12),
          sideColorB: bodyB,
        }),
      );
    }
    // Glowing crown fins + halo
    const crownBase = proj(landmark.x, baseY + visRoof, landmark.z, refY);
    const crownTop = proj(landmark.x, baseY + visTop, landmark.z, refY);
    allPts.push(crownTop);
    for (let k = 0; k < 4; k++) {
      const a = (Math.PI / 4) + (Math.PI / 2) * k;
      const p0 = proj(landmark.x + Math.cos(a) * 9, baseY + visRoof, landmark.z + Math.sin(a) * 9, refY);
      const p1 = proj(landmark.x + Math.cos(a) * 9, baseY + visTop, landmark.z + Math.sin(a) * 9, refY);
      g.moveTo(p0.x, p0.y).lineTo(p1.x, p1.y).stroke({ color: glowTint, width: 3.5 });
    }
    g.ellipse(crownTop.x, crownTop.y + 4, 145, 58).stroke({ color: glowTint, width: 3.5, alpha: 0.92 });
    g.ellipse(crownBase.x, crownBase.y, 170, 68).stroke({ color: GOLD, width: 2, alpha: 0.72 });
  } else {
    // Capital Burj: central core + 3 Y-plan spiraling stepped wings + needle spire with 5 light rings
    allPts.push(
      ...drawIsoCylinder(g, {
        cx: landmark.x,
        cz: landmark.z,
        baseY,
        bottomR: 9.0,
        topR: 7.4,
        height: visRoof,
        sides: 12,
        refY,
        baseColor: bodyA,
        topColor: mixHex(bodyTop, glowTint, 0.35),
        trimColor: glowTint,
      }),
    );
    for (let wi = 0; wi < 3; wi++) {
      const a = ((30 + 120 * wi) * Math.PI) / 180;
      const dirX = Math.cos(a);
      const dirZ = Math.sin(a);
      let y0 = 0;
      for (let j = 0; j < 6; j++) {
        const y1 = visRoof * (0.22 + 0.12 * j + 0.035 * wi);
        const length = 22.0 - j * 2.4;
        const width = 10.0 - j * 0.6;
        const wc = localToWorld(dirX * length * 0.5, dirZ * length * 0.5);
        const wingYaw = landmark.rotY - a;
        allPts.push(
          ...drawIsoBox(g, {
            cx: wc.x,
            cz: wc.z,
            baseY: baseY + y0,
            width: length,
            depth: width,
            height: y1 - y0,
            fwdX: Math.sin(wingYaw),
            fwdZ: Math.cos(wingYaw),
            refY,
            topColor: mixHex(bodyTop, glowTint, j * 0.08),
            sideColorA: bodyA,
            sideColorB: bodyB,
          }),
        );
        y0 = y1;
      }
    }
    // Tapered needle spire with 5 glowing light rings
    const spireH = Math.max(24, visTop - visRoof);
    allPts.push(
      ...drawIsoCylinder(g, {
        cx: landmark.x,
        cz: landmark.z,
        baseY: baseY + visRoof,
        bottomR: 3.8,
        topR: 0.35,
        height: spireH,
        sides: 8,
        refY,
        baseColor: 0x9aa9c4,
        topColor: 0xffffff,
        trimColor: glowTint,
      }),
    );
    for (let k = 0; k < 5; k++) {
      const f = 0.14 + 0.17 * k;
      const ringP = proj(landmark.x, baseY + visRoof + spireH * f, landmark.z, refY);
      const rr = (1 - f) * 52 + 10;
      g.ellipse(ringP.x, ringP.y, rr, rr * 0.42).stroke({ color: glowTint, width: 2.5, alpha: 0.92 });
    }
  }

  // Crisp energy-lit pixel windows tightly anchored on the tower's central facade
  const winCount = Math.min(34, Math.max(10, Math.floor(visRoof / 5)));
  const litAlpha = 0.5 + 0.48 * clamp(energy, 0, 1);
  const winCols = spec.kind === "burj" ? 3 : 4;
  const halfSpan = spec.kind === "burj" ? 4.2 : 6.2;
  for (let f = 1; f < winCount; f++) {
    const wy = baseY + (visRoof * f) / winCount;
    for (let c = 0; c < winCols; c++) {
      const hHash = ((f * 31 + c * 17 + Math.trunc(landmark.x)) & 7);
      if (hHash === 0 || hHash === 3) continue;
      const u = -halfSpan + (2 * halfSpan * c) / (winCols - 1);
      const wp = proj(landmark.x + u, wy, landmark.z + halfSpan + 1.4, refY);
      const col = f % 6 === 0 ? glowTint : hHash === 5 ? 0xfff5d6 : winCol;
      g.rect(wp.x - 2, wp.y - 1, 4, 2).fill({ color: col, alpha: litAlpha });
    }
  }

  // Architectural glass lobby pavilion at the tower's foot (facing the Core)
  if (landmark.lift) {
    const lobW = localToWorld(0, landmark.lift.z + 2.5);
    allPts.push(
      ...drawIsoBox(g, {
        cx: lobW.x,
        cz: lobW.z,
        baseY,
        width: 12.0,
        depth: 6.5,
        height: 5.5,
        fwdX: sinY,
        fwdZ: cosY,
        refY,
        topColor: mixHex(0x283650, glowTint, 0.3),
        sideColorA: mixHex(0x2d5075, glowTint, 0.2),
        sideColorB: 0x1a2c44,
        strokeColor: glowTint,
      }),
    );
  }

  // Observation Sky Deck halo at roof
  const deckPt = proj(landmark.x, baseY + visRoof, landmark.z, refY);
  const deckPxR = Math.min(210, Math.max(90, landmark.deckRadius * 7.5));
  g.ellipse(deckPt.x, deckPt.y, deckPxR, deckPxR * 0.45)
    .fill({ color: 0x161c2c, alpha: 0.55 })
    .stroke({ color: glowTint, width: 3, alpha: 0.95 });

  // External Glass Lift Shaft + Animated Elevator Car
  const liftAnimG = new Graphics();
  if (landmark.lift) {
    const lw = localToWorld(landmark.lift.x, landmark.lift.z);
    const shaftBot = proj(lw.x, baseY, lw.z, refY);
    const shaftTop = proj(lw.x, baseY + visRoof, lw.z, refY);
    g.moveTo(shaftBot.x - 5, shaftBot.y).lineTo(shaftTop.x - 5, shaftTop.y).stroke({ color: glowTint, width: 1.5, alpha: 0.7 });
    g.moveTo(shaftBot.x + 5, shaftBot.y).lineTo(shaftTop.x + 5, shaftTop.y).stroke({ color: glowTint, width: 1.5, alpha: 0.7 });

    updaters.push((_dt, t) => {
      liftAnimG.clear();
      const frac = 0.5 - 0.5 * Math.cos(t * 0.35);
      const carP = proj(lw.x, baseY + frac * (visRoof - 4), lw.z, refY);
      liftAnimG
        .rect(carP.x - 6, carP.y - 8, 12, 10)
        .fill({ color: GOLD, alpha: 0.92 })
        .stroke({ color: 0xffffff, width: 1 });
    });
  }

  // Blinking Red Aviation Beacon at apex (exact 1.5 s cycle matching landmark.gd:671)
  const apexPt = proj(landmark.x, baseY + visTop + 2.5, landmark.z, refY);
  const beaconG = new Graphics();
  updaters.push((_dt, t) => {
    beaconG.clear();
    const on = (t % 1.5) < 0.25;
    if (on) {
      beaconG.circle(apexPt.x, apexPt.y, 12).fill({ color: 0xff2820, alpha: 0.28 });
    }
    beaconG.circle(apexPt.x, apexPt.y, on ? 5 : 3).fill(on ? 0xff3b30 : 0x6e1814);
  });

  // Crown & Lobby signs
  const crownSign = makeWorldLabel(
    `${spec.signName}\n${Math.round(spec.roof)} M · ${spec.floors}F`,
    mixHex(secondary, 0xffffff, 0.5),
    12,
    true,
  );
  crownSign.position.set(apexPt.x, apexPt.y - 12);

  const lobbySignPt = proj(landmark.x, baseY + 10, landmark.z + 18, refY);
  const lobbySign = makeWorldLabel(`${spec.signName} · ${spec.title.toUpperCase()}`, ICE, 10, true);
  lobbySign.position.set(lobbySignPt.x, lobbySignPt.y);

  cont.addChild(g, liftAnimG, beaconG, crownSign, lobbySign);
  entityLayer.addChild(cont);

  occluders.push({
    id: "skyline_landmark",
    container: cont,
    depth,
    bounds: boundsFromPoints([...allPts, apexPt, lobbySignPt], 16, 16),
    interactiveHint: {
      title: `${spec.signName} · ${spec.title}`,
      subtitle: `${Math.round(spec.roof)} m roof · ${spec.floors} floors · Glass lift & sky deck`,
      worldX: landmark.x,
      worldZ: landmark.z,
    },
    currentAlpha: 1,
  });

  // Base-Jump Landing Ring (`sites.ring`)
  if (ring.built) {
    const rBaseY = ring.terraceY;
    const rg = new Graphics();
    drawProjectedDisc(rg, ring.x, ring.z, rBaseY + 0.04, 14.0, refY, 40, 0x000000, 0, primary, 2.5, 0.9);
    drawProjectedDisc(rg, ring.x, ring.z, rBaseY + 0.05, 8.0, refY, 32, 0x000000, 0, primary, 2.2, 0.85);
    drawProjectedDisc(rg, ring.x, ring.z, rBaseY + 0.06, 3.0, refY, 24, GOLD, 0.22, GOLD, 2.8, 0.98);
    groundEffectsLayer.addChild(rg);

    const rCont = new Container();
    const rDepth = worldDepth(ring.x, ring.z);
    rCont.zIndex = Math.round(rDepth * 100);
    const beamG = new Graphics();
    const bot = proj(ring.x, rBaseY + 0.2, ring.z, refY);
    const top = proj(ring.x, rBaseY + 34, ring.z, refY);
    beamG
      .poly([bot.x - 10, bot.y, bot.x + 10, bot.y, top.x + 22, top.y, top.x - 22, top.y])
      .fill({ color: GOLD, alpha: 0.14 });
    beamG.moveTo(bot.x, bot.y).lineTo(top.x, top.y).stroke({ color: GOLD, width: 2, alpha: 0.48 });

    const rLab = makeWorldLabel(`LANDING RING · ${Math.round(ring.distFromTower)}M`, GOLD, 10, true);
    rLab.position.set(bot.x, bot.y - 46);
    rCont.addChild(beamG, rLab);
    entityLayer.addChild(rCont);

    updaters.push((_dt, t) => {
      beamG.alpha = 0.65 + 0.3 * Math.sin(t * 1.9);
    });

    occluders.push({
      id: "landmark_ring",
      container: rCont,
      depth: rDepth,
      bounds: boundsFromPoints([bot, top], 24, 10),
      interactiveHint: {
        title: "Base-Jump Landing Ring",
        subtitle: `${Math.round(ring.distFromTower)} m downrange from ${spec.signName}`,
        worldX: ring.x,
        worldZ: ring.z,
      },
      currentAlpha: 1,
    });
  }
}

// --- 4. Swap Hall (SwapHall) -------------------------------------------------

function buildSwapHall(
  swap: SwapHallSiteResolved,
  refY: number,
  primary: number,
  groundEffectsLayer: Container,
  entityLayer: Container,
  occluders: OccluderItem[],
  updaters: Array<(dt: number, t: number) => void>,
): void {
  const baseY = swap.terraceY;
  const fx = swap.fwdX;
  const fz = swap.fwdZ;
  const rx = fz;
  const rz = -fx;
  const toWorld = (lx: number, lz: number): { readonly x: number; readonly z: number } => ({
    x: swap.x + rx * lx + fx * lz,
    z: swap.z + rz * lx + fz * lz,
  });

  const cont = new Container();
  const depth = worldDepth(swap.x, swap.z);
  cont.zIndex = Math.round(depth * 100);
  const g = new Graphics();
  const glowTint = mixHex(primary, 0xe8f6ff, 0.35);

  if (swap.isLot) {
    // Tier 0 Wild: Surveyed Lot with stakes, neon tape, quote board & 2 field terminals
    const corners: readonly [number, number][] = [
      [-SWAP_HALL_W * 0.5, SWAP_HALL_BACK],
      [SWAP_HALL_W * 0.5, SWAP_HALL_BACK],
      [SWAP_HALL_W * 0.5, SWAP_HALL_SIDE_FRONT + SWAP_HALL_BULGE],
      [-SWAP_HALL_W * 0.5, SWAP_HALL_SIDE_FRONT + SWAP_HALL_BULGE],
    ];
    const topCorners: Pt2[] = [];
    for (const [lx, lz] of corners) {
      const w = toWorld(lx, lz);
      const b = proj(w.x, baseY, w.z, refY);
      const t = proj(w.x, baseY + 1.5, w.z, refY);
      topCorners.push(t);
      g.moveTo(b.x, b.y).lineTo(t.x, t.y).stroke({ color: GOLD, width: 2.5 });
    }
    for (let i = 0; i < 4; i++) {
      const a = topCorners[i]!;
      const b = topCorners[(i + 1) % 4]!;
      g.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ color: glowTint, width: 1.8, alpha: 0.85 });
    }

    // Quote board & two working terminals
    const boardPos = toWorld(0, -2.0);
    const boardPts = drawIsoBox(g, {
      cx: boardPos.x,
      cz: boardPos.z,
      baseY: baseY + 0.5,
      width: 8.0,
      depth: 0.4,
      height: 4.5,
      fwdX: fx,
      fwdZ: fz,
      refY,
      topColor: 0x1a2438,
      sideColorA: 0x0f1626,
      sideColorB: 0x0a0f1c,
      strokeColor: glowTint,
    });
    for (const tx of [-2.2, 2.2]) {
      const tp = toWorld(tx, 3.0);
      drawIsoBox(g, {
        cx: tp.x,
        cz: tp.z,
        baseY,
        width: 1.4,
        depth: 1.0,
        height: 1.6,
        fwdX: fx,
        fwdZ: fz,
        refY,
        topColor: tx < 0 ? ICE : 0xff9ad8,
        sideColorA: 0x263147,
        sideColorB: 0x1a2233,
      });
    }
    const signP = proj(boardPos.x, baseY + 6.2, boardPos.z, refY);
    const lab = makeWorldLabel("SWAP HALL · SURVEYED LOT\nPulseX + YUE Field Terminals", GOLD, 10, true);
    lab.position.set(signP.x, signP.y);
    cont.addChild(g, lab);
    entityLayer.addChild(cont);

    occluders.push({
      id: "swap_hall_lot",
      container: cont,
      depth,
      bounds: boundsFromPoints([...topCorners, ...boardPts, signP], 10, 10),
      interactiveHint: {
        title: "Swap Hall · Surveyed Lot",
        subtitle: "PulseX & YUE field terminals · Hall builds at Outpost (Tier I)",
        worldX: swap.x,
        worldZ: swap.z,
      },
      currentAlpha: 1,
    });
    return;
  }

  // Tier >= 1: Architectural Swap Hall Pavilion + Corner Price Pylon
  // Trading floor carpet on groundEffectsLayer
  const floorG = new Graphics();
  const flCorners = [
    toWorld(-SWAP_HALL_W * 0.5, SWAP_HALL_BACK),
    toWorld(SWAP_HALL_W * 0.5, SWAP_HALL_BACK),
    toWorld(SWAP_HALL_W * 0.5, SWAP_HALL_SIDE_FRONT + SWAP_HALL_BULGE * 0.7),
    toWorld(-SWAP_HALL_W * 0.5, SWAP_HALL_SIDE_FRONT + SWAP_HALL_BULGE * 0.7),
  ].map((p) => proj(p.x, baseY + 0.04, p.z, refY));
  floorG
    .poly(flCorners.flatMap((p) => [p.x, p.y]))
    .fill({ color: 0x101420, alpha: 0.94 })
    .stroke({ color: glowTint, width: 1.6, alpha: 0.65 });
  groundEffectsLayer.addChild(floorG);

  const pts: Pt2[] = [];
  const wallTop = mixHex(0x3a4254, primary, 0.14);
  const wallA = mixHex(0x2a3142, primary, 0.1);
  const wallB = mixHex(0x1b202e, primary, 0.06);

  // Back wall
  const backW = toWorld(0, SWAP_HALL_BACK);
  pts.push(
    ...drawIsoBox(g, {
      cx: backW.x,
      cz: backW.z,
      baseY,
      width: SWAP_HALL_W,
      depth: 0.6,
      height: SWAP_HALL_H,
      fwdX: fx,
      fwdZ: fz,
      refY,
      topColor: wallTop,
      sideColorA: wallA,
      sideColorB: wallB,
    }),
  );

  // Side walls
  const sideLen = SWAP_HALL_SIDE_FRONT - SWAP_HALL_BACK;
  const sideMid = (SWAP_HALL_BACK + SWAP_HALL_SIDE_FRONT) * 0.5;
  for (const s of [-1, 1] as const) {
    const sw = toWorld(s * SWAP_HALL_W * 0.5, sideMid);
    pts.push(
      ...drawIsoBox(g, {
        cx: sw.x,
        cz: sw.z,
        baseY,
        width: 0.6,
        depth: sideLen,
        height: SWAP_HALL_H,
        fwdX: fx,
        fwdZ: fz,
        refY,
        topColor: wallTop,
        sideColorA: wallA,
        sideColorB: wallB,
      }),
    );
  }

  // Interior PulseX swap desk
  const deskW = toWorld(0, -4.4);
  drawIsoBox(g, {
    cx: deskW.x,
    cz: deskW.z,
    baseY,
    width: 9.5,
    depth: 1.2,
    height: 1.2,
    fwdX: fx,
    fwdZ: fz,
    refY,
    topColor: GOLD,
    sideColorA: 0x262e42,
    sideColorB: 0x1a2030,
  });

  // Curved translucent glass front panels flanking open gold doorway
  const frontZ = (lx: number): number => {
    const f = clamp(Math.abs(lx) / (SWAP_HALL_W * 0.5), 0, 1);
    return SWAP_HALL_SIDE_FRONT + SWAP_HALL_BULGE * Math.sqrt(Math.max(0, 1 - f * f));
  };
  for (let i = 0; i < 8; i++) {
    const x0 = -SWAP_HALL_W * 0.5 + (SWAP_HALL_W * i) / 8;
    const x1 = -SWAP_HALL_W * 0.5 + (SWAP_HALL_W * (i + 1)) / 8;
    const xm = (x0 + x1) * 0.5;
    if (Math.abs(xm) < SWAP_HALL_DOOR_HALF) continue;
    const wa = toWorld(x0, frontZ(x0));
    const wb = toWorld(x1, frontZ(x1));
    const b0 = proj(wa.x, baseY, wa.z, refY);
    const b1 = proj(wb.x, baseY, wb.z, refY);
    const t1 = proj(wb.x, baseY + SWAP_HALL_H - 0.3, wb.z, refY);
    const t0 = proj(wa.x, baseY + SWAP_HALL_H - 0.3, wa.z, refY);
    g.poly([b0.x, b0.y, b1.x, b1.y, t1.x, t1.y, t0.x, t0.y])
      .fill({ color: 0x66b8ff, alpha: 0.2 })
      .stroke({ color: glowTint, width: 1.4, alpha: 0.8 });
  }

  // Gold doorway portal frame
  const dL = toWorld(-SWAP_HALL_DOOR_HALF, frontZ(SWAP_HALL_DOOR_HALF));
  const dR = toWorld(SWAP_HALL_DOOR_HALF, frontZ(SWAP_HALL_DOOR_HALF));
  const dlB = proj(dL.x, baseY, dL.z, refY);
  const dlT = proj(dL.x, baseY + 4.2, dL.z, refY);
  const drB = proj(dR.x, baseY, dR.z, refY);
  const drT = proj(dR.x, baseY + 4.2, dR.z, refY);
  g.moveTo(dlB.x, dlB.y).lineTo(dlT.x, dlT.y).lineTo(drT.x, drT.y).lineTo(drB.x, drB.y).stroke({ color: GOLD, width: 3 });

  // Overhanging wing roof + glowing skylight lantern box
  const roofW = toWorld(0, 0.5);
  pts.push(
    ...drawIsoBox(g, {
      cx: roofW.x,
      cz: roofW.z,
      baseY: baseY + SWAP_HALL_H,
      width: SWAP_HALL_W + 2.6,
      depth: 17.5,
      height: 0.6,
      fwdX: fx,
      fwdZ: fz,
      refY,
      topColor: 0x262d3e,
      sideColorA: 0x1b202e,
      sideColorB: 0x131722,
      strokeColor: glowTint,
    }),
    ...drawIsoBox(g, {
      cx: toWorld(0, -1.5).x,
      cz: toWorld(0, -1.5).z,
      baseY: baseY + SWAP_HALL_H + 0.6,
      width: 11.5,
      depth: 5.8,
      height: 2.1,
      fwdX: fx,
      fwdZ: fz,
      refY,
      topColor: mixHex(0x3a6494, glowTint, 0.45),
      sideColorA: 0x2e5888,
      sideColorB: 0x1e3c62,
      strokeColor: glowTint,
    }),
  );

  // Corner 14 m "SWAP" Price Pylon
  const pyW = toWorld(SWAP_HALL_W * 0.5 + 2.6, SWAP_HALL_SIDE_FRONT + 3.0);
  const pyPts = drawIsoBox(g, {
    cx: pyW.x,
    cz: pyW.z,
    baseY,
    width: 1.7,
    depth: 1.7,
    height: 14.0,
    fwdX: fx,
    fwdZ: fz,
    refY,
    topColor: GOLD,
    sideColorA: wallA,
    sideColorB: wallB,
    strokeColor: glowTint,
  });
  pts.push(...pyPts);

  const tickerG = new Graphics();
  const signW = toWorld(0, SWAP_HALL_SIDE_FRONT + SWAP_HALL_BULGE + 0.6);
  const signP = proj(signW.x, baseY + SWAP_HALL_H + 3.6, signW.z, refY);
  const hallLabel = makeWorldLabel("SWAP HALL · PULSEX", GOLD, 11, true);
  hallLabel.position.set(signP.x, signP.y);

  const pylonLabelPt = proj(pyW.x, baseY + 14.8, pyW.z, refY);
  const pylonLabel = makeWorldLabel("SWAP", glowTint, 10, true);
  pylonLabel.position.set(pylonLabelPt.x, pylonLabelPt.y);

  cont.addChild(g, tickerG, hallLabel, pylonLabel);
  entityLayer.addChild(cont);

  const tickPt = proj(signW.x, baseY + SWAP_HALL_H - 1.5, signW.z, refY);
  updaters.push((_dt, t) => {
    tickerG.clear();
    const pulse = 0.65 + 0.35 * Math.sin(t * 3.1);
    tickerG.rect(tickPt.x - 42, tickPt.y - 4, 84, 7).fill({ color: 0x0a0d16, alpha: 0.9 }).stroke({ color: GOLD, width: 1.2, alpha: pulse });
  });

  occluders.push({
    id: "swap_hall",
    container: cont,
    depth,
    bounds: boundsFromPoints([...pts, signP, pylonLabelPt], 10, 10),
    interactiveHint: {
      title: "Swap Hall · PulseX",
      subtitle: "PLS ⇄ Dysnomia tokens & YUE Exchange pavilion",
      worldX: swap.x,
      worldZ: swap.z,
    },
    currentAlpha: 1,
  });
}

// --- 5. Road Streetlamps (TerritoryRoads.lampSpots) --------------------------

function buildRoadStreetlamps(
  roads: TerritoryRoadNetwork,
  groundAt: (x: number, z: number) => number,
  devTier: number,
  refY: number,
  primary: number,
  entityLayer: Container,
): void {
  const lit = devTier >= 2;
  const poleH = lit ? 5.2 : 1.15;
  const lampGlow = lit ? 0xffebc2 : mixHex(primary, ICE, 0.5);

  for (let i = 0; i < roads.lampSpots.length; i++) {
    const spot = roads.lampSpots[i]!;
    const y = groundAt(spot.x, spot.z);
    const cont = new Container();
    cont.zIndex = Math.round(worldDepth(spot.x, spot.z) * 100);

    const bot = proj(spot.x, y, spot.z, refY);
    const top = proj(spot.x, y + poleH, spot.z, refY);
    const g = new Graphics();

    if (lit) {
      // Soft pool of warm light at pole foot
      g.ellipse(bot.x, bot.y, 14, 7).fill({ color: lampGlow, alpha: 0.1 });
      g.moveTo(bot.x, bot.y).lineTo(top.x, top.y).stroke({ color: 0x2e364a, width: 2.2 });
      // Lantern hood & glowing pixel bulb
      g.rect(top.x - 4, top.y - 2, 8, 3).fill(0x4b5670);
      g.rect(top.x - 3, top.y + 1, 6, 3).fill(lampGlow);
      g.circle(top.x, top.y + 2, 7).fill({ color: lampGlow, alpha: 0.16 });
    } else {
      // Low glowing marker post on Wild / Outpost territories
      g.moveTo(bot.x, bot.y).lineTo(top.x, top.y).stroke({ color: 0x2b3346, width: 2 });
      g.rect(top.x - 2, top.y - 2, 4, 4).fill(lampGlow);
    }

    cont.addChild(g);
    entityLayer.addChild(cont);
  }
}

// --- 6. N / E / S / W Border Force Field Gates -------------------------------

function buildBorderForceFieldGates(
  neighbours: TerritoryNeighbours,
  groundAt: (x: number, z: number) => number,
  refY: number,
  entityLayer: Container,
  occluders: OccluderItem[],
  updaters: Array<(dt: number, t: number) => void>,
): void {
  const gateHalfSpan = 38.0;
  const pylonGap = 13.0;
  const fieldHeight = 8.5;

  for (const side of BORDER_SIDES) {
    const out = borderOutward(side);
    const perpX = -out.z;
    const perpZ = out.x;
    const cx = out.x * BORDER_GATE_DIST_M;
    const cz = out.z * BORDER_GATE_DIST_M;
    const baseY = groundAt(cx, cz);
    const entry = neighbours[side];
    const sideLabel = BORDER_SIDE_NAMES[side].toUpperCase();

    const cont = new Container();
    const depth = worldDepth(cx, cz);
    cont.zIndex = Math.round(depth * 100);

    const staticG = new Graphics();
    const fieldG = new Graphics();

    const tint = entry
      ? DeepField.rgbToUint24(DeepField.forTerritory(entry.territory).color)
      : 0x626e88;
    const brightTint = mixHex(tint, 0xffffff, 0.35);

    // Subtle extended horizon barrier line
    const farA = proj(cx - perpX * 140, groundAt(cx - perpX * 140, cz - perpZ * 140) + 0.5, cz - perpZ * 140, refY);
    const farB = proj(cx + perpX * 140, groundAt(cx + perpX * 140, cz + perpZ * 140) + 0.5, cz + perpZ * 140, refY);
    staticG.moveTo(farA.x, farA.y).lineTo(farB.x, farB.y).stroke({
      color: tint,
      width: 2,
      alpha: entry ? 0.45 : 0.22,
    });

    // Twin gate portal pylons flanking the road entrance
    const pylonPts: Pt2[] = [];
    for (const s of [-1, 1] as const) {
      const px = cx + perpX * s * pylonGap;
      const pz = cz + perpZ * s * pylonGap;
      const py = groundAt(px, pz);
      pylonPts.push(
        ...drawIsoCylinder(staticG, {
          cx: px,
          cz: pz,
          baseY: py,
          bottomR: 0.9,
          topR: 0.55,
          height: entry ? 9.2 : 4.6,
          sides: 6,
          refY,
          baseColor: 0x22293b,
          topColor: brightTint,
          trimColor: tint,
        }),
      );
    }

    // Translucent shimmering energy curtain ribbon across the border gate
    const cL0 = proj(cx - perpX * gateHalfSpan, baseY, cz - perpZ * gateHalfSpan, refY);
    const cR0 = proj(cx + perpX * gateHalfSpan, baseY, cz + perpZ * gateHalfSpan, refY);
    const cR1 = proj(cx + perpX * gateHalfSpan, baseY + fieldHeight, cz + perpZ * gateHalfSpan, refY);
    const cL1 = proj(cx - perpX * gateHalfSpan, baseY + fieldHeight, cz - perpZ * gateHalfSpan, refY);
    fieldG
      .poly([cL0.x, cL0.y, cR0.x, cR0.y, cR1.x, cR1.y, cL1.x, cL1.y])
      .fill({ color: tint, alpha: entry ? 0.22 : 0.09 })
      .stroke({ color: brightTint, width: 2, alpha: entry ? 0.85 : 0.35 });

    // Energy ribs inside curtain
    for (let k = -3; k <= 3; k++) {
      const rx = cx + perpX * k * 10;
      const rz = cz + perpZ * k * 10;
      const b = proj(rx, baseY, rz, refY);
      const t = proj(rx, baseY + fieldHeight, rz, refY);
      fieldG.moveTo(b.x, b.y).lineTo(t.x, t.y).stroke({ color: brightTint, width: 1.2, alpha: entry ? 0.42 : 0.16 });
    }

    const signP = proj(cx, baseY + (entry ? 11.2 : 6.6), cz, refY);
    const signText = entry
      ? `${sideLabel} BORDER → ${formatQingDisplayName(entry.territory).toUpperCase()}\nWALK ACROSS OR [E]`
      : `EDGE OF THE MAP\nNO QING LIES ${sideLabel}`;
    const label = makeWorldLabel(signText, entry ? brightTint : 0x9aa6bf, 11, true);
    label.position.set(signP.x, signP.y);

    cont.addChild(staticG, fieldG, label);
    entityLayer.addChild(cont);

    if (entry) {
      updaters.push((_dt, t) => {
        fieldG.alpha = 0.72 + 0.24 * Math.sin(t * 2.2 + (side.charCodeAt(0) % 7));
      });
    }

    occluders.push({
      id: `border_gate_${side}`,
      container: cont,
      depth,
      bounds: boundsFromPoints([...pylonPts, cL0, cR0, cL1, cR1, signP], 8, 8),
      interactiveHint: entry
        ? {
            title: `${sideLabel} Border → ${formatQingDisplayName(entry.territory)}`,
            subtitle: "Walk across at ±362 m or press [E] to cross into neighbour",
            worldX: cx,
            worldZ: cz,
          }
        : {
            title: `${sideLabel} Edge of the Map`,
            subtitle: `No QING lies ${BORDER_SIDE_NAMES[side]} of this territory`,
            worldX: cx,
            worldZ: cz,
          },
      currentAlpha: 1,
    });
  }
}

// --- Public Builder ----------------------------------------------------------

export function buildOuterWorld(opts: {
  readonly layout: CoreLayout;
  readonly sites: TerritorySites;
  readonly roads: TerritoryRoadNetwork;
  readonly neighbours: TerritoryNeighbours;
  readonly groundAt: (x: number, z: number) => number;
  readonly groundEffectsLayer: Container;
  readonly entityLayer: Container;
}): BuiltOuterWorld {
  const { layout, sites, roads, neighbours, groundAt, groundEffectsLayer, entityLayer } = opts;
  const refY = layout.coreHeight;
  const primary = DeepField.rgbToUint24(layout.params.color);
  const secondary = DeepField.rgbToUint24(layout.params.color2);

  const occluders: OccluderItem[] = [];
  const updaters: Array<(dt: number, t: number) => void> = [];

  // 1. Crisp terrace base pads on groundEffectsLayer
  for (const terrace of sites.builtTerraces) {
    drawTerraceBasePad(terrace, refY, primary, groundEffectsLayer);
  }

  // 2. Outer sites
  buildAffectionFair(
    sites.fair,
    refY,
    primary,
    secondary,
    groundEffectsLayer,
    entityLayer,
    occluders,
    updaters,
  );
  buildGaragePad(
    sites.garage,
    refY,
    primary,
    groundEffectsLayer,
    entityLayer,
    occluders,
    updaters,
  );
  buildLandmarkAndRing(
    sites.landmark,
    sites.ring,
    layout.development.energy,
    refY,
    primary,
    secondary,
    groundEffectsLayer,
    entityLayer,
    occluders,
    updaters,
  );
  buildSwapHall(
    sites.swapHall,
    refY,
    primary,
    groundEffectsLayer,
    entityLayer,
    occluders,
    updaters,
  );

  // 3. Road streetlamps
  buildRoadStreetlamps(roads, groundAt, layout.development.tier, refY, primary, entityLayer);

  // 4. N/E/S/W border force field gates
  buildBorderForceFieldGates(neighbours, groundAt, refY, entityLayer, occluders, updaters);

  return {
    occluders,
    update: (dt, elapsed) => {
      for (let i = 0; i < updaters.length; i++) {
        updaters[i]!(dt, elapsed);
      }
    },
  };
}
