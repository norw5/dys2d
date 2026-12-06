import { useState, type FormEvent } from "react";
import type { Address } from "viem";
import {
  encodeQingChat,
  encodeVoidChat,
  loadActionAbi,
} from "@/core/chain/actions";
import { EXPLORER_TX } from "@/core/chain/addresses";
import type { GateApi } from "@/core/chain/GateContext";
import type { PlayerSnapshot } from "@/core/chain/identity";
import type { RoomDoorState, RoomJoinStep } from "@/core/chain/territoryState";
import type { GateOutcome } from "@/core/chain/txGate";
import type { WalletApi } from "@/core/wallet/WalletContext";
import { shortWallet } from "@/net/proto";
import {
  VOID_SEAL_REVEAL,
  VOID_SEVEN_SCENES,
  buildRoomCipherPuzzle,
  buildVoidSealPuzzle,
} from "@/world/interiors";
import { formatDecimalGroup, type TerritoryRecord } from "@/world/registry";
import { formatBlockAge, type RoomFeedState } from "@/world/roomFeed";

export type ChainDrawerMode =
  | { readonly kind: "board"; readonly title: string; readonly feed: RoomFeedState }
  | { readonly kind: "scenes" }
  | { readonly kind: "seal" }
  | { readonly kind: "cipher"; readonly territory: TerritoryRecord };

interface ChainFeedDrawerProps {
  readonly mode: ChainDrawerMode;
  readonly wallet?: WalletApi;
  readonly gate?: GateApi;
  readonly snapshot?: PlayerSnapshot | null;
  readonly roomDoor?: RoomDoorState | null;
  readonly onOpenWallet?: () => void;
  readonly onOpenOnboarding?: () => void;
  readonly onRefreshFeed?: () => void;
  readonly onRefreshChain?: () => void;
  readonly onClose: () => void;
}

interface PostStatus {
  readonly tone: "info" | "ok" | "warn";
  readonly text: string;
  readonly txHash?: string;
}

const CHAIN_CHAT_MAX_CHARS = 240;

function formatPostOutcome(
  out: GateOutcome | { readonly status: "no-signer" },
  verb: string,
): PostStatus {
  if (out.status === "no-signer") {
    return { tone: "warn", text: "No active signer — connect Mode A or unlock Mode B vault." };
  }
  if (out.status === "denied") {
    return { tone: "warn", text: `${verb} denied by policy: ${out.reasons.join("; ")}` };
  }
  if (out.status === "sim-failed") {
    const e = out.envelope.sim?.error;
    return {
      tone: "warn",
      text: `${verb} DRYRUN reverted: ${e?.decoded ?? e?.message ?? "reverted"}${e?.hint ? ` — ${e.hint}` : ""}`,
    };
  }
  if (out.status === "aborted") {
    return { tone: "info", text: `${verb} cancelled: ${out.reason}` };
  }
  return {
    tone: out.receipt?.status === "reverted" ? "warn" : "ok",
    text: out.receipt
      ? `${verb} ${out.receipt.status} in block ${out.receipt.blockNumber?.toString() ?? "—"}.`
      : `${verb} broadcast (${out.receiptError ?? "confirming…"}).`,
    txHash: out.txHash,
  };
}

/**
 * Pixel Atelier Interactive Reader & On-Chain Composer Drawer for:
 *  - QING Hall (`QING.Chat(lau, msg)` + inline `Approve → Join`) & The Void (`LAU.Chat(msg)`)
 *    strictly through `txGate` (`AGENTS.md` §3.13)
 *  - The Void's Seven Scenes interactive contract lore terminal (`VoidFiction`)
 *  - The Void's Seal 9-symbol ouroboros puzzle (`SealPuzzle`)
 *  - QING Hall's local Room Cipher console (`RoomCipher`)
 */
