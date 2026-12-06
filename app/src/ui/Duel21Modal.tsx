import { useCallback, useEffect, useRef, useState } from "react";
import type { Address } from "viem";
import { encodeErc20Transfer, loadActionAbi } from "@/core/chain/actions";
import { AFFECTION_ADDRESS, EXPLORER_TX } from "@/core/chain/addresses";
import type { GateApi } from "@/core/chain/GateContext";
import type { WalletApi } from "@/core/wallet/WalletContext";
import { Duel21, practiceCardHash } from "@/games/duel21";
import {
  IDLE_CLAIM_MS,
  NetMatch,
  formatStakeAffection,
  loadAgreedStake,
  wagerCode,
  wagerIOwe,
  wagerPayRefusal,
  wagerText,
} from "@/games/netMatch";
import { shortWallet } from "@/net/proto";

export interface Duel21ModalProps {
  readonly open: boolean;
  readonly venueTitle: string;
  readonly signedInWallet: string;
  readonly activeMatch: NetMatch | null;
  readonly matchVersion: number;
  readonly wallet: WalletApi;
  readonly gate: GateApi;
  readonly resolveChainName: (wallet: string) => string;
  readonly onSendMove: (matchId: string, op: string, args?: readonly number[]) => boolean;
  readonly onConfirmStake: (matchId: string, ok: boolean) => boolean;
  readonly onRecheckWager: (matchId: string) => void;
  readonly onOpenSocial: () => void;
  readonly onClose: () => void;
}

function PixelCard({ card }: { readonly card: number }) {
  const { rank, suit, red } = Duel21.cardParts(card);
  return (
    <div
      className={red ? "duel21-card is-red" : "duel21-card is-ink"}
      aria-label={`${rank} of ${suit}`}
    >
      <span className="duel21-card-corner top mono">
        {rank}
        {suit}
      </span>
      <span className="duel21-card-pip">{suit}</span>
      <span className="duel21-card-corner bot mono">
        {rank}
        {suit}
      </span>
    </div>
  );
}

/**
 * Interactive Pixel Atelier Twenty-One (`Duel21`) Modal (`<dialog>` native top-layer).
 * Plays instant Solo Practice against the House Dealer (deterministic SHA-256 seeds)
 * OR live cross-client `NetMatch` head-to-head games dealt from real PulseChain block hashes.
 */
