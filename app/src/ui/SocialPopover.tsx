import { useEffect, useState } from "react";
import type { CleanInvite, OnlinePlayerRow } from "@/net/client";
import {
  JOIN_GAME,
  buildJoinTarget,
  formatJoinWhere,
  inviteBlocker,
  inviteGameTitle,
  inviteSecondsLeft,
  type ActiveLocationKind,
} from "@/net/invites";
import { cleanStake, shortWallet } from "@/net/proto";
import {
  NetMatch,
  formatStakeAffection,
  wagerShort,
  type MatchKind,
} from "@/games/netMatch";

export type SocialTab = "online" | "invites" | "matches";

export interface SocialPopoverProps {
  readonly isOnline: boolean;
  readonly hasInvitesFeature: boolean;
  readonly signedInWallet: string;
  readonly activePlace: ActiveLocationKind;
  readonly activeAddress: string;
  readonly onlineStatus: "idle" | "loading" | "ok" | "error";
  readonly onlineError: string;
  readonly onlineRows: readonly OnlinePlayerRow[];
  readonly invites: readonly CleanInvite[];
  readonly matches: readonly NetMatch[];
  readonly inviteNotice: string;
  readonly resolveChainName: (wallet: string) => string;
  readonly resolveTerritoryName: (roomAddr: string) => string;
  readonly onRefreshOnline: () => void;
  readonly onSendJoinInvite: (targetWallet: string) => void;
  readonly onSendGameInvite: (
    targetWallet: string,
    game: MatchKind,
    stakeText: string,
  ) => void;
  readonly onAnswerInvite: (id: string, answer: "accept" | "decline" | "cancel") => void;
  readonly onOpenMatchTable: (matchId: string) => void;
  readonly onRequestSignIn: () => void;
  readonly onClose: () => void;
}

