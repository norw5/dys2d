import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { openCoreDb } from "../chain/idb";
import type { ActorSlot } from "../chain/journal";

/**
 * Mode-B encrypted key storage with strict Dual-Wallet Isolation (AGENTS.md §3.15):
 *  - Parameterized IndexedDB keys: `"vault:player"` vs `"vault:companion"`.
 *  - WebCrypto AES-GCM-256 with PBKDF2-SHA256 (600,000 iterations), random 16 B salt + 12 B IV.
 *  - Plaintext keys NEVER touch `localStorage`, the journal, or disk.
 */

export type VaultSlot = ActorSlot;

export interface KeyVaultRecord {
  readonly v: 1;
  readonly slot: VaultSlot;
  readonly salt: string; // hex
  readonly iv: string; // hex
  readonly ct: string; // hex
  readonly address: `0x${string}`; // checksummed address for display only
  readonly createdAt: number;
  readonly iterations: number;
}

export interface KvLike {
  readonly key: string;
  get(): Promise<KeyVaultRecord | null>;
  set(record: KeyVaultRecord): Promise<void>;
  delete(): Promise<void>;
}

export const PBKDF2_ITERATIONS = 600_000;
export const PRIV_KEY_RE = /^0x[0-9a-fA-F]{64}$/;

export function vaultKeyForSlot(slot: VaultSlot): string {
  return `vault:${slot}`;
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function unhex(s: string): Uint8Array {
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(s.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function subtle(): SubtleCrypto {
  const c = globalThis.crypto;
  if (!c?.subtle) throw new Error("WebCrypto unavailable in this context");
  return c.subtle;
}

async function deriveKey(
  passphrase: string,
  salt: Uint8Array,
  iterations: number,
): Promise<CryptoKey> {
  const material = await subtle().importKey(
    "raw",
    new TextEncoder().encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return subtle().deriveKey(
    { name: "PBKDF2", salt: salt as BufferSource, iterations, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Generates a fresh secp256k1 private key & checksummed address locally via CSPRNG. */
export function generateLocalWalletKey(): {
  readonly privateKey: `0x${string}`;
  readonly address: `0x${string}`;
} {
  const privateKey = generatePrivateKey();
  const account = privateKeyToAccount(privateKey);
  return { privateKey, address: account.address };
}

export async function encryptKey(
  privateKeyHex: string,
  passphrase: string,
  options: {
    readonly slot?: VaultSlot;
    readonly address?: `0x${string}`;
    readonly iterations?: number;
  } = {},
): Promise<KeyVaultRecord> {
  const cleanKey = privateKeyHex.trim();
  if (!PRIV_KEY_RE.test(cleanKey)) {
    throw new Error("invalid private key (expected 0x + 64 hex chars)");
  }
  if (passphrase.length < 8) {
    throw new Error("passphrase too short (min 8 chars)");
  }
  const slot = options.slot ?? "player";
  const iterations = options.iterations ?? PBKDF2_ITERATIONS;
  const address = options.address ?? privateKeyToAccount(cleanKey as `0x${string}`).address;
  const salt = new Uint8Array(16);
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(salt);
  globalThis.crypto.getRandomValues(iv);

  const key = await deriveKey(passphrase, salt, iterations);
  const ct = await subtle().encrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    key,
    new TextEncoder().encode(cleanKey),
  );

  return {
    v: 1,
    slot,
    salt: hex(salt),
    iv: hex(iv),
    ct: hex(new Uint8Array(ct)),
    address,
    createdAt: Date.now(),
    iterations,
  };
}

export async function decryptKey(record: KeyVaultRecord, passphrase: string): Promise<`0x${string}`> {
  const key = await deriveKey(passphrase, unhex(record.salt), record.iterations);
  try {
    const plain = await subtle().decrypt(
      { name: "AES-GCM", iv: unhex(record.iv) as BufferSource },
      key,
      unhex(record.ct) as BufferSource,
    );
    const decoded = new TextDecoder().decode(plain).trim();
    if (!PRIV_KEY_RE.test(decoded)) {
      throw new Error("corrupted vault payload");
    }
    return decoded as `0x${string}`;
  } catch {
    throw new Error("wrong passphrase (or corrupted vault)");
  }
}

/**
 * Parameterized IndexedDB-backed vault (`"vault:player"` or `"vault:companion"`).
 * Degrades cleanly to a null-store when IndexedDB is unavailable.
 */
export function idbVault(slot: VaultSlot = "player"): KvLike {
  const STORE = "keystore";
  const KEY = vaultKeyForSlot(slot);
  return {
    key: KEY,
    async get() {
      const db = await openCoreDb();
      if (!db) return null;
      return new Promise((resolve) => {
        try {
          const req = db.transaction(STORE, "readonly").objectStore(STORE).get(KEY);
          req.onsuccess = () => resolve((req.result as KeyVaultRecord | undefined) ?? null);
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
    },
    async set(record) {
      const db = await openCoreDb();
      if (!db) throw new Error("IndexedDB unavailable — use session memory-only key instead");
      await new Promise<void>((resolve, reject) => {
        try {
          const tx = db.transaction(STORE, "readwrite");
          tx.objectStore(STORE).put(record, KEY);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error ?? new Error("vault write failed"));
        } catch (e) {
          reject(e instanceof Error ? e : new Error(String(e)));
        }
      });
    },
    async delete() {
      const db = await openCoreDb();
      if (!db) return;
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(STORE, "readwrite");
          tx.objectStore(STORE).delete(KEY);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch {
          resolve();
        }
      });
    },
  };
}

/** In-memory vault store sharing a backing map — verifies dual-slot key isolation in Vitest. */
export function memoryVault(
  slot: VaultSlot = "player",
  backingMap: Map<string, KeyVaultRecord> = new Map(),
): KvLike {
  const key = vaultKeyForSlot(slot);
  return {
    key,
    async get() {
      return backingMap.get(key) ?? null;
    },
    async set(record) {
      backingMap.set(key, record);
    },
    async delete() {
      backingMap.delete(key);
    },
  };
}
