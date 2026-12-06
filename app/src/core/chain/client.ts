import { createPublicClient, defineChain, fallback, http, type PublicClient } from "viem";
import { CHAIN_ID, KNOWN_MAINNET_RPC, MULTICALL3 } from "./addresses";
import { orderedReadRpcs } from "./rpc";

export const pulsechain = defineChain({
  id: CHAIN_ID,
  name: "PulseChain",
  nativeCurrency: { name: "Pulse", symbol: "PLS", decimals: 18 },
  rpcUrls: { default: { http: [...KNOWN_MAINNET_RPC] } },
  contracts: {
    multicall3: { address: MULTICALL3 },
  },
  blockExplorers: {
    default: { name: "PulseChain Scan", url: "https://ipfs.scan.pulsechain.com" },
  },
});

/**
 * Strict single-endpoint PublicClient — used for DRYRUN simulation, gas
 * estimation, and primary receipt polling so sends & sims never diverge.
 */
export function makeClient(url: string): PublicClient {
  return createPublicClient({
    chain: pulsechain,
    transport: http(url, { batch: true, timeout: 15_000 }),
    pollingInterval: 12_000,
  });
}

/**
 * Read-only multi-RPC PublicClient — starts with the user's selected RPC and
 * fails over across verified PulseChain endpoints on transient 429/timeouts.
 * On a loopback fork, strictly queries only the fork URL.
 */
export function makeResilientReadClient(primaryUrl: string): PublicClient {
  const urls = orderedReadRpcs(primaryUrl);
  if (urls.length <= 1) {
    return makeClient(urls[0] ?? primaryUrl);
  }
  return createPublicClient({
    chain: pulsechain,
    transport: fallback(
      urls.map((u) => http(u, { batch: true, timeout: 12_000 })),
      { rank: false, retryCount: 1 },
    ),
    pollingInterval: 12_000,
  });
}
