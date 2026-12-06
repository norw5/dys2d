/**
 * Spatial Positional Web Audio Voice Engine (`AudioWorklet` + `PannerNode`).
 *
 * Cross-client compatible with 3D Godot `dysnomia-game` (`NetMic` + `RemotePlayer`):
 *  - Capture: 16 kHz mono / 20 ms (320 samples) → IMA-ADPCM (`codec = 1`, 163 B)
 *    via `StreamingResampler` + `encodeAdpcm` inside a zero-external-file inline
 *    Blob `AudioWorkletProcessor` (with automatic `ScriptProcessorNode` fallback).
 *  - Playback: per-peer 80 ms jitter prefill queue (`PREFILL_S = 0.08`, 4 frames)
 *    feeding a 3D `PannerNode` (`distanceModel = "inverse"`, `refDistance = 8.0`,
 *    `maxDistance = voiceRadius + 5.0`) positioned in exact Godot world metres
 *    `(x, y, z)` (`AGENTS.md §3.9`) with isometric NW listener orientation so
 *    headphones match screen left/right seamlessly!
 *  - Privacy & Browser Autoplay Hygiene:
 *    - ZERO `AudioContext` instantiation or `getUserMedia` calls on page load.
 *    - Mic access is requested ONLY on explicit user gesture (`enableMic()`).
 *    - Remote playback unlocks cleanly on first user gesture (`unlockPlayback()`).
 */

import {
  CODEC_ADPCM,
  VOICE_FRAME,
  VOICE_RATE,
  cleanWallet,
  type Vec3,
} from "@/net/proto";
import {
  StreamingResampler,
  createAdpcmState,
  decodeVoiceFrame,
  encodeAdpcm,
  rmsLevel,
  type AdpcmState,
} from "@/net/voiceCodec";
import { clamp } from "@/world/heightfield";

export const VOICE_UNIT_DISTANCE_M = 8.0; // RemotePlayer.voice.unit_size
export const VOICE_EDGE_FADE_M = 5.0; // RemotePlayer.voice.max_distance = radius + 5
export const VOICE_PREFILL_SAMPLES = Math.round(0.08 * VOICE_RATE); // 1280 samples (80 ms jitter buffer)
export const VOICE_MAX_QUEUE_S = 0.35; // drop stale backlog if jitter spikes
export const VOICE_SPEAKING_HOLD_MS = 300; // RemotePlayer._voice_t = 0.3 s

const SQRT1_2 = Math.SQRT1_2;
const STORAGE_KEY_SETTINGS = "dys2d:audio:v1";

export type MicMode = "ptt" | "open";
export type MicStatus = "off" | "requesting" | "ready" | "error";

export interface VoiceSpatialParams {
  readonly distanceM: number;
  readonly maxDistanceM: number;
  readonly gain: number;
  readonly pan: number; // -1 (left) .. +1 (right) aligned to isometric screen
  readonly audible: boolean;
}

export interface HeardPeerEntry {
  readonly key: string; // verified wallet (lowercase) or `peer:${id}`
  readonly peerId: number;
  readonly wallet: string;
  readonly muted: boolean;
  readonly speaking: boolean;
  readonly lastHeardMs: number;
}

export interface VoiceEngineSnapshot {
  readonly audioUnlocked: boolean;
  readonly micStatus: MicStatus;
  readonly micError: string;
  readonly micMode: MicMode;
  readonly pttHeld: boolean;
  readonly transmitting: boolean;
  readonly localLevel: number;
  readonly voiceVolume: number;
  readonly muteOthers: boolean;
  readonly voiceRadiusM: number;
  readonly mutedKeys: readonly string[];
  readonly usingWorklet: boolean;
}

export interface VoiceEngineCallbacks {
  readonly onEncodedFrame: (
    seq: number,
    codec: number,
    payload: Uint8Array,
    level: number,
  ) => void;
  readonly onSpeakingChange?: (transmitting: boolean) => void;
  readonly onStateChange?: (snap: VoiceEngineSnapshot) => void;
}

/**
 * Pure projection-agnostic spatial voice attenuation & isometric stereo pan
 * in Godot world metres (`AGENTS.md §3.9`).
 */
