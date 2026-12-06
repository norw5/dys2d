import { useEffect, useRef } from "react";
import {
  ACCESSORY_KINDS,
  BODY_KINDS,
  HEAD_KINDS,
  OUTFIT_KINDS,
  OUTFIT_LABELS,
  Outfits,
  type AccessoryKind,
  type BodyKind,
  type HeadKind,
  type OutfitKind,
} from "@/world/avatars";
import {
  AVATAR_ART_H,
  AVATAR_ART_W,
  bakeAvatarCanvases,
  type AvatarAppearance,
} from "@/render/spriteFactory";

interface AvatarStudioPopoverProps {
  readonly appearance: AvatarAppearance;
  readonly onChange: (next: AvatarAppearance) => void;
  readonly onClose: () => void;
}

const HEAD_LABELS: Readonly<Record<HeadKind, string>> = {
  bear: "Bear",
  human: "Human",
  rat: "Rat",
  alien: "Alien",
  frog: "Frog",
  dog: "Dog",
  cat: "Cat",
  skull: "Skull",
  robot: "Robot",
  hamster: "Hamster",
  fox: "Fox",
  pig: "Pig",
  ape: "Ape",
  bird: "Bird",
  sunny: "Sunny",
};

const ACC_LABELS: Readonly<Record<AccessoryKind, string>> = {
  crown: "Crown",
  halo: "Halo",
  horns: "Horns",
  wizard: "Wizard",
};

/**
 * Interactive Pixel Atelier Avatar Studio popover — lets players preview all
 * 15 creature heads, 4 accessories, 8 palette-swapped outfits, and male/female
 * silhouettes live on their isometric avatar.
 */
export function AvatarStudioPopover({
  appearance,
  onChange,
  onClose,
}: AvatarStudioPopoverProps) {
  const previewRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const dest = previewRef.current;
    if (!dest) return;
    const { spriteCanvas } = bakeAvatarCanvases(appearance, "front-left", "idle", 0);
    const ctx = dest.getContext("2d");
    if (!ctx) return;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, dest.width, dest.height);
    ctx.drawImage(spriteCanvas, 0, 0, dest.width, dest.height);
  }, [appearance]);

  const toggleAccessory = (acc: AccessoryKind) => {
    const has = appearance.accessories.includes(acc);
    const nextAcc = has
      ? appearance.accessories.filter((a) => a !== acc)
      : [...appearance.accessories, acc];
    onChange({ ...appearance, accessories: nextAcc });
  };

  const cyclePalette = () => {
    const nextSeed = (appearance.outfitSeed + 1) % 64;
    onChange({ ...appearance, outfitSeed: nextSeed });
  };

  const applyPreset = (
    head: HeadKind,
    outfit: OutfitKind,
    accessories: readonly AccessoryKind[],
    seed: number,
  ) => {
    onChange({ ...appearance, head, outfit, accessories, outfitSeed: seed });
  };

  const colors = Outfits.colors(appearance.outfit, appearance.outfitSeed);

  return (
    <section className="atelier-popover studio-popover" aria-label="Avatar Studio">
      <header className="popover-head">
        <div>
          <h2 className="popover-title">Avatar Atelier</h2>
          <p className="popover-sub">
            15 heads · 4 accessories · 8 outfits (FNV-1a palette parity)
          </p>
        </div>
        <button type="button" className="icon-close" onClick={onClose} aria-label="Close studio">
          ×
        </button>
      </header>

      <div className="studio-hero">
        <div className="studio-stage">
          <canvas
            ref={previewRef}
            width={AVATAR_ART_W * 4}
            height={AVATAR_ART_H * 4}
            className="studio-preview-canvas"
          />
        </div>
        <div className="studio-meta">
          <div className="studio-label-row">
            <span className="micro-label">Body</span>
            <div className="seg-group">
              {BODY_KINDS.map((b: BodyKind) => (
                <button
                  key={b}
                  type="button"
                  className={appearance.body === b ? "seg-btn is-active" : "seg-btn"}
                  onClick={() => onChange({ ...appearance, body: b })}
                >
                  {b === "male" ? "Male" : "Female"}
                </button>
              ))}
            </div>
          </div>

          <div className="studio-label-row">
            <span className="micro-label">Palette</span>
            <div className="swatch-row">
              {[colors.main, colors.light, colors.bottom, colors.accent, colors.metal].map(
                (sw, idx) => (
                  <span key={idx} className="swatch-dot" style={{ backgroundColor: sw }} />
                ),
              )}
              <button type="button" className="mini-pill-btn" onClick={cyclePalette}>
                Shuffle #{appearance.outfitSeed % 5 + 1}
              </button>
            </div>
          </div>

          <div className="studio-presets">
            <button
              type="button"
              className="mini-pill-btn"
              onClick={() => applyPreset("rat", "longcoat", ["crown"], 2)}
            >
              RatKing
            </button>
            <button
              type="button"
              className="mini-pill-btn"
              onClick={() => applyPreset("sunny", "overalls", [], 1)}
            >
              Sunny
            </button>
            <button
              type="button"
              className="mini-pill-btn"
              onClick={() => applyPreset("frog", "robe", ["wizard"], 0)}
            >
              Frog Mage
            </button>
            <button
              type="button"
              className="mini-pill-btn"
              onClick={() => applyPreset("robot", "flightsuit", ["halo"], 1)}
            >
              Mech
            </button>
          </div>
        </div>
      </div>

      <div className="studio-section">
        <span className="micro-label">Creature Head</span>
        <div className="chip-grid">
          {HEAD_KINDS.map((h) => (
            <button
              key={h}
              type="button"
              className={appearance.head === h ? "choice-chip is-active" : "choice-chip"}
              onClick={() => onChange({ ...appearance, head: h })}
            >
              {HEAD_LABELS[h]}
            </button>
          ))}
        </div>
      </div>

      <div className="studio-section">
        <span className="micro-label">Outfit Design</span>
        <div className="chip-grid">
          {OUTFIT_KINDS.map((o) => (
            <button
              key={o}
              type="button"
              className={appearance.outfit === o ? "choice-chip is-active" : "choice-chip"}
              onClick={() => onChange({ ...appearance, outfit: o })}
            >
              {OUTFIT_LABELS[o]}
            </button>
          ))}
        </div>
      </div>

      <div className="studio-section">
        <span className="micro-label">Accessories</span>
        <div className="chip-row">
          {ACCESSORY_KINDS.map((a) => (
            <button
              key={a}
              type="button"
              className={
                appearance.accessories.includes(a) ? "choice-chip is-active" : "choice-chip"
              }
              onClick={() => toggleAccessory(a)}
            >
              {ACC_LABELS[a]}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
