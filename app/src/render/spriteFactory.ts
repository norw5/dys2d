/**
 * Modular Palette-Swapped Pixel-Art Avatar Renderer (`nearest`, crisp 1 px outline).
 *
 * Procedurally bakes crisp 22×30 art-pixel textures (displayed at 2× = 44×60
 * screen px) supporting:
 *  - All 8 `Outfits.KINDS` designs with exact `Outfits.colors(kind, seed)` 8-slot palettes
 *  - Male & female subtle silhouette proportions
 *  - All 15 `AvatarHeads.KINDS` creature heads (matched to `avatar_heads.gd` colors & traits)
 *  - All 4 `AvatarHeads.ACCESSORIES` (`crown`, `halo`, `horns`, `wizard`)
 *  - All 4 isometric diagonal facings (`front-left`, `front-right`, `back-left`, `back-right`)
 *  - Poses: `idle` (2f), `walk` (4f), `crouch` (1f), `hop` (1f), `dance` (4f)
 *  - Automatic X-ray silhouette texture for occluded avatars (AGENTS.md §3.11)
 */

import { CanvasSource, Texture } from "pixi.js";
import {
  Outfits,
  type AccessoryKind,
  type BodyKind,
  type HeadKind,
  type OutfitColors,
  type OutfitKind,
} from "@/world/avatars";
import type { IsoFacing } from "./projection";

export const AVATAR_ART_W = 24;
export const AVATAR_ART_H = 32;
export const AVATAR_ANCHOR_X = 0.5;
export const AVATAR_ANCHOR_Y = 29 / AVATAR_ART_H; // foot contact baseline

export type AvatarPose = "idle" | "walk" | "crouch" | "hop" | "dance";

export interface AvatarAppearance {
  readonly body: BodyKind;
  readonly outfit: OutfitKind;
  readonly outfitSeed: number;
  readonly head: HeadKind;
  readonly accessories: readonly AccessoryKind[];
}

export interface AvatarTexturePair {
  readonly sprite: Texture;
  readonly xray: Texture;
}

// --- Tiny Integer Pixel Canvas Buffer ----------------------------------------

class PixelGrid {
  readonly w: number;
  readonly h: number;
  readonly data: Uint32Array;

  constructor(w: number, h: number) {
    this.w = w;
    this.h = h;
    this.data = new Uint32Array(w * h);
  }

  set(x: number, y: number, color: number): void {
    const ix = Math.trunc(x);
    const iy = Math.trunc(y);
    if (ix < 0 || ix >= this.w || iy < 0 || iy >= this.h) return;
    this.data[iy * this.w + ix] = color;
  }

  get(x: number, y: number): number {
    const ix = Math.trunc(x);
    const iy = Math.trunc(y);
    if (ix < 0 || ix >= this.w || iy < 0 || iy >= this.h) return 0;
    return this.data[iy * this.w + ix]!;
  }

  rect(x: number, y: number, w: number, h: number, color: number): void {
    const x0 = Math.trunc(x);
    const y0 = Math.trunc(y);
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        this.set(x0 + dx, y0 + dy, color);
      }
    }
  }

  hline(x: number, y: number, len: number, color: number): void {
    this.rect(x, y, len, 1, color);
  }

  vline(x: number, y: number, len: number, color: number): void {
    this.rect(x, y, 1, len, color);
  }

  flipHorizontal(): void {
    for (let y = 0; y < this.h; y++) {
      const row = y * this.w;
      for (let x = 0; x < (this.w >> 1); x++) {
        const opp = this.w - 1 - x;
        const tmp = this.data[row + x]!;
        this.data[row + x] = this.data[row + opp]!;
        this.data[row + opp] = tmp;
      }
    }
  }

  /** Adds a crisp 1 px 4-neighbor dark outline around opaque pixels. */
  applyOutline(outlineCol: number): void {
    const copy = new Uint32Array(this.data);
    for (let y = 1; y < this.h - 1; y++) {
      const row = y * this.w;
      for (let x = 1; x < this.w - 1; x++) {
        if ((copy[row + x]! >>> 24) !== 0) continue;
        if (
          (copy[row + x - 1]! >>> 24) > 0 ||
          (copy[row + x + 1]! >>> 24) > 0 ||
          (copy[row - this.w + x]! >>> 24) > 0 ||
          (copy[row + this.w + x]! >>> 24) > 0
        ) {
          this.data[row + x] = outlineCol;
        }
      }
    }
  }

  toCanvas(): HTMLCanvasElement {
    const canvas = document.createElement("canvas");
    canvas.width = this.w;
    canvas.height = this.h;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      const img = ctx.createImageData(this.w, this.h);
      new Uint32Array(img.data.buffer).set(this.data);
      ctx.putImageData(img, 0, 0);
    }
    return canvas;
  }

  /** Builds an X-ray silhouette canvas (crisp 1 px tinted outline + faint translucent fill). */
  toXrayCanvas(outlineRgb: readonly [number, number, number]): HTMLCanvasElement {
    const out = new PixelGrid(this.w, this.h);
    const edge = rgba(outlineRgb[0], outlineRgb[1], outlineRgb[2], 235);
    const fill = rgba(outlineRgb[0], outlineRgb[1], outlineRgb[2], 58);

    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        if ((this.get(x, y) >>> 24) === 0) continue;
        const isEdge =
          (this.get(x - 1, y) >>> 24) === 0 ||
          (this.get(x + 1, y) >>> 24) === 0 ||
          (this.get(x, y - 1) >>> 24) === 0 ||
          (this.get(x, y + 1) >>> 24) === 0;
        out.set(x, y, isEdge ? edge : fill);
      }
    }
    return out.toCanvas();
  }
}