export function SocialPopover({
  isOnline,
  hasInvitesFeature,
  signedInWallet,
  activePlace,
  activeAddress,
  onlineStatus,
  onlineError,
  onlineRows,
  invites,
  matches,
  inviteNotice,
  resolveChainName,
  resolveTerritoryName,
  onRefreshOnline,
  onSendJoinInvite,
  onSendGameInvite,
  onAnswerInvite,
  onOpenMatchTable,
  onRequestSignIn,
  onClose,
}: SocialPopoverProps) {
  const [tab, setTab] = useState<SocialTab>("online");
  const [stakeDraft, setStakeDraft] = useState<string>("");
  const [nowUnixS, setNowUnixS] = useState<number>(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    const id = window.setInterval(() => {
      setNowUnixS(Math.floor(Date.now() / 1000));
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  const blocker = inviteBlocker({
    isOnline,
    hasInvitesFeature,
    signedInWallet,
  });

  const joinTarget = buildJoinTarget(activePlace, activeAddress);
  const myWallet = signedInWallet.toLowerCase();

  const cleanedStake = cleanStake(stakeDraft);
  const stakeInvalid = cleanedStake === "!";

  const pendingIncomingCount = invites.filter(
    (inv) =>
      inv.state === "pending" &&
      inv.to === myWallet &&
      inviteSecondsLeft(inv, nowUnixS) > 0,
  ).length;

  const liveMatchCount = matches.filter(
    (nm) => !nm.over() && !nm.m.abandoned && !nm.m.disputed,
  ).length;

  const sortedInvites = [...invites].sort((a, b) => {
    const aPend = a.state === "pending" ? 1 : 0;
    const bPend = b.state === "pending" ? 1 : 0;
    if (aPend !== bPend) return bPend - aPend;
    return b.created - a.created;
  });

  const sortedMatches = [...matches].sort((a, b) => {
    const aLive = !a.over() && !a.m.abandoned ? 1 : 0;
    const bLive = !b.over() && !b.m.abandoned ? 1 : 0;
    if (aLive !== bLive) return bLive - aLive;
    return b.rec.created - a.rec.created;
  });

  const otherOnline = onlineRows.filter((r) => r.wallet.toLowerCase() !== myWallet);

  return (
    <section
      className="atelier-popover social-popover"
      aria-label="Online Roster, Invites and Table Matches"
    >
      <header className="popover-head">
        <div>
          <h2 className="popover-title">Online &amp; Invites</h2>
          <p className="popover-sub">
            Chain-verified LAU roster · Join me · Pool &amp; Twenty-One
          </p>
        </div>
        <button
          type="button"
          className="icon-close"
          onClick={onClose}
          aria-label="Close social roster"
        >
          ×
        </button>
      </header>

      <div className="social-tabs" role="tablist" aria-label="Social views">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "online"}
          className={tab === "online" ? "social-tab is-active" : "social-tab"}
          onClick={() => setTab("online")}
        >
          Online ({onlineRows.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "invites"}
          className={tab === "invites" ? "social-tab is-active" : "social-tab"}
          onClick={() => setTab("invites")}
        >
          Invites
          {pendingIncomingCount > 0 && (
            <span className="social-badge">{pendingIncomingCount}</span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "matches"}
          className={tab === "matches" ? "social-tab is-active" : "social-tab"}
          onClick={() => setTab("matches")}
        >
          Matches
          {liveMatchCount > 0 && (
            <span className="social-badge">{liveMatchCount}</span>
          )}
        </button>
        <button
          type="button"
          className="social-refresh-btn"
          disabled={blocker !== "" || onlineStatus === "loading"}
          onClick={onRefreshOnline}
          title="Refresh online players"
        >
          {onlineStatus === "loading" ? "…" : "↻"}
        </button>
      </div>

      {inviteNotice !== "" && (
        <div className="social-notice" role="status">
          {inviteNotice}
        </div>
      )}

      {blocker !== "" ? (
        <div className="social-blocker">
          <p>{blocker}</p>
          {isOnline && hasInvitesFeature && signedInWallet === "" && (
            <button
              type="button"
              className="action-btn"
              onClick={onRequestSignIn}
            >
              Sign In to Game Server
            </button>
          )}
        </div>
      ) : tab === "online" ? (
        <div className="social-body" role="tabpanel">
          {!joinTarget.ok && (
            <p className="social-hint">{joinTarget.error}</p>
          )}

          <label className="social-stake-row">
            <span className="social-stake-label mono">OPTIONAL Ⓐ STAKE</span>
            <input
              type="text"
              inputMode="decimal"
              value={stakeDraft}
              onChange={(e) => setStakeDraft(e.target.value)}
              placeholder="0 (free) or e.g. 5"
              className={stakeInvalid ? "social-stake-input is-err mono" : "social-stake-input mono"}
              aria-label="Optional honour-bound AFFECTION stake"
            />
          </label>
          {stakeInvalid && (
            <p className="social-hint">
              Stake must be a number of Ⓐ (e.g. 5 or 0.25), or blank for free.
            </p>
          )}

          {onlineStatus === "loading" && onlineRows.length === 0 ? (
            <p className="social-empty">Loading signed-in players…</p>
          ) : onlineStatus === "error" ? (
            <p className="social-empty">
              Could not read online roster: {onlineError || "—"}
            </p>
          ) : otherOnline.length === 0 ? (
            <p className="social-empty">
              {onlineRows.length > 0
                ? "You are the only signed-in player online right now."
                : "No signed-in players online right now."}
            </p>
          ) : (
            <ul className="social-list">
              {otherOnline.map((row) => {
                // SECURITY LAW (AGENTS.md §3.3): NEVER trust raw row.name!
                const verifiedName = resolveChainName(row.wallet);
                const where =
                  row.room !== ""
                    ? resolveTerritoryName(row.room)
                    : "In transit";
                const rowWallet = row.wallet.toLowerCase();
                const isPendingGame = (g: string) =>
                  invites.some(
                    (inv) =>
                      inv.state === "pending" &&
                      inv.game === g &&
                      inv.from === myWallet &&
                      inv.to === rowWallet &&
                      inviteSecondsLeft(inv, nowUnixS) > 0,
                  );

                const joinSent = isPendingGame(JOIN_GAME);
                const poolSent = isPendingGame("pool");
                const cardsSent = isPendingGame("cards");

                return (
                  <li key={row.wallet} className="social-row is-stacked">
                    <div className="social-row-info">
                      <div className="social-row-name">
                        <span>{verifiedName}</span>
                        {row.busy && (
                          <span className="social-busy-pill">IN MATCH</span>
                        )}
                      </div>
                      <div className="social-row-meta mono">
                        {shortWallet(row.wallet)} · {where}
                      </div>
                    </div>
                    <div className="social-challenge-group">
                      <button
                        type="button"
                        className="social-invite-btn"
                        disabled={!joinTarget.ok || joinSent}
                        onClick={() => onSendJoinInvite(row.wallet)}
                        title={
                          !joinTarget.ok
                            ? joinTarget.error
                            : "Ask this player to warp to your location"
                        }
                      >
                        {joinSent ? "Sent…" : "Join me"}
                      </button>
                      <button
                        type="button"
                        className="social-invite-btn is-game"
                        disabled={!joinTarget.ok || stakeInvalid || poolSent}
                        onClick={() => onSendGameInvite(row.wallet, "pool", stakeDraft)}
                        title="Challenge to cross-client 8-Ball Pool"
                      >
                        {poolSent ? "Pool…" : "🎱 Pool"}
                      </button>
                      <button
                        type="button"
                        className="social-invite-btn is-game"
                        disabled={!joinTarget.ok || stakeInvalid || cardsSent}
                        onClick={() => onSendGameInvite(row.wallet, "cards", stakeDraft)}
                        title="Challenge to cross-client Twenty-One"
                      >
                        {cardsSent ? "21…" : "🃏 21"}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : tab === "invites" ? (
        <div className="social-body" role="tabpanel">
          {sortedInvites.length === 0 ? (
            <p className="social-empty">
              No invites yet this session. Pick a signed-in player in the Online
              tab to send a Join, Pool, or Twenty-One invite.
            </p>
          ) : (
            <ul className="social-list">
              {sortedInvites.map((inv) => {
                const isMine = inv.from === myWallet;
                const peerWallet = isMine ? inv.to : inv.from;
                const verifiedPeer = resolveChainName(peerWallet);
                const territoryName = resolveTerritoryName(inv.room);
                const stakeSuffix = inv.stake !== "" ? ` · ${inv.stake} Ⓐ` : "";
                const where =
                  inv.game === JOIN_GAME
                    ? formatJoinWhere(territoryName, inv.door, inv.room)
                    : `${inviteGameTitle(inv.game)} @ ${territoryName}${stakeSuffix}`;
                const secsLeft = inviteSecondsLeft(inv, nowUnixS);
                const effectiveState =
                  inv.state === "pending" && inv.expires > 0 && secsLeft <= 0
                    ? "expired"
                    : inv.state;

                return (
                  <li key={inv.id} className="social-invite-card">
                    <div className="social-invite-top">
                      <span className="social-invite-dir">
                        {isMine ? `To ${verifiedPeer}` : `From ${verifiedPeer}`}
                      </span>
                      <span
                        className={`social-state-pill is-${effectiveState}`}
                      >
                        {effectiveState === "pending" && inv.expires > 0
                          ? `${secsLeft}s`
                          : effectiveState}
                      </span>
                    </div>
                    <div className="social-invite-where">
                      {inv.game === JOIN_GAME
                        ? isMine
                          ? `Join you at ${where}`
                          : `Asks you to join at ${where}`
                        : where}
                    </div>
                    {effectiveState === "pending" && (
                      <div className="social-invite-actions">
                        {!isMine ? (
                          <>
                            <button
                              type="button"
                              className="social-accept-btn"
                              onClick={() => onAnswerInvite(inv.id, "accept")}
                            >
                              {inv.game === JOIN_GAME ? "Accept & Warp" : "Accept & Play"}
                            </button>
                            <button
                              type="button"
                              className="social-decline-btn"
                              onClick={() => onAnswerInvite(inv.id, "decline")}
                            >
                              Decline
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="social-decline-btn"
                            onClick={() => onAnswerInvite(inv.id, "cancel")}
                          >
                            Cancel
                          </button>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : (
        <div className="social-body" role="tabpanel">
          {sortedMatches.length === 0 ? (
            <p className="social-empty">
              No live or completed head-to-head table matches this session.
            </p>
          ) : (
            <ul className="social-list">
              {sortedMatches.map((nm) => {
                const m = nm.m;
                const p0 = resolveChainName(m.players[0]);
                const p1 = resolveChainName(m.players[1]);
                const stateLabel = m.abandoned
                  ? "abandoned"
                  : m.disputed
                    ? "disputed"
                    : m.status === "over"
                      ? m.push
                        ? "push"
                        : `${resolveChainName(m.winner)} won`
                      : m.status === "confirm"
                        ? `confirm ${formatStakeAffection(m.stake)}`
                        : "live";

                return (
                  <li key={m.id} className="social-invite-card">
                    <div className="social-invite-top">
                      <span className="social-invite-dir">
                        {inviteGameTitle(m.kind)} #{m.id}
                      </span>
                      <span
                        className={`social-state-pill ${m.status === "playing" && !m.abandoned ? "is-pending" : "is-accepted"}`}
                      >
                        {stateLabel}
                      </span>
                    </div>
                    <div className="social-invite-where">
                      {p0} vs {p1} · {resolveTerritoryName(m.room)}
                    </div>
                    <div className="social-row-meta mono">
                      {wagerShort(m, myWallet)}
                    </div>
                    <div className="social-invite-actions">
                      <button
                        type="button"
                        className="social-accept-btn"
                        onClick={() => onOpenMatchTable(m.id)}
                      >
                        Open {m.kind === "pool" ? "Pool" : "Twenty-One"} Table
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
