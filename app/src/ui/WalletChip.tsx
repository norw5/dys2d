import { useState } from "react";
import { pulsechain } from "@/core/chain/client";
import type { GateApi } from "@/core/chain/GateContext";
import {
  fmtCompactWei,
  triTotal,
  type PlayerSnapshotState,
} from "@/core/chain/identity";
import type { WalletApi } from "@/core/wallet/WalletContext";
import type { NetStatus } from "@/net/client";
import { shortWallet } from "@/net/proto";
import { NetNames, type LauNameRecord } from "@/world/lauNames";

type WalletTab = "A" | "B" | "C";

interface WalletChipButtonProps {
  readonly wallet: WalletApi;
  readonly signedInWallet: string;
  readonly lauRecord: LauNameRecord | null;
  readonly isOpen: boolean;
  readonly onClick: () => void;
}

/** Top-right Wallet Identity Chip (`Connect` or `<LAU> · 0x18f6…3111` + Mode pill). */
export function WalletChipButton({
  wallet,
  signedInWallet,
  lauRecord,
  isOpen,
  onClick,
}: WalletChipButtonProps) {
  const addrLower = wallet.account?.toLowerCase() ?? "";
  const isSignedIn = signedInWallet !== "" && signedInWallet === addrLower;
  const label =
    addrLower !== "" ? NetNames.tag(addrLower, false, lauRecord) : "Connect";

  const cls = [
    "atelier-glass",
    "wallet-chip",
    isOpen ? "is-active" : "",
    isSignedIn ? "is-signed-in" : "",
    wallet.yolo ? "is-yolo" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <button
      type="button"
      className={cls}
      onClick={onClick}
      aria-expanded={isOpen}
      title={
        wallet.yolo
          ? `Mode C (YOLO) active · ${label}`
          : isSignedIn
            ? `Signed in on server as ${label} (${wallet.providerLabel})`
            : addrLower !== ""
              ? `Wallet active (${label}) — click for Vault, Identity & Server Sign-In`
              : "Connect browser wallet (Mode A) or create/unlock local vault (Mode B)"
      }
    >
      <span
        className={
          wallet.yolo
            ? "status-orb orb-yolo"
            : isSignedIn
              ? "status-orb orb-online"
              : addrLower !== ""
                ? "status-orb orb-connecting"
                : "status-orb orb-guest"
        }
      />
      <span className={addrLower !== "" ? "wallet-chip-label mono" : "wallet-chip-label"}>
        {label}
      </span>
      {addrLower !== "" && (
        <span className={wallet.yolo ? "wallet-mode-pill is-yolo mono" : "wallet-mode-pill mono"}>
          {wallet.yolo ? "YOLO" : wallet.mode}
        </span>
      )}
    </button>
  );
}

interface WalletPopoverProps {
  readonly wallet: WalletApi;
  readonly gate: GateApi;
  readonly identityState: PlayerSnapshotState;
  readonly signedInWallet: string;
  readonly signing: boolean;
  readonly authError: string;
  readonly netStatus: NetStatus;
  readonly onlineEnabled: boolean;
  readonly lauRecord: LauNameRecord | null;
  readonly onSignInServer: () => void;
  readonly onSignOutServer: () => void;
  readonly onToggleOnline: () => void;
  readonly onOpenGateDrawer: () => void;
  readonly onOpenOnboarding?: () => void;
  readonly onClose: () => void;
}

/**
 * Full Pixel Atelier 3-Mode Wallet Popover:
 *  - Mode A: EIP-6963 / injected browser wallet
 *  - Mode B: Local AES-GCM-256 PBKDF2 IndexedDB Vault (`vault:player`) — Create / Import / Unlock / Lock / Export / Wipe
 *  - Mode C: YOLO (explicit `"DANGERS"` confirmation + dev-only `.env` quick-load via `virtual:dys-dev-env`)
 *  - Unified Game-Server Sign-In (`C_AUTH`) across ALL 3 modes via `wallet.signMessage`!
 *  - Real-time PulseChain Identity & Holdings summary (`PLS`, `AFFECTION`, `LAU`/`Saat`, `YUE`,
 *    `Fornax`, `Eris`, `Tethys`, `Fomalhaute`, `CROWS` bouncer, `WITHOUT` ban alert).
 */