// --- Color Packing & Shading -------------------------------------------------

function rgba(r: number, g: number, b: number, a: number = 255): number {
  const cr = r < 0 ? 0 : r > 255 ? 255 : r | 0;
  const cg = g < 0 ? 0 : g > 255 ? 255 : g | 0;
  const cb = b < 0 ? 0 : b > 255 ? 255 : b | 0;
  const ca = a < 0 ? 0 : a > 255 ? 255 : a | 0;
  return ((ca << 24) | (cb << 16) | (cg << 8) | cr) >>> 0;
}

function hex(s: string, alpha: number = 255): number {
  const clean = s.startsWith("#") ? s.slice(1) : s;
  const n = Number.parseInt(clean, 16) & 0xffffff;
  return rgba((n >> 16) & 255, (n >> 8) & 255, n & 255, alpha);
}

function shadeHex(s: string, factor: number): number {
  const clean = s.startsWith("#") ? s.slice(1) : s;
  const n = Number.parseInt(clean, 16) & 0xffffff;
  return rgba(
    Math.round(((n >> 16) & 255) * factor),
    Math.round(((n >> 8) & 255) * factor),
    Math.round((n & 255) * factor),
    255,
  );
}

const OUTLINE_COL = rgba(9, 11, 18, 255);
const EYE_WHITE = rgba(244, 244, 238, 255);
const EYE_DARK = rgba(16, 14, 20, 255);

// --- Body & All 8 Outfits Renderer -------------------------------------------

