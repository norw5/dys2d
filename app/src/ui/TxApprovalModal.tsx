import { useEffect, useRef, useState } from "react";
import { EXPLORER_BASE } from "@/core/chain/addresses";
import type { PendingApprovalItem } from "@/core/chain/GateContext";
import { fmtAmt } from "@/core/chain/identity";
import type { PolicyConfig, SessionDayCounters } from "@/core/chain/policy";
import { shortWallet } from "@/net/proto";

interface TxApprovalModalProps {
  readonly pending: PendingApprovalItem | null;
  readonly walletMode: "A" | "B" | "C";
  readonly policy: PolicyConfig;
  readonly counters: SessionDayCounters;
  readonly onResolve: (accept: boolean) => void;
}

/**
 * Pixel Atelier `txGate` Approval Modal (native `<dialog>` following
 * modern-web-guidance `<dialog>` & top-layer standards):
 *  - Opened via `showModal()`, closed explicitly via Reject / Approve or `Esc`.
 *  - Puts `autoFocus` on the safe Reject button so an accidental Enter never broadcasts.
 *  - Shows DRYRUN simulation verdict, gas estimate (+20% padded limit),
 *    decoded Dysnomia revert reason/hint, risk tier, calldata preview, and
 *    explicit extra-ack checkbox whenever `requiresExtraAck` is true.
 */
