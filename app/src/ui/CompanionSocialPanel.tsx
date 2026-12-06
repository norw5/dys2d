import { useRef, useState } from "react";
import {
  exportPersonaPackJson,
  type EntityDossier,
  type PersonaPackSpec,
  type SocialPhysicsState,
} from "@/core/agent/socialEngine";
import type { AvatarAppearance } from "@/render/spriteFactory";

export interface CompanionSocialPanelProps {
  readonly personaPacks: readonly PersonaPackSpec[];
  readonly activePack: PersonaPackSpec;
  readonly socialState: SocialPhysicsState;
  readonly dossiers: readonly EntityDossier[];
  readonly onSelectPack: (packId: string) => void;
  readonly onImportPack: (
    rawText: string,
    filename?: string,
  ) => { readonly ok: true; readonly pack: PersonaPackSpec } | { readonly ok: false; readonly error: string };
  readonly onDeletePack: (packId: string) => void;
  readonly onApplyPackAvatar: (pack: PersonaPackSpec) => void;
  readonly onUpdateSocialState: (patch: {
    readonly vectors?: Readonly<Record<string, number>> | undefined;
    readonly mood?: string | undefined;
    readonly archetype?: string | undefined;
  }) => void;
  readonly onApplyAttractor: (name: string) => void;
  readonly onResetSocialState: () => void;
  readonly onDeleteDossier: (key: string) => void;
  readonly onClearDossiers: () => void;
  readonly currentAppearance?: AvatarAppearance;
}

type SocialSubTab = "packs" | "vectors" | "dossiers";

/**
 * Collapsible Pixel Atelier Persona Pack, 5-Axis Social Physics Engine &
 * Chain-Verified Entity Dossier manager inside the Companion tab (`🎭`).
 *
 * Strictly browser-local for imported packs & dossiers (never uploaded or
 * bundled into public builds).
 */