function drawBodyAndOutfit(
  g: PixelGrid,
  body: BodyKind,
  outfit: OutfitKind,
  colors: OutfitColors,
  isBack: boolean,
  pose: AvatarPose,
  frame: number,
): { readonly headOffsetY: number } {
  const cMain = hex(colors.main);
  const cMainDark = shadeHex(colors.main, 0.72);
  const cMainLight = shadeHex(colors.main, 1.2);
  const cLight = hex(colors.light);
  const cBottom = hex(colors.bottom);
  const cBottomDark = shadeHex(colors.bottom, 0.75);
  const cLeather = hex(colors.leather);
  const cBoots = hex(colors.boots);
  const cMetal = hex(colors.metal);
  const cAccent = hex(colors.accent);
  const cSkin = hex(colors.skin);

  const isFemale = body === "female";
  const f4 = ((frame % 4) + 4) % 4;
  const f2 = ((frame % 2) + 2) % 2;

  // Compute limb & bob offsets by pose
  let bobY = 0;
  let lLegY = 0;
  let rLegY = 0;
  let lLegX = 0;
  let rLegX = 0;
  let lArmY = 0;
  let rArmY = 0;
  let armsUp = false;

  if (pose === "idle") {
    bobY = f2 === 1 ? 1 : 0;
  } else if (pose === "walk") {
    bobY = f4 === 1 || f4 === 3 ? -1 : 0;
    if (f4 === 0) {
      lLegX = -1;
      lLegY = -1;
      rLegX = 1;
      lArmY = 1;
      rArmY = -1;
    } else if (f4 === 2) {
      lLegX = 1;
      rLegX = -1;
      rLegY = -1;
      lArmY = -1;
      rArmY = 1;
    }
  } else if (pose === "crouch") {
    bobY = 3;
    lLegY = -1;
    rLegY = -1;
  } else if (pose === "hop") {
    bobY = -1;
    lLegY = -2;
    rLegY = -2;
    lLegX = -1;
    rLegX = 1;
    lArmY = -2;
    rArmY = -2;
  } else if (pose === "dance") {
    bobY = f4 === 1 || f4 === 3 ? -1 : 1;
    lLegX = f4 === 0 ? -1 : f4 === 2 ? 1 : 0;
    rLegX = f4 === 0 ? 1 : f4 === 2 ? -1 : 0;
    armsUp = true;
    lArmY = f4 < 2 ? -2 : 0;
    rArmY = f4 < 2 ? 0 : -2;
  }

  const baseFootY = 27;
  const torsoTop = 15 + bobY;
  const torsoH = pose === "crouch" ? 6 : 7;
  const waistY = torsoTop + torsoH - 1;
  const torsoLeft = isFemale ? 9 : 8;
  const torsoW = isFemale ? 6 : 8;

  // --- Legs & Boots ---
  const legLen = pose === "crouch" ? 4 : 5;
  const leftFootY = baseFootY + lLegY;
  const rightFootY = baseFootY + rLegY;
  const lX = 9 + lLegX;
  const rX = 13 + rLegX;

  if (outfit === "robe") {
    // Flowing void robe skirt down to ankles
    const skirtTop = waistY;
    const skirtBot = baseFootY - 1 + Math.min(0, bobY);
    for (let y = skirtTop; y <= skirtBot; y++) {
      const flare = y >= skirtBot - 2 ? 1 : 0;
      g.hline(8 - flare, y, 8 + flare * 2, y % 2 === 0 ? cMain : cMainDark);
    }
    // Robe center sash / trim
    if (!isBack) {
      g.vline(11, skirtTop, skirtBot - skirtTop + 1, cAccent);
      g.set(11, skirtTop, cMetal);
    }
    // Peeking boots
    g.rect(lX, leftFootY, 2, 2, cBoots);
    g.rect(rX, rightFootY, 2, 2, cBoots);
  } else {
    // Standard two-leg trousers + boots
    g.rect(lX, leftFootY - legLen, 2, legLen, cBottomDark);
    g.rect(lX, leftFootY - legLen, 1, legLen, cBottom);
    g.rect(rX, rightFootY - legLen, 2, legLen, cBottom);
    g.rect(rX + 1, rightFootY - legLen, 1, legLen, cBottomDark);

    // Boots
    g.rect(lX, leftFootY - 1, 2, 2, cBoots);
    g.rect(rX, rightFootY - 1, 2, 2, cBoots);
    if (outfit === "flightsuit" || outfit === "overalls") {
      g.hline(lX, leftFootY - 2, 2, cBoots);
      g.hline(rX, rightFootY - 2, 2, cBoots);
    }
  }

  // --- Longcoat / Jacket Back Skirt ---
  if (outfit === "longcoat") {
    const coatBot = baseFootY - 2 + Math.min(0, bobY);
    g.rect(7, waistY, 2, coatBot - waistY + 1, cMainDark);
    g.rect(15, waistY, 2, coatBot - waistY + 1, cMain);
    if (isBack) {
      g.rect(8, waistY, 8, coatBot - waistY + 1, cMain);
      g.vline(12, waistY + 1, coatBot - waistY, cMainDark);
    } else {
      g.vline(9, waistY, coatBot - waistY + 1, cAccent);
      g.vline(14, waistY, coatBot - waistY + 1, cAccent);
    }
  }

  // --- Torso Base ---
  g.rect(torsoLeft, torsoTop, torsoW, torsoH, cMain);
  // Subtle isometric right-side shadow & left-top specular highlight
  g.vline(torsoLeft + torsoW - 1, torsoTop, torsoH, cMainDark);
  g.hline(torsoLeft, torsoTop, torsoW - 1, cMainLight);

  // --- Outfit-Specific Tailoring Details ---
  switch (outfit) {
    case "pilot":
      // Fur collar + leather harness & metal buckle
      g.hline(torsoLeft, torsoTop, torsoW, cAccent);
      g.hline(torsoLeft + 1, torsoTop - 1, torsoW - 2, cLight);
      if (!isBack) {
        g.vline(11, torsoTop + 1, torsoH - 1, cLight);
        g.hline(torsoLeft, waistY, torsoW, cLeather);
        g.set(11, waistY, cMetal);
      } else {
        g.hline(torsoLeft, waistY, torsoW, cLeather);
      }
      break;

    case "longcoat":
      // High collar + open coat front showing inner shirt & lapels
      g.hline(torsoLeft, torsoTop - 1, torsoW, cAccent);
      if (!isBack) {
        g.rect(11, torsoTop + 1, 2, torsoH - 1, cLight);
        g.vline(10, torsoTop + 1, torsoH - 2, cAccent);
        g.vline(13, torsoTop + 1, torsoH - 2, cAccent);
      }
      break;

    case "hoodie":
      // Hood resting behind shoulders + front kangaroo pocket + drawstrings
      g.hline(torsoLeft + 1, torsoTop - 1, torsoW - 2, cLight);
      if (isBack) {
        g.rect(9, torsoTop, 6, 3, cLight);
      } else {
        g.rect(torsoLeft + 1, waistY - 1, torsoW - 2, 2, cMainDark);
        g.set(10, torsoTop + 1, cLight);
        g.set(13, torsoTop + 1, cLight);
      }
      break;

    case "flightsuit":
      // Contrast collar, chest bands, utility belt
      g.hline(torsoLeft + 1, torsoTop, torsoW - 2, cAccent);
      g.hline(torsoLeft, torsoTop + 2, torsoW, cLight);
      g.hline(torsoLeft, waistY, torsoW, cLeather);
      g.set(11, waistY, cMetal);
      break;

    case "robe":
      // Hood cowl & diagonal sash
      g.hline(torsoLeft, torsoTop - 1, torsoW, cAccent);
      g.hline(torsoLeft, waistY, torsoW, cLeather);
      if (!isBack) {
        for (let i = 0; i < 4; i++) {
          g.set(torsoLeft + 1 + i, torsoTop + 1 + i, cMetal);
        }
      }
      break;

    case "street":
      // Crisp inner tee + open overshirt / casual belt
      if (!isBack) {
        g.rect(10, torsoTop + 1, 4, torsoH - 2, cLight);
        g.hline(torsoLeft, waistY, torsoW, cLeather);
      } else {
        g.hline(torsoLeft, torsoTop + 2, torsoW, cAccent);
      }
      break;

    case "formal":
      // Crisp dress shirt V + tie + brass buttons
      if (!isBack) {
        g.rect(10, torsoTop, 4, 3, cLight);
        g.vline(11, torsoTop + 1, 4, cAccent);
        g.set(11, waistY - 1, cMetal);
        g.set(12, waistY - 1, cMetal);
      } else {
        g.hline(torsoLeft, torsoTop, torsoW, cMainLight);
      }
      break;

    case "overalls":
      // Light undershirt + bib & straps + metal clasps
      g.rect(torsoLeft, torsoTop, torsoW, 2, cLight);
      if (!isBack) {
        g.rect(torsoLeft + 1, torsoTop + 2, torsoW - 2, torsoH - 2, cMain);
        g.set(torsoLeft + 1, torsoTop + 1, cMain);
        g.set(torsoLeft + torsoW - 2, torsoTop + 1, cMain);
        g.set(torsoLeft + 1, torsoTop + 2, cMetal);
        g.set(torsoLeft + torsoW - 2, torsoTop + 2, cMetal);
        g.hline(torsoLeft + 1, waistY, torsoW - 2, cAccent);
      } else {
        g.vline(torsoLeft + 1, torsoTop, torsoH, cMain);
        g.vline(torsoLeft + torsoW - 2, torsoTop, torsoH, cMain);
        g.rect(torsoLeft + 1, torsoTop + 3, torsoW - 2, torsoH - 3, cMain);
      }
      break;
  }

  // --- Arms & Hands ---
  const sleeveCol = outfit === "overalls" ? cLight : cMain;
  const sleeveDark = outfit === "overalls" ? shadeHex(colors.light, 0.8) : cMainDark;
  const lArmX = torsoLeft - 2;
  const rArmX = torsoLeft + torsoW;

  if (armsUp) {
    // Festive raised dance arms
    g.rect(lArmX, torsoTop - 2 + lArmY, 2, 4, sleeveCol);
    g.rect(lArmX, torsoTop - 3 + lArmY, 2, 1, cSkin);
    g.rect(rArmX, torsoTop - 2 + rArmY, 2, 4, sleeveDark);
    g.rect(rArmX, torsoTop - 3 + rArmY, 2, 1, cSkin);
  } else {
    g.rect(lArmX, torsoTop + 1 + lArmY, 2, 4, sleeveCol);
    g.rect(lArmX, torsoTop + 5 + lArmY, 2, 2, cSkin);
    g.rect(rArmX, torsoTop + 1 + rArmY, 2, 4, sleeveDark);
    g.rect(rArmX, torsoTop + 5 + rArmY, 2, 2, cSkin);
  }

  return { headOffsetY: bobY };
}

