import { useEffect, useMemo, useRef, type MouseEvent } from "react";
import type { CoreLayout } from "@/world/coreLayout";
import { HALF_M, JuliaHeightfield, SIZE_M, clamp } from "@/world/heightfield";
import {
  BORDER_GATE_DIST_M,
  BORDER_SIDES,
  borderGatePoint,
  type BorderSide,
  type TerritoryNeighbours,
} from "@/world/neighbours";
import type { TerritoryRoadNetwork } from "@/world/roads";
import type { OuterSiteKind, TerritorySites } from "@/world/sites";
import { bakeMinimapCanvas } from "@/render/terrainBaker";

export interface MinimapPeerDot {
  readonly id: number;
  readonly x: number;
  readonly z: number;
  readonly guest: boolean;
  readonly label: string;
}

export interface MinimapWidgetProps {
  readonly layout: CoreLayout;
  readonly heightfield: JuliaHeightfield;
  readonly sites: TerritorySites;
  readonly roads: TerritoryRoadNetwork;
  readonly neighbours: TerritoryNeighbours;
  readonly playerX: number;
  readonly playerZ: number;
  readonly playerYawRad: number;
  readonly moveTarget: { readonly x: number; readonly z: number } | null;
  readonly peers: readonly MinimapPeerDot[];
  readonly companion?: { readonly x: number; readonly z: number; readonly label: string } | null;
  readonly onWalkTo: (x: number, z: number) => void;
  readonly onPeekAt: (x: number, z: number) => void;
  readonly onInspectSite: (kind: OuterSiteKind) => void;
  readonly onCollapse: () => void;
}

const MAP_PX = 188;

function worldToPct(v: number): number {
  return clamp(((v + HALF_M) / SIZE_M) * 100, 1.5, 98.5);
}

function shortNeighbourName(name: string): string {
  const clean = name.replace(/\s+QING$/i, "").trim();
  return clean.length > 11 ? `${clean.slice(0, 10)}…` : clean;
}

interface SiteMarkerDef {
  readonly key: string;
  readonly kind?: OuterSiteKind;
  readonly code: string;
  readonly name: string;
  readonly x: number;
  readonly z: number;
  readonly walkX: number;
  readonly walkZ: number;
  readonly accentClass: string;
}

