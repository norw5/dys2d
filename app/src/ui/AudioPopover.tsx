import type { CSSProperties } from "react";
import type { AmbientSynthSnapshot } from "@/audio/ambientSynth";
import {
  muteKeyForPeer,
  type MicMode,
  type VoiceEngineSnapshot,
} from "@/audio/voiceEngine";
import type { NetStatus } from "@/net/client";

export interface AudioPeerRow {
  readonly id: number;
  readonly wallet: string;
  readonly guest: boolean;
  readonly tagText: string;
  readonly speaking: boolean;
}

export interface AudioPopoverProps {
  readonly netStatus: NetStatus;
  readonly signedInWallet: string;
  readonly voice: VoiceEngineSnapshot;
  readonly ambient: AmbientSynthSnapshot;
  readonly roomPeers: readonly AudioPeerRow[];
  readonly onEnableMic: () => void;
  readonly onDisableMic: () => void;
  readonly onMicModeChange: (mode: MicMode) => void;
  readonly onPttPressChange: (held: boolean) => void;
  readonly onVoiceVolumeChange: (v: number) => void;
  readonly onToggleMuteOthers: () => void;
  readonly onTogglePeerMute: (key: string) => void;
  readonly onToggleAmbient: () => void;
  readonly onAmbientVolumeChange: (v: number) => void;
  readonly onUnlockAudio: () => void;
  readonly onRequestSignIn: () => void;
  readonly onClose: () => void;
}

