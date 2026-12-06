import { useEffect, useMemo, useRef, useState } from "react";
import type { GameLiveRoom } from "@/net/client";
import { shortWallet } from "@/net/proto";
import { DeepField } from "@/world/deepField";
import { bakeJuliaCanvas } from "@/render/terrainBaker";
import {
  formatDecimalGroup,
  isSunnyPubTerritory,
  type FieldExplorerRow,
  type FieldSortMode,
  type FieldTierFilter,
  type TerritoryRegistry,
} from "@/world/registry";
import { OpportunitiesPanel } from "./OpportunitiesPanel";

export interface FieldSyncStatus {
  readonly state: "idle" | "syncing" | "ok" | "error";
  readonly headBlock: number;
  readonly addedCount: number;
  readonly error: string;
}

interface FieldExplorerModalProps {
  readonly open: boolean;
  readonly registry: TerritoryRegistry;
  readonly rpcUrl?: string;
  readonly activeAddress: string;
  readonly activePlace: "territory" | "pub" | "hall" | "arcade" | "void";
  readonly liveRooms: readonly GameLiveRoom[];
  readonly syncStatus: FieldSyncStatus;
  readonly busy: boolean;
  readonly onWarpTerritory: (address: string) => void;
  readonly onWarpPub: () => void;
  readonly onWarpVoid: () => void;
  readonly onSyncNewQings: () => void;
  readonly onRefreshLive: () => void;
  readonly onClose: () => void;
}

const TIER_CHIPS: ReadonlyArray<{ readonly id: FieldTierFilter; readonly label: string }> = [
  { id: "all", label: "All" },
  { id: "city_plus", label: "Capital / City" },
  { id: "town", label: "Town" },
  { id: "settlement", label: "Settlement" },
  { id: "outpost", label: "Outpost" },
  { id: "wild", label: "Wild" },
];

const SORT_OPTIONS: ReadonlyArray<{ readonly id: FieldSortMode; readonly label: string }> = [
  { id: "development", label: "Development (Hypobar)" },
  { id: "live", label: "Live Players" },
  { id: "block_desc", label: "Newest Founded" },
  { id: "block_asc", label: "Oldest Founded" },
  { id: "name", label: "Name (A–Z)" },
];

const PAGE_SIZE = 72;

// Cached miniature Julia data URLs (28×28 crisp nearest-neighbor) for fast scrolling across 942+ QINGs
const juliaThumbCache = new Map<string, string>();

function getJuliaThumbUrl(address: string, entropy: string): string {
  const key = `${address}:${entropy}`;
  const hit = juliaThumbCache.get(key);
  if (hit !== undefined) return hit;
  const params = DeepField.params(entropy || "0", address);
  const canvas = bakeJuliaCanvas(params, { size: 28, circularMask: true });
  const url = canvas.toDataURL();
  if (juliaThumbCache.size > 400) {
    const first = juliaThumbCache.keys().next().value;
    if (first !== undefined) juliaThumbCache.delete(first);
  }
  juliaThumbCache.set(key, url);
  return url;
}

function MiniJuliaThumb({
  address,
  entropy,
}: {
  readonly address: string;
  readonly entropy: string;
}) {
  const src = useMemo(() => getJuliaThumbUrl(address, entropy), [address, entropy]);
  return (
    <img
      src={src}
      width={28}
      height={28}
      alt=""
      aria-hidden="true"
      className="explorer-julia-thumb"
      decoding="async"
    />
  );
}

function parseRoomQing(room: string): string {
  return (room.toLowerCase().split("/")[0] ?? "").trim();
}

/**
 * Full 942+ QING Field Explorer Modal (`<dialog>` native top-layer modal):
 *  - Follows modern-web-guidance `<dialog>` & large-list standards:
 *      • `showModal()` + `closedby="any"` (with outside pointer fallback for Safari)
 *      • `overscroll-behavior: contain`, native `Esc` & focus management
 *      • `content-visibility: auto` on territory rows + visually hidden `role="status"`
 *  - Filters by Development Tier, Live Occupied Rooms, Open Entry (0 cover), Fair Rides,
 *    or smart search (`#index`, `0x…`, name, symbol), with selectable sort order.
 *  - Triggers optional read-only `MAP.NewQing` catch-up scan from PulseChain.
 */
