import { describe, expect, it } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import {
  PBKDF2_ITERATIONS,
  decryptKey,
  encryptKey,
  generateLocalWalletKey,
  memoryVault,
  vaultKeyForSlot,
  type KeyVaultRecord,
} from "@/core/wallet/keyStore";

const TEST_KEY_A =
  "0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" as const;
const TEST_KEY_B =
  "0xfedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210" as const;

describe("Mode-B AES-GCM KeyStore & Dual-Wallet Isolation", () => {
  it("uses 600,000 PBKDF2-SHA256 iterations by default", () => {
    expect(PBKDF2_ITERATIONS).toBe(600_000);
  });

  it("encrypts and decrypts a private key cleanly with AES-GCM-256", async () => {
    const rec = await encryptKey(TEST_KEY_A, "correct-horse-battery", {
      slot: "player",
      iterations: 5_000,
    });
    expect(rec.v).toBe(1);
    expect(rec.slot).toBe("player");
    expect(rec.address).toBe(privateKeyToAccount(TEST_KEY_A).address);
    expect(rec.ct).not.toContain("0123456789abcdef");

    const plain = await decryptKey(rec, "correct-horse-battery");
    expect(plain).toBe(TEST_KEY_A);
  });

  it("rejects wrong passphrase, short passphrases, and malformed keys", async () => {
    const rec = await encryptKey(TEST_KEY_A, "super-secret-pass", { iterations: 5_000 });
    await expect(decryptKey(rec, "wrong-passphrase")).rejects.toThrow(/wrong passphrase/i);
    await expect(encryptKey(TEST_KEY_A, "short", { iterations: 5_000 })).rejects.toThrow(
      /too short/i,
    );
    await expect(encryptKey("0x1234", "long-enough-pass", { iterations: 5_000 })).rejects.toThrow(
      /invalid private key/i,
    );
  });

  it("strictly isolates vault:player and vault:companion keys on the same store", async () => {
    expect(vaultKeyForSlot("player")).toBe("vault:player");
    expect(vaultKeyForSlot("companion")).toBe("vault:companion");
    expect(vaultKeyForSlot("player")).not.toBe(vaultKeyForSlot("companion"));

    const sharedBacking = new Map<string, KeyVaultRecord>();
    const playerVault = memoryVault("player", sharedBacking);
    const companionVault = memoryVault("companion", sharedBacking);

    const recPlayer = await encryptKey(TEST_KEY_A, "player-pass-1234", {
      slot: "player",
      iterations: 5_000,
    });
    const recCompanion = await encryptKey(TEST_KEY_B, "companion-pass-5678", {
      slot: "companion",
      iterations: 5_000,
    });

    await playerVault.set(recPlayer);
    await companionVault.set(recCompanion);

    expect(sharedBacking.size).toBe(2);
    expect((await playerVault.get())?.address).toBe(privateKeyToAccount(TEST_KEY_A).address);
    expect((await companionVault.get())?.address).toBe(privateKeyToAccount(TEST_KEY_B).address);

    // Deleting player vault must NEVER delete companion vault
    await playerVault.delete();
    expect(await playerVault.get()).toBeNull();
    const stillThere = await companionVault.get();
    expect(stillThere).not.toBeNull();
    expect(await decryptKey(stillThere!, "companion-pass-5678")).toBe(TEST_KEY_B);
  });

  it("generates a valid local wallet key capable of EIP-191 personal_sign", async () => {
    const pair = generateLocalWalletKey();
    expect(pair.privateKey).toMatch(/^0x[0-9a-f]{64}$/);
    const acct = privateKeyToAccount(pair.privateKey);
    expect(acct.address).toBe(pair.address);
    const sig = await acct.signMessage({ message: "Dysnomia local auth test" });
    expect(sig).toMatch(/^0x[0-9a-fA-F]{130}$/);
  });
});
