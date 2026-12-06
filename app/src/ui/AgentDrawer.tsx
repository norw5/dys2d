import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useAgentSystem } from "@/core/agent/agentStore";
import {
  CURATED_MODELS,
  fetchModels,
  type ModelInfo,
} from "@/core/agent/openrouter";
import { COMPANION_MODE_OPTIONS } from "@/core/agent/defaults";
import { splitSocialTelemetryBlocks, type PersonaPackSpec } from "@/core/agent/socialEngine";
import type {
  AgentSlotId,
  AgentSlotSettings,
  AgentSlotStatus,
  AgentTimelineItem,
} from "@/core/agent/types";
import type { GateApi } from "@/core/chain/GateContext";
import type { PlayerSnapshotState } from "@/core/chain/identity";
import type { WalletApi } from "@/core/wallet/WalletContext";
import {
  AVATAR_ART_H,
  AVATAR_ART_W,
  bakeAvatarCanvases,
  type AvatarAppearance,
} from "@/render/spriteFactory";
import type {
  CompanionBehaviorMode,
  CompanionSnapshot,
} from "@/sim/companionSim";
import {
  ACCESSORY_KINDS,
  BODY_KINDS,
  HEAD_KINDS,
  OUTFIT_KINDS,
  OUTFIT_LABELS,
  type AccessoryKind,
  type BodyKind,
  type HeadKind,
} from "@/world/avatars";
import { CompanionSocialPanel } from "./CompanionSocialPanel";
import { CompanionWalletPanel } from "./CompanionWalletPanel";
import { SafeMarkdown } from "./SafeMarkdown";

/**
 * Collapsible Pixel Atelier Dual-Slot Agent HUD Drawer (`[K]` shortcut).
 *
 * Runs BOTH slots concurrently with complete isolation:
 *  - `⚡ Personal Ops` (Pocket Terminal + opt-in Autopilot on `"player"` wallet/gate)
 *  - `🤖 Companion` (Tiered: zero-setup Guest Sidekick → Full Social Companion on
 *    dedicated `vault:companion` Mode-B wallet, isolated `companionGate`, verified
 *    `C_AUTH` public presence on WS #2, opt-in 10 s public Say, & perception guard!)
 *
 * Follows `DESIGN.md` §3 (Dedicated Companion Aura — iridescent violet-gold
 * hairline/shimmer) and `modern-web-guidance` accessible tabs & `<details>` rules.
 */

export interface CompanionDrawerControls {
  readonly snapshot: CompanionSnapshot;
  readonly wallet: WalletApi;
  readonly gate: GateApi;
  readonly identity: PlayerSnapshotState;
  readonly onSummon: () => void;
  readonly onDismiss: () => void;
  readonly onSetBehaviorMode: (mode: CompanionBehaviorMode) => void;
  readonly onComeHere: () => void;
  readonly onSetName: (name: string) => void;
  readonly onSetAppearance: (next: AvatarAppearance) => void;
  readonly onSignInServer: () => void;
  readonly onSignOutServer: () => void;
  readonly onRefreshIdentity: () => void;
  readonly onFundGasFromPlayer: (amountPls: string, dryRunOnly: boolean) => Promise<string>;
  readonly onRunCompanionProbe: (kind: "dryrun_su" | "send_pi") => Promise<string>;
}

interface AgentDrawerProps {
  readonly wallet: WalletApi;
  readonly gate: GateApi;
  readonly currentQingName: string;
  readonly currentPlace: string;
  readonly companion: CompanionDrawerControls;
  readonly onOpenWallet: () => void;
  readonly onOpenPolicy: () => void;
  readonly onClose: () => void;
}

const PERSONAL_OPS_QUICK_CHIPS: readonly { readonly label: string; readonly prompt: string }[] = [
  {
    label: "Status & Next Move",
    prompt: "Explain my current Dysnomia status & next best move",
  },
  {
    label: "Scan 942 Ω Radar",
    prompt: "Scan 942 QINGs for top Ω yield & closest tier-up",
  },
  {
    label: "Beat Readiness",
    prompt: "Check Beat readiness & 4 seeds",
  },
  {
    label: "Quote 100 PLS → Ⓐ",
    prompt: "Quote 100 PLS → AFFECTION on PulseX V2",
  },
  {
    label: "DRYRUN Su Here",
    prompt: "DRYRUN CHEON.Su on current territory",
  },
];

const AUTOPILOT_QUICK_CHIPS: readonly { readonly label: string; readonly prompt: string }[] = [
  {
    label: "Walk → Swap Hall",
    prompt: "Walk to Swap Hall",
  },
  {
    label: "Walk → Rod Pylon & DRYRUN Su",
    prompt: "Walk to Rod Pylon & DRYRUN Su",
  },
];

const COMPANION_QUICK_CHIPS: readonly { readonly label: string; readonly prompt: string }[] = [
  {
    label: "Describe Territory & Ops",
    prompt: "Describe this territory & best live opportunities here",
  },
  {
    label: "Walk → Rod Pylon & Wells",
    prompt: "Walk to Rod Pylon and check live Wells",
  },
  {
    label: "Scout RatKing Capital",
    prompt: "Scout RatKing Capital for Ω & active players",
  },
  {
    label: "Follow & Dance!",
    prompt: "Follow me closely & dance!",
  },
];

const COMPANION_VAULT_CHIPS: readonly { readonly label: string; readonly prompt: string }[] = [
  {
    label: "Vault & LAU Status",
    prompt: "Inspect my companion vault snapshot & onboarding status",
  },
  {
    label: "DRYRUN Su (Vault)",
    prompt: "DRYRUN CHEON.Su on this territory from my companion vault",
  },
];

const HEAD_LABELS: Readonly<Record<HeadKind, string>> = {
  bear: "Bear",
  human: "Human",
  rat: "Rat",
  alien: "Alien",
  frog: "Frog",
  dog: "Dog",
  cat: "Cat",
  skull: "Skull",
  robot: "Robot",
  hamster: "Hamster",
  fox: "Fox",
  pig: "Pig",
  ape: "Ape",
  bird: "Bird",
  sunny: "Sunny",
};

const ACC_LABELS: Readonly<Record<AccessoryKind, string>> = {
  crown: "Crown",
  halo: "Halo",
  horns: "Horns",
  wizard: "Wizard",
};

function statusBadgeMeta(status: AgentSlotStatus): { readonly text: string; readonly cls: string } {
  switch (status) {
    case "thinking":
      return { text: "THINKING", cls: "is-thinking" };
    case "executing":
      return { text: "EXECUTING", cls: "is-exec" };
    case "waiting-tx":
      return { text: "WAITING TX APPROVAL", cls: "is-wait" };
    case "autopilot-walking":
      return { text: "STEERING", cls: "is-walk" };
    case "plan-pending":
      return { text: "PLAN READY", cls: "is-plan" };
    case "plan-running":
      return { text: "RUNNING PLAN", cls: "is-exec" };
    case "error":
      return { text: "ERROR", cls: "is-err" };
    default:
      return { text: "IDLE", cls: "is-idle" };
  }
}

