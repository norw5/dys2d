import { VERSION as PIXI_VERSION } from "pixi.js";
import {
  DEFAULT_SERVER_URL,
  type GameLiveStatus,
  type NetStatus,
  type ServerInfo,
  type WelcomeInfo,
} from "@/net/client";
import { SAMPLES } from "@/world/heightfield";

export type LiveFetchState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "ok"; readonly data: GameLiveStatus }
  | { readonly kind: "error"; readonly message: string };

export interface TerrainLoadTelemetry {
  readonly label: string;
  readonly source: "memory" | "idb" | "computed";
  readonly elapsedMs: number;
  readonly coreHeight: number;
  readonly samples: number;
}

interface DiagnosticsPopoverProps {
  readonly serverUrl: string;
  readonly onServerUrlChange: (url: string) => void;
  readonly status: NetStatus;
  readonly welcome: WelcomeInfo | null;
  readonly rttMs: number | null;
  readonly wsInfo: ServerInfo | null;
  readonly liveState: LiveFetchState;
  readonly terrainTelemetry: TerrainLoadTelemetry | null;
  readonly onToggleConnect: () => void;
  readonly onPingInfo: () => void;
  readonly onRefreshLive: () => void;
  readonly onClearCache: () => void;
  readonly onClose: () => void;
}

function formatUptime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

/**
 * Collapsible Session 1 Diagnostic Popover — preserves live binary WS
 * handshake, `/api/game-live`, and Worker + IDB heightfield cache controls
 * without cluttering the full-bleed isometric pixel canvas.
 */
export function DiagnosticsPopover({
  serverUrl,
  onServerUrlChange,
  status,
  welcome,
  rttMs,
  wsInfo,
  liveState,
  terrainTelemetry,
  onToggleConnect,
  onPingInfo,
  onRefreshLive,
  onClearCache,
  onClose,
}: DiagnosticsPopoverProps) {
  return (
    <section className="atelier-popover diag-popover" aria-label="Network and Engine Diagnostics">
      <header className="popover-head">
        <div>
          <h2 className="popover-title">Engine &amp; Wire Diagnostics</h2>
          <p className="popover-sub">
            PixiJS v{PIXI_VERSION} · Binary NetProto v1 · {SAMPLES}×{SAMPLES} Worker + IDB
          </p>
        </div>
        <button
          type="button"
          className="icon-close"
          onClick={onClose}
          aria-label="Close diagnostics"
        >
          ×
        </button>
      </header>

      <div className="diag-block">
        <span className="micro-label">Binary WebSocket Handshake (Guest)</span>
        <div className="diag-controls">
          <input
            type="text"
            className="atelier-input mono"
            value={serverUrl}
            onChange={(e) => onServerUrlChange(e.target.value)}
            disabled={status !== "offline"}
            placeholder={DEFAULT_SERVER_URL}
            aria-label="Game server WebSocket URL"
          />
          <button type="button" className="action-btn" onClick={onToggleConnect}>
            {status === "offline" ? "Connect" : "Disconnect"}
          </button>
          <button
            type="button"
            className="action-btn is-muted"
            onClick={onPingInfo}
            disabled={status !== "online"}
          >
            Ping
          </button>
        </div>

        <dl className="kv-list mono">
          <dt>Server</dt>
          <dd>{welcome ? `${welcome.serverName} · #${welcome.id}` : "—"}</dd>
          <dt>RTT</dt>
          <dd>{rttMs !== null ? `${rttMs} ms` : status === "online" ? "…" : "—"}</dd>
          <dt>Features</dt>
          <dd>{welcome ? welcome.features.join(", ") || "none" : "—"}</dd>
          <dt>C_INFO</dt>
          <dd>
            {wsInfo
              ? `${wsInfo.players} players (${wsInfo.signedIn} signed-in) · ${wsInfo.rooms.length} rooms · up ${formatUptime(wsInfo.uptimeS)}`
              : status === "online"
                ? "…"
                : "—"}
          </dd>
        </dl>
      </div>

      <div className="diag-block">
        <div className="diag-row-head">
          <span className="micro-label">Public /api/game-live</span>
          <button
            type="button"
            className="mini-pill-btn"
            onClick={onRefreshLive}
            disabled={liveState.kind === "loading"}
          >
            {liveState.kind === "loading" ? "Loading…" : "Refresh"}
          </button>
        </div>
        {liveState.kind === "error" && (
          <p className="diag-note is-warn">Unavailable: {liveState.message} (—)</p>
        )}
        {liveState.kind === "ok" && (
          <dl className="kv-list mono">
            <dt>Live</dt>
            <dd>
              {liveState.data.live.players} players ({liveState.data.live.signedIn} signed-in,{" "}
              {liveState.data.live.guests} guests) · up {formatUptime(liveState.data.live.uptimeS)}
            </dd>
            <dt>Rooms</dt>
            <dd>
              {liveState.data.live.rooms.length === 0
                ? "0 active rooms"
                : liveState.data.live.rooms
                    .map((r) => `${r.room.slice(0, 10)}… (${r.players})`)
                    .join(", ")}
            </dd>
          </dl>
        )}
        {liveState.kind === "idle" && <p className="diag-note">—</p>}
      </div>

      <div className="diag-block">
        <div className="diag-row-head">
          <span className="micro-label">Active JuliaHeightfield v4</span>
          <button type="button" className="mini-pill-btn" onClick={onClearCache}>
            Clear IDB Cache
          </button>
        </div>
        {terrainTelemetry ? (
          <dl className="kv-list mono">
            <dt>Territory</dt>
            <dd>{terrainTelemetry.label}</dd>
            <dt>Source</dt>
            <dd>
              {terrainTelemetry.source} · {terrainTelemetry.elapsedMs.toFixed(0)} ms (
              {terrainTelemetry.samples}×{terrainTelemetry.samples})
            </dd>
            <dt>Core Y</dt>
            <dd>{terrainTelemetry.coreHeight.toFixed(3)} m</dd>
          </dl>
        ) : (
          <p className="diag-note">…</p>
        )}
      </div>
    </section>
  );
}
