import { useState, type FormEvent } from "react";
import { NetTg, TG_OUT_MAX, type TgLine } from "@/net/telegram";

interface TelegramTvDrawerProps {
  readonly available: boolean;
  readonly isOnline: boolean;
  readonly signedInWallet: string;
  readonly lines: readonly TgLine[];
  readonly statusNote: string;
  readonly resolveChainName: (wallet: string) => string;
  readonly onSend: (text: string) => boolean;
  readonly onRequestSignIn: () => void;
  readonly onClose: () => void;
}

/**
 * Floating Sunny's Pub Telegram Bridge TV Drawer (`pub_tg_screen.gd` parity):
 *  - Shows honest dark standby `"— (bridge offline on server)"` when the server
 *    does not advertise `"telegram"` in `S_WELCOME.features`.
 *  - Shows live `S_TG_HISTORY` & `S_TG` lines with `"<name> · Telegram"` labels
 *    (never verified checkmarks) when the bridge is active.
 */
export function TelegramTvDrawer({
  available,
  isOnline,
  signedInWallet,
  lines,
  statusNote,
  resolveChainName,
  onSend,
  onRequestSignIn,
  onClose,
}: TelegramTvDrawerProps) {
  const [draft, setDraft] = useState("");
  const canWrite = available && isOnline && signedInWallet !== "";

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = draft.trim();
    if (trimmed === "") return;
    if (onSend(trimmed)) {
      setDraft("");
    }
  };

  return (
    <aside className="atelier-popover tv-drawer" role="dialog" aria-label="Sunny's Pub Telegram TV">
      <header className="tv-bezel-head">
        <div>
          <span className="tv-eyebrow mono">
            {available ? "● LIVE RELAY · FREE · NOT ON CHAIN" : "○ STANDBY · EAST WALL TV"}
          </span>
          <h2 className="popover-title">SUNNY'S PUB · TELEGRAM</h2>
        </div>
        <button type="button" className="icon-close" onClick={onClose} aria-label="Close TV">
          ×
        </button>
      </header>

      <div className={available ? "tv-screen is-live" : "tv-screen"}>
        {!available ? (
          <div className="tv-standby">
            <span className="tv-standby-logo">SUNNY'S PUB</span>
            <p className="tv-standby-msg">
              {isOnline
                ? "— (bridge offline on server)"
                : "Offline · connect to check Telegram bridge"}
            </p>
            <p className="tv-standby-sub">
              The live server did not advertise the <code>telegram</code> feature in{" "}
              <code>S_WELCOME</code>. When enabled, Sunny's Pub Telegram lines relay here live.
            </p>
          </div>
        ) : lines.length === 0 ? (
          <div className="tv-standby">
            <span className="tv-standby-logo">TUNED IN</span>
            <p className="tv-standby-msg">
              Nothing said yet. Lines appear here as people write in Sunny's Pub on Telegram.
            </p>
          </div>
        ) : (
          <ul className="tv-line-list">
            {lines.slice(-30).map((line) => (
              <li key={`${line.src}:${line.id}`} className={`tv-line src-${line.src}`}>
                <span className="tv-line-who">{NetTg.speaker(line, resolveChainName)}</span>
                <span className="tv-line-text">{line.text}</span>
                <span className="tv-line-age mono">
                  {NetTg.clock(line.ts)}
                  {line.edited ? " · edited" : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {statusNote !== "" && <p className="diag-note is-warn">{statusNote}</p>}

      {available && (
        signedInWallet === "" ? (
          <div className="chat-guest-bar">
            <span className="chat-guest-msg">Sign in with wallet to send a line to Telegram</span>
            <button type="button" className="mini-pill-btn is-accent" onClick={onRequestSignIn}>
              Sign In
            </button>
          </div>
        ) : (
          <form className="chat-composer" onSubmit={handleSubmit}>
            <input
              type="text"
              className="chat-input"
              value={draft}
              maxLength={TG_OUT_MAX}
              disabled={!canWrite}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="Write to Sunny's Pub on Telegram…"
              aria-label="Send message to Sunny's Pub Telegram"
            />
            <button type="submit" className="chat-send-btn" disabled={!canWrite || draft.trim() === ""}>
              Send
            </button>
          </form>
        )
      )}
    </aside>
  );
}
