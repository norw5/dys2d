#!/usr/bin/env node
/**
 * Golden Seed & Reference Data Sync/Check Script (`npm run sync:seeds`).
 *
 * Reads ONLY from the read-only sibling repositories (`../dysnomia-game/` and
 * `../dysnomia-ai-core-ng/`) and verifies or refreshes runtime seed files inside
 * `app/public/data/` and `app/src/core/{abi,data,kb}/`.
 *
 * Usage:
 *   node scripts/sync-seeds.mjs --check   # verify SHA-256 parity without writing
 *   node scripts/sync-seeds.mjs           # copy updated seeds from sibling repos
 *
 * Never writes anything into `dysnomia-game/` or `dysnomia-ai-core-ng/`.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP_DIR = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const ROOT_DIR = path.resolve(APP_DIR, "..");
const GAME_DIR = path.join(ROOT_DIR, "dysnomia-game");
const PARENT_CORE_DIR = path.resolve(ROOT_DIR, "..", "dysnomia-ai-core-ng");
const NESTED_CORE_DIR = path.join(ROOT_DIR, "dysnomia-ai-core-ng");
const CORE_DIR = fs.existsSync(PARENT_CORE_DIR) ? PARENT_CORE_DIR : NESTED_CORE_DIR;

const CHECK_ONLY = process.argv.includes("--check");

const SINGLE_FILES = [
  {
    label: "territories.json",
    src: path.join(GAME_DIR, "assets", "data", "territories.json"),
    dst: path.join(APP_DIR, "public", "data", "territories.json"),
  },
  {
    label: "development.json",
    src: path.join(GAME_DIR, "assets", "data", "development.json"),
    dst: path.join(APP_DIR, "public", "data", "development.json"),
  },
  {
    label: "players.json",
    src: path.join(GAME_DIR, "assets", "data", "players.json"),
    dst: path.join(APP_DIR, "public", "data", "players.json"),
  },
  {
    label: "name_claims.json",
    src: path.join(GAME_DIR, "assets", "data", "name_claims.json"),
    dst: path.join(APP_DIR, "public", "data", "name_claims.json"),
  },
  {
    label: "nonukes_cards.json",
    src: path.join(GAME_DIR, "assets", "data", "nonukes_cards.json"),
    dst: path.join(APP_DIR, "public", "data", "nonukes_cards.json"),
  },
  {
    label: "lau_seed.slim.json",
    src: path.join(CORE_DIR, "data", "lau_seed.slim.json"),
    dst: path.join(APP_DIR, "public", "data", "lau_seed.slim.json"),
  },
  {
    label: "addresses.json",
    src: path.join(CORE_DIR, "config", "addresses.json"),
    dst: path.join(APP_DIR, "src", "core", "data", "addresses.json"),
  },
  {
    label: "dss_fixed.creation.hex",
    src: path.join(CORE_DIR, "app", "src", "data", "dss_fixed.creation.hex"),
    dst: path.join(APP_DIR, "src", "core", "data", "dss_fixed.creation.hex"),
  },
  {
    label: "dss_fixed.runtime.hex",
    src: path.join(CORE_DIR, "app", "src", "data", "dss_fixed.runtime.hex"),
    dst: path.join(APP_DIR, "src", "core", "data", "dss_fixed.runtime.hex"),
  },
];

const DIR_MIRRORS = [
  {
    label: "arcade/cartridges/*.fkc",
    srcDir: path.join(GAME_DIR, "assets", "arcade", "cartridges"),
    dstDir: path.join(APP_DIR, "public", "data", "arcade", "cartridges"),
    ext: ".fkc",
    recursive: false,
  },
  {
    label: "arcade/cartridges/*.json",
    srcDir: path.join(GAME_DIR, "assets", "arcade", "cartridges"),
    dstDir: path.join(APP_DIR, "public", "data", "arcade", "cartridges"),
    ext: ".json",
    recursive: false,
  },
  {
    label: "abi/*.json",
    srcDir: path.join(CORE_DIR, "abi"),
    dstDir: path.join(APP_DIR, "src", "core", "abi"),
    ext: ".json",
    recursive: false,
  },
  {
    label: "kb/**/*.md",
    srcDir: path.join(CORE_DIR, "kb"),
    dstDir: path.join(APP_DIR, "src", "core", "kb"),
    ext: ".md",
    recursive: true,
  },
];

