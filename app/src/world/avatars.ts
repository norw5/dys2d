/**
 * Avatar head, accessory, and outfit deterministic parity — exact port of
 * `dysnomia-game/scripts/player/avatar_heads.gd` and
 * `dysnomia-game/scripts/player/outfits.gd`.
 *
 * Outfits are NOT sent over the wire (`S_PEER`): every client computes the
 * identical outfit + palette + skin tone from the player's wallet address
 * alone via 32-bit FNV-1a (`Outfits.hash32`).
 */

// --- AvatarHeads -------------------------------------------------------------

export const HEAD_KINDS = [
  "bear",
  "human",
  "rat",
  "alien",
  "frog",
  "dog",
  "cat",
  "skull",
  "robot",
  "hamster",
  "fox",
  "pig",
  "ape",
  "bird",
  "sunny",
] as const;

export const ACCESSORY_KINDS = ["crown", "halo", "horns", "wizard"] as const;
export const BODY_KINDS = ["male", "female"] as const;

export type HeadKind = (typeof HEAD_KINDS)[number];
export type AccessoryKind = (typeof ACCESSORY_KINDS)[number];
export type BodyKind = (typeof BODY_KINDS)[number];

interface MatchRule {
  readonly words: readonly string[];
  readonly emoji: readonly string[];
}

/** Ordered creature derivation rules (matches `AvatarHeads.RULES` key order). */
export const HEAD_RULES: ReadonlyArray<readonly [HeadKind, MatchRule]> = [
  [
    "rat",
    {
      words: ["rat", "rats", "ratking", "ratqueen", "mouse", "mice", "rodent"],
      emoji: ["🐀", "🐁", "🐭"],
    },
  ],
  [
    "alien",
    {
      words: ["alien", "aliens", "ufo", "martian", "extraterrestrial", "xeno"],
      emoji: ["👽", "👾", "🛸"],
    },
  ],
  [
    "frog",
    {
      words: ["frog", "frogs", "pepe", "toad", "froggy"],
      emoji: ["🐸"],
    },
  ],
  [
    "dog",
    {
      words: ["dog", "dogs", "doge", "doggo", "shib", "shiba", "puppy", "pup", "woof"],
      emoji: ["🐶", "🐕", "🦮", "🐩"],
    },
  ],
  [
    "cat",
    {
      words: ["cat", "cats", "kitty", "kitten", "meow", "neko"],
      emoji: ["🐱", "🐈", "😺", "😸", "😼"],
    },
  ],
  [
    "skull",
    {
      words: ["skull", "skeleton", "bones", "reaper", "dead", "death"],
      emoji: ["☠", "💀"],
    },
  ],
  [
    "robot",
    {
      words: ["robot", "bot", "droid", "android", "cyborg", "mech"],
      emoji: ["🤖"],
    },
  ],
  [
    "hamster",
    {
      words: ["hamster", "guinea", "cavy", "gerbil"],
      emoji: ["🐹"],
    },
  ],
  [
    "fox",
    {
      words: ["fox", "foxy", "kitsune"],
      emoji: ["🦊"],
    },
  ],
  [
    "pig",
    {
      words: ["pig", "piggy", "hog", "swine", "pork", "oink"],
      emoji: ["🐷", "🐖", "🐽"],
    },
  ],
  [
    "ape",
    {
      words: ["ape", "apes", "monkey", "gorilla", "chimp", "kong"],
      emoji: ["🐵", "🐒", "🦍", "🙈"],
    },
  ],
  [
    "bird",
    {
      words: [
        "bird",
        "crow",
        "raven",
        "owl",
        "eagle",
        "hawk",
        "chick",
        "chicken",
        "duck",
        "parrot",
      ],
      emoji: ["🐦", "🐣", "🐤", "🦉", "🦅", "🐔", "🦆", "🦜"],
    },
  ],
  [
    "sunny",
    {
      words: [
        "sun",
        "sunny",
        "sunshine",
        "sunflower",
        "sunflowers",
        "sunflowr",
        "solar",
        "sol",
      ],
      emoji: ["☀", "🌞", "🌻", "🌅"],
    },
  ],
  [
    "bear",
    {
      words: ["bear", "teddy", "bears"],
      emoji: ["🐻", "🧸"],
    },
  ],
];

