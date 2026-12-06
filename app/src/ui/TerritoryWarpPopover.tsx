import { useMemo, useState } from "react";
import type { GameLiveRoom } from "@/net/client";
import { shortWallet } from "@/net/proto";
import {
  SUNFLOWER_QING,
  formatDecimalGroup,
  isSunnyPubTerritory,
  type TerritoryRecord,
  type TerritoryRegistry,
} from "@/world/registry";
import { VOID_CONTRACT_ADDRESS, type PlaceKind } from "@/world/interiors";

interface TerritoryWarpPopoverProps {
  readonly registry: TerritoryRegistry;
  readonly activeAddress: string;
  readonly activeRoomKey: string;
  readonly liveRooms: readonly GameLiveRoom[];
  readonly busy: boolean;
  readonly onSelect: (address: string, place?: PlaceKind) => void;
  readonly onOpenExplorer: () => void;
  readonly onRefreshLive: () => void;
  readonly onClose: () => void;
}

function parseRoomKey(room: string): { readonly qing: string; readonly place: string } {
  const parts = room.toLowerCase().split("/");
  return { qing: parts[0] ?? "", place: parts[1] ?? "" };
}

function placeBadgeLabel(place: string): string {
  switch (place) {
    case "pub":
      return "Sunny's Pub";
    case "arcade":
      return "Arcade";
    case "hall":
      return "Room Hall";
    case "void":
      return "The Void";
    default:
      return "";
  }
}

/**
 * Floating Pixel Atelier Territory Switcher — live `/api/game-live` active room
 * badges, quick-warp cards for curated territories (Illinois Coin, RatKing Capital,
 * TehSunFlowrScioety / Sunny's Pub, Zürich City), and search across all 942 QINGs.
 */
