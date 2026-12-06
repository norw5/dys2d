import { describe, expect, it, vi } from "vitest";
import { NetInterp } from "@/net/interp";
import { F_FLYING, F_ON_FLOOR, F_SPEAKING, shortWallet } from "@/net/proto";
import { Outfits } from "@/world/avatars";
import { LauNameResolver, NetNames } from "@/world/lauNames";
import { PeerRegistry, SPEECH_BUBBLE_TTL_MS } from "@/sim/peerRegistry";

const ALICE_WALLET = "0x18f621662d6a1f23700ea32d146b32195dc33111";
const BOB_WALLET = "0x6d936484072482335a7a479f92a6d3cd7979829e";

describe("Chain-verified identity & PeerRegistry (lauNames.ts + peerRegistry.ts)", () => {
  it("NEVER displays untrusted S_PEER.name — strictly enforces PulseChain CHO→LAU precedence", async () => {
    const readWallets = vi.fn(async (wallets: readonly string[]) =>
      wallets.map((w) =>
        w === ALICE_WALLET
          ? {
              wallet: w,
              state: "ok" as const,
              lau: "0xd32c39fee49391c7952d1b30b15921b0d3b42e69",
              username: "RatKing",
              lauName: "RatKing LAU",
              lauSymbol: "RAT",
              block: 28_200_000,
              source: "chain" as const,
            }
          : {
              wallet: w,
              state: "none" as const,
              lau: "",
              username: "",
              lauName: "",
              lauSymbol: "",
              block: 28_200_000,
              source: "chain" as const,
            },
      ),
    );

    const resolver = new LauNameResolver({ readWallets });
    const registry = new PeerRegistry(resolver);

    const interpAlice = new NetInterp();
    interpAlice.push(1000, { x: 2, y: 22, z: 5 }, 0.5, F_ON_FLOOR, 0, 1000);
    interpAlice.push(1100, { x: 3, y: 22, z: 5 }, 0.5, F_ON_FLOOR, 0, 1100);

    const interpGuest = new NetInterp();
    interpGuest.push(1000, { x: -4, y: 22, z: 2 }, 1.2, F_ON_FLOOR, 0, 1000);

    // Malicious spoofed S_PEER.name claims ("Admin ✓" / "mariarahel") must be ignored!
    registry.upsertPeer({
      id: 7,
      wallet: ALICE_WALLET,
      name: "SPOOFED_ADMIN",
      guest: false,
      head: "",
      acc: [],
      body: "male",
      interp: interpAlice,
    });
    registry.upsertPeer({
      id: 9,
      wallet: "",
      name: "SPOOFED_GUEST_NAME",
      guest: true,
      head: "frog",
      acc: [],
      body: "female",
      interp: interpGuest,
    });

    // Before chain RPC returns, signed-in peer falls back to verified shortWallet (NEVER SPOOFED_ADMIN!)
    const beforeChain = registry.sampleAll(1150, 1 / 60);
    const aliceBefore = beforeChain.find((p) => p.id === 7)!;
    expect(aliceBefore.displayName).toBe(shortWallet(ALICE_WALLET));
    expect(aliceBefore.tagText).toBe(shortWallet(ALICE_WALLET));
    expect(aliceBefore.tagText).not.toContain("SPOOFED");

    const guestBefore = beforeChain.find((p) => p.id === 9)!;
    expect(guestBefore.guest).toBe(true);
    expect(guestBefore.displayName).toBe("guest #9");
    expect(guestBefore.tagText).toBe("guest #9");
    expect(guestBefore.tagText).not.toContain("SPOOFED");

    // Wait for batched microtask RPC read to resolve
    await new Promise((r) => setTimeout(r, 10));
    expect(readWallets).toHaveBeenCalledTimes(1);

    // After chain RPC resolves, Alice displays her verified LAU username, head, crown, and deterministic outfit
    const afterChain = registry.sampleAll(1200, 1 / 60);
    const aliceAfter = afterChain.find((p) => p.id === 7)!;
    expect(aliceAfter.displayName).toBe("RatKing");
    expect(aliceAfter.tagText).toBe(`RatKing · ${shortWallet(ALICE_WALLET)}`);
    expect(aliceAfter.verifiedName).toBe(true);
    expect(aliceAfter.appearance.head).toBe("rat");
    expect(aliceAfter.appearance.accessories).toContain("crown");
    expect(aliceAfter.appearance.outfit).toBe(Outfits.forIdentity(ALICE_WALLET).kind);
    expect(aliceAfter.appearance.outfitSeed).toBe(Outfits.forIdentity(ALICE_WALLET).seed);
  });

  it("samples interpolated poses, flying/speaking/dance flags, and stacks/expires speech bubbles", () => {
    const resolver = new LauNameResolver({
      readWallets: async () => [],
    });
    resolver.put(BOB_WALLET, {
      state: "ok",
      lau: "0x1111111111111111111111111111111111111111",
      username: "Bob",
      lauName: "Bob",
      lauSymbol: "BOB",
      block: 100,
      source: "chain",
    });

    const registry = new PeerRegistry(resolver);
    const interp = new NetInterp();
    interp.push(2000, { x: 0, y: 30, z: 0 }, Math.PI, F_FLYING | F_SPEAKING, 0, 2000);
    interp.push(2100, { x: 1, y: 31, z: 0 }, Math.PI, F_FLYING | F_SPEAKING, 0, 2100);

    registry.upsertPeer({
      id: 12,
      wallet: BOB_WALLET,
      name: "ignored",
      guest: false,
      head: "fox",
      acc: ["halo"],
      body: "male",
      interp,
    });

    // Push 3 chat bubbles — max stack is 2, keeping the 2 newest
    registry.pushChat({ id: 12, wallet: BOB_WALLET, name: "ignored", text: "first", pos: null }, 2100);
    registry.pushChat({ id: 12, wallet: BOB_WALLET, name: "ignored", text: "second", pos: null }, 2150);
    registry.pushChat({ id: 12, wallet: BOB_WALLET, name: "ignored", text: "third", pos: null }, 2200);

    const sampled = registry.sampleAll(2250, 1 / 60);
    expect(sampled).toHaveLength(1);
    const bob = sampled[0]!;
    expect(bob.flying).toBe(true);
    expect(bob.speaking).toBe(true);
    expect(bob.pose).toBe("hop");
    expect(bob.appearance.head).toBe("fox");
    expect(bob.appearance.accessories).toEqual(["halo"]);
    expect(bob.bubbles.map((b) => b.text)).toEqual(["second", "third"]);
    expect(bob.bubbles[1]!.alpha).toBe(1);

    // After TTL expires, bubbles clear automatically
    const afterExpire = registry.sampleAll(2250 + SPEECH_BUBBLE_TTL_MS + 100, 1 / 60);
    expect(afterExpire[0]!.bubbles).toHaveLength(0);
  });

  it("validates NetNames.head fallback rules cleanly", () => {
    expect(NetNames.head("sunny", null)).toBe("sunny");
    expect(NetNames.head("not_a_real_head", null)).toBe("bear");
    expect(
      NetNames.head("malicious<script>", {
        state: "ok",
        username: "FrogWizard",
        lauName: "",
        lauSymbol: "",
        lau: "0x1111111111111111111111111111111111111111",
        head: "frog",
        acc: ["wizard"],
        block: 1,
        source: "chain",
        fetchedAtMs: 0,
      }),
    ).toBe("frog");
  });
});