// --- All 15 Iconic Pixel Creature Heads --------------------------------------

function drawHead(
  g: PixelGrid,
  head: HeadKind,
  skinHex: string,
  isBack: boolean,
  yOff: number,
): number {
  // Base head box sits around x = 8..15 (w=8), y = 7..14 (h=8) shifted by yOff.
  // Returns `accTopY` (pixel Y row where accessories attach).
  const y0 = 7 + yOff;

  switch (head) {
    case "bear": {
      const fur = rgba(138, 94, 58);
      const furDark = rgba(102, 68, 40);
      const tan = rgba(210, 174, 128);
      // Round ears
      g.rect(7, y0 - 2, 3, 3, fur);
      g.set(8, y0 - 1, tan);
      g.rect(14, y0 - 2, 3, 3, fur);
      g.set(15, y0 - 1, tan);
      // Cranium
      g.rect(8, y0, 8, 7, fur);
      g.hline(9, y0 - 1, 6, fur);
      g.vline(15, y0, 7, furDark);
      if (!isBack) {
        // Tan snout & dark nose (slightly left for front-left 3/4 view!)
        g.rect(8, y0 + 3, 5, 4, tan);
        g.hline(9, y0 + 3, 3, rgba(22, 16, 16));
        g.set(9, y0 + 5, rgba(45, 25, 20));
        // Eyes
        g.set(9, y0 + 1, EYE_WHITE);
        g.set(9, y0 + 2, EYE_DARK);
        g.set(13, y0 + 1, EYE_WHITE);
        g.set(13, y0 + 2, EYE_DARK);
      }
      return y0 - 2;
    }

    case "human": {
      const skin = hex(skinHex);
      const skinDark = shadeHex(skinHex, 0.82);
      const hair = rgba(44, 34, 48);
      const hairHi = rgba(70, 56, 76);
      g.rect(8, y0, 8, 7, skin);
      g.vline(15, y0, 7, skinDark);
      // Styled pixel hair cap
      g.rect(8, y0 - 1, 8, 3, hair);
      g.hline(9, y0 - 1, 5, hairHi);
      if (isBack) {
        g.rect(8, y0, 8, 6, hair);
        g.hline(9, y0, 6, hairHi);
      } else {
        g.vline(14, y0 + 1, 4, hair);
        g.set(9, y0 + 3, EYE_DARK);
        g.set(12, y0 + 3, EYE_DARK);
        g.hline(10, y0 + 5, 2, skinDark);
      }
      return y0 - 1;
    }

    case "rat": {
      const fur = rgba(116, 112, 120);
      const furDark = rgba(86, 82, 90);
      const pink = rgba(238, 158, 170);
      const tooth = rgba(250, 244, 214);
      // Big round pink-lined ears
      g.rect(6, y0 - 3, 4, 4, fur);
      g.rect(7, y0 - 2, 2, 2, pink);
      g.rect(14, y0 - 3, 4, 4, fur);
      g.rect(15, y0 - 2, 2, 2, pink);
      // Head
      g.rect(8, y0, 8, 7, fur);
      g.vline(15, y0, 7, furDark);
      if (!isBack) {
        // Pointed snout extending front-left
        g.rect(5, y0 + 3, 4, 3, fur);
        g.set(4, y0 + 4, pink); // pink nose tip
        g.set(6, y0 + 6, tooth); // buck tooth
        g.set(7, y0 + 6, tooth);
        // Ruby glint eyes
        g.set(9, y0 + 1, rgba(165, 28, 38));
        g.set(12, y0 + 1, rgba(165, 28, 38));
        g.set(9, y0 + 2, EYE_WHITE);
      }
      return y0 - 2;
    }

    case "alien": {
      const skin = rgba(140, 206, 144);
      const skinHi = rgba(176, 232, 176);
      const skinDark = rgba(96, 150, 102);
      // Bulbous cranium + narrow chin
      g.rect(7, y0 - 1, 10, 5, skin);
      g.hline(8, y0 - 2, 8, skinHi);
      g.rect(9, y0 + 4, 6, 3, skin);
      g.vline(16, y0 - 1, 5, skinDark);
      if (!isBack) {
        // Large slanted glossy black eyes with mint shine
        g.rect(8, y0 + 1, 3, 2, EYE_DARK);
        g.set(8, y0 + 1, rgba(195, 255, 228));
        g.rect(12, y0 + 1, 3, 2, EYE_DARK);
        g.set(12, y0 + 1, rgba(195, 255, 228));
        g.hline(10, y0 + 5, 2, skinDark);
      }
      return y0 - 2;
    }

    case "frog": {
      const skin = rgba(86, 162, 60);
      const skinHi = rgba(118, 198, 86);
      const lip = rgba(152, 86, 62);
      // Raised eye bumps
      g.rect(7, y0 - 2, 3, 3, skinHi);
      g.rect(13, y0 - 2, 3, 3, skinHi);
      // Wide frog head
      g.rect(6, y0 + 1, 11, 6, skin);
      if (!isBack) {
        g.set(8, y0 - 1, EYE_WHITE);
        g.set(8, y0, EYE_DARK);
        g.set(14, y0 - 1, EYE_WHITE);
        g.set(14, y0, EYE_DARK);
        // Wide Pepe-style warm grin
        g.hline(7, y0 + 4, 8, lip);
        g.hline(8, y0 + 5, 6, lip);
      }
      return y0 - 2;
    }

    case "dog": {
      const fur = rgba(188, 134, 72);
      const ear = rgba(112, 74, 38);
      const muzzle = rgba(236, 214, 178);
      const tongue = rgba(224, 92, 108);
      // Floppy side ears
      g.rect(6, y0, 2, 6, ear);
      g.rect(16, y0, 2, 6, ear);
      // Head
      g.rect(8, y0 - 1, 8, 8, fur);
      if (!isBack) {
        g.rect(7, y0 + 3, 6, 4, muzzle);
        g.hline(8, y0 + 3, 3, EYE_DARK); // black nose
        g.rect(9, y0 + 6, 2, 2, tongue); // happy tongue
        g.set(9, y0 + 1, EYE_DARK);
        g.set(13, y0 + 1, EYE_DARK);
      }
      return y0 - 1;
    }

    case "cat": {
      const fur = rgba(146, 148, 158);
      const furDark = rgba(108, 110, 120);
      const muzzle = rgba(232, 226, 220);
      const green = rgba(146, 226, 72);
      const nose = rgba(234, 120, 136);
      // Pointed triangular ears
      g.rect(7, y0 - 3, 3, 3, fur);
      g.set(8, y0 - 3, fur);
      g.set(8, y0 - 1, nose);
      g.rect(14, y0 - 3, 3, 3, fur);
      g.set(15, y0 - 1, nose);
      g.rect(8, y0, 8, 7, fur);
      g.vline(15, y0, 7, furDark);
      if (!isBack) {
        g.rect(8, y0 + 4, 5, 3, muzzle);
        g.set(10, y0 + 4, nose);
        // Glowing green slit eyes
        g.rect(8, y0 + 1, 2, 2, green);
        g.set(9, y0 + 1, EYE_DARK);
        g.rect(12, y0 + 1, 2, 2, green);
        g.set(13, y0 + 1, EYE_DARK);
      }
      return y0 - 2;
    }

    case "skull": {
      const bone = rgba(234, 226, 204);
      const boneDark = rgba(180, 170, 148);
      const redGlow = rgba(255, 68, 56);
      g.rect(8, y0 - 1, 8, 6, bone);
      g.rect(9, y0 + 5, 6, 3, bone);
      g.vline(15, y0 - 1, 6, boneDark);
      if (!isBack) {
        // Hollow sockets + red ember eyes
        g.rect(8, y0 + 1, 3, 2, EYE_DARK);
        g.set(9, y0 + 2, redGlow);
        g.rect(12, y0 + 1, 3, 2, EYE_DARK);
        g.set(13, y0 + 2, redGlow);
        // Nasal cavity + teeth
        g.set(11, y0 + 3, EYE_DARK);
        g.set(10, y0 + 6, EYE_DARK);
        g.set(12, y0 + 6, EYE_DARK);
        g.set(14, y0 + 6, EYE_DARK);
      }
      return y0 - 1;
    }

    case "robot": {
      const metal = rgba(158, 166, 180);
      const metalHi = rgba(202, 210, 224);
      const metalDark = rgba(108, 114, 128);
      const visor = rgba(88, 228, 255);
      // Antenna
      g.vline(13, y0 - 4, 3, metal);
      g.rect(12, y0 - 5, 2, 2, visor);
      // Boxy chassis + ear bolts
      g.rect(7, y0, 10, 7, metal);
      g.hline(7, y0, 10, metalHi);
      g.vline(16, y0, 7, metalDark);
      g.rect(6, y0 + 2, 1, 3, metalDark);
      g.rect(17, y0 + 2, 1, 3, metalDark);
      if (!isBack) {
        g.rect(8, y0 + 2, 7, 2, visor);
        g.hline(9, y0 + 5, 5, rgba(32, 36, 44));
      } else {
        g.hline(9, y0 + 2, 6, metalDark);
        g.hline(9, y0 + 4, 6, metalDark);
      }
      return y0 - 1;
    }

    case "hamster": {
      const fur = rgba(222, 150, 78);
      const cream = rgba(250, 236, 212);
      const nose = rgba(236, 130, 144);
      // Little round ears
      g.rect(8, y0 - 2, 2, 2, fur);
      g.rect(14, y0 - 2, 2, 2, fur);
      // Chubby head
      g.rect(7, y0, 10, 7, fur);
      if (!isBack) {
        // Big puffy stuffed cream cheeks
        g.rect(6, y0 + 3, 4, 4, cream);
        g.rect(13, y0 + 3, 4, 4, cream);
        g.rect(9, y0 + 4, 5, 3, cream);
        g.set(10, y0 + 4, nose);
        g.set(9, y0 + 2, EYE_DARK);
        g.set(13, y0 + 2, EYE_DARK);
      }
      return y0 - 2;
    }

    case "fox": {
      const fur = rgba(228, 108, 32);
      const tip = rgba(34, 24, 20);
      const white = rgba(248, 244, 234);
      const amber = rgba(164, 96, 16);
      // Tall pointed black-tipped ears
      g.rect(7, y0 - 4, 3, 4, fur);
      g.hline(7, y0 - 4, 2, tip);
      g.rect(14, y0 - 4, 3, 4, fur);
      g.hline(15, y0 - 4, 2, tip);
      // Head
      g.rect(8, y0, 8, 7, fur);
      if (!isBack) {
        // White cheeks & sharp snout
        g.rect(6, y0 + 4, 7, 3, white);
        g.set(5, y0 + 4, tip); // dark nose
        g.set(9, y0 + 2, amber);
        g.set(13, y0 + 2, amber);
      }
      return y0 - 2;
    }

    case "pig": {
      const skin = rgba(246, 178, 184);
      const deep = rgba(206, 114, 128);
      g.rect(7, y0 - 2, 3, 3, skin);
      g.rect(14, y0 - 2, 3, 3, skin);
      g.rect(7, y0, 10, 7, skin);
      if (!isBack) {
        // Iconic flat oval pig snout with nostrils
        g.rect(7, y0 + 3, 5, 3, rgba(252, 198, 202));
        g.set(8, y0 + 4, deep);
        g.set(10, y0 + 4, deep);
        g.set(9, y0 + 1, EYE_DARK);
        g.set(13, y0 + 1, EYE_DARK);
      }
      return y0 - 2;
    }

    case "ape": {
      const fur = rgba(58, 40, 30);
      const face = rgba(164, 126, 98);
      g.rect(6, y0 + 2, 2, 3, face);
      g.rect(16, y0 + 2, 2, 3, face);
      g.rect(8, y0 - 1, 8, 8, fur);
      if (!isBack) {
        g.rect(8, y0 + 2, 7, 5, face);
        g.hline(8, y0 + 1, 7, fur); // heavy brow ridge
        g.set(9, y0 + 2, EYE_DARK);
        g.set(13, y0 + 2, EYE_DARK);
        g.hline(9, y0 + 5, 4, rgba(72, 38, 30));
      }
      return y0 - 1;
    }

    case "bird": {
      const feather = rgba(46, 52, 76);
      const crest = rgba(76, 88, 124);
      const beak = rgba(252, 186, 40);
      // 3-tuft crest
      g.rect(10, y0 - 3, 2, 3, crest);
      g.rect(12, y0 - 2, 2, 2, feather);
      g.rect(8, y0, 8, 7, feather);
      if (!isBack) {
        // Bright golden beak extending front-left
        g.rect(5, y0 + 3, 4, 2, beak);
        g.set(4, y0 + 4, beak);
        g.set(9, y0 + 1, rgba(230, 152, 34));
        g.set(13, y0 + 1, rgba(230, 152, 34));
      }
      return y0 - 2;
    }

    case "sunny": {
      // Sunny: smiling radiant sun with flame rays, goat ears & ridged horns!
      const gold = rgba(255, 200, 34);
      const rayA = rgba(255, 152, 22);
      const rayB = rgba(255, 224, 84);
      const earFur = rgba(242, 236, 224);
      const hornA = rgba(160, 108, 56);
      const hornB = rgba(108, 68, 32);

      // Flame rays around disc
      g.set(11, y0 - 3, rayA);
      g.set(12, y0 - 3, rayB);
      g.set(7, y0 - 2, rayB);
      g.set(16, y0 - 2, rayB);
      g.set(6, y0 + 3, rayA);
      g.set(17, y0 + 3, rayA);
      g.set(7, y0 + 7, rayB);
      g.set(16, y0 + 7, rayB);

      // Ridged curving goat horns
      g.set(9, y0 - 3, hornA);
      g.set(8, y0 - 4, hornB);
      g.set(14, y0 - 3, hornA);
      g.set(15, y0 - 4, hornB);

      // Goat ears out to sides
      g.hline(5, y0 + 2, 2, earFur);
      g.hline(17, y0 + 2, 2, earFur);

      // Sun disc
      g.rect(8, y0 - 1, 8, 8, gold);
      g.rect(7, y0, 10, 6, gold);
      if (!isBack) {
        g.set(9, y0 + 1, EYE_DARK);
        g.set(9, y0 + 2, EYE_DARK);
        g.set(13, y0 + 1, EYE_DARK);
        g.set(13, y0 + 2, EYE_DARK);
        // Warm wide smile
        g.set(8, y0 + 4, EYE_DARK);
        g.hline(9, y0 + 5, 4, EYE_DARK);
        g.set(13, y0 + 4, EYE_DARK);
        // Sun gloss highlight
        g.set(8, y0, rgba(255, 248, 208));
      }
      return y0 - 3;
    }
  }
}

