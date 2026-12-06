import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { CHAT_MAX_CHARS } from "@/net/proto";
import { NetTg, TG_OUT_MAX, type TgLine } from "@/net/telegram";
import type { NetStatus } from "@/net/client";
import type { RoomFeedState } from "@/world/roomFeed";

export type ChatChannel = "say" | "telegram" | "chain";

export interface SayChatLine {
  readonly id: number;
  readonly senderName: string;
  readonly senderWallet: string;
  readonly isSelf: boolean;
  readonly isCompanion?: boolean;
  readonly isSystem?: boolean;
  readonly text: string;
  readonly tsMs: number;
}

export interface OnChainChatContext {
  readonly mode: "room" | "void";
  readonly label: string;
  readonly feed: RoomFeedState;
  readonly canPost: boolean;
  readonly blocker: string | null;
  readonly sending: boolean;
  readonly onSendChain: (text: string) => Promise<boolean>;
  readonly onOpenBoardDrawer: () => void;
}

interface ChatDockProps {
  readonly netStatus: NetStatus;
  readonly signedInWallet: string;
  readonly hasTelegram: boolean;
  readonly roomLabel: string;
  readonly peerCount: number;
  readonly sayLines: readonly SayChatLine[];
  readonly tgLines: readonly TgLine[];
  readonly chainContext?: OnChainChatContext | null;
  readonly resolveChainName: (wallet: string) => string;
  readonly focusSignal: number;
  readonly onSendSay: (text: string) => boolean;
  readonly onSendTelegram: (text: string) => boolean;
  readonly onRequestSignIn: () => void;
}