export const ACCESSORY_RULES: ReadonlyArray<readonly [AccessoryKind, MatchRule]> = [
  [
    "crown",
    {
      words: [
        "king",
        "queen",
        "royal",
        "crown",
        "emperor",
        "prince",
        "princess",
        "ratking",
        "ratqueen",
      ],
      emoji: ["👑"],
    },
  ],
  [
    "halo",
    {
      words: ["angel", "saint", "holy", "zeus", "god"],
      emoji: ["😇"],
    },
  ],
  [
    "horns",
    {
      words: ["devil", "demon", "satan", "imp"],
      emoji: ["😈", "👿", "👹"],
    },
  ],
  [
    "wizard",
    {
      words: ["wizard", "mage", "sorcerer", "witch", "warlock"],
      emoji: ["🧙", "🔮"],
    },
  ],
];

const HEAD_KIND_SET: ReadonlySet<string> = new Set(HEAD_KINDS);
const ACCESSORY_KIND_SET: ReadonlySet<string> = new Set(ACCESSORY_KINDS);
const BODY_KIND_SET: ReadonlySet<string> = new Set(BODY_KINDS);

export function isHeadKind(v: string): v is HeadKind {
  return HEAD_KIND_SET.has(v);
}

export function isAccessoryKind(v: string): v is AccessoryKind {
  return ACCESSORY_KIND_SET.has(v);
}

export function isBodyKind(v: string): v is BodyKind {
  return BODY_KIND_SET.has(v);
}

function extractTokens(text: string): Set<string> {
  const out = new Set<string>();
  const matches = text.toLowerCase().match(/[a-z]+/g);
  if (matches) {
    for (const tok of matches) {
      out.add(tok);
    }
  }
  return out;
}

function matchesRule(text: string, tokens: ReadonlySet<string>, rule: MatchRule): boolean {
  for (const w of rule.words) {
    if (tokens.has(w)) {
      return true;
    }
  }
  for (const e of rule.emoji) {
    if (text.includes(e)) {
      return true;
    }
  }
  return false;
}

/**
 * Pure: derives the creature head from a LAU's on-chain text (`"bear"` when
 * none is named). Checks `username`, `lauName`, `symbol` in that priority order.
 */
export function kindFor(username: string, lauName: string, symbol: string): HeadKind {
  for (const part of [username, lauName, symbol]) {
    const toks = extractTokens(part);
    for (const [kind, rule] of HEAD_RULES) {
      if (kind !== "bear" && matchesRule(part, toks, rule)) {
        return kind;
      }
    }
  }
  return "bear";
}

/** Pure: derives matching head accessories from a LAU's on-chain text. */
export function accessoriesFor(
  username: string,
  lauName: string,
  symbol: string,
): AccessoryKind[] {
  const text = `${username} ${lauName} ${symbol}`;
  const toks = extractTokens(text);
  const out: AccessoryKind[] = [];
  for (const [acc, rule] of ACCESSORY_RULES) {
    if (matchesRule(text, toks, rule)) {
      out.push(acc);
    }
  }
  return out;
}

export const AvatarHeads = {
  KINDS: HEAD_KINDS,
  ACCESSORIES: ACCESSORY_KINDS,
  BODIES: BODY_KINDS,
  RULES: HEAD_RULES,
  ACCESSORY_RULES,
  isHeadKind,
  isAccessoryKind,
  isBodyKind,
  kindFor,
  accessoriesFor,
} as const;

// --- Outfits -----------------------------------------------------------------

export const OUTFIT_KINDS = [
  "pilot",
  "longcoat",
  "hoodie",
  "flightsuit",
  "robe",
  "street",
  "formal",
  "overalls",
] as const;

export type OutfitKind = (typeof OUTFIT_KINDS)[number];

export const OUTFIT_LABELS: Readonly<Record<OutfitKind, string>> = {
  pilot: "Pilot jacket",
  longcoat: "Long coat",
  hoodie: "Hoodie and cargos",
  flightsuit: "Flight suit",
  robe: "Void robe",
  street: "Street",
  formal: "Formal suit",
  overalls: "Work overalls",
};

export const OUTFIT_SLOTS = [
  "main",
  "light",
  "bottom",
  "leather",
  "boots",
  "metal",
  "accent",
] as const;

export type OutfitSlot = (typeof OUTFIT_SLOTS)[number];

export type OutfitPaletteTuple = readonly [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
];

