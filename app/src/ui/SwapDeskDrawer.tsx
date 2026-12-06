import { useCallback, useEffect, useMemo, useState } from "react";
import type { Address } from "viem";
import { encodeErc20Approve, loadActionAbi } from "@/core/chain/actions";
import { EXPLORER_TX, PULSEX_V2_ROUTER } from "@/core/chain/addresses";
import { makeResilientReadClient } from "@/core/chain/client";
import type { GateApi } from "@/core/chain/GateContext";
import { fmtAmt, fmtCompactWei, type PlayerSnapshot } from "@/core/chain/identity";
import {
  DEFAULT_SWAP_SLIPPAGE_BPS,
  NATIVE_PLS_ID,
  buildSwapTokenCatalog,
  computeSwapDeadline,
  encodePulseXSwap,
  loadPulseXQuote,
  parseAmountToDecimals,
  type PulseXQuoteResult,
} from "@/core/chain/swap";
import type { TerritoryLiveState } from "@/core/chain/territoryState";
import type { GateOutcome } from "@/core/chain/txGate";
import {
  computeYueTradeLegs,
  encodeYueHong,
  encodeYueHung,
  loadYueExchangeDesk,
  pickBestYueDesk,
  type YueExchangeDeskState,
  type YueTradeKind,
} from "@/core/chain/yueDesk";
import type { WalletApi } from "@/core/wallet/WalletContext";
import { shortWallet } from "@/net/proto";
import { formatDecimalGroup, type PlayerRegistryEntry, type TerritoryRecord } from "@/world/registry";

type SwapDeskTab = "pulsex" | "yue";

interface SwapDeskDrawerProps {
  readonly initialTab?: SwapDeskTab;
  readonly territory: TerritoryRecord | null;
  readonly liveState: TerritoryLiveState;
  readonly knownPlayers: readonly PlayerRegistryEntry[];
  readonly rpcUrl: string;
  readonly wallet: WalletApi;
  readonly gate: GateApi;
  readonly snapshot: PlayerSnapshot | null;
  readonly onOpenWallet: () => void;
  readonly onRefreshAll: () => void;
  readonly onClose: () => void;
}

const SLIPPAGE_PRESETS = [
  { bps: 50, label: "0.5%" },
  { bps: 100, label: "1.0%" },
  { bps: 200, label: "2.0%" },
  { bps: 500, label: "5.0%" },
] as const;

interface DeskStatus {
  readonly tone: "info" | "ok" | "warn";
  readonly text: string;
  readonly txHash?: string;
}

function formatOutcome(out: GateOutcome | { readonly status: "no-signer" }, label: string): DeskStatus {
  if (out.status === "no-signer") {
    return { tone: "warn", text: "No active signer — connect Mode A or unlock Mode B vault." };
  }
  if (out.status === "denied") {
    return { tone: "warn", text: `${label} denied by policy: ${out.reasons.join("; ")}` };
  }
  if (out.status === "sim-failed") {
    const e = out.envelope.sim?.error;
    return {
      tone: "warn",
      text: `${label} DRYRUN reverted: ${e?.decoded ?? e?.message ?? "reverted"}${e?.hint ? ` (${e.hint})` : ""}`,
    };
  }
  if (out.status === "aborted") {
    return { tone: "info", text: `${label} cancelled: ${out.reason}` };
  }
  return {
    tone: out.receipt?.status === "reverted" ? "warn" : "ok",
    text: out.receipt
      ? `${label} ${out.receipt.status} · block ${out.receipt.blockNumber?.toString() ?? "—"}`
      : `${label} sent (${out.receiptError ?? "confirming…"})`,
    txHash: out.txHash,
  };
}

/**
 * Swap Hall — Pixel Atelier PulseX V2 & YUE Hong/Hung Exchange Desk (`[E]` at Swap Hall).
 *
 * Every approve, PulseX swap, and YUE Hong/Hung write flows strictly through
 * `txGate` (`AGENTS.md` §3.13) with honest Truth Contract states (`…` / `0` / `—`).
 */
