/**
 * Lightweight EIP-6963 Browser Wallet Discovery & Dysnomia Game Server Sign-In.
 *
 * STANDING SECURITY LAWS (AGENTS.md §3.3):
 * - NEVER sign a raw login string supplied by a server. Always construct the
 *   exact 8-line EIP-191 `personal_sign` challenge locally from the connected
 *   URL host + `S_WELCOME.{serverName, nonce, issued}` via `NetProto.loginFor`.
 * - Persist 24 h server session tokens strictly scoped by `(serverHost, wallet)`
 *   in `localStorage`, and pass `client.useToken(url, token)` BEFORE `C_JOIN`
 *   so signed-in players never flicker `guest → name` on reconnect.
 */

import { stringToHex } from "viem";
import { cleanWallet, loginFor, loginHost } from "./proto";

export const AUTH_TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 h server token lifetime
export const AUTH_TOKEN_MARGIN_MS = 10 * 60 * 1000; // don't reuse within last 10 min
const STORAGE_PREFIX = "dys2d:auth-token:";

export interface Eip6963ProviderInfo {
  readonly uuid: string;
  readonly name: string;
  readonly icon: string;
  readonly rdns: string;
}

export interface Eip1193Provider {
  request(args: { readonly method: string; readonly params?: unknown[] | object }): Promise<unknown>;
  on?(event: string, handler: (...args: unknown[]) => void): void;
  removeListener?(event: string, handler: (...args: unknown[]) => void): void;
}

export interface DiscoveredWallet {
  readonly info: Eip6963ProviderInfo;
  readonly provider: Eip1193Provider;
  readonly source: "eip6963" | "injected";
}

export interface StoredAuthToken {
  readonly token: string;
  readonly wallet: string;
  readonly host: string;
  readonly savedAtMs: number;
  readonly expiresAtMs: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface LocalLoginParams {
  readonly url: string;
  readonly serverName: string;
  readonly nonce: string;
  readonly issued: number;
}

// --- EIP-6963 + `window.ethereum` Wallet Discovery ---------------------------

const discoveredByKey = new Map<string, DiscoveredWallet>();
const providerListeners = new Set<(list: readonly DiscoveredWallet[]) => void>();
let discoveryStarted = false;

function hasWindow(): boolean {
  return (
    typeof globalThis === "object" &&
    globalThis !== null &&
    "addEventListener" in globalThis &&
    "dispatchEvent" in globalThis
  );
}

function notifyProviderListeners(): void {
  const snapshot = getDiscoveredWallets();
  for (const fn of providerListeners) {
    fn(snapshot);
  }
}

function registerLegacyInjected(): void {
  if (typeof globalThis === "undefined") return;
  const eth = (globalThis as { ethereum?: Eip1193Provider }).ethereum;
  if (!eth || typeof eth.request !== "function") return;
  // Don't duplicate if the exact same provider instance already announced via EIP-6963
  for (const item of discoveredByKey.values()) {
    if (item.provider === eth) return;
  }
  if (!discoveredByKey.has("legacy:injected")) {
    discoveredByKey.set("legacy:injected", {
      info: {
        uuid: "legacy-injected",
        name: "Browser Wallet",
        icon: "",
        rdns: "legacy.injected",
      },
      provider: eth,
      source: "injected",
    });
  }
}

/** Starts EIP-6963 wallet discovery (idempotent; re-probes on subsequent calls). */
export function discoverBrowserWallets(): readonly DiscoveredWallet[] {
  if (!hasWindow()) return [];
  if (!discoveryStarted) {
    discoveryStarted = true;
    globalThis.addEventListener("eip6963:announceProvider", ((e: Event) => {
      const detail = (e as CustomEvent<{ info?: Eip6963ProviderInfo; provider?: Eip1193Provider }>).detail;
      if (!detail?.info?.rdns || !detail.provider || typeof detail.provider.request !== "function") {
        return;
      }
      const key = detail.info.rdns.toLowerCase();
      // Drop legacy fallback if this EIP-6963 provider is the same object
      const legacy = discoveredByKey.get("legacy:injected");
      if (legacy && legacy.provider === detail.provider) {
        discoveredByKey.delete("legacy:injected");
      }
      if (!discoveredByKey.has(key)) {
        discoveredByKey.set(key, {
          info: detail.info,
          provider: detail.provider,
          source: "eip6963",
        });
        notifyProviderListeners();
      }
    }) as EventListener);
  }
  globalThis.dispatchEvent(new Event("eip6963:requestProvider"));
  registerLegacyInjected();
  return getDiscoveredWallets();
}

export function getDiscoveredWallets(): readonly DiscoveredWallet[] {
  return Array.from(discoveredByKey.values());
}

export function subscribeDiscoveredWallets(
  fn: (list: readonly DiscoveredWallet[]) => void,
): () => void {
  providerListeners.add(fn);
  return () => {
    providerListeners.delete(fn);
  };
}

// --- Wallet Connect & Client-Built EIP-191 `personal_sign` -------------------

export async function requestWalletAccount(provider: Eip1193Provider): Promise<string> {
  const raw = await provider.request({ method: "eth_requestAccounts" });
  const list = Array.isArray(raw) ? raw : [];
  const first = typeof list[0] === "string" ? cleanWallet(list[0]) : "";
  if (first === "") {
    throw new Error("No wallet account returned by provider");
  }
  return first;
}

/**
 * Signs a locally validated Dysnomia sign-in challenge via EIP-191 `personal_sign`.
 * Returns `null` if the user rejects or the signature is empty.
 */
export async function personalSignMessage(
  provider: Eip1193Provider,
  walletAddress: string,
  message: string,
): Promise<string | null> {
  const wallet = cleanWallet(walletAddress);
  if (wallet === "" || message.trim() === "") {
    return null;
  }
  const hexPayload = stringToHex(message);
  try {
    const res = await provider.request({
      method: "personal_sign",
      params: [hexPayload, wallet],
    });
    const sig = typeof res === "string" ? res.trim() : "";
    return /^0x[0-9a-fA-F]{128,132}$/.test(sig) ? sig : null;
  } catch {
    return null;
  }
}

/**
 * Pure security boundary: builds the Dysnomia sign-in message locally from
 * `(url, serverName, nonce, issued)` — NEVER trusting raw server login text —
 * and passes it to `personal_sign`.
 */
export async function signServerLoginChallenge(
  provider: Eip1193Provider,
  walletAddress: string,
  challenge: LocalLoginParams,
): Promise<{ readonly message: string; readonly signature: string } | null> {
  const message = loginFor(
    challenge.url,
    challenge.serverName,
    challenge.nonce,
    challenge.issued,
  );
  if (message === "") {
    return null;
  }
  const signature = await personalSignMessage(provider, walletAddress, message);
  if (!signature) {
    return null;
  }
  return { message, signature };
}

// --- 24 h Auth Token Persistence (scoped strictly by host + wallet) ----------

function defaultStorage(): StorageLike | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    /* storage blocked in private/sandboxed contexts */
  }
  return null;
}