export function ChainFeedDrawer({
  mode,
  wallet,
  gate,
  snapshot,
  roomDoor,
  onOpenWallet,
  onOpenOnboarding,
  onRefreshFeed,
  onRefreshChain,
  onClose,
}: ChainFeedDrawerProps) {
  const [sceneIdx, setSceneIdx] = useState(0);
  const [lookedCloser, setLookedCloser] = useState(false);

  // Seal puzzle local state
  const seal = buildVoidSealPuzzle();
  const [sealPicks, setSealPicks] = useState<number[]>([]);
  const [sealStatus, setSealStatus] = useState<"wait" | "open" | "jam">("wait");

  // Room Cipher local state
  const [cipherPick, setCipherPick] = useState<number | null>(null);

  // On-chain composer state (`QING.Chat` / `LAU.Chat` / inline `Join`)
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [postStatus, setPostStatus] = useState<PostStatus | null>(null);

  if (mode.kind === "board") {
    const { feed, title } = mode;
    const isVoid = feed.mode === "void";
    const lines = [...feed.lines].reverse(); // newest first for easy reading

    const account = wallet?.account ?? null;
    const lau = snapshot?.lau ?? null;
    const username = snapshot?.username ?? null;
    const isBanned = snapshot?.isBanned === true;
    const door = !isVoid ? (roomDoor ?? null) : null;
    const needsJoin = !isVoid && door !== null && door.admitted === false;
    const joinSteps = needsJoin ? door.joinSteps : [];

    let blocker: string | null = null;
    if (!account) {
      blocker = "Connect or unlock a wallet to post permanently on PulseChain.";
    } else if (!lau) {
      blocker = "A registered LAU is required to write on-chain lines.";
    } else if (!username) {
      blocker = "Set your LAU.Username (≤ 12 bytes) before posting on-chain.";
    } else if (!isVoid && isBanned) {
      blocker = "Wallet holds WITHOUT (banned from QING.Join and QING.Chat).";
    } else if (needsJoin) {
      blocker = door.chatBlocker || "Cover charge required — Join this room first.";
    }

    const runJoinStep = async (step: RoomJoinStep, sendNow: boolean) => {
      if (!account || !gate) return;
      setBusy(true);
      setPostStatus(null);
      try {
        const abi = await loadActionAbi(step.kind === "approve" ? "IERC20.json" : "QING.json");
        const req = {
          to: step.to,
          data: step.data,
          account,
          ...(abi ? { abi } : {}),
          meta: { source: "manual" as const, label: `${sendNow ? "" : "DRYRUN "}${step.label}` },
        };
        if (!sendNow) {
          const env = await gate.dryRun(req);
          setPostStatus(
            env.sim?.ok
              ? { tone: "ok", text: `DRYRUN PASS · gas ~${env.sim.gas?.toLocaleString() ?? "—"}` }
              : {
                  tone: "warn",
                  text: `DRYRUN REVERT: ${env.sim?.error?.decoded ?? env.sim?.error?.message ?? "reverted"}${env.sim?.error?.hint ? ` — ${env.sim.error.hint}` : ""}`,
                },
          );
        } else {
          const out = await gate.send(req);
          setPostStatus(formatPostOutcome(out, step.label));
          if (out.status === "sent") {
            onRefreshChain?.();
          }
        }
      } finally {
        setBusy(false);
      }
    };

    const runPost = async (sendNow: boolean) => {
      const msg = draft.trim();
      if (!msg) {
        setPostStatus({ tone: "warn", text: "Type a message before posting on-chain." });
        return;
      }
      if (!account || !gate || !lau) {
        onOpenWallet?.();
        return;
      }
      setBusy(true);
      setPostStatus(null);
      try {
        const target = isVoid ? lau : (feed.emitter as Address);
        const data = isVoid ? encodeVoidChat(msg) : encodeQingChat(lau, msg);
        const abi = await loadActionAbi(isVoid ? "LAU.json" : "QING.json");
        const verb = isVoid ? "LAU.Chat (Void)" : "QING.Chat (Hall)";
        const req = {
          to: target,
          data,
          account,
          ...(abi ? { abi } : {}),
          meta: {
            source: "manual" as const,
            label: `${sendNow ? "Post" : "DRYRUN"} ${verb}`,
          },
        };
        if (!sendNow) {
          const env = await gate.dryRun(req);
          setPostStatus(
            env.sim?.ok
              ? {
                  tone: "ok",
                  text: `${verb} DRYRUN PASS · gas ~${env.sim.gas?.toLocaleString() ?? "—"} · ready to post permanently`,
                }
              : {
                  tone: "warn",
                  text: `${verb} DRYRUN REVERT: ${env.sim?.error?.decoded ?? env.sim?.error?.message ?? "reverted"}${env.sim?.error?.hint ? ` — ${env.sim.error.hint}` : ""}`,
                },
          );
        } else {
          const out = await gate.send(req);
          setPostStatus(formatPostOutcome(out, verb));
          if (out.status === "sent" && (!out.receipt || out.receipt.status === "success")) {
            setDraft("");
            onRefreshFeed?.();
            onRefreshChain?.();
          }
        }
      } finally {
        setBusy(false);
      }
    };

    const handleFormSubmit = (e: FormEvent) => {
      e.preventDefault();
      if (!busy && !blocker && draft.trim() !== "") {
        void runPost(true);
      }
    };

    return (
      <aside className="atelier-popover chain-drawer" aria-label={title}>
        <header className="tv-bezel-head">
          <div>
            <span className="tv-eyebrow mono">
              {isVoid ? "FOMALHAUTE · GLOBAL VOID LOG" : "PULSECHAIN · QING LOGEVENT"}
              {" · "}
              {feed.status === "loading"
                ? "READING…"
                : feed.status === "error"
                  ? "—"
                  : `${feed.lines.length} LINES`}
            </span>
            <h2 className="popover-title">{title}</h2>
          </div>
          <div className="chain-drawer-head-right">
            {onRefreshFeed && (
              <button
                type="button"
                className="mini-pill-btn"
                disabled={feed.status === "loading"}
                onClick={onRefreshFeed}
              >
                {feed.status === "loading" ? "…" : "↻ Refresh"}
              </button>
            )}
            <button type="button" className="icon-close" onClick={onClose} aria-label="Close board">
              ×
            </button>
          </div>
        </header>

        <div className={feed.status === "ok" && lines.length > 0 ? "chain-screen is-live" : "chain-screen"}>
          {feed.status === "loading" ? (
            <div className="tv-standby">
              <span className="tv-standby-logo mono">READING CHAIN…</span>
              <p className="tv-standby-msg">
                Scanning PulseChain <code>eth_getLogs</code> from{" "}
                <code>{shortWallet(feed.emitter)}</code>…
              </p>
            </div>
          ) : feed.status === "error" ? (
            <div className="tv-standby">
              <span className="tv-standby-logo mono">—</span>
              <p className="tv-standby-msg">On-chain log could not be read from PulseChain RPC.</p>
              <p className="tv-standby-sub">{feed.error || "RPC endpoint unreachable."}</p>
            </div>
          ) : lines.length === 0 ? (
            <div className="tv-standby">
              <span className="tv-standby-logo mono">SILENT</span>
              <p className="tv-standby-msg">
                No <code>LogEvent</code> messages found in scanned range (from block{" "}
                {feed.scannedFrom > 0 ? formatDecimalGroup(BigInt(feed.scannedFrom)) : "—"}).
              </p>
              <p className="tv-standby-sub">
                Every QING is its own permanent PulseChain board. Be the first voice below via{" "}
                <code>txGate</code>!
              </p>
            </div>
          ) : (
            <ul className="chain-line-list">
              {lines.map((l) => (
                <li key={l.key} className="chain-line-row">
                  <div className="chain-line-head">
                    <span className="chain-speaker" style={{ color: l.colorHex }}>
                      {l.name || "?"}
                    </span>
                    {l.badge === "og" && (
                      <span className="chain-badge is-og" title="Aura matches verified OG owner">
                        ✓ OG
                      </span>
                    )}
                    {l.badge === "imposter" && (
                      <span className="chain-badge is-imposter" title="Aura does not match claimed OG name">
                        ⚠ imposter
                      </span>
                    )}
                    <span className="chain-meta mono">
                      {formatBlockAge(l.block, feed.headBlock)} · blk{" "}
                      {formatDecimalGroup(BigInt(l.block))}
                    </span>
                  </div>
                  <p className="chain-line-text">{l.text}</p>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* ON-CHAIN COMPOSER (`QING.Chat(lau, msg)` / `LAU.Chat(msg)` + inline Join via txGate) */}
        {gate && wallet && (
          <div className="chain-composer-box">
            {blocker ? (
              <div className="chain-composer-blocker">
                <p className="wallet-auth-copy">{blocker}</p>
                <div className="door-step-btns">
                  {!account && onOpenWallet && (
                    <button type="button" className="mini-pill-btn is-primary" onClick={onOpenWallet}>
                      Connect Wallet
                    </button>
                  )}
                  {account && (!lau || !username) && onOpenOnboarding && (
                    <button type="button" className="mini-pill-btn is-primary" onClick={onOpenOnboarding}>
                      Guided Onboarding →
                    </button>
                  )}
                </div>
                {joinSteps.length > 0 && (
                  <div className="door-step-list">
                    {joinSteps.map((st) => (
                      <div key={st.kind} className="door-step-row">
                        <span className="door-step-label">{st.label}</span>
                        <div className="door-step-btns">
                          <button
                            type="button"
                            className="mini-pill-btn"
                            disabled={busy}
                            onClick={() => void runJoinStep(st, false)}
                          >
                            DRYRUN
                          </button>
                          <button
                            type="button"
                            className="mini-pill-btn is-primary"
                            disabled={busy}
                            onClick={() => void runJoinStep(st, true)}
                          >
                            {busy ? "…" : "Send"}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <form className="chain-composer-form" onSubmit={handleFormSubmit}>
                <input
                  type="text"
                  className="atelier-input"
                  value={draft}
                  maxLength={CHAIN_CHAT_MAX_CHARS}
                  disabled={busy}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && e.nativeEvent.isComposing) {
                      e.preventDefault();
                    }
                  }}
                  placeholder={
                    isVoid
                      ? `Write permanently to The Void as ${username} (LAU.Chat · gas only)…`
                      : `Write permanently to this QING Hall as ${username} (QING.Chat · gas only)…`
                  }
                  aria-label={isVoid ? "On-chain Void message" : "On-chain QING Hall message"}
                />
                <div className="door-step-btns">
                  <button
                    type="button"
                    className="mini-pill-btn"
                    disabled={busy || draft.trim() === ""}
                    onClick={() => void runPost(false)}
                  >
                    DRYRUN
                  </button>
                  <button
                    type="submit"
                    className="mini-pill-btn is-primary"
                    disabled={busy || draft.trim() === ""}
                  >
                    {busy ? "TxGate…" : "Post ⛓"}
                  </button>
                </div>
              </form>
            )}

            {postStatus && (
              <div className={`desk-feedback is-${postStatus.tone}`} role="status" aria-live="polite">
                <div className="desk-feedback-head mono">
                  <span>{postStatus.text}</span>
                  {postStatus.txHash && (
                    <a
                      href={`${EXPLORER_TX}${postStatus.txHash}`}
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
          </div>
        )}

        <footer className="chain-drawer-foot mono">
          <span>
            {feed.headBlock > 0
              ? `Head block ${formatDecimalGroup(BigInt(feed.headBlock))}${feed.partial ? " (partial scan)" : ""}`
              : "PulseChain LogEvent board"}
          </span>
          <span>{isVoid ? "LAU.Chat(string) · 0x21516fc4" : "QING.Chat(LAU, string) · 0xb340a780"}</span>
        </footer>
      </aside>
    );
  }

  if (mode.kind === "scenes") {
    const scene = VOID_SEVEN_SCENES[sceneIdx]!;
    const prevIdx = (sceneIdx + VOID_SEVEN_SCENES.length - 1) % VOID_SEVEN_SCENES.length;
    const nextIdx = (sceneIdx + 1) % VOID_SEVEN_SCENES.length;

    return (
      <aside className="atelier-popover chain-drawer" aria-label="Seven Scenes Terminal">
        <header className="tv-bezel-head">
          <div>
            <span className="tv-eyebrow mono" style={{ color: scene.color }}>
              LAYER {sceneIdx + 1} OF {VOID_SEVEN_SCENES.length} · {scene.layer.toUpperCase()} ·{" "}
              {scene.contracts}
            </span>
            <h2 className="popover-title">{scene.title}</h2>
          </div>
          <button type="button" className="icon-close" onClick={onClose} aria-label="Step away">
            ×
          </button>
        </header>

        <div className="scenes-spectrum" aria-hidden="true">
          {VOID_SEVEN_SCENES.map((s, i) => (
            <button
              key={s.layer}
              type="button"
              className={i === sceneIdx ? "spectrum-pip is-active" : "spectrum-pip"}
              style={{ background: s.color }}
              onClick={() => {
                setSceneIdx(i);
                setLookedCloser(false);
              }}
              title={`${i + 1} · ${s.title}`}
            />
          ))}
        </div>

        <div className="chain-screen is-live">
          <p className="scene-body">{scene.text}</p>
          {lookedCloser && (
            <p className="scene-look" style={{ color: scene.color }}>
              {scene.look}
            </p>
          )}
        </div>

        <footer className="scenes-actions">
          <button
            type="button"
            className="mini-pill-btn"
            onClick={() => {
              setSceneIdx(prevIdx);
              setLookedCloser(false);
            }}
          >
            ← Inward ({VOID_SEVEN_SCENES[prevIdx]!.title})
          </button>
          <button
            type="button"
            className="mini-pill-btn is-accent"
            onClick={() => setLookedCloser((v) => !v)}
          >
            {lookedCloser ? "Hide closer look" : "Look closer"}
          </button>
          <button
            type="button"
            className="mini-pill-btn"
            onClick={() => {
              setSceneIdx(nextIdx);
              setLookedCloser(false);
            }}
          >
            Outward ({VOID_SEVEN_SCENES[nextIdx]!.title}) →
          </button>
        </footer>
      </aside>
    );
  }

  if (mode.kind === "seal") {
    const toggleSlot = (idx: number) => {
      if (sealStatus === "open") return;
      const next = sealPicks.includes(idx)
        ? sealPicks.filter((p) => p !== idx)
        : [...sealPicks, idx];
      if (next.length < 3) {
        setSealPicks(next);
        setSealStatus("wait");
        return;
      }
      const pickedCounts = next.map((i) => seal.counts[i]!).sort((a, b) => a - b);
      const ok =
        pickedCounts.length === 3 &&
        pickedCounts[0] === seal.targetCounts[0] &&
        pickedCounts[1] === seal.targetCounts[1] &&
        pickedCounts[2] === seal.targetCounts[2];
      if (ok) {
        setSealPicks(next);
        setSealStatus("open");
      } else {
        setSealPicks([]);
        setSealStatus("jam");
      }
    };

    return (
      <aside className="atelier-popover chain-drawer" aria-label="The Seal">
        <header className="tv-bezel-head">
          <div>
            <span className="tv-eyebrow mono">THE VOID · LOCAL SEAL PUZZLE</span>
            <h2 className="popover-title">The Ouroboros Seal</h2>
          </div>
          <button type="button" className="icon-close" onClick={onClose} aria-label="Close seal">
            ×
          </button>
        </header>

        <div className="chain-screen is-live">
          <p className="scene-body">{seal.riddleText}</p>
          <div className="seal-grid">
            {seal.counts.map((count, idx) => {
              const selected = sealPicks.includes(idx);
              return (
                <button
                  key={idx}
                  type="button"
                  className={selected ? "seal-slot is-selected" : "seal-slot"}
                  onClick={() => toggleSlot(idx)}
                >
                  <span className="seal-dots mono">{"✦".repeat(count)}</span>
                  <span className="seal-count mono">{count}</span>
                </button>
              );
            })}
          </div>
          {sealStatus === "jam" && (
            <p className="seal-feedback is-jam">The seal jams and resets. Try another three.</p>
          )}
          {sealStatus === "open" && (
            <p className="seal-feedback is-open">{VOID_SEAL_REVEAL}</p>
          )}
        </div>
      </aside>
    );
  }

  // Room Cipher Console (QING Hall left console)
  const puzzle = buildRoomCipherPuzzle(mode.territory);
  const solved = cipherPick === puzzle.answerIndex;

  return (
    <aside className="atelier-popover chain-drawer" aria-label="Room Cipher Console">
      <header className="tv-bezel-head">
        <div>
          <span className="tv-eyebrow mono">
            {mode.territory.name.toUpperCase()} · ROOM CIPHER (LOCAL PUZZLE)
          </span>
          <h2 className="popover-title">Decode the Room Keystream</h2>
        </div>
        <button type="button" className="icon-close" onClick={onClose} aria-label="Close cipher">
          ×
        </button>
      </header>

      <div className="chain-screen is-live">
        <p className="tv-standby-sub">{puzzle.source}</p>
        <p className="mono cipher-meta">
          Base = {puzzle.base} · Waat = {mode.territory.waat.slice(0, 18)}…
        </p>
        <div className="cipher-options">
          {puzzle.options.map((exp, idx) => (
            <button
              key={exp}
              type="button"
              className={
                cipherPick === idx
                  ? idx === puzzle.answerIndex
                    ? "explorer-chip is-live is-active"
                    : "explorer-chip is-active"
                  : "explorer-chip"
              }
              onClick={() => setCipherPick(idx)}
            >
              exp = {exp}
            </button>
          ))}
        </div>
        {cipherPick !== null && (
          <p className={solved ? "seal-feedback is-open" : "seal-feedback is-jam"}>
            {solved
              ? `Decoded: "${puzzle.plain}"`
              : "Garbled keystream (· · · ▒ · ·) — check 2 + Waat mod 997."}
          </p>
        )}
      </div>
    </aside>
  );
}
