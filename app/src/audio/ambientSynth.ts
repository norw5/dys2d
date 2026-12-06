/**
 * Procedural Retro Chiptune / Deep Field Web Audio Ambient Synthesizer.
 *
 * ZERO external audio files — 100% synthesized on the fly with Web Audio API:
 *  - **OFF / Muted by default** (WCAG 1.4.2 + browser autoplay safe).
 *  - Adapts its harmonic palette seamlessly to where the player is:
 *     1. Outdoor Territory (`"territory"`): harmonic root & cosmic chiptune
 *        arpeggio bells derived deterministically from `DeepFieldParams`.
 *     2. Sunny's Pub (`"pub"`): warm cozy lo-fi electric-piano seventh chords.
 *     3. Rave Arcade (`"arcade"`): beat-synced procedural club loop matching
 *        `dysnomia-game`'s `RaveStyle` (`bpm`, `root`, `groove`) and `RaveTrack`
 *        minor progressions (`PROGRESSIONS`, `ARPS`, `BASSES`).
 *     4. QING Hall & The Void (`"hall" | "void"`): ethereal fifths + sub-octave
 *        celestial glass drone with shimmering harmonic pings.
 */

import type { DeepFieldParams } from "@/world/deepField";
import type { PlaceKind, RaveStyleSpec } from "@/world/interiors";
import { clamp } from "@/world/heightfield";

export type AmbientSceneMode = "territory" | PlaceKind;

export interface AmbientSceneContext {
  readonly mode: AmbientSceneMode;
  readonly label: string;
  readonly params?: DeepFieldParams | null;
  readonly raveStyle?: RaveStyleSpec | null;
}

export interface AmbientSynthSnapshot {
  readonly enabled: boolean;
  readonly volume: number;
  readonly sceneLabel: string;
  readonly detailLabel: string;
}

// Exact `RaveTrack` progressions, arps & basslines from `dysnomia-game/scripts/places/arcade/rave_track.gd`
const RAVE_PROGRESSIONS: readonly (readonly (readonly [number, number, number])[])[] = [
  [
    [0, 3, 7],
    [8, 12, 15],
    [3, 7, 10],
    [10, 14, 17],
  ],
  [
    [0, 3, 7],
    [10, 14, 17],
    [8, 12, 15],
    [7, 11, 14],
  ],
  [
    [0, 3, 7],
    [5, 8, 12],
    [8, 12, 15],
    [7, 10, 14],
  ],
  [
    [0, 3, 7],
    [8, 12, 15],
    [10, 14, 17],
    [3, 7, 10],
  ],
];

const RAVE_ARPS: readonly (readonly number[])[] = [
  [0, 1, 2, 3, 2, 1, 0, 1, 2, 3, 2, 1, 0, 2, 1, 3],
  [0, 2, 1, 3, 0, 2, 1, 3, 0, 2, 1, 3, 2, 1, 0, -1],
  [3, 2, 1, 0, 1, 2, 3, 2, 3, 1, 2, 0, 1, 2, 3, -1],
  [0, -1, 2, 1, 3, -1, 2, 1, 0, -1, 2, 3, 1, 2, 3, 2],
];

const RAVE_BASSES: readonly (readonly number[])[] = [
  [0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 2],
  [0, 0, 1, 1, 0, 0, 1, 2, 0, 0, 1, 1, 0, 0, 2, 1],
  [0, 1, 1, 0, 0, 1, 2, 0, 0, 1, 1, 0, 0, 1, 2, 1],
  [0, 0, 1, 2, 0, 0, 1, 0, 0, 0, 1, 2, 0, 1, 0, 2],
];

// Cozy lo-fi pub chords (MIDI note numbers: Cmaj7, Am7, Fmaj7, G9)
const PUB_CHORDS: readonly (readonly number[])[] = [
  [48, 55, 59, 64],
  [45, 52, 55, 60],
  [41, 48, 52, 57],
  [43, 50, 53, 59],
];

const DEEP_FIELD_PENTATONIC = [0, 2, 4, 7, 9, 12, 14, 16];
const STORAGE_KEY_VOL = "dys2d:ambient-vol:v1";

function midiToHz(midi: number): number {
  return 440.0 * Math.pow(2, (midi - 69) / 12);
}

/** Matches `RaveTrack.hz(sp, semis, oct)` (`A1 = 55 Hz`). */
function raveHz(root: number, semis: number, oct: number): number {
  return 55.0 * Math.pow(2, (root + semis) / 12 + oct);
}

/** Derives a deterministic harmonic root MIDI note (C2..B2) from `DeepFieldParams`. */
export function deriveTerritoryRootMidi(params: DeepFieldParams | null | undefined): number {
  if (!params) return 45; // A2
  const hueStep = Math.floor((((params.hue % 360) + 360) % 360) / 30) % 12;
  return 36 + hueStep; // C2..B2
}