// --- All 4 Accessories Renderer ----------------------------------------------

function drawAccessory(g: PixelGrid, acc: AccessoryKind, topY: number): void {
  switch (acc) {
    case "crown": {
      const gold = rgba(255, 202, 54);
      const goldHi = rgba(255, 236, 140);
      const ruby = rgba(235, 34, 62);
      g.hline(8, topY, 8, gold);
      g.hline(8, topY - 1, 8, gold);
      g.set(8, topY - 2, goldHi);
      g.set(11, topY - 3, goldHi);
      g.set(12, topY - 3, goldHi);
      g.set(15, topY - 2, goldHi);
      g.set(9, topY, ruby);
      g.set(12, topY, ruby);
      g.set(14, topY, ruby);
      break;
    }
    case "halo": {
      const glow = rgba(255, 244, 178);
      const rim = rgba(255, 212, 92);
      g.hline(9, topY - 3, 6, glow);
      g.set(8, topY - 2, rim);
      g.set(15, topY - 2, rim);
      g.hline(9, topY - 1, 6, rim);
      break;
    }
    case "horns": {
      const red = rgba(168, 24, 30);
      const tip = rgba(226, 62, 56);
      g.set(8, topY, red);
      g.set(7, topY - 1, red);
      g.set(7, topY - 2, tip);
      g.set(15, topY, red);
      g.set(16, topY - 1, red);
      g.set(16, topY - 2, tip);
      break;
    }
    case "wizard": {
      const cloth = rgba(58, 38, 134);
      const clothHi = rgba(96, 68, 196);
      const star = rgba(255, 228, 108);
      // Wide brim + tilted pointed wizard cone
      g.hline(6, topY, 12, cloth);
      g.hline(8, topY - 1, 8, cloth);
      g.hline(9, topY - 2, 6, clothHi);
      g.hline(10, topY - 3, 5, cloth);
      g.hline(11, topY - 4, 3, clothHi);
      g.hline(12, topY - 5, 2, cloth);
      g.set(11, topY - 2, star);
      break;
    }
  }
}

