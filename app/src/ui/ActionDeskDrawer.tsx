import { useCallback, useEffect, useMemo, useState } from "react";
import type { Address } from "viem";
import {
  AFFECTION_OP_NOTE,
  BAR_SEED_MAX,
  SUNNY_BAR_DRINKS,
  buildSunnyDrinkCall,
  decodeBeatReturn,
  decodeSuReturn,
  encodeBeat,
  encodeSu,
  loadActionAbi,
  readBeatReadiness,
  type BeatReadinessResult,
  type DecodedBeatReturn,
  type DecodedSuReturn,
  type SunnyBarDrinkItem,
} from "@/core/chain/actions";
import { EXPLORER_TX, addr } from "@/core/chain/addresses";
import { makeResilientReadClient } from "@/core/chain/client";
import type { GateApi } from "@/core/chain/GateContext";
import { fmtCompactWei, triTotal, type PlayerSnapshotState } from "@/core/chain/identity";
import type { TerritoryLiveState } from "@/core/chain/territoryState";
import type { GateEnvelope, GateOutcome } from "@/core/chain/txGate";
import type { WalletApi } from "@/core/wallet/WalletContext";
import { formatDecimalGroup, type TerritoryRecord } from "@/world/registry";

export type ActionDeskMode =
  | { readonly kind: "su"; readonly pylonSide: "rod" | "cone"; readonly pylonTitle: string }
  | { readonly kind: "beat" }
  | { readonly kind: "sunny_bar"; readonly qingAddress: Address };

interface ActionDeskDrawerProps {
  readonly mode: ActionDeskMode;
  readonly territory: TerritoryRecord | null;
  readonly liveState: TerritoryLiveState;
  readonly rpcUrl: string;
  readonly wallet: WalletApi;
  readonly gate: GateApi;
  readonly identityState: PlayerSnapshotState;
  readonly onOpenWallet: () => void;
  readonly onOpenOnboarding: () => void;
  readonly onOpenSwapDesk?: () => void;
  readonly onSuConfirmed: (side: "rod" | "cone" | "both") => void;
  readonly onBeatConfirmed: () => void;
  readonly onSunnySay: (text: string, seconds?: number) => void;
  readonly onRefreshAll: () => void;
  readonly onClose: () => void;
}

interface ActionFeedback {
  readonly tone: "info" | "ok" | "warn";
  readonly headline: string;
  readonly lines: readonly string[];
  readonly txHash?: string;
}

function summarizeGateOutcome(
  out: GateOutcome | { readonly status: "no-signer" },
  verb: string,
): ActionFeedback {
  if (out.status === "no-signer") {
    return {
      tone: "warn",
      headline: "No active signer",
      lines: ["Connect a browser wallet (Mode A) or unlock your local vault (Mode B) on PulseChain 369."],
    };
  }
  if (out.status === "denied") {
    return {
      tone: "warn",
      headline: `${verb} denied by TxGate policy`,
      lines: out.reasons,
    };
  }
  if (out.status === "sim-failed") {
    const err = out.envelope.sim?.error;
    return {
      tone: "warn",
      headline: `${verb} blocked: DRYRUN reverted`,
      lines: [
        err?.decoded ?? err?.message ?? "Contract reverted during pre-flight simulation.",
        ...(err?.hint ? [err.hint] : []),
      ],
    };
  }
  if (out.status === "aborted") {
    return {
      tone: "info",
      headline: `${verb} cancelled`,
      lines: [out.reason],
    };
  }
  if (out.receipt && out.receipt.status === "reverted") {
    return {
      tone: "warn",
      headline: `${verb} reverted on-chain (block ${out.receipt.blockNumber?.toString() ?? "—"})`,
      lines: [`Gas used: ${out.receipt.gasUsed.toLocaleString()}`],
      txHash: out.txHash,
    };
  }
  return {
    tone: "ok",
    headline: out.receipt
      ? `${verb} confirmed · block ${out.receipt.blockNumber?.toString() ?? "—"}`
      : `${verb} broadcast (${out.receiptError ?? "confirming…"})`,
    lines: out.receipt
      ? [`Receipt status 1 · gas used ${out.receipt.gasUsed.toLocaleString()}`]
      : ["Submitted to PulseChain — watch Tx Journal [G] for receipt."],
    txHash: out.txHash,
  };
}