function clockHHMM(tsMs: number): string {
  const d = new Date(tsMs);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * Bottom-left Auto-Quiet Social Chat Dock (docs/DESIGN.md §3):
 *  - Fades softly into a low-noise translucent ribbon while exploring.
 *  - Blooms smoothly on hover, click, or pressing `T` (`Tab` cycles channels).
 *  - Exposes live `Room ⛓` / `Void ⛓` on-chain tab automatically when inside
 *    QING Hall or The Void, routing every post strictly through `txGate`.
 */
export function ChatDock({
  netStatus,
  signedInWallet,
  hasTelegram,
  roomLabel,
  peerCount,
  sayLines,
  tgLines,
  chainContext,
  resolveChainName,
  focusSignal,
  onSendSay,
  onSendTelegram,
  onRequestSignIn,
}: ChatDockProps) {
  const [channel, setChannel] = useState<ChatChannel>("say");
  const [draft, setDraft] = useState("");
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const hasChainTab = chainContext !== null && chainContext !== undefined;
  const activeChannel: ChatChannel = channel === "chain" && !hasChainTab ? "say" : channel;
  const bloomed = focused || hovered || pinned;

  // External `T` key shortcut opens & focuses the single-line composer
  useEffect(() => {
    if (focusSignal <= 0) return;
    setPinned(true);
    window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
  }, [focusSignal]);

  // Keep newest lines scrolled into view cleanly
  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [sayLines, tgLines, chainContext?.feed.lines, activeChannel, bloomed]);

  const isOnline = netStatus === "online";
  const isSignedIn = signedInWallet !== "";
  const canSendSay = isOnline && isSignedIn;
  const canSendTg = isOnline && isSignedIn && hasTelegram;
  const canSendChain = hasChainTab && chainContext.canPost && !chainContext.sending;
  const maxLen =
    activeChannel === "telegram"
      ? TG_OUT_MAX
      : activeChannel === "chain"
        ? 240
        : CHAT_MAX_CHARS;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = draft.trim();
    if (trimmed === "") return;
    if (activeChannel === "chain" && chainContext) {
      void chainContext.onSendChain(trimmed).then((ok) => {
        if (ok) setDraft("");
      });
      return;
    }
    const sent = activeChannel === "telegram" ? onSendTelegram(trimmed) : onSendSay(trimmed);
    if (sent) {
      setDraft("");
    }
  };

  const handleInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Tab") {
      e.preventDefault();
      const order: readonly ChatChannel[] = hasChainTab
        ? ["say", "chain", "telegram"]
        : ["say", "telegram"];
      const next = order[(order.indexOf(activeChannel) + 1) % order.length] ?? "say";
      setChannel(next);
    } else if (e.key === "Escape") {
      e.preventDefault();
      setPinned(false);
      setFocused(false);
      inputRef.current?.blur();
    }
  };

  const visibleSay = bloomed ? sayLines.slice(-40) : sayLines.slice(-3);
  const visibleTg = bloomed ? tgLines.slice(-40) : tgLines.slice(-3);
  const visibleChain = chainContext
    ? bloomed
      ? chainContext.feed.lines.slice(-24)
      : chainContext.feed.lines.slice(-3)
    : [];

  return (
    <section
      className={bloomed ? "atelier-glass chat-dock is-bloomed" : "atelier-glass chat-dock"}
      aria-label="Social Chat Dock"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <header className="chat-dock-head">
        <div className="chat-tabs" role="tablist" aria-label="Chat channels">
          <button
            type="button"
            role="tab"
            aria-selected={activeChannel === "say"}
            className={activeChannel === "say" ? "chat-tab is-active" : "chat-tab"}
            onClick={() => setChannel("say")}
          >
            Say
            <span className="chat-tab-count mono">{peerCount + (isOnline ? 1 : 0)}</span>
          </button>
          {hasChainTab && (
            <button
              type="button"
              role="tab"
              aria-selected={activeChannel === "chain"}
              className={activeChannel === "chain" ? "chat-tab is-active" : "chat-tab"}
              onClick={() => setChannel("chain")}
            >
              {chainContext.label}
              <span className="chat-tab-count mono">
                {chainContext.feed.status === "ok"
                  ? chainContext.feed.lines.length
                  : chainContext.feed.status === "loading"
                    ? "…"
                    : "—"}
              </span>
            </button>
          )}
          <button
            type="button"
            role="tab"
            aria-selected={activeChannel === "telegram"}
            className={activeChannel === "telegram" ? "chat-tab is-active" : "chat-tab"}
            onClick={() => setChannel("telegram")}
          >
            Telegram
            <span className={hasTelegram ? "tg-dot is-live" : "tg-dot"} aria-hidden="true" />
          </button>
        </div>

        <div className="chat-head-right">
          <span className="chat-room-hint mono" title={roomLabel}>
            {roomLabel}
          </span>
          <button
            type="button"
            className="chat-pin-btn mono"
            onClick={() => setPinned((p) => !p)}
            title={pinned ? "Auto-quiet chat" : "Keep chat open"}
          >
            {pinned ? "−" : "T"}
          </button>
        </div>
      </header>

      <div ref={scrollRef} className="chat-feed" aria-live="polite">
        {activeChannel === "say" ? (
          visibleSay.length === 0 ? (
            <p className="chat-empty">
              {isOnline
                ? `Quiet in ${roomLabel}. Press T to speak.`
                : "Offline · connect to join live room chat."}
            </p>
          ) : (
            visibleSay.map((line) => (
              <div
                key={line.id}
                className={
                  line.isSystem
                    ? "chat-line is-system"
                    : line.isCompanion
                      ? "chat-line is-companion"
                      : line.isSelf
                        ? "chat-line is-self"
                        : "chat-line"
                }
              >
                <span className="chat-time mono">{clockHHMM(line.tsMs)}</span>
                {!line.isSystem && <span className="chat-sender">{line.senderName}</span>}
                <span className="chat-text">{line.text}</span>
              </div>
            ))
          )
        ) : activeChannel === "chain" && chainContext ? (
          chainContext.feed.status === "loading" ? (
            <p className="chat-empty">Reading PulseChain LogEvent history…</p>
          ) : chainContext.feed.status === "error" ? (
            <p className="chat-empty">— PulseChain log unreadable ({chainContext.feed.error || "RPC error"}).</p>
          ) : visibleChain.length === 0 ? (
            <p className="chat-empty">
              Silent on-chain log. Post permanently via {chainContext.mode === "void" ? "LAU.Chat" : "QING.Chat"} (txGate).
            </p>
          ) : (
            visibleChain.map((line) => (
              <div key={line.key} className="chat-line is-chain">
                <span className="chat-sender" style={{ color: line.colorHex }}>
                  {line.name || "?"}
                  {line.badge === "og" ? " ✓" : line.badge === "imposter" ? " ⚠" : ""}
                </span>
                <span className="chat-text">{line.text}</span>
              </div>
            ))
          )
        ) : !hasTelegram ? (
          <p className="chat-empty">
            {isOnline
              ? "— (Telegram bridge offline on server)"
              : "Offline · Telegram bridge unavailable."}
          </p>
        ) : visibleTg.length === 0 ? (
          <p className="chat-empty">Sunny&apos;s Pub · Telegram (free · not on chain). No lines yet.</p>
        ) : (
          visibleTg.map((line) => (
            <div key={`${line.src}:${line.id}`} className="chat-line is-tg">
              <span className="chat-time mono">{NetTg.clock(line.ts)}</span>
              <span className="chat-sender is-tg">
                {NetTg.speaker(line, resolveChainName)}
              </span>
              <span className="chat-text">{line.text}</span>
            </div>
          ))
        )}
      </div>

      {/* Composer */}
      {activeChannel === "chain" && chainContext && !chainContext.canPost ? (
        <div className="chat-guest-bar">
          <span className="chat-guest-msg">
            {chainContext.blocker ?? "Wallet + registered LAU required for on-chain chat"}
          </span>
          <button
            type="button"
            className="mini-pill-btn is-accent"
            onClick={chainContext.onOpenBoardDrawer}
          >
            Open Board
          </button>
        </div>
      ) : activeChannel === "say" && isOnline && !isSignedIn ? (
        <div className="chat-guest-bar">
          <span className="chat-guest-msg">Sign in with wallet to speak in Say chat</span>
          <button type="button" className="mini-pill-btn is-accent" onClick={onRequestSignIn}>
            Sign In
          </button>
        </div>
      ) : activeChannel === "telegram" && !hasTelegram ? (
        <div className="chat-guest-bar">
          <span className="chat-guest-msg">Telegram bridge is offline on this server (—)</span>
        </div>
      ) : activeChannel === "telegram" && isOnline && !isSignedIn ? (
        <div className="chat-guest-bar">
          <span className="chat-guest-msg">Sign in with wallet to write to Sunny&apos;s Pub Telegram</span>
          <button type="button" className="mini-pill-btn is-accent" onClick={onRequestSignIn}>
            Sign In
          </button>
        </div>
      ) : (
        <form className="chat-composer" onSubmit={handleSubmit}>
          <input
            ref={inputRef}
            type="text"
            className="chat-input"
            value={draft}
            maxLength={maxLen}
            disabled={
              activeChannel === "chain"
                ? !canSendChain
                : activeChannel === "telegram"
                  ? !canSendTg
                  : !canSendSay
            }
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onKeyDown={handleInputKeyDown}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={
              activeChannel === "chain" && chainContext
                ? chainContext.sending
                  ? "Waiting on txGate…"
                  : `Post permanently to ${chainContext.label} via txGate…`
                : !isOnline
                  ? "Offline — connect to chat…"
                  : activeChannel === "telegram"
                    ? "Message Sunny's Pub Telegram (Tab switches channel)…"
                    : "Say something to nearby players (Tab cycles channel)…"
            }
            aria-label={
              activeChannel === "chain"
                ? "Send permanent on-chain message"
                : activeChannel === "telegram"
                  ? "Send Telegram message"
                  : "Send Say message"
            }
          />
          <button
            type="submit"
            className="chat-send-btn"
            disabled={
              draft.trim() === "" ||
              (activeChannel === "chain"
                ? !canSendChain
                : activeChannel === "telegram"
                  ? !canSendTg
                  : !canSendSay)
            }
          >
            {activeChannel === "chain" ? (chainContext?.sending ? "…" : "Post ⛓") : "Send"}
          </button>
        </form>
      )}
    </section>
  );
}