function summarizeToolCard(item: AgentTimelineItem): {
  readonly badge: string;
  readonly badgeCls: string;
  readonly summaryLine: string;
} {
  if (item.pending) {
    return {
      badge:
        item.toolName === "walk_to" ||
        item.toolName === "companion_walk_to" ||
        item.toolName === "companion_scout_qing"
          ? "MOVING…"
          : "RUNNING…",
      badgeCls: "is-pending",
      summaryLine:
        item.toolName === "companion_scout_qing"
          ? `Scouting ${String(item.toolArgs?.["qing"] ?? "QING")}…`
          : item.toolName === "walk_to" || item.toolName === "companion_walk_to"
            ? `Steering toward ${String(item.toolArgs?.["target"] ?? "coords")}…`
            : "Calling tool…",
    };
  }

  const res = item.toolResult ?? {};
  if (res["mode"] === "DRYRUN") {
    const ok = res["simOk"] === true;
    const gas = res["simGas"] ? `gas ${Number(res["simGas"]).toLocaleString()}` : "no gas";
    const err = res["simErrorDecoded"] ?? res["simErrorMessage"];
    return {
      badge: ok ? "DRYRUN PASS ✓" : "DRYRUN REVERT ✕",
      badgeCls: ok ? "is-ok" : "is-fail",
      summaryLine: ok
        ? `${String(res["contract"] ?? "txGate")} · ${gas} (not broadcast)`
        : String(err ?? "Simulation reverted"),
    };
  }

  if (res["status"] === "sent") {
    const conf = String(res["confirmation"] ?? "sent").toUpperCase();
    return {
      badge: conf === "CONFIRMED" ? "TX CONFIRMED ✓" : `TX ${conf}`,
      badgeCls: conf === "REVERTED" ? "is-fail" : "is-ok",
      summaryLine: `tx ${String(res["txHash"] ?? "").slice(0, 14)}…`,
    };
  }

  if (item.toolName === "companion_scout_qing" && res["scoutedQing"]) {
    return {
      badge: "SCOUT REPORT",
      badgeCls: "is-ok",
      summaryLine: `${String(res["scoutedQing"])} · Ω ${String(res["omega"] ?? "—")} · ${String(res["peerCount"] ?? 0)} peers`,
    };
  }

  if (item.toolName === "suggest_personal_ops_action" && res["queued"] === true) {
    return {
      badge: "HANDOFF READY",
      badgeCls: "is-ok",
      summaryLine: String(res["title"] ?? "Suggestion queued for Personal Ops"),
    };
  }

  if (item.toolName === "companion_whisper_bubble" && res["shown"] === true) {
    return {
      badge: "LOCAL BUBBLE",
      badgeCls: "is-ok",
      summaryLine: String(res["text"] ?? "Whispered locally"),
    };
  }

  if (item.toolName === "companion_say_chat" && res["ok"] === true) {
    return {
      badge: "PUBLIC SAY · WS #2",
      badgeCls: "is-ok",
      summaryLine: String(res["text"] ?? "Spoke in room"),
    };
  }

  if (item.toolName === "companion_get_snapshot" && res["account"]) {
    const bal = res["balances"] as Record<string, unknown> | undefined;
    return {
      badge: "VAULT SNAPSHOT",
      badgeCls: "is-ok",
      summaryLine: `${String(res["account"]).slice(0, 10)}… · ${String(bal?.["plsWallet"] ?? "0")} PLS`,
    };
  }

  if (item.toolName === "walk_to" || item.toolName === "companion_walk_to") {
    const st = String(res["status"] ?? "done");
    return {
      badge: st.toUpperCase(),
      badgeCls: st === "arrived" ? "is-ok" : "is-warn",
      summaryLine: String(res["reason"] ?? st),
    };
  }

  if (item.toolName === "quote_pulsex_swap" && res["route"]) {
    const out = res["tokenOut"] as Record<string, unknown> | undefined;
    return {
      badge: "QUOTE",
      badgeCls: "is-ok",
      summaryLine: `${String(res["route"])} → ${String(out?.["expected"] ?? "—")} ${String(out?.["symbol"] ?? "")}`,
    };
  }

  if (item.toolName === "search_kb") {
    return {
      badge: `KB · ${String(res["hitCount"] ?? 0)} HITS`,
      badgeCls: "is-ok",
      summaryLine: `Query: "${String(res["query"] ?? "")}"`,
    };
  }

  if (item.toolOk === false || typeof res["error"] === "string") {
    return {
      badge: "ERR",
      badgeCls: "is-fail",
      summaryLine: String(res["error"] ?? "Tool failed"),
    };
  }

  return {
    badge: "OK",
    badgeCls: "is-ok",
    summaryLine: item.toolName ?? "Result",
  };
}