export function AudioPopover({
  netStatus,
  signedInWallet,
  voice,
  ambient,
  roomPeers,
  onEnableMic,
  onDisableMic,
  onMicModeChange,
  onPttPressChange,
  onVoiceVolumeChange,
  onToggleMuteOthers,
  onTogglePeerMute,
  onToggleAmbient,
  onAmbientVolumeChange,
  onUnlockAudio,
  onRequestSignIn,
  onClose,
}: AudioPopoverProps) {
  const canTalk = netStatus === "online" && signedInWallet !== "";
  const meterPct = Math.min(100, Math.round(voice.localLevel * 320));
  const mutedSet = new Set(voice.mutedKeys);

  return (
    <section
      className="atelier-popover audio-popover"
      aria-label="Positional Voice and Ambient Audio"
    >
      <header className="popover-head">
        <div>
          <h2 className="popover-title">Voice &amp; Soundscape</h2>
          <p className="popover-sub">
            16 kHz IMA-ADPCM · {Math.round(voice.voiceRadiusM)} m spatial radius
          </p>
        </div>
        <button
          type="button"
          className="icon-close"
          onClick={onClose}
          aria-label="Close audio controls"
        >
          ×
        </button>
      </header>

      {/* --- Section 1: Push-to-Talk Spatial Microphone --- */}
      <div className="audio-section">
        <div className="audio-sec-head">
          <span className="audio-sec-title">Spatial Voice Mic</span>
          <span
            className={
              voice.transmitting
                ? "audio-pill is-live"
                : voice.micStatus === "ready"
                  ? "audio-pill is-ready"
                  : voice.micStatus === "error"
                    ? "audio-pill is-err"
                    : "audio-pill"
            }
          >
            {voice.transmitting
              ? "◉ ON AIR"
              : voice.micStatus === "ready"
                ? voice.usingWorklet
                  ? "READY · WORKLET"
                  : "READY · FALLBACK"
                : voice.micStatus === "requesting"
                  ? "ASKING MIC…"
                  : voice.micStatus === "error"
                    ? "ERROR"
                    : "MIC OFF"}
          </span>
        </div>

        {!canTalk && (
          <div className="audio-note-bar">
            <span>
              {netStatus !== "online"
                ? "Offline — connect to the game server for live spatial voice."
                : "Guests can listen in 3D, but need wallet sign-in to transmit."}
            </span>
            {netStatus === "online" && (
              <button
                type="button"
                className="audio-mini-btn"
                onClick={onRequestSignIn}
              >
                Sign In
              </button>
            )}
          </div>
        )}

        {voice.micError !== "" && (
          <p className="audio-error" role="alert">
            {voice.micError}
          </p>
        )}

        <div className="audio-btn-row">
          {voice.micStatus !== "ready" ? (
            <button
              type="button"
              className="action-btn"
              disabled={voice.micStatus === "requesting"}
              onClick={onEnableMic}
            >
              {voice.micStatus === "requesting" ? "Requesting Mic…" : "Enable Microphone"}
            </button>
          ) : (
            <>
              <button
                type="button"
                className={
                  voice.transmitting
                    ? "audio-ptt-hold is-live"
                    : "audio-ptt-hold"
                }
                disabled={!canTalk || voice.micMode === "open"}
                onPointerDown={() => onPttPressChange(true)}
                onPointerUp={() => onPttPressChange(false)}
                onPointerLeave={() => onPttPressChange(false)}
                onPointerCancel={() => onPttPressChange(false)}
              >
                {voice.micMode === "open"
                  ? voice.transmitting
                    ? "◉ Open Mic Active"
                    : "Open Mic (Sign In)"
                  : voice.transmitting
                    ? "◉ Talking… [V]"
                    : "Hold to Talk [V]"}
              </button>
              <button
                type="button"
                className="audio-ghost-btn"
                onClick={onDisableMic}
              >
                Off
              </button>
            </>
          )}
        </div>

        {voice.micStatus === "ready" && (
          <>
            <div className="audio-mode-row">
              <div className="audio-seg" role="group" aria-label="Microphone talk mode">
                <button
                  type="button"
                  className={voice.micMode === "ptt" ? "audio-seg-btn is-active" : "audio-seg-btn"}
                  onClick={() => onMicModeChange("ptt")}
                >
                  Push-to-Talk [V]
                </button>
                <button
                  type="button"
                  className={voice.micMode === "open" ? "audio-seg-btn is-active" : "audio-seg-btn"}
                  onClick={() => onMicModeChange("open")}
                >
                  Open Mic
                </button>
              </div>
            </div>

            <div className="audio-meter-wrap" aria-label="Microphone input level">
              <span className="audio-meter-label mono">LVL</span>
              <div className="audio-meter-track">
                <div
                  className={voice.transmitting ? "audio-meter-fill is-live" : "audio-meter-fill"}
                  style={{ "--meter-pct": `${meterPct}%` } as CSSProperties}
                />
              </div>
              <span className="audio-meter-val mono">{meterPct}%</span>
            </div>
          </>
        )}
      </div>

      {/* --- Section 2: Incoming Spatial Voice Volume & Per-Peer Mute --- */}
      <div className="audio-section">
        <div className="audio-sec-head">
          <span className="audio-sec-title">Incoming Voice</span>
          <div className="audio-head-actions">
            {!voice.audioUnlocked && (
              <button
                type="button"
                className="audio-mini-btn"
                onClick={onUnlockAudio}
              >
                Enable Audio
              </button>
            )}
            <button
              type="button"
              className={voice.muteOthers ? "audio-mini-btn is-muted" : "audio-mini-btn"}
              onClick={onToggleMuteOthers}
            >
              {voice.muteOthers ? "Muted All" : "Mute All"}
            </button>
          </div>
        </div>

        <label className="audio-slider-row">
          <span className="audio-slider-label">Voice Volume</span>
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(voice.voiceVolume * 100)}
            onChange={(e) => onVoiceVolumeChange(Number(e.target.value) / 100)}
            aria-label="Master voice volume"
          />
          <span className="mono audio-slider-val">
            {voice.muteOthers ? "0%" : `${Math.round(voice.voiceVolume * 100)}%`}
          </span>
        </label>

        <div className="audio-peers-block">
          <div className="audio-peers-head">
            <span>Players in Room ({roomPeers.length})</span>
            <span className="mono">3D Panner · {Math.round(voice.voiceRadiusM)}m</span>
          </div>
          {roomPeers.length === 0 ? (
            <p className="audio-empty">No other players in this room yet.</p>
          ) : (
            <ul className="audio-peer-list">
              {roomPeers.map((p) => {
                const key = muteKeyForPeer(p.wallet, p.id);
                const isMuted = mutedSet.has(key) || mutedSet.has(`peer:${p.id}`);
                return (
                  <li key={p.id} className="audio-peer-row">
                    <span className="audio-peer-name">
                      {p.speaking && <span className="audio-speak-dot" aria-hidden="true">◉</span>}
                      <span>{p.tagText}</span>
                    </span>
                    <button
                      type="button"
                      className={isMuted ? "audio-mini-btn is-muted" : "audio-mini-btn"}
                      onClick={() => onTogglePeerMute(key)}
                    >
                      {isMuted ? "Unmute" : "Mute"}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      {/* --- Section 3: Optional Procedural Ambient Synth (OFF by default) --- */}
      <div className="audio-section">
        <div className="audio-sec-head">
          <div>
            <span className="audio-sec-title">Ambient Synth Score</span>
            <div className="audio-sec-sub">
              {ambient.sceneLabel} · {ambient.detailLabel}
            </div>
          </div>
          <button
            type="button"
            className={ambient.enabled ? "audio-toggle-btn is-on" : "audio-toggle-btn"}
            aria-pressed={ambient.enabled}
            onClick={onToggleAmbient}
          >
            {ambient.enabled ? "ON" : "OFF"}
          </button>
        </div>

        <label className="audio-slider-row">
          <span className="audio-slider-label">Score Volume</span>
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(ambient.volume * 100)}
            onChange={(e) => onAmbientVolumeChange(Number(e.target.value) / 100)}
            aria-label="Ambient synth volume"
          />
          <span className="mono audio-slider-val">
            {ambient.enabled ? `${Math.round(ambient.volume * 100)}%` : "Muted"}
          </span>
        </label>
      </div>
    </section>
  );
}
