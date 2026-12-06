import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DeepField, type DeepFieldParams } from "@/world/deepField";

const here = path.dirname(fileURLToPath(import.meta.url));
const goldenPath = path.resolve(here, "../..", "dysnomia-game/tests/golden/deepfield.json");

interface GoldenParams {
  c: [number, number];
  family: string;
  arms: number;
  turn: number;
  depth: number;
  power: number;
  tier: string;
  style: string;
  rotation: number;
  hue: number;
  color: [number, number, number];
  color2: [number, number, number];
  extent: number;
  frame: number;
}

interface GoldenFile {
  source: string;
  territories: Array<{ address: string; number: string; p: GoldenParams }>;
  identities: Array<{ address: string; aura: string; p: GoldenParams }>;
  dives: Array<{
    address: string;
    number: string;
    period: number;
    mag: number;
    arg: number;
    z: [number, number];
  }>;
}

const golden = JSON.parse(fs.readFileSync(goldenPath, "utf8")) as GoldenFile;
const TOL = 1e-12;

function expectParamsMatch(got: DeepFieldParams, want: GoldenParams, label: string): void {
  expect(got.family, `${label} family`).toBe(want.family);
  expect(got.tier, `${label} tier`).toBe(want.tier);
  expect(got.style, `${label} style`).toBe(want.style);
  expect(got.arms, `${label} arms`).toBe(want.arms);
  expect(got.turn, `${label} turn`).toBe(want.turn);
  expect(got.power, `${label} power`).toBe(want.power);

  expect(Math.abs(got.depth - want.depth), `${label} depth`).toBeLessThanOrEqual(TOL);
  expect(Math.abs(got.rotation - want.rotation), `${label} rotation`).toBeLessThanOrEqual(TOL);
  expect(Math.abs(got.hue - want.hue), `${label} hue`).toBeLessThanOrEqual(TOL);
  expect(Math.abs(got.extent - want.extent), `${label} extent`).toBeLessThanOrEqual(TOL);
  expect(Math.abs(got.frame - want.frame), `${label} frame`).toBeLessThanOrEqual(TOL);

  for (let i = 0; i < 2; i++) {
    expect(Math.abs((got.c[i] ?? 0) - (want.c[i] ?? 0)), `${label} c[${i}]`).toBeLessThanOrEqual(
      TOL,
    );
  }
  for (let i = 0; i < 3; i++) {
    expect(
      Math.abs((got.color[i] ?? 0) - (want.color[i] ?? 0)),
      `${label} color[${i}]`,
    ).toBeLessThanOrEqual(TOL);
    expect(
      Math.abs((got.color2[i] ?? 0) - (want.color2[i] ?? 0)),
      `${label} color2[${i}]`,
    ).toBeLessThanOrEqual(TOL);
  }
}

describe("DeepField golden parity", () => {
  it("matches imul32 reference values", () => {
    expect(DeepField.imul32(0xffffffff, 0xffffffff)).toBe(1);
    expect(DeepField.imul32(123456789, 2246822507)).toBe(
      Number((123456789n * 2246822507n) & 0xffffffffn),
    );
  });

  it(`matches 100% of all ${golden.territories.length} territory golden vectors within 1e-12`, () => {
    expect(golden.territories.length).toBeGreaterThanOrEqual(942);
    for (const t of golden.territories) {
      const got = DeepField.params(t.number, t.address);
      expectParamsMatch(got, t.p, t.address);
      // Verify forTerritory convenience helper matches identically.
      const gotViaHelper = DeepField.forTerritory({ address: t.address, entropy: t.number });
      expect(gotViaHelper).toEqual(got);
    }
  });

  it(`matches 100% of all ${golden.identities.length} identity golden vectors within 1e-12`, () => {
    expect(golden.identities.length).toBeGreaterThanOrEqual(60);
    for (const id of golden.identities) {
      expect(DeepField.aura(id.address), `aura ${id.address}`).toBe(id.aura);
      const got = DeepField.forIdentity(id.address);
      expectParamsMatch(got, id.p, `identity ${id.address}`);
    }
  });

  it(`matches all ${golden.dives.length} dive point golden vectors`, () => {
    expect(golden.dives.length).toBeGreaterThanOrEqual(60);
    for (const d of golden.dives) {
      const p = DeepField.params(d.number, d.address);
      const got = DeepField.divePoint(p, d.address);
      expect(got, `divePoint ${d.address}`).not.toBeNull();
      if (!got) continue;
      expect(got.period, `period ${d.address}`).toBe(d.period);
      expect(Math.abs(got.mag - d.mag), `mag ${d.address}`).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(got.arg - d.arg), `arg ${d.address}`).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(got.z[0] - d.z[0]), `z[0] ${d.address}`).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(got.z[1] - d.z[1]), `z[1] ${d.address}`).toBeLessThanOrEqual(1e-6);
    }
  });

  it("formats readable description and hex colors", () => {
    const illinois = golden.territories[0];
    expect(illinois).toBeDefined();
    if (!illinois) return;
    const p = DeepField.params(illinois.number, illinois.address);
    const desc = DeepField.describe(p, "Entropy", illinois.number, illinois.address);
    expect(desc).toContain("Julia set of z ↦ z^2 + c");
    expect(desc).toContain("family spiral");
    expect(desc).toContain("rarity Epic");
    expect(DeepField.rgbToHex(p.color)).toMatch(/^#[0-9a-f]{6}$/);
  });
});
