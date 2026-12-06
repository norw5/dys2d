import { useState } from "react";
import { encodeFunctionData, parseUnits, type Address } from "viem";
import { EXPLORER_BASE, EXPLORER_TX, addr } from "@/core/chain/addresses";
import type { GateApi } from "@/core/chain/GateContext";
import { fmtAmt, fmtCompactWei } from "@/core/chain/identity";
import { RPC_PRESETS, isLocalForkRpc, rpcHost } from "@/core/chain/rpc";
import type { RoomJoinStep, TerritoryLiveState } from "@/core/chain/territoryState";
import type { GateEnvelope, GateOutcome } from "@/core/chain/txGate";
import type { WalletApi } from "@/core/wallet/WalletContext";
import { shortWallet } from "@/net/proto";
import {
  formatDecimalGroup,
  type TerritoryRecord,
  type TerritoryRegistry,
} from "@/world/registry";
import { OpportunitiesPanel } from "./OpportunitiesPanel";

export type ChainDrawerTab = "territory" | "radar" | "journal" | "policy";

interface TxJournalDrawerProps {
  readonly initialTab?: ChainDrawerTab;
  readonly registry?: TerritoryRegistry | null;
  readonly territory: TerritoryRecord | null;
  readonly liveState: TerritoryLiveState;
  readonly rpcUrl: string;
  readonly onRpcUrlChange: (url: string) => void;
  readonly wallet: WalletApi;
  readonly gate: GateApi;
  readonly companionGate?: GateApi | undefined;
  readonly onWarpTerritory?: (address: string) => void;
  readonly onOpenSwapDesk?: () => void;
  readonly onOpenOnboarding?: () => void;
  readonly onRefreshTerritory: () => void;
  readonly onRefreshIdentity: () => void;
  readonly onClose: () => void;
}

const PROBE_CHO_ABI = [
  {
    type: "function",
    name: "GetUserTokenAddress",
    stateMutability: "view",
    inputs: [{ name: "a", type: "address" }],
    outputs: [{ type: "address" }],
  },
] as const;

function fmtTime(ts: number): string {
  const d = new Date(ts);
  return d.toTimeString().slice(0, 8);
}

/**
 * Pixel Atelier Chain State, `txGate` Journal & Policy/RPC Drawer (`[G]`).
 *
 * Three focused tabs:
 *  1. Territory Live — Real-time Wells (`FORNAX`, `ERIS`, `TETHYS`), Omega `Ω`,
 *     Room Door (`CoverCharge`, `Admitted(LAU)`, allowance) with DRYRUN / Gate Join,
 *     and live `BarColumns` leaderboard (`YUE.Bar(qing)`).
 *  2. Tx Journal — Persistent IndexedDB (`dys2d-core`) ledger of every gate decision,
 *     DRYRUN sim, approval, broadcast, receipt & wallet transition.
 *  3. RPC & Policy — PulseChain RPC endpoint selector (`rpc.pulsechain.com` vs
 *     `publicnode` fast-first vs custom) + live `PolicyConfig` guardrails.
 */