export function CompanionSocialPanel({
  personaPacks,
  activePack,
  socialState,
  dossiers,
  onSelectPack,
  onImportPack,
  onDeletePack,
  onApplyPackAvatar,
  onUpdateSocialState,
  onApplyAttractor,
  onResetSocialState,
  onDeleteDossier,
  onClearDossiers,
}: CompanionSocialPanelProps) {
  const [subTab, setSubTab] = useState<SocialSubTab>(
    activePack.socialEngine?.enabled ? "vectors" : "packs",
  );
  const [importNotice, setImportNotice] = useState<{
    readonly tone: "ok" | "err";
    readonly text: string;
  } | null>(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const socialCfg = activePack.socialEngine?.enabled ? activePack.socialEngine : null;

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const res = onImportPack(text, file.name);
      if (res.ok) {
        setImportNotice({
          tone: "ok",
          text: `Imported "${res.pack.name}" locally (${res.pack.socialEngine?.enabled ? "Social Engine ON" : "Standard Persona"}).`,
        });
        if (res.pack.socialEngine?.enabled) setSubTab("vectors");
      } else {
        setImportNotice({ tone: "err", text: res.error });
      }
    } catch (err) {
      setImportNotice({
        tone: "err",
        text: err instanceof Error ? err.message : "Failed to read file.",
      });
    }
  };

  const handlePasteImport = () => {
    const res = onImportPack(pasteText, "pasted-persona.md");
    if (res.ok) {
      setPasteText("");
      setPasteOpen(false);
      setImportNotice({
        tone: "ok",
        text: `Imported "${res.pack.name}" locally.`,
      });
      if (res.pack.socialEngine?.enabled) setSubTab("vectors");
    } else {
      setImportNotice({ tone: "err", text: res.error });
    }
  };

  const handleExportActive = () => {
    const json = exportPersonaPackJson(activePack);
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${activePack.id}.persona.json`;
    a.click();
    URL.revokeObjectURL(url);
    setImportNotice({ tone: "ok", text: `Exported ${activePack.id}.persona.json.` });
  };

  return (
    <section className="comp-social-panel" aria-label="Companion Persona Packs and Social Physics Engine">
      <div className="comp-social-head">
        <div>
          <strong className="comp-social-title">{activePack.name}</strong>
          <span className="comp-social-sub mono">
            {activePack.styleMode.toUpperCase()} ·{" "}
            {socialCfg ? `${socialState.mood} · ${socialState.archetype}` : "SOCIAL ENGINE OFF"}
          </span>
        </div>
        <div className="comp-social-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "packs"}
            className={subTab === "packs" ? "mini-pill-btn is-primary" : "mini-pill-btn"}
            onClick={() => setSubTab("packs")}
          >
            Packs ({personaPacks.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "vectors"}
            className={subTab === "vectors" ? "mini-pill-btn is-primary" : "mini-pill-btn"}
            onClick={() => setSubTab("vectors")}
          >
            Vectors
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "dossiers"}
            className={subTab === "dossiers" ? "mini-pill-btn is-primary" : "mini-pill-btn"}
            onClick={() => setSubTab("dossiers")}
          >
            Dossiers ({dossiers.length})
          </button>
        </div>
      </div>

      {importNotice && (
        <div
          className={
            importNotice.tone === "ok"
              ? "comp-social-notice is-ok mono"
              : "comp-social-notice is-err mono"
          }
        >
          {importNotice.text}
        </div>
      )}

      {subTab === "packs" && (
        <div className="comp-social-body">
          <div className="comp-pack-list">
            {personaPacks.map((pack) => {
              const isSelected = pack.id === activePack.id;
              return (
                <div
                  key={pack.id}
                  className={isSelected ? "comp-pack-row is-selected" : "comp-pack-row"}
                >
                  <button
                    type="button"
                    className="comp-pack-select"
                    onClick={() => onSelectPack(pack.id)}
                  >
                    <div className="comp-pack-name-row">
                      <strong>{pack.name}</strong>
                      <span className="comp-pack-badge mono">
                        {pack.builtin ? "BUILT-IN" : "LOCAL"}
                        {pack.socialEngine?.enabled ? " · 5V" : ""}
                      </span>
                    </div>
                    <p className="comp-pack-desc">{pack.description}</p>
                  </button>
                  <div className="comp-pack-row-actions">
                    {isSelected && pack.avatar && (
                      <button
                        type="button"
                        className="mini-pill-btn"
                        onClick={() => onApplyPackAvatar(pack)}
                        title="Apply this pack's suggested companion name & pixel look"
                      >
                        Apply Look
                      </button>
                    )}
                    {!pack.builtin && (
                      <button
                        type="button"
                        className="mini-pill-btn is-danger-pill"
                        onClick={() => onDeletePack(pack.id)}
                        title="Delete local persona pack from browser storage"
                      >
                        ×
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="comp-pack-io-row">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,.md,.txt"
              className="visually-hidden"
              onChange={(e) => void handleFileChange(e)}
            />
            <button
              type="button"
              className="mini-pill-btn is-primary"
              onClick={() => fileInputRef.current?.click()}
            >
              ↑ Import .json / .md
            </button>
            <button
              type="button"
              className="mini-pill-btn"
              onClick={() => setPasteOpen((v) => !v)}
            >
              {pasteOpen ? "Hide Paste" : "Paste Pack"}
            </button>
            <button
              type="button"
              className="mini-pill-btn"
              onClick={handleExportActive}
            >
              ↓ Export Active
            </button>
          </div>

          {pasteOpen && (
            <div className="comp-pack-paste">
              <textarea
                className="atelier-input comp-pack-textarea mono"
                rows={4}
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                placeholder="Paste a Persona Pack .json or raw .md persona prompt (stored strictly in local browser storage)…"
              />
              <button
                type="button"
                className="mini-pill-btn is-primary"
                disabled={pasteText.trim().length === 0}
                onClick={handlePasteImport}
              >
                Import Local Pack
              </button>
            </div>
          )}
        </div>
      )}

      {subTab === "vectors" && (
        <div className="comp-social-body">
          {!socialCfg ? (
            <p className="comp-social-empty">
              The active pack (<strong>{activePack.name}</strong>) runs in lightweight sidekick mode
              with the Social Physics Engine off. Switch to{" "}
              <strong>Deep-Field Oracle</strong> or import a local Social Engine pack under{" "}
              <strong>Packs</strong> to enable continuous 5-axis vectors &amp; entity dossiers.
            </p>
          ) : (
            <>
              {socialCfg.attractors.length > 0 && (
                <div className="comp-attractor-row">
                  {socialCfg.attractors.map((att) => (
                    <button
                      key={att.name}
                      type="button"
                      className={
                        socialState.archetype.toLowerCase() === att.name.toLowerCase()
                          ? "mini-pill-btn is-primary"
                          : "mini-pill-btn"
                      }
                      title={att.summary}
                      onClick={() => onApplyAttractor(att.name)}
                    >
                      {att.name}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="mini-pill-btn"
                    onClick={onResetSocialState}
                    title="Reset vectors to pack defaults"
                  >
                    Reset
                  </button>
                </div>
              )}

              <div className="comp-vector-list">
                {socialCfg.vectors.map((ax) => {
                  const val = socialState.vectors[ax.key] ?? ax.defaultValue;
                  return (
                    <label key={ax.key} className="comp-vector-item">
                      <div className="comp-vector-meta mono">
                        <span className="comp-vector-label">
                          {ax.label} <small>({ax.lowLabel} ↔ {ax.highLabel})</small>
                        </span>
                        <span style={{ color: ax.colorHex ?? "#c084fc" }}>{val.toFixed(2)}</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={val}
                        className="comp-vector-slider"
                        style={{ accentColor: ax.colorHex ?? "#c084fc" }}
                        onChange={(e) =>
                          onUpdateSocialState({
                            vectors: { [ax.key]: Number(e.target.value) },
                          })
                        }
                      />
                    </label>
                  );
                })}
              </div>

              <div className="comp-mood-row">
                <span className="mono comp-mood-label">MOOD</span>
                <select
                  className="atelier-input comp-mood-select mono"
                  value={socialState.mood}
                  onChange={(e) => onUpdateSocialState({ mood: e.target.value })}
                >
                  {Array.from(new Set([socialState.mood, ...socialCfg.moods])).map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
            </>
          )}
        </div>
      )}

      {subTab === "dossiers" && (
        <div className="comp-social-body">
          {dossiers.length === 0 ? (
            <p className="comp-social-empty">
              No entity dossiers recorded yet. Enable a Social Engine persona pack — encountered
              Dysnomia peers &amp; traders are indexed by verified wallet/LAU and recalled (fenced)
              automatically.
            </p>
          ) : (
            <>
              <div className="comp-dossier-list">
                {dossiers.map((d) => (
                  <article key={d.key} className="comp-dossier-card">
                    <div className="comp-dossier-head">
                      <div>
                        <strong>{d.entity}</strong>
                        {d.wallet && (
                          <span className="mono comp-dossier-wallet">
                            {" "}
                            {d.wallet.slice(0, 6)}…{d.wallet.slice(-4)}
                          </span>
                        )}
                      </div>
                      <div className="comp-dossier-meta mono">
                        <span>{d.threatLevel}</span>
                        <span>×{d.encounters}</span>
                        <button
                          type="button"
                          className="mini-pill-btn is-danger-pill"
                          onClick={() => onDeleteDossier(d.key)}
                          aria-label={`Delete dossier for ${d.entity}`}
                        >
                          ×
                        </button>
                      </div>
                    </div>
                    <div className="comp-dossier-tags mono">
                      <span>{d.archetype}</span>
                      <span>Mask: {d.optimalMask}</span>
                    </div>
                    {d.lore && <p className="comp-dossier-lore">{d.lore}</p>}
                  </article>
                ))}
              </div>
              <div className="comp-pack-io-row">
                <button
                  type="button"
                  className="mini-pill-btn is-danger-pill"
                  onClick={onClearDossiers}
                >
                  Clear All Dossiers
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