/** Shared per-slot OpenRouter Settings + Live Model Catalog Picker. */
function SlotSettingsPanel({
  slotId,
  settings,
  onUpdate,
  apiKeyInput,
  onApiKeyChange,
  keySource,
  autopilotEnabled,
  walletMode,
  gateSummary,
  companionPaused,
  onToggleCompanionPaused,
  companionHasWallet,
  companionSignedIn,
  onOpenCompanionWallet,
  onOpenWallet,
  onOpenPolicy,
}: {
  readonly slotId: AgentSlotId;
  readonly settings: AgentSlotSettings;
  readonly onUpdate: (patch: Partial<AgentSlotSettings>) => void;
  readonly apiKeyInput: string;
  readonly onApiKeyChange: (k: string) => void;
  readonly keySource: "byok" | "dev-env" | "mock" | null;
  readonly autopilotEnabled: boolean;
  readonly walletMode: "A" | "B" | "C";
  readonly gateSummary: string;
  readonly companionPaused?: boolean;
  readonly onToggleCompanionPaused?: (paused: boolean) => void;
  readonly companionHasWallet?: boolean;
  readonly companionSignedIn?: boolean;
  readonly onOpenCompanionWallet?: () => void;
  readonly onOpenWallet: () => void;
  readonly onOpenPolicy: () => void;
}) {
  const [customModel, setCustomModel] = useState(settings.model);
  const [catalog, setCatalog] = useState<readonly ModelInfo[] | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState("");
  const [catalogQuery, setCatalogQuery] = useState("");

  useEffect(() => {
    setCustomModel(settings.model);
  }, [settings.model]);

  const filteredCatalog = useMemo(() => {
    if (!catalog) return [];
    const q = catalogQuery.trim().toLowerCase();
    const list = q
      ? catalog.filter(
          (m) =>
            m.id.toLowerCase().includes(q) ||
            (m.name !== null && m.name.toLowerCase().includes(q)),
        )
      : catalog;
    return list.slice(0, 40);
  }, [catalog, catalogQuery]);

  const handleFetchCatalog = async () => {
    setCatalogLoading(true);
    setCatalogError("");
    try {
      const models = await fetchModels({ baseUrl: settings.baseUrl });
      setCatalog(models);
    } catch (e) {
      setCatalogError(e instanceof Error ? e.message : String(e));
    } finally {
      setCatalogLoading(false);
    }
  };

  return (
    <section
      className="agent-settings-panel"
      aria-label={slotId === "companion" ? "Companion Slot Settings" : "Personal Ops Settings"}
    >
      <div className="agent-setting-row">
        <label className="agent-setting-label" htmlFor={`agent-or-key-${slotId}`}>
          OpenRouter BYOK Key (shared across both slots)
          <span className="agent-key-source mono">
            {keySource === "byok"
              ? "Source: BYOK (localStorage)"
              : keySource === "dev-env"
                ? "Source: dev-env (local dev only · BYOK in prod)"
                : keySource === "mock"
                  ? "Source: Scripted Mock"
                  : "No key set"}
          </span>
        </label>
        <input
          id={`agent-or-key-${slotId}`}
          type="password"
          autoComplete="off"
          className="atelier-input mono"
          placeholder="sk-or-v1-… (stored only in browser localStorage)"
          value={apiKeyInput}
          onChange={(e) => onApiKeyChange(e.target.value)}
        />
      </div>

      <div className="agent-setting-row">
        <div className="agent-setting-label">
          <label htmlFor={`agent-model-select-${slotId}`}>
            {slotId === "companion" ? "Companion Model (Independent)" : "Personal Ops Model"}
          </label>
          <button
            type="button"
            className="mini-chip-btn"
            disabled={catalogLoading}
            onClick={() => void handleFetchCatalog()}
          >
            {catalogLoading
              ? "Fetching…"
              : catalog
                ? `Catalog (${catalog.length})`
                : "Fetch OpenRouter Models"}
          </button>
        </div>

        <select
          id={`agent-model-select-${slotId}`}
          className="atelier-input mono"
          value={
            CURATED_MODELS.some((m) => m.id === settings.model) ? settings.model : "__custom__"
          }
          onChange={(e) => {
            if (e.target.value !== "__custom__") {
              onUpdate({ model: e.target.value });
            }
          }}
        >
          {CURATED_MODELS.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label} — {m.note}
            </option>
          ))}
          <option value="__custom__">Custom OpenRouter slug…</option>
        </select>

        {catalogError && <p className="agent-catalog-err mono">{catalogError}</p>}

        {catalog && (
          <div className="agent-catalog-box">
            <input
              type="text"
              className="atelier-input mono"
              placeholder="Filter live OpenRouter models (e.g. deepseek, glm, mimo, claude)…"
              value={catalogQuery}
              onChange={(e) => setCatalogQuery(e.target.value)}
            />
            <div className="agent-catalog-list">
              {filteredCatalog.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={
                    settings.model === m.id ? "agent-catalog-item is-active" : "agent-catalog-item"
                  }
                  onClick={() => {
                    onUpdate({ model: m.id });
                    setCustomModel(m.id);
                  }}
                >
                  <span className="mono">{m.id}</span>
                  {m.contextLength && (
                    <span className="mono agent-catalog-ctx">
                      {Math.round(m.contextLength / 1000)}k
                    </span>
                  )}
                </button>
              ))}
              {filteredCatalog.length === 0 && (
                <span className="mono agent-catalog-empty">No matching models</span>
              )}
            </div>
          </div>
        )}

        <div className="agent-custom-model-row">
          <input
            type="text"
            className="atelier-input mono"
            aria-label="Custom OpenRouter model slug"
            value={customModel}
            onChange={(e) => setCustomModel(e.target.value)}
            onBlur={() => {
              const trimmed = customModel.trim();
              if (trimmed) onUpdate({ model: trimmed });
            }}
            placeholder="provider/model-slug"
          />
          <label className="agent-steps-wrap mono" title="Sampling temperature (0.2 ops · 0.75 RP)">
            Temp
            <input
              type="number"
              min={0}
              max={1.5}
              step={0.05}
              className="atelier-input agent-steps-input mono"
              value={settings.temperature}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (Number.isFinite(n)) {
                  onUpdate({ temperature: Math.max(0, Math.min(1.5, Number(n.toFixed(2)))) });
                }
              }}
            />
          </label>
          <label className="agent-steps-wrap mono">
            Steps
            <input
              type="number"
              min={2}
              max={64}
              className="atelier-input agent-steps-input mono"
              value={settings.maxSteps}
              onChange={(e) =>
                onUpdate({
                  maxSteps: Math.max(2, Math.min(64, Number(e.target.value) || 20)),
                })
              }
            />
          </label>
        </div>
      </div>

      <div className="agent-toggles-grid">
        <label className="agent-check">
          <input
            type="checkbox"
            checked={settings.streaming}
            onChange={(e) => onUpdate({ streaming: e.target.checked })}
          />
          <span>Stream SSE tokens</span>
        </label>
        <label className="agent-check">
          <input
            type="checkbox"
            checked={settings.reasoning}
            onChange={(e) => onUpdate({ reasoning: e.target.checked })}
          />
          <span>Native reasoning</span>
        </label>

        {slotId === "personal" ? (
          <label
            className={
              autopilotEnabled ? "agent-check is-wide" : "agent-check is-wide is-disabled"
            }
            title="Requires Autopilot ON. Enforces 8s anti-spam cooldown and NEVER posts to Telegram."
          >
            <input
              type="checkbox"
              disabled={!autopilotEnabled}
              checked={autopilotEnabled && settings.sayChatEnabled}
              onChange={(e) => onUpdate({ sayChatEnabled: e.target.checked })}
            />
            <span>Allow Autopilot local Say chat (8 s cooldown · Telegram blocked)</span>
          </label>
        ) : (
          <>
            <label
              className="agent-check is-wide"
              title="Debounced wakeups when peers enter, you arrive in a new QING/interior, or fenced Say chat happens (write tools are ALWAYS stripped on perception wakeups!)."
            >
              <input
                type="checkbox"
                checked={settings.perceptionEnabled}
                onChange={(e) => onUpdate({ perceptionEnabled: e.target.checked })}
              />
              <span>Event-driven perception (fenced · write tools stripped)</span>
            </label>
            <label
              className="agent-check is-wide"
              title="Allows Companion to speak publicly on WS #2 via C_CHAT once C_AUTH signed in. Enforces 10 s cooldown, dedupe, max 140 chars, Telegram hard-blocked."
            >
              <input
                type="checkbox"
                checked={settings.sayChatEnabled}
                onChange={(e) => onUpdate({ sayChatEnabled: e.target.checked })}
              />
              <span>
                Allow Companion public Say chat (10 s cooldown · Telegram blocked)
                {settings.sayChatEnabled && !companionSignedIn ? " · sign in WS #2" : ""}
              </span>
            </label>
            <div className="agent-perception-row">
              <label className="agent-steps-wrap mono">
                Cooldown (s)
                <input
                  type="number"
                  min={10}
                  max={180}
                  className="atelier-input agent-steps-input mono"
                  value={settings.perceptionCooldownSec}
                  onChange={(e) =>
                    onUpdate({
                      perceptionCooldownSec: Math.max(
                        10,
                        Math.min(180, Math.trunc(Number(e.target.value) || 20)),
                      ),
                    })
                  }
                />
              </label>
              {onToggleCompanionPaused && (
                <label className="agent-check">
                  <input
                    type="checkbox"
                    checked={companionPaused === true}
                    onChange={(e) => onToggleCompanionPaused(e.target.checked)}
                  />
                  <span>Pause autonomous wakeups</span>
                </label>
              )}
            </div>
          </>
        )}
      </div>

      {slotId === "companion" && (
        <div className="agent-persona-box">
          <div className="agent-setting-row">
            <label className="agent-setting-label" htmlFor="comp-persona-input">
              Sidekick Persona
            </label>
            <textarea
              id="comp-persona-input"
              rows={2}
              className="atelier-input agent-textarea"
              value={settings.persona}
              onChange={(e) => onUpdate({ persona: e.target.value })}
              placeholder="Concise personality description…"
            />
          </div>
          <div className="agent-setting-row">
            <label className="agent-setting-label" htmlFor="comp-voice-input">
              Voice Calibration Examples (2–3 short lines · prevents trait looping)
            </label>
            <textarea
              id="comp-voice-input"
              rows={3}
              className="atelier-input agent-textarea mono"
              value={settings.voiceExamples}
              onChange={(e) => onUpdate({ voiceExamples: e.target.value })}
              placeholder='Player: "..." → "..."'
            />
          </div>
        </div>
      )}

      {slotId === "personal" ? (
        <div className="agent-gate-foot">
          <span className="mono">
            txGate: Mode {walletMode} · {gateSummary}
          </span>
          <div className="agent-gate-btns">
            <button type="button" className="mini-chip-btn" onClick={onOpenWallet}>
              Wallet
            </button>
            <button type="button" className="mini-chip-btn" onClick={onOpenPolicy}>
              Policy
            </button>
          </div>
        </div>
      ) : (
        <div className="agent-gate-foot">
          <span className="mono">
            {companionHasWallet
              ? `vault:companion · Mode ${walletMode} · ${gateSummary}`
              : "Guest Sidekick · Read-Only (ZERO write tools)"}
          </span>
          {onOpenCompanionWallet && (
            <button type="button" className="mini-chip-btn" onClick={onOpenCompanionWallet}>
              🔐 Companion Wallet
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/** Collapsible Companion Appearance & Name Customizer inside Companion Tab. */
function CompanionLookEditor({
  name,
  appearance,
  onSetName,
  onSetAppearance,
}: {
  readonly name: string;
  readonly appearance: AvatarAppearance;
  readonly onSetName: (name: string) => void;
  readonly onSetAppearance: (next: AvatarAppearance) => void;
}) {
  const previewRef = useRef<HTMLCanvasElement | null>(null);
  const [nameDraft, setNameDraft] = useState(name);

  useEffect(() => {
    setNameDraft(name);
  }, [name]);

  useEffect(() => {
    const dest = previewRef.current;
    if (!dest) return;
    const { spriteCanvas } = bakeAvatarCanvases(appearance, "front-left", "idle", 0);
    const ctx = dest.getContext("2d");
    if (!ctx) return;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, dest.width, dest.height);
    ctx.drawImage(spriteCanvas, 0, 0, dest.width, dest.height);
  }, [appearance]);

  const toggleAcc = (acc: AccessoryKind) => {
    const has = appearance.accessories.includes(acc);
    onSetAppearance({
      ...appearance,
      accessories: has
        ? appearance.accessories.filter((a) => a !== acc)
        : [...appearance.accessories, acc],
    });
  };

  return (
    <section className="comp-look-panel" aria-label="Companion Appearance Customizer">
      <div className="comp-look-top">
        <div className="comp-look-preview">
          <canvas
            ref={previewRef}
            width={AVATAR_ART_W * 3}
            height={AVATAR_ART_H * 3}
            className="studio-preview-canvas"
          />
        </div>
        <div className="comp-look-fields">
          <label className="agent-setting-label" htmlFor="comp-name-input">
            Sidekick Name
          </label>
          <input
            id="comp-name-input"
            type="text"
            maxLength={20}
            className="atelier-input"
            value={nameDraft}
            onChange={(e) => setNameDraft(e.target.value)}
            onBlur={() => {
              const trimmed = nameDraft.trim();
              if (trimmed) onSetName(trimmed);
            }}
          />
          <div className="comp-look-mini-row">
            <div className="seg-group">
              {BODY_KINDS.map((b: BodyKind) => (
                <button
                  key={b}
                  type="button"
                  className={appearance.body === b ? "seg-btn is-active" : "seg-btn"}
                  onClick={() => onSetAppearance({ ...appearance, body: b })}
                >
                  {b === "male" ? "Male" : "Female"}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="mini-chip-btn"
              onClick={() =>
                onSetAppearance({ ...appearance, outfitSeed: (appearance.outfitSeed + 1) % 64 })
              }
            >
              Palette #{(appearance.outfitSeed % 5) + 1}
            </button>
          </div>
        </div>
      </div>

      <div className="comp-look-section">
        <span className="micro-label">Creature Head</span>
        <div className="comp-chip-grid">
          {HEAD_KINDS.map((h) => (
            <button
              key={h}
              type="button"
              className={appearance.head === h ? "choice-chip is-active" : "choice-chip"}
              onClick={() => onSetAppearance({ ...appearance, head: h })}
            >
              {HEAD_LABELS[h]}
            </button>
          ))}
        </div>
      </div>

      <div className="comp-look-section">
        <span className="micro-label">Accessories</span>
        <div className="chip-row">
          {ACCESSORY_KINDS.map((a) => (
            <button
              key={a}
              type="button"
              className={
                appearance.accessories.includes(a) ? "choice-chip is-active" : "choice-chip"
              }
              onClick={() => toggleAcc(a)}
            >
              {ACC_LABELS[a]}
            </button>
          ))}
        </div>
      </div>

      <div className="comp-look-section">
        <span className="micro-label">Outfit</span>
        <div className="comp-chip-grid">
          {OUTFIT_KINDS.map((o) => (
            <button
              key={o}
              type="button"
              className={appearance.outfit === o ? "choice-chip is-active" : "choice-chip"}
              onClick={() => onSetAppearance({ ...appearance, outfit: o })}
            >
              {OUTFIT_LABELS[o]}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

export function AgentDrawer({
  wallet,
  gate,
  currentQingName,
  currentPlace,
  companion,
  onOpenWallet,
  onOpenPolicy,
  onClose,
}: AgentDrawerProps) {
  const agent = useAgentSystem();
  const [activeSlotTab, setActiveSlotTab] = useState<AgentSlotId>("personal");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [lookOpen, setLookOpen] = useState(false);
  const [compWalletOpen, setCompWalletOpen] = useState(false);
  const [socialPanelOpen, setSocialPanelOpen] = useState(false);
  const [personalInput, setPersonalInput] = useState("");
  const [companionInput, setCompanionInput] = useState("");
  const timelineEndRef = useRef<HTMLDivElement | null>(null);

  const activeSlot = activeSlotTab === "personal" ? agent.personal : agent.companion;
  const compSnap = companion.snapshot;
  const companionHasWallet = companion.wallet.account !== null;
  const companionSignedIn =
    compSnap.signedInWallet !== "" &&
    companion.wallet.account !== null &&
    compSnap.signedInWallet === companion.wallet.account.toLowerCase();

  // Accept explicit user-clicked draft handoffs into Personal Ops composer
  useEffect(() => {
    if (agent.pendingPersonalDraft !== "") {
      setPersonalInput(agent.pendingPersonalDraft);
      agent.clearPendingPersonalDraft();
    }
  }, [agent]);

  useEffect(() => {
    timelineEndRef.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [activeSlot.timeline.length, activeSlot.streamingText, activeSlotTab]);

  const isPersonalRunning =
    agent.personal.status === "thinking" ||
    agent.personal.status === "executing" ||
    agent.personal.status === "waiting-tx" ||
    agent.personal.status === "autopilot-walking" ||
    agent.personal.status === "plan-running";

  const isCompanionRunning =
    agent.companion.status === "thinking" ||
    agent.companion.status === "executing" ||
    agent.companion.status === "waiting-tx" ||
    agent.companion.status === "autopilot-walking";

  const statusBadge = statusBadgeMeta(activeSlot.status);

  const handlePersonalSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = personalInput.trim();
    if (!trimmed) return;
    setPersonalInput("");
    if (isPersonalRunning) {
      agent.personal.whisper(trimmed);
    } else {
      void agent.personal.sendMessage(trimmed);
    }
  };

  const handleCompanionSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = companionInput.trim();
    if (!trimmed) return;
    setCompanionInput("");
    if (isCompanionRunning) {
      agent.companion.whisper(trimmed);
    } else {
      void agent.companion.sendMessage(trimmed);
    }
  };

  const handleHandoffClick = (suggestionId: string, autoRun: boolean) => {
    agent.companion.handoffSuggestion(suggestionId, autoRun);
    setActiveSlotTab("personal");
    setLookOpen(false);
    setCompWalletOpen(false);
    setSettingsOpen(false);
  };

  return (
    <aside
      className="atelier-glass agent-drawer"
      aria-label="Dysnomia Dual-Slot AI Agent Drawer"
    >
      {/* Accessible Dual-Slot Header Tabs (`⚡ Personal Ops` + `🤖 Companion`) */}
      <header className="agent-drawer-head">
        <div className="agent-slot-tabs" role="tablist" aria-label="Agent Slots">
          <button
            type="button"
            id="agent-tab-personal"
            role="tab"
            aria-selected={activeSlotTab === "personal"}
            className={
              activeSlotTab === "personal" ? "agent-slot-tab is-active" : "agent-slot-tab"
            }
            onClick={() => {
              setActiveSlotTab("personal");
              setLookOpen(false);
              setCompWalletOpen(false);
            }}
          >
            <span className="agent-slot-glyph">⚡</span>
            Personal Ops
            {isPersonalRunning && <span className="agent-tab-live-dot is-ops" aria-hidden="true" />}
          </button>
          <button
            type="button"
            id="agent-tab-companion"
            role="tab"
            aria-selected={activeSlotTab === "companion"}
            className={
              activeSlotTab === "companion" ? "agent-slot-tab is-active" : "agent-slot-tab"
            }
            onClick={() => setActiveSlotTab("companion")}
          >
            <span className="agent-slot-glyph">🤖</span>
            Companion
            {compSnap.summoned && (
              <span
                className={
                  isCompanionRunning
                    ? "agent-tab-live-dot is-companion is-busy"
                    : "agent-tab-live-dot is-companion"
                }
                aria-hidden="true"
              />
            )}
          </button>
        </div>

        <div className="agent-head-actions">
          {activeSlotTab === "companion" && (
            <>
              <button
                type="button"
                className={
                  compWalletOpen
                    ? "agent-icon-btn is-active"
                    : companionHasWallet
                      ? "agent-icon-btn is-vault-unlocked"
                      : "agent-icon-btn"
                }
                onClick={() => {
                  setCompWalletOpen((v) => !v);
                  setSocialPanelOpen(false);
                  setLookOpen(false);
                  setSettingsOpen(false);
                }}
                aria-expanded={compWalletOpen}
                title="Companion Dedicated Mode-B Wallet (vault:companion), C_AUTH Sign-In & Policy Caps"
              >
                🔐
              </button>
              <button
                type="button"
                className={
                  socialPanelOpen
                    ? "agent-icon-btn is-active"
                    : agent.companion.activePersonaPack.socialEngine?.enabled
                      ? "agent-icon-btn is-social-active"
                      : "agent-icon-btn"
                }
                onClick={() => {
                  setSocialPanelOpen((v) => !v);
                  setCompWalletOpen(false);
                  setLookOpen(false);
                  setSettingsOpen(false);
                }}
                aria-expanded={socialPanelOpen}
                title="Pluggable Persona Packs, 5-Axis Social Physics Engine & Entity Dossiers"
              >
                🎭
              </button>
              <button
                type="button"
                className={lookOpen ? "agent-icon-btn is-active" : "agent-icon-btn"}
                onClick={() => {
                  setLookOpen((v) => !v);
                  setSocialPanelOpen(false);
                  setCompWalletOpen(false);
                  setSettingsOpen(false);
                }}
                aria-expanded={lookOpen}
                title="Customize Companion Name & Pixel Appearance"
              >
                ✦
              </button>
            </>
          )}
          <button
            type="button"
            className={settingsOpen ? "agent-icon-btn is-active" : "agent-icon-btn"}
            onClick={() => {
              setSettingsOpen((v) => !v);
              setSocialPanelOpen(false);
              setLookOpen(false);
              setCompWalletOpen(false);
            }}
            aria-expanded={settingsOpen}
            title={
              activeSlotTab === "companion"
                ? "Companion Model, Temperature, Persona & Perception Settings"
                : "Personal Ops Model, Temperature, BYOK Key & Autopilot Settings"
            }
          >
            ⚙
          </button>
          <button
            type="button"
            className="agent-icon-btn"
            onClick={activeSlot.clearHistory}
            title="Clear this slot's timeline"
          >
            ↺
          </button>
          <button
            type="button"
            className="icon-close"
            onClick={onClose}
            aria-label="Close Agent Drawer"
          >
            ×
          </button>
        </div>
      </header>

      {/* ==================================================================== */}
      {/* TAB 1: PERSONAL OPS ASSISTANT                                        */}
      {/* ==================================================================== */}
      {activeSlotTab === "personal" && (
        <div
          className="agent-tab-panel"
          role="tabpanel"
          aria-labelledby="agent-tab-personal"
        >
          {/* Status Strip + Explicit Opt-In Autopilot Toggle */}
          <div className="agent-status-bar">
            <div className="agent-status-left">
              <span className={`agent-status-pill mono ${statusBadge.cls}`}>
                {statusBadge.text}
              </span>
              <span
                className="agent-meta-chip mono"
                title="Active territory & place read by get_world_context"
              >
                {currentQingName} · {currentPlace}
              </span>
            </div>

            <div className="agent-status-right">
              <button
                type="button"
                role="switch"
                aria-checked={agent.autopilotEnabled}
                className={
                  agent.autopilotEnabled
                    ? "agent-autopilot-toggle is-on"
                    : "agent-autopilot-toggle"
                }
                onClick={() => agent.setAutopilotEnabled(!agent.autopilotEnabled)}
                title={
                  agent.autopilotEnabled
                    ? "Autopilot ON: agent may steer your avatar with 60 fps A*. WASD/click immediately takes back the wheel."
                    : "Autopilot OFF (Default): Pocket Terminal only — reads your location & runs on-chain ops without moving your avatar."
                }
              >
                <span className="agent-ap-dot" />
                Autopilot: {agent.autopilotEnabled ? "ON" : "OFF"}
              </button>

              {(isPersonalRunning || agent.autopilotGoal !== "") && (
                <button
                  type="button"
                  className="agent-stop-btn"
                  onClick={agent.personal.stop}
                  title="Stop current run & cancel steering"
                >
                  ■ Stop
                </button>
              )}
            </div>
          </div>

          <div className="agent-subbar mono">
            <span>
              {agent.autopilotEnabled
                ? `A* Motor (${agent.personal.activeToolCount} tools) · T=${agent.personal.settings.temperature}`
                : `Pocket Terminal (${agent.personal.activeToolCount} tools) · T=${agent.personal.settings.temperature}`}
            </span>
            <span>
              {agent.personal.totalTokens > 0
                ? `${agent.personal.totalTokens.toLocaleString()} tok`
                : `Wallet Mode ${wallet.mode}`}
            </span>
          </div>

          {settingsOpen && (
            <SlotSettingsPanel
              slotId="personal"
              settings={agent.personal.settings}
              onUpdate={agent.personal.updateSettings}
              apiKeyInput={agent.apiKeyInput}
              onApiKeyChange={agent.setApiKeyInput}
              keySource={agent.keySource}
              autopilotEnabled={agent.autopilotEnabled}
              walletMode={wallet.mode}
              gateSummary={`Session ${gate.counters.sessionTx}/${gate.policy.maxTxPerSession} tx`}
              onOpenWallet={onOpenWallet}
              onOpenPolicy={onOpenPolicy}
            />
          )}

          {agent.keySource === null && (
            <div className="agent-key-banner">
              <span>Add an OpenRouter BYOK key in Settings (⚙) to run live Personal Ops turns.</span>
              <button
                type="button"
                className="mini-chip-btn"
                onClick={() => setSettingsOpen(true)}
              >
                Configure Key
              </button>
            </div>
          )}

          <div className="agent-chips-bar" aria-label="Personal Ops quick prompts">
            {PERSONAL_OPS_QUICK_CHIPS.map((chip) => (
              <button
                key={chip.label}
                type="button"
                className="agent-quick-chip"
                disabled={isPersonalRunning}
                onClick={() => void agent.personal.sendMessage(chip.prompt)}
              >
                {chip.label}
              </button>
            ))}
            {agent.autopilotEnabled &&
              AUTOPILOT_QUICK_CHIPS.map((chip) => (
                <button
                  key={chip.label}
                  type="button"
                  className="agent-quick-chip is-spatial"
                  disabled={isPersonalRunning}
                  onClick={() => void agent.personal.sendMessage(chip.prompt)}
                >
                  ✦ {chip.label}
                </button>
              ))}
          </div>

          {/* Multi-Step Plan Approval Card (L1 Checklist Execution) */}
          {agent.personal.activePlan && agent.personal.activePlan.status !== "rejected" && (
            <section className="agent-plan-card" aria-label="Multi-step execution plan">
              <div className="agent-plan-head">
                <span className="tier-badge">
                  PLAN · {agent.personal.activePlan.status.toUpperCase()}
                </span>
                <strong className="agent-plan-goal">{agent.personal.activePlan.goal}</strong>
              </div>
              <ol className="agent-plan-steps">
                {agent.personal.activePlan.steps.map((s) => (
                  <li key={s.id} className={`agent-plan-step is-${s.status}`}>
                    <span className="mono agent-plan-tool">{s.tool}</span>
                    <span className={s.sends ? "agent-step-flag is-send" : "agent-step-flag"}>
                      {s.sends ? "SEND · txGate" : "READ/DRYRUN"}
                    </span>
                    <span className="agent-plan-note">{s.note || "—"}</span>
                    <span className="mono agent-step-st">{s.status}</span>
                  </li>
                ))}
              </ol>
              {agent.personal.activePlan.stopReason && (
                <p className="agent-plan-stop">{agent.personal.activePlan.stopReason}</p>
              )}
              {agent.personal.activePlan.status === "proposed" && (
                <div className="agent-plan-actions">
                  <button
                    type="button"
                    className="action-btn is-muted"
                    onClick={agent.personal.rejectPlan}
                  >
                    Dismiss
                  </button>
                  <button
                    type="button"
                    className="action-btn"
                    onClick={() => void agent.personal.approvePlan()}
                  >
                    Approve &amp; Run Plan
                  </button>
                </div>
              )}
            </section>
          )}

          {/* Personal Ops Streaming Timeline */}
          <div className="agent-timeline" role="log" aria-live="polite">
            {agent.personal.timeline.length === 0 && agent.personal.streamingText === "" && (
              <div className="agent-empty-state">
                <p className="agent-empty-title">Personal Dysnomia Ops Assistant</p>
                <p className="agent-empty-copy">
                  Ask anything about Dysnomia mechanics, scan the 942-QING Ω Radar, quote PulseX V2
                  or YUE desks, check Beat readiness, or DRYRUN &amp; execute transactions through{" "}
                  <code className="mono">txGate</code> — all without moving your avatar while you
                  explore or hang out with your Companion.
                </p>
                <p className="agent-empty-hint">
                  Switch to <strong>🤖 Companion</strong> anytime to summon a concurrent dual-avatar
                  sidekick beside you!
                </p>
              </div>
            )}

            {agent.personal.timeline.map((item) => (
              <TimelineRow
                key={item.id}
                item={item}
                assistantLabel="PERSONAL OPS"
                onHandoff={handleHandoffClick}
              />
            ))}

            {agent.personal.streamingText !== "" && (
              <div className="agent-msg is-assistant is-streaming">
                <span className="agent-msg-role mono">PERSONAL OPS · STREAMING</span>
                <div className="agent-msg-body">
                  <SafeMarkdown text={agent.personal.streamingText} />
                  <span className="agent-caret" aria-hidden="true" />
                </div>
              </div>
            )}
            <div ref={timelineEndRef} />
          </div>

          <form
            className={isPersonalRunning ? "agent-composer is-whisper" : "agent-composer"}
            onSubmit={handlePersonalSubmit}
          >
            {isPersonalRunning && (
              <div className="agent-whisper-label mono">
                LIVE WHISPER STEER · delivers at next tool boundary without resetting context
                {agent.personal.pendingWhispers > 0
                  ? ` (${agent.personal.pendingWhispers} queued)`
                  : ""}
              </div>
            )}
            <div className="agent-composer-row">
              <input
                type="text"
                className="atelier-input agent-composer-input"
                value={personalInput}
                onChange={(e) => setPersonalInput(e.target.value)}
                placeholder={
                  isPersonalRunning
                    ? 'Whisper steer (e.g. "check RatKing instead" or "stop after quoting")…'
                    : agent.autopilotEnabled
                      ? "Command Personal Ops or Autopilot (e.g. Walk to Rod Pylon & DRYRUN Su)…"
                      : "Ask Personal Ops (e.g. Quote 100 PLS → Ⓐ, DRYRUN Su on RatKing)…"
                }
              />
              <button
                type="submit"
                className={isPersonalRunning ? "agent-send-btn is-whisper" : "agent-send-btn"}
                disabled={personalInput.trim().length === 0}
              >
                {isPersonalRunning ? "Whisper" : "Send"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ==================================================================== */}
      {/* TAB 2: GUEST SIDEKICK COMPANION (CONCURRENT SECOND AGENT + AVATAR)   */}
      {/* ==================================================================== */}
      {activeSlotTab === "companion" && (
        <div
          className="agent-tab-panel"
          role="tabpanel"
          aria-labelledby="agent-tab-companion"
        >
          {/* Summon / Dismiss + Connection & Location Bar */}
          <div className="agent-status-bar comp-status-bar">
            <div className="agent-status-left">
              <button
                type="button"
                role="switch"
                aria-checked={compSnap.summoned}
                className={
                  compSnap.summoned ? "comp-summon-toggle is-on" : "comp-summon-toggle"
                }
                onClick={() => (compSnap.summoned ? companion.onDismiss() : companion.onSummon())}
              >
                <span className="comp-summon-dot" />
                {compSnap.summoned ? `Dismiss ${compSnap.name}` : `Summon ${compSnap.name}`}
              </button>

              {compSnap.summoned && (
                <span className={`agent-status-pill mono ${statusBadge.cls}`}>
                  {statusBadge.text}
                </span>
              )}
            </div>

            <div className="agent-status-right">
              {compSnap.summoned && !compSnap.sameRoomAsPlayer && (
                <button
                  type="button"
                  className="mini-chip-btn comp-come-btn"
                  onClick={companion.onComeHere}
                  title="Recall companion back to your current room in Follow mode"
                >
                  ↩ Come Here
                </button>
              )}
              {isCompanionRunning && (
                <button
                  type="button"
                  className="agent-stop-btn"
                  onClick={agent.companion.stop}
                  title="Stop companion turn"
                >
                  ■ Stop
                </button>
              )}
            </div>
          </div>

          <div className="agent-subbar mono">
            <span>
              {compSnap.summoned
                ? `${
                    companionSignedIn
                      ? `✦ VERIFIED (${compSnap.displayTag})`
                      : companionHasWallet
                        ? `SOCIAL VAULT (${companion.wallet.mode})`
                        : "GUEST SIDEKICK"
                  } · ${compSnap.netStatus === "online" ? "ONLINE (WS #2)" : compSnap.netStatus === "connecting" ? "CONNECTING…" : "LOCAL"} · ${compSnap.location.qingName}${compSnap.location.place !== "territory" ? `/${compSnap.location.place}` : ""}`
                : companionHasWallet
                  ? `Dismissed · vault:companion unlocked (Mode ${companion.wallet.mode})`
                  : "Dismissed · Summon to spawn a concurrent sidekick beside you"}
            </span>
            <span>
              {agent.companion.totalTokens > 0
                ? `${agent.companion.totalTokens.toLocaleString()} tok`
                : `${agent.companion.activeToolCount} tools · T=${agent.companion.settings.temperature}`}
            </span>
          </div>

          {/* Behavior Mode Pills (`Follow` · `Stay` · `Wander` · `Scout`) */}
          <div className="comp-mode-bar" role="group" aria-label="Companion behavior mode">
            {COMPANION_MODE_OPTIONS.map((opt) => (
              <button
                key={opt.mode}
                type="button"
                className={
                  compSnap.summoned && compSnap.behaviorMode === opt.mode
                    ? "comp-mode-pill is-active"
                    : "comp-mode-pill"
                }
                disabled={!compSnap.summoned}
                title={opt.hint}
                onClick={() => companion.onSetBehaviorMode(opt.mode)}
              >
                {opt.label}
              </button>
            ))}
            <button
              type="button"
              className={
                agent.companion.paused ? "comp-pause-btn is-paused" : "comp-pause-btn"
              }
              disabled={!compSnap.summoned}
              onClick={() => agent.companion.setPaused(!agent.companion.paused)}
              title={
                agent.companion.paused
                  ? "Resume autonomous perception wakeups"
                  : "Pause autonomous perception wakeups"
              }
            >
              {agent.companion.paused ? "▶ Paused" : "⏸ Live"}
            </button>
          </div>

          {/* Compact Social Physics status pill when active pack enables Social Engine */}
          {agent.companion.activePersonaPack.socialEngine?.enabled && (
            <button
              type="button"
              className="comp-social-strip mono"
              onClick={() => {
                setSocialPanelOpen((v) => !v);
                setCompWalletOpen(false);
                setLookOpen(false);
                setSettingsOpen(false);
              }}
              title="Open 5-Axis Social Physics Engine & Entity Dossiers"
            >
              <span>
                🎭 {agent.companion.activePersonaPack.name} ·{" "}
                <strong>{agent.companion.socialState.mood}</strong> ·{" "}
                {agent.companion.socialState.archetype}
              </span>
              <span>{agent.companion.dossiers.length} dossiers</span>
            </button>
          )}

          {socialPanelOpen && (
            <CompanionSocialPanel
              personaPacks={agent.companion.personaPacks}
              activePack={agent.companion.activePersonaPack}
              socialState={agent.companion.socialState}
              dossiers={agent.companion.dossiers}
              onSelectPack={agent.companion.selectPersonaPack}
              onImportPack={agent.companion.importPersonaPack}
              onDeletePack={agent.companion.deleteCustomPersonaPack}
              onApplyPackAvatar={(pack: PersonaPackSpec) => {
                if (!pack.avatar) return;
                if (pack.avatar.name) companion.onSetName(pack.avatar.name);
                companion.onSetAppearance({
                  ...compSnap.appearance,
                  ...(pack.avatar.head ? { head: pack.avatar.head } : {}),
                  ...(pack.avatar.body ? { body: pack.avatar.body } : {}),
                  ...(pack.avatar.outfit ? { outfit: pack.avatar.outfit } : {}),
                  ...(pack.avatar.accessory ? { accessory: pack.avatar.accessory } : {}),
                });
              }}
              onUpdateSocialState={agent.companion.updateSocialState}
              onApplyAttractor={agent.companion.applySocialAttractor}
              onResetSocialState={agent.companion.resetSocialState}
              onDeleteDossier={agent.companion.deleteDossier}
              onClearDossiers={agent.companion.clearDossiers}
            />
          )}

          {compWalletOpen && (
            <CompanionWalletPanel
              companionWallet={companion.wallet}
              companionGate={companion.gate}
              playerWallet={wallet}
              identity={companion.identity}
              snapshot={compSnap}
              publicSayEnabled={agent.companion.settings.sayChatEnabled}
              onTogglePublicSay={(enabled) =>
                agent.companion.updateSettings({ sayChatEnabled: enabled })
              }
              onSignInServer={companion.onSignInServer}
              onSignOutServer={companion.onSignOutServer}
              onRefreshIdentity={companion.onRefreshIdentity}
              onFundGasFromPlayer={companion.onFundGasFromPlayer}
              onRunCompanionProbe={companion.onRunCompanionProbe}
              onTriggerCompanionPrompt={(prompt) => {
                setCompWalletOpen(false);
                void agent.companion.sendMessage(prompt);
              }}
            />
          )}

          {lookOpen && (
            <CompanionLookEditor
              name={compSnap.name}
              appearance={compSnap.appearance}
              onSetName={companion.onSetName}
              onSetAppearance={companion.onSetAppearance}
            />
          )}

          {settingsOpen && (
            <SlotSettingsPanel
              slotId="companion"
              settings={agent.companion.settings}
              onUpdate={agent.companion.updateSettings}
              apiKeyInput={agent.apiKeyInput}
              onApiKeyChange={agent.setApiKeyInput}
              keySource={agent.keySource}
              autopilotEnabled={false}
              walletMode={companion.wallet.mode}
              gateSummary={`Session ${companion.gate.counters.sessionTx}/${companion.gate.policy.maxTxPerSession} tx`}
              companionPaused={agent.companion.paused}
              onToggleCompanionPaused={agent.companion.setPaused}
              companionHasWallet={companionHasWallet}
              companionSignedIn={companionSignedIn}
              onOpenCompanionWallet={() => {
                setSettingsOpen(false);
                setCompWalletOpen(true);
              }}
              onOpenWallet={onOpenWallet}
              onOpenPolicy={onOpenPolicy}
            />
          )}

          {agent.keySource === null && (
            <div className="agent-key-banner">
              <span>
                Zero-token Follow/Stay/Wander works without a key; add OpenRouter BYOK in ⚙ to chat
                &amp; scout.
              </span>
              <button
                type="button"
                className="mini-chip-btn"
                onClick={() => setSettingsOpen(true)}
              >
                Configure
              </button>
            </div>
          )}

          {/* Companion Quick-Action Chips */}
          <div className="agent-chips-bar" aria-label="Companion quick prompts">
            {COMPANION_QUICK_CHIPS.map((chip) => (
              <button
                key={chip.label}
                type="button"
                className="agent-quick-chip is-companion-chip"
                disabled={isCompanionRunning}
                onClick={() => void agent.companion.sendMessage(chip.prompt)}
              >
                ✦ {chip.label}
              </button>
            ))}
            {companionHasWallet &&
              COMPANION_VAULT_CHIPS.map((chip) => (
                <button
                  key={chip.label}
                  type="button"
                  className="agent-quick-chip is-companion-vault-chip"
                  disabled={isCompanionRunning}
                  onClick={() => void agent.companion.sendMessage(chip.prompt)}
                >
                  🔐 {chip.label}
                </button>
              ))}
          </div>

          {/* Private Companion Timeline */}
          <div className="agent-timeline" role="log" aria-live="polite">
            {agent.companion.timeline.length === 0 && agent.companion.streamingText === "" && (
              <div className="agent-empty-state is-companion">
                <p className="agent-empty-title">
                  ✦ {compSnap.displayTag || compSnap.name} ·{" "}
                  {companionSignedIn
                    ? "Full Social Companion (Verified LAU)"
                    : companionHasWallet
                      ? "Full Social Companion (vault:companion)"
                      : "Guest Sidekick Companion"}
                </p>
                <p className="agent-empty-copy">
                  {companionHasWallet
                    ? "Running on its own isolated vault:companion wallet, independent companionGate policy caps, and secondary WebSocket — ready for policy-capped errands, scouting, and opt-in C_AUTH public Say chat without touching your Player wallet."
                    : "Your concurrent embodied sidekick runs on its own avatar, 60 fps A* motor, and second WebSocket — following you across territories and doors, scouting remote QINGs independently, and queuing 1-click Send to Personal Ops → cards. Open 🔐 Wallet to unlock its own Mode-B vault:companion anytime."}
                </p>
                <div className="comp-vault-actions">
                  {!compSnap.summoned && (
                    <button
                      type="button"
                      className="action-btn comp-empty-summon"
                      onClick={companion.onSummon}
                    >
                      ✦ Summon {compSnap.name} Beside You
                    </button>
                  )}
                  {!companionHasWallet && (
                    <button
                      type="button"
                      className="mini-chip-btn"
                      onClick={() => {
                        setCompWalletOpen(true);
                        setLookOpen(false);
                        setSettingsOpen(false);
                      }}
                    >
                      🔐 Unlock vault:companion
                    </button>
                  )}
                </div>
              </div>
            )}

            {agent.companion.timeline.map((item) => (
              <TimelineRow
                key={item.id}
                item={item}
                assistantLabel={`✦ ${(compSnap.displayTag || compSnap.name).toUpperCase()}`}
                onHandoff={handleHandoffClick}
              />
            ))}

            {agent.companion.streamingText !== "" && (
              <div className="agent-msg is-assistant is-companion-msg is-streaming">
                <span className="agent-msg-role mono">
                  ✦ {(compSnap.displayTag || compSnap.name).toUpperCase()} · STREAMING
                </span>
                <div className="agent-msg-body">
                  <SafeMarkdown text={agent.companion.streamingText} />
                  <span className="agent-caret" aria-hidden="true" />
                </div>
              </div>
            )}
            <div ref={timelineEndRef} />
          </div>

          {/* Private Companion Chat / Mid-Run Whisper Box */}
          <form
            className={isCompanionRunning ? "agent-composer is-whisper" : "agent-composer"}
            onSubmit={handleCompanionSubmit}
          >
            {isCompanionRunning && (
              <div className="agent-whisper-label mono">
                COMPANION WHISPER · steers {compSnap.name} at next tool boundary
                {agent.companion.pendingWhispers > 0
                  ? ` (${agent.companion.pendingWhispers} queued)`
                  : ""}
              </div>
            )}
            <div className="agent-composer-row">
              <input
                type="text"
                className="atelier-input agent-composer-input"
                value={companionInput}
                onChange={(e) => setCompanionInput(e.target.value)}
                placeholder={
                  isCompanionRunning
                    ? `Whisper to ${compSnap.name}…`
                    : `Talk privately to ${compSnap.name} (e.g. "Scout RatKing Capital for Ω & peers")…`
                }
              />
              <button
                type="submit"
                className={isCompanionRunning ? "agent-send-btn is-whisper" : "agent-send-btn"}
                disabled={companionInput.trim().length === 0}
              >
                {isCompanionRunning ? "Whisper" : "Send"}
              </button>
            </div>
            <div className="comp-s10-foot mono">
              {companionHasWallet ? (
                <>
                  Full Social Companion · <code>vault:companion</code> (Mode{" "}
                  {companion.wallet.mode}) · Isolated <code>companionGate</code> (
                  {companion.gate.counters.sessionTx}/{companion.gate.policy.maxTxPerSession} tx) ·{" "}
                  {companionSignedIn && agent.companion.settings.sayChatEnabled
                    ? "Public Say ON (10 s)"
                    : "Public Say OFF"}
                </>
              ) : (
                <>
                  Guest Sidekick (Read-Only) · Open <strong>🔐 Wallet</strong> to unlock{" "}
                  <code>vault:companion</code> &amp; verified <code>C_AUTH</code> presence
                </>
              )}
            </div>
          </form>
        </div>
      )}
    </aside>
  );
}

/** Shared Timeline Row renderer for both Personal Ops & Companion slots. */
function TimelineRow({
  item,
  assistantLabel,
  onHandoff,
}: {
  readonly item: AgentTimelineItem;
  readonly assistantLabel: string;
  readonly onHandoff: (suggestionId: string, autoRun: boolean) => void;
}) {
  if (item.kind === "user") {
    return (
      <div className="agent-msg is-user">
        <span className="agent-msg-role mono">YOU</span>
        <p className="agent-msg-body">{item.text}</p>
      </div>
    );
  }
  if (item.kind === "assistant") {
    const { telemetry, body } = splitSocialTelemetryBlocks(item.text ?? "");
    return (
      <div className="agent-msg is-assistant">
        <span className="agent-msg-role mono">{assistantLabel}</span>
        {telemetry.length > 0 && (
          <details className="social-telemetry-card">
            <summary className="mono">
              ◈ SOCIAL TELEMETRY ({telemetry.length})
            </summary>
            <div className="social-telemetry-lines mono">
              {telemetry.map((line, idx) => (
                <div key={idx}>{line}</div>
              ))}
            </div>
          </details>
        )}
        {body && (
          <div className="agent-msg-body">
            <SafeMarkdown text={body} />
          </div>
        )}
      </div>
    );
  }
  if (item.kind === "whisper") {
    return (
      <div className="agent-whisper-chip">
        <span className="mono">WHISPER STEER</span>
        <span>{item.text}</span>
      </div>
    );
  }
  if (item.kind === "perception") {
    return (
      <div className="agent-perception-chip mono">
        <span>◈ PERCEPTION · {item.text}</span>
        {item.fenced && <span className="agent-fence-badge">UNTRUSTED FENCE</span>}
      </div>
    );
  }
  if (item.kind === "suggestion" && item.suggestion) {
    const sug = item.suggestion;
    return (
      <section className="comp-suggestion-card" aria-label={`Suggestion: ${sug.title}`}>
        <div className="comp-sug-head">
          <span className="tier-badge">
            SUGGESTION · {sug.category.toUpperCase()}
            {sug.qingName ? ` · ${sug.qingName}` : ""}
          </span>
          {sug.handedOff && <span className="comp-sug-sent mono">HANDED OFF ✓</span>}
        </div>
        <strong className="comp-sug-title">{sug.title}</strong>
        <p className="comp-sug-summary">{sug.summary}</p>
        <div className="comp-sug-prompt mono">{sug.promptForPersonalOps}</div>
        <div className="comp-sug-actions">
          <button
            type="button"
            className="mini-chip-btn"
            onClick={() => onHandoff(sug.id, false)}
            title="Switch to Personal Ops and pre-fill composer without running yet"
          >
            Pre-fill Only
          </button>
          <button
            type="button"
            className="action-btn comp-handoff-btn"
            onClick={() => onHandoff(sug.id, true)}
            title="Switch to Personal Ops and execute this read/DRYRUN prompt"
          >
            Send to Personal Ops →
          </button>
        </div>
      </section>
    );
  }
  if (item.kind === "error") {
    return <div className="agent-system-note is-err">{item.text}</div>;
  }
  if (item.kind === "system") {
    return <div className="agent-system-note">{item.text}</div>;
  }

  // Collapsible Tool Call Card (native <details>, no headings inside <summary>)
  const meta = summarizeToolCard(item);
  return (
    <details className="agent-tool-card">
      <summary className="agent-tool-summary">
        <span className="agent-tool-name mono">{item.toolName}</span>
        <span className={`agent-tool-badge mono ${meta.badgeCls}`}>{meta.badge}</span>
        {item.fenced && (
          <span
            className="agent-fence-badge mono"
            title="External chat/usernames wrapped in UNTRUSTED CONTENT FENCE"
          >
            UNTRUSTED FENCE
          </span>
        )}
        <span className="agent-tool-brief">{meta.summaryLine}</span>
      </summary>
      <div className="agent-tool-detail mono">
        {item.toolArgs && Object.keys(item.toolArgs).length > 0 && (
          <div className="agent-tool-block">
            <span className="agent-tool-sub">args</span>
            <pre>{JSON.stringify(item.toolArgs, null, 2)}</pre>
          </div>
        )}
        {item.toolResult && (
          <div className="agent-tool-block">
            <span className="agent-tool-sub">result</span>
            <pre>{JSON.stringify(item.toolResult, null, 2)}</pre>
          </div>
        )}
      </div>
    </details>
  );
}