// --- Public Baker & LRU Texture Cache ----------------------------------------

export function bakeAvatarCanvases(
  appearance: AvatarAppearance,
  facing: IsoFacing,
  pose: AvatarPose,
  frame: number,
  xrayRgb: readonly [number, number, number] = [168, 230, 255],
): { readonly spriteCanvas: HTMLCanvasElement; readonly xrayCanvas: HTMLCanvasElement } {
  const g = new PixelGrid(AVATAR_ART_W, AVATAR_ART_H);
  const colors = Outfits.colors(appearance.outfit, appearance.outfitSeed);
  const isBack = facing === "back-left" || facing === "back-right";
  const flipH = facing === "front-right" || facing === "back-right";

  const { headOffsetY } = drawBodyAndOutfit(
    g,
    appearance.body,
    appearance.outfit,
    colors,
    isBack,
    pose,
    frame,
  );
  const accTop = drawHead(g, appearance.head, colors.skin, isBack, headOffsetY);
  for (const acc of appearance.accessories) {
    drawAccessory(g, acc, accTop);
  }

  if (flipH) {
    g.flipHorizontal();
  }
  g.applyOutline(OUTLINE_COL);

  return {
    spriteCanvas: g.toCanvas(),
    xrayCanvas: g.toXrayCanvas(xrayRgb),
  };
}

