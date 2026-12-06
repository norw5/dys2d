import { useEffect, useMemo, useRef, useState } from "react";
import type { Address } from "viem";
import {
  encodeChoEnter,
  encodeChoaPlay,
  encodeCreateLau,
  encodeSetUsername,
  encodeStartYue,
  loadActionAbi,
  readPendingLauUsername,
} from "@/core/chain/actions";
import { EXPLORER_BASE, EXPLORER_TX, addr } from "@/core/chain/addresses";
import { makeResilientReadClient } from "@/core/chain/client";
import type { GateApi } from "@/core/chain/GateContext";
import {
  USERNAME_MAX_BYTES,
  usernameError,
  type PlayerSnapshotState,
} from "@/core/chain/identity";
import {
  captureCreatedLau,
  clearPendingLau,
  decodeNewLauPreview,
  setPendingLau,
  usePendingLau,
} from "@/core/chain/pendingLau";
import type { GateOutcome } from "@/core/chain/txGate";
import type { WalletApi } from "@/core/wallet/WalletContext";
import { shortWallet } from "@/net/proto";

interface OnboardingModalProps {
  readonly open: boolean;
  readonly rpcUrl: string;
  readonly wallet: WalletApi;
  readonly gate: GateApi;
  readonly identityState: PlayerSnapshotState;
  readonly onOpenWallet: () => void;
  readonly onClose: () => void;
}

type StepId = "lau" | "username" | "yue" | "register";

interface StepFeedback {
  readonly tone: "info" | "ok" | "warn";
  readonly text: string;
  readonly txHash?: string;
}

function utf8Bytes(s: string): number {
  return new TextEncoder().encode(s).length;
}

/**
 * Native top-layer `<dialog>` Guided Dysnomia Onboarding Wizard (`modern-web-guidance` compliant):
 *  1. Forge LAU  — `LAUFactory.New(name, symbol)` (captures & persists `pendingLau` automatically)
 *  2. Username   — `LAU.Username(string)` (strict `≤ 12` UTF-8 bytes)
 *  3. Open YUE   — `SEI.Start(LAU, name, symbol)`
 *  4. Activate   — `CHOA.Play(LAU)` (writes CHO wallet→LAU mapping + mints first YUE clearing ZeroHoldings)
 *
 * Every single transaction flows DRYRUN-first through `txGate` (`AGENTS.md` §3.13).
 */