export function MinimapWidget({
  layout,
  heightfield,
  sites,
  roads,
  neighbours,
  playerX,
  playerZ,
  playerYawRad,
  moveTarget,
  peers,
  companion,
  onWalkTo,
  onPeekAt,
  onInspectSite,
  onCollapse,
}: MinimapWidgetProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Bake crisp north-up terrain + Julia coastline + A* roads bitmap once per territory
  useEffect(() => {
    const target = canvasRef.current;
    if (!target) return;
    const baked = bakeMinimapCanvas(
      heightfield,
      layout.params,
      layout.development.tier,
      sites,
      roads,
      MAP_PX,
    );
    const ctx = target.getContext("2d");
    if (!ctx) return;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, MAP_PX, MAP_PX);
    ctx.drawImage(baked, 0, 0, MAP_PX, MAP_PX);
  }, [heightfield, layout.params, layout.development.tier, sites, roads]);

  const markers = useMemo<readonly SiteMarkerDef[]>(() => {
    const out: SiteMarkerDef[] = [
      {
        key: "core",
        code: "C",
        name: "Core Plaza",
        x: 0,
        z: 0,
        walkX: 0,
        walkZ: 16,
        accentClass: "mm-pin-core",
      },
      {
        key: "garage",
        kind: "garage",
        code: "G",
        name: "Vehicle Pad",
        x: sites.garage.x,
        z: sites.garage.z,
        walkX: sites.garage.x,
        walkZ: sites.garage.z,
        accentClass: "mm-pin-garage",
      },
      {
        key: "fair",
        kind: "fair",
        code: "F",
        name: `Fair (${sites.fair.fairTierName})`,
        x: sites.fair.x,
        z: sites.fair.z,
        walkX: sites.fair.x,
        walkZ: sites.fair.z + 10,
        accentClass: "mm-pin-fair",
      },
      {
        key: "swap",
        kind: "swap_hall",
        code: "S",
        name: "Swap Hall",
        x: sites.swapHall.x,
        z: sites.swapHall.z,
        walkX: sites.swapHall.x + sites.swapHall.fwdX * 10,
        walkZ: sites.swapHall.z + sites.swapHall.fwdZ * 10,
        accentClass: "mm-pin-swap",
      },
    ];
    if (sites.landmark.built && sites.landmark.spec) {
      out.push(
        {
          key: "landmark",
          kind: "landmark",
          code: "L",
          name: sites.landmark.spec.signName,
          x: sites.landmark.x,
          z: sites.landmark.z,
          walkX: sites.landmark.x,
          walkZ: sites.landmark.z + 20,
          accentClass: "mm-pin-landmark",
        },
        {
          key: "ring",
          kind: "ring",
          code: "R",
          name: "Landing Ring",
          x: sites.ring.x,
          z: sites.ring.z,
          walkX: sites.ring.x,
          walkZ: sites.ring.z,
          accentClass: "mm-pin-ring",
        },
      );
    }
    return out;
  }, [sites]);

  const handleMapClick = (e: MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const fx = clamp((e.clientX - rect.left) / rect.width, 0, 1);
    const fz = clamp((e.clientY - rect.top) / rect.height, 0, 1);
    const wx = -HALF_M + fx * SIZE_M;
    const wz = -HALF_M + fz * SIZE_M;
    onWalkTo(wx, wz);
  };

  // Convert wire yaw (0 = South +Z, π/2 = East +X, π = North -Z) to clockwise degrees from North (UP)
  const headingDeg = (Math.atan2(Math.sin(playerYawRad), -Math.cos(playerYawRad)) * 180) / Math.PI;

  const walkToBorder = (side: BorderSide) => {
    const gate = borderGatePoint(side, BORDER_GATE_DIST_M - 3.0);
    onWalkTo(gate.x, gate.z);
  };

  return (
    <aside className="atelier-glass minimap-card" aria-label="Territory Minimap">
      <header className="minimap-head">
        <div className="minimap-title-group">
          <span className="minimap-eyebrow mono">724 M · MAP</span>
          <span className="minimap-road-stat mono">
            {roads.polylines.length} roads · {(roads.totalLengthM / 1000).toFixed(1)} km
          </span>
        </div>
        <button
          type="button"
          className="minimap-close"
          onClick={onCollapse}
          title="Hide Minimap [N]"
          aria-label="Hide Minimap"
        >
          ×
        </button>
      </header>

      <div className="minimap-compass-frame">
        {/* North neighbour edge chip */}
        <button
          type="button"
          className={
            neighbours.n ? "mm-edge mm-edge-n has-neighbour" : "mm-edge mm-edge-n"
          }
          onClick={() => walkToBorder("n")}
          title={
            neighbours.n
              ? `North border → ${neighbours.n.territory.name} (click to walk to gate)`
              : "North edge of the map"
          }
        >
          <span className="mono mm-dir">N</span>
          <span>{neighbours.n ? shortNeighbourName(neighbours.n.territory.name) : "EDGE"}</span>
        </button>

        {/* Interactive baked terrain + roads map surface */}
        <div
          className="minimap-surface"
          onClick={handleMapClick}
          role="button"
          tabIndex={0}
          aria-label="Click on minimap to walk there"
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onWalkTo(0, 16);
            }
          }}
        >
          <canvas
            ref={canvasRef}
            width={MAP_PX}
            height={MAP_PX}
            className="minimap-canvas"
          />

          {/* Border gate pips */}
          {BORDER_SIDES.map((side) => {
            const entry = neighbours[side];
            if (!entry) return null;
            const g = borderGatePoint(side, HALF_M - 8);
            return (
              <span
                key={`gate_${side}`}
                className="mm-gate-pip"
                style={{
                  left: `${worldToPct(g.x)}%`,
                  top: `${worldToPct(g.z)}%`,
                }}
              />
            );
          })}

          {/* Outer-site & Core interactive markers */}
          {markers.map((m) => (
            <button
              key={m.key}
              type="button"
              className={`mm-pin ${m.accentClass}`}
              style={{
                left: `${worldToPct(m.x)}%`,
                top: `${worldToPct(m.z)}%`,
              }}
              title={`${m.name} — click to walk, right-click to peek`}
              onClick={(e) => {
                e.stopPropagation();
                onWalkTo(m.walkX, m.walkZ);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onPeekAt(m.x, m.z);
              }}
            >
              {m.code}
            </button>
          ))}

          {/* Active click-to-walk destination ring */}
          {moveTarget && (
            <span
              className="mm-target-ring"
              style={{
                left: `${worldToPct(moveTarget.x)}%`,
                top: `${worldToPct(moveTarget.z)}%`,
              }}
            />
          )}

          {/* Live remote peer dots */}
          {peers.map((p) => (
            <span
              key={p.id}
              className={p.guest ? "mm-peer is-guest" : "mm-peer"}
              style={{
                left: `${worldToPct(p.x)}%`,
                top: `${worldToPct(p.z)}%`,
              }}
              title={p.label}
            />
          ))}

          {/* Live Guest Sidekick Companion violet-gold diamond pin */}
          {companion && (
            <span
              className="mm-companion"
              style={{
                left: `${worldToPct(companion.x)}%`,
                top: `${worldToPct(companion.z)}%`,
              }}
              title={companion.label}
              aria-label={companion.label}
            />
          )}

          {/* Live player directional arrow */}
          <span
            className="mm-player"
            style={{
              left: `${worldToPct(playerX)}%`,
              top: `${worldToPct(playerZ)}%`,
              transform: `translate(-50%, -50%) rotate(${headingDeg.toFixed(1)}deg)`,
            }}
            aria-hidden="true"
          >
            <svg width="11" height="11" viewBox="0 0 12 12">
              <polygon
                points="6,1 10.5,10.5 6,8.2 1.5,10.5"
                fill="#ffffff"
                stroke="#05070e"
                strokeWidth="1.4"
              />
            </svg>
          </span>
        </div>

        {/* West / East compact side badges */}
        <div className="mm-we-row">
          <button
            type="button"
            className={neighbours.w ? "mm-edge has-neighbour" : "mm-edge"}
            onClick={() => walkToBorder("w")}
            title={
              neighbours.w
                ? `West border → ${neighbours.w.territory.name} (click to walk to gate)`
                : "West edge of the map"
            }
          >
            <span className="mono mm-dir">W</span>
            <span>{neighbours.w ? shortNeighbourName(neighbours.w.territory.name) : "EDGE"}</span>
          </button>
          <button
            type="button"
            className={neighbours.e ? "mm-edge has-neighbour" : "mm-edge"}
            onClick={() => walkToBorder("e")}
            title={
              neighbours.e
                ? `East border → ${neighbours.e.territory.name} (click to walk to gate)`
                : "East edge of the map"
            }
          >
            <span>{neighbours.e ? shortNeighbourName(neighbours.e.territory.name) : "EDGE"}</span>
            <span className="mono mm-dir">E</span>
          </button>
        </div>

        {/* South neighbour edge chip */}
        <button
          type="button"
          className={
            neighbours.s ? "mm-edge mm-edge-s has-neighbour" : "mm-edge mm-edge-s"
          }
          onClick={() => walkToBorder("s")}
          title={
            neighbours.s
              ? `South border → ${neighbours.s.territory.name} (click to walk to gate)`
              : "South edge of the map"
          }
        >
          <span className="mono mm-dir">S</span>
          <span>{neighbours.s ? shortNeighbourName(neighbours.s.territory.name) : "EDGE"}</span>
        </button>
      </div>

      {/* Quick site legend strip: click to walk, small eye icon to peek/inspect */}
      <div className="mm-site-strip">
        {markers
          .filter((m): m is SiteMarkerDef & { readonly kind: OuterSiteKind } => m.kind !== undefined)
          .map((m) => (
            <div key={`leg_${m.key}`} className="mm-site-chip">
              <button
                type="button"
                className="mm-site-walk"
                onClick={() => onWalkTo(m.walkX, m.walkZ)}
                title={`Walk to ${m.name}`}
              >
                <span className={`mm-dot ${m.accentClass}`} />
                <span>{m.key === "landmark" ? "Tower" : m.key === "ring" ? "Ring" : m.key === "swap" ? "Swap" : m.key === "fair" ? "Fair" : "Pad"}</span>
              </button>
              <button
                type="button"
                className="mm-site-peek"
                onClick={() => {
                  onPeekAt(m.x, m.z);
                  onInspectSite(m.kind);
                }}
                title={`Peek & inspect ${m.name}`}
                aria-label={`Peek & inspect ${m.name}`}
              >
                ◎
              </button>
            </div>
          ))}
      </div>
    </aside>
  );
}