export function TxApprovalModal({
  pending,
  walletMode,
  policy,
  counters,
  onResolve,
}: TxApprovalModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [extraAckChecked, setExtraAckChecked] = useState(false);

  const envelope = pending?.envelope ?? null;
  const open = pending !== null;

  useEffect(() => {
    setExtraAckChecked(false);
  }, [pending]);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open]);

  const handleClose = () => {
    const dlg = dialogRef.current;
    const val = dlg?.returnValue ?? "";
    if (dlg) dlg.returnValue = "";
    // Esc or dismiss without explicit approve always resolves false (safe default)
    if (open && val !== "approve") {
      onResolve(false);
    }
  };

  if (!pending || !envelope) {
    return (
      <dialog
        ref={dialogRef}
        className="tx-approval-dialog"
        aria-labelledby="tx-approval-title"
        onClose={handleClose}
      />
    );
  }

  const { request, cls, policy: verdict, sim } = envelope;
  const value = request.value ?? 0n;
  const selector = request.to === null ? "CONTRACT CREATION" : request.data.slice(0, 10);
  const paddedGas = sim?.gas !== null && sim?.gas !== undefined ? sim.gas + sim.gas / 5n : null;
  const needsExtraAck = verdict.requiresExtraAck;
  const canApprove = !needsExtraAck || extraAckChecked;
  const isRisky =
    cls.risk === "privileged" ||
    cls.risk === "unknown-contract" ||
    cls.risk === "unknown-method" ||
    cls.risk === "deploy";

  const isCompanionActor = pending.actor === "companion";

  return (
    <dialog
      ref={dialogRef}
      className={
        isCompanionActor
          ? "tx-approval-dialog is-companion-actor"
          : "tx-approval-dialog"
      }
      aria-labelledby="tx-approval-title"
      onClose={handleClose}
    >
      <div className="tx-modal-shell">
        {/* Crystal-clear Actor Identity Banner so Player vs Companion Vault can NEVER be confused */}
        <div
          className={
            isCompanionActor
              ? "tx-actor-banner is-companion"
              : "tx-actor-banner is-player"
          }
          role="note"
        >
          <div className="tx-actor-banner-top">
            <span className="tx-actor-title mono">
              {isCompanionActor
                ? `✦ COMPANION VAULT (vault:companion) · MODE ${walletMode}`
                : `⚡ PLAYER WALLET · MODE ${walletMode}`}
            </span>
            <span className="tx-actor-addr mono">{shortWallet(request.account)}</span>
          </div>
          <p className="tx-actor-sub">
            {isCompanionActor
              ? "Signing with Companion's isolated vault & policy caps — your Player wallet & limits are untouched."
              : "Signing with your primary Player wallet & Player policy caps."}
          </p>
        </div>

        <header className="tx-modal-head">
          <div>
            <div className="tx-modal-badges">
              <span className={isCompanionActor ? "tier-badge is-companion-badge" : "tier-badge"}>
                {isCompanionActor ? "COMPANION GATE" : "TX GATE"} · MODE {walletMode}
              </span>
              <span className={isRisky ? "tx-risk-pill is-warn" : "tx-risk-pill"}>
                {cls.risk.toUpperCase()}
              </span>
              <span className="tx-source-pill mono">
                {(request.meta?.source ?? "manual").toUpperCase()}
              </span>
            </div>
            <h1 id="tx-approval-title" className="tx-modal-title">
              {request.meta?.label ??
                (cls.contract && cls.functionSig
                  ? `${cls.contract}.${cls.functionSig}`
                  : request.to === null
                    ? "Deploy Contract"
                    : "Review On-Chain Transaction")}
            </h1>
          </div>
          <button
            type="button"
            className="icon-close"
            onClick={() => onResolve(false)}
            aria-label="Reject and close transaction gate"
          >
            ×
          </button>
        </header>

        {/* DRYRUN Simulation Verdict */}
        <div className={sim?.ok ? "tx-sim-banner is-ok" : "tx-sim-banner is-fail"}>
          <div className="tx-sim-head">
            <span className="micro-label">DRYRUN Simulation (eth_call + estimateGas)</span>
            <span className={sim?.ok ? "auth-badge is-ok" : "auth-badge is-err"}>
              {sim === null ? "UNSIMULATED" : sim.ok ? "PASS ✓" : "REVERT ✕"}
            </span>
          </div>
          {sim?.ok ? (
            <p className="tx-sim-copy mono">
              Estimated gas: {sim.gas !== null ? sim.gas.toLocaleString() : "—"}
              {paddedGas !== null ? ` · Gas limit (+20%): ${paddedGas.toLocaleString()}` : ""}
            </p>
          ) : (
            <div className="tx-sim-err">
              <p className="tx-sim-decoded mono">
                {sim?.error?.decoded ?? sim?.error?.message ?? "Simulation reverted"}
              </p>
              {sim?.error?.hint && <p className="tx-sim-hint">{sim.error.hint}</p>}
            </div>
          )}
        </div>

        {/* Decoded Transaction Envelope */}
        <dl className="tx-kv-grid mono">
          <dt>From</dt>
          <dd>{shortWallet(request.account)}</dd>

          <dt>Target</dt>
          <dd>
            {request.to === null ? (
              <span>New Contract Creation</span>
            ) : (
              <span>
                {cls.contract ? <strong>{cls.contract}</strong> : "Non-perimeter"}{" "}
                <a
                  href={`${EXPLORER_BASE}${request.to}`}
                  target="_blank"
                  rel="noreferrer"
                  className="tx-link"
                >
                  {shortWallet(request.to)}
                </a>
              </span>
            )}
          </dd>

          <dt>Method</dt>
          <dd>{cls.functionSig ?? selector}</dd>

          <dt>Value</dt>
          <dd>{value === 0n ? "0 PLS" : `${fmtAmt(value, 18, 4)} PLS`}</dd>

          <dt>Gate / Meter</dt>
          <dd>
            {cls.gate ?? "public"} · {cls.metered ? "metered" : "unmetered"}
          </dd>

          <dt>Policy Usage</dt>
          <dd>
            Session {counters.sessionTx + 1}/{policy.maxTxPerSession} · Day {counters.dayTx + 1}/
            {policy.maxTxPerDay}
          </dd>
        </dl>

        <details className="tx-calldata-fold">
          <summary className="micro-label">Raw Calldata ({Math.max(0, (request.data.length - 2) / 2)} bytes)</summary>
          <code className="tx-calldata-hex mono">{request.data}</code>
        </details>

        {needsExtraAck && (
          <label className="tx-extra-ack">
            <input
              type="checkbox"
              checked={extraAckChecked}
              onChange={(e) => setExtraAckChecked(e.target.checked)}
            />
            <span>
              I acknowledge this call is classified <strong>{cls.risk}</strong> (
              {cls.tier === "unknown"
                ? "target address is outside the static Dysnomia perimeter — e.g. a QING, LAU, YUE, or token contract"
                : "privileged gate or unlisted selector"}
              ).
            </span>
          </label>
        )}

        <div className="tx-modal-actions">
          <button
            type="button"
            className="action-btn is-muted"
            autoFocus
            onClick={() => onResolve(false)}
          >
            Reject
          </button>
          <button
            type="button"
            className={sim?.ok ? "action-btn" : "action-btn is-danger"}
            disabled={!canApprove}
            onClick={() => {
              if (dialogRef.current) dialogRef.current.returnValue = "approve";
              onResolve(true);
            }}
          >
            {walletMode === "A" ? "Approve → Sign in Wallet" : "Approve & Broadcast"}
          </button>
        </div>
      </div>
    </dialog>
  );
}