export function OnboardingModal({
  open,
  rpcUrl,
  wallet,
  gate,
  identityState,
  onOpenWallet,
  onClose,
}: OnboardingModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const client = useMemo(() => makeResilientReadClient(rpcUrl), [rpcUrl]);

  const account = wallet.account;
  const snap = identityState.snapshot;
  const pending = usePendingLau(account);

  const [lauName, setLauName] = useState("Dysnomian");
  const [lauSymbol, setLauSymbol] = useState("DYS");
  const [usernameDraft, setUsernameDraft] = useState("");
  const [usernameTouched, setUsernameTouched] = useState(false);
  const [yueName, setYueName] = useState("Dysnomian Yue");
  const [yueSymbol, setYueSymbol] = useState("YUE");
  const [manualLauInput, setManualLauInput] = useState("");
  const [pendingUsername, setPendingUsername] = useState<string | null>(null);
  const [busyStep, setBusyStep] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<StepFeedback | null>(null);

  // Sync native `<dialog>` top layer
  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open]);

  // Progressive-enhancement outside-click light dismiss where `closedby` is unsupported
  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg || "closedBy" in HTMLDialogElement.prototype) return;
    const outside = (e: PointerEvent) => {
      const r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    const onDown = (e: PointerEvent) => {
      pressedOutside = outside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && outside(e) && dlg.open) dlg.close();
      pressedOutside = false;
    };
    dlg.addEventListener("pointerdown", onDown);
    dlg.addEventListener("pointerup", onUp);
    return () => {
      dlg.removeEventListener("pointerdown", onDown);
      dlg.removeEventListener("pointerup", onUp);
    };
  }, []);

  // Automatically drop pendingLau carriage once PulseChain discovery resolves `snap.lau`
  useEffect(() => {
    if (account && snap?.lau && pending) {
      clearPendingLau(account);
    }
  }, [account, snap?.lau, pending]);

  // Probe live `LAU.Username()` directly on a pre-registration `pendingLau`
  useEffect(() => {
    if (!open || snap?.lau || !pending?.lau) {
      setPendingUsername(null);
      return;
    }
    let cancelled = false;
    void readPendingLauUsername(client, pending.lau).then((u) => {
      if (!cancelled) setPendingUsername(u);
    });
    return () => {
      cancelled = true;
    };
  }, [open, client, snap?.lau, pending?.lau]);

  const effectiveLau: Address | null = snap?.lau ?? pending?.lau ?? null;
  const effectiveUsername: string | null = snap?.username ?? pendingUsername ?? null;

  const doneLau = effectiveLau !== null;
  const doneUsername = effectiveUsername !== null && effectiveUsername !== "";
  const doneYue = snap?.yue !== null && snap?.yue !== undefined;
  const doneRegister = snap?.lau !== null && snap?.lau !== undefined && doneYue;
  const completedCount = [doneLau, doneUsername, doneYue, doneRegister].filter(Boolean).length;

  const userBytes = utf8Bytes(usernameDraft);
  const userErr = usernameTouched ? usernameError(usernameDraft) : null;

  const handleClose = () => {
    if (dialogRef.current) dialogRef.current.returnValue = "";
    onClose();
  };

  const handleSaveManualLau = () => {
    if (!account) return;
    const clean = manualLauInput.trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(clean)) {
      setFeedback({ tone: "warn", text: "Enter a valid 0x… LAU contract address." });
      return;
    }
    setPendingLau(account, clean as Address, null);
    setManualLauInput("");
    setFeedback({ tone: "ok", text: `Carrying pending LAU ${shortWallet(clean)}.` });
  };

  const formatGateResult = (
    out: GateOutcome | { readonly status: "no-signer" },
    title: string,
  ): StepFeedback => {
    if (out.status === "no-signer") {
      return { tone: "warn", text: "No active signer — connect Mode A or unlock Mode B vault." };
    }
    if (out.status === "denied") {
      return { tone: "warn", text: `${title} denied by policy: ${out.reasons.join("; ")}` };
    }
    if (out.status === "sim-failed") {
      const e = out.envelope.sim?.error;
      return {
        tone: "warn",
        text: `${title} DRYRUN reverted: ${e?.decoded ?? e?.message ?? "reverted"}${e?.hint ? ` — ${e.hint}` : ""}`,
      };
    }
    if (out.status === "aborted") {
      return { tone: "info", text: `${title} cancelled (${out.reason}).` };
    }
    return {
      tone: out.receipt?.status === "reverted" ? "warn" : "ok",
      text: out.receipt
        ? `${title} ${out.receipt.status} in block ${out.receipt.blockNumber?.toString() ?? "—"}.`
        : `${title} broadcast (${out.receiptError ?? "confirming…"}).`,
      txHash: out.txHash,
    };
  };

  const runStep = async (step: StepId | "bind", sendNow: boolean) => {
    if (!account) {
      handleClose();
      onOpenWallet();
      return;
    }

    setBusyStep(step);
    setFeedback(null);
    try {
      if (step === "lau") {
        const nm = lauName.trim();
        const sym = lauSymbol.trim().toUpperCase();
        if (!nm || !sym) {
          setFeedback({ tone: "warn", text: "Enter both a LAU name and symbol first." });
          return;
        }
        const abi = await loadActionAbi("LAUFactory.json");
        const req = {
          to: addr("LAUFactory"),
          data: encodeCreateLau(nm, sym),
          account,
          ...(abi ? { abi } : {}),
          meta: { source: "manual" as const, label: `${sendNow ? "Forge" : "DRYRUN"} LAUFactory.New(${nm}, ${sym})` },
        };
        if (!sendNow) {
          const env = await gate.dryRun(req);
          const pred = env.sim?.ok ? decodeNewLauPreview(env.sim.result) : null;
          setFeedback(
            env.sim?.ok
              ? {
                  tone: "ok",
                  text: `DRYRUN PASS · gas ~${env.sim.gas?.toLocaleString() ?? "—"}${pred ? ` · predicted LAU ${shortWallet(pred)}` : ""}`,
                }
              : {
                  tone: "warn",
                  text: `DRYRUN REVERT: ${env.sim?.error?.decoded ?? env.sim?.error?.message ?? "reverted"}`,
                },
          );
          return;
        }
        const out = await gate.send(req);
        if (out.status === "sent") {
          const created = captureCreatedLau(out, addr("LAUFactory"));
          if (created) {
            setPendingLau(account, created, out.txHash);
            setFeedback({
              tone: "ok",
              text: `Forged LAU ${shortWallet(created)} (carried as pending until CHOA.Play registers it). Proceed to Step 2!`,
              txHash: out.txHash,
            });
          } else {
            setFeedback({
              tone: "info",
              text: "LAUFactory.New sent, but the new LAU address wasn't found in logs — inspect tx on Scan and paste it below if needed.",
              txHash: out.txHash,
            });
          }
          identityState.refresh();
        } else {
          setFeedback(formatGateResult(out, "Forge LAU"));
        }
        return;
      }

      if (!effectiveLau) {
        setFeedback({ tone: "warn", text: "Forge your LAU in Step 1 first (or paste an existing LAU address)." });
        return;
      }

      if (step === "username") {
        setUsernameTouched(true);
        const err = usernameError(usernameDraft);
        if (err !== null) {
          setFeedback({ tone: "warn", text: `Username invalid: ${err}` });
          return;
        }
        const abi = await loadActionAbi("LAU.json");
        const req = {
          to: effectiveLau,
          data: encodeSetUsername(usernameDraft),
          account,
          ...(abi ? { abi } : {}),
          meta: { source: "manual" as const, label: `${sendNow ? "Set" : "DRYRUN"} LAU.Username("${usernameDraft}")` },
        };
        if (!sendNow) {
          const env = await gate.dryRun(req);
          setFeedback(
            env.sim?.ok
              ? { tone: "ok", text: `DRYRUN PASS · gas ~${env.sim.gas?.toLocaleString() ?? "—"} · ready to name LAU` }
              : { tone: "warn", text: `DRYRUN REVERT: ${env.sim?.error?.decoded ?? env.sim?.error?.message ?? "reverted"}` },
          );
          return;
        }
        const out = await gate.send(req);
        setFeedback(formatGateResult(out, `LAU.Username("${usernameDraft}")`));
        if (out.status === "sent") {
          const u = await readPendingLauUsername(client, effectiveLau);
          if (u) setPendingUsername(u);
          identityState.refresh();
        }
        return;
      }

      if (step === "yue") {
        const yn = yueName.trim() || `${effectiveUsername || lauName.trim() || "Dysnomian"} Yue`;
        const ys = yueSymbol.trim().toUpperCase() || "YUE";
        const abi = await loadActionAbi("SEI.json");
        const req = {
          to: addr("SEI"),
          data: encodeStartYue(effectiveLau, yn, ys),
          account,
          ...(abi ? { abi } : {}),
          meta: { source: "manual" as const, label: `${sendNow ? "Open" : "DRYRUN"} SEI.Start(${yn}, ${ys})` },
        };
        if (!sendNow) {
          const env = await gate.dryRun(req);
          setFeedback(
            env.sim?.ok
              ? { tone: "ok", text: `DRYRUN PASS · gas ~${env.sim.gas?.toLocaleString() ?? "—"} · ready to open YUE` }
              : {
                  tone: "warn",
                  text: `DRYRUN REVERT: ${env.sim?.error?.decoded ?? env.sim?.error?.message ?? "reverted"}${env.sim?.error?.hint ? ` — ${env.sim.error.hint}` : ""}`,
                },
          );
          return;
        }
        const out = await gate.send(req);
        setFeedback(formatGateResult(out, "SEI.Start (Open YUE)"));
        if (out.status === "sent") identityState.refresh();
        return;
      }

      if (step === "register") {
        const abi = await loadActionAbi("CHOA.json");
        const req = {
          to: addr("CHOA"),
          data: encodeChoaPlay(effectiveLau),
          account,
          ...(abi ? { abi } : {}),
          meta: { source: "manual" as const, label: `${sendNow ? "Activate" : "DRYRUN"} CHOA.Play(LAU)` },
        };
        if (!sendNow) {
          const env = await gate.dryRun(req);
          setFeedback(
            env.sim?.ok
              ? { tone: "ok", text: `DRYRUN PASS · gas ~${env.sim.gas?.toLocaleString() ?? "—"} · ready to register & mint first YUE` }
              : {
                  tone: "warn",
                  text: `DRYRUN REVERT: ${env.sim?.error?.decoded ?? env.sim?.error?.message ?? "reverted"}${env.sim?.error?.hint ? ` — ${env.sim.error.hint}` : ""}`,
                },
          );
          return;
        }
        const out = await gate.send(req);
        setFeedback(formatGateResult(out, "CHOA.Play (Register & Activate)"));
        if (out.status === "sent") identityState.refresh();
        return;
      }

      // Optional CHO.Enter(LAU) recovery helper
      const choAbi = await loadActionAbi("CHO.json");
      const req = {
        to: addr("CHO"),
        data: encodeChoEnter(effectiveLau),
        account,
        ...(choAbi ? { abi: choAbi } : {}),
        meta: { source: "manual" as const, label: `${sendNow ? "Bind" : "DRYRUN"} CHO.Enter(LAU)` },
      };
      if (!sendNow) {
        const env = await gate.dryRun(req);
        setFeedback(
          env.sim?.ok
            ? { tone: "ok", text: `CHO.Enter DRYRUN PASS · gas ~${env.sim.gas?.toLocaleString() ?? "—"}` }
            : { tone: "warn", text: `CHO.Enter DRYRUN REVERT: ${env.sim?.error?.decoded ?? env.sim?.error?.message ?? "reverted"}` },
        );
      } else {
        const out = await gate.send(req);
        setFeedback(formatGateResult(out, "CHO.Enter (Bind LAU)"));
        if (out.status === "sent") identityState.refresh();
      }
    } catch (err) {
      setFeedback({ tone: "warn", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusyStep(null);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="onboarding-dialog"
      aria-labelledby="onboarding-title"
      closedby="any"
      onClose={handleClose}
    >
      <div className="onboarding-shell">
        <header className="explorer-head">
          <div>
            <span className="explorer-eyebrow mono">
              ENTER THE VOID · ON-CHAIN IDENTITY ({completedCount}/4 COMPLETE)
            </span>
            <h1 id="onboarding-title" className="explorer-title">
              Guided Dysnomia Onboarding
            </h1>
          </div>
          <div className="explorer-head-actions">
            <button
              type="button"
              className="mini-pill-btn"
              onClick={() => identityState.refresh()}
              disabled={identityState.loading}
            >
              {identityState.loading ? "…" : "↻ Re-read Chain"}
            </button>
            <button
              type="button"
              className="icon-close"
              onClick={handleClose}
              aria-label="Close Onboarding"
            >
              ×
            </button>
          </div>
        </header>

        <div className="onboarding-body">
          {!account ? (
            <div className="gate-subcard">
              <p className="diag-note">
                Connect a browser wallet (Mode A) or create/unlock an encrypted local vault (Mode B)
                to forge your LAU, set your Username, open your YUE vault, and activate on PulseChain.
              </p>
              <div className="desk-action-row">
                <button
                  type="button"
                  className="action-btn"
                  autoFocus
                  onClick={() => {
                    handleClose();
                    onOpenWallet();
                  }}
                >
                  Open Wallet &amp; Vault →
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="onboarding-summary mono">
                <span>Wallet: {shortWallet(account)}</span>
                <span>
                  LAU:{" "}
                  {snap?.lau ? (
                    <a
                      href={`${EXPLORER_BASE}${snap.lau}`}
                      target="_blank"
                      rel="noreferrer"
                      className="tx-link"
                    >
                      {shortWallet(snap.lau)} (registered)
                    </a>
                  ) : pending?.lau ? (
                    <span className="onb-pending-tag">{shortWallet(pending.lau)} (pending)</span>
                  ) : (
                    "None"
                  )}
                </span>
                <span>YUE: {snap?.yue ? shortWallet(snap.yue) : "None"}</span>
              </div>

              <ol className="onb-step-list">
                {/* STEP 1: FORGE LAU */}
                <li className={doneLau ? "onb-step is-done" : "onb-step"}>
                  <div className="onb-step-head">
                    <div>
                      <span className="onb-step-num mono">STEP 1</span>
                      <h2 className="onb-step-title">Forge Your LAU Account Token</h2>
                    </div>
                    <span className={doneLau ? "auth-badge is-ok" : "auth-badge"}>
                      {snap?.lau ? "✓ REGISTERED" : pending?.lau ? "✓ FORGED (PENDING)" : "TODO"}
                    </span>
                  </div>
                  <p className="onb-step-code mono">LAUFactory.New(string name, string symbol)</p>
                  <p className="onb-step-copy">
                    Deploys your permanent on-chain identity token and assigns your Soul &amp; Aura.
                  </p>
                  {!doneLau && (
                    <div className="onb-form-row">
                      <label className="policy-field">
                        <span>LAU Token Name</span>
                        <input
                          type="text"
                          className="atelier-input"
                          value={lauName}
                          onChange={(e) => setLauName(e.target.value)}
                          maxLength={32}
                          autoFocus
                        />
                      </label>
                      <label className="policy-field">
                        <span>Symbol</span>
                        <input
                          type="text"
                          className="atelier-input mono"
                          value={lauSymbol}
                          onChange={(e) => setLauSymbol(e.target.value)}
                          maxLength={10}
                        />
                      </label>
                    </div>
                  )}
                  <div className="onb-step-actions">
                    <button
                      type="button"
                      className="mini-pill-btn"
                      disabled={busyStep !== null || doneLau}
                      onClick={() => void runStep("lau", false)}
                    >
                      DRYRUN
                    </button>
                    <button
                      type="button"
                      className="mini-pill-btn is-primary"
                      disabled={busyStep !== null || doneLau}
                      onClick={() => void runStep("lau", true)}
                    >
                      {busyStep === "lau" ? "TxGate…" : doneLau ? "Done" : "Forge LAU (txGate)"}
                    </button>
                  </div>
                </li>

                {/* STEP 2: SET USERNAME */}
                <li className={doneUsername ? "onb-step is-done" : "onb-step"}>
                  <div className="onb-step-head">
                    <div>
                      <span className="onb-step-num mono">STEP 2</span>
                      <h2 className="onb-step-title">Set Your On-Chain Username</h2>
                    </div>
                    <span className={doneUsername ? "auth-badge is-ok" : "auth-badge"}>
                      {doneUsername ? `✓ ${effectiveUsername}` : "REQUIRED ≤ 12B"}
                    </span>
                  </div>
                  <p className="onb-step-code mono">LAU.Username(string) — max 12 UTF-8 bytes</p>
                  <p className="onb-step-copy">
                    Required before opening a YUE or speaking on-chain. Also derives your deterministic creature head!
                  </p>
                  <div className="onb-form-row">
                    <label className="policy-field" htmlFor="onb-username-input">
                      <span>
                        Username ({userBytes}/{USERNAME_MAX_BYTES} bytes)
                      </span>
                      <input
                        id="onb-username-input"
                        type="text"
                        className="atelier-input mono"
                        value={usernameDraft}
                        onChange={(e) => setUsernameDraft(e.target.value)}
                        onBlur={() => setUsernameTouched(true)}
                        placeholder={effectiveUsername ?? "e.g. StarWalker"}
                        aria-invalid={userErr !== null}
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
                      />
                    </label>
                  </div>
                  {userErr && <p className="diag-note is-warn">{userErr}</p>}
                  <div className="onb-step-actions">
                    <button
                      type="button"
                      className="mini-pill-btn"
                      disabled={busyStep !== null || !doneLau}
                      onClick={() => void runStep("username", false)}
                    >
                      DRYRUN
                    </button>
                    <button
                      type="button"
                      className="mini-pill-btn is-primary"
                      disabled={busyStep !== null || !doneLau}
                      onClick={() => void runStep("username", true)}
                    >
                      {busyStep === "username"
                        ? "TxGate…"
                        : doneUsername
                          ? "Rename (txGate)"
                          : "Set Username (txGate)"}
                    </button>
                  </div>
                </li>

                {/* STEP 3: OPEN YUE VAULT */}
                <li className={doneYue ? "onb-step is-done" : "onb-step"}>
                  <div className="onb-step-head">
                    <div>
                      <span className="onb-step-num mono">STEP 3</span>
                      <h2 className="onb-step-title">Open Your YUE Scoreboard Vault</h2>
                    </div>
                    <span className={doneYue ? "auth-badge is-ok" : "auth-badge"}>
                      {doneYue ? `✓ ${snap?.yueSymbol ?? "OPEN"}` : "TODO"}
                    </span>
                  </div>
                  <p className="onb-step-code mono">SEI.Start(address LAU, string name, string symbol)</p>
                  <p className="onb-step-copy">
                    Deploys your YUE vault holding your Hypobar &amp; Epibar towers across all 942 territories.
                  </p>
                  {!doneYue && (
                    <div className="onb-form-row">
                      <label className="policy-field">
                        <span>YUE Vault Name</span>
                        <input
                          type="text"
                          className="atelier-input"
                          value={yueName}
                          onChange={(e) => setYueName(e.target.value)}
                          maxLength={32}
                        />
                      </label>
                      <label className="policy-field">
                        <span>Symbol</span>
                        <input
                          type="text"
                          className="atelier-input mono"
                          value={yueSymbol}
                          onChange={(e) => setYueSymbol(e.target.value)}
                          maxLength={10}
                        />
                      </label>
                    </div>
                  )}
                  <div className="onb-step-actions">
                    <button
                      type="button"
                      className="mini-pill-btn"
                      disabled={busyStep !== null || !doneLau || doneYue}
                      onClick={() => void runStep("yue", false)}
                    >
                      DRYRUN
                    </button>
                    <button
                      type="button"
                      className="mini-pill-btn is-primary"
                      disabled={busyStep !== null || !doneLau || doneYue}
                      onClick={() => void runStep("yue", true)}
                    >
                      {busyStep === "yue" ? "TxGate…" : doneYue ? "Done" : "Start YUE (txGate)"}
                    </button>
                  </div>
                </li>

                {/* STEP 4: REGISTER & ACTIVATE (`CHOA.Play`) */}
                <li className={doneRegister ? "onb-step is-done" : "onb-step"}>
                  <div className="onb-step-head">
                    <div>
                      <span className="onb-step-num mono">STEP 4</span>
                      <h2 className="onb-step-title">Register Wallet &amp; Activate Play</h2>
                    </div>
                    <span className={doneRegister ? "auth-badge is-ok" : "auth-badge"}>
                      {doneRegister ? "✓ ACTIVE" : "FINAL STEP"}
                    </span>
                  </div>
                  <p className="onb-step-code mono">CHOA.Play(address LAU)</p>
                  <p className="onb-step-copy">
                    Registers your wallet → LAU mapping in CHO and mints your first YUE token so{" "}
                    <code>ZeroHoldings</code> stops blocking <code>Su</code> and <code>Beat</code>.
                  </p>
                  <div className="onb-step-actions">
                    <button
                      type="button"
                      className="mini-pill-btn"
                      disabled={busyStep !== null || !doneLau}
                      onClick={() => void runStep("register", false)}
                    >
                      DRYRUN Play
                    </button>
                    <button
                      type="button"
                      className="mini-pill-btn is-primary"
                      disabled={busyStep !== null || !doneLau}
                      onClick={() => void runStep("register", true)}
                    >
                      {busyStep === "register" ? "TxGate…" : "Run CHOA.Play (txGate)"}
                    </button>
                    {pending?.lau && !snap?.lau && (
                      <button
                        type="button"
                        className="mini-pill-btn"
                        disabled={busyStep !== null}
                        onClick={() => void runStep("bind", true)}
                        title="Optional direct CHO.Enter(LAU) registration"
                      >
                        CHO.Enter
                      </button>
                    )}
                  </div>
                </li>
              </ol>

              {/* Recovery: paste an existing pre-registration LAU address */}
              {!snap?.lau && (
                <div className="onb-recover-box">
                  <span className="micro-label">Already forged a LAU in another session?</span>
                  <div className="diag-controls">
                    <input
                      type="text"
                      className="atelier-input mono"
                      value={manualLauInput}
                      onChange={(e) => setManualLauInput(e.target.value)}
                      placeholder="Paste existing 0x… LAU address"
                      aria-label="Paste existing LAU address"
                    />
                    <button type="button" className="mini-pill-btn" onClick={handleSaveManualLau}>
                      Attach LAU
                    </button>
                    {pending && (
                      <button
                        type="button"
                        className="mini-pill-btn is-danger-pill"
                        onClick={() => clearPendingLau(account)}
                      >
                        Clear Pending
                      </button>
                    )}
                  </div>
                </div>
              )}

              {feedback && (
                <div className={`desk-feedback is-${feedback.tone}`} role="status" aria-live="polite">
                  <div className="desk-feedback-head mono">
                    <span>{feedback.text}</span>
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
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </dialog>
  );
}