export const OUTFIT_PALETTES: Readonly<Record<OutfitKind, readonly OutfitPaletteTuple[]>> = {
  pilot: [
    ["#4a3a2a", "#d8cbb4", "#2b2e36", "#2a1f17", "#17171b", "#9aa0aa", "#e6dcc8"],
    ["#2c3a2c", "#c9c2a8", "#23262d", "#3b2a1c", "#141417", "#a5a9b0", "#d9cfb6"],
    ["#1c2333", "#b9c2d6", "#2a2a30", "#151820", "#101014", "#b8bcc6", "#cfd6e6"],
    ["#3d1f22", "#d9c2b0", "#252529", "#24161a", "#121215", "#b39b6c", "#e8d8c0"],
  ],
  longcoat: [
    ["#1d1e24", "#6a6f7c", "#22232a", "#141418", "#0f0f12", "#a7aab3", "#3b3f4b"],
    ["#3a1e24", "#a3868a", "#1e1d22", "#24131a", "#120f11", "#b59a6a", "#55303a"],
    ["#1b2438", "#8b98b4", "#1f222b", "#141a28", "#0f1015", "#9ba6bb", "#2b3754"],
    ["#6b5236", "#d1bd9a", "#2a2621", "#3b2c1d", "#18130f", "#b8a27a", "#8a6b47"],
  ],
  hoodie: [
    ["#3a3f4c", "#4a5060", "#3b4234", "#2a2a2a", "#d7d7d2", "#9aa0aa", "#3a3f4c"],
    ["#5b2a6e", "#6e3a82", "#2c2d33", "#232323", "#e2e0dc", "#a0a4ae", "#5b2a6e"],
    ["#1f5a5e", "#2b6e72", "#40382c", "#2a241e", "#1b1b1e", "#a0a4ae", "#1f5a5e"],
    ["#8a2b2b", "#a03838", "#262a33", "#222222", "#e6e4df", "#a0a4ae", "#8a2b2b"],
    ["#c9c5bd", "#dcd8d0", "#2f3440", "#2b2b2b", "#202024", "#a0a4ae", "#c9c5bd"],
  ],
  flightsuit: [
    ["#c8581c", "#e0e0dc", "#c8581c", "#3a2b22", "#1c1c20", "#b9bcc4", "#e8e4dc"],
    ["#d9dbe0", "#f0f0f2", "#d9dbe0", "#3d4250", "#26272d", "#9aa3b5", "#4a5a7a"],
    ["#4b5537", "#b7b59a", "#4b5537", "#2c2a20", "#1a1a16", "#a2a29a", "#c9c6ae"],
    ["#2b3f6b", "#c6cee0", "#2b3f6b", "#1c2030", "#15161b", "#b8bec9", "#d8dde8"],
    ["#2a2b30", "#8f94a3", "#2a2b30", "#18191d", "#111114", "#c0c4cc", "#7c8496"],
  ],
  robe: [
    ["#231635", "#3a2a55", "#1a1424", "#120c1a", "#0e0b12", "#a68ccf", "#2d1d45"],
    ["#0e0f14", "#2a2c36", "#101116", "#0b0b0e", "#08080a", "#8f9bb8", "#16171f"],
    ["#141c33", "#2b3a5e", "#11162a", "#0b0f1c", "#090b12", "#9fb0d8", "#1c2747"],
    ["#cfcbc2", "#e8e4dc", "#b9b4aa", "#6b6458", "#3b3832", "#c9b98a", "#e0dbd0"],
  ],
  street: [
    ["#2e3a55", "#e8e6e0", "#33415c", "#3a2c22", "#e9e7e2", "#a0a4ae", "#e8e6e0"],
    ["#7a3b2e", "#e0c9a8", "#1f2633", "#2c211a", "#1d1d21", "#a0a4ae", "#e0c9a8"],
    ["#2b2b30", "#d9476e", "#2e3440", "#1e1e22", "#e6e4df", "#a0a4ae", "#d9476e"],
    ["#3f5b3a", "#efe6cf", "#7c6a4c", "#3a2c1f", "#2a2420", "#a0a4ae", "#efe6cf"],
    ["#5a4a7a", "#c7f0e6", "#26262c", "#232026", "#d8d8d8", "#a0a4ae", "#c7f0e6"],
  ],
  formal: [
    ["#18191e", "#ecebe6", "#18191e", "#101014", "#0b0b0d", "#c9a24a", "#7a1f2b"],
    ["#1b2236", "#e9eaee", "#1b2236", "#11151f", "#0c0d10", "#b8bcc6", "#3b6fb6"],
    ["#3a3d45", "#f0eee8", "#3a3d45", "#24262b", "#121214", "#c0c4cc", "#2d2f35"],
    ["#3a1820", "#ece6dc", "#2a1a1e", "#22101a", "#100b0d", "#c9a24a", "#c9a24a"],
    ["#e6e1d6", "#3a3a3e", "#e6e1d6", "#bdb6a6", "#2a2620", "#c9a24a", "#2a2a2e"],
  ],
  overalls: [
    ["#d96a1c", "#cfd3d8", "#d96a1c", "#3a2c22", "#2a221c", "#b0b4bc", "#3a3c42"],
    ["#d6c21e", "#3a3c42", "#d6c21e", "#2e2a20", "#262019", "#b0b4bc", "#2a2c30"],
    ["#26406b", "#d8d2c2", "#26406b", "#3a2c22", "#2a221c", "#b0b4bc", "#d96a1c"],
    ["#55595f", "#e0ddd5", "#55595f", "#2e2a26", "#1f1c19", "#b0b4bc", "#d6c21e"],
  ],
};