export function computeSpatialVoiceParams(
  listener: Vec3,
  speaker: Vec3,
  voiceRadiusM: number = 40.0,
): VoiceSpatialParams {
  const radius = clamp(voiceRadiusM, 5.0, 500.0);
  const maxDistanceM = radius + VOICE_EDGE_FADE_M;
  const dx = speaker.x - listener.x;
  const dy = speaker.y - listener.y;
  const dz = speaker.z - listener.z;
  const distanceM = Math.hypot(dx, dy, dz);

  if (distanceM >= maxDistanceM) {
    return {
      distanceM,
      maxDistanceM,
      gain: 0,
      pan: 0,
      audible: false,
    };
  }

  const invGain = VOICE_UNIT_DISTANCE_M / Math.max(VOICE_UNIT_DISTANCE_M, distanceM);
  const edgeFade =
    distanceM > radius ? clamp(1 - (distanceM - radius) / VOICE_EDGE_FADE_M, 0, 1) : 1;
  const gain = clamp(invGain * edgeFade, 0, 1);

  // Camera looks NW (-SQRT1_2, 0, -SQRT1_2), so screen-right unit vector is (+SQRT1_2, 0, -SQRT1_2).
  const rightProj = (dx - dz) * SQRT1_2;
  const horizDist = Math.hypot(dx, dz);
  const pan = horizDist > 0.25 ? clamp(rightProj / Math.max(horizDist, 2.0), -1, 1) : 0;

  return {
    distanceM,
    maxDistanceM,
    gain,
    pan,
    audible: gain > 0.001,
  };
}

/** Inline AudioWorklet processor source (bundled as a Blob URL — zero external assets). */
const MIC_WORKLET_CODE = `
class Dys2DMicCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._active = false;
    this.port.onmessage = (ev) => {
      if (ev.data && typeof ev.data.active === "boolean") {
        this._active = ev.data.active;
      }
    };
  }
  process(inputs) {
    if (!this._active) return true;
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const ch0 = input[0];
    if (!ch0 || ch0.length === 0) return true;
    if (input.length >= 2 && input[1] && input[1].length === ch0.length) {
      const ch1 = input[1];
      const mono = new Float32Array(ch0.length);
      for (let i = 0; i < ch0.length; i++) {
        mono[i] = (ch0[i] + ch1[i]) * 0.5;
      }
      this.port.postMessage(mono, [mono.buffer]);
    } else {
      const copy = new Float32Array(ch0);
      this.port.postMessage(copy, [copy.buffer]);
    }
    return true;
  }
}
registerProcessor("dys2d-mic-capture", Dys2DMicCaptureProcessor);
`;

interface PeerAudioChannel {
  readonly peerId: number;
  readonly gainNode: GainNode;
  readonly pannerNode: PannerNode | null;
  readonly stereoNode: StereoPannerNode | null;
  prefill: Float32Array[];
  prefillCount: number;
  primed: boolean;
  nextPlayTime: number;
  lastPacketMs: number;
  lastPos: Vec3;
}

interface PersistedAudioPrefs {
  voiceVolume?: number;
  muteOthers?: boolean;
  micMode?: MicMode;
  mutedKeys?: string[];
}

function loadPersistedPrefs(): PersistedAudioPrefs {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY_SETTINGS);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const obj = parsed as Record<string, unknown>;
    return {
      ...(typeof obj["voiceVolume"] === "number"
        ? { voiceVolume: clamp(obj["voiceVolume"], 0, 1) }
        : {}),
      ...(typeof obj["muteOthers"] === "boolean" ? { muteOthers: obj["muteOthers"] } : {}),
      ...(obj["micMode"] === "ptt" || obj["micMode"] === "open"
        ? { micMode: obj["micMode"] }
        : {}),
      ...(Array.isArray(obj["mutedKeys"])
        ? {
            mutedKeys: obj["mutedKeys"]
              .filter((k): k is string => typeof k === "string" && k.length > 0)
              .slice(0, 200),
          }
        : {}),
    };
  } catch {
    return {};
  }
}

function savePersistedPrefs(prefs: PersistedAudioPrefs): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY_SETTINGS, JSON.stringify(prefs));
  } catch {
    /* ignore quota/private-mode errors */
  }
}

function createAudioContextCompat(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    return new Ctor();
  } catch {
    return null;
  }
}