export function WalletPopover({
  wallet,
  gate,
  identityState,
  signedInWallet,
  signing,
  authError,
  netStatus,
  onlineEnabled,
  lauRecord,
  onSignInServer,
  onSignOutServer,
  onToggleOnline,
  onOpenGateDrawer,
  onOpenOnboarding,
  onClose,
}: WalletPopoverProps) {
  const [tab, setTab] = useState<WalletTab>(wallet.yolo ? "C" : wallet.mode);
  const [vaultView, setVaultView] = useState<"unlock" | "import" | "create">(
    wallet.hasVault ? "unlock" : "create",
  );
  const [generated, setGenerated] = useState<{
    readonly privateKey: `0x${string}`;
    readonly address: `0x${string}`;
  } | null>(null);
  const [keyInput, setKeyInput] = useState("");
  const [passInput, setPassInput] = useState("");
  const [memoryOnlyCheck, setMemoryOnlyCheck] = useState(false);
  const [unlockPass, setUnlockPass] = useState("");
  const [yoloConfirm, setYoloConfirm] = useState("");
  const [vaultBusy, setVaultBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [localNote, setLocalNote] = useState<string | null>(null);

  const activeAddr = wallet.account?.toLowerCase() ?? "";
  const isSignedIn = signedInWallet !== "" && signedInWallet === activeAddr;
  const snap = identityState.snapshot;

  const handleCreateGenerate = () => {
    setLocalError(null);
    setLocalNote(null);
    const pair = wallet.generateKey();
    setGenerated(pair);
    setKeyInput(pair.privateKey);
  };

  const handleImportOrSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setLocalNote(null);
    setVaultBusy(true);
    try {
      const targetKey = vaultView === "create" && generated ? generated.privateKey : keyInput;
      await wallet.importKey(targetKey, memoryOnlyCheck ? null : passInput);
      setKeyInput("");
      setPassInput("");
      setGenerated(null);
      setLocalNote(
        memoryOnlyCheck
          ? "Loaded in session memory only (auto-locks on inactivity or reload)."
          : "Encrypted with AES-GCM-256 into IndexedDB (vault:player).",
      );
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setVaultBusy(false);
    }
  };

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setLocalNote(null);
    setVaultBusy(true);
    try {
      await wallet.unlockVault(unlockPass);
      setUnlockPass("");
      setLocalNote("Vault unlocked for this session.");
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setVaultBusy(false);
    }
  };

  const handleExportEncrypted = async () => {
    setLocalError(null);
    const json = await wallet.exportVaultJson();
    if (!json) {
      setLocalError("No encrypted vault found to export.");
      return;
    }
    try {
      await navigator.clipboard.writeText(json);
      setLocalNote("Encrypted ciphertext backup copied to clipboard.");
    } catch {
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `dys2d-vault-player-${wallet.vaultAddress?.slice(0, 8) ?? "backup"}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setLocalNote("Encrypted vault JSON downloaded.");
    }
  };

  const handleWipeVault = async () => {
    setLocalError(null);
    await wallet.deleteVault();
    onSignOutServer();
    setVaultView("create");
    setLocalNote("Encrypted vault wiped from IndexedDB.");
  };

  const handleEnterYolo = (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    if (!wallet.enterYolo(yoloConfirm)) {
      setLocalError('Unlock a local key first and type exact confirmation "DANGERS".');
      return;
    }
    setYoloConfirm("");
    setLocalNote("Mode C (YOLO) active — policy caps remain strictly enforced.");
  };

  return (
    <section
      className="atelier-popover wallet-popover wallet-popover-v2"
      aria-label="Dual-Wallet, Vault and Game Server Identity"
    >
      <header className="popover-head">
        <div>
          <h2 className="popover-title">Wallet &amp; Identity</h2>
          <p className="popover-sub">
            Mode A Browser · Mode B AES-GCM Vault · Mode C YOLO
          </p>
        </div>
        <button type="button" className="icon-close" onClick={onClose} aria-label="Close wallet">
          ×
        </button>
      </header>

      {/* 3-Mode Selector Tabs */}
      <div className="wallet-mode-tabs" role="tablist" aria-label="Wallet signing mode">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "A"}
          className={tab === "A" ? "wallet-mode-tab is-active" : "wallet-mode-tab"}
          onClick={() => {
            setTab("A");
            if (wallet.mode !== "A") wallet.setMode("A");
          }}
        >
          Mode A · Browser
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "B"}
          className={tab === "B" ? "wallet-mode-tab is-active" : "wallet-mode-tab"}
          onClick={() => {
            setTab("B");
            if (wallet.mode === "A") wallet.setMode("B");
          }}
        >
          Mode B · Vault
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "C"}
          className={
            tab === "C"
              ? "wallet-mode-tab is-active is-yolo-tab"
              : "wallet-mode-tab is-yolo-tab"
          }
          onClick={() => setTab("C")}
        >
          Mode C · YOLO
        </button>
      </div>

      {/* MODE A — EIP-6963 BROWSER WALLET */}
      {tab === "A" && (
        <div className="wallet-section">
          <div className="diag-row-head">
            <span className="micro-label">Detected Browser Wallets</span>
            <button
              type="button"
              className="mini-pill-btn"
              onClick={() => wallet.refreshProviders()}
            >
              ↻ Probe
            </button>
          </div>
          {wallet.accountA ? (
            <div className="wallet-connected-card">
              <div className="wallet-connected-head">
                <span className="wallet-connected-name">
                  {NetNames.shown(wallet.accountA.toLowerCase(), lauRecord)}
                </span>
                <span className="tier-badge">
                  {wallet.connected?.name ?? "Browser"} ·{" "}
                  {wallet.chainIdA === pulsechain.id ? "PLS 369" : `Chain ${wallet.chainIdA ?? "?"}`}
                </span>
              </div>
              <div className="wallet-connected-addr mono">{wallet.accountA}</div>
              <div className="wallet-btn-row">
                <button
                  type="button"
                  className="action-btn is-muted"
                  onClick={() => {
                    wallet.disconnectA();
                    onSignOutServer();
                  }}
                >
                  Disconnect Browser Wallet
                </button>
              </div>
            </div>
          ) : wallet.providers.length === 0 ? (
            <p className="wallet-empty-note">
              No EIP-6963 or injected wallet detected. Switch to <strong>Mode B · Vault</strong> to
              create or unlock a local encrypted PulseChain wallet right in your browser!
            </p>
          ) : (
            <div className="wallet-list">
              {wallet.providers.map((w) => (
                <button
                  key={w.info.rdns + w.info.uuid}
                  type="button"
                  className="wallet-option-btn"
                  onClick={() => void wallet.connectProvider(w)}
                >
                  {w.info.icon !== "" ? (
                    <img
                      src={w.info.icon}
                      alt=""
                      className="wallet-option-icon"
                      width={20}
                      height={20}
                    />
                  ) : (
                    <span className="wallet-option-fallback mono">W</span>
                  )}
                  <span className="wallet-option-name">{w.info.name}</span>
                  <span className="wallet-option-tag mono">
                    {w.source === "eip6963" ? "EIP-6963" : "INJECTED"}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* MODE B — LOCAL AES-GCM-256 VAULT (`vault:player`) */}
      {tab === "B" && (
        <div className="wallet-section">
          {wallet.unlocked && wallet.accountB ? (
            <div className="wallet-connected-card">
              <div className="wallet-connected-head">
                <span className="wallet-connected-name">
                  {NetNames.shown(wallet.accountB.toLowerCase(), lauRecord)}
                </span>
                <span className="tier-badge">{wallet.providerLabel}</span>
              </div>
              <div className="wallet-connected-addr mono">{wallet.accountB}</div>
              <p className="wallet-auth-copy">
                {wallet.memoryOnly
                  ? "Key lives in RAM only (cleared on reload or 10 min idle)."
                  : "Stored encrypted in IndexedDB key vault:player (AES-GCM-256 · 600k PBKDF2)."}
              </p>
              <div className="wallet-btn-row">
                <button
                  type="button"
                  className="action-btn is-muted"
                  onClick={() => {
                    wallet.lock();
                    onSignOutServer();
                  }}
                >
                  Lock Now
                </button>
                {wallet.hasVault && (
                  <>
                    <button
                      type="button"
                      className="mini-pill-btn"
                      onClick={() => void handleExportEncrypted()}
                    >
                      Export Ciphertext
                    </button>
                    <button
                      type="button"
                      className="mini-pill-btn is-danger-pill"
                      onClick={() => void handleWipeVault()}
                    >
                      Wipe Vault
                    </button>
                  </>
                )}
              </div>
            </div>
          ) : (
            <div className="vault-card">
              <div className="vault-subtabs">
                {wallet.hasVault && (
                  <button
                    type="button"
                    className={vaultView === "unlock" ? "mini-pill-btn is-primary" : "mini-pill-btn"}
                    onClick={() => setVaultView("unlock")}
                  >
                    Unlock Vault
                  </button>
                )}
                <button
                  type="button"
                  className={vaultView === "create" ? "mini-pill-btn is-primary" : "mini-pill-btn"}
                  onClick={() => setVaultView("create")}
                >
                  Create Fresh
                </button>
                <button
                  type="button"
                  className={vaultView === "import" ? "mini-pill-btn is-primary" : "mini-pill-btn"}
                  onClick={() => setVaultView("import")}
                >
                  Import Key
                </button>
              </div>

              {vaultView === "unlock" && wallet.hasVault && (
                <form className="vault-form" onSubmit={(e) => void handleUnlock(e)}>
                  <p className="wallet-auth-copy mono">
                    Stored vault:player → {wallet.vaultAddress ? shortWallet(wallet.vaultAddress) : "—"}
                  </p>
                  <input
                    type="password"
                    className="atelier-input"
                    value={unlockPass}
                    onChange={(e) => setUnlockPass(e.target.value)}
                    placeholder="Vault passphrase"
                    autoComplete="current-password"
                    required
                  />
                  <div className="wallet-btn-row">
                    <button type="submit" className="action-btn" disabled={vaultBusy}>
                      {vaultBusy ? "Deriving key…" : "Unlock Vault"}
                    </button>
                    <button
                      type="button"
                      className="mini-pill-btn"
                      onClick={() => void handleExportEncrypted()}
                    >
                      Export
                    </button>
                    <button
                      type="button"
                      className="mini-pill-btn is-danger-pill"
                      onClick={() => void handleWipeVault()}
                    >
                      Wipe
                    </button>
                  </div>
                </form>
              )}

              {(vaultView === "create" || vaultView === "import") && (
                <form className="vault-form" onSubmit={(e) => void handleImportOrSave(e)}>
                  {vaultView === "create" ? (
                    <>
                      {!generated ? (
                        <button
                          type="button"
                          className="action-btn"
                          onClick={handleCreateGenerate}
                        >
                          Generate New PulseChain Key
                        </button>
                      ) : (
                        <div className="generated-key-box mono">
                          <span className="micro-label">Back up this private key before sealing!</span>
                          <div className="generated-addr">Addr: {generated.address}</div>
                          <code className="generated-priv">{generated.privateKey}</code>
                          <button
                            type="button"
                            className="mini-pill-btn"
                            onClick={() => {
                              void navigator.clipboard
                                .writeText(generated.privateKey)
                                .then(() => setLocalNote("Private key copied to clipboard."));
                            }}
                          >
                            Copy Private Key
                          </button>
                        </div>
                      )}
                    </>
                  ) : (
                    <input
                      type="password"
                      className="atelier-input mono"
                      value={keyInput}
                      onChange={(e) => setKeyInput(e.target.value)}
                      placeholder="0x… (64 hex chars private key)"
                      autoComplete="off"
                      required
                    />
                  )}

                  {(vaultView === "import" || generated !== null) && (
                    <>
                      <label className="tx-extra-ack">
                        <input
                          type="checkbox"
                          checked={memoryOnlyCheck}
                          onChange={(e) => setMemoryOnlyCheck(e.target.checked)}
                        />
                        <span>Session memory only (do not persist in IndexedDB)</span>
                      </label>
                      {!memoryOnlyCheck && (
                        <input
                          type="password"
                          className="atelier-input"
                          value={passInput}
                          onChange={(e) => setPassInput(e.target.value)}
                          placeholder="Encryption passphrase (min 8 chars)"
                          minLength={8}
                          autoComplete="new-password"
                          required
                        />
                      )}
                      <button type="submit" className="action-btn" disabled={vaultBusy}>
                        {vaultBusy
                          ? "Encrypting…"
                          : memoryOnlyCheck
                            ? "Load in Session Memory"
                            : "Encrypt & Unlock Vault"}
                      </button>
                    </>
                  )}
                </form>
              )}
            </div>
          )}
        </div>
      )}

      {/* MODE C — YOLO + DEV-ONLY `.env` QUICK-LOAD */}
      {tab === "C" && (
        <div className="wallet-section">
          {wallet.hasDevKey && (
            <div className="vault-card is-dev-card">
              <span className="micro-label">Dev Environment Key (virtual:dys-dev-env)</span>
              <p className="wallet-auth-copy">
                <code>DYS_DEV_PRIVKEY</code> detected in <code>app/.env</code> (stripped to{" "}
                <code>{"{}"}</code> in production builds).
              </p>
              <div className="wallet-btn-row">
                <button
                  type="button"
                  className="action-btn"
                  onClick={() => {
                    wallet.loadDevKey(false);
                    setLocalNote("Dev key loaded in Mode B (approval prompts ON).");
                  }}
                >
                  Load Dev Key (Mode B)
                </button>
                <button
                  type="button"
                  className="action-btn is-danger"
                  onClick={() => {
                    wallet.loadDevKey(true);
                    setLocalNote("Dev key loaded in Mode C (YOLO) — policy caps bound.");
                  }}
                >
                  Load in YOLO (Mode C)
                </button>
              </div>
            </div>
          )}

          {wallet.yolo ? (
            <div className="vault-card is-yolo-card">
              <div className="diag-row-head">
                <span className="micro-label">YOLO MODE ACTIVE</span>
                <span className="auth-badge is-err">PER-TX APPROVAL OFF</span>
              </div>
              <p className="wallet-auth-copy">
                Standard perimeter transactions send automatically after DRYRUN pass. Policy caps (
                {gate.counters.sessionTx}/{gate.policy.maxTxPerSession} tx) and privileged extra-acks
                remain enforced.
              </p>
              <button
                type="button"
                className="action-btn"
                onClick={() => {
                  wallet.exitYolo();
                  setTab("B");
                }}
              >
                Exit YOLO → Back to Mode B
              </button>
            </div>
          ) : (
            <form className="vault-form" onSubmit={handleEnterYolo}>
              <p className="wallet-auth-copy">
                Mode C skips per-action UI prompts on standard perimeter sends while keeping{" "}
                <strong>DRYRUN</strong> and <strong>PolicyConfig</strong> caps mandatory. Requires
                an unlocked Mode-B key and typing <code>DANGERS</code>.
              </p>
              <input
                type="text"
                className="atelier-input mono"
                value={yoloConfirm}
                onChange={(e) => setYoloConfirm(e.target.value)}
                placeholder='Type "DANGERS" to enable Mode C'
                disabled={!wallet.unlocked}
              />
              <button
                type="submit"
                className="action-btn is-danger"
                disabled={!wallet.unlocked || yoloConfirm.trim() !== "DANGERS"}
              >
                Enable YOLO (Mode C)
              </button>
            </form>
          )}
        </div>
      )}

      {/* LIVE PULSECHAIN IDENTITY & HOLDINGS (TRUTH CONTRACT) */}
      {wallet.account && (
        <div className="wallet-section">
          <div className="diag-row-head">
            <span className="micro-label">PulseChain Identity &amp; Holdings</span>
            <button
              type="button"
              className="mini-pill-btn"
              disabled={identityState.loading}
              onClick={() => identityState.refresh()}
            >
              {identityState.loading ? "…" : "↻"}
            </button>
          </div>

          {identityState.error && (
            <p className="diag-note is-warn">— {identityState.error}</p>
          )}

          {snap?.isBanned && (
            <div className="ban-alert mono">
              ⚠ WITHOUT HELD — Banned from QING.Join &amp; QING.Chat!
            </div>
          )}

          <div className="identity-stat-grid mono">
            <div className="id-stat">
              <span>PLS</span>
              <strong>
                {identityState.loading && !snap
                  ? "…"
                  : snap
                    ? fmtCompactWei(triTotal(snap.balances.pls))
                    : "—"}
              </strong>
            </div>
            <div className="id-stat">
              <span>AFFECTION</span>
              <strong>
                {identityState.loading && !snap
                  ? "…"
                  : snap
                    ? fmtCompactWei(triTotal(snap.balances.affection))
                    : "—"}
              </strong>
            </div>
            <div className="id-stat">
              <span>LAU</span>
              <strong>
                {identityState.loading && !snap
                  ? "…"
                  : snap
                    ? snap.username ?? snap.lauSymbol ?? (snap.lau ? shortWallet(snap.lau) : "None")
                    : "—"}
              </strong>
            </div>
            <div className="id-stat">
              <span>YUE</span>
              <strong>
                {identityState.loading && !snap
                  ? "…"
                  : snap
                    ? snap.yueSymbol ?? (snap.yue ? shortWallet(snap.yue) : "None")
                    : "—"}
              </strong>
            </div>
          </div>

          {snap && (
            <dl className="kv-list mono compact-kv">
              <dt>Saat</dt>
              <dd>
                {snap.saat
                  ? `Soul ${snap.saat.soul.toString()} · Aura ${snap.saat.aura.toString()}`
                  : snap.lau
                    ? "—"
                    : "No LAU yet"}
              </dd>
              <dt>Seeds</dt>
              <dd>
                Fx {fmtCompactWei(triTotal(snap.balances.fornax))} · Er{" "}
                {fmtCompactWei(triTotal(snap.balances.eris))} · Te{" "}
                {fmtCompactWei(triTotal(snap.balances.tethys))} · Fm{" "}
                {fmtCompactWei(triTotal(snap.balances.fomalhaute))}
              </dd>
              <dt>CROWS</dt>
              <dd>
                {fmtCompactWei(triTotal(snap.balances.crows))}
                {snap.isBouncer ? " · BOUNCER ✓" : ""}
              </dd>
            </dl>
          )}

          {onOpenOnboarding && (
            <div className="wallet-onb-row">
              {snap && snap.lau && snap.username && snap.yue ? (
                <button
                  type="button"
                  className="mini-pill-btn"
                  onClick={() => {
                    onClose();
                    onOpenOnboarding();
                  }}
                >
                  Identity &amp; Onboarding (✓ Complete)
                </button>
              ) : (
                <button
                  type="button"
                  className="action-btn"
                  onClick={() => {
                    onClose();
                    onOpenOnboarding();
                  }}
                >
                  ✦ Guided Onboarding ({[snap?.lau, snap?.username, snap?.yue, snap?.lau && snap?.yue].filter(Boolean).length}/4) →
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* UNIFIED GAME-SERVER SIGN-IN (WORKS ACROSS MODES A, B, AND C!) */}
      {wallet.account && (
        <div className="wallet-auth-box">
          <div className="wallet-auth-row">
            <span className="micro-label">Game Server Session (C_AUTH)</span>
            <span className={isSignedIn ? "auth-badge is-ok" : "auth-badge"}>
              {isSignedIn ? "SIGNED IN ✓" : "GUEST"}
            </span>
          </div>
          <p className="wallet-auth-copy">
            {isSignedIn
              ? "Verified via local EIP-191 personal_sign (24 h session token cached per host+wallet)."
              : "Sign one free local message (no gas, works with Browser, Vault, or Dev key) to chat live with 2D & 3D players."}
          </p>
          <div className="wallet-btn-row">
            {isSignedIn ? (
              <button
                type="button"
                className="mini-pill-btn"
                onClick={onSignOutServer}
                title="Sign out of the game server (stays Guest without locking your wallet)"
              >
                Sign Out
              </button>
            ) : (
              <button
                type="button"
                className="action-btn"
                disabled={signing || netStatus !== "online"}
                onClick={onSignInServer}
              >
                {signing
                  ? "Signing…"
                  : netStatus !== "online"
                    ? "Connecting…"
                    : "Sign In to Server"}
              </button>
            )}
            <button
              type="button"
              className="mini-pill-btn"
              onClick={() => {
                onClose();
                onOpenGateDrawer();
              }}
            >
              TxGate &amp; Policy →
            </button>
          </div>
        </div>
      )}

      {(wallet.walletError || localError || authError) && (
        <p className="diag-note is-warn">{wallet.walletError ?? localError ?? authError}</p>
      )}
      {localNote && <p className="diag-note is-highlight">{localNote}</p>}

      <div className="diag-block">
        <div className="diag-row-head">
          <span className="micro-label">Multiplayer Presence</span>
          <button type="button" className="mini-pill-btn" onClick={onToggleOnline}>
            {onlineEnabled ? "Switch to Offline" : "Go Online"}
          </button>
        </div>
        <p className="diag-note">
          {onlineEnabled
            ? netStatus === "online"
              ? "Live on wss://game.enterdysnomia.com (binary NetProto v1)."
              : "Connecting to live Dysnomia server…"
            : "Local single-player mode (no WebSocket traffic)."}
        </p>
      </div>
    </section>
  );
}
