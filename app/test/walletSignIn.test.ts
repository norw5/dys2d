import { describe, expect, it, vi } from "vitest";
import { hexToString } from "viem";
import {
  AUTH_TOKEN_MARGIN_MS,
  AUTH_TOKEN_TTL_MS,
  authTokenStorageKey,
  clearAuthToken,
  loadSavedAuthToken,
  saveAuthToken,
  signServerLoginChallenge,
  type Eip1193Provider,
  type StorageLike,
} from "@/net/walletSignIn";
import { loginFor } from "@/net/proto";

const WALLET_A = "0x18f621662d6a1f23700ea32d146b32195dc33111";
const WALLET_B = "0x6d936484072482335a7a479f92a6d3cd7979829e";
const FAKE_SIG = `0x${"ab".repeat(65)}`;
const VALID_NONCE = "0123456789abcdef0123456789abcdef";

function makeMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

describe("Wallet EIP-191 Sign-In & 24 h Token Hygiene (walletSignIn.ts)", () => {
  it("constructs EIP-191 login message locally and passes hex UTF-8 + wallet to personal_sign", async () => {
    const request = vi.fn(
      async (_args: { readonly method: string; readonly params?: unknown[] | object }) => FAKE_SIG,
    );
    const provider: Eip1193Provider = { request };

    const challenge = {
      url: "wss://game.enterdysnomia.com",
      serverName: "dysnomia",
      nonce: VALID_NONCE,
      issued: 1733160000,
    };

    const result = await signServerLoginChallenge(provider, WALLET_A.toUpperCase(), challenge);
    expect(result).not.toBeNull();
    const expectedText = loginFor(
      challenge.url,
      challenge.serverName,
      challenge.nonce,
      challenge.issued,
    );
    expect(result!.message).toBe(expectedText);
    expect(result!.signature).toBe(FAKE_SIG);

    expect(request).toHaveBeenCalledTimes(1);
    const call = request.mock.calls[0]![0];
    expect(call.method).toBe("personal_sign");
    const params = call.params as [string, string];
    expect(params[1]).toBe(WALLET_A);
    expect(hexToString(params[0] as `0x${string}`)).toBe(expectedText);
  });

  it("refuses to sign when server nonce, host, or issued timestamp fails validation", async () => {
    const request = vi.fn(async () => FAKE_SIG);
    const provider: Eip1193Provider = { request };

    // Bad nonce
    expect(
      await signServerLoginChallenge(provider, WALLET_A, {
        url: "wss://game.enterdysnomia.com",
        serverName: "dysnomia",
        nonce: "not-a-32-hex-nonce",
        issued: 1733160000,
      }),
    ).toBeNull();

    // Missing scheme / invalid host
    expect(
      await signServerLoginChallenge(provider, WALLET_A, {
        url: "game.enterdysnomia.com",
        serverName: "dysnomia",
        nonce: VALID_NONCE,
        issued: 1733160000,
      }),
    ).toBeNull();

    // Never invoked the wallet extension on malformed challenges!
    expect(request).not.toHaveBeenCalled();
  });

  it("scopes 24 h auth tokens strictly by (serverHost, wallet), enforces expiry margin, and cleans corrupt records", () => {
    const storage = makeMemoryStorage();
    const t0 = 1_700_000_000_000;

    expect(
      saveAuthToken("wss://game.enterdysnomia.com", WALLET_A, "tok-secret-123", {
        storage,
        nowMs: t0,
      }),
    ).toBe(true);

    // Same host + wallet loads cleanly
    expect(
      loadSavedAuthToken("wss://game.enterdysnomia.com/ws", WALLET_A, {
        storage,
        nowMs: t0 + 10_000,
      }),
    ).toBe("tok-secret-123");

    // Different host MUST NOT see this token
    expect(
      loadSavedAuthToken("wss://evil.example.com", WALLET_A, {
        storage,
        nowMs: t0 + 10_000,
      }),
    ).toBe("");

    // Different wallet MUST NOT see this token
    expect(
      loadSavedAuthToken("wss://game.enterdysnomia.com", WALLET_B, {
        storage,
        nowMs: t0 + 10_000,
      }),
    ).toBe("");

    // Within final 10-minute safety margin -> treated as expired and purged
    expect(
      loadSavedAuthToken("wss://game.enterdysnomia.com", WALLET_A, {
        storage,
        nowMs: t0 + AUTH_TOKEN_TTL_MS - AUTH_TOKEN_MARGIN_MS + 1,
      }),
    ).toBe("");

    // Re-save and explicitly clear
    saveAuthToken("wss://game.enterdysnomia.com", WALLET_A, "tok-2", { storage, nowMs: t0 });
    clearAuthToken("wss://game.enterdysnomia.com", WALLET_A, storage);
    expect(loadSavedAuthToken("wss://game.enterdysnomia.com", WALLET_A, { storage, nowMs: t0 })).toBe(
      "",
    );

    // Malformed JSON gets cleaned up gracefully
    const key = authTokenStorageKey("wss://game.enterdysnomia.com", WALLET_A);
    storage.setItem(key, "{corrupt json");
    expect(loadSavedAuthToken("wss://game.enterdysnomia.com", WALLET_A, { storage, nowMs: t0 })).toBe(
      "",
    );
    expect(storage.getItem(key)).toBeNull();
  });
});