/**
 * LRU cache of PixiJS v8 `nearest` textures for avatar frames & X-ray silhouettes.
 */
export class AvatarSpriteFactory {
  private readonly cache = new Map<string, AvatarTexturePair>();
  private readonly maxEntries: number;

  constructor(maxEntries: number = 320) {
    this.maxEntries = maxEntries;
  }

  getTextures(
    appearance: AvatarAppearance,
    facing: IsoFacing,
    pose: AvatarPose,
    frame: number,
    xrayRgb: readonly [number, number, number] = [168, 230, 255],
  ): AvatarTexturePair {
    const fCount = pose === "walk" || pose === "dance" ? 4 : pose === "idle" ? 2 : 1;
    const normFrame = ((Math.trunc(frame) % fCount) + fCount) % fCount;
    const accKey = appearance.accessories.join(",");
    const xKey = `${xrayRgb[0]},${xrayRgb[1]},${xrayRgb[2]}`;
    const key = `${appearance.body}|${appearance.outfit}|${appearance.outfitSeed}|${appearance.head}|${accKey}|${facing}|${pose}|${normFrame}|${xKey}`;

    const hit = this.cache.get(key);
    if (hit) {
      // Refresh LRU position
      this.cache.delete(key);
      this.cache.set(key, hit);
      return hit;
    }

    const { spriteCanvas, xrayCanvas } = bakeAvatarCanvases(
      appearance,
      facing,
      pose,
      normFrame,
      xrayRgb,
    );

    const sprite = new Texture({
      source: new CanvasSource({
        resource: spriteCanvas,
        scaleMode: "nearest",
      }),
    });
    const xray = new Texture({
      source: new CanvasSource({
        resource: xrayCanvas,
        scaleMode: "nearest",
      }),
    });

    const pair: AvatarTexturePair = { sprite, xray };
    this.cache.set(key, pair);

    if (this.cache.size > this.maxEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        const old = this.cache.get(oldestKey);
        this.cache.delete(oldestKey);
        old?.sprite.destroy(true);
        old?.xray.destroy(true);
      }
    }

    return pair;
  }

  destroy(): void {
    for (const pair of this.cache.values()) {
      pair.sprite.destroy(true);
      pair.xray.destroy(true);
    }
    this.cache.clear();
  }
}
