import type { PublicClient, TransactionReceipt } from "viem";
import { makeClient } from "./client";
import { normalizeRpcUrl, rpcHost } from "./rpc";
import type { ReceiptLike } from "./txGate";

/**
 * Resilient receipt confirmation (180 s default wait, 3 s poll cadence,
 * read-only fallback across verified PulseChain public RPCs after 20 s).
 *
 * CRITICAL LAW: sends NEVER auto-failover (double-spend risk); only READ-ONLY
 * receipt polling checks fallback RPCs, and loopback forks receive NO fallbacks.
 */

export interface ReceiptRead {
  readonly receipt: ReceiptLike;
  readonly source: string;
}

export interface ReceiptWaitOptions {
  readonly client: PublicClient;
  readonly txHash: `0x${string}`;
  readonly timeoutMs: number;
  readonly pollMs?: number;
  readonly fallbackUrls?: readonly string[];
  readonly onFallback?: (source: string) => void;
  readonly makeFallbackClient?: (url: string) => PublicClient;
  readonly sleep?: (ms: number) => Promise<void>;
}

export function toReceiptLike(r: TransactionReceipt, source?: string): ReceiptLike {
  return {
    status: r.status === "success" ? "success" : "reverted",
    gasUsed: r.gasUsed,
    logs: r.logs.map((l) => ({ address: l.address, topics: [...l.topics], data: l.data })),
    blockNumber: r.blockNumber,
    contractAddress: r.contractAddress ?? null,
    ...(source !== undefined ? { source } : {}),
  };
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export async function waitForReceiptResilient(opts: ReceiptWaitOptions): Promise<ReceiptRead> {
  const timeoutMs = Math.max(1_000, Math.trunc(opts.timeoutMs));
  const pollMs = Math.max(250, Math.trunc(opts.pollMs ?? 3_000));
  const sleep =
    opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const factory = opts.makeFallbackClient ?? makeClient;

  const seen = new Set<string>();
  const fallbacks: Array<{ readonly url: string; readonly client: PublicClient }> = [];
  for (const url of opts.fallbackUrls ?? []) {
    const key = normalizeRpcUrl(url).toLowerCase();
    if (key.length === 0 || seen.has(key)) continue;
    seen.add(key);
    fallbacks.push({ url, client: factory(url) });
  }

  let lastError = "";
  let txSeen = false;
  let txBlock: bigint | null = null;
  let transportErrors = 0;
  const MAX_TRANSPORT_ERRORS = 2;

  const fallbackSweep = async (): Promise<ReceiptRead | null> => {
    for (const fb of fallbacks) {
      try {
        const r = await fb.client.getTransactionReceipt({ hash: opts.txHash });
        if (r) {
          const source = rpcHost(fb.url);
          opts.onFallback?.(source);
          return { receipt: toReceiptLike(r, source), source };
        }
      } catch (e) {
        lastError = errText(e);
      }
    }
    return null;
  };

  const started = Date.now();
  let nextFallbackAt = started + Math.min(20_000, Math.max(pollMs * 3, 5_000));

  while (Date.now() - started < timeoutMs) {
    try {
      const r = await opts.client.getTransactionReceipt({ hash: opts.txHash });
      if (r) return { receipt: toReceiptLike(r, "selected RPC"), source: "selected RPC" };
    } catch (e) {
      const msg = errText(e);
      lastError = msg;
      if (/not found|TransactionReceiptNotFoundError/i.test(msg)) {
        transportErrors = 0;
      } else {
        transportErrors += 1;
      }
      if (fallbacks.length === 0 && transportErrors >= MAX_TRANSPORT_ERRORS) {
        throw new Error(
          `receipt unobservable — selected RPC unreachable (${msg}). Broadcast may have succeeded; inspect explorer for ${opts.txHash} before retrying.`,
        );
      }
    }

    try {
      const t = await opts.client.getTransaction({ hash: opts.txHash });
      if (t) {
        txSeen = true;
        if (t.blockNumber !== null) txBlock = t.blockNumber;
      }
    } catch {
      /* not propagated yet */
    }

    if (fallbacks.length > 0 && Date.now() >= nextFallbackAt) {
      nextFallbackAt = Date.now() + 15_000;
      const got = await fallbackSweep();
      if (got !== null) return got;
    }

    await sleep(pollMs);
  }

  const got = await fallbackSweep();
  if (got !== null) return got;

  const state =
    txBlock !== null
      ? `the tx IS MINED at block ${txBlock.toString()}, but the receipt index never caught up`
      : txSeen
        ? "the tx was observed, but no receipt was returned"
        : "the tx was not observed by the selected RPC or the fallbacks";
  throw new Error(
    `receipt not observed within ${timeoutMs}ms — ${state}. Inspect ${opts.txHash} on explorer before retrying.${lastError.length > 0 ? ` Last RPC error: ${lastError}` : ""}`,
  );
}
