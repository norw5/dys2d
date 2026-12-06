/**
 * Baked Pixel-Art Julia Terrain & Fractal Emblem Baker.
 *
 * Quantizes `JuliaHeightfield` v4 onto crisp offscreen canvases (`nearest`
 * scaling, zero WebGL terrain mesh bloat) using:
 *  - Bayer 4×4 ordered dithering across 2 m contour terrace bands,
 *  - Back-to-front 2.5D isometric voxel column risers for genuine mesa/crater relief,
 *  - Glowing 1–2 px Julia filament coastlines tinted with `DeepField` colors
 *    (plus city coastline shimmer on Tier >= 3 territories),
 *  - High-detail Core Plaza paving disc (`r = 22 m`), glowing concentric rings
 *    (`10.6 m`, `21.4 m`), 24 radial light lines, WorldLattice (`3 m` cells),
 *    and arrival/plaza avenues at exact `ART_PIXEL_SCALE = 2` density.
 */

import { type DeepFieldParams, type RgbTuple } from "@/world/deepField";
import { HALF_M, JuliaHeightfield, SIZE_M, clamp } from "@/world/heightfield";
import {
  ARCADE_FRONT_XZ,
  PLAZA_RADIUS_M,
  VOID_MONOLITH_XZ,
  WORLD_LATTICE_CELL_M,
  WORLD_LATTICE_EXTENT_M,
} from "@/world/coreLayout";
import {
  ROAD_HALF_W,
  sampleRoadFieldMeters,
  type TerritoryRoadNetwork,
} from "@/world/roads";
import {
  territoryGroundHeightAt,
  type TerraceFootprint,
  type TerritorySites,
} from "@/world/sites";
import { ART_PIXEL_SCALE, ELEV_SCALE, TILE_HALF_H, TILE_HALF_W } from "./projection";

// 4×4 Bayer ordered dithering threshold matrix normalized to [0..15]
const BAYER_4X4: readonly number[] = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
];

export interface BakedTerrainLayer {
  readonly canvas: HTMLCanvasElement;
  /** World-stage X coordinate of the canvas's top-left pixel (at zoom 1x). */
  readonly worldOffsetX: number;
  /** World-stage Y coordinate of the canvas's top-left pixel (at zoom 1x). */
  readonly worldOffsetY: number;
  /** Uniform nearest-neighbor display scale from canvas pixels to world-stage pixels. */
  readonly displayScale: number;
}

export interface BakedTerritoryTerrain {
  readonly outer: BakedTerrainLayer;
  readonly core: BakedTerrainLayer;
}

export interface HudAccentPalette {
  readonly primary: string;
  readonly secondary: string;
  readonly primaryRgb: string; // "r, g, b" for CSS rgba(var(...), alpha)
  readonly secondaryRgb: string;
}

// --- Color Math Helpers ------------------------------------------------------

function packAbgr(r: number, g: number, b: number, a: number = 255): number {
  const cr = r < 0 ? 0 : r > 255 ? 255 : r | 0;
  const cg = g < 0 ? 0 : g > 255 ? 255 : g | 0;
  const cb = b < 0 ? 0 : b > 255 ? 255 : b | 0;
  const ca = a < 0 ? 0 : a > 255 ? 255 : a | 0;
  return ((ca << 24) | (cb << 16) | (cg << 8) | cr) >>> 0;
}

function mixRgb(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  t: number,
): [number, number, number] {
  const u = clamp(t, 0, 1);
  return [
    a[0] + (b[0] - a[0]) * u,
    a[1] + (b[1] - a[1]) * u,
    a[2] + (b[2] - a[2]) * u,
  ];
}

function rgb255(c: RgbTuple): [number, number, number] {
  return [c[0] * 255, c[1] * 255, c[2] * 255];
}

function clampLegibleAccent(rgb: RgbTuple): [number, number, number] {
  let r = clamp(rgb[0], 0, 1);
  let g = clamp(rgb[1], 0, 1);
  let b = clamp(rgb[2], 0, 1);
  // Boost toward bright luminous pastel-neon so hairline accents stay crisp on dark obsidian
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  if (lum < 0.56) {
    const lift = (0.58 - lum) / Math.max(0.08, 1.0 - lum);
    r = r + (1 - r) * lift * 0.85;
    g = g + (1 - g) * lift * 0.85;
    b = b + (1 - b) * lift * 0.85;
  } else if (lum > 0.88) {
    const scale = 0.86 / lum;
    r *= scale;
    g *= scale;
    b *= scale;
  }
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}

