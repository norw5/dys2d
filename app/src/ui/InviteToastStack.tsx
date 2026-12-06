import { useEffect, useRef, type CSSProperties } from "react";
import type { CleanInvite } from "@/net/client";
import { JOIN_GAME, formatJoinWhere, inviteGameTitle } from "@/net/invites";

export interface InviteToastStackProps {
  readonly pendingInvites: readonly CleanInvite[];
  readonly dismissedIds: ReadonlySet<string>;
  /** Suppress background toasts while any modal `<dialog>` is open (`modern-web-guidance`). */
  readonly modalOpen: boolean;
  readonly resolveChainName: (wallet: string) => string;
  readonly resolveTerritoryName: (roomAddr: string) => string;
  readonly onAccept: (id: string) => void;
  readonly onDecline: (id: string) => void;
  readonly onDismissToast: (id: string) => void;
}

interface AriaNotifyDocument extends Document {
  ariaNotify?: (message: string, options?: { priority?: "normal" | "high" }) => void;
}

function ToastCard({
  inv,
  index,
  senderName,
  whereLabel,
  onAccept,
  onDecline,
  onDismiss,
}: {
  readonly inv: CleanInvite;
  readonly index: number;
  readonly senderName: string;
  readonly whereLabel: string;
  readonly onAccept: () => void;
  readonly onDecline: () => void;
  readonly onDismiss: () => void;
}) {
  const cardRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    // Progressive enhancement with native `popover="manual"` Top Layer (modern-web-guidance)
    if (typeof el.showPopover === "function") {
      try {
        if (!el.matches(":popover-open")) {
          el.showPopover();
        }
      } catch {
        /* ignore if detached or unsupported */
      }
    }
    return () => {
      if (typeof el.hidePopover === "function") {
        try {
          if (el.matches(":popover-open")) {
            el.hidePopover();
          }
        } catch {
          /* ignore */
        }
      }
    };
  }, []);

  const isJoin = inv.game === JOIN_GAME;

  return (
    <div
      ref={cardRef}
      popover="manual"
      className="atelier-glass invite-toast-card"
      style={{ "--toast-idx": index } as CSSProperties}
      role="status"
    >
      <div className="invite-toast-head">
        <span className="invite-toast-eyebrow">
          {isJoin
            ? "JOIN ME INVITE"
            : `${inviteGameTitle(inv.game).toUpperCase()}${inv.stake ? ` · ${inv.stake} Ⓐ` : ""}`}
        </span>
        <button
          type="button"
          className="icon-close invite-toast-close"
          onClick={onDismiss}
          aria-label="Dismiss invite notification"
        >
          ×
        </button>
      </div>
      <p className="invite-toast-body">
        <strong>{senderName}</strong>{" "}
        {isJoin
          ? `asks you to join them at ${whereLabel}.`
          : `challenges you to ${whereLabel}${inv.stake ? ` (honour-bound ${inv.stake} Ⓐ)` : ""}.`}
      </p>
      <div className="invite-toast-actions">
        <button type="button" className="social-accept-btn" onClick={onAccept}>
          {isJoin ? "Accept & Warp" : "Accept & Play"}
        </button>
        <button type="button" className="social-decline-btn" onClick={onDecline}>
          Decline
        </button>
      </div>
    </div>
  );
}

/**
 * Accessible persistent invite toast stack adhering strictly to
 * `modern-web-guidance` (`persistent-toast-notifications`):
 *  - Pre-populated `aria-live="polite"` fallback + progressive `document.ariaNotify()`.
 *  - Uses `popover="manual"` without stealing focus.
 *  - Suppressed while modal `<dialog>` overlays are open; every invite remains
 *    permanently accessible inside `SocialPopover`.
 */
export function InviteToastStack({
  pendingInvites,
  dismissedIds,
  modalOpen,
  resolveChainName,
  resolveTerritoryName,
  onAccept,
  onDecline,
  onDismissToast,
}: InviteToastStackProps) {
  const announcedRef = useRef<Set<string>>(new Set());
  const liveRef = useRef<HTMLDivElement | null>(null);

  const visible = modalOpen
    ? []
    : pendingInvites.filter((inv) => !dismissedIds.has(inv.id)).slice(0, 3);

  useEffect(() => {
    if (modalOpen) return;
    for (const inv of visible) {
      if (announcedRef.current.has(inv.id)) continue;
      announcedRef.current.add(inv.id);
      const who = resolveChainName(inv.from);
      const terr = resolveTerritoryName(inv.room);
      const where =
        inv.game === JOIN_GAME
          ? formatJoinWhere(terr, inv.door, inv.room)
          : `${inviteGameTitle(inv.game)} at ${terr}`;
      const msg =
        inv.game === JOIN_GAME
          ? `${who} asks you to join at ${where}. Actions available.`
          : `${who} challenges you to ${where}. Actions available.`;
      const doc = document as AriaNotifyDocument;
      if (typeof doc.ariaNotify === "function") {
        try {
          doc.ariaNotify(msg, { priority: "normal" });
        } catch {
          /* ignore */
        }
      } else if (liveRef.current) {
        liveRef.current.textContent = msg;
      }
    }
  }, [modalOpen, resolveChainName, resolveTerritoryName, visible]);

  return (
    <div
      className="invite-toast-region"
      role="region"
      aria-label="Social invite notifications"
    >
      <div ref={liveRef} className="sr-only" aria-live="polite" />
      {visible.map((inv, index) => {
        const senderName = resolveChainName(inv.from);
        const terr = resolveTerritoryName(inv.room);
        const whereLabel =
          inv.game === JOIN_GAME
            ? formatJoinWhere(terr, inv.door, inv.room)
            : `${inviteGameTitle(inv.game)} at ${terr}`;
        return (
          <ToastCard
            key={inv.id}
            inv={inv}
            index={index}
            senderName={senderName}
            whereLabel={whereLabel}
            onAccept={() => onAccept(inv.id)}
            onDecline={() => onDecline(inv.id)}
            onDismiss={() => onDismissToast(inv.id)}
          />
        );
      })}
    </div>
  );
}
