import { KNOWN_MAINNET_RPC } from "./addresses";

export type RpcSource = "query" | "settings" | "default";

export interface ResolvedRpc {
  readonly url: string;
  readonly source: RpcSource;
}

export interface RpcPreset {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
  readonly url: string;
}

const SETTINGS_KEY = "dys2d.rpc.custom";

export const RPC_PRESETS: readonly RpcPreset[] = [
  {
    id: "pulsechain-official",
    label: "rpc.pulsechain.com",
    hint: "Official archive-first default (best log history)",
    url: KNOWN_MAINNET_RPC[0] ?? "https://rpc.pulsechain.com",
  },
  {
    id: "publicnode",
    label: "pulsechain-rpc.publicnode.com",
    hint: "Fast-latency archive endpoint (~78 ms median)",
    url: KNOWN_MAINNET_RPC[1] ?? "https://pulsechain-rpc.publicnode.com",
  },
  {
    id: "pulsechainrpc",
    label: "rpc.pulsechainrpc.com",
    hint: "Community PulseChain RPC fallback",
    url: KNOWN_MAINNET_RPC[2] ?? "https://rpc.pulsechainrpc.com",
  },
  {
    id: "libertyswap",
    label: "rpc.libertyswap.finance",
    hint: "LibertySwap PulseChain RPC fallback",
    url: KNOWN_MAINNET_RPC[3] ?? "https://rpc.libertyswap.finance",
  },
];

function normalize(u: string): string {
  return u.trim().replace(/\/+$/, "");
}

export function readSettingsRpc(): string | null {
  try {
    if (typeof window === "undefined") return null;
    const v = window.localStorage.getItem(SETTINGS_KEY);
    return v && v.trim().length > 0 ? v.trim() : null;
  } catch {
    return null;
  }
}

export function writeSettingsRpc(url: string | null): void {
  try {
    if (typeof window === "undefined") return;
    if (url === null || url.trim().length === 0) {
      window.localStorage.removeItem(SETTINGS_KEY);
    } else {
      window.localStorage.setItem(SETTINGS_KEY, url.trim());
    }
  } catch {
    /* storage unavailable */
  }
}

export function readQueryRpc(): string | null {
  if (!import.meta.env.DEV || typeof window === "undefined") return null;
  const v = new URLSearchParams(window.location.search).get("rpc");
  return v && v.trim().length > 0 ? v.trim() : null;
}

export function resolveRpc(): ResolvedRpc {
  const q = readQueryRpc();
  if (q) return { url: q, source: "query" };
  const s = readSettingsRpc();
  if (s) return { url: s, source: "settings" };
  return {
    url: KNOWN_MAINNET_RPC[0] ?? "https://rpc.pulsechain.com",
    source: "default",
  };
}

/**
 * Loopback-only local fork predicate (inherited from dysnomia-ai-core-ng):
 * never misclassifies a user's own real mainnet node as a local fork.
 */
export function isLocalForkRpc(url: string): boolean {
  let host: string;
  try {
    host = new URL(normalize(url)).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]") {
    return true;
  }
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/** Normalized RPC URL key (trailing slashes folded). */
export function normalizeRpcUrl(url: string): string {
  return normalize(url);
}

export function rpcHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * Ordered read-only RPC list starting with the user's selected primary RPC,
 * followed by remaining verified PulseChain mainnet fallbacks.
 * Returns only `[primaryUrl]` on loopback forks (never mixes live chain reads with a fork).
 */
export function orderedReadRpcs(primaryUrl: string): readonly string[] {
  const cleanPrimary = normalize(primaryUrl);
  if (cleanPrimary.length === 0) {
    return [...KNOWN_MAINNET_RPC];
  }
  if (isLocalForkRpc(cleanPrimary)) {
    return [cleanPrimary];
  }
  const seen = new Set<string>([cleanPrimary.toLowerCase()]);
  const out: string[] = [cleanPrimary];
  for (const url of KNOWN_MAINNET_RPC) {
    const key = normalize(url).toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(url);
    }
  }
  return out;
}