export function FieldExplorerModal({
  open,
  registry,
  rpcUrl,
  activeAddress,
  activePlace,
  liveRooms,
  syncStatus,
  busy,
  onWarpTerritory,
  onWarpPub,
  onWarpVoid,
  onSyncNewQings,
  onRefreshLive,
  onClose,
}: FieldExplorerModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [explorerMode, setExplorerMode] = useState<"directory" | "radar">("directory");
  const [query, setQuery] = useState("");
  const [tierFilter, setTierFilter] = useState<FieldTierFilter>("all");
  const [onlyLive, setOnlyLive] = useState(false);
  const [onlyOpenEntry, setOnlyOpenEntry] = useState(false);
  const [onlyWithFair, setOnlyWithFair] = useState(false);
  const [sortBy, setSortBy] = useState<FieldSortMode>("development");
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE);

  // Open/close native `<dialog>` top-layer cleanly in sync with `open` prop
  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open]);

  // Progressive-enhancement click-outside light dismiss fallback where `closedby` is absent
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
      if (pressedOutside && outside(e) && dlg.open) {
        dlg.close();
      }
      pressedOutside = false;
    };
    dlg.addEventListener("pointerdown", onDown);
    dlg.addEventListener("pointerup", onUp);
    return () => {
      dlg.removeEventListener("pointerdown", onDown);
      dlg.removeEventListener("pointerup", onUp);
    };
  }, []);

  // Reset pagination when filters or sort change
  useEffect(() => {
    setVisibleLimit(PAGE_SIZE);
  }, [query, tierFilter, onlyLive, onlyOpenEntry, onlyWithFair, sortBy]);

  const liveCountByQing = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of liveRooms) {
      const q = parseRoomQing(r.room);
      if (q !== "" && r.players > 0) {
        map.set(q, (map.get(q) ?? 0) + r.players);
      }
    }
    return map;
  }, [liveRooms]);

  const rows: readonly FieldExplorerRow[] = useMemo(
    () =>
      registry.query({
        text: query,
        tierFilter,
        onlyLive,
        onlyOpenEntry,
        onlyWithFair,
        sortBy,
        liveCountByQing,
      }),
    [registry, query, tierFilter, onlyLive, onlyOpenEntry, onlyWithFair, sortBy, liveCountByQing],
  );

  const visibleRows = useMemo(() => rows.slice(0, visibleLimit), [rows, visibleLimit]);
  const sortLabel = SORT_OPTIONS.find((s) => s.id === sortBy)?.label ?? sortBy;

  const handleSelectRow = (addr: string) => {
    if (busy) return;
    onWarpTerritory(addr);
    onClose();
  };

  const handleClose = () => {
    if (dialogRef.current) {
      dialogRef.current.returnValue = "";
    }
    onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      className="field-explorer-dialog"
      aria-labelledby="field-explorer-title"
      closedby="any"
      onClose={handleClose}
    >
      <div className="explorer-shell">
        <header className="explorer-head">
          <div>
            <span className="explorer-eyebrow mono">
              DEEP FIELD DIRECTORY · {registry.count} QINGS
              {registry.liveAddedCount > 0 ? ` (+${registry.liveAddedCount} LIVE)` : ""}
            </span>
            <h1 id="field-explorer-title" className="explorer-title">
              Field Explorer
            </h1>
          </div>

          <div className="explorer-head-actions">
            {rpcUrl && (
              <button
                type="button"
                className={
                  explorerMode === "radar"
                    ? "explorer-jump-btn is-active-radar"
                    : "explorer-jump-btn"
                }
                aria-pressed={explorerMode === "radar"}
                onClick={() =>
                  setExplorerMode((m) => (m === "radar" ? "directory" : "radar"))
                }
              >
                {explorerMode === "radar" ? "← All 942 QINGs" : "⚡ Ω Radar"}
              </button>
            )}
            <button
              type="button"
              className="explorer-jump-btn is-gold"
              disabled={busy}
              onClick={() => {
                onWarpPub();
                onClose();
              }}
            >
              ☀ Sunny's Pub
            </button>
            <button
              type="button"
              className="explorer-jump-btn is-void"
              disabled={busy}
              onClick={() => {
                onWarpVoid();
                onClose();
              }}
            >
              ◈ The Void
            </button>
            <button
              type="button"
              className="explorer-sync-btn"
              disabled={syncStatus.state === "syncing"}
              onClick={onSyncNewQings}
              title="Scan PulseChain MAP.NewQing logs after snapshot block"
            >
              {syncStatus.state === "syncing" ? "Syncing…" : "↻ Sync MAP.NewQing"}
            </button>
            <button
              type="button"
              className="icon-close"
              onClick={handleClose}
              aria-label="Close Field Explorer"
            >
              ×
            </button>
          </div>
        </header>

        {/* Honest Snapshot / Live MAP.NewQing Sync Status Strip */}
        <div className="explorer-sync-strip">
          <span className="mono explorer-sync-meta">
            Cursor block {formatDecimalGroup(BigInt(registry.cursorBlock))}
            {registry.cursorBlock === registry.snapshotBlock ? " (snapshot)" : " (live MAP synced)"}
          </span>
          <span className="explorer-sync-note">
            {syncStatus.state === "syncing"
              ? "Scanning PulseChain MAP.NewQing logs…"
              : syncStatus.state === "ok"
                ? syncStatus.addedCount > 0
                  ? `Synced to block ${formatDecimalGroup(BigInt(syncStatus.headBlock))} · +${syncStatus.addedCount} newly founded QINGs added`
                  : `Up to date · chain head block ${formatDecimalGroup(BigInt(syncStatus.headBlock))}`
                : syncStatus.state === "error"
                  ? `— RPC unreachable (${syncStatus.error}) · showing block ${formatDecimalGroup(BigInt(registry.cursorBlock))}`
                  : "Click Sync MAP.NewQing to catch up newly founded territories from PulseChain."}
          </span>
        </div>

        {explorerMode === "radar" && rpcUrl ? (
          <div className="explorer-list-wrap">
            <OpportunitiesPanel
              registry={registry}
              rpcUrl={rpcUrl}
              activeAddress={activeAddress}
              onWarpTerritory={(addr) => {
                onWarpTerritory(addr);
                handleClose();
              }}
            />
          </div>
        ) : (
          <>
        {/* Search, Tier Filter, Toggle Pills & Sort Controls */}
        <div className="explorer-toolbar">
          <div className="explorer-search-row">
            <input
              type="search"
              className="atelier-input explorer-search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Search all ${registry.count} QINGs by name, symbol, #index, or 0x…`}
              aria-label="Search territories"
              autoFocus
            />
            <label className="explorer-sort-wrap">
              <span className="explorer-sort-label">Sort</span>
              <select
                className="explorer-sort-select"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as FieldSortMode)}
              >
                {SORT_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="explorer-filters-row">
            <div className="explorer-chip-group" role="group" aria-label="Filter by Development Tier">
              {TIER_CHIPS.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  aria-pressed={tierFilter === c.id}
                  className={tierFilter === c.id ? "explorer-chip is-active" : "explorer-chip"}
                  onClick={() => setTierFilter(c.id)}
                >
                  {c.label}
                </button>
              ))}
            </div>

            <div className="explorer-chip-group" role="group" aria-label="Additional filters">
              <button
                type="button"
                aria-pressed={onlyLive}
                className={onlyLive ? "explorer-chip is-live is-active" : "explorer-chip"}
                onClick={() => {
                  const next = !onlyLive;
                  setOnlyLive(next);
                  if (next) onRefreshLive();
                }}
              >
                ● Live Rooms ({liveCountByQing.size})
              </button>
              <button
                type="button"
                aria-pressed={onlyOpenEntry}
                className={onlyOpenEntry ? "explorer-chip is-active" : "explorer-chip"}
                onClick={() => setOnlyOpenEntry((v) => !v)}
              >
                Open Entry (0 cover)
              </button>
              <button
                type="button"
                aria-pressed={onlyWithFair}
                className={onlyWithFair ? "explorer-chip is-active" : "explorer-chip"}
                onClick={() => setOnlyWithFair((v) => !v)}
              >
                Fair Rides (T2+)
              </button>
            </div>
          </div>
        </div>

        {/* Single-announcement live status for screen readers */}
        <p role="status" className="visually-hidden">
          {rows.length} territories, sorted by {sortLabel}
        </p>

        <div className="explorer-summary-bar">
          <span className="mono">
            Showing {visibleRows.length} of {rows.length} matching QINGs
          </span>
          {(query !== "" || tierFilter !== "all" || onlyLive || onlyOpenEntry || onlyWithFair) && (
            <button
              type="button"
              className="mini-pill-btn"
              onClick={() => {
                setQuery("");
                setTierFilter("all");
                setOnlyLive(false);
                setOnlyOpenEntry(false);
                setOnlyWithFair(false);
              }}
            >
              Reset filters
            </button>
          )}
        </div>

        {/* Scrollable Grid with `content-visibility: auto` containment */}
        <div className="explorer-list-wrap">
          {visibleRows.length === 0 ? (
            <div className="explorer-empty">
              <p>No QING territories match the active filters.</p>
            </div>
          ) : (
            <ul className="explorer-grid" aria-label="QING territories">
              {visibleRows.map((row) => {
                const { record, development: dev, hasCover, livePlayers } = row;
                const isHere =
                  activePlace !== "void" && record.address === activeAddress;
                const isPub = isSunnyPubTerritory(record.address);
                return (
                  <li key={record.address} className="explorer-card-item">
                    <div
                      className={
                        isHere ? "explorer-card is-active" : "explorer-card"
                      }
                    >
                      <MiniJuliaThumb address={record.address} entropy={record.entropy} />

                      <div className="explorer-card-body">
                        <div className="explorer-card-top">
                          <span className="explorer-card-name" title={record.name}>
                            {record.name}
                          </span>
                          <span className="explorer-card-sym mono">
                            {record.symbol || shortWallet(record.address)}
                          </span>
                          {row.isLiveDiscovered && (
                            <span className="explorer-new-pill mono">NEW</span>
                          )}
                          {isPub && <span className="pub-tag">PUB</span>}
                        </div>

                        <div className="explorer-card-meta mono">
                          <span>#{row.index}</span>
                          <span>·</span>
                          <span className={`tier-badge tier-${dev.tier}`}>
                            {dev.tier > 0 ? `${dev.tierName} ${dev.tierRoman}` : "Wild"}
                          </span>
                          <span>·</span>
                          <span>
                            {dev.hypo > 0n
                              ? `${formatDecimalGroup(dev.hypo)} Hypo`
                              : "0 Hypo"}
                          </span>
                          <span>·</span>
                          <span className={hasCover ? "meta-cover" : "meta-open"}>
                            {hasCover ? "Cover" : "Open"}
                          </span>
                          {livePlayers > 0 && (
                            <>
                              <span>·</span>
                              <span className="live-pill">● {livePlayers}</span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="explorer-card-cta">
                        <button
                          type="button"
                          disabled={busy}
                          className="explorer-warp-btn"
                          onClick={() => handleSelectRow(record.address)}
                        >
                          {isHere ? "Here" : "Warp"}
                        </button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {visibleLimit < rows.length && (
            <div className="explorer-more-wrap">
              <button
                type="button"
                className="action-btn"
                onClick={() => setVisibleLimit((n) => n + PAGE_SIZE)}
              >
                Load more ({rows.length - visibleLimit} remaining)
              </button>
            </div>
          )}
        </div>
          </>
        )}
      </div>
    </dialog>
  );
}
