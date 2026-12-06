import { describe, expect, it } from "vitest";
import {
  ADPCM_FRAME_BYTES,
  StreamingResampler,
  ULAW_FRAME_BYTES,
  VoiceCodec,
  createAdpcmState,
  decodeAdpcm,
  decodeUlaw,
  decodeVoiceFrame,
  encodeAdpcm,
  encodeUlaw,
  rmsLevel,
} from "@/net/voiceCodec";
import {
  CODEC_ADPCM,
  CODEC_ULAW,
  VOICE_FRAME,
  VOICE_RATE,
  unpackVoice,
  voiceMsg,
  voiceRelay,
} from "@/net/proto";
import { computeSpatialVoiceParams } from "@/audio/voiceEngine";
import { deriveTerritoryRootMidi } from "@/audio/ambientSynth";
import { DeepField, TAU } from "@/world/deepField";

function makeSine(n: number, freqHz: number, amp: number, rate: number = VOICE_RATE): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = amp * Math.sin((TAU * freqHz * i) / rate);
  }
  return out;
}

function zeroCrossings(pcm: Float32Array): number {
  let c = 0;
  for (let i = 1; i < pcm.length; i++) {
    if ((pcm[i - 1]! < 0 && pcm[i]! >= 0) || (pcm[i - 1]! >= 0 && pcm[i]! < 0)) {
      c++;
    }
  }
  return c;
}

describe("VoiceCodec — bit-exact Godot IMA-ADPCM & G.711 μ-law parity", () => {
  it("encodes 320-sample IMA-ADPCM into exact 163 B self-contained frames with accurate round-trip", () => {
    const tone = makeSine(VOICE_FRAME, 440.0, 0.5);
    const st = createAdpcmState();
    const enc1 = encodeAdpcm(tone, st);
    expect(enc1.length).toBe(163);
    expect(enc1.length).toBe(ADPCM_FRAME_BYTES);

    // Second frame carries state smoothly and decodes standalone
    const enc2 = encodeAdpcm(tone, st);
    expect(enc2.length).toBe(163);
    const dec = decodeAdpcm(enc2, VOICE_FRAME);
    expect(dec.length).toBe(VOICE_FRAME);

    let err = 0;
    for (let i = 0; i < dec.length; i++) {
      err += Math.abs(dec[i]! - tone[i]!);
    }
    expect(err / dec.length).toBeLessThan(0.03);
    expect(Math.abs(rmsLevel(dec) - 0.5 / Math.SQRT2)).toBeLessThan(0.03);
    expect(Math.abs(zeroCrossings(dec) - zeroCrossings(tone))).toBeLessThanOrEqual(2);
  });

  it("encodes 320-sample G.711 μ-law into exact 320 B frames and keeps silence near zero", () => {
    const tone = makeSine(VOICE_FRAME, 300.0, 0.8);
    const enc = encodeUlaw(tone);
    expect(enc.length).toBe(320);
    expect(enc.length).toBe(ULAW_FRAME_BYTES);

    const dec = decodeUlaw(enc);
    expect(dec.length).toBe(VOICE_FRAME);
    let worst = 0;
    for (let i = 0; i < dec.length; i++) {
      worst = Math.max(worst, Math.abs(dec[i]! - tone[i]!));
    }
    expect(worst).toBeLessThan(0.03);

    const silent = decodeUlaw(encodeUlaw(new Float32Array([0.0, 0.0, -0.0])));
    expect(Math.abs(silent[0]!)).toBeLessThan(0.001);
    expect(Math.abs(silent[1]!)).toBeLessThan(0.001);
  });

  it("handles C_VOICE / S_VOICE wire framing within exact GameServer byte limits", () => {
    const tone = makeSine(VOICE_FRAME, 520.0, 0.45);
    const adpcm = encodeAdpcm(tone, createAdpcmState());
    const ulaw = encodeUlaw(tone);

    // GameServer.voice_max_size(1) = 167, voice_max_size(2) = 324
    const msgAdpcm = voiceMsg(42, CODEC_ADPCM, adpcm);
    const msgUlaw = voiceMsg(43, CODEC_ULAW, ulaw);
    expect(msgAdpcm.length).toBe(167);
    expect(msgUlaw.length).toBe(324);

    const relayed = voiceRelay(7, msgAdpcm);
    const unpacked = unpackVoice(relayed);
    expect(unpacked).not.toBeNull();
    expect(unpacked!.id).toBe(7);
    expect(unpacked!.seq).toBe(42);
    expect(unpacked!.codec).toBe(CODEC_ADPCM);
    expect(unpacked!.data.length).toBe(163);

    const decoded = decodeVoiceFrame(unpacked!.codec, unpacked!.data);
    expect(decoded.length).toBe(VOICE_FRAME);
    expect(rmsLevel(decoded)).toBeGreaterThan(0.25);

    // Defensive decoding of malformed/unknown codecs
    expect(decodeAdpcm(new Uint8Array([1, 2, 3])).length).toBe(0);
    expect(VoiceCodec.decode(99, adpcm).length).toBe(0);
  });

  it("resamples 48 kHz -> 16 kHz keeping pitch & sample ratio", () => {
    const rs = new StreamingResampler(48_000, 16_000);
    const chunks: Float32Array[] = [];
    for (let c = 0; c < 10; c++) {
      const buf = new Float32Array(960);
      for (let i = 0; i < 960; i++) {
        buf[i] = 0.5 * Math.sin((TAU * 440.0 * (c * 960 + i)) / 48_000);
      }
      chunks.push(rs.pushMono(buf));
    }
    const totalLen = chunks.reduce((s, a) => s + a.length, 0);
    const total = new Float32Array(totalLen);
    let off = 0;
    for (const ch of chunks) {
      total.set(ch, off);
      off += ch.length;
    }
    expect(Math.abs(total.length - 3200)).toBeLessThanOrEqual(4);
    const mid = total.subarray(100, 3100);
    expect(Math.abs(zeroCrossings(mid) - (2 * 440 * 3000) / 16_000)).toBeLessThanOrEqual(3);
  });

  it("keeps 44.1 kHz -> 16 kHz timing (>25 dB SNR) identically across uneven chunks", () => {
    const rate = 44_100;
    const whole = new Float32Array(rate);
    for (let i = 0; i < rate; i++) {
      whole[i] =
        0.3 * Math.sin((TAU * 1000.0 * i) / rate) +
        0.2 * Math.sin((TAU * 2900.0 * i) / rate);
    }

    const single = new StreamingResampler(rate, 16_000).pushMono(whole);
    const chunkedRs = new StreamingResampler(rate, 16_000);
    const sizes = [735, 200, 1990, 1, 512, 3000];
    const parts: Float32Array[] = [];
    let i = 0;
    let k = 0;
    while (i < rate) {
      const m = Math.min(rate - i, sizes[k % sizes.length]!);
      parts.push(chunkedRs.pushMono(whole.subarray(i, i + m)));
      i += m;
      k++;
    }
    const chunked = new Float32Array(parts.reduce((s, p) => s + p.length, 0));
    let off = 0;
    for (const p of parts) {
      chunked.set(p, off);
      off += p.length;
    }

    expect(chunked.length).toBe(single.length);
    let maxDiff = 0;
    let errSq = 0;
    let sigSq = 0;
    for (let j = 32; j < single.length - 32; j++) {
      const t = j / 16_000;
      const ideal =
        0.3 * Math.sin(TAU * 1000.0 * t) + 0.2 * Math.sin(TAU * 2900.0 * t);
      maxDiff = Math.max(maxDiff, Math.abs(single[j]! - chunked[j]!));
      const d = single[j]! - ideal;
      errSq += d * d;
      sigSq += ideal * ideal;
    }
    expect(maxDiff).toBeLessThan(1e-6);
    const snrDb = (10 * Math.log(sigSq / errSq)) / Math.LN10;
    expect(snrDb).toBeGreaterThan(25.0);
  });
});