export function SwapDeskDrawer({
  initialTab = "pulsex",
  territory,
  liveState,
  knownPlayers,
  rpcUrl,
  wallet,
  gate,
  snapshot,
  onOpenWallet,
  onRefreshAll,
  onClose,
}: SwapDeskDrawerProps) {
  const client = useMemo(() => makeResilientReadClient(rpcUrl), [rpcUrl]);
  const [tab, setTab] = useState<SwapDeskTab>(initialTab);

  // --- PulseX V2 Swap state ---
  const tokenCatalog = useMemo(
    () =>
      buildSwapTokenCatalog(
        territory
          ? {
              address: territory.address,
              name: territory.name,
              symbol: territory.symbol,
              asset: liveState.door?.asset ?? territory.asset ?? null,
              assetSymbol: liveState.door?.assetSymbol ?? null,
              assetDecimals: liveState.door?.assetDecimals ?? 18,
            }
          : null,
      ),
    [territory, liveState.door?.asset, liveState.door?.assetSymbol, liveState.door?.assetDecimals],
  );

  const [fromId, setFromId] = useState<string>(NATIVE_PLS_ID);
  const [toId, setToId] = useState<string>(tokenCatalog[1]?.id ?? NATIVE_PLS_ID);
  const [amountText, setAmountText] = useState<string>("100");
  const [slippageBps, setSlippageBps] = useState<number>(DEFAULT_SWAP_SLIPPAGE_BPS);
  const [fotMode, setFotMode] = useState<boolean>(false);
  const [quoteLoading, setQuoteLoading] = useState<boolean>(false);
  const [quote, setQuote] = useState<PulseXQuoteResult | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [swapBusy, setSwapBusy] = useState<boolean>(false);
  const [swapStatus, setSwapStatus] = useState<DeskStatus | null>(null);

  const tokenIn = useMemo(
    () => tokenCatalog.find((t) => t.id === fromId) ?? tokenCatalog[0]!,
    [tokenCatalog, fromId],
  );
  const tokenOut = useMemo(
    () => tokenCatalog.find((t) => t.id === toId) ?? tokenCatalog[1] ?? tokenCatalog[0]!,
    [tokenCatalog, toId],
  );

  const parsedInWei = useMemo(
    () => parseAmountToDecimals(amountText, tokenIn.decimals),
    [amountText, tokenIn.decimals],
  );

  const fetchQuote = useCallback(async () => {
    if (parsedInWei === null || parsedInWei <= 0n || tokenIn.id === tokenOut.id) {
      setQuote(null);
      setQuoteError(
        tokenIn.id === tokenOut.id ? "Choose two different tokens." : "Enter a positive amount.",
      );
      return;
    }
    setQuoteLoading(true);
    setQuoteError(null);
    try {
      const q = await loadPulseXQuote({
        client,
        tokenIn,
        tokenOut,
        amountInWei: parsedInWei,
        slippageBps,
        account: wallet.account,
      });
      setQuote(q);
    } catch (err) {
      setQuote(null);
      setQuoteError(err instanceof Error ? err.message : String(err));
    } finally {
      setQuoteLoading(false);
    }
  }, [client, tokenIn, tokenOut, parsedInWei, slippageBps, wallet.account]);

  useEffect(() => {
    if (tab !== "pulsex") return;
    const t = window.setTimeout(() => {
      void fetchQuote();
    }, 240);
    return () => window.clearTimeout(t);
  }, [tab, fetchQuote]);

  const handleFlipTokens = () => {
    setFromId(tokenOut.id);
    setToId(tokenIn.id);
    setSwapStatus(null);
  };

  const runPulseXApprove = async (sendNow: boolean) => {
    if (!wallet.account || !quote || tokenIn.isNativePls) return;
    setSwapBusy(true);
    setSwapStatus(null);
    try {
      const abi = await loadActionAbi("IERC20.json");
      const req = {
        to: tokenIn.address,
        data: encodeErc20Approve(PULSEX_V2_ROUTER, quote.amountInWei),
        account: wallet.account,
        ...(abi ? { abi } : {}),
        meta: {
          source: "manual" as const,
          label: `${sendNow ? "Approve" : "DRYRUN Approve"} ${tokenIn.symbol} for PulseX V2`,
        },
      };
      if (!sendNow) {
        const env = await gate.dryRun(req);
        setSwapStatus(
          env.sim?.ok
            ? { tone: "ok", text: `Approve DRYRUN PASS · gas ~${env.sim.gas?.toLocaleString() ?? "—"}` }
            : {
                tone: "warn",
                text: `Approve DRYRUN REVERT: ${env.sim?.error?.decoded ?? env.sim?.error?.message ?? "reverted"}`,
              },
        );
      } else {
        const out = await gate.send(req);
        setSwapStatus(formatOutcome(out, `Approve ${tokenIn.symbol}`));
        if (out.status === "sent") void fetchQuote();
      }
    } finally {
      setSwapBusy(false);
    }
  };

  const runPulseXSwap = async (sendNow: boolean) => {
    if (!wallet.account) {
      onOpenWallet();
      return;
    }
    if (!quote) {
      setSwapStatus({ tone: "warn", text: "Wait for a verified live PulseX V2 quote first." });
      return;
    }
    setSwapBusy(true);
    setSwapStatus(null);
    try {
      const deadline = computeSwapDeadline();
      const built = encodePulseXSwap({
        kind: quote.kind,
        amountInWei: quote.amountInWei,
        amountOutMinWei: quote.minAmountOutWei,
        path: quote.path,
        recipient: wallet.account,
        deadline,
        feeOnTransfer: fotMode,
      });
      const req = {
        to: built.to,
        data: built.data,
        value: built.value,
        account: wallet.account,
        meta: {
          source: "manual" as const,
          label: `${sendNow ? "Swap" : "DRYRUN Swap"} ${tokenIn.symbol} → ${tokenOut.symbol} (PulseX V2)`,
        },
      };
      if (!sendNow) {
        const env = await gate.dryRun(req);
        setSwapStatus(
          env.sim?.ok
            ? {
                tone: "ok",
                text: `Swap DRYRUN PASS · gas ~${env.sim.gas?.toLocaleString() ?? "—"} · min out ${fmtAmt(quote.minAmountOutWei, tokenOut.decimals, 5)} ${tokenOut.symbol}`,
              }
            : {
                tone: "warn",
                text: `Swap DRYRUN REVERT: ${env.sim?.error?.decoded ?? env.sim?.error?.message ?? "reverted"}`,
              },
        );
      } else {
        const out = await gate.send(req);
        setSwapStatus(formatOutcome(out, `Swap ${tokenIn.symbol} → ${tokenOut.symbol}`));
        if (out.status === "sent") {
          void fetchQuote();
          onRefreshAll();
        }
      }
    } finally {
      setSwapBusy(false);
    }
  };

  // --- YUE Hong / Hung Exchange state ---
  const [yueKind, setYueKind] = useState<YueTradeKind>("hong");
  const [yueAmtText, setYueAmtText] = useState<string>("1");
  const [yueLoading, setYueLoading] = useState<boolean>(false);
  const [yueDesk, setYueDesk] = useState<YueExchangeDeskState | null>(null);
  const [yueError, setYueError] = useState<string | null>(null);
  const [selectedYueAddr, setSelectedYueAddr] = useState<string>("");
  const [yueBusy, setYueBusy] = useState<boolean>(false);
  const [yueStatus, setYueStatus] = useState<DeskStatus | null>(null);

  const qingAddr = (territory?.address ?? liveState.qing) as Address;

  const fetchYueDesk = useCallback(async () => {
    setYueLoading(true);
    setYueError(null);
    try {
      const res = await loadYueExchangeDesk({
        client,
        qing: qingAddr,
        knownPlayers,
        account: wallet.account,
        ownYue: snapshot?.yue ?? null,
      });
      setYueDesk(res);
    } catch (err) {
      setYueDesk(null);
      setYueError(err instanceof Error ? err.message : String(err));
    } finally {
      setYueLoading(false);
    }
  }, [client, qingAddr, knownPlayers, wallet.account, snapshot?.yue]);

  useEffect(() => {
    if (tab !== "yue") return;
    void fetchYueDesk();
  }, [tab, fetchYueDesk]);

  const parsedYueQingWei = useMemo(() => parseAmountToDecimals(yueAmtText, 18), [yueAmtText]);

  const yueLegs = useMemo(() => {
    if (!yueDesk || !yueDesk.rate || yueDesk.rate <= 0n || !parsedYueQingWei || parsedYueQingWei <= 0n) {
      return null;
    }
    return computeYueTradeLegs(yueKind, yueDesk.qing, yueDesk.asset, parsedYueQingWei, yueDesk.rate);
  }, [yueDesk, yueKind, parsedYueQingWei]);

  const activeYueStock = useMemo(() => {
    if (!yueDesk || yueDesk.desks.length === 0) return null;
    if (selectedYueAddr !== "") {
      const picked = yueDesk.desks.find(
        (d) => d.yue.toLowerCase() === selectedYueAddr.toLowerCase(),
      );
      if (picked) return picked;
    }
    if (yueLegs) {
      const best = pickBestYueDesk(yueDesk.desks, yueKind, yueLegs.getAmount);
      if (best) return best;
    }
    return yueDesk.desks[0] ?? null;
  }, [yueDesk, selectedYueAddr, yueLegs, yueKind]);

  const yueNeedsApprove = useMemo(() => {
    if (!activeYueStock || !yueLegs || !wallet.account) return false;
    const allow =
      yueKind === "hong" ? activeYueStock.myAssetAllowance : activeYueStock.myQingAllowance;
    return allow !== null && allow < yueLegs.payAmount;
  }, [activeYueStock, yueLegs, yueKind, wallet.account]);

  const runYueApprove = async (sendNow: boolean) => {
    if (!wallet.account || !yueDesk || !activeYueStock || !yueLegs) return;
    setYueBusy(true);
    setYueStatus(null);
    try {
      const abi = await loadActionAbi("IERC20.json");
      const sym = yueKind === "hong" ? yueDesk.assetSymbol : yueDesk.qingSymbol;
      const req = {
        to: yueLegs.payToken,
        data: encodeErc20Approve(activeYueStock.yue, yueLegs.payAmount),
        account: wallet.account,
        ...(abi ? { abi } : {}),
        meta: {
          source: "manual" as const,
          label: `${sendNow ? "Approve" : "DRYRUN Approve"} ${sym} for YUE ${shortWallet(activeYueStock.yue)}`,
        },
      };
      if (!sendNow) {
        const env = await gate.dryRun(req);
        setYueStatus(
          env.sim?.ok
            ? { tone: "ok", text: `YUE Approve DRYRUN PASS · gas ~${env.sim.gas?.toLocaleString() ?? "—"}` }
            : {
                tone: "warn",
                text: `Approve DRYRUN REVERT: ${env.sim?.error?.decoded ?? env.sim?.error?.message ?? "reverted"}`,
              },
        );
      } else {
        const out = await gate.send(req);
        setYueStatus(formatOutcome(out, `Approve ${sym} for YUE`));
        if (out.status === "sent") void fetchYueDesk();
      }
    } finally {
      setYueBusy(false);
    }
  };

  const runYueTrade = async (sendNow: boolean) => {
    if (!wallet.account) {
      onOpenWallet();
      return;
    }
    if (!yueDesk || !activeYueStock || !yueLegs || !parsedYueQingWei) return;
    setYueBusy(true);
    setYueStatus(null);
    try {
      const abi = await loadActionAbi("YUE.json");
      const data =
        yueKind === "hong"
          ? encodeYueHong(yueDesk.asset, yueDesk.qing, parsedYueQingWei)
          : encodeYueHung(yueDesk.qing, yueDesk.asset, parsedYueQingWei);
      const opLabel = yueKind === "hong" ? "YUE.Hong (Buy QING)" : "YUE.Hung (Sell QING)";
      const req = {
        to: activeYueStock.yue,
        data,
        account: wallet.account,
        ...(abi ? { abi } : {}),
        meta: {
          source: "manual" as const,
          label: `${sendNow ? "Execute" : "DRYRUN"} ${opLabel} · ${yueDesk.qingSymbol}`,
        },
      };
      if (!sendNow) {
        const env = await gate.dryRun(req);
        setYueStatus(
          env.sim?.ok
            ? { tone: "ok", text: `${opLabel} DRYRUN PASS · gas ~${env.sim.gas?.toLocaleString() ?? "—"}` }
            : {
                tone: "warn",
                text: `${opLabel} DRYRUN REVERT: ${env.sim?.error?.decoded ?? env.sim?.error?.message ?? "reverted"}${env.sim?.error?.hint ? ` (${env.sim.error.hint})` : ""}`,
              },
        );
      } else {
        const out = await gate.send(req);
        setYueStatus(formatOutcome(out, opLabel));
        if (out.status === "sent") {
          void fetchYueDesk();
          onRefreshAll();
        }
      }
    } finally {
      setYueBusy(false);
    }
  };

  return (
    <aside className="atelier-popover swap-desk-drawer" aria-label="Swap Hall Trading Desk">
      <header className="popover-head">
        <div>
          <span className="interact-badge mono">
            SWAP HALL · {territory?.name.toUpperCase() ?? "PULSECHAIN"}
          </span>
          <h2 className="popover-title">PulseX V2 &amp; YUE Exchange</h2>
        </div>
        <button type="button" className="icon-close" onClick={onClose} aria-label="Close Swap Desk">
          ×
        </button>
      </header>

      <div className="desk-tablist" role="tablist" aria-label="Swap Hall exchange venues">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "pulsex"}
          className={tab === "pulsex" ? "desk-tab is-active" : "desk-tab"}
          onClick={() => setTab("pulsex")}
        >
          PulseX V2 Swap
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "yue"}
          className={tab === "yue" ? "desk-tab is-active" : "desk-tab"}
          onClick={() => setTab("yue")}
        >
          YUE Hong / Hung
        </button>
      </div>

      {/* TAB 1: PULSEX V2 SWAP */}
      {tab === "pulsex" && (
        <div role="tabpanel" className="desk-tab-panel">
          <div className="swap-leg-box">
            <div className="swap-leg-head">
              <label htmlFor="swap-from-token" className="micro-label">
                Pay
              </label>
              <span className="mono swap-bal-hint">
                Bal:{" "}
                {!wallet.account
                  ? "—"
                  : quote?.walletInBalance !== null && quote?.walletInBalance !== undefined
                    ? `${fmtCompactWei(quote.walletInBalance, tokenIn.decimals)} ${tokenIn.symbol}`
                    : quoteLoading
                      ? "…"
                      : "—"}
              </span>
            </div>
            <div className="swap-input-row">
              <select
                id="swap-from-token"
                className="explorer-sort-select swap-token-select"
                value={tokenIn.id}
                onChange={(e) => {
                  const next = e.target.value;
                  if (next === tokenOut.id) setToId(tokenIn.id);
                  setFromId(next);
                  setSwapStatus(null);
                }}
              >
                {tokenCatalog.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.symbol} — {t.label}
                  </option>
                ))}
              </select>
              <input
                type="text"
                inputMode="decimal"
                className="atelier-input mono swap-amt-input"
                value={amountText}
                onChange={(e) => setAmountText(e.target.value)}
                placeholder="0.0"
                aria-label="Swap pay amount"
              />
            </div>
          </div>

          <div className="swap-flip-row">
            <button
              type="button"
              className="mini-pill-btn mono"
              onClick={handleFlipTokens}
              title="Flip pay and receive tokens"
            >
              ⇅ Flip
            </button>
            <div className="slippage-pills" role="group" aria-label="Slippage tolerance">
              {SLIPPAGE_PRESETS.map((p) => (
                <button
                  key={p.bps}
                  type="button"
                  aria-pressed={slippageBps === p.bps}
                  className={
                    slippageBps === p.bps ? "mini-pill-btn is-primary mono" : "mini-pill-btn mono"
                  }
                  onClick={() => setSlippageBps(p.bps)}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="swap-leg-box">
            <div className="swap-leg-head">
              <label htmlFor="swap-to-token" className="micro-label">
                Receive (Estimated)
              </label>
              <span className="mono swap-bal-hint">
                Bal:{" "}
                {!wallet.account
                  ? "—"
                  : quote?.walletOutBalance !== null && quote?.walletOutBalance !== undefined
                    ? `${fmtCompactWei(quote.walletOutBalance, tokenOut.decimals)} ${tokenOut.symbol}`
                    : quoteLoading
                      ? "…"
                      : "—"}
              </span>
            </div>
            <div className="swap-input-row">
              <select
                id="swap-to-token"
                className="explorer-sort-select swap-token-select"
                value={tokenOut.id}
                onChange={(e) => {
                  const next = e.target.value;
                  if (next === tokenIn.id) setFromId(tokenOut.id);
                  setToId(next);
                  setSwapStatus(null);
                }}
              >
                {tokenCatalog.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.symbol} — {t.label}
                  </option>
                ))}
              </select>
              <output className="swap-out-readout mono" aria-live="polite">
                {quoteLoading
                  ? "…"
                  : quote
                    ? fmtAmt(quote.amountOutWei, tokenOut.decimals, 6)
                    : "—"}
              </output>
            </div>
          </div>

          {quoteError && (
            <p className="diag-note is-warn" role="status">
              — {quoteError}
            </p>
          )}

          {quote && (
            <dl className="kv-list mono compact-kv">
              <dt>Route</dt>
              <dd>{quote.routeLabel}</dd>
              <dt>Min Received ({(quote.slippageBps / 100).toFixed(1)}%)</dt>
              <dd>
                {fmtAmt(quote.minAmountOutWei, tokenOut.decimals, 6)} {tokenOut.symbol}
              </dd>
              <dt>Price Impact</dt>
              <dd
                className={
                  quote.priceImpactBps !== null && quote.priceImpactBps >= 500
                    ? "impact-warn"
                    : undefined
                }
              >
                {quote.priceImpactBps === null
                  ? "—"
                  : `${(quote.priceImpactBps / 100).toFixed(2)}%${quote.priceImpactBps >= 500 ? " ⚠ thin pool" : ""}`}
              </dd>
              <dt>Quote Block</dt>
              <dd>
                {quote.blockNumber !== null ? formatDecimalGroup(quote.blockNumber) : "—"}{" "}
                <button
                  type="button"
                  className="mini-pill-btn"
                  disabled={quoteLoading}
                  onClick={() => void fetchQuote()}
                >
                  ↻
                </button>
              </dd>
            </dl>
          )}

          <label className="tx-extra-ack">
            <input
              type="checkbox"
              checked={fotMode}
              onChange={(e) => setFotMode(e.target.checked)}
            />
            <span>Fee-on-transfer variant (use if a token reverts with PulseX: K)</span>
          </label>

          {swapStatus && (
            <div className={`desk-feedback is-${swapStatus.tone}`} role="status" aria-live="polite">
              <div className="desk-feedback-head mono">
                <span>{swapStatus.text}</span>
                {swapStatus.txHash && (
                  <a
                    href={`${EXPLORER_TX}${swapStatus.txHash}`}
                    target="_blank"
                    rel="noreferrer"
                    className="tx-link"
                  >
                    Scan ↗
                  </a>
                )}
              </div>
            </div>
          )}

          <div className="desk-action-row">
            {!wallet.account ? (
              <button type="button" className="action-btn" onClick={onOpenWallet}>
                Connect / Unlock Wallet
              </button>
            ) : quote?.needsApprove ? (
              <>
                <button
                  type="button"
                  className="action-btn is-muted"
                  disabled={swapBusy}
                  onClick={() => void runPulseXApprove(false)}
                >
                  DRYRUN Approve
                </button>
                <button
                  type="button"
                  className="action-btn"
                  disabled={swapBusy}
                  onClick={() => void runPulseXApprove(true)}
                >
                  {swapBusy ? "Approving…" : `Approve ${tokenIn.symbol} (txGate)`}
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="action-btn is-muted"
                  disabled={swapBusy || !quote}
                  onClick={() => void runPulseXSwap(false)}
                >
                  {swapBusy ? "Simulating…" : "DRYRUN Swap"}
                </button>
                <button
                  type="button"
                  className="action-btn"
                  disabled={swapBusy || !quote}
                  onClick={() => void runPulseXSwap(true)}
                >
                  {swapBusy ? "Swapping…" : "Swap via txGate"}
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: YUE HONG / HUNG EXCHANGE */}
      {tab === "yue" && (
        <div role="tabpanel" className="desk-tab-panel">
          <div className="diag-row-head">
            <span className="micro-label">
              Fixed-Rate QING ↔ Asset Vault Desk (CHAN.Yan Verified)
            </span>
            <button
              type="button"
              className="mini-pill-btn"
              disabled={yueLoading}
              onClick={() => void fetchYueDesk()}
            >
              {yueLoading ? "…" : "↻ Refresh"}
            </button>
          </div>

          {yueError && (
            <p className="diag-note is-warn" role="status">
              — {yueError}
            </p>
          )}

          <dl className="kv-list mono compact-kv">
            <dt>Pair</dt>
            <dd>
              {yueLoading && !yueDesk
                ? "…"
                : yueDesk
                  ? `${yueDesk.qingSymbol} ↔ ${yueDesk.assetSymbol}`
                  : "—"}
            </dd>
            <dt>IsValidAsset</dt>
            <dd>
              {yueLoading && !yueDesk
                ? "…"
                : yueDesk?.pairValid === true
                  ? "VALID ✓"
                  : yueDesk?.pairValid === false
                    ? "INVALID PAIR"
                    : "—"}
            </dd>
            <dt>GetAssetRate</dt>
            <dd>
              {yueLoading && !yueDesk
                ? "…"
                : yueDesk?.rate !== null && yueDesk?.rate !== undefined
                  ? yueDesk.rate > 0n
                    ? `${fmtAmt(yueDesk.rate, 18, 6)} ${yueDesk.assetSymbol} / ${yueDesk.qingSymbol}`
                    : "0 (No market rate set on this QING)"
                  : "—"}
            </dd>
            {wallet.account && yueDesk && (
              <>
                <dt>Your Balances</dt>
                <dd>
                  {yueDesk.myQingBalance !== null
                    ? fmtCompactWei(yueDesk.myQingBalance)
                    : "—"}{" "}
                  {yueDesk.qingSymbol} ·{" "}
                  {yueDesk.myAssetBalance !== null
                    ? fmtCompactWei(yueDesk.myAssetBalance, yueDesk.assetDecimals)
                    : "—"}{" "}
                  {yueDesk.assetSymbol}
                </dd>
              </>
            )}
          </dl>

          <div className="yue-dir-row" role="group" aria-label="YUE exchange direction">
            <button
              type="button"
              aria-pressed={yueKind === "hong"}
              className={yueKind === "hong" ? "explorer-chip is-active" : "explorer-chip"}
              onClick={() => {
                setYueKind("hong");
                setYueStatus(null);
              }}
            >
              Hong · Buy {yueDesk?.qingSymbol ?? "QING"}
            </button>
            <button
              type="button"
              aria-pressed={yueKind === "hung"}
              className={yueKind === "hung" ? "explorer-chip is-active" : "explorer-chip"}
              onClick={() => {
                setYueKind("hung");
                setYueStatus(null);
              }}
            >
              Hung · Sell {yueDesk?.qingSymbol ?? "QING"}
            </button>
          </div>

          <div className="swap-input-row">
            <label htmlFor="yue-amount-input" className="micro-label">
              {yueDesk?.qingSymbol ?? "QING"} Amount
            </label>
            <input
              id="yue-amount-input"
              type="text"
              inputMode="decimal"
              className="atelier-input mono swap-amt-input"
              value={yueAmtText}
              onChange={(e) => setYueAmtText(e.target.value)}
              placeholder="1.0"
            />
          </div>

          {yueDesk && yueDesk.desks.length > 0 && (
            <label className="policy-field">
              <span>Counterparty YUE Vault (CHAN-verified stock)</span>
              <select
                className="explorer-sort-select"
                value={activeYueStock?.yue ?? ""}
                onChange={(e) => setSelectedYueAddr(e.target.value)}
              >
                {yueDesk.desks.map((d) => (
                  <option key={d.yue} value={d.yue}>
                    {d.isOwn ? "★ Your YUE " : ""}
                    {shortWallet(d.yue)} · Stock{" "}
                    {d.stockQing !== null ? fmtCompactWei(d.stockQing) : "—"} {yueDesk.qingSymbol} /{" "}
                    {d.stockAsset !== null
                      ? fmtCompactWei(d.stockAsset, yueDesk.assetDecimals)
                      : "—"}{" "}
                    {yueDesk.assetSymbol}
                  </option>
                ))}
              </select>
            </label>
          )}

          {yueLegs && yueDesk && (
            <div className="desk-preview-box mono">
              <span className="micro-label">
                {yueKind === "hong" ? "YUE.Hong(asset, qing, amount)" : "YUE.Hung(qing, asset, amount)"}
              </span>
              <div>
                Pay{" "}
                <strong>
                  {fmtAmt(yueLegs.payAmount, yueKind === "hong" ? yueDesk.assetDecimals : 18, 6)}{" "}
                  {yueKind === "hong" ? yueDesk.assetSymbol : yueDesk.qingSymbol}
                </strong>{" "}
                → Receive{" "}
                <strong>
                  {fmtAmt(yueLegs.getAmount, yueKind === "hong" ? 18 : yueDesk.assetDecimals, 6)}{" "}
                  {yueKind === "hong" ? yueDesk.qingSymbol : yueDesk.assetSymbol}
                </strong>
              </div>
            </div>
          )}

          {yueDesk && (yueDesk.rate === null || yueDesk.rate === 0n) && (
            <p className="wallet-auth-copy">
              This territory has no active market rate set for {yueDesk.assetSymbol} (
              <code>GetAssetRate = 0</code> → Hong/Hung reverts <code>ExchangeRateNotFound</code>).
            </p>
          )}

          {yueStatus && (
            <div className={`desk-feedback is-${yueStatus.tone}`} role="status" aria-live="polite">
              <div className="desk-feedback-head mono">
                <span>{yueStatus.text}</span>
                {yueStatus.txHash && (
                  <a
                    href={`${EXPLORER_TX}${yueStatus.txHash}`}
                    target="_blank"
                    rel="noreferrer"
                    className="tx-link"
                  >
                    Scan ↗
                  </a>
                )}
              </div>
            </div>
          )}

          <div className="desk-action-row">
            {!wallet.account ? (
              <button type="button" className="action-btn" onClick={onOpenWallet}>
                Connect / Unlock Wallet
              </button>
            ) : yueNeedsApprove ? (
              <>
                <button
                  type="button"
                  className="action-btn is-muted"
                  disabled={yueBusy || !yueLegs || !activeYueStock}
                  onClick={() => void runYueApprove(false)}
                >
                  DRYRUN Approve
                </button>
                <button
                  type="button"
                  className="action-btn"
                  disabled={yueBusy || !yueLegs || !activeYueStock}
                  onClick={() => void runYueApprove(true)}
                >
                  {yueBusy ? "Approving…" : "Approve YUE (txGate)"}
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="action-btn is-muted"
                  disabled={yueBusy || !yueLegs || !activeYueStock}
                  onClick={() => void runYueTrade(false)}
                >
                  {yueBusy ? "Simulating…" : `DRYRUN ${yueKind === "hong" ? "Hong" : "Hung"}`}
                </button>
                <button
                  type="button"
                  className="action-btn"
                  disabled={yueBusy || !yueLegs || !activeYueStock}
                  onClick={() => void runYueTrade(true)}
                >
                  {yueBusy
                    ? "Sending…"
                    : `${yueKind === "hong" ? "Execute Hong" : "Execute Hung"} (txGate)`}
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </aside>
  );
}