/**
 * Diegetic On-Chain Action Desk Drawer (Phase 3, Sprint 7):
 *  - Rod / Cone Pylons → live `CHEON.Su(qing)` with Ω Hypobar preview, DRYRUN & Cast Su (`txGate`)
 *  - Heart Orrery → live simulated `RING.Eta()` 4-slot readiness, 4-seed status, DRYRUN & Pulse Beat (`txGate`)
 *  - Sunny's Pub Bar → interactive AFFECTION on Tap drink menu, seed/phi controls, DRYRUN & Pour (`txGate`)
 */
export function ActionDeskDrawer({
  mode,
  territory,
  liveState,
  rpcUrl,
  wallet,
  gate,
  identityState,
  onOpenWallet,
  onOpenOnboarding,
  onOpenSwapDesk,
  onSuConfirmed,
  onBeatConfirmed,
  onSunnySay,
  onRefreshAll,
  onClose,
}: ActionDeskDrawerProps) {
  const client = useMemo(() => makeResilientReadClient(rpcUrl), [rpcUrl]);
  const snap = identityState.snapshot;
  const account = wallet.account;

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<ActionFeedback | null>(null);
  const [suDecoded, setSuDecoded] = useState<DecodedSuReturn | null>(null);
  const [beatDecoded, setBeatDecoded] = useState<DecodedBeatReturn | null>(null);

  // Beat `RING.Eta()` live readiness state
  const [etaLoading, setEtaLoading] = useState(false);
  const [etaResult, setEtaResult] = useState<BeatReadinessResult | null>(null);

  // Sunny's Pub Bar state
  const [selectedDrink, setSelectedDrink] = useState<SunnyBarDrinkItem>(SUNNY_BAR_DRINKS[0]!);
  const [barSeed, setBarSeed] = useState<number>(() => Math.floor(1 + Math.random() * 999_999));
  const [barPhi, setBarPhi] = useState<boolean>(false);

  const probeEta = useCallback(async () => {
    setEtaLoading(true);
    try {
      const res = await readBeatReadiness(client, account);
      setEtaResult(res);
    } finally {
      setEtaLoading(false);
    }
  }, [client, account]);

  useEffect(() => {
    setFeedback(null);
    setSuDecoded(null);
    setBeatDecoded(null);
    if (mode.kind === "beat") {
      void probeEta();
    }
  }, [mode.kind, territory?.address, account, probeEta]);

  const myLiveBar = useMemo(() => {
    if (!account || liveState.status !== "ok") return null;
    const me = account.toLowerCase();
    return liveState.board.find((r) => r.wallet.toLowerCase() === me) ?? null;
  }, [account, liveState]);

  // --- 1. ROD / CONE PYLON: CHEON.Su(qing) -----------------------------------
  if (mode.kind === "su") {
    const qing = (territory?.address ?? liveState.qing) as Address;
    const tName = territory?.name ?? qing;
    const isLive = liveState.status === "ok" && liveState.qing === qing.toLowerCase();
    const omegaText =
      liveState.status === "loading"
        ? "…"
        : isLive && liveState.omega !== null
          ? formatDecimalGroup(liveState.omega)
          : "—";
    const missingOnboarding = account !== null && snap !== null && (!snap.lau || !snap.yue);

    const runSu = async (sendNow: boolean) => {
      if (!account) {
        onOpenWallet();
        return;
      }
      setBusy(true);
      setFeedback(null);
      try {
        const abi = await loadActionAbi("CHEON.json");
        const req = {
          to: addr("CHEON"),
          data: encodeSu(qing),
          account,
          ...(abi ? { abi } : {}),
          meta: {
            source: "manual" as const,
            label: `${sendNow ? "Cast" : "DRYRUN"} CHEON.Su · ${tName}`,
          },
        };
        if (!sendNow) {
          const env: GateEnvelope = await gate.dryRun(req);
          if (env.sim?.ok) {
            const dec = decodeSuReturn(env.sim.result);
            setSuDecoded(dec);
            setFeedback({
              tone: "ok",
              headline: `DRYRUN PASS · est. gas ${env.sim.gas?.toLocaleString() ?? "—"}`,
              lines: dec
                ? [
                    `Simulated Charge: ${formatDecimalGroup(dec.charge)}`,
                    `Hypobar after Su: ${formatDecimalGroup(dec.hypobarAfter)}${myLiveBar ? ` (+${formatDecimalGroup(dec.hypobarAfter >= myLiveBar.hypobar ? dec.hypobarAfter - myLiveBar.hypobar : 0n)})` : ""}`,
                    `Epibar after Su: ${formatDecimalGroup(dec.epibarAfter)}${myLiveBar ? ` (+${formatDecimalGroup(dec.epibarAfter >= myLiveBar.epibar ? dec.epibarAfter - myLiveBar.epibar : 0n)})` : ""}`,
                    "+1 YUE minted to your wallet.",
                  ]
                : ["Simulation succeeded (return bytes undecodable). Ready to sign via txGate."],
            });
          } else {
            const err = env.sim?.error;
            setFeedback({
              tone: "warn",
              headline: `DRYRUN REVERT · ${err?.decoded ?? "contract reverted"}`,
              lines: [
                err?.hint ?? err?.message ?? "Simulation reverted.",
              ],
            });
          }
        } else {
          const out = await gate.send(req);
          const fb = summarizeGateOutcome(out, `CHEON.Su (${tName})`);
          setFeedback(fb);
          if (out.status === "sent" && (!out.receipt || out.receipt.status === "success")) {
            onSuConfirmed(mode.pylonSide);
            onRefreshAll();
          }
        }
      } catch (err) {
        setFeedback({
          tone: "warn",
          headline: "Su error",
          lines: [err instanceof Error ? err.message : String(err)],
        });
      } finally {
        setBusy(false);
      }
    };

    return (
      <aside className="atelier-popover action-desk-drawer" aria-label={`${mode.pylonTitle} Su Desk`}>
        <header className="popover-head">
          <div>
            <span className="interact-badge mono">CHEON.Su · 0x753a0c09</span>
            <h2 className="popover-title">{mode.pylonTitle}</h2>
          </div>
          <button type="button" className="icon-close" onClick={onClose} aria-label="Close Su desk">
            ×
          </button>
        </header>

        <dl className="kv-list mono">
          <dt>Territory</dt>
          <dd>{tName}</dd>
          <dt>Live Ω (Hypobar / Su)</dt>
          <dd className="desk-accent-val">{omegaText}</dd>
          <dt>Your Current Bars</dt>
          <dd>
            {!account
              ? "— (no wallet)"
              : liveState.status === "loading"
                ? "…"
                : myLiveBar
                  ? `${formatDecimalGroup(myLiveBar.hypobar)} Hypo · ${formatDecimalGroup(myLiveBar.epibar)} Epi`
                  : isLive
                    ? "0 Hypo · 0 Epi"
                    : "—"}
          </dd>
          <dt>Identity Check</dt>
          <dd>
            {!account
              ? "Connect wallet"
              : identityState.loading && !snap
                ? "…"
                : !snap
                  ? "— (unread)"
                  : snap.lau && snap.yue
                    ? `LAU ${snap.username ?? snap.lauSymbol ?? "✓"} · YUE ✓`
                    : !snap.lau
                      ? "Missing LAU"
                      : "Missing YUE (SEI.Start required)"}
          </dd>
        </dl>

        {suDecoded && (
          <div className="desk-preview-box mono">
            <span className="micro-label">Simulated Post-Su Output</span>
            <div>
              Charge <strong>{formatDecimalGroup(suDecoded.charge)}</strong> · Hypo{" "}
              <strong>{formatDecimalGroup(suDecoded.hypobarAfter)}</strong> · Epi{" "}
              <strong>{formatDecimalGroup(suDecoded.epibarAfter)}</strong>
            </div>
          </div>
        )}

        {missingOnboarding && (
          <div className="desk-blocker-bar">
            <span>CHEON.Su requires a registered LAU &amp; YUE vault (otherwise NotStarted).</span>
            <button type="button" className="mini-pill-btn is-primary" onClick={onOpenOnboarding}>
              Guided Onboarding →
            </button>
          </div>
        )}

        {feedback && (
          <div
            className={`desk-feedback is-${feedback.tone}`}
            role="status"
            aria-live="polite"
          >
            <div className="desk-feedback-head mono">
              <span>{feedback.headline}</span>
              {feedback.txHash && (
                <a
                  href={`${EXPLORER_TX}${feedback.txHash}`}
                  target="_blank"
                  rel="noreferrer"
                  className="tx-link"
                >
                  Scan ↗
                </a>
              )}
            </div>
            {feedback.lines.map((l, i) => (
              <p key={i} className="desk-feedback-line">
                {l}
              </p>
            ))}
          </div>
        )}

        <div className="desk-action-row">
          {!account ? (
            <button type="button" className="action-btn" onClick={onOpenWallet}>
              Connect / Unlock Wallet
            </button>
          ) : (
            <>
              <button
                type="button"
                className="action-btn is-muted"
                disabled={busy}
                onClick={() => void runSu(false)}
              >
                {busy ? "Simulating…" : "DRYRUN Su"}
              </button>
              <button
                type="button"
                className="action-btn"
                disabled={busy}
                onClick={() => void runSu(true)}
              >
                {busy ? "TxGate…" : "Cast Su (txGate)"}
              </button>
            </>
          )}
        </div>
      </aside>
    );
  }

  // --- 2. HEART ORRERY: META.Beat(Waat) + live RING.Eta() --------------------
  if (mode.kind === "beat") {
    const tName = territory?.name ?? "Active Territory";
    const waatRaw = territory?.waat ?? "0";
    const waatBig = /^\d+$/.test(waatRaw.trim()) ? BigInt(waatRaw.trim()) : 0n;

    const seeds = snap
      ? [
          { label: "Fomalhaute (LAU)", have: snap.balances.fomalhaute.lau > 0n, val: fmtCompactWei(snap.balances.fomalhaute.lau) },
          { label: "Fornax (LAU)", have: snap.balances.fornax.lau > 0n, val: fmtCompactWei(snap.balances.fornax.lau) },
          { label: "Tethys / CHO", have: triTotal(snap.balances.tethys) > 0n, val: fmtCompactWei(triTotal(snap.balances.tethys)) },
          { label: "Phobos qZů", have: triTotal(snap.balances.phobos) > 0n, val: fmtCompactWei(triTotal(snap.balances.phobos)) },
        ]
      : null;

    const runBeat = async (sendNow: boolean) => {
      if (!account) {
        onOpenWallet();
        return;
      }
      if (waatBig <= 0n) {
        setFeedback({
          tone: "warn",
          headline: "Territory Waat unavailable",
          lines: ["Cannot encode META.Beat(uint256) without a valid territory Waat."],
        });
        return;
      }
      setBusy(true);
      setFeedback(null);
      try {
        const abi = await loadActionAbi("META.json");
        const req = {
          to: addr("META"),
          data: encodeBeat(waatBig),
          account,
          ...(abi ? { abi } : {}),
          meta: {
            source: "manual" as const,
            label: `${sendNow ? "Pulse" : "DRYRUN"} META.Beat · ${tName}`,
          },
        };
        if (!sendNow) {
          const env = await gate.dryRun(req);
          if (env.sim?.ok) {
            const dec = decodeBeatReturn(env.sim.result);
            setBeatDecoded(dec);
            setFeedback({
              tone: "ok",
              headline: `DRYRUN PASS · est. gas ${env.sim.gas?.toLocaleString() ?? "—"}`,
              lines: dec
                ? [
                    `Dione: ${formatDecimalGroup(dec.dione)} · Charge: ${formatDecimalGroup(dec.charge)}`,
                    `Deimos: ${formatDecimalGroup(dec.deimos)} · Yeo (WORLD range): ${formatDecimalGroup(dec.yeo)}`,
                  ]
                : ["Beat simulation passed — ready to pulse via txGate."],
            });
          } else {
            const err = env.sim?.error;
            setFeedback({
              tone: "warn",
              headline: `DRYRUN REVERT · ${err?.decoded ?? "Beat panicked"}`,
              lines: [err?.hint ?? err?.message ?? "META.Beat simulation reverted."],
            });
          }
        } else {
          const out = await gate.send(req);
          const fb = summarizeGateOutcome(out, `META.Beat (${tName})`);
          setFeedback(fb);
          if (out.status === "sent" && (!out.receipt || out.receipt.status === "success")) {
            onBeatConfirmed();
            onRefreshAll();
            void probeEta();
          }
        }
      } catch (err) {
        setFeedback({
          tone: "warn",
          headline: "Beat error",
          lines: [err instanceof Error ? err.message : String(err)],
        });
      } finally {
        setBusy(false);
      }
    };

    const etaBadgeClass =
      etaResult?.status === "ready"
        ? "auth-badge is-ok"
        : etaResult?.status === "unseeded" ||
            etaResult?.status === "not-started" ||
            etaResult?.status === "zero-holdings"
          ? "auth-badge is-warn"
          : "auth-badge";

    return (
      <aside className="atelier-popover action-desk-drawer" aria-label="Heart Orrery Beat Desk">
        <header className="popover-head">
          <div>
            <span className="interact-badge mono">META.Beat · 0xd5215e06</span>
            <h2 className="popover-title">The Heart Orrery · {tName}</h2>
          </div>
          <button type="button" className="icon-close" onClick={onClose} aria-label="Close Beat desk">
            ×
          </button>
        </header>

        <div className="gate-subcard">
          <div className="diag-row-head">
            <span className="micro-label">Live RING.Eta() Readiness Probe</span>
            <div className="door-step-btns">
              <span className={etaBadgeClass}>
                {etaLoading
                  ? "PROBING…"
                  : !etaResult
                    ? "—"
                    : etaResult.status === "ready"
                      ? "READY ✓"
                      : etaResult.status === "unseeded"
                        ? "UNSEEDED"
                        : etaResult.status === "not-started"
                          ? "NO YUE"
                          : etaResult.status === "zero-holdings"
                            ? "PLAY NEEDED"
                            : etaResult.status === "no-wallet"
                              ? "NO WALLET"
                              : "—"}
              </span>
              <button
                type="button"
                className="mini-pill-btn"
                disabled={etaLoading}
                onClick={() => void probeEta()}
              >
                ↻
              </button>
            </div>
          </div>

          <p className="diag-note">
            {etaLoading ? "Simulating RING.Eta() from your wallet…" : etaResult?.summary ?? "—"}
          </p>
          {etaResult && !etaLoading && (
            <p className="wallet-auth-copy">{etaResult.detail}</p>
          )}

          {etaResult?.slots && (
            <div className="eta-slot-grid mono">
              {(["Dione", "Iota", "Chao", "Chi"] as const).map((name, i) => {
                const v = etaResult.slots![i]!;
                const isDivisor = i === 1 || i === 2;
                const bad = isDivisor && v === 0n;
                return (
                  <div key={name} className={bad ? "eta-slot-cell is-zero" : "eta-slot-cell"}>
                    <span>{name}</span>
                    <strong>{formatDecimalGroup(v)}</strong>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {seeds && (
          <div className="seed-chip-grid mono">
            {seeds.map((s) => (
              <div key={s.label} className={s.have ? "seed-chip is-ok" : "seed-chip is-missing"}>
                <span>{s.have ? "✓" : "○"} {s.label}</span>
                <strong>{s.val}</strong>
              </div>
            ))}
          </div>
        )}

        {etaResult && (etaResult.status === "not-started" || etaResult.status === "zero-holdings") && (
          <div className="desk-blocker-bar">
            <span>Finish onboarding ({etaResult.status === "not-started" ? "SEI.Start" : "CHOA.Play"}) to unlock Beat.</span>
            <button type="button" className="mini-pill-btn is-primary" onClick={onOpenOnboarding}>
              Onboarding →
            </button>
          </div>
        )}

        {etaResult?.status === "unseeded" && onOpenSwapDesk && (
          <div className="desk-blocker-bar">
            <span>Need Fomalhaute, Fornax, CHO, or qZů seeds? Acquire them via PulseX at Swap Hall.</span>
            <button type="button" className="mini-pill-btn is-primary" onClick={onOpenSwapDesk}>
              Open Swap Desk →
            </button>
          </div>
        )}

        {beatDecoded && (
          <div className="desk-preview-box mono">
            <span className="micro-label">Simulated META.Beat Output</span>
            <div>
              Dione <strong>{formatDecimalGroup(beatDecoded.dione)}</strong> · Charge{" "}
              <strong>{formatDecimalGroup(beatDecoded.charge)}</strong> · Deimos{" "}
              <strong>{formatDecimalGroup(beatDecoded.deimos)}</strong> · Yeo{" "}
              <strong>{formatDecimalGroup(beatDecoded.yeo)}</strong>
            </div>
          </div>
        )}

        {feedback && (
          <div className={`desk-feedback is-${feedback.tone}`} role="status" aria-live="polite">
            <div className="desk-feedback-head mono">
              <span>{feedback.headline}</span>
              {feedback.txHash && (
                <a
                  href={`${EXPLORER_TX}${feedback.txHash}`}
                  target="_blank"
                  rel="noreferrer"
                  className="tx-link"
                >
                  Scan ↗
                </a>
              )}
            </div>
            {feedback.lines.map((l, i) => (
              <p key={i} className="desk-feedback-line">
                {l}
              </p>
            ))}
          </div>
        )}

        <div className="desk-action-row">
          {!account ? (
            <button type="button" className="action-btn" onClick={onOpenWallet}>
              Connect / Unlock Wallet
            </button>
          ) : (
            <>
              <button
                type="button"
                className="action-btn is-muted"
                disabled={busy}
                onClick={() => void runBeat(false)}
              >
                {busy ? "Simulating…" : "DRYRUN Beat"}
              </button>
              <button
                type="button"
                className="action-btn"
                disabled={busy}
                onClick={() => void runBeat(true)}
              >
                {busy ? "TxGate…" : "Pulse Beat (txGate)"}
              </button>
            </>
          )}
        </div>
      </aside>
    );
  }

  // --- 3. SUNNY'S PUB BAR MENU (`AFFECTION ON TAP`) --------------------------
  const builtCall = buildSunnyDrinkCall(selectedDrink, mode.qingAddress, barSeed, barPhi);

  const runDrink = async (sendNow: boolean) => {
    if (!account) {
      onOpenWallet();
      return;
    }
    setBusy(true);
    setFeedback(null);
    if (sendNow) {
      onSunnySay(`Coming right up — one ${selectedDrink.name} on PulseChain…`, 6.5);
    }
    try {
      const abi =
        selectedDrink.kind === "su"
          ? await loadActionAbi("CHEON.json")
          : selectedDrink.kind === "round"
            ? await loadActionAbi("IERC20.json")
            : undefined;
      const req = {
        to: builtCall.to,
        data: builtCall.data,
        account,
        ...(abi ? { abi } : {}),
        meta: {
          source: "manual" as const,
          label: `${sendNow ? "Pour" : "DRYRUN"} ${builtCall.label}`,
        },
      };
      if (!sendNow) {
        const env = await gate.dryRun(req);
        if (env.sim?.ok) {
          const suDec = selectedDrink.kind === "su" ? decodeSuReturn(env.sim.result) : null;
          setFeedback({
            tone: "ok",
            headline: `DRYRUN PASS · ${builtCall.callText} · gas ~${env.sim.gas?.toLocaleString() ?? "—"}`,
            lines: [
              ...(suDec
                ? [
                    `House Su preview: Charge ${formatDecimalGroup(suDec.charge)} · Hypobar ${formatDecimalGroup(suDec.hypobarAfter)} · Epibar ${formatDecimalGroup(suDec.epibarAfter)}`,
                  ]
                : selectedDrink.kind === "round"
                  ? ["Transfers 1 Ⓐ (+20 wei round code) from your wallet to TehSunFlowrScioety QING."]
                  : [AFFECTION_OP_NOTE]),
            ],
          });
          onSunnySay(`Simulated clean! Say the word and I'll pour that ${selectedDrink.name}.`, 6.0);
        } else {
          const err = env.sim?.error;
          setFeedback({
            tone: "warn",
            headline: `DRYRUN REVERT · ${err?.decoded ?? "reverted"}`,
            lines: [err?.hint ?? err?.message ?? "Simulation reverted."],
          });
          onSunnySay("Whoa, the tap balked at that one — check your DRYRUN note!", 6.0);
        }
      } else {
        const out = await gate.send(req);
        const fb = summarizeGateOutcome(out, selectedDrink.name);
        setFeedback(fb);
        if (out.status === "sent" && (!out.receipt || out.receipt.status === "success")) {
          onSunnySay(selectedDrink.sunnyPourLine, 9.0);
          onRefreshAll();
        } else if (out.status === "aborted") {
          onSunnySay("Changed your mind? No rush — the oak's not going anywhere.", 5.5);
        } else {
          onSunnySay("Order didn't land on chain — check the glass notes.", 6.0);
        }
      }
    } catch (err) {
      setFeedback({
        tone: "warn",
        headline: "Bar order error",
        lines: [err instanceof Error ? err.message : String(err)],
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside className="atelier-popover action-desk-drawer bar-desk-drawer" aria-label="Sunny's Pub Bar Menu">
      <header className="popover-head">
        <div>
          <span className="interact-badge mono">AFFECTION ON TAP · TEHSUNFLOWRSCIOETY</span>
          <h2 className="popover-title">Sunny&apos;s Pub — Bar Menu</h2>
        </div>
        <button type="button" className="icon-close" onClick={onClose} aria-label="Leave the bar">
          ×
        </button>
      </header>

      <div className="bar-menu-grid">
        <div className="bar-drink-list" role="listbox" aria-label="Drinks on tap">
          {SUNNY_BAR_DRINKS.map((drink) => {
            const active = drink.id === selectedDrink.id;
            return (
              <button
                key={drink.id}
                type="button"
                role="option"
                aria-selected={active}
                className={active ? "bar-drink-btn is-active" : "bar-drink-btn"}
                onClick={() => {
                  setSelectedDrink(drink);
                  setFeedback(null);
                }}
              >
                <span className="bar-drink-dot" style={{ background: drink.colorHex }} />
                <span className="bar-drink-name">{drink.name}</span>
                <span className="bar-drink-sig mono">
                  {drink.kind === "round" ? "1 Ⓐ" : drink.kind === "su" ? "Su" : "OP"}
                </span>
              </button>
            );
          })}
        </div>

        <div className="bar-drink-detail">
          <div className="bar-detail-head">
            <h3 className="bar-detail-name" style={{ color: selectedDrink.colorHex }}>
              {selectedDrink.name}
            </h3>
            <code className="bar-detail-call mono">{builtCall.callText}</code>
          </div>
          <p className="bar-detail-blurb">{selectedDrink.blurb}</p>
          {selectedDrink.kind === "op" && <p className="wallet-auth-copy">{AFFECTION_OP_NOTE}</p>}

          {selectedDrink.takesSeed && (
            <div className="bar-seed-controls">
              <label htmlFor="bar-seed-input" className="micro-label">
                Lucky Seed (uint64)
              </label>
              <div className="diag-controls">
                <input
                  id="bar-seed-input"
                  type="text"
                  inputMode="numeric"
                  className="atelier-input mono"
                  value={String(barSeed)}
                  onChange={(e) => {
                    const digits = e.target.value.replace(/\D/g, "");
                    const n = digits === "" ? 0 : Math.min(BAR_SEED_MAX, Number(digits));
                    setBarSeed(Number.isFinite(n) ? n : 0);
                  }}
                />
                <button
                  type="button"
                  className="mini-pill-btn"
                  onClick={() => setBarSeed(Math.floor(1 + Math.random() * BAR_SEED_MAX))}
                >
                  Shake
                </button>
              </div>
              {selectedDrink.takesPhi && (
                <label className="tx-extra-ack">
                  <input
                    type="checkbox"
                    checked={barPhi}
                    onChange={(e) => setBarPhi(e.target.checked)}
                  />
                  <span>Add a twist of phi (<code>bool phi = true</code>)</span>
                </label>
              )}
            </div>
          )}

          {selectedDrink.kind === "su" && account && snap && !snap.yue && (
            <div className="desk-blocker-bar">
              <span>The House Su requires a YUE vault.</span>
              <button type="button" className="mini-pill-btn is-primary" onClick={onOpenOnboarding}>
                Onboarding →
              </button>
            </div>
          )}

          {feedback && (
            <div className={`desk-feedback is-${feedback.tone}`} role="status" aria-live="polite">
              <div className="desk-feedback-head mono">
                <span>{feedback.headline}</span>
                {feedback.txHash && (
                  <a
                    href={`${EXPLORER_TX}${feedback.txHash}`}
                    target="_blank"
                    rel="noreferrer"
                    className="tx-link"
                  >
                    Scan ↗
                  </a>
                )}
              </div>
              {feedback.lines.map((l, i) => (
                <p key={i} className="desk-feedback-line">
                  {l}
                </p>
              ))}
            </div>
          )}

          <div className="desk-action-row">
            {!account ? (
              <button type="button" className="action-btn" onClick={onOpenWallet}>
                Connect / Unlock Wallet
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="action-btn is-muted"
                  disabled={busy}
                  onClick={() => void runDrink(false)}
                >
                  {busy ? "Simulating…" : "DRYRUN"}
                </button>
                <button
                  type="button"
                  className="action-btn"
                  disabled={busy}
                  onClick={() => void runDrink(true)}
                >
                  {busy
                    ? "Pouring…"
                    : selectedDrink.kind === "round"
                      ? "Buy Round · 1 Ⓐ (txGate)"
                      : "Pour Drink (txGate)"}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
}
