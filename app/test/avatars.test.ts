import { describe, expect, it } from "vitest";
import { AvatarHeads, Outfits } from "@/world/avatars";

const SAMPLE_WALLET = "0x6d936484072482335a7a479f92a6d3cd7979829e";

describe("AvatarHeads parity", () => {
  it("exposes all 15 head kinds and 4 accessories", () => {
    expect(AvatarHeads.KINDS).toHaveLength(15);
    expect(AvatarHeads.ACCESSORIES).toHaveLength(4);
    expect(AvatarHeads.isHeadKind("sunny")).toBe(true);
    expect(AvatarHeads.isHeadKind("dragon")).toBe(false);
    expect(AvatarHeads.isAccessoryKind("crown")).toBe(true);
    expect(AvatarHeads.isAccessoryKind("cape")).toBe(false);
  });

  it("matches real Dysnomia LAUs identically to dysnomia-game", () => {
    expect(AvatarHeads.kindFor("RatKing", "RatKing", "🐀👑")).toBe("rat");
    expect(AvatarHeads.accessoriesFor("RatKing", "RatKing", "🐀👑")).toEqual(["crown"]);

    expect(AvatarHeads.kindFor("enteh", "enter teh", "enteh")).toBe("bear");
    expect(AvatarHeads.accessoriesFor("enteh", "enter teh", "enteh")).toEqual([]);

    expect(AvatarHeads.kindFor("Cpt.Cavy", "Guinea Pirate 🐹", "ARRR")).toBe("hamster");
    expect(AvatarHeads.kindFor("ogwebchef888", "Hey Zeus", "😇")).toBe("bear");
    expect(AvatarHeads.accessoriesFor("ogwebchef888", "Hey Zeus", "😇")).toEqual(["halo"]);

    expect(AvatarHeads.kindFor("Sunny", "TehSunFlowrScioety", "🌻")).toBe("sunny");
    expect(AvatarHeads.kindFor("x", "sunflowr", "")).toBe("sunny");
    expect(AvatarHeads.kindFor("", "", "🌞")).toBe("sunny");
  });

  it("enforces whole-word token matching and part priority", () => {
    expect(AvatarHeads.kindFor("pirate", "karate", "ratio")).toBe("bear");
    expect(AvatarHeads.kindFor("x", "the cat", "C")).toBe("cat");
    expect(AvatarHeads.kindFor("👽", "", "")).toBe("alien");
    expect(AvatarHeads.kindFor("pepe", "dog", "")).toBe("frog");
    expect(AvatarHeads.accessoriesFor("DarkWizard", "Demon King 🧙", "👑😈")).toEqual([
      "crown",
      "horns",
      "wizard",
    ]);
  });
});

describe("Outfits parity", () => {
  it("matches Godot's pinned FNV-1a 32-bit hash vectors", () => {
    expect(Outfits.hash32("a")).toBe(0xe40c292c);
    expect(Outfits.hash32(SAMPLE_WALLET)).toBe(1248320632);
  });

  it("derives stable wallet outfits regardless of case or surrounding whitespace", () => {
    const a = Outfits.forIdentity(SAMPLE_WALLET);
    expect(Outfits.forIdentity(SAMPLE_WALLET.toUpperCase().replace("0X", "0x"))).toEqual(a);
    expect(Outfits.forIdentity(`  ${SAMPLE_WALLET}  `)).toEqual(a);
    expect(a.kind).toBe(Outfits.KINDS[1248320632 % Outfits.KINDS.length]);
    expect(a.seed).toBe((1248320632 >>> 8) & 0xffffff);

    // Every outfit kind is reached across 200 distinct wallets
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const hex = (i * 7919 + 1).toString(16).padStart(40, "0");
      seen.add(Outfits.forIdentity(`0x${hex}`).kind);
    }
    expect(seen.size).toBe(Outfits.KINDS.length);
  });

  it("fills all 7 palette slots + skin tone for every outfit kind", () => {
    for (const kind of Outfits.KINDS) {
      expect(Outfits.LABELS[kind]).toBeTruthy();
      expect(Outfits.PALETTES[kind].length).toBeGreaterThanOrEqual(4);
      for (const pal of Outfits.PALETTES[kind]) {
        expect(pal).toHaveLength(Outfits.SLOTS.length);
      }
      const c = Outfits.colors(kind, 12345);
      for (const slot of [...Outfits.SLOTS, "skin"] as const) {
        expect(c[slot]).toMatch(/^#[0-9a-f]{6}$/);
      }
    }
    // Unknown kind falls back to street deterministically
    expect(Outfits.colors("nonexistent", 42)).toEqual(Outfits.colors("street", 42));
    expect(Outfits.forNpc(7)).toEqual(Outfits.forNpc(7));
  });
});