export function muteKeyForPeer(wallet: string, peerId: number): string {
  const clean = cleanWallet(wallet);
  return clean !== "" ? clean : `peer:${peerId}`;
}

export class SpatialVoiceEngine {
  private readonly callbacks: VoiceEngineCallbacks;
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private workletLoaded = false;
  private usingWorklet = false;

  // Mic capture chain
  private micStatus: MicStatus = "off";
  private micError = "";
  private micMode: MicMode = "ptt";
  private pttHeld = false;
  private canTransmit = false;
  private transmitting = false;
  private localLevel = 0;
  private mediaStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private scriptNode: ScriptProcessorNode | null = null;
  private silentSink: GainNode | null = null;
  private resampler: StreamingResampler | null = null;
  private pcmPending = new Float32Array(0);
  private adpcmState: AdpcmState = createAdpcmState();
  private seq = 0;

  // Playback & spatial mixing
  private voiceVolume = 0.8;
  private muteOthers = false;
  private voiceRadiusM = 40.0;
  private listenerPos: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly mutedKeys = new Set<string>();
  private readonly peerChannels = new Map<number, PeerAudioChannel>();
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;
  private destroyed = false;

  constructor(callbacks: VoiceEngineCallbacks) {
    this.callbacks = callbacks;
    const saved = loadPersistedPrefs();
    if (saved.voiceVolume !== undefined) this.voiceVolume = saved.voiceVolume;
    if (saved.muteOthers !== undefined) this.muteOthers = saved.muteOthers;
    if (saved.micMode !== undefined) this.micMode = saved.micMode;
    if (saved.mutedKeys) {
      for (const k of saved.mutedKeys) this.mutedKeys.add(k);
    }
  }

  /** Returns the shared lazily-created `AudioContext` (null until a user gesture unlocks it). */
  getAudioContext(): AudioContext | null {
    return this.ctx;
  }

  /** Lazily initializes and resumes Web Audio strictly inside a user gesture. */
  async ensureAudioContext(): Promise<AudioContext | null> {
    if (this.destroyed) return null;
    if (!this.ctx) {
      const ctx = createAudioContextCompat();
      if (!ctx) return null;
      this.ctx = ctx;
      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = this.muteOthers ? 0 : this.voiceVolume;
      this.masterGain.connect(ctx.destination);
      this.configureListenerOrientation(ctx);
      this.startChannelMaintenance();
    }
    if (this.ctx.state === "suspended") {
      try {
        await this.ctx.resume();
      } catch {
        /* ignore resume refusal if not in user gesture */
      }
    }
    this.emitState();
    return this.ctx;
  }

  private configureListenerOrientation(ctx: AudioContext): void {
    const listener = ctx.listener;
    // Fixed 2:1 isometric camera looks NW (-SQRT1_2, 0, -SQRT1_2) with +Y up.
    if (listener.forwardX) {
      listener.forwardX.value = -SQRT1_2;
      listener.forwardY.value = 0;
      listener.forwardZ.value = -SQRT1_2;
      listener.upX.value = 0;
      listener.upY.value = 1;
      listener.upZ.value = 0;
    } else if (typeof listener.setOrientation === "function") {
      listener.setOrientation(-SQRT1_2, 0, -SQRT1_2, 0, 1, 0);
    }
  }

  private startChannelMaintenance(): void {
    if (this.cleanupTimer !== null) return;
    this.cleanupTimer = setInterval(() => {
      this.tickJitterBuffers(performance.now());
    }, 60);
  }

  getSnapshot(): VoiceEngineSnapshot {
    return {
      audioUnlocked: this.ctx !== null && this.ctx.state === "running",
      micStatus: this.micStatus,
      micError: this.micError,
      micMode: this.micMode,
      pttHeld: this.pttHeld,
      transmitting: this.transmitting,
      localLevel: this.localLevel,
      voiceVolume: this.voiceVolume,
      muteOthers: this.muteOthers,
      voiceRadiusM: this.voiceRadiusM,
      mutedKeys: [...this.mutedKeys],
      usingWorklet: this.usingWorklet,
    };
  }

  setCanTransmit(canTalk: boolean): void {
    if (this.canTransmit === canTalk) return;
    this.canTransmit = canTalk;
    this.refreshTransmittingState();
  }