export class AmbientScoreSynth {
  private readonly getOrCreateCtx: () => Promise<AudioContext | null>;
  private readonly onChange: ((snap: AmbientSynthSnapshot) => void) | undefined;

  private ctx: AudioContext | null = null;
  private busGain: GainNode | null = null;
  private filterNode: BiquadFilterNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  // Always OFF by default on boot!
  private enabled = false;
  private volume = 0.35;
  private scene: AmbientSceneContext = {
    mode: "territory",
    label: "Deep Field",
  };
  private timer: ReturnType<typeof setInterval> | null = null;
  private stepIdx = 0;
  private nextStepTime = 0;
  private destroyed = false;

  constructor(
    getOrCreateCtx: () => Promise<AudioContext | null>,
    onChange?: (snap: AmbientSynthSnapshot) => void,
  ) {
    this.getOrCreateCtx = getOrCreateCtx;
    this.onChange = onChange;
    if (typeof window !== "undefined") {
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY_VOL);
        if (raw !== null) {
          const parsed = Number.parseFloat(raw);
          if (Number.isFinite(parsed)) {
            this.volume = clamp(parsed, 0, 1);
          }
        }
      } catch {
        /* ignore */
      }
    }
  }

  getSnapshot(): AmbientSynthSnapshot {
    let detailLabel = "Cosmic Chiptune";
    if (this.scene.mode === "pub") {
      detailLabel = "Cozy Lo-Fi Chords · 84 BPM";
    } else if (this.scene.mode === "arcade") {
      const bpm = this.scene.raveStyle?.bpm ?? 124;
      detailLabel = `Rave Synth · ${bpm} BPM`;
    } else if (this.scene.mode === "void") {
      detailLabel = "Celestial Void Drone";
    } else if (this.scene.mode === "hall") {
      detailLabel = "Sanctuary Harmonic Drone";
    } else if (this.scene.params) {
      detailLabel = `Deep Field · ${this.scene.params.family} scale`;
    }
    return {
      enabled: this.enabled,
      volume: this.volume,
      sceneLabel: this.scene.label,
      detailLabel,
    };
  }

  setScene(scene: AmbientSceneContext): void {
    const modeChanged = this.scene.mode !== scene.mode || this.scene.label !== scene.label;
    this.scene = scene;
    if (modeChanged && this.enabled && this.ctx) {
      this.stepIdx = 0;
      this.nextStepTime = this.ctx.currentTime + 0.06;
    }
    this.emitChange();
  }

  async setEnabled(next: boolean): Promise<boolean> {
    if (this.destroyed) return false;
    if (next === this.enabled) return this.enabled;

    if (!next) {
      this.enabled = false;
      this.stopScheduler();
      if (this.busGain && this.ctx) {
        this.busGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.08);
      }
      this.emitChange();
      return false;
    }

    const ctx = await this.getOrCreateCtx();
    if (!ctx || this.destroyed) {
      this.enabled = false;
      this.emitChange();
      return false;
    }

    this.ctx = ctx;
    if (!this.busGain || !this.filterNode) {
      this.filterNode = ctx.createBiquadFilter();
      this.filterNode.type = "lowpass";
      this.filterNode.frequency.value = 2600;
      this.filterNode.Q.value = 0.7;

      this.busGain = ctx.createGain();
      this.busGain.gain.value = 0;

      this.filterNode.connect(this.busGain);
      this.busGain.connect(ctx.destination);
      this.noiseBuffer = this.createNoiseBuffer(ctx);
    }

    this.enabled = true;
    this.busGain.gain.setTargetAtTime(this.volume * 0.42, ctx.currentTime, 0.14);
    this.stepIdx = 0;
    this.nextStepTime = ctx.currentTime + 0.05;
    this.startScheduler();
    this.emitChange();
    return true;
  }

  setVolume(vol: number): void {
    this.volume = clamp(vol, 0, 1);
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(STORAGE_KEY_VOL, String(this.volume));
      } catch {
        /* ignore */
      }
    }
    if (this.enabled && this.busGain && this.ctx) {
      this.busGain.gain.setTargetAtTime(this.volume * 0.42, this.ctx.currentTime, 0.04);
    }
    this.emitChange();
  }

  private createNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const len = Math.floor(ctx.sampleRate * 0.2);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const ch = buf.getChannelData(0);
    let seed = 0x13579bdf;
    for (let i = 0; i < len; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      ch[i] = (seed / 4294967296) * 2 - 1;
    }
    return buf;
  }

  private startScheduler(): void {
    if (this.timer !== null) return;
    this.timer = setInterval(() => {
      this.scheduleAhead();
    }, 45);
    this.scheduleAhead();
  }

  private stopScheduler(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private scheduleAhead(): void {
    const ctx = this.ctx;
    if (!this.enabled || !ctx || ctx.state !== "running" || !this.filterNode) return;

    const horizon = ctx.currentTime + 0.18;
    // Cap burst iterations if tab was backgrounded
    if (this.nextStepTime < ctx.currentTime - 0.5) {
      this.nextStepTime = ctx.currentTime + 0.04;
    }

    let safety = 0;
    while (this.nextStepTime < horizon && safety < 12) {
      safety++;
      const stepDur = this.scheduleOneStep(this.nextStepTime, this.stepIdx);
      this.nextStepTime += stepDur;
      this.stepIdx = (this.stepIdx + 1) % 64;
    }
  }

  private scheduleOneStep(t: number, step: number): number {
    switch (this.scene.mode) {
      case "arcade":
        return this.scheduleRaveStep(t, step);
      case "pub":
        return this.schedulePubStep(t, step);
      case "void":
      case "hall":
        return this.scheduleVoidDroneStep(t, step);
      default:
        return this.scheduleDeepFieldStep(t, step);
    }
  }

  /** Outdoor territory: deterministic DeepField pentatonic chiptune + warm cosmic pad. */
  private scheduleDeepFieldStep(t: number, step: number): number {
    const stepDur = 0.36; // ~83 BPM 8th-note drift
    const rootMidi = deriveTerritoryRootMidi(this.scene.params);
    if (this.filterNode) {
      this.filterNode.frequency.setTargetAtTime(2200, t, 0.2);
    }

    // Lush pad chord every 8 steps (2.88 s)
    if (step % 8 === 0) {
      const chordIdx = (step >> 3) % 4;
      const chordOffsets =
        chordIdx === 0
          ? [0, 7, 12]
          : chordIdx === 1
            ? [5, 12, 16]
            : chordIdx === 2
              ? [9, 12, 19]
              : [7, 11, 14];
      for (const off of chordOffsets) {
        this.playTone(t, midiToHz(rootMidi + off), "triangle", stepDur * 7.8, 0.085, 0.35, 0.9);
      }
    }

    // Crisp retro chiptune starlight arp bell
    const pattern = [0, 2, 4, 5, 4, 2, 7, 5, 3, 2, 0, -1, 4, 5, 7, -1];
    const deg = pattern[step % pattern.length]!;
    if (deg >= 0) {
      const semi = DEEP_FIELD_PENTATONIC[deg % DEEP_FIELD_PENTATONIC.length]!;
      const hz = midiToHz(rootMidi + 24 + semi);
      this.playTone(t, hz, "square", stepDur * 0.72, 0.032, 0.01, 0.18);
    }

    return stepDur;
  }

  /** Sunny's Pub: warm cozy lo-fi electric piano seventh chords at 84 BPM. */
  private schedulePubStep(t: number, step: number): number {
    const stepDur = 60 / 84 / 2; // 8th notes (~0.357 s)
    if (this.filterNode) {
      this.filterNode.frequency.setTargetAtTime(1650, t, 0.2);
    }

    const barStep = step % 8;
    const chord = PUB_CHORDS[(step >> 3) % PUB_CHORDS.length]!;
    if (barStep === 0 || barStep === 5) {
      const dur = barStep === 0 ? stepDur * 4.5 : stepDur * 2.6;
      for (let i = 0; i < chord.length; i++) {
        this.playTone(t + i * 0.015, midiToHz(chord[i]!), "sine", dur, 0.09, 0.03, 0.45);
        this.playTone(t + i * 0.015, midiToHz(chord[i]! + 12), "triangle", dur * 0.7, 0.022, 0.02, 0.35);
      }
    }
    // Gentle brushed rim tick on beats 2 & 4
    if (barStep === 2 || barStep === 6) {
      this.playNoiseHit(t, 0.04, 0.035, 3200);
    }
    // Warm walking bass root
    if (barStep === 0 || barStep === 4) {
      const note = barStep === 0 ? chord[0]! - 12 : chord[0]! - 5;
      this.playTone(t, midiToHz(note), "triangle", stepDur * 3.2, 0.12, 0.02, 0.2);
    }

    return stepDur;
  }

  /** Rave Arcade: exact `RaveStyle` BPM/root/groove beat-synced club loop! */
  private scheduleRaveStep(t: number, step: number): number {
    const style = this.scene.raveStyle;
    const bpm = clamp(style?.bpm ?? 124, 96, 152);
    const root = style?.root ?? 0;
    const groove = Math.abs(style?.groove ?? 0) % 4;
    const stepDur = 60 / bpm / 4; // 16th note
    if (this.filterNode) {
      this.filterNode.frequency.setTargetAtTime(3800, t, 0.12);
    }

    const stepInBar = step % 16;
    const chordIdx = (step >> 4) % 4;
    const chord = RAVE_PROGRESSIONS[groove]![chordIdx]!;

    // Four-on-the-floor kick (beats 0, 4, 8, 12)
    if (stepInBar % 4 === 0) {
      this.playKick(t, 0.28);
    }
    // Off-beat open/closed hi-hat
    if (stepInBar % 4 === 2) {
      this.playNoiseHit(t, 0.06, 0.065, 6500);
    } else if (stepInBar % 2 === 1) {
      this.playNoiseHit(t, 0.025, 0.028, 8500);
    }
    // Clap on beats 2 & 4
    if (stepInBar === 4 || stepInBar === 12) {
      this.playNoiseHit(t, 0.09, 0.08, 1900);
    }

    // Off-beat synth bass
    const bassHit = RAVE_BASSES[groove]![stepInBar]!;
    if (bassHit > 0) {
      const hz = raveHz(root, chord[0]!, bassHit === 2 ? 1 : 0);
      this.playTone(t, hz, "sawtooth", stepDur * 0.9, 0.11, 0.006, 0.06);
    }

    // 16th-note chiptune arpeggio
    const arpTone = RAVE_ARPS[groove]![stepInBar]!;
    if (arpTone >= 0) {
      const semi = arpTone === 3 ? chord[0]! + 12 : chord[arpTone]!;
      const hz = raveHz(root, semi, 2);
      this.playTone(t, hz, "square", stepDur * 0.78, 0.042, 0.005, 0.05);
    }

    return stepDur;
  }

  /** The Void & QING Hall: deep celestial fifths drone + crystalline harmonic shimmer. */
  private scheduleVoidDroneStep(t: number, step: number): number {
    const stepDur = 0.85;
    const isVoid = this.scene.mode === "void";
    const rootMidi = isVoid ? 38 : deriveTerritoryRootMidi(this.scene.params); // D2 in Void
    if (this.filterNode) {
      this.filterNode.frequency.setTargetAtTime(isVoid ? 1400 : 1900, t, 0.35);
    }

    if (step % 8 === 0) {
      this.playTone(t, midiToHz(rootMidi), "sine", stepDur * 8.4, 0.14, 1.2, 1.8);
      this.playTone(t, midiToHz(rootMidi + 7), "triangle", stepDur * 8.2, 0.06, 1.5, 2.0);
      this.playTone(t, midiToHz(rootMidi + 12), "sine", stepDur * 8.0, 0.05, 1.4, 1.8);
    }

    if (step % 3 === 1) {
      const shimmerIntervals = [19, 24, 26, 31, 24, 19];
      const semi = shimmerIntervals[step % shimmerIntervals.length]!;
      this.playTone(t, midiToHz(rootMidi + semi), "sine", stepDur * 2.4, 0.032, 0.12, 1.1);
    }

    return stepDur;
  }

  private playTone(
    startTime: number,
    freq: number,
    type: OscillatorType,
    duration: number,
    peakGain: number,
    attack: number,
    release: number,
  ): void {
    const ctx = this.ctx;
    if (!ctx || !this.filterNode) return;
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, startTime);

    const safeAtk = Math.min(attack, duration * 0.4);
    const safeRel = Math.min(release, duration * 0.6);
    env.gain.setValueAtTime(0.0001, startTime);
    env.gain.linearRampToValueAtTime(peakGain, startTime + safeAtk);
    env.gain.setValueAtTime(peakGain, Math.max(startTime + safeAtk, startTime + duration - safeRel));
    env.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(env);
    env.connect(this.filterNode);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);
  }

  private playKick(startTime: number, peakGain: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.filterNode) return;
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(135, startTime);
    osc.frequency.exponentialRampToValueAtTime(42, startTime + 0.11);

    env.gain.setValueAtTime(peakGain, startTime);
    env.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.18);

    osc.connect(env);
    env.connect(this.filterNode);
    osc.start(startTime);
    osc.stop(startTime + 0.2);
  }

  private playNoiseHit(
    startTime: number,
    duration: number,
    peakGain: number,
    bandFreq: number,
  ): void {
    const ctx = this.ctx;
    if (!ctx || !this.filterNode || !this.noiseBuffer) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.setValueAtTime(bandFreq, startTime);
    bp.Q.value = 1.4;

    const env = ctx.createGain();
    env.gain.setValueAtTime(peakGain, startTime);
    env.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    src.connect(bp);
    bp.connect(env);
    env.connect(this.filterNode);
    src.start(startTime);
    src.stop(startTime + duration + 0.01);
  }

  private emitChange(): void {
    this.onChange?.(this.getSnapshot());
  }

  destroy(): void {
    this.destroyed = true;
    this.enabled = false;
    this.stopScheduler();
    try {
      this.filterNode?.disconnect();
      this.busGain?.disconnect();
    } catch {
      /* ignore */
    }
    this.filterNode = null;
    this.busGain = null;
    this.ctx = null;
  }
}