function toHex(rgb: readonly [number, number, number]): string {
  return `#${rgb.map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Derives WCAG-legible CSS accent tokens (`--territory-primary` / `--territory-secondary`)
 * directly from a territory's `DeepFieldParams`.
 */
export function deriveHudAccents(params: DeepFieldParams): HudAccentPalette {
  const p = clampLegibleAccent(params.color);
  const s = clampLegibleAccent(params.color2);
  return {
    primary: toHex(p),
    secondary: toHex(s),
    primaryRgb: `${p[0]}, ${p[1]}, ${p[2]}`,
    secondaryRgb: `${s[0]}, ${s[1]}, ${s[2]}`,
  };
}

// --- Elevation Band Palette & Bayer 4×4 Dithered Shading ---------------------

interface TerrainPalette {
  readonly bands: readonly [number, number, number][];
  readonly filament: [number, number, number];
  readonly filament2: [number, number, number];
  readonly cliffLeft: [number, number, number];
  readonly cliffRight: [number, number, number];
  readonly plazaBase: [number, number, number];
  readonly plazaAlt: [number, number, number];
  readonly plazaKerb: [number, number, number];
  readonly plazaGlow: [number, number, number];
  readonly gold: [number, number, number];
}

function buildTerrainPalette(params: DeepFieldParams): TerrainPalette {
  const c1 = rgb255(params.color);
  const c2 = rgb255(params.color2);

  // 7 rich Deep Field cosmic-slate elevation bands — kept moody & dark so
  // luminous Julia filaments, Core Plaza lights, and pixel avatars pop cleanly
  const bands: [number, number, number][] = [
    mixRgb([7, 10, 18], c1, 0.06), // 0: deep abyss
    mixRgb([12, 16, 28], c1, 0.09), // 1: lower canyon
    mixRgb([18, 24, 38], c1, 0.12), // 2: coastal plain
    mixRgb([24, 30, 46], c1, 0.13), // 3: mid plateau (around Core height ~22m)
    mixRgb([31, 39, 58], c1, 0.15), // 4: upper terrace
    mixRgb([42, 51, 74], mixRgb(c1, c2, 0.35), 0.18), // 5: highland ridge
    mixRgb([58, 69, 96], c2, 0.24), // 6: peak mesa crest
  ];

  return {
    bands,
    filament: mixRgb(c1, [235, 248, 255], 0.34),
    filament2: mixRgb(c2, [255, 240, 210], 0.32),
    cliffLeft: mixRgb([10, 13, 23], c1, 0.08),
    cliffRight: mixRgb([6, 8, 15], c1, 0.05),
    plazaBase: mixRgb([19, 23, 34], c1, 0.07),
    plazaAlt: mixRgb([25, 30, 43], c1, 0.09),
    plazaKerb: mixRgb([40, 47, 64], c1, 0.14),
    plazaGlow: mixRgb(c1, [232, 247, 255], 0.35),
    gold: [255, 210, 122],
  };
}

function sampleElevationColor(
  height: number,
  slopeShade: number,
  px: number,
  py: number,
  isCoast: boolean,
  isBorder: boolean,
  cityLights: boolean,
  pal: TerrainPalette,
): [number, number, number] {
  if (isCoast) {
    // Glowing 1–2 px Julia filament coastline
    const checker = ((px + py) & 3) === 0;
    if (cityLights && ((px * 7 + py * 13) & 15) === 0) {
      return pal.gold;
    }
    return checker ? pal.filament2 : pal.filament;
  }

  // Quantize into 2 m contour terrace bands with Bayer 4×4 ordered dithering
  const norm = clamp((height + 6.0) / 42.0, 0, 0.9999);
  const bandF = norm * (pal.bands.length - 1);
  const b0 = Math.floor(bandF);
  const b1 = Math.min(pal.bands.length - 1, b0 + 1);
  const frac = bandF - b0;
  const bayer = (BAYER_4X4[((py & 3) << 2) | (px & 3)]! + 0.5) / 16.0;
  const base = frac > bayer ? pal.bands[b1]! : pal.bands[b0]!;

  // Deterministic cosmic regolith pebble/grain micro-texture so flat plains feel tactile
  const grainHash = ((Math.imul(px * 374761393 + py * 668265263, 1274126177) >>> 24) & 31) / 31;
  const grain = 0.93 + grainHash * 0.14;

  // Subtle contour step highlight every 2 m
  const mod2 = ((height % 2.0) + 2.0) % 2.0;
  const contourLift = mod2 < 0.2 ? 1.1 : 1.0;

  // Gentle NW directional hill-shading
  const shade = clamp(1.0 + slopeShade * 0.24, 0.72, 1.24) * contourLift * grain;

  let r = base[0] * shade;
  let g = base[1] * shade;
  let b = base[2] * shade;

  if (isBorder) {
    const glow = mixRgb([r, g, b], pal.filament, 0.45);
    r = glow[0];
    g = glow[1];
    b = glow[2];
  }

  return [r, g, b];
}

// --- Direct Pixel-Buffer Isometric Terrain Rasterizer ------------------------

function drawIsoVoxel(
  buf: Uint32Array,
  w: number,
  h: number,
  cx: number,
  cy: number,
  halfW: number,
  halfH: number,
  riserPx: number,
  topCol: number,
  leftCliffCol: number,
  rightCliffCol: number,
): void {
  // Top diamond (2:1 isometric pixel rhombus)
  for (let dy = -halfH; dy <= halfH; dy++) {
    const py = cy + dy;
    if (py < 0 || py >= h) continue;
    const span = Math.max(0, Math.floor((1 - Math.abs(dy) / (halfH + 0.25)) * halfW));
    const rowOff = py * w;
    const xStart = Math.max(0, cx - span);
    const xEnd = Math.min(w - 1, cx + span);
    for (let px = xStart; px <= xEnd; px++) {
      buf[rowOff + px] = topCol;
    }
  }

  // Vertical cliff extrusion below the bottom edges of the diamond
  if (riserPx > 0) {
    const maxRise = Math.min(riserPx, 48);
    for (let dx = -halfW; dx <= halfW; dx++) {
      const px = cx + dx;
      if (px < 0 || px >= w) continue;
      const edgeY = cy + halfH - Math.floor((Math.abs(dx) * halfH) / Math.max(1, halfW));
      const col = dx < 0 ? leftCliffCol : rightCliffCol;
      const yStart = Math.max(0, edgeY + 1);
      const yEnd = Math.min(h - 1, edgeY + maxRise);
      for (let py = yStart; py <= yEnd; py++) {
        buf[py * w + px] = col;
      }
    }
  }
}

function bakeIsometricPatch(opts: {
  readonly heightfield: JuliaHeightfield;
  readonly params: DeepFieldParams;
  readonly tier: number;
  readonly halfExtentM: number;
  readonly stepM: number;
  readonly displayScale: number;
  readonly drawCorePlaza: boolean;
  readonly featherBorderM: number;
  readonly sites?: TerritorySites | null;
  readonly roads?: TerritoryRoadNetwork | null;
}): BakedTerrainLayer {
  const {
    heightfield,
    params,
    tier,
    halfExtentM,
    stepM,
    displayScale,
    drawCorePlaza,
    featherBorderM,
    sites = null,
    roads = null,
  } = opts;
  const pal = buildTerrainPalette(params);
  const coreH = heightfield.coreHeight;
  const cityLights = tier >= 3;
  const roadLitStrength = tier >= 2 ? 0.56 + 0.08 * Math.min(tier, 5) : 0.3;
  const roadAsphalt: [number, number, number] = mixRgb([15, 19, 30], pal.filament, 0.06);
  const roadAsphaltAlt: [number, number, number] = mixRgb([20, 25, 38], pal.filament, 0.08);
  const roadShoulder: [number, number, number] = mixRgb(roadAsphalt, pal.filament, roadLitStrength);
  const roadCenterDash: [number, number, number] = mixRgb(roadAsphalt, pal.gold, 0.42);
  const terraceBase: [number, number, number] = mixRgb([25, 31, 46], pal.filament, 0.11);
  const terraceAlt: [number, number, number] = mixRgb([30, 37, 54], pal.filament, 0.13);
  const terraceRim: [number, number, number] = mixRgb(pal.filament, [255, 255, 255], 0.18);
  const builtTerraces: readonly TerraceFootprint[] = sites?.builtTerraces ?? [];

  const groundAt = (wx: number, wz: number): number =>
    sites ? territoryGroundHeightAt(wx, wz, heightfield, sites) : heightfield.heightAt(wx, wz);

  // Canvas pixel scales per 1 world metre
  const pxHalfW = TILE_HALF_W / displayScale;
  const pxHalfH = TILE_HALF_H / displayScale;
  const pxElev = ELEV_SCALE / displayScale;

  // Diamond half-size for one cell of size `stepM`
  const cellHalfW = Math.max(1, Math.round(stepM * pxHalfW));
  const cellHalfH = Math.max(1, Math.round(stepM * pxHalfH));

  const padX = cellHalfW + 8;
  const padTop = Math.ceil((44 * pxElev) + cellHalfH + 12);
  const padBot = Math.ceil((28 * pxElev) + cellHalfH + 16);

  const halfSpanX = Math.ceil(2 * halfExtentM * pxHalfW);
  const halfSpanY = Math.ceil(2 * halfExtentM * pxHalfH);

  const width = halfSpanX * 2 + padX * 2;
  const height = halfSpanY * 2 + padTop + padBot;
  const originX = halfSpanX + padX;
  const originY = halfSpanY + padTop;

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return {
      canvas,
      worldOffsetX: -originX * displayScale,
      worldOffsetY: -originY * displayScale,
      displayScale,
    };
  }

  const img = ctx.createImageData(width, height);
  const buf = new Uint32Array(img.data.buffer);

  const leftCol = packAbgr(pal.cliffLeft[0], pal.cliffLeft[1], pal.cliffLeft[2]);
  const rightCol = packAbgr(pal.cliffRight[0], pal.cliffRight[1], pal.cliffRight[2]);

  const cellsPerSide = Math.round((halfExtentM * 2) / stepM);

  // Back-to-front painter's pass: increasing z, increasing x -> strictly increasing depth (x + z)
  for (let iz = 0; iz <= cellsPerSide; iz++) {
    const wz = -halfExtentM + iz * stepM;
    for (let ix = 0; ix <= cellsPerSide; ix++) {
      const wx = -halfExtentM + ix * stepM;

      // Dithered edge feathering on the Core patch so it dissolves cleanly into the outer diamond
      if (featherBorderM > 0) {
        const edgeDist = halfExtentM - Math.max(Math.abs(wx), Math.abs(wz));
        if (edgeDist < featherBorderM) {
          const keepProb = clamp(edgeDist / featherBorderM, 0, 1);
          const bayer = (BAYER_4X4[((iz & 3) << 2) | (ix & 3)]! + 0.5) / 16.0;
          if (keepProb < bayer) continue;
        }
      }

      const hCur = groundAt(wx, wz);
      const hEast = groundAt(Math.min(HALF_M, wx + stepM), wz);
      const hSouth = groundAt(wx, Math.min(HALF_M, wz + stepM));
      const hWest = groundAt(Math.max(-HALF_M, wx - stepM), wz);
      const hNorth = groundAt(wx, Math.max(-HALF_M, wz - stepM));

      // Check whether this voxel belongs to a built outer-site terrace pad
      let onTerrace = false;
      let onTerraceRim = false;
      for (let ti = 0; ti < builtTerraces.length; ti++) {
        const tr = builtTerraces[ti]!;
        const dx = wx - tr.x;
        const dz = wz - tr.z;
        const dSq = dx * dx + dz * dz;
        const lim = tr.radius + stepM * 0.6;
        if (dSq <= lim * lim) {
          const d = Math.sqrt(dSq);
          onTerrace = true;
          if (Math.abs(d - tr.radius) <= stepM * 0.85) {
            onTerraceRim = true;
          }
          break;
        }
      }

      // Detect Julia coastline transition
      const inCur = heightfield.isInsideAt(wx, wz);
      const isCoast =
        !onTerrace &&
        (inCur !== heightfield.isInsideAt(Math.min(HALF_M, wx + stepM), wz) ||
          inCur !== heightfield.isInsideAt(wx, Math.min(HALF_M, wz + stepM)));

      const isBorder =
        !drawCorePlaza &&
        (Math.abs(wx) >= HALF_M - 5.5 || Math.abs(wz) >= HALF_M - 5.5);

      // Directional slope lighting from NW
      const gx = (hEast - hWest) / (2 * stepM);
      const gz = (hSouth - hNorth) / (2 * stepM);
      const slopeShade = -(gx * 0.7 + gz * 0.7);

      const cx = Math.round(originX + (wx - wz) * pxHalfW);
      const cy = Math.round(originY + (wx + wz) * pxHalfH - (hCur - coreH) * pxElev);

      let topRgb: [number, number, number];
      if (onTerrace) {
        if (onTerraceRim) {
          topRgb = terraceRim;
        } else {
          const check = ((ix >> 1) + (iz >> 1)) & 1;
          topRgb = check === 0 ? terraceBase : terraceAlt;
        }
      } else {
        topRgb = sampleElevationColor(
          hCur,
          slopeShade,
          ix,
          iz,
          isCoast,
          isBorder,
          cityLights,
          pal,
        );

        // Paint baked 91×91 A* TerritoryRoads (dark slate asphalt + glowing edge trim + center dashes)
        if (roads !== null) {
          const roadDist = sampleRoadFieldMeters(roads.field, roads.fieldTexSize, wx, wz);
          if (roadDist <= ROAD_HALF_W + 0.75) {
            if (roadDist >= ROAD_HALF_W - 1.15) {
              // Glowing territory-tinted road curb
              topRgb = roadShoulder;
            } else if (roadDist <= 0.85 && (((ix + iz) & 3) < 2)) {
              // Subtle dashed gold/amber centerline pixels
              topRgb = roadCenterDash;
            } else {
              const grain = ((ix * 3 + iz * 5) & 3) === 0;
              topRgb = grain ? roadAsphaltAlt : roadAsphalt;
            }
          }
        }
      }

      const dropM = Math.max(0, hCur - Math.min(hEast, hSouth));
      // Only extrude cliff risers on genuine drops — prevents dark edge chevrons on flat plains!
      const riserPx = dropM > 0.2 ? Math.ceil(dropM * pxElev) : 0;

      drawIsoVoxel(
        buf,
        width,
        height,
        cx,
        cy,
        cellHalfW,
        cellHalfH,
        riserPx,
        packAbgr(topRgb[0], topRgb[1], topRgb[2]),
        leftCol,
        rightCol,
      );
    }
  }

  // Paint crisp pixel-art Core Plaza details directly onto the flat Core plain (y = coreHeight)
  if (drawCorePlaza) {
    paintCorePlazaOverlay(buf, width, height, originX, originY, pxHalfW, pxHalfH, pal);
  }

  ctx.putImageData(img, 0, 0);

  return {
    canvas,
    worldOffsetX: -originX * displayScale,
    worldOffsetY: -originY * displayScale,
    displayScale,
  };
}

function paintCorePlazaOverlay(
  buf: Uint32Array,
  w: number,
  h: number,
  originX: number,
  originY: number,
  pxHalfW: number,
  pxHalfH: number,
  pal: TerrainPalette,
): void {
  const baseCol = packAbgr(pal.plazaBase[0], pal.plazaBase[1], pal.plazaBase[2]);
  const altCol = packAbgr(pal.plazaAlt[0], pal.plazaAlt[1], pal.plazaAlt[2]);
  const kerbCol = packAbgr(pal.plazaKerb[0], pal.plazaKerb[1], pal.plazaKerb[2]);
  const kerbDark = packAbgr(12, 15, 24);
  const glowCol = packAbgr(pal.plazaGlow[0], pal.plazaGlow[1], pal.plazaGlow[2]);
  const glowDim = packAbgr(
    pal.plazaGlow[0] * 0.45 + pal.plazaBase[0] * 0.55,
    pal.plazaGlow[1] * 0.45 + pal.plazaBase[1] * 0.55,
    pal.plazaGlow[2] * 0.45 + pal.plazaBase[2] * 0.55,
  );
  const latticeCol = packAbgr(
    pal.plazaGlow[0] * 0.24 + pal.plazaBase[0] * 0.76,
    pal.plazaGlow[1] * 0.24 + pal.plazaBase[1] * 0.76,
    pal.plazaGlow[2] * 0.24 + pal.plazaBase[2] * 0.76,
  );
  const goldCol = packAbgr(pal.gold[0], pal.gold[1], pal.gold[2]);
  const pathCol = packAbgr(32, 38, 52);

  // Bounding screen box for r <= 30 m at y = coreHeight
  const reachX = Math.ceil(64 * pxHalfW);
  const reachY = Math.ceil(64 * pxHalfH);
  const xMin = Math.max(0, originX - reachX);
  const xMax = Math.min(w - 1, originX + reachX);
  const yMin = Math.max(0, originY - reachY);
  const yMax = Math.min(h - 1, originY + reachY);

  // Direction vectors to Void Monolith & Arcade/Pub for plaza approach paths
  const monoLen = Math.hypot(VOID_MONOLITH_XZ.x, VOID_MONOLITH_XZ.z);
  const monoUx = VOID_MONOLITH_XZ.x / monoLen;
  const monoUz = VOID_MONOLITH_XZ.z / monoLen;
  const arcLen = Math.hypot(ARCADE_FRONT_XZ.x, ARCADE_FRONT_XZ.z);
  const arcUx = ARCADE_FRONT_XZ.x / arcLen;
  const arcUz = ARCADE_FRONT_XZ.z / arcLen;

  for (let py = yMin; py <= yMax; py++) {
    const sy = py - originY;
    const v = sy / pxHalfH; // x + z
    const rowOff = py * w;
    for (let px = xMin; px <= xMax; px++) {
      const sx = px - originX;
      const u = sx / pxHalfW; // x - z
      const wx = (u + v) * 0.5;
      const wz = (v - u) * 0.5;
      const r = Math.hypot(wx, wz);

      // Subtle approach pathways outside the main disc toward Void Monolith & Arcade/Pub
      if (r > PLAZA_RADIUS_M + 0.5 && r <= 32.5) {
        const projM = wx * monoUx + wz * monoUz;
        const perpM = Math.abs(-wx * monoUz + wz * monoUx);
        const projA = wx * arcUx + wz * arcUz;
        const perpA = Math.abs(-wx * arcUz + wz * arcUx);
        const onSouthAve = Math.abs(wx) < 2.0 && wz > PLAZA_RADIUS_M && wz < 28.5;
        const onMonoPath = projM > PLAZA_RADIUS_M - 0.5 && projM < 30.8 && perpM < 1.55;
        const onArcPath = projA > PLAZA_RADIUS_M - 0.5 && projA < 26.8 && perpA < 1.85;
        if (onSouthAve || onMonoPath || onArcPath) {
          // Taper South avenue cleanly into stepping pads near outer regolith
          if (onSouthAve && wz > 25.5 && Math.floor(wz * 1.4) % 2 === 0) {
            continue;
          }
          const edge =
            (onSouthAve && Math.abs(wx) > 1.75) ||
            (onMonoPath && perpM > 1.3) ||
            (onArcPath && perpA > 1.6);
          buf[rowOff + px] = edge ? glowDim : pathCol;
        }
        continue;
      }

      if (r > PLAZA_RADIUS_M + 0.5) continue;

      // Stepped plaza kerb ring
      if (r > PLAZA_RADIUS_M - 0.15) {
        buf[rowOff + px] = r > PLAZA_RADIUS_M + 0.2 ? kerbDark : kerbCol;
        continue;
      }

      // Base alternating 2 m metal plate tiles
      const tileCheck = ((Math.floor(wx * 0.5) + Math.floor(wz * 0.5)) & 1) === 0;
      let col = tileCheck ? baseCol : altCol;

      // Subtle plate seams every 2 m
      const fx = Math.abs(wx - Math.round(wx * 0.5) * 2);
      const fz = Math.abs(wz - Math.round(wz * 0.5) * 2);
      if (fx < 0.06 || fz < 0.06) {
        col = kerbDark;
      }

      // WorldLattice 3 m grid inside ±21 m + golden Centre Cell (±1.5 m)
      if (Math.abs(wx) <= WORLD_LATTICE_EXTENT_M && Math.abs(wz) <= WORLD_LATTICE_EXTENT_M) {
        const halfCell = WORLD_LATTICE_CELL_M * 0.5;
        const lx = Math.abs(((wx + halfCell) % WORLD_LATTICE_CELL_M + WORLD_LATTICE_CELL_M) % WORLD_LATTICE_CELL_M - halfCell);
        const lz = Math.abs(((wz + halfCell) % WORLD_LATTICE_CELL_M + WORLD_LATTICE_CELL_M) % WORLD_LATTICE_CELL_M - halfCell);
        if (lx > halfCell - 0.075 || lz > halfCell - 0.075) {
          col = latticeCol;
        }
        // Centre cell golden border
        const onCenterBox =
          (Math.abs(Math.abs(wx) - halfCell) < 0.12 && Math.abs(wz) <= halfCell + 0.12) ||
          (Math.abs(Math.abs(wz) - halfCell) < 0.12 && Math.abs(wx) <= halfCell + 0.12);
        if (onCenterBox) {
          col = goldCol;
        }
      }

      // 24 radial light lines / joints between r = 10.9 m and r = 21.1 m (CoreDressing._plaza)
      if (r >= 10.9 && r <= PLAZA_RADIUS_M - 0.9) {
        const ang = Math.atan2(wz, wx);
        const sector = ((ang / (Math.PI * 2)) * 24 + 24) % 24;
        const idx = Math.floor(sector);
        const distFromMid = Math.abs(sector - idx - 0.5) * ((Math.PI * 2 * r) / 24);
        if (distFromMid < 0.09) {
          col = (idx & 1) === 0 ? glowDim : kerbCol;
        }
      }

      // Glowing inlaid rings at r = 10.6 m and r = 21.4 m
      if (Math.abs(r - 10.6) < 0.14 || Math.abs(r - (PLAZA_RADIUS_M - 0.6)) < 0.16) {
        col = glowCol;
      }

      // Inner Room floor disc (r <= 6.0 m) — slightly darker sanctuary circle with subtle concentric ring
      if (r < 5.9) {
        col = Math.abs(r - 3.0) < 0.11 ? glowDim : tileCheck ? kerbDark : baseCol;
      }

      // Arrival avenue from Room doorway (0, 6) through Arrival (0, 16) to Plaza rim (0, 22)
      if (wz >= 6.4 && wz <= PLAZA_RADIUS_M - 0.2 && Math.abs(wx) <= 1.85) {
        if (Math.abs(wx) > 1.62) {
          col = glowDim;
        } else if (Math.abs(wz - 16.0) < 0.95 && Math.hypot(wx, wz - 16.0) > 0.72 && Math.hypot(wx, wz - 16.0) < 0.96) {
          // Arrival chevron/beacon ring at (0, 16)
          col = glowCol;
        }
      }

      buf[rowOff + px] = col;
    }
  }
}

/**
 * Bakes both the full 724 m Outer Territory Diamond (with flat site terraces &
 * 91×91 A* roads) and the crisp 1:1 pixel-art Core Plaza & Skyline layer (`±64 m`).
 */
export function bakeTerritoryTerrain(
  heightfield: JuliaHeightfield,
  params: DeepFieldParams,
  tier: number,
  sites?: TerritorySites | null,
  roads?: TerritoryRoadNetwork | null,
): BakedTerritoryTerrain {
  const outer = bakeIsometricPatch({
    heightfield,
    params,
    tier,
    halfExtentM: HALF_M,
    stepM: 2.0,
    displayScale: 8,
    drawCorePlaza: false,
    featherBorderM: 0,
    sites: sites ?? null,
    roads: roads ?? null,
  });

  const core = bakeIsometricPatch({
    heightfield,
    params,
    tier,
    halfExtentM: 64.0,
    stepM: 1.0,
    displayScale: ART_PIXEL_SCALE,
    drawCorePlaza: true,
    featherBorderM: 7.0,
    sites: sites ?? null,
    roads: roads ?? null,
  });

  return { outer, core };
}

/**
 * Bakes a crisp north-up pixel-art miniature terrain map (`size × size`) for
 * the Pixel Atelier Minimap showing Julia coastlines, elevation contours, A*
 * roads, Core Plaza, and built outer-site terraces.
 */
export function bakeMinimapCanvas(
  heightfield: JuliaHeightfield,
  params: DeepFieldParams,
  tier: number,
  sites?: TerritorySites | null,
  roads?: TerritoryRoadNetwork | null,
  size: number = 188,
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  const pal = buildTerrainPalette(params);
  const img = ctx.createImageData(size, size);
  const buf = new Uint32Array(img.data.buffer);
  const stepM = SIZE_M / size;
  const cityLights = tier >= 3;
  const roadCoreCol: [number, number, number] = mixRgb([12, 16, 26], pal.filament, 0.2);
  const roadEdgeCol: [number, number, number] = mixRgb([24, 34, 52], pal.filament, tier >= 2 ? 0.72 : 0.45);
  const builtTerraces = sites?.builtTerraces ?? [];

  for (let py = 0; py < size; py++) {
    const wz = -HALF_M + (py + 0.5) * stepM;
    const rowOff = py * size;
    for (let px = 0; px < size; px++) {
      const wx = -HALF_M + (px + 0.5) * stepM;
      const hCur = heightfield.heightAt(wx, wz);
      const hE = heightfield.heightAt(Math.min(HALF_M, wx + stepM), wz);
      const hS = heightfield.heightAt(wx, Math.min(HALF_M, wz + stepM));
      const inCur = heightfield.isInsideAt(wx, wz);
      const isCoast =
        inCur !== heightfield.isInsideAt(Math.min(HALF_M, wx + stepM), wz) ||
        inCur !== heightfield.isInsideAt(wx, Math.min(HALF_M, wz + stepM));

      const slopeShade = -((hE - hCur) / stepM * 0.6 + (hS - hCur) / stepM * 0.6);
      let rgb = sampleElevationColor(hCur, slopeShade, px, py, isCoast, false, cityLights, pal);

      // Core Plaza disc
      const rCore = Math.hypot(wx, wz);
      if (rCore <= PLAZA_RADIUS_M) {
        rgb = rCore >= PLAZA_RADIUS_M - 3.5 ? pal.plazaGlow : pal.plazaAlt;
      } else {
        // Built outer-site terrace discs
        let inTerrace = false;
        for (let ti = 0; ti < builtTerraces.length; ti++) {
          const tr = builtTerraces[ti]!;
          const d = Math.hypot(wx - tr.x, wz - tr.z);
          if (d <= tr.radius) {
            inTerrace = true;
            rgb =
              d >= tr.radius - 3.8
                ? tr.kind === "ring"
                  ? pal.gold
                  : pal.plazaGlow
                : mixRgb(pal.plazaBase, pal.filament, 0.14);
            break;
          }
        }

        // Crisp A* road overlay
        if (!inTerrace && roads) {
          const rd = sampleRoadFieldMeters(roads.field, roads.fieldTexSize, wx, wz);
          if (rd <= ROAD_HALF_W + 2.2) {
            rgb = rd <= ROAD_HALF_W - 0.6 ? roadCoreCol : roadEdgeCol;
          }
        }
      }

      buf[rowOff + px] = packAbgr(rgb[0], rgb[1], rgb[2], 255);
    }
  }

  ctx.putImageData(img, 0, 0);
  return canvas;
}

/**
 * Procedurally bakes a crisp pixel-art Julia set square for the Rod (`c`) and
 * Cone (`c̄`) Pylon plates and the Pixel Atelier HUD Territory Crest medallion.
 */
export function bakeJuliaCanvas(
  params: DeepFieldParams,
  opts: { readonly mirror?: boolean; readonly size?: number; readonly circularMask?: boolean } = {},
): HTMLCanvasElement {
  const size = opts.size ?? 44;
  const mirror = opts.mirror ?? false;
  const circular = opts.circularMask ?? false;

  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  const img = ctx.createImageData(size, size);
  const buf = new Uint32Array(img.data.buffer);

  const c0 = params.c[0];
  const c1 = mirror ? -params.c[1] : params.c[1];
  const power = params.power;
  const extent = params.extent * 1.08;
  const ca = Math.cos(params.rotation);
  const sa = Math.sin(params.rotation);
  const col1 = rgb255(params.color);
  const col2 = rgb255(params.color2);
  const maxIter = 56;
  const half = (size - 1) * 0.5;

  for (let py = 0; py < size; py++) {
    const ny = (py - half) / half;
    for (let px = 0; px < size; px++) {
      const nx = (px - half) / half;
      const dist = Math.hypot(nx, ny);
      if (circular && dist > 0.98) {
        continue;
      }

      const ux = nx * extent;
      const uy = ny * extent;
      let zx = ux * ca - uy * sa;
      let zy = ux * sa + uy * ca;
      let trap = 1e9;
      let iter = 0;

      while (iter < maxIter) {
        let rx = 1.0;
        let ry = 0.0;
        for (let e = 0; e < power; e++) {
          const t = rx * zx - ry * zy;
          ry = rx * zy + ry * zx;
          rx = t;
        }
        zx = rx + c0;
        zy = ry + c1;
        const m = zx * zx + zy * zy;
        if (m < trap) trap = m;
        if (m > 16.0) break;
        iter++;
      }

      let r: number;
      let g: number;
      let b: number;
      if (iter >= maxIter) {
        const t = clamp(Math.sqrt(trap) * 0.85, 0, 1);
        const inner = mixRgb(col1, col2, t);
        r = inner[0] * (0.28 + 0.52 * (1 - t));
        g = inner[1] * (0.28 + 0.52 * (1 - t));
        b = inner[2] * (0.28 + 0.52 * (1 - t));
      } else {
        const glow = Math.pow(iter / maxIter, 0.65);
        const edge = mixRgb(col2, col1, glow);
        const bg: [number, number, number] = [8, 11, 19];
        const mixed = mixRgb(bg, edge, clamp(glow * 1.45, 0, 1));
        r = mixed[0];
        g = mixed[1];
        b = mixed[2];
      }

      if (circular && dist > 0.88) {
        const rim = mixRgb(col1, [255, 255, 255], 0.3);
        r = rim[0];
        g = rim[1];
        b = rim[2];
      }

      buf[py * size + px] = packAbgr(r, g, b, 255);
    }
  }

  ctx.putImageData(img, 0, 0);
  return canvas;
}
