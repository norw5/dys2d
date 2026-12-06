import { useCallback, useEffect, useMemo, useState } from "react";
import { makeResilientReadClient } from "@/core/chain/client";
import { fmtCompactWei } from "@/core/chain/identity";
import {
  loadOpportunitiesRadar,
  type OpportunitiesRadarResult,
} from "@/core/chain/opportunities";
import { formatDecimalGroup, type TerritoryRegistry } from "@/world/registry";

type RadarView = "hot" | "build";

interface OpportunitiesPanelProps {
  readonly registry: TerritoryRegistry | null;
  readonly rpcUrl: string;
  readonly activeAddress: string;
  readonly autoScan?: boolean;
  readonly onWarpTerritory: (address: string) => void;
}

// Session-scoped cache so opening Radar in Chain Drawer or Field Explorer is instant after 1 scan
let cachedRadar: OpportunitiesRadarResult | null = null;

/**
 * Live PulseChain Opportunities Radar (`dysnomia-game/scripts/state/opportunities.gd`):
 *  - Scans all 942+ QINGs in batched anonymous Multicall3 calls (`FORNAX.balanceOf(qing)`)
 *    to surface every territory with live `Ω = ⌊Fornax / Entropy⌋ ≥ 1`.
 *  - Ranks territories by highest `Ω` per `Su` (`Top Ω Yield`) or fewest `Su` to next
 *    Development Tier (`Closest Tier-Up`), with 1-click **Warp to Core**.
 *  - Strictly obeys Truth Contract (`…` loading, `0` empty, `—` RPC failure).
 */
export function OpportunitiesPanel({
  registry,
  rpcUrl,
  activeAddress,
  autoScan = true,
  onWarpTerritory,
}: OpportunitiesPanelProps) {
  const client = useMemo(() => makeResilientReadClient(rpcUrl), [rpcUrl]);
  const [view, setView] = useState<RadarView>("hot");
  const [result, setResult] = useState<OpportunitiesRadarResult | null>(() => cachedRadar);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState<{ readonly done: number; readonly total: number } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);

  const runScan = useCallback(async () => {
    if (!registry) return;
    setLoading(true);
    setError(null);
    const all = registry.all();
    setProgress({ done: 0, total: all.length });
    try {
      const res = await loadOpportunitiesRadar({
        client,
        territories: all,
        getDevelopment: (addr) => registry.getDevelopment(addr),
        onProgress: (done, total) => setProgress({ done, total }),
      });
      cachedRadar = res;
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
      setProgress(null);
    }
  }, [client, registry]);

  useEffect(() => {
    if (autoScan && registry && !cachedRadar && !loading && !error) {
      void runScan();
    }
  }, [autoScan, registry, loading, error, runScan]);

  const rows = view === "hot" ? (result?.hot ?? []) : (result?.build ?? []);

  return (
    <div className="radar-panel">
      <div className="diag-row-head">
        <div>
          <span className="micro-label">Live PulseChain Ω Radar · FORNAX / Entropy</span>
          <p className="radar-sub mono">
            {loading && progress
              ? `Scanning ${progress.done} / ${progress.total} QINGs…`
              : result
                ? `${result.hot.length} territories with Ω ≥ 1 · ${result.scannedCount} scanned · blk ${result.blockNumber !== null ? formatDecimalGroup(result.blockNumber) : "—"}`
                : error
                  ? "— RPC unavailable"
                  : "Ready to scan all QINGs"}
          </p>
        </div>
        <button
          type="button"
          className="mini-pill-btn is-primary"
          disabled={loading || !registry}
          onClick={() => void runScan()}
        >
          {loading ? "Scanning…" : result ? "↻ Rescan" : "Scan All QINGs"}
        </button>
      </div>

      <div className="radar-view-row" role="tablist" aria-label="Opportunities ranking view">
        <button
          type="button"
          role="tab"
          aria-selected={view === "hot"}
          className={view === "hot" ? "explorer-chip is-active" : "explorer-chip"}
          onClick={() => setView("hot")}
        >
          Top Ω Yield ({result ? result.hot.length : "…"})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === "build"}
          className={view === "build" ? "explorer-chip is-active" : "explorer-chip"}
          onClick={() => setView("build")}
        >
          Closest Tier-Up ({result ? result.build.length : "…"})
        </button>
      </div>

      {error && (
        <p className="diag-note is-warn" role="status">
          — {error}
        </p>
      )}

      {loading && !result ? (
        <div className="radar-empty mono">
          Polling PulseChain Multicall3 for live Fornax reservoirs…
        </div>
      ) : result && rows.length === 0 ? (
        <div className="radar-empty mono">
          0 territories currently have Ω ≥ 1 in this category.
        </div>
      ) : (
        <ol className="radar-list">
          {rows.slice(0, 40).map((row, idx) => {
            const isHere = row.address.toLowerCase() === activeAddress.toLowerCase();
            return (
              <li
                key={row.address}
                className={isHere ? "radar-row is-here" : "radar-row"}
              >
                <span className="radar-rank mono">#{idx + 1}</span>
                <div className="radar-main">
                  <div className="radar-name-line">
                    <strong className="radar-name">{row.name}</strong>
                    <span className={`tier-badge tier-${row.tier}`}>
                      T{row.tier} {row.tierName}
                    </span>
                  </div>
                  <div className="radar-metrics mono">
                    <span className="radar-omega">Ω {formatDecimalGroup(row.omega)} / Su</span>
                    <span>·</span>
                    <span>Fornax {fmtCompactWei(row.fornax)}</span>
                    {row.suToNextTier !== null && row.nextTierName && (
                      <>
                        <span>·</span>
                        <span>
                          {row.suToNextTier === 0n
                            ? `Ready for ${row.nextTierName}`
                            : `${formatDecimalGroup(row.suToNextTier)} Su → ${row.nextTierName}`}
                        </span>
                      </>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  className="explorer-warp-btn"
                  onClick={() => onWarpTerritory(row.address)}
                >
                  {isHere ? "Here" : "Warp"}
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