export function TxJournalDrawer({
  initialTab = "territory",
  registry = null,
  territory,
  liveState,
  rpcUrl,
  onRpcUrlChange,
  wallet,
  gate,
  companionGate,
  onWarpTerritory,
  onOpenSwapDesk,
  onOpenOnboarding,
  onRefreshTerritory,
  onRefreshIdentity,
  onClose,
}: TxJournalDrawerProps) {
  const [tab, setTab] = useState<ChainDrawerTab>(initialTab);
  const [actorFilter, setActorFilter] = useState<"all" | "player" | "companion">("all");
  const [customRpc, setCustomRpc] = useState<string>(rpcUrl);
  const [probeBusy, setProbeBusy] = useState(false);
  const [probeResult, setProbeResult] = useState<string | null>(null);
  const [stepBusy, setStepBusy] = useState<string | null>(null);
  const [stepFeedback, setStepFeedback] = useState<string | null>(null);

  // Policy draft fields
  const [maxSessionTx, setMaxSessionTx] = useState(String(gate.policy.maxTxPerSession));
  const [maxDayTx, setMaxDayTx] = useState(String(gate.policy.maxTxPerDay));
  const [maxTxPls, setMaxTxPls] = useState(
    (gate.policy.maxValuePerTxWei / 10n ** 18n).toString(),
  );
  const [policySavedNote, setPolicySavedNote] = useState<string | null>(null);

  const runDryRunProbe = async () => {
    setProbeBusy(true);
    setProbeResult(null);
    try {
      const targetQing = (territory?.address ?? addr("PhobosQING")) as Address;
      const acct = (wallet.account ?? "0x0000000000000000000000000000000000000001") as Address;
      const data = encodeFunctionData({
        abi: PROBE_CHO_ABI,
        functionName: "GetUserTokenAddress",
        args: [acct],
      });
      const env: GateEnvelope = await gate.dryRun({
        to: addr("CHO"),
        data,
        account: acct,
        meta: {
          source: "manual",
          label: `DRYRUN Probe · CHO.GetUserTokenAddress (${territory?.symbol ?? shortWallet(targetQing)})`,
        },
      });
      setProbeResult(
        env.sim?.ok
          ? `DRYRUN PASS · gas ~${env.sim.gas?.toString() ?? "—"} · policy ${env.policy.allowed ? "PASS" : `DENY (${env.policy.reasons[0] ?? "read-only"})`}`
          : `DRYRUN REVERT · ${env.sim?.error?.decoded ?? env.sim?.error?.message ?? "failed"}`,
      );
    } catch (err) {
      setProbeResult(`Probe error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setProbeBusy(false);
    }
  };

  const runDoorStep = async (step: RoomJoinStep, dryRunOnly: boolean) => {
    const acct = wallet.account;
    if (!acct) {
      setStepFeedback("Connect or unlock a wallet first.");
      return;
    }
    setStepBusy(step.label);
    setStepFeedback(null);
    try {
      if (dryRunOnly) {
        const env = await gate.dryRun({
          to: step.to,
          data: step.data,
          account: acct,
          meta: { source: "manual", label: `DRYRUN ${step.label}` },
        });
        setStepFeedback(
          env.sim?.ok
            ? `DRYRUN PASS · est. gas ${env.sim.gas?.toLocaleString() ?? "—"} · ready to send through txGate`
            : `DRYRUN REVERT: ${env.sim?.error?.decoded ?? env.sim?.error?.message ?? "reverted"}${env.sim?.error?.hint ? ` — ${env.sim.error.hint}` : ""}`,
        );
      } else {
        const out: GateOutcome | { readonly status: "no-signer" } = await gate.send({
          to: step.to,
          data: step.data,
          account: acct,
          meta: { source: "manual", label: step.label },
        });
        if (out.status === "no-signer") {
          setStepFeedback("No active signer (unlock vault or switch browser wallet to PulseChain 369).");
        } else if (out.status === "denied") {
          setStepFeedback(`Denied by policy: ${out.reasons.join("; ")}`);
        } else if (out.status === "sim-failed") {
          setStepFeedback(
            `Blocked by DRYRUN revert: ${out.envelope.sim?.error?.decoded ?? out.envelope.sim?.error?.message ?? "reverted"}`,
          );
        } else if (out.status === "aborted") {
          setStepFeedback(`Aborted: ${out.reason}`);
        } else {
          setStepFeedback(
            out.receipt
              ? `Broadcast ${out.txHash.slice(0, 12)}… · receipt ${out.receipt.status} (block ${out.receipt.blockNumber?.toString() ?? "—"})`
              : `Broadcast ${out.txHash.slice(0, 12)}… (${out.receiptError ?? "pending"})`,
          );
          onRefreshTerritory();
          onRefreshIdentity();
        }
      }
    } catch (err) {
      setStepFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setStepBusy(null);
    }
  };

  const handleSavePolicy = () => {
    const sTx = Math.max(1, Math.trunc(Number(maxSessionTx) || gate.policy.maxTxPerSession));
    const dTx = Math.max(sTx, Math.trunc(Number(maxDayTx) || gate.policy.maxTxPerDay));
    let perTxWei = gate.policy.maxValuePerTxWei;
    try {
      perTxWei = parseUnits(maxTxPls.trim() || "1000000", 18);
    } catch {
      /* keep prior */
    }
    const nextSessionWei =
      gate.policy.maxValuePerSessionWei < perTxWei
        ? perTxWei * 2n
        : gate.policy.maxValuePerSessionWei;
    const nextDayWei =
      gate.policy.maxValuePerDayWei < nextSessionWei
        ? nextSessionWei * 2n
        : gate.policy.maxValuePerDayWei;
    gate.setPolicy({
      ...gate.policy,
      maxTxPerSession: sTx,
      maxTxPerDay: dTx,
      maxValuePerTxWei: perTxWei,
      maxValuePerSessionWei: nextSessionWei,
      maxValuePerDayWei: nextDayWei,
    });
    setPolicySavedNote("Policy caps updated & persisted for player actor.");
    window.setTimeout(() => setPolicySavedNote(null), 2600);
  };

  const door = liveState.door;
  const playerEventCount = gate.events.filter((e) => e.actor !== "companion").length;
  const companionEventCount = gate.events.filter((e) => e.actor === "companion").length;
  const filteredEvents =
    actorFilter === "all"
      ? gate.events
      : gate.events.filter((e) =>
          actorFilter === "companion" ? e.actor === "companion" : e.actor !== "companion",
        );
  const recentEvents = [...filteredEvents].reverse().slice(0, 80);

  return (
    <aside
      className="atelier-popover chain-gate-drawer"
      aria-label="Live Territory Chain State, Transaction Gate Journal and Policy"
    >
      <header className="popover-head">
        <div>
          <span className="interact-badge mono">
            PULSECHAIN 369 · {rpcHost(rpcUrl)}
            {isLocalForkRpc(rpcUrl) ? " · FORK" : ""}
          </span>
          <h2 className="popover-title">Chain State &amp; TxGate</h2>
        </div>
        <button
          type="button"
          className="icon-close"
          onClick={onClose}
          aria-label="Close Chain and TxGate drawer"
        >
          ×
        </button>
      </header>

      <nav className="gate-tab-row" aria-label="Chain drawer tabs">
        {(
          [
            { id: "territory", label: "Territory" },
            { id: "radar", label: "⚡ Ω Radar" },
            { id: "journal", label: `Journal (${gate.events.length})` },
            { id: "policy", label: "RPC & Policy" },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            className={tab === t.id ? "gate-tab is-active" : "gate-tab"}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </nav>

      {/* TAB 1: LIVE TERRITORY STATE (WELLS, OMEGA, ROOM DOOR, BARCOLUMNS) */}
      {tab === "territory" && (
        <div className="gate-tab-body">
          <div className="diag-row-head">
            <span className="micro-label">
              {territory?.name ?? "Active QING"} ·{" "}
              {liveState.status === "loading"
                ? "Reading PulseChain…"
                : liveState.status === "ok"
                  ? `Block ${liveState.blockNumber !== null ? formatDecimalGroup(liveState.blockNumber) : "—"}`
                  : liveState.status === "error"
                    ? "RPC Unavailable (—)"
                    : "Idle"}
            </span>
            <button
              type="button"
              className="mini-pill-btn"
              disabled={liveState.status === "loading"}
              onClick={onRefreshTerritory}
            >
              {liveState.status === "loading" ? "…" : "↻ Refresh"}
            </button>
          </div>

          {liveState.status === "error" && liveState.error && (
            <p className="diag-note is-warn">— {liveState.error}</p>
          )}

          {/* 3 Well Reservoirs + Omega */}
          <div className="wells-live-grid">
            {(
              [
                { key: "FORNAX", color: "#ffb070", val: liveState.fornax },
                { key: "ERIS", color: "#e9edf4", val: liveState.eris },
                { key: "TETHYS", color: "#64e3a8", val: liveState.tethys },
              ] as const
            ).map((w) => (
              <div key={w.key} className="well-live-tile">
                <span className="well-live-name" style={{ color: w.color }}>
                  {w.key}
                </span>
                <span className="well-live-val mono">
                  {liveState.status === "loading"
                    ? "…"
                    : w.val === null
                      ? "—"
                      : fmtCompactWei(w.val)}
                </span>
              </div>
            ))}
          </div>

          <dl className="kv-list mono">
            <dt>Omega (Ω / Su)</dt>
            <dd>
              {liveState.status === "loading"
                ? "…"
                : liveState.omega !== null
                  ? formatDecimalGroup(liveState.omega)
                  : "—"}
            </dd>
            <dt>Dione (Tethys/E)</dt>
            <dd>
              {liveState.status === "loading"
                ? "…"
                : liveState.dione !== null
                  ? formatDecimalGroup(liveState.dione)
                  : "—"}
            </dd>
            <dt>Live Hypobar</dt>
            <dd>
              {liveState.status === "loading"
                ? "…"
                : liveState.status === "ok"
                  ? `${formatDecimalGroup(liveState.totalHypobar)} · Tier ${liveState.liveDevelopment?.tierRoman ?? "0"} (${liveState.liveDevelopment?.tierName ?? "Wild"})`
                  : "—"}
            </dd>
            <dt>Live Epibar</dt>
            <dd>
              {liveState.status === "loading"
                ? "…"
                : liveState.status === "ok"
                  ? `${formatDecimalGroup(liveState.totalEpibar)} (${Math.round((liveState.liveDevelopment?.energy ?? 0) * 100)}%)`
                  : "—"}
            </dd>
          </dl>

          {/* Room Door & Admission */}
          <div className="gate-subcard">
            <div className="diag-row-head">
              <span className="micro-label">Room Door &amp; Admission</span>
              <span
                className={
                  door?.admitted === true
                    ? "auth-badge is-ok"
                    : door?.admitted === false
                      ? "auth-badge is-warn"
                      : "auth-badge"
                }
              >
                {liveState.status === "loading"
                  ? "…"
                  : door === null
                    ? "—"
                    : !door.hasCover
                      ? "OPEN ENTRY"
                      : door.admitted === true
                        ? "ADMITTED ✓"
                        : door.admitted === false
                          ? "COVER REQUIRED"
                          : "COVER CHARGE"}
              </span>
            </div>

            {door && (
              <dl className="kv-list mono">
                <dt>Cover Charge</dt>
                <dd>
                  {door.coverCharge === null
                    ? "—"
                    : door.hasCover
                      ? `${fmtAmt(door.coverCharge, door.assetDecimals)} ${door.assetSymbol ?? "ASSET"}`
                      : "0 (open door)"}
                </dd>
                <dt>Asset</dt>
                <dd>
                  {door.asset ? (
                    <a
                      href={`${EXPLORER_BASE}${door.asset}`}
                      target="_blank"
                      rel="noreferrer"
                      className="tx-link"
                    >
                      {door.assetSymbol ?? shortWallet(door.asset)}
                    </a>
                  ) : (
                    "—"
                  )}
                </dd>
                {wallet.account && door.hasCover && (
                  <>
                    <dt>Your Balance</dt>
                    <dd>
                      {door.walletAssetBalance !== null
                        ? `${fmtAmt(door.walletAssetBalance, door.assetDecimals)} ${door.assetSymbol ?? ""}`
                        : "—"}
                    </dd>
                    <dt>Allowance</dt>
                    <dd>
                      {door.walletAssetAllowance !== null
                        ? `${fmtAmt(door.walletAssetAllowance, door.assetDecimals)} ${door.needsApprove ? "(need > cover)" : "(ok)"}`
                        : "—"}
                    </dd>
                  </>
                )}
                <dt>Flags</dt>
                <dd>
                  GWAT: {door.gwat === null ? "—" : door.gwat ? "LOCKED" : "open"} · CROWS:{" "}
                  {door.noCrows === null ? "—" : door.noCrows ? "disabled" : "allowed"}
                  {door.myBouncer ? " · BOUNCER" : ""}
                  {door.myOwner ? " · OWNER" : ""}
                </dd>
              </dl>
            )}

            {door && door.chatBlocker !== "" && (
              <p className="diag-note">{door.chatBlocker}</p>
            )}

            {door && door.joinSteps.length > 0 && (
              <div className="door-step-list">
                {door.joinSteps.map((st) => (
                  <div key={st.kind} className="door-step-row">
                    <span className="door-step-label">{st.label}</span>
                    <div className="door-step-btns">
                      <button
                        type="button"
                        className="mini-pill-btn"
                        disabled={stepBusy !== null}
                        onClick={() => void runDoorStep(st, true)}
                      >
                        DRYRUN
                      </button>
                      <button
                        type="button"
                        className="mini-pill-btn is-primary"
                        disabled={stepBusy !== null || !wallet.account}
                        onClick={() => void runDoorStep(st, false)}
                      >
                        {stepBusy === st.label ? "…" : "Send"}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {stepFeedback && <p className="diag-note is-highlight mono">{stepFeedback}</p>}
          </div>

          {/* Quick On-Chain Desk Launchers */}
          {(onOpenSwapDesk || onOpenOnboarding) && (
            <div className="wallet-btn-row">
              {onOpenSwapDesk && (
                <button
                  type="button"
                  className="mini-pill-btn is-primary"
                  onClick={() => {
                    onClose();
                    onOpenSwapDesk();
                  }}
                >
                  Swap &amp; YUE Desk →
                </button>
              )}
              {onOpenOnboarding && (
                <button
                  type="button"
                  className="mini-pill-btn"
                  onClick={() => {
                    onClose();
                    onOpenOnboarding();
                  }}
                >
                  Guided Onboarding →
                </button>
              )}
            </div>
          )}

          {/* Live Skyline Leaderboard (BarColumns) */}
          <div className="gate-subcard">
            <div className="diag-row-head">
              <span className="micro-label">
                Live Skyline Board ({liveState.reactors} reactors · {liveState.playersPolled} polled)
              </span>
              <span className="tier-badge">
                {liveState.status === "ok" ? "LIVE YUE.Bar" : "SNAPSHOT"}
              </span>
            </div>
            {liveState.status === "loading" ? (
              <p className="diag-note">Polling YUE.Bar(QING) across known players…</p>
            ) : liveState.board.length === 0 ? (
              <p className="diag-note">
                {liveState.status === "ok"
                  ? "0 players with Hypobar or Epibar bars here yet."
                  : "— Live board unavailable."}
              </p>
            ) : (
              <ol className="live-board-list mono">
                {liveState.board.slice(0, 12).map((row) => (
                  <li
                    key={row.yue}
                    className={row.isSelf ? "live-board-row is-self" : "live-board-row"}
                  >
                    <span className="live-board-rank">#{row.rank}</span>
                    <span className="live-board-name">
                      {row.displayName}
                      {row.isSelf ? " · YOU" : ""}
                    </span>
                    <span className="live-board-hypo">{formatDecimalGroup(row.hypobar)}</span>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: OPPORTUNITIES RADAR */}
      {tab === "radar" && (
        <div className="gate-tab-body">
          <OpportunitiesPanel
            registry={registry}
            rpcUrl={rpcUrl}
            activeAddress={territory?.address ?? ""}
            onWarpTerritory={(addr) => {
              onWarpTerritory?.(addr);
              onClose();
            }}
          />
        </div>
      )}

      {/* TAB 3: PERSISTENT TX JOURNAL */}
      {tab === "journal" && (
        <div className="gate-tab-body">
          <div className="diag-row-head">
            <span className="micro-label">
              Player: {gate.counters.sessionTx}/{gate.policy.maxTxPerSession} tx ·{" "}
              {fmtAmt(gate.counters.sessionValueWei, 18, 2)} PLS
              {companionGate && (
                <>
                  {" "}
                  · ✦ Comp: {companionGate.counters.sessionTx}/
                  {companionGate.policy.maxTxPerSession}
                </>
              )}
            </span>
            <div className="door-step-btns">
              <button
                type="button"
                className="mini-pill-btn"
                disabled={probeBusy}
                onClick={() => void runDryRunProbe()}
                title="Runs a safe read-only DRYRUN through txGate (spends nothing)"
              >
                {probeBusy ? "Running…" : "DRYRUN Probe"}
              </button>
              <button
                type="button"
                className="mini-pill-btn"
                onClick={() => void gate.clearJournal()}
              >
                Clear
              </button>
            </div>
          </div>

          <div className="journal-filter-row" role="group" aria-label="Filter Tx Journal by actor">
            {(
              [
                { id: "all", label: `All (${gate.events.length})` },
                { id: "player", label: `⚡ Player (${playerEventCount})` },
                { id: "companion", label: `✦ Companion (${companionEventCount})` },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                className={
                  actorFilter === f.id
                    ? f.id === "companion"
                      ? "journal-filter-pill is-active is-companion"
                      : "journal-filter-pill is-active"
                    : "journal-filter-pill"
                }
                onClick={() => setActorFilter(f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>

          {probeResult && <p className="diag-note is-highlight mono">{probeResult}</p>}

          {recentEvents.length === 0 ? (
            <p className="wallet-empty-note">
              {actorFilter === "all"
                ? "No gate or wallet events recorded yet. Every DRYRUN, policy check, approval, and broadcast is logged here and persisted in IndexedDB ("
                : `No ${actorFilter} actor events recorded yet in IndexedDB (`}
              <code>dys2d-core</code>
              {actorFilter === "all" ? ")." : ")."}
            </p>
          ) : (
            <ul className="journal-list mono">
              {recentEvents.map((ev) => {
                const txHash =
                  typeof ev.detail?.txHash === "string" ? ev.detail.txHash : null;
                const isErr = ev.kind === "gate.error" || ev.kind === "gate.token-cap";
                const isOk = ev.kind === "gate.receipt" || ev.kind === "gate.send";
                return (
                  <li
                    key={ev.id}
                    className={
                      isErr
                        ? "journal-row is-err"
                        : isOk
                          ? "journal-row is-ok"
                          : "journal-row"
                    }
                  >
                    <div className="journal-row-meta">
                      <span className="journal-time">{fmtTime(ev.t)}</span>
                      <span className="journal-kind">{ev.kind}</span>
                      {ev.actor === "companion" ? (
                        <span className="journal-actor-pill is-companion">✦ COMPANION</span>
                      ) : (
                        <span className="journal-actor-pill is-player">PLAYER</span>
                      )}
                    </div>
                    <div className="journal-line">
                      {ev.line}
                      {txHash && (
                        <>
                          {" "}
                          <a
                            href={`${EXPLORER_TX}${txHash}`}
                            target="_blank"
                            rel="noreferrer"
                            className="tx-link"
                          >
                            Scan ↗
                          </a>
                        </>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {/* TAB 3: PULSECHAIN RPC & POLICY CAPS */}
      {tab === "policy" && (
        <div className="gate-tab-body">
          <div className="gate-subcard">
            <span className="micro-label">PulseChain RPC Endpoint (Read Failover Enabled)</span>
            <div className="rpc-preset-list">
              {RPC_PRESETS.map((p) => {
                const active = rpcUrl.replace(/\/+$/, "") === p.url.replace(/\/+$/, "");
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={active ? "rpc-preset-btn is-active" : "rpc-preset-btn"}
                    onClick={() => {
                      setCustomRpc(p.url);
                      onRpcUrlChange(p.url);
                    }}
                  >
                    <span className="rpc-preset-host mono">{p.label}</span>
                    <span className="rpc-preset-hint">{p.hint}</span>
                  </button>
                );
              })}
            </div>
            <div className="diag-controls">
              <input
                type="url"
                className="atelier-input mono"
                value={customRpc}
                onChange={(e) => setCustomRpc(e.target.value)}
                placeholder="https://rpc.pulsechain.com"
                aria-label="Custom PulseChain RPC URL"
              />
              <button
                type="button"
                className="action-btn"
                onClick={() => {
                  if (customRpc.trim() !== "") onRpcUrlChange(customRpc.trim());
                }}
              >
                Use RPC
              </button>
            </div>
            <p className="diag-note">
              Writes broadcast strictly to the selected RPC (never auto-failover); receipts poll up
              to 180 s with read-only fallback across verified public RPCs.
            </p>
          </div>

          <div className="gate-subcard">
            <span className="micro-label">Player TxGate Policy Guardrails</span>
            <div className="policy-form-grid">
              <label className="policy-field">
                <span>Max Tx / Session</span>
                <input
                  type="number"
                  min={1}
                  max={500}
                  className="atelier-input mono"
                  value={maxSessionTx}
                  onChange={(e) => setMaxSessionTx(e.target.value)}
                />
              </label>
              <label className="policy-field">
                <span>Max Tx / UTC Day</span>
                <input
                  type="number"
                  min={1}
                  max={2000}
                  className="atelier-input mono"
                  value={maxDayTx}
                  onChange={(e) => setMaxDayTx(e.target.value)}
                />
              </label>
              <label className="policy-field">
                <span>Max PLS / Tx</span>
                <input
                  type="text"
                  className="atelier-input mono"
                  value={maxTxPls}
                  onChange={(e) => setMaxTxPls(e.target.value)}
                />
              </label>
            </div>

            <label className="tx-extra-ack">
              <input
                type="checkbox"
                checked={gate.policy.allowUnknownDestinations}
                onChange={(e) =>
                  gate.setPolicy({
                    ...gate.policy,
                    allowUnknownDestinations: e.target.checked,
                  })
                }
              />
              <span>Allow non-perimeter contracts (QINGs, LAUs, YUEs, ERC-20s) with extra ack</span>
            </label>

            <label className="tx-extra-ack">
              <input
                type="checkbox"
                checked={gate.gateSettings.modeCBreadth}
                onChange={(e) =>
                  gate.setGateSettings({
                    ...gate.gateSettings,
                    modeCBreadth: e.target.checked,
                  })
                }
              />
              <span>
                Mode-C Breadth: auto-ack non-perimeter destinations in YOLO (caps &amp; privileged
                gates still bind)
              </span>
            </label>

            <div className="wallet-btn-row">
              <button type="button" className="action-btn" onClick={handleSavePolicy}>
                Save Policy Caps
              </button>
            </div>
            {policySavedNote && <p className="diag-note is-highlight">{policySavedNote}</p>}
          </div>
        </div>
      )}
    </aside>
  );
}