export function Duel21Modal({
  open,
  venueTitle,
  signedInWallet,
  activeMatch,
  matchVersion,
  wallet,
  gate,
  resolveChainName,
  onSendMove,
  onConfirmStake,
  onRecheckWager,
  onOpenSocial,
  onClose,
}: Duel21ModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const practiceRef = useRef<Duel21>(new Duel21());
  const practiceRoundRef = useRef<number>(1);

  const [mode, setMode] = useState<"live" | "practice">(() => (activeMatch ? "live" : "practice"));
  const [practiceSeedHex, setPracticeSeedHex] = useState<string>("");
  const [practiceTick, setPracticeTick] = useState(0);
  const [practiceLog, setPracticeLog] = useState<string>("Deal a fresh hand to play Twenty-One.");
  const [payBusy, setPayBusy] = useState(false);
  const [payFeedback, setPayFeedback] = useState<{
    readonly tone: "ok" | "warn" | "info";
    readonly text: string;
    readonly txHash?: string;
  } | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const startFreshPractice = useCallback(() => {
    const d = new Duel21();
    const round = practiceRoundRef.current++;
    const seed = practiceCardHash(`deal:${round}:${Date.now()}`);
    d.deal(seed);
    practiceRef.current = d;
    setPracticeSeedHex(seed);
    setPracticeLog(
      `Dealt 2 cards each from local SHA-256 seed ${seed.slice(0, 10)}… — your move (Hit or Stand).`,
    );
    setPracticeTick((v) => v + 1);
  }, []);

  // Auto-deal first practice hand when opened with no dealt hand
  useEffect(() => {
    if (open && !practiceRef.current.dealt) {
      startFreshPractice();
    }
  }, [open, startFreshPractice]);

  useEffect(() => {
    if (activeMatch && activeMatch.m.kind === "cards") {
      setMode("live");
    }
  }, [activeMatch, matchVersion]);

  useEffect(() => {
    if (!open) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 2000);
    return () => window.clearInterval(id);
  }, [open]);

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

  const liveMatch = mode === "live" && activeMatch && activeMatch.m.kind === "cards" ? activeMatch : null;
  const game: Duel21 = liveMatch ? (liveMatch.m.game as Duel21) : practiceRef.current;
  const myIndex: -1 | 0 | 1 = liveMatch ? liveMatch.indexOf(signedInWallet) : 0;

  // House dealer auto-play in solo practice once Player 0 stands
  useEffect(() => {
    if (!open || liveMatch) return;
    const d = practiceRef.current;
    if (!d.dealt || d.over() || d.turn !== 1) return;
    const timer = window.setTimeout(() => {
      const p0Total = Duel21.total(d.hands[0]);
      const dealerTotal = Duel21.total(d.hands[1]);
      if (dealerTotal < 17 || (dealerTotal < p0Total && dealerTotal < 21)) {
        const hitSeed = practiceCardHash(`dealer:${practiceRoundRef.current}:${d.draws}:${Date.now()}`);
        const res = d.hit(1, hitSeed);
        if (res.ok && res.card !== undefined) {
          setPracticeLog(
            `House hits → ${Duel21.cardName(res.card)}${res.bust ? " · BUST! You win!" : ""}`,
          );
        }
      } else {
        d.stand(1);
        const a = Duel21.total(d.hands[0]);
        const b = Duel21.total(d.hands[1]);
        setPracticeLog(
          d.winner === 2
            ? `House stands at ${b} — PUSH (${a} each).`
            : d.winner === 0
              ? `House stands at ${b} — You win (${a} vs ${b})!`
              : `House stands at ${b} — House wins (${b} vs ${a}).`,
        );
      }
      setPracticeTick((v) => v + 1);
    }, 520);
    return () => window.clearTimeout(timer);
  }, [open, liveMatch, practiceTick]);

  const canAct = liveMatch
    ? liveMatch.m.status === "playing" &&
      !liveMatch.m.abandoned &&
      !liveMatch.m.disputed &&
      game.dealt &&
      !game.over() &&
      myIndex >= 0 &&
      game.turn === myIndex &&
      liveMatch.m.waiting === ""
    : game.dealt && !game.over() && game.turn === 0;

  const handleHit = useCallback(() => {
    if (!canAct) return;
    if (liveMatch) {
      onSendMove(liveMatch.id(), "hit");
      return;
    }
    const d = practiceRef.current;
    const seed = practiceCardHash(`hit:${practiceRoundRef.current}:${d.draws}:${Date.now()}`);
    const r = d.hit(0, seed);
    if (r.ok && r.card !== undefined) {
      setPracticeLog(
        `You hit → ${Duel21.cardName(r.card)} (total ${Duel21.total(d.hands[0])})${r.bust ? " · BUST! House wins." : ""}`,
      );
      setPracticeTick((v) => v + 1);
    }
  }, [canAct, liveMatch, onSendMove]);

  const handleStand = useCallback(() => {
    if (!canAct) return;
    if (liveMatch) {
      onSendMove(liveMatch.id(), "stand");
      return;
    }
    const d = practiceRef.current;
    const r = d.stand(0);
    if (r.ok) {
      setPracticeLog(`You stand on ${Duel21.total(d.hands[0])}. House is drawing…`);
      setPracticeTick((v) => v + 1);
    }
  }, [canAct, liveMatch, onSendMove]);

  const handlePayWager = useCallback(async () => {
    if (!liveMatch || payBusy) return;
    const m = liveMatch.m;
    const connected = wallet.account?.toLowerCase() ?? "";
    if (!connected) {
      setPayFeedback({
        tone: "warn",
        text: "Connect or unlock your player wallet first to settle the wager via TxGate.",
      });
      return;
    }
    const localAgreed = loadAgreedStake(m.id, connected);
    const refusal = wagerPayRefusal(m, connected, localAgreed);
    if (refusal !== "") {
      setPayFeedback({ tone: "warn", text: `Blocked: ${refusal}.` });
      return;
    }
    setPayBusy(true);
    setPayFeedback({
      tone: "info",
      text: `Running DRYRUN for AFFECTION.transfer(${shortWallet(m.winner)}, ${formatStakeAffection(m.stake)})…`,
    });
    try {
      const abi = await loadActionAbi("IERC20.json");
      const data = encodeErc20Transfer(m.winner as Address, m.stake);
      const outcome = await gate.send({
        to: AFFECTION_ADDRESS,
        data,
        account: wallet.account as Address,
        abi,
        meta: {
          source: "manual",
          label: `Twenty-One #${m.id} honour-bound wager (${formatStakeAffection(m.stake)})`,
        },
      });
      if (outcome.status === "sent") {
        const blkTxt =
          outcome.receipt?.blockNumber !== null && outcome.receipt?.blockNumber !== undefined
            ? `block ${outcome.receipt.blockNumber.toString()}`
            : "pending block";
        setPayFeedback({
          tone: "ok",
          text: `Wager transfer broadcast (${blkTxt}) — re-checking chain Transfer log…`,
          txHash: outcome.txHash,
        });
        onRecheckWager(m.id);
      } else if (outcome.status === "aborted") {
        setPayFeedback({ tone: "warn", text: `Cancelled: ${outcome.reason}` });
      } else if (outcome.status === "denied") {
        setPayFeedback({ tone: "warn", text: outcome.reasons.join("; ") });
      } else if (outcome.status === "sim-failed") {
        setPayFeedback({
          tone: "warn",
          text:
            outcome.envelope.sim?.error?.decoded ||
            outcome.envelope.sim?.error?.message ||
            "DRYRUN reverted.",
        });
      } else {
        setPayFeedback({ tone: "warn", text: "Wallet signer unavailable." });
      }
    } catch (err) {
      setPayFeedback({
        tone: "warn",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setPayBusy(false);
    }
  }, [liveMatch, payBusy, wallet.account, gate, onRecheckWager]);

  const p0Name = liveMatch ? resolveChainName(liveMatch.m.players[0]) : "You";
  const p1Name = liveMatch ? resolveChainName(liveMatch.m.players[1]) : "House Dealer";
  const p0Total = Duel21.total(game.hands[0]);
  const p1Total = Duel21.total(game.hands[1]);
  const p0Soft = Duel21.isSoft(game.hands[0]);
  const p1Soft = Duel21.isSoft(game.hands[1]);

  const claimReady =
    liveMatch !== null &&
    (myIndex === 0 || myIndex === 1) &&
    liveMatch.claimableBy(myIndex, nowMs);
  const idleSecsLeft =
    liveMatch !== null
      ? Math.max(0, Math.ceil((IDLE_CLAIM_MS - (nowMs - liveMatch.lastMoveTime())) / 1000))
      : 0;

  const connectedLower = wallet.account?.toLowerCase() ?? "";
  const showPayButton =
    liveMatch !== null &&
    wagerIOwe(liveMatch.m, connectedLower || signedInWallet.toLowerCase()) &&
    !liveMatch.m.disputed;

  return (
    <dialog
      ref={dialogRef}
      className="atelier-modal game-modal duel21-modal"
      aria-labelledby="duel21-modal-title"
      closedby="any"
      onClose={onClose}
    >
      <div className="game-modal-shell">
        <header className="game-modal-head">
          <div>
            <span className="game-modal-eyebrow">
              {venueTitle.toUpperCase()} · SHA-256 BLOCK-HASH DECK
            </span>
            <h1 id="duel21-modal-title" className="game-modal-title">
              Twenty-One · Duel21
            </h1>
          </div>
          <div className="game-mode-switch" role="tablist" aria-label="Twenty-One mode">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "practice"}
              className={mode === "practice" ? "game-tab is-active" : "game-tab"}
              onClick={() => setMode("practice")}
            >
              Solo Practice
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "live"}
              className={mode === "live" ? "game-tab is-active" : "game-tab"}
              onClick={() => setMode("live")}
            >
              Live Match {activeMatch && activeMatch.m.kind === "cards" ? `(#${activeMatch.id()})` : ""}
            </button>
          </div>
          <button
            type="button"
            className="icon-close"
            onClick={onClose}
            aria-label="Close Twenty-One table"
            autoFocus
          >
            ×
          </button>
        </header>

        {/* Seed & Status Banner */}
        <div className="duel21-seed-bar mono">
          {liveMatch ? (
            <>
              <span>MATCH #{liveMatch.id()}</span>
              <span>
                DEAL BLOCK:{" "}
                {liveMatch.m.dealBlock >= 0 ? `#${liveMatch.m.dealBlock.toLocaleString("en-US")}` : "…"}
              </span>
              <span>DECK LEFT: {game.deck.length}/52</span>
            </>
          ) : (
            <>
              <span>PRACTICE SEED: {practiceSeedHex ? `${practiceSeedHex.slice(0, 12)}…` : "—"}</span>
              <span>DECK LEFT: {game.deck.length}/52</span>
            </>
          )}
        </div>

        {mode === "live" && !liveMatch && (
          <div className="game-banner is-info">
            <span>
              No live Twenty-One duel active yet. Invite any signed-in player from Online &amp; Invites
              to deal from live PulseChain block hashes!
            </span>
            <button type="button" className="action-btn-sm" onClick={onOpenSocial}>
              Challenge Player [P]
            </button>
          </div>
        )}

        {liveMatch && liveMatch.m.waiting !== "" && (
          <div className="game-banner is-info mono">{liveMatch.m.waiting}</div>
        )}

        {liveMatch && liveMatch.m.status === "confirm" && !liveMatch.m.abandoned && (
          <div className="game-banner is-warn">
            <span>{wagerText(liveMatch.m, signedInWallet, resolveChainName)}</span>
            <div className="game-banner-actions">
              {(myIndex === 0 || myIndex === 1) && !liveMatch.m.stakeOk[myIndex] && (
                <button
                  type="button"
                  className="action-btn-sm"
                  onClick={() => onConfirmStake(liveMatch.id(), true)}
                >
                  Confirm {formatStakeAffection(liveMatch.m.stake)} Stake
                </button>
              )}
              {myIndex >= 0 && (
                <button
                  type="button"
                  className="ghost-btn-sm"
                  onClick={() => onConfirmStake(liveMatch.id(), false)}
                >
                  Play Without Stake
                </button>
              )}
            </div>
          </div>
        )}

        {liveMatch && liveMatch.m.status !== "confirm" && wagerCode(liveMatch.m) !== "none" && (
          <div className={showPayButton ? "game-banner is-warn" : "game-banner is-info"}>
            <span>{wagerText(liveMatch.m, signedInWallet, resolveChainName)}</span>
            <div className="game-banner-actions">
              {showPayButton && (
                <button
                  type="button"
                  className="action-btn-sm"
                  disabled={payBusy}
                  onClick={() => void handlePayWager()}
                >
                  {payBusy ? "Simulating…" : `Pay ${formatStakeAffection(liveMatch.m.stake)} via TxGate`}
                </button>
              )}
              {liveMatch.over() && wagerCode(liveMatch.m) !== "paid" && (
                <button
                  type="button"
                  className="ghost-btn-sm"
                  onClick={() => onRecheckWager(liveMatch.id())}
                >
                  Re-check Chain
                </button>
              )}
            </div>
          </div>
        )}

        {payFeedback && (
          <div className={`game-banner is-${payFeedback.tone}`}>
            <span>{payFeedback.text}</span>
            {payFeedback.txHash && (
              <a
                href={`${EXPLORER_TX}${payFeedback.txHash}`}
                target="_blank"
                rel="noreferrer"
                className="inline-link mono"
              >
                Explorer ↗
              </a>
            )}
          </div>
        )}

        {/* Felt Table with Both Hands */}
        <div className="duel21-felt">
          {/* Player 1 / Opponent Hand */}
          <section
            className={
              game.turn === 1 && !game.over()
                ? "duel21-hand-zone is-active"
                : "duel21-hand-zone"
            }
          >
            <div className="duel21-hand-head">
              <span className="duel21-hand-name">
                {p1Name}
                {game.stood[1] && <em className="duel21-tag">STOOD</em>}
                {p1Total > 21 && <em className="duel21-tag is-bust">BUST</em>}
                {game.winner === 1 && <em className="duel21-tag is-win">WINNER</em>}
              </span>
              <span className="duel21-score mono">
                {game.hands[1].length > 0 ? p1Total : "—"}
                {p1Soft && p1Total <= 21 ? " soft" : ""}
              </span>
            </div>
            <div className="duel21-cards-row">
              {game.hands[1].length === 0 ? (
                <span className="duel21-empty-cards mono">Waiting for deal block…</span>
              ) : (
                game.hands[1].map((c, idx) => <PixelCard key={`${c}-${idx}`} card={c} />)
              )}
            </div>
          </section>

          <div className="duel21-divider mono">
            {game.over()
              ? game.winner === 2
                ? "PUSH · EQUAL TOTALS"
                : `${game.winner === 0 ? p0Name : p1Name} WINS (${p0Total} vs ${p1Total})`
              : game.dealt
                ? `${game.turn === 0 ? p0Name : p1Name} TO ACT · PUBLIC RACE TO 21`
                : "AWAITING BLOCK HASH"}
          </div>

          {/* Player 0 / Local Hand */}
          <section
            className={
              game.turn === 0 && !game.over()
                ? "duel21-hand-zone is-active"
                : "duel21-hand-zone"
            }
          >
            <div className="duel21-hand-head">
              <span className="duel21-hand-name">
                {p0Name}
                {game.stood[0] && <em className="duel21-tag">STOOD</em>}
                {p0Total > 21 && <em className="duel21-tag is-bust">BUST</em>}
                {game.winner === 0 && <em className="duel21-tag is-win">WINNER</em>}
              </span>
              <span className="duel21-score mono">
                {game.hands[0].length > 0 ? p0Total : "—"}
                {p0Soft && p0Total <= 21 ? " soft" : ""}
              </span>
            </div>
            <div className="duel21-cards-row">
              {game.hands[0].length === 0 ? (
                <span className="duel21-empty-cards mono">Waiting for deal block…</span>
              ) : (
                game.hands[0].map((c, idx) => <PixelCard key={`${c}-${idx}`} card={c} />)
              )}
            </div>
          </section>
        </div>

        {/* Action Controls */}
        <div className="duel21-actions-bar">
          <button
            type="button"
            className="action-btn"
            disabled={!canAct}
            onClick={handleHit}
          >
            Hit (Draw Card)
          </button>
          <button
            type="button"
            className="ghost-btn"
            disabled={!canAct}
            onClick={handleStand}
          >
            Stand ({myIndex === 1 ? p1Total : p0Total})
          </button>
          {mode === "practice" && (
            <button type="button" className="ghost-btn" onClick={startFreshPractice}>
              New Deal
            </button>
          )}
        </div>

        <footer className="game-modal-foot">
          <div className="game-log-line mono">
            {liveMatch
              ? liveMatch.m.events[liveMatch.m.events.length - 1] ?? `Match #${liveMatch.id()}`
              : practiceLog}
          </div>
          <div className="game-foot-actions">
            {liveMatch &&
              !liveMatch.over() &&
              !liveMatch.m.abandoned &&
              (myIndex === 0 || myIndex === 1) && (
                <>
                  {!liveMatch.m.seated[myIndex] && (
                  <button
                    type="button"
                    className="ghost-btn-sm"
                    onClick={() => onSendMove(liveMatch.id(), "sit")}
                  >
                    Sit Down
                  </button>
                )}
                {claimReady && (
                  <button
                    type="button"
                    className="action-btn-sm"
                    onClick={() => onSendMove(liveMatch.id(), "claim")}
                  >
                    Claim Idle Win
                  </button>
                )}
                {!claimReady && liveMatch.m.status === "playing" && game.turn !== myIndex && (
                  <span className="game-idle-hint mono">
                    Claim in {Math.floor(idleSecsLeft / 60)}m {idleSecsLeft % 60}s
                  </span>
                )}
                <button
                  type="button"
                  className="ghost-btn-sm is-danger"
                  onClick={() => onSendMove(liveMatch.id(), "concede")}
                >
                  Concede
                </button>
              </>
            )}
          </div>
        </footer>
      </div>
    </dialog>
  );
}