function sha256(filePath) {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function collectFiles(dir, ext, recursive, base = dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (recursive) out.push(...collectFiles(full, ext, true, base));
    } else if (ent.isFile() && ent.name.endsWith(ext)) {
      out.push(path.relative(base, full));
    }
  }
  out.sort();
  return out;
}

function syncPair(src, dst) {
  if (!fs.existsSync(src)) {
    return { status: "missing-src" };
  }
  const srcHash = sha256(src);
  if (fs.existsSync(dst) && sha256(dst) === srcHash) {
    return { status: "match" };
  }
  if (CHECK_ONLY) {
    return { status: fs.existsSync(dst) ? "drift" : "missing-dst" };
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  return { status: "updated" };
}

function main() {
  let matched = 0;
  let updated = 0;
  let drifted = 0;
  let missingSrc = 0;

  console.log(
    `[sync-seeds] mode=${CHECK_ONLY ? "check" : "sync"} root=${ROOT_DIR}`,
  );

  for (const item of SINGLE_FILES) {
    const res = syncPair(item.src, item.dst);
    if (res.status === "match") matched += 1;
    else if (res.status === "updated") {
      updated += 1;
      console.log(`  UPDATED  ${item.label}`);
    } else if (res.status === "missing-src") {
      missingSrc += 1;
      console.log(`  SKIP     ${item.label} (reference repo file absent)`);
    } else {
      drifted += 1;
      console.log(`  DRIFT    ${item.label} (${res.status})`);
    }
  }

  for (const dirSpec of DIR_MIRRORS) {
    const rels = collectFiles(dirSpec.srcDir, dirSpec.ext, dirSpec.recursive);
    if (rels.length === 0) {
      missingSrc += 1;
      console.log(`  SKIP     ${dirSpec.label} (reference repo directory absent)`);
      continue;
    }
    let dirMatch = 0;
    let dirUpd = 0;
    let dirDrift = 0;
    for (const rel of rels) {
      const res = syncPair(
        path.join(dirSpec.srcDir, rel),
        path.join(dirSpec.dstDir, rel),
      );
      if (res.status === "match") {
        matched += 1;
        dirMatch += 1;
      } else if (res.status === "updated") {
        updated += 1;
        dirUpd += 1;
      } else if (res.status === "drift" || res.status === "missing-dst") {
        drifted += 1;
        dirDrift += 1;
        console.log(`  DRIFT    ${dirSpec.label}: ${rel} (${res.status})`);
      }
    }
    console.log(
      `  DIR      ${dirSpec.label}: ${dirMatch} match, ${dirUpd} updated, ${dirDrift} drift (${rels.length} files)`,
    );
  }

  // Verify contract-facts.json carries our verified AFFECTION bar & ERC-20 selectors
  const factsPath = path.join(APP_DIR, "src", "core", "data", "contract-facts.json");
  if (fs.existsSync(factsPath)) {
    const facts = JSON.parse(fs.readFileSync(factsPath, "utf8"));
    const affFns = facts?.contracts?.AFFECTION?.functions ?? {};
    const required = [
      "Pi()",
      "Rho()",
      "Generate()",
      "Alpha(uint64)",
      "Beta(uint64)",
      "Upsilon(uint64,bool)",
      "approve(address,uint256)",
      "transfer(address,uint256)",
    ];
    const missingFns = required.filter((sig) => !(sig in affFns));
    if (missingFns.length > 0) {
      drifted += 1;
      console.log(`  DRIFT    contract-facts.json missing AFFECTION methods: ${missingFns.join(", ")}`);
    } else {
      matched += 1;
      console.log(`  VERIFIED contract-facts.json (${required.length} AFFECTION bar & ERC-20 selectors present)`);
    }
  } else {
    drifted += 1;
    console.log("  DRIFT    contract-facts.json missing");
  }

  console.log(
    `[sync-seeds] summary: ${matched} matched, ${updated} updated, ${drifted} drifted, ${missingSrc} skipped`,
  );

  if (CHECK_ONLY && drifted > 0) {
    process.exitCode = 1;
  }
}

main();