export const SKIN_TONES = [
  "#f1d0b5",
  "#e0b391",
  "#c68e68",
  "#9c6a48",
  "#6e4a33",
  "#4a3124",
] as const;

export const OUTFIT_CROWD: readonly OutfitKind[] = [
  "street",
  "street",
  "hoodie",
  "hoodie",
  "overalls",
  "pilot",
  "longcoat",
  "formal",
  "flightsuit",
  "robe",
];

export interface OutfitSpec {
  readonly kind: OutfitKind;
  readonly seed: number;
}

export interface OutfitColors {
  readonly main: string;
  readonly light: string;
  readonly bottom: string;
  readonly leather: string;
  readonly boots: string;
  readonly metal: string;
  readonly accent: string;
  readonly skin: string;
}

const OUTFIT_KIND_SET: ReadonlySet<string> = new Set(OUTFIT_KINDS);
const utf8Encoder = new TextEncoder();

export function isOutfitKind(v: string): v is OutfitKind {
  return OUTFIT_KIND_SET.has(v);
}

/** 32-bit FNV-1a over trimmed lowercase UTF-8 bytes (bit-exact with Godot `Outfits.hash32`). */
export function hash32(key: string): number {
  let h = 0x811c9dc5;
  const bytes = utf8Encoder.encode(key.toLowerCase().trim());
  for (let i = 0; i < bytes.length; i++) {
    h = Math.imul((h ^ bytes[i]!) >>> 0, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Deterministic outfit `{ kind, seed }` for a wallet address. */
export function outfitForIdentity(wallet: string): OutfitSpec {
  const h = hash32(wallet);
  return {
    kind: OUTFIT_KINDS[h % OUTFIT_KINDS.length] ?? "street",
    seed: (h >>> 8) & 0xffffff,
  };
}

/** Deterministic outfit `{ kind, seed }` for an NPC seed (crowds lean casual). */
export function outfitForNpc(seedValue: number): OutfitSpec {
  const h = hash32(`npc:${Math.trunc(seedValue)}`);
  return {
    kind: OUTFIT_CROWD[h % OUTFIT_CROWD.length] ?? "street",
    seed: (h >>> 8) & 0xffffff,
  };
}

/** Slot hex colours (`main`, `light`, `bottom`, `leather`, `boots`, `metal`, `accent`, `skin`). */
export function outfitColors(kind: string, seedValue: number): OutfitColors {
  const resolvedKind: OutfitKind = isOutfitKind(kind) ? kind : "street";
  const pals = OUTFIT_PALETTES[resolvedKind];
  const absSeed = Math.abs(Math.trunc(seedValue));
  const pal = pals[absSeed % pals.length] ?? pals[0]!;
  const skin = SKIN_TONES[(absSeed >>> 5) % SKIN_TONES.length] ?? SKIN_TONES[0];
  return {
    main: pal[0],
    light: pal[1],
    bottom: pal[2],
    leather: pal[3],
    boots: pal[4],
    metal: pal[5],
    accent: pal[6],
    skin,
  };
}

export function hexColorToUint24(hex: string): number {
  const clean = hex.startsWith("#") ? hex.slice(1) : hex;
  return Number.parseInt(clean, 16) & 0xffffff;
}

export const Outfits = {
  KINDS: OUTFIT_KINDS,
  LABELS: OUTFIT_LABELS,
  PALETTES: OUTFIT_PALETTES,
  SLOTS: OUTFIT_SLOTS,
  SKIN_TONES,
  CROWD: OUTFIT_CROWD,
  isOutfitKind,
  hash32,
  forIdentity: outfitForIdentity,
  forNpc: outfitForNpc,
  colors: outfitColors,
  hexColorToUint24,
} as const;
