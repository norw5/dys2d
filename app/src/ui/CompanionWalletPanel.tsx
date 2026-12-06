import { useEffect, useState, type FormEvent } from "react";
import { parseUnits } from "viem";
import type { GateApi } from "@/core/chain/GateContext";
import { fmtAmt, fmtCompactWei, triTotal, type PlayerSnapshotState } from "@/core/chain/identity";
import type { WalletApi } from "@/core/wallet/WalletContext";
import { shortWallet } from "@/net/proto";
import type { CompanionSnapshot } from "@/sim/companionSim";

export interface CompanionWalletPanelProps {
  readonly companionWallet: WalletApi;
  readonly companionGate: GateApi;
  readonly playerWallet: WalletApi;
  readonly identity: PlayerSnapshotState;
  readonly snapshot: CompanionSnapshot;
  readonly publicSayEnabled: boolean;
  readonly onTogglePublicSay: (enabled: boolean) => void;
  readonly onSignInServer: () => void;
  readonly onSignOutServer: () => void;
  readonly onRefreshIdentity: () => void;
  readonly onFundGasFromPlayer: (amountPls: string, dryRunOnly: boolean) => Promise<string>;
  readonly onRunCompanionProbe: (kind: "dryrun_su" | "send_pi") => Promise<string>;
  readonly onTriggerCompanionPrompt: (prompt: string) => void;
}

/**
 * Collapsible **Companion Wallet & Policy (`🔐 Wallet`)** panel inside the
 * `🤖 Companion` tab (`AGENTS.md` §3.13 & §3.15).
 *
 * Strictly manages `vault:companion` (`useCompanionWallet()`) and Companion's
 * independent `PolicyConfig` + `SessionDayCounters` (`useCompanionGate()`).
 * The ONLY player-wallet touchpoint is the explicit user-clicked
 * "Send Gas (PLS) to Companion" helper which routes a DRYRUN-first native
 * transfer through `playerGate` with the cyan PLAYER WALLET approval modal.
 */
