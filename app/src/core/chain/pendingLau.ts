import { useSyncExternalStore } from "react";
import type { Address } from "viem";
import { ZERO_ADDRESS } from "./addresses";
import type { GateOutcome } from "./txGate";

/**
 * Receipt-carried pre-registration LAU store (`dys2d.lau.pending.v1`):
 *
 * `LAUFactory.New(name, symbol)` deploys your LAU contract and returns its
 * address, but `CHO.GetUserTokenAddress(wallet)` only resolves after
 * `CHOA.Play(LAU)` (or `CHO.Enter(LAU)`) runs. Persisting the created LAU per
 * wallet ensures users can proceed cleanly through:
 *   LAUFactory.New → LAU.Username → SEI.Start → CHOA.Play
 * across page reloads without losing their newly minted LAU address.
 */

const STORAGE_KEY = "dys2d.lau.pending.v1";
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

export interface PendingLauRecord {
  readonly lau: Address;
  readonly txHash: string | null;
  readonly createdAt: number;
}

type PendingMap = Record<string, PendingLauRecord>;

function loadFromStorage(): PendingMap {
  try {
    if (typeof window === "undefined") return {};
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    return parsed as PendingMap;
  } catch {
    return {};
  }
}

let store: PendingMap = loadFromStorage();
const listeners = new Set<() => void>();

function persist(): void {
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    }
  } catch {
    /* storage unavailable */
  }
}

function notify(): void {
  for (const fn of listeners) fn();
}

function keyOf(account: Address): string {
  return account.toLowerCase();
}

export function getPendingLau(account: Address | null): PendingLauRecord | null {
  if (!account) return null;
  return store[keyOf(account)] ?? null;
}

export function setPendingLau(
  account: Address,
  lau: Address,
  txHash: string | null = null,
): void {
  const k = keyOf(account);
  const prev = store[k];
  if (prev && prev.lau.toLowerCase() === lau.toLowerCase() && prev.txHash === txHash) {
    return;
  }
  store = { ...store, [k]: { lau, txHash, createdAt: Date.now() } };
  persist();
  notify();
}

export function clearPendingLau(account: Address): PendingLauRecord | null {
  const k = keyOf(account);
  const prev = store[k];
  if (!prev) return null;
  const next = { ...store };
  delete next[k];
  store = next;
  persist();
  notify();
  return prev;
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function getSnapshot(): PendingMap {
  return store;
}

export function usePendingLau(account: Address | null): PendingLauRecord | null {
  const map = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return account ? (map[keyOf(account)] ?? null) : null;
}

export function resetPendingLauForTests(): void {
  store = {};
  try {
    if (typeof window !== "undefined") {
      window.localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    /* ignore */
  }
  notify();
}

// --- Pure Receipt / DRYRUN Extraction ----------------------------------------

function asNonZeroAddress(hex: string): Address | null {
  return /^0x[0-9a-fA-F]{40}$/.test(hex) && hex.toLowerCase() !== ZERO_ADDRESS
    ? (hex as Address)
    : null;
}

/** Decodes `LAUFactory.New`'s 32-byte ABI-encoded return word (predicted LAU address). */
export function decodeNewLauPreview(simResult: `0x${string}` | null): Address | null {
  if (!simResult || simResult.length < 66) return null;
  try {
    const word = BigInt(`0x${simResult.slice(2, 66)}`);
    return asNonZeroAddress(`0x${word.toString(16).padStart(40, "0")}`);
  } catch {
    return null;
  }
}

/**
 * Extracts the newly deployed LAU address from a `LAUFactory.New` gate outcome.
 * Preference order:
 *  1. The gate DRYRUN return bytes (New returns the LAU address directly)
 *  2. TokenMovement constructor mint (`from === ZERO_ADDRESS`, emitter !== factory)
 *  3. Receipt `Transfer(0x0, ...)` log emitted by a non-factory address
 */
export function captureCreatedLau(outcome: GateOutcome, factory: Address): Address | null {
  if (outcome.status !== "sent") return null;

  const fromSim = decodeNewLauPreview(outcome.envelope.sim?.result ?? null);
  if (fromSim) return fromSim;

  const facLower = factory.toLowerCase();
  for (const m of outcome.movements) {
    if (m.from.toLowerCase() === ZERO_ADDRESS) {
      const token = asNonZeroAddress(m.token);
      if (token && token.toLowerCase() !== facLower) return token;
    }
  }

  const receipt = outcome.receipt;
  if (receipt) {
    for (const log of receipt.logs) {
      if (log.topics.length < 3 || log.topics[0]!.toLowerCase() !== TRANSFER_TOPIC) continue;
      const from = `0x${log.topics[1]!.slice(26)}`;
      if (from.toLowerCase() !== ZERO_ADDRESS) continue;
      if (log.address.toLowerCase() === facLower) continue;
      const token = asNonZeroAddress(log.address);
      if (token) return token;
    }
  }

  return null;
}