export function authTokenStorageKey(serverUrl: string, walletAddress: string): string {
  const host = loginHost(serverUrl);
  const wallet = cleanWallet(walletAddress);
  if (host === "" || wallet === "") {
    return "";
  }
  return `${STORAGE_PREFIX}${host}:${wallet}`;
}

export function saveAuthToken(
  serverUrl: string,
  walletAddress: string,
  token: string,
  options: {
    readonly storage?: StorageLike | null;
    readonly nowMs?: number;
    readonly ttlMs?: number;
  } = {},
): boolean {
  const key = authTokenStorageKey(serverUrl, walletAddress);
  const cleanTok = token.trim().slice(0, 128);
  const store = options.storage !== undefined ? options.storage : defaultStorage();
  if (key === "" || cleanTok === "" || !store) {
    return false;
  }
  const now = options.nowMs ?? Date.now();
  const ttl = options.ttlMs ?? AUTH_TOKEN_TTL_MS;
  const payload: StoredAuthToken = {
    token: cleanTok,
    wallet: cleanWallet(walletAddress),
    host: loginHost(serverUrl),
    savedAtMs: now,
    expiresAtMs: now + ttl,
  };
  try {
    store.setItem(key, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function loadSavedAuthToken(
  serverUrl: string,
  walletAddress: string,
  options: {
    readonly storage?: StorageLike | null;
    readonly nowMs?: number;
    readonly marginMs?: number;
  } = {},
): string {
  const key = authTokenStorageKey(serverUrl, walletAddress);
  const store = options.storage !== undefined ? options.storage : defaultStorage();
  if (key === "" || !store) {
    return "";
  }
  try {
    const raw = store.getItem(key);
    if (!raw) return "";
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      store.removeItem(key);
      return "";
    }
    const rec = parsed as Partial<StoredAuthToken>;
    const expectedWallet = cleanWallet(walletAddress);
    const expectedHost = loginHost(serverUrl);
    const now = options.nowMs ?? Date.now();
    const margin = options.marginMs ?? AUTH_TOKEN_MARGIN_MS;

    if (
      typeof rec.token !== "string" ||
      rec.token.trim() === "" ||
      rec.wallet !== expectedWallet ||
      rec.host !== expectedHost ||
      typeof rec.expiresAtMs !== "number" ||
      !Number.isFinite(rec.expiresAtMs) ||
      rec.expiresAtMs - now <= margin
    ) {
      store.removeItem(key);
      return "";
    }
    return rec.token.trim().slice(0, 128);
  } catch {
    try {
      store.removeItem(key);
    } catch {
      /* ignore */
    }
    return "";
  }
}

export function clearAuthToken(
  serverUrl: string,
  walletAddress: string,
  storage: StorageLike | null = defaultStorage(),
): void {
  const key = authTokenStorageKey(serverUrl, walletAddress);
  if (key === "" || !storage) return;
  try {
    storage.removeItem(key);
  } catch {
    /* ignore */
  }
}

// --- Automatic Default `C_AUTH` Sign-In Session Guard ------------------------

export interface AutoAuthCheckInput {
  readonly serverUrl: string;
  readonly walletAddress: string;
  readonly isOnline: boolean;
  readonly signedInWallet: string;
  readonly isSigning: boolean;
  readonly isTokenPending: boolean;
}

/**
 * Pure session guard preventing repeated `personal_sign` prompts (especially
 * in Mode A browser wallets) while enabling automatic default `C_AUTH` sign-in
 * on connect/unlock and silent 24 h token restoration on reconnect.
 *
 * Rules:
 *  1. Saved 24 h tokens restore silently unless the user explicitly clicked Sign Out.
 *  2. If no saved token is present, interactive `C_AUTH` triggers automatically at
 *     most ONCE per `(serverHost, wallet)` per browser session.
 *  3. Explicit Sign Out suppresses both automatic token restore and auto sign-in
 *     until the user manually clicks Sign In or disconnects/switches wallets.
 */
export class AutoAuthGuard {
  private readonly attemptedInteractive = new Set<string>();
  private readonly explicitlySignedOut = new Set<string>();

  private attemptKey(serverUrl: string, walletAddress: string): string {
    const host = loginHost(serverUrl);
    const wallet = cleanWallet(walletAddress);
    return host !== "" && wallet !== "" ? `${host}:${wallet}` : "";
  }

  canRestoreSavedToken(walletAddress: string): boolean {
    const w = cleanWallet(walletAddress);
    return w !== "" && !this.explicitlySignedOut.has(w);
  }

  shouldAutoSignIn(input: AutoAuthCheckInput): boolean {
    if (!input.isOnline || input.isSigning || input.isTokenPending) return false;
    const w = cleanWallet(input.walletAddress);
    if (w === "") return false;
    if (cleanWallet(input.signedInWallet) === w) return false;
    if (this.explicitlySignedOut.has(w)) return false;
    const key = this.attemptKey(input.serverUrl, w);
    if (key === "" || this.attemptedInteractive.has(key)) return false;
    return true;
  }

  markAutoSignInStarted(serverUrl: string, walletAddress: string): void {
    const key = this.attemptKey(serverUrl, walletAddress);
    if (key !== "") this.attemptedInteractive.add(key);
  }

  markSignedIn(walletAddress: string): void {
    const w = cleanWallet(walletAddress);
    if (w !== "") this.explicitlySignedOut.delete(w);
  }

  markManualSignIn(walletAddress: string): void {
    const w = cleanWallet(walletAddress);
    if (w !== "") this.explicitlySignedOut.delete(w);
  }

  markExplicitSignOut(walletAddress: string): void {
    const w = cleanWallet(walletAddress);
    if (w !== "") this.explicitlySignedOut.add(w);
  }

  resetForWallet(walletAddress: string): void {
    const w = cleanWallet(walletAddress);
    if (w === "") return;
    this.explicitlySignedOut.delete(w);
    const suffix = `:${w}`;
    for (const k of Array.from(this.attemptedInteractive)) {
      if (k.endsWith(suffix)) {
        this.attemptedInteractive.delete(k);
      }
    }
  }
}