export function CompanionWalletPanel({
  companionWallet,
  companionGate,
  playerWallet,
  identity,
  snapshot,
  publicSayEnabled,
  onTogglePublicSay,
  onSignInServer,
  onSignOutServer,
  onRefreshIdentity,
  onFundGasFromPlayer,
  onRunCompanionProbe,
  onTriggerCompanionPrompt,
}: CompanionWalletPanelProps) {
  const [vaultView, setVaultView] = useState<"unlock" | "create" | "import">(
    companionWallet.hasVault ? "unlock" : "create",
  );
  const [generated, setGenerated] = useState<{
    readonly privateKey: `0x${string}`;
    readonly address: `0x${string}`;
  } | null>(null);
  const [keyInput, setKeyInput] = useState("");
  const [passInput, setPassInput] = useState("");
  const [memoryOnlyCheck, setMemoryOnlyCheck] = useState(false);
  const [unlockPass, setUnlockPass] = useState("");
  const [vaultBusy, setVaultBusy] = useState(false);
  const [vaultErr, setVaultErr] = useState<string | null>(null);
  const [vaultNote, setVaultNote] = useState<string | null>(null);

  // Fund gas from player helper
  const [fundAmtPls, setFundAmtPls] = useState("5000");
  const [fundBusy, setFundBusy] = useState(false);
  const [fundNote, setFundNote] = useState<string | null>(null);

  // Companion txGate probe helper
  const [probeBusy, setProbeBusy] = useState(false);
  const [probeNote, setProbeNote] = useState<string | null>(null);

  // Companion-isolated Policy Caps editor (`dys2d.policy.companion.v1`)
  const [maxSessionTx, setMaxSessionTx] = useState(String(companionGate.policy.maxTxPerSession));
  const [maxDayTx, setMaxDayTx] = useState(String(companionGate.policy.maxTxPerDay));
  const [maxTxPls, setMaxTxPls] = useState(
    (companionGate.policy.maxValuePerTxWei / 10n ** 18n).toString(),
  );
  const [policyNote, setPolicyNote] = useState<string | null>(null);

  useEffect(() => {
    setMaxSessionTx(String(companionGate.policy.maxTxPerSession));
    setMaxDayTx(String(companionGate.policy.maxTxPerDay));
    setMaxTxPls((companionGate.policy.maxValuePerTxWei / 10n ** 18n).toString());
  }, [companionGate.policy]);

  const compAddr = companionWallet.account;
  const isSignedIn =
    snapshot.signedInWallet !== "" &&
    compAddr !== null &&
    snapshot.signedInWallet === compAddr.toLowerCase();
  const snap = identity.snapshot;

  const handleGenerate = () => {
    setVaultErr(null);
    setVaultNote(null);
    const pair = companionWallet.generateKey();
    setGenerated(pair);
    setKeyInput(pair.privateKey);
  };

  const handleCreateOrImport = async (e: FormEvent) => {
    e.preventDefault();
    setVaultErr(null);
    setVaultNote(null);
    setVaultBusy(true);
    try {
      const targetKey = vaultView === "create" && generated ? generated.privateKey : keyInput;
      const addr = await companionWallet.importKey(targetKey, memoryOnlyCheck ? null : passInput);
      setKeyInput("");
      setPassInput("");
      setGenerated(null);
      setVaultNote(
        memoryOnlyCheck
          ? `Companion key ${shortWallet(addr)} loaded in RAM only (Mode B).`
          : `Companion key ${shortWallet(addr)} encrypted into IndexedDB (vault:companion).`,
      );
    } catch (err) {
      setVaultErr(err instanceof Error ? err.message : String(err));
    } finally {
      setVaultBusy(false);
    }
  };

  const handleUnlock = async (e: FormEvent) => {
    e.preventDefault();
    setVaultErr(null);
    setVaultNote(null);
    setVaultBusy(true);
    try {
      const addr = await companionWallet.unlockVault(unlockPass);
      setUnlockPass("");
      setVaultNote(`Unlocked vault:companion (${shortWallet(addr)}).`);
    } catch (err) {
      setVaultErr(err instanceof Error ? err.message : String(err));
    } finally {
      setVaultBusy(false);
    }
  };

  const handleExport = async () => {
    setVaultErr(null);
    const json = await companionWallet.exportVaultJson();
    if (!json) {
      setVaultErr("No encrypted vault:companion stored to export.");
      return;
    }
    try {
      await navigator.clipboard.writeText(json);
      setVaultNote("Encrypted vault:companion backup copied to clipboard.");
    } catch {
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `dys2d-vault-companion-${companionWallet.vaultAddress?.slice(0, 8) ?? "backup"}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setVaultNote("Encrypted vault:companion JSON downloaded.");
    }
  };

  const handleWipe = async () => {
    setVaultErr(null);
    await companionWallet.deleteVault();
    onSignOutServer();
    setVaultView("create");
    setVaultNote("Wiped vault:companion from IndexedDB (Player vault untouched).");
  };

  const handleCopyAddress = async () => {
    if (!compAddr) return;
    try {
      await navigator.clipboard.writeText(compAddr);
      setVaultNote("Companion address copied to clipboard.");
    } catch {
      setVaultNote(`Address: ${compAddr}`);
    }
  };

  const handleFund = async (dryRunOnly: boolean) => {
    setFundBusy(true);
    setFundNote(null);
    try {
      const msg = await onFundGasFromPlayer(fundAmtPls, dryRunOnly);
      setFundNote(msg);
    } catch (err) {
      setFundNote(`Error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setFundBusy(false);
    }
  };

  const handleProbe = async (kind: "dryrun_su" | "send_pi") => {
    setProbeBusy(true);
    setProbeNote(null);
    try {
      const msg = await onRunCompanionProbe(kind);
      setProbeNote(msg);
    } catch (err) {
      setProbeNote(`Error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setProbeBusy(false);
    }
  };

  const handleSavePolicy = () => {
    const cur = companionGate.policy;
    const sTx = Math.max(1, Math.trunc(Number(maxSessionTx) || cur.maxTxPerSession));
    const dTx = Math.max(sTx, Math.trunc(Number(maxDayTx) || cur.maxTxPerDay));
    let perTxWei = cur.maxValuePerTxWei;
    try {
      perTxWei = parseUnits(maxTxPls.trim() || "100000", 18);
    } catch {
      /* keep prior */
    }
    const nextSessionWei =
      cur.maxValuePerSessionWei < perTxWei ? perTxWei * 2n : cur.maxValuePerSessionWei;
    const nextDayWei =
      cur.maxValuePerDayWei < nextSessionWei ? nextSessionWei * 2n : cur.maxValuePerDayWei;
    companionGate.setPolicy({
      ...cur,
      maxTxPerSession: sTx,
      maxTxPerDay: dTx,
      maxValuePerTxWei: perTxWei,
      maxValuePerSessionWei: nextSessionWei,
      maxValuePerDayWei: nextDayWei,
    });
    setPolicyNote("Saved strictly to Companion policy (Player policy untouched).");
    window.setTimeout(() => setPolicyNote(null), 2600);
  };

  return (
    <section
      className="comp-wallet-panel"
      aria-label="Companion Dedicated Mode-B Wallet and Policy Controls"
    >
      {/* 1. DEDICATED VAULT:COMPANION LIFECYCLE */}
      <div className="comp-wallet-section">
        <div className="comp-wallet-head">
          <span className="micro-label">✦ Companion Vault (vault:companion)</span>
          <span
            className={
              isSignedIn
                ? "comp-wallet-tier-pill is-verified mono"
                : compAddr
                  ? "comp-wallet-tier-pill is-unlocked mono"
                  : "comp-wallet-tier-pill mono"
            }
          >
            {isSignedIn
              ? snap?.lau
                ? "VERIFIED LAU · WS #2"
                : "VERIFIED · WS #2"
              : compAddr
                ? `MODE ${companionWallet.mode} UNLOCKED`
                : "GUEST · LOCKED"}
          </span>
        </div>

        {companionWallet.unlocked && compAddr ? (
          <div className="comp-vault-active">
            <div className="comp-vault-addr-row">
              <code className="comp-vault-addr mono" title={compAddr}>
                {compAddr}
              </code>
              <button
                type="button"
                className="mini-chip-btn"
                onClick={() => void handleCopyAddress()}
              >
                Copy
              </button>
            </div>
            <div className="comp-vault-meta mono">
              <span>{companionWallet.providerLabel}</span>
              <span>
                {companionWallet.memoryOnly ? "RAM session key" : "AES-GCM-256 · vault:companion"}
              </span>
            </div>
            <div className="comp-vault-actions">
              <button
                type="button"
                className="mini-chip-btn"
                onClick={() => {
                  companionWallet.lock();
                  onSignOutServer();
                  setVaultNote("Locked vault:companion (cleared from memory).");
                }}
              >
                Lock
              </button>
              {companionWallet.hasVault && (
                <>
                  <button
                    type="button"
                    className="mini-chip-btn"
                    onClick={() => void handleExport()}
                  >
                    Export
                  </button>
                  <button
                    type="button"
                    className="mini-chip-btn is-danger-chip"
                    onClick={() => void handleWipe()}
                  >
                    Wipe
                  </button>
                </>
              )}
            </div>
          </div>
        ) : (
          <div className="comp-vault-setup">
            <div className="vault-subtabs">
              {companionWallet.hasVault && (
                <button
                  type="button"
                  className={vaultView === "unlock" ? "mini-pill-btn is-primary" : "mini-pill-btn"}
                  onClick={() => setVaultView("unlock")}
                >
                  Unlock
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
              {companionWallet.hasDevKey && (
                <button
                  type="button"
                  className="mini-pill-btn"
                  onClick={() => {
                    const addr = companionWallet.loadDevKey(false);
                    if (addr) {
                      setVaultNote(
                        `Loaded DYS_COMPANION_PRIVKEY (${shortWallet(addr)}) in Mode B.`,
                      );
                    }
                  }}
                >
                  Dev Key
                </button>
              )}
            </div>

            {vaultView === "unlock" && companionWallet.hasVault && (
              <form className="vault-form" onSubmit={(e) => void handleUnlock(e)}>
                <p className="comp-wallet-copy mono">
                  Stored vault:companion →{" "}
                  {companionWallet.vaultAddress ? shortWallet(companionWallet.vaultAddress) : "—"}
                </p>
                <div className="agent-composer-row">
                  <input
                    type="password"
                    className="atelier-input"
                    value={unlockPass}
                    onChange={(e) => setUnlockPass(e.target.value)}
                    placeholder="Companion vault passphrase"
                    autoComplete="current-password"
                    required
                  />
                  <button type="submit" className="action-btn" disabled={vaultBusy}>
                    {vaultBusy ? "…" : "Unlock"}
                  </button>
                </div>
                <div className="comp-vault-actions">
                  <button
                    type="button"
                    className="mini-chip-btn"
                    onClick={() => void handleExport()}
                  >
                    Export Ciphertext
                  </button>
                  <button
                    type="button"
                    className="mini-chip-btn is-danger-chip"
                    onClick={() => void handleWipe()}
                  >
                    Wipe Vault
                  </button>
                </div>
              </form>
            )}

            {(vaultView === "create" || vaultView === "import") && (
              <form className="vault-form" onSubmit={(e) => void handleCreateOrImport(e)}>
                {vaultView === "create" ? (
                  !generated ? (
                    <button type="button" className="action-btn" onClick={handleGenerate}>
                      ✦ Generate Fresh Companion Key
                    </button>
                  ) : (
                    <div className="generated-key-box mono">
                      <span className="micro-label">Back up Companion key before sealing!</span>
                      <div className="generated-addr">Addr: {generated.address}</div>
                      <code className="generated-priv">{generated.privateKey}</code>
                      <button
                        type="button"
                        className="mini-pill-btn"
                        onClick={() => {
                          void navigator.clipboard
                            .writeText(generated.privateKey)
                            .then(() => setVaultNote("Companion private key copied."));
                        }}
                      >
                        Copy Key
                      </button>
                    </div>
                  )
                ) : (
                  <input
                    type="password"
                    className="atelier-input mono"
                    value={keyInput}
                    onChange={(e) => setKeyInput(e.target.value)}
                    placeholder="0x… (64 hex chars Companion private key)"
                    autoComplete="off"
                    required
                  />
                )}

                {(vaultView === "import" || generated !== null) && (
                  <>
                    <label className="agent-check">
                      <input
                        type="checkbox"
                        checked={memoryOnlyCheck}
                        onChange={(e) => setMemoryOnlyCheck(e.target.checked)}
                      />
                      <span>Session RAM only (do not persist in IndexedDB)</span>
                    </label>
                    {!memoryOnlyCheck && (
                      <input
                        type="password"
                        className="atelier-input"
                        value={passInput}
                        onChange={(e) => setPassInput(e.target.value)}
                        placeholder="Companion vault passphrase (min 8 chars)"
                        minLength={8}
                        autoComplete="new-password"
                        required
                      />
                    )}
                    <button type="submit" className="action-btn" disabled={vaultBusy}>
                      {vaultBusy
                        ? "Encrypting…"
                        : memoryOnlyCheck
                          ? "Load Companion Key (RAM)"
                          : "Encrypt & Unlock vault:companion"}
                    </button>
                  </>
                )}
              </form>
            )}
          </div>
        )}

        {vaultErr && <p className="comp-wallet-note is-err mono">{vaultErr}</p>}
        {vaultNote && <p className="comp-wallet-note is-ok mono">{vaultNote}</p>}
      </div>

      {/* 2. LIVE COMPANION HOLDINGS & ONBOARDING (ONLY WHEN UNLOCKED) */}
      {compAddr && (
        <div className="comp-wallet-section">
          <div className="comp-wallet-head">
            <span className="micro-label">
              PulseChain Holdings {identity.loading ? "(…)" : ""}
            </span>
            <button
              type="button"
              className="mini-chip-btn"
              disabled={identity.loading}
              onClick={onRefreshIdentity}
            >
              ↻ Sync
            </button>
          </div>
          {identity.error && (
            <p className="comp-wallet-note is-err mono">— {identity.error}</p>
          )}
          <div className="comp-holdings-grid mono">
            <div className="comp-holding-tile">
              <span className="comp-holding-k">PLS</span>
              <span className="comp-holding-v">
                {identity.loading
                  ? "…"
                  : snap
                    ? fmtCompactWei(snap.balances.pls.wallet)
                    : "—"}
              </span>
            </div>
            <div className="comp-holding-tile">
              <span className="comp-holding-k">AFFECTION</span>
              <span className="comp-holding-v">
                {identity.loading
                  ? "…"
                  : snap
                    ? fmtCompactWei(triTotal(snap.balances.affection))
                    : "—"}
              </span>
            </div>
            <div className="comp-holding-tile">
              <span className="comp-holding-k">LAU</span>
              <span className="comp-holding-v">
                {identity.loading
                  ? "…"
                  : snap?.username
                    ? snap.username
                    : snap?.lau
                      ? shortWallet(snap.lau)
                      : "None"}
              </span>
            </div>
            <div className="comp-holding-tile">
              <span className="comp-holding-k">YUE</span>
              <span className="comp-holding-v">
                {identity.loading ? "…" : snap?.yue ? shortWallet(snap.yue) : "None"}
              </span>
            </div>
          </div>

          <div className="comp-vault-actions">
            <button
              type="button"
              className="mini-chip-btn is-gold-chip"
              onClick={() =>
                onTriggerCompanionPrompt(
                  "Onboard my companion wallet step-by-step (DRYRUN first): inspect companion_get_snapshot and preview LAUFactory.New → LAU.Username → SEI.Start → CHOA.Play",
                )
              }
            >
              ✦ Onboard Companion LAU
            </button>
            <button
              type="button"
              className="mini-chip-btn"
              disabled={probeBusy}
              onClick={() => void handleProbe("dryrun_su")}
              title="Pure read-only DRYRUN of CHEON.Su via companionGate (never sends)"
            >
              {probeBusy ? "…" : "DRYRUN Su"}
            </button>
            <button
              type="button"
              className="mini-chip-btn"
              disabled={probeBusy}
              onClick={() => void handleProbe("send_pi")}
              title="Runs AFFECTION.Pi() through companionGate (opens ✦ COMPANION VAULT approval modal in Mode B)"
            >
              {probeBusy ? "…" : "Test Gate (Pi)"}
            </button>
          </div>
          {probeNote && <p className="comp-wallet-note mono">{probeNote}</p>}
        </div>
      )}

      {/* 3. GAME SERVER SIGN-IN (`C_AUTH` ON WS #2) & OPT-IN PUBLIC SAY */}
      <div className="comp-wallet-section">
        <div className="comp-wallet-head">
          <span className="micro-label">Multiplayer Presence (WS #2 · C_AUTH)</span>
          <span className={isSignedIn ? "auth-badge is-ok" : "auth-badge"}>
            {isSignedIn
              ? `✦ ${snapshot.displayTag}`
              : snapshot.signing
                ? "SIGNING…"
                : snapshot.netStatus === "online"
                  ? "GUEST"
                  : "OFFLINE"}
          </span>
        </div>

        <div className="comp-vault-actions">
          {isSignedIn ? (
            <button type="button" className="mini-chip-btn" onClick={onSignOutServer}>
              Sign Out WS #2
            </button>
          ) : (
            <button
              type="button"
              className="action-btn comp-signin-btn"
              disabled={!compAddr || snapshot.signing}
              onClick={onSignInServer}
              title={
                !compAddr
                  ? "Unlock vault:companion first"
                  : "Sign Companion's secondary WebSocket into wss://game.enterdysnomia.com via locally built EIP-191 C_AUTH"
              }
            >
              {snapshot.signing ? "Signing C_AUTH…" : "✦ Sign In Companion (C_AUTH)"}
            </button>
          )}
        </div>

        {snapshot.authError !== "" && (
          <p className="comp-wallet-note is-err mono">{snapshot.authError}</p>
        )}

        <label
          className="agent-check"
          title="Requires Companion C_AUTH sign-in on WS #2. Strictly 10 s cooldown, dedupe, max 140 chars, Telegram blocked forever."
        >
          <input
            type="checkbox"
            checked={publicSayEnabled}
            onChange={(e) => onTogglePublicSay(e.target.checked)}
          />
          <span>
            Allow Companion public Say chat (10 s cooldown · Telegram blocked)
            {publicSayEnabled && !isSignedIn ? " — sign in WS #2 to transmit" : ""}
          </span>
        </label>
      </div>

      {/* 4. QUICK FUND COMPANION GAS (PLS) FROM PLAYER WALLET */}
      {compAddr && (
        <details className="comp-wallet-fold">
          <summary className="comp-wallet-fold-sum micro-label">
            ⚡ Fund Companion Gas (PLS) from Player Wallet
          </summary>
          <div className="comp-wallet-fold-body">
            <p className="comp-wallet-copy">
              Routes a DRYRUN-first native PLS transfer from{" "}
              <strong>{playerWallet.account ? shortWallet(playerWallet.account) : "Player (disconnected)"}</strong>{" "}
              → <strong>{shortWallet(compAddr)}</strong> via{" "}
              <code className="mono">playerGate</code>.
            </p>
            <div className="comp-fund-row">
              <input
                type="text"
                className="atelier-input mono"
                value={fundAmtPls}
                onChange={(e) => setFundAmtPls(e.target.value)}
                aria-label="PLS amount to send to Companion"
                placeholder="5000"
              />
              {["1000", "5000", "25000"].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className="mini-chip-btn mono"
                  onClick={() => setFundAmtPls(preset)}
                >
                  {Number(preset) / 1000}k
                </button>
              ))}
            </div>
            <div className="comp-vault-actions">
              <button
                type="button"
                className="mini-chip-btn"
                disabled={fundBusy || !playerWallet.account}
                onClick={() => void handleFund(true)}
              >
                {fundBusy ? "…" : "DRYRUN Gas"}
              </button>
              <button
                type="button"
                className="action-btn"
                disabled={fundBusy || !playerWallet.account}
                onClick={() => void handleFund(false)}
              >
                {fundBusy ? "…" : `Send ${fundAmtPls} PLS → Companion`}
              </button>
            </div>
            {fundNote && <p className="comp-wallet-note mono">{fundNote}</p>}
          </div>
        </details>
      )}

      {/* 5. ISOLATED COMPANION POLICY CAPS (`dys2d.policy.companion.v1`) */}
      <details className="comp-wallet-fold" open={compAddr !== null}>
        <summary className="comp-wallet-fold-sum micro-label">
          🛡 Companion Policy Caps (Session {companionGate.counters.sessionTx}/
          {companionGate.policy.maxTxPerSession} tx ·{" "}
          {fmtAmt(companionGate.counters.sessionValueWei, 18, 2)} PLS)
        </summary>
        <div className="comp-wallet-fold-body">
          <div className="policy-form-grid">
            <label className="policy-field">
              <span>Max Tx / Sess</span>
              <input
                type="number"
                min={1}
                max={200}
                className="atelier-input mono"
                value={maxSessionTx}
                onChange={(e) => setMaxSessionTx(e.target.value)}
              />
            </label>
            <label className="policy-field">
              <span>Max Tx / Day</span>
              <input
                type="number"
                min={1}
                max={500}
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
          <label className="agent-check">
            <input
              type="checkbox"
              checked={companionGate.policy.allowUnknownDestinations}
              onChange={(e) =>
                companionGate.setPolicy({
                  ...companionGate.policy,
                  allowUnknownDestinations: e.target.checked,
                })
              }
            />
            <span>
              Allow non-perimeter contracts (LAU / Void Chat, QINGs, YUE, PulseX, ERC-20s) with
              approval ack
            </span>
          </label>
          <div className="comp-vault-actions">
            <button type="button" className="mini-chip-btn is-gold-chip" onClick={handleSavePolicy}>
              Save Companion Policy
            </button>
          </div>
          {policyNote && <p className="comp-wallet-note is-ok mono">{policyNote}</p>}
        </div>
      </details>
    </section>
  );
}