  setVoiceRadius(radiusM: number): void {
    const clamped = clamp(radiusM, 5.0, 500.0);
    if (clamped === this.voiceRadiusM) return;
    this.voiceRadiusM = clamped;
    for (const ch of this.peerChannels.values()) {
      if (ch.pannerNode) {
        ch.pannerNode.maxDistance = clamped + VOICE_EDGE_FADE_M;
      }
    }
    this.emitState();
  }

  setVoiceVolume(vol: number): void {
    this.voiceVolume = clamp(vol, 0, 1);
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(
        this.muteOthers ? 0 : this.voiceVolume,
        this.ctx.currentTime,
        0.02,
      );
    }
    this.persistPrefs();
    this.emitState();
  }

  setMuteOthers(mute: boolean): void {
    this.muteOthers = mute;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(
        this.muteOthers ? 0 : this.voiceVolume,
        this.ctx.currentTime,
        0.02,
      );
    }
    this.persistPrefs();
    this.emitState();
  }

  setMicMode(mode: MicMode): void {
    if (this.micMode === mode) return;
    this.micMode = mode;
    this.persistPrefs();
    this.refreshTransmittingState();
  }

  setPttHeld(held: boolean): void {
    if (this.pttHeld === held) return;
    this.pttHeld = held;
    this.refreshTransmittingState();
  }

  isPeerMuted(wallet: string, peerId: number): boolean {
    const k = muteKeyForPeer(wallet, peerId);
    return this.mutedKeys.has(k) || this.mutedKeys.has(`peer:${peerId}`);
  }

  setPeerMuted(key: string, muted: boolean): void {
    const clean = key.trim().toLowerCase();
    if (!clean) return;
    if (muted) {
      this.mutedKeys.add(clean);
    } else {
      this.mutedKeys.delete(clean);
    }
    this.persistPrefs();
    this.emitState();
  }

  togglePeerMuted(key: string): boolean {
    const clean = key.trim().toLowerCase();
    const next = !this.mutedKeys.has(clean);
    this.setPeerMuted(clean, next);
    return next;
  }

  /**
   * Explicitly requests browser microphone access & initializes the AudioWorklet
   * capture pipeline. Must ONLY be invoked from an explicit user gesture.
   */
  async enableMic(): Promise<boolean> {
    if (this.destroyed) return false;
    if (this.micStatus === "ready") return true;
    if (this.micStatus === "requesting") return false;

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== "function"
    ) {
      this.micStatus = "error";
      this.micError = "Microphone capture is unavailable in this browser context.";
      this.emitState();
      return false;
    }

    this.micStatus = "requesting";
    this.micError = "";
    this.emitState();

    const ctx = await this.ensureAudioContext();
    if (!ctx) {
      this.micStatus = "error";
      this.micError = "Web Audio API is unavailable.";
      this.emitState();
      return false;
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
    } catch (err) {
      this.micStatus = "error";
      this.micError =
        err instanceof Error && err.name === "NotAllowedError"
          ? "Microphone permission was denied."
          : err instanceof Error
            ? err.message
            : "Could not access microphone.";
      this.emitState();
      return false;
    }

    if (this.destroyed) {
      for (const t of stream.getTracks()) t.stop();
      return false;
    }

    this.mediaStream = stream;
    this.micSource = ctx.createMediaStreamSource(stream);
    this.silentSink = ctx.createGain();
    this.silentSink.gain.value = 0; // never play local mic back to speakers
    this.silentSink.connect(ctx.destination);
    this.resampler = new StreamingResampler(ctx.sampleRate, VOICE_RATE);
    this.pcmPending = new Float32Array(0);
    this.adpcmState = createAdpcmState();

    let mountedWorklet = false;
    if (typeof AudioWorkletNode !== "undefined" && ctx.audioWorklet) {
      try {
        if (!this.workletLoaded) {
          const blob = new Blob([MIC_WORKLET_CODE], { type: "application/javascript" });
          const blobUrl = URL.createObjectURL(blob);
          try {
            await ctx.audioWorklet.addModule(blobUrl);
            this.workletLoaded = true;
          } finally {
            URL.revokeObjectURL(blobUrl);
          }
        }
        const node = new AudioWorkletNode(ctx, "dys2d-mic-capture", {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: 1,
        });
        node.port.onmessage = (ev) => {
          if (ev.data instanceof Float32Array) {
            this.handleCapturedChunk(ev.data);
          }
        };
        this.micSource.connect(node);
        node.connect(this.silentSink);
        this.workletNode = node;
        this.usingWorklet = true;
        mountedWorklet = true;
      } catch {
        mountedWorklet = false;
      }
    }

    // Graceful fallback when AudioWorklet is unavailable
    if (!mountedWorklet && typeof ctx.createScriptProcessor === "function") {
      const proc = ctx.createScriptProcessor(1024, 1, 1);
      proc.onaudioprocess = (ev) => {
        if (!this.transmitting) return;
        const input = ev.inputBuffer.getChannelData(0);
        this.handleCapturedChunk(new Float32Array(input));
      };
      this.micSource.connect(proc);
      proc.connect(this.silentSink);
      this.scriptNode = proc;
      this.usingWorklet = false;
    }

    this.micStatus = "ready";
    this.micError = "";
    this.refreshTransmittingState();
    this.emitState();
    return true;
  }

  disableMic(): void {
    this.pttHeld = false;
    if (this.workletNode) {
      try {
        this.workletNode.port.postMessage({ active: false });
        this.workletNode.disconnect();
      } catch {
        /* ignore */
      }
      this.workletNode = null;
    }
    if (this.scriptNode) {
      try {
        this.scriptNode.onaudioprocess = null;
        this.scriptNode.disconnect();
      } catch {
        /* ignore */
      }
      this.scriptNode = null;
    }
    if (this.micSource) {
      try {
        this.micSource.disconnect();
      } catch {
        /* ignore */
      }
      this.micSource = null;
    }
    if (this.silentSink) {
      try {
        this.silentSink.disconnect();
      } catch {
        /* ignore */
      }
      this.silentSink = null;
    }
    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        try {
          track.stop();
        } catch {
          /* ignore */
        }
      }
      this.mediaStream = null;
    }
    this.resampler = null;
    this.pcmPending = new Float32Array(0);
    this.adpcmState = createAdpcmState();
    this.localLevel = 0;
    this.micStatus = "off";
    this.micError = "";
    this.refreshTransmittingState();
    this.emitState();
  }

  private refreshTransmittingState(): void {
    const next =
      this.micStatus === "ready" &&
      this.canTransmit &&
      (this.micMode === "open" || this.pttHeld);

    if (this.workletNode) {
      try {
        this.workletNode.port.postMessage({ active: next });
      } catch {
        /* ignore */
      }
    }

    if (next !== this.transmitting) {
      this.transmitting = next;
      if (!next) {
        // Match NetMic: reset resampler, buffer, and ADPCM state between utterances
        this.resampler?.reset();
        this.pcmPending = new Float32Array(0);
        this.adpcmState = createAdpcmState();
        this.localLevel = 0;
      }
      this.callbacks.onSpeakingChange?.(next);
    }
    this.emitState();
  }

  private handleCapturedChunk(mono: Float32Array): void {
    if (!this.transmitting || !this.resampler) return;
    const resampled = this.resampler.pushMono(mono);
    if (resampled.length === 0) return;

    const merged = new Float32Array(this.pcmPending.length + resampled.length);
    merged.set(this.pcmPending, 0);
    merged.set(resampled, this.pcmPending.length);

    let offset = 0;
    while (offset + VOICE_FRAME <= merged.length) {
      const frame = merged.subarray(offset, offset + VOICE_FRAME);
      const level = rmsLevel(frame);
      this.localLevel = level;
      const encoded = encodeAdpcm(frame, this.adpcmState);
      const seq = this.seq;
      this.seq = (this.seq + 1) & 0xffff;
      this.callbacks.onEncodedFrame(seq, CODEC_ADPCM, encoded, level);
      offset += VOICE_FRAME;
    }

    this.pcmPending = offset > 0 ? merged.slice(offset) : merged;
  }

  /** Updates the 3D Web Audio listener position and every active peer panner in Godot world metres. */
  updateSpatialPositions(
    listener: Vec3,
    peers: ReadonlyArray<{ readonly id: number; readonly x: number; readonly y: number; readonly z: number }>,
  ): void {
    this.listenerPos = listener;
    const ctx = this.ctx;
    if (!ctx || ctx.state !== "running") return;

    const now = ctx.currentTime;
    const l = ctx.listener;
    if (l.positionX) {
      l.positionX.setTargetAtTime(listener.x, now, 0.025);
      l.positionY.setTargetAtTime(listener.y + 1.6, now, 0.025);
      l.positionZ.setTargetAtTime(listener.z, now, 0.025);
    } else if (typeof l.setPosition === "function") {
      l.setPosition(listener.x, listener.y + 1.6, listener.z);
    }

    for (const p of peers) {
      const ch = this.peerChannels.get(p.id);
      if (!ch) continue;
      ch.lastPos = { x: p.x, y: p.y, z: p.z };
      this.applyPeerSpatialTransform(ch, p, now);
    }
  }

  private applyPeerSpatialTransform(
    ch: PeerAudioChannel,
    pos: Vec3,
    now: number,
  ): void {
    const sp = computeSpatialVoiceParams(this.listenerPos, pos, this.voiceRadiusM);
    if (ch.pannerNode) {
      const pn = ch.pannerNode;
      if (pn.positionX) {
        pn.positionX.setTargetAtTime(pos.x, now, 0.025);
        pn.positionY.setTargetAtTime(pos.y + 1.6, now, 0.025);
        pn.positionZ.setTargetAtTime(pos.z, now, 0.025);
      } else if (typeof pn.setPosition === "function") {
        pn.setPosition(pos.x, pos.y + 1.6, pos.z);
      }
      // PannerNode handles inverse distance inside voiceRadius; gainNode adds smooth cutoff beyond voiceRadius
      const edgeFade =
        sp.distanceM >= sp.maxDistanceM
          ? 0
          : sp.distanceM > this.voiceRadiusM
            ? clamp(1 - (sp.distanceM - this.voiceRadiusM) / VOICE_EDGE_FADE_M, 0, 1)
            : 1;
      ch.gainNode.gain.setTargetAtTime(edgeFade, now, 0.025);
    } else {
      ch.gainNode.gain.setTargetAtTime(sp.gain, now, 0.025);
      if (ch.stereoNode) {
        ch.stereoNode.pan.setTargetAtTime(sp.pan, now, 0.025);
      }
    }
  }

  /**
   * Decodes and spatially schedules an incoming `S_VOICE` frame for `peerId`.
   * Returns `{ rms, played }` so callers can light up the peer's speaking ring
   * even if browser audio has not yet been unlocked by a click.
   */
  ingestRemoteVoice(opts: {
    readonly peerId: number;
    readonly wallet: string;
    readonly codec: number;
    readonly data: Uint8Array;
    readonly peerPos: Vec3 | null;
    readonly nowMs?: number;
  }): { readonly rms: number; readonly played: boolean } {
    if (this.muteOthers || this.isPeerMuted(opts.wallet, opts.peerId)) {
      return { rms: 0, played: false };
    }
    const pcm = decodeVoiceFrame(opts.codec, opts.data);
    if (pcm.length === 0) {
      return { rms: 0, played: false };
    }
    const rms = rmsLevel(pcm);
    const ctx = this.ctx;
    if (!ctx || ctx.state !== "running" || !this.masterGain) {
      return { rms, played: false };
    }

    const nowMs = opts.nowMs ?? performance.now();
    const pos = opts.peerPos ?? this.listenerPos;
    const ch = this.getOrCreatePeerChannel(opts.peerId, pos);
    ch.lastPacketMs = nowMs;
    ch.lastPos = pos;
    this.applyPeerSpatialTransform(ch, pos, ctx.currentTime);

    if (!ch.primed) {
      ch.prefill.push(pcm);
      ch.prefillCount += pcm.length;
      if (ch.prefillCount >= VOICE_PREFILL_SAMPLES) {
        this.flushPeerPrefill(ch);
      }
      return { rms, played: true };
    }

    this.schedulePeerPcm(ch, pcm);
    return { rms, played: true };
  }

  removePeer(peerId: number): void {
    const ch = this.peerChannels.get(peerId);
    if (!ch) return;
    try {
      ch.gainNode.disconnect();
      ch.pannerNode?.disconnect();
      ch.stereoNode?.disconnect();
    } catch {
      /* ignore */
    }
    this.peerChannels.delete(peerId);
  }

  clearPeers(): void {
    for (const id of [...this.peerChannels.keys()]) {
      this.removePeer(id);
    }
  }

  private getOrCreatePeerChannel(peerId: number, initialPos: Vec3): PeerAudioChannel {
    const existing = this.peerChannels.get(peerId);
    if (existing) return existing;

    const ctx = this.ctx!;
    const gainNode = ctx.createGain();
    gainNode.gain.value = 1.0;

    let pannerNode: PannerNode | null = null;
    let stereoNode: StereoPannerNode | null = null;

    if (typeof ctx.createPanner === "function") {
      pannerNode = ctx.createPanner();
      pannerNode.panningModel = "equalpower";
      pannerNode.distanceModel = "inverse";
      pannerNode.refDistance = VOICE_UNIT_DISTANCE_M;
      pannerNode.maxDistance = this.voiceRadiusM + VOICE_EDGE_FADE_M;
      pannerNode.rolloffFactor = 1.0;
      gainNode.connect(pannerNode);
      pannerNode.connect(this.masterGain!);
    } else if (typeof ctx.createStereoPanner === "function") {
      stereoNode = ctx.createStereoPanner();
      gainNode.connect(stereoNode);
      stereoNode.connect(this.masterGain!);
    } else {
      gainNode.connect(this.masterGain!);
    }

    const ch: PeerAudioChannel = {
      peerId,
      gainNode,
      pannerNode,
      stereoNode,
      prefill: [],
      prefillCount: 0,
      primed: false,
      nextPlayTime: 0,
      lastPacketMs: performance.now(),
      lastPos: initialPos,
    };
    this.peerChannels.set(peerId, ch);
    return ch;
  }

  private flushPeerPrefill(ch: PeerAudioChannel): void {
    const ctx = this.ctx;
    if (!ctx || ch.prefillCount === 0) return;
    const merged = new Float32Array(ch.prefillCount);
    let off = 0;
    for (const chunk of ch.prefill) {
      merged.set(chunk, off);
      off += chunk.length;
    }
    ch.prefill = [];
    ch.prefillCount = 0;
    ch.primed = true;
    ch.nextPlayTime = Math.max(ctx.currentTime + 0.015, ch.nextPlayTime);
    this.schedulePeerPcm(ch, merged);
  }

  private schedulePeerPcm(ch: PeerAudioChannel, pcm: Float32Array): void {
    const ctx = this.ctx;
    if (!ctx || pcm.length === 0) return;

    const now = ctx.currentTime;
    if (ch.nextPlayTime < now - 0.02) {
      // Underrun recovery
      ch.nextPlayTime = now + 0.012;
    } else if (ch.nextPlayTime > now + VOICE_MAX_QUEUE_S) {
      // Too far behind: drop old tail and jump close to live
      ch.nextPlayTime = now + 0.04;
    }

    const buf = ctx.createBuffer(1, pcm.length, VOICE_RATE);
    buf.getChannelData(0).set(pcm);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ch.gainNode);
    src.start(ch.nextPlayTime);
    ch.nextPlayTime += pcm.length / VOICE_RATE;
  }

  private tickJitterBuffers(nowMs: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const audioNow = ctx.currentTime;
    for (const [id, ch] of this.peerChannels) {
      const idleMs = nowMs - ch.lastPacketMs;
      // Flush short utterances shorter than PREFILL_S once packets pause
      if (!ch.primed && ch.prefillCount > 0 && idleMs > 80) {
        this.flushPeerPrefill(ch);
      }
      // Ran dry -> re-prime on next burst
      if (ch.primed && ch.nextPlayTime <= audioNow) {
        ch.primed = false;
      }
      // Reclaim idle channels cleanly
      if (!ch.primed && ch.prefillCount === 0 && idleMs > 5000) {
        this.removePeer(id);
      }
    }
  }

  private persistPrefs(): void {
    savePersistedPrefs({
      voiceVolume: this.voiceVolume,
      muteOthers: this.muteOthers,
      micMode: this.micMode,
      mutedKeys: [...this.mutedKeys],
    });
  }

  private emitState(): void {
    this.callbacks.onStateChange?.(this.getSnapshot());
  }

  destroy(): void {
    this.destroyed = true;
    this.disableMic();
    this.clearPeers();
    if (this.cleanupTimer !== null) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    if (this.ctx) {
      void this.ctx.close().catch(() => undefined);
      this.ctx = null;
      this.masterGain = null;
    }
  }
}
