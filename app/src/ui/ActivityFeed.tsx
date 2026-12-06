import { useEffect, useState } from "react";
import { FEED_TTL_S } from "@/net/events";

export interface FeedLineItem {
  readonly id: number;
  readonly text: string;
  readonly colorHex: string;
  readonly createdAtMs: number;
}

interface ActivityFeedProps {
  readonly items: readonly FeedLineItem[];
}

/**
 * Top-left Quiet Activity Feed (`S_EVENT` arrivals, place entries, claims)
 * positioned cleanly under the Territory Crest pill. Auto-fades stale lines
 * after `FEED_TTL_S` (8 s) and pauses fading on hover so nothing gets missed.
 */
export function ActivityFeed({ items }: ActivityFeedProps) {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [hovered, setHovered] = useState(false);

  useEffect(() => {
    if (items.length === 0 || hovered) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 500);
    return () => window.clearInterval(timer);
  }, [items.length, hovered]);

  const ttlMs = FEED_TTL_S * 1000;
  const visible = hovered
    ? items.slice(-5)
    : items.filter((item) => nowMs - item.createdAtMs < ttlMs).slice(-5);

  if (visible.length === 0) {
    return null;
  }

  return (
    <div
      className="activity-feed"
      role="region"
      aria-label="Live Activity Feed"
      aria-live="polite"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => {
        setHovered(false);
        setNowMs(Date.now());
      }}
    >
      {visible.map((item) => {
        const age = Math.max(0, nowMs - item.createdAtMs);
        const fade = hovered
          ? 1
          : age > ttlMs - 1400
            ? Math.max(0.15, (ttlMs - age) / 1400)
            : 1;
        return (
          <div
            key={item.id}
            className="activity-pill"
            style={{ opacity: fade, borderLeftColor: item.colorHex }}
          >
            <span className="activity-dot" style={{ background: item.colorHex }} />
            <span className="activity-text">{item.text}</span>
          </div>
        );
      })}
    </div>
  );
}