export function TerritoryWarpPopover({
  registry,
  activeAddress,
  activeRoomKey,
  liveRooms,
  busy,
  onSelect,
  onOpenExplorer,
  onRefreshLive,
  onClose,
}: TerritoryWarpPopoverProps) {
  const [query, setQuery] = useState("");

  const featured = useMemo(() => registry.featured(), [registry]);
  const results = useMemo(() => registry.search(query, 36), [registry, query]);

  // Aggregate live counts per QING address (sum of outdoor + interior rooms)
  const liveCountByQing = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of liveRooms) {
      const { qing } = parseRoomKey(r.room);
      if (qing !== "") {
        map.set(qing, (map.get(qing) ?? 0) + r.players);
      }
    }
    return map;
  }, [liveRooms]);

  const sortedLiveRooms = useMemo(
    () => [...liveRooms].filter((r) => r.players > 0).sort((a, b) => b.players - a.players),
    [liveRooms],
  );

  const handlePick = (rec: TerritoryRecord) => {
    if (busy) return;
    onSelect(rec.address);
    onClose();
  };

  const handlePickLiveRoom = (roomKey: string) => {
    if (busy) return;
    const { qing, place } = parseRoomKey(roomKey);
    if (qing === "") return;
    if (place === "void" || qing === VOID_CONTRACT_ADDRESS) {
      onSelect(VOID_CONTRACT_ADDRESS, "void");
    } else if (place === "pub" && qing === SUNFLOWER_QING) {
      onSelect(SUNFLOWER_QING, "pub");
    } else if (place === "hall") {
      onSelect(qing, "hall");
    } else if (place === "arcade") {
      onSelect(qing, "arcade");
    } else {
      onSelect(qing);
    }
    onClose();
  };

  return (
    <section className="atelier-popover warp-popover" aria-label="Territory Quick Warp">
      <header className="popover-head">
        <div>
          <h2 className="popover-title">Field Warp</h2>
          <p className="popover-sub">
            {registry.count} QING territories · block{" "}
            {formatDecimalGroup(BigInt(registry.cursorBlock))}
          </p>
        </div>
        <div className="warp-head-actions">
          <button
            type="button"
            className="mini-pill-btn is-accent"
            onClick={() => {
              onClose();
              onOpenExplorer();
            }}
            title="Open full 942-QING Field Explorer [F]"
          >
            Explore All ({registry.count}) →
          </button>
          <button type="button" className="icon-close" onClick={onClose} aria-label="Close warp">
            ×
          </button>
        </div>
      </header>

      {/* Live Active Rooms from `/api/game-live` / `C_INFO` */}
      <div className="warp-live-section">
        <div className="diag-row-head">
          <span className="micro-label">Live Active Rooms</span>
          <button type="button" className="mini-pill-btn" onClick={onRefreshLive}>
            Refresh
          </button>
        </div>
        {sortedLiveRooms.length === 0 ? (
          <p className="warp-live-empty">No occupied rooms reported right now — you can start one!</p>
        ) : (
          <div className="warp-live-chips">
            {sortedLiveRooms.slice(0, 6).map((r) => {
              const { qing, place } = parseRoomKey(r.room);
              const rec = registry.get(qing);
              const placeLabel = placeBadgeLabel(place);
              const isHere = r.room === activeRoomKey;
              return (
                <button
                  key={r.room}
                  type="button"
                  disabled={busy}
                  className={isHere ? "live-room-chip is-active" : "live-room-chip"}
                  onClick={() => handlePickLiveRoom(r.room)}
                >
                  <span className="status-orb orb-online" />
                  <span className="live-room-name">
                    {qing === VOID_CONTRACT_ADDRESS
                      ? "The Void"
                      : rec
                        ? rec.name
                        : shortWallet(qing)}
                    {placeLabel !== "" && qing !== VOID_CONTRACT_ADDRESS ? ` · ${placeLabel}` : ""}
                  </span>
                  <span className="live-room-count mono">{r.players}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="warp-featured">
        <span className="micro-label">Featured Destinations</span>
        <div className="warp-featured-grid">
          {featured.map((rec) => {
            const dev = registry.getDevelopment(rec.address);
            const active = rec.address === activeAddress;
            const isPub = isSunnyPubTerritory(rec.address);
            const liveCount = liveCountByQing.get(rec.address) ?? 0;
            return (
              <button
                key={rec.address}
                type="button"
                disabled={busy}
                className={active ? "warp-card is-active" : "warp-card"}
                onClick={() => handlePick(rec)}
              >
                <div className="warp-card-top">
                  <span className="warp-card-name">{rec.name}</span>
                  <span className="warp-row-right">
                    {liveCount > 0 && <span className="live-pill mono">● {liveCount}</span>}
                    <span className={`tier-badge tier-${dev.tier}`}>
                      {dev.tier > 0 ? `T${dev.tierRoman}` : "WILD"}
                    </span>
                  </span>
                </div>
                <span className="warp-card-meta">
                  {dev.tierName}
                  {isPub ? " · Sunny's Pub" : dev.reactors > 0 ? ` · ${dev.reactors} reactors` : ""}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="warp-search-wrap">
        <input
          type="search"
          className="atelier-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={`Search ${registry.count} QINGs by name, symbol, or 0x…`}
          aria-label="Search territories"
          autoFocus
        />
      </div>

      <ul className="warp-list" role="listbox" aria-label="Matching territories">
        {results.map((rec) => {
          const dev = registry.getDevelopment(rec.address);
          const active = rec.address === activeAddress;
          const liveCount = liveCountByQing.get(rec.address) ?? 0;
          return (
            <li key={rec.address}>
              <button
                type="button"
                disabled={busy}
                className={active ? "warp-row is-active" : "warp-row"}
                onClick={() => handlePick(rec)}
              >
                <span className="warp-row-main">
                  <span className="warp-row-name">{rec.name}</span>
                  <span className="warp-row-sym mono">{rec.symbol}</span>
                </span>
                <span className="warp-row-right">
                  {liveCount > 0 && <span className="live-pill mono">● {liveCount}</span>}
                  {isSunnyPubTerritory(rec.address) && <span className="pub-tag">PUB</span>}
                  <span className={`tier-badge tier-${dev.tier}`}>
                    {dev.tier > 0 ? `${dev.tierName} ${dev.tierRoman}` : "Wild"}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