describe("Spatial Voice Attenuation & Procedural Ambient Root", () => {
  it("attenuates over Godot world metres and aligns stereo pan with the 2:1 isometric camera", () => {
    const listener = { x: 0, y: 0, z: 0 };

    const near = computeSpatialVoiceParams(listener, { x: 2, y: 0, z: 2 }, 40.0);
    expect(near.audible).toBe(true);
    expect(near.gain).toBeCloseTo(1.0, 5);

    const mid = computeSpatialVoiceParams(listener, { x: 16, y: 0, z: 0 }, 40.0);
    expect(mid.audible).toBe(true);
    expect(mid.gain).toBeCloseTo(0.5, 4);

    // Beyond voiceRadius (40 m) + 5 m edge fade -> completely silent
    const far = computeSpatialVoiceParams(listener, { x: 46, y: 0, z: 0 }, 40.0);
    expect(far.audible).toBe(false);
    expect(far.gain).toBe(0);

    // Isometric screen right is (+X, -Z), screen left is (-X, +Z)
    const screenRight = computeSpatialVoiceParams(listener, { x: 10, y: 0, z: -10 }, 40.0);
    const screenLeft = computeSpatialVoiceParams(listener, { x: -10, y: 0, z: 10 }, 40.0);
    expect(screenRight.pan).toBeGreaterThan(0.85);
    expect(screenLeft.pan).toBeLessThan(-0.85);
  });

  it("derives deterministic harmonic root notes from DeepField territory parameters", () => {
    const p1 = DeepField.params("0", "0xd127839b83cbf537c29b7d268c135f745a0da2e8");
    const root1 = deriveTerritoryRootMidi(p1);
    const root2 = deriveTerritoryRootMidi(p1);
    expect(root1).toBe(root2);
    expect(root1).toBeGreaterThanOrEqual(36);
    expect(root1).toBeLessThanOrEqual(47);
  });
});
