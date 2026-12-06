/**
 * Bit-exact port of `dysnomia-game/scripts/net/voice_codec.gd`.
 *
 * 16 kHz mono, 20 ms frames (320 samples):
 *  - Codec 1 (IMA-ADPCM): 4 bits/sample, exact 163 B per 320-sample frame
 *    `[predictor s16 LE][stepIndex u8][160 B packed nibbles]` (~65 kbit/s).
 *    Every frame is self-contained so a lost packet affects only itself.
 *  - Codec 2 (G.711 μ-law): 8 bits/sample, exact 320 B per 320-sample frame (~128 kbit/s).
 *  - StreamingResampler: box-filtered + linearly interpolated downsampler
 *    matching `VoiceCodec.Resampler` (chunk-invariant, >25 dB SNR at 3 kHz).
 */

import { CODEC_ADPCM, CODEC_ULAW, VOICE_FRAME, VOICE_RATE } from "./proto";

export const ADPCM_STEP_TABLE: readonly number[] = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73,
  80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494,
  544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499,
  2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487,
  12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
];

export const ADPCM_INDEX_TABLE: readonly number[] = [
  -1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8,
];

export const ADPCM_FRAME_BYTES = 3 + Math.floor((VOICE_FRAME + 1) / 2); // 163 bytes
export const ULAW_FRAME_BYTES = VOICE_FRAME; // 320 bytes

export interface AdpcmState {
  predictor: number;
  index: number;
}

export function createAdpcmState(): AdpcmState {
  return { predictor: 0, index: 0 };
}

function clampInt(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Matches GDScript `clampi(int(round(v * 32767.0)), -32768, 32767)` (round half away from zero). */
function toI16(v: number): number {
  if (!Number.isFinite(v)) return 0;
  const scaled = v * 32767.0;
  const rounded = scaled >= 0 ? Math.floor(scaled + 0.5) : Math.ceil(scaled - 0.5);
  return clampInt(rounded, -32768, 32767);
}

/**
 * Encodes mono PCM floats in `[-1, 1]` to a self-contained IMA-ADPCM frame.
 * Mutates `state` (`{ predictor, index }`) so consecutive frames start smoothly.
 */
export function encodeAdpcm(
  pcm: Float32Array | readonly number[],
  state: AdpcmState = createAdpcmState(),
): Uint8Array {
  let pred = clampInt(Math.trunc(state.predictor), -32768, 32767);
  let index = clampInt(Math.trunc(state.index), 0, 88);
  const n = pcm.length;
  const out = new Uint8Array(3 + Math.floor((n + 1) / 2));
  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
  dv.setInt16(0, pred, true);
  out[2] = index & 0xff;

  for (let i = 0; i < n; i++) {
    const sample = toI16(pcm[i]!);
    let step = ADPCM_STEP_TABLE[index]!;
    let diff = sample - pred;
    let code = 0;
    if (diff < 0) {
      code = 8;
      diff = -diff;
    }
    let vp = step >> 3;
    if (diff >= step) {
      code |= 4;
      diff -= step;
      vp += step;
    }
    step >>= 1;
    if (diff >= step) {
      code |= 2;
      diff -= step;
      vp += step;
    }
    step >>= 1;
    if (diff >= step) {
      code |= 1;
      vp += step;
    }
    pred = clampInt((code & 8) !== 0 ? pred - vp : pred + vp, -32768, 32767);
    index = clampInt(index + ADPCM_INDEX_TABLE[code]!, 0, 88);
    const byteIdx = 3 + (i >> 1);
    if ((i & 1) !== 0) {
      out[byteIdx] = (out[byteIdx]! | (code << 4)) & 0xff;
    } else {
      out[byteIdx] = (out[byteIdx]! | code) & 0xff;
    }
  }

  state.predictor = pred;
  state.index = index;
  return out;
}

/** Decodes an IMA-ADPCM frame (`[predictor s16 LE][stepIndex u8][nibbles]`) to mono floats. */
export function decodeAdpcm(data: Uint8Array, samples: number = -1): Float32Array {
  if (data.length < 4) {
    return new Float32Array(0);
  }
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let pred = dv.getInt16(0, true);
  let index = clampInt(data[2]!, 0, 88);
  const maxSamples = (data.length - 3) * 2;
  const n = samples < 0 ? maxSamples : Math.min(samples, maxSamples);
  const out = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const byte = data[3 + (i >> 1)]!;
    const code = (i & 1) !== 0 ? (byte >> 4) & 15 : byte & 15;
    const step = ADPCM_STEP_TABLE[index]!;
    let vp = step >> 3;
    if ((code & 4) !== 0) vp += step;
    if ((code & 2) !== 0) vp += step >> 1;
    if ((code & 1) !== 0) vp += step >> 2;
    pred = clampInt((code & 8) !== 0 ? pred - vp : pred + vp, -32768, 32767);
    index = clampInt(index + ADPCM_INDEX_TABLE[code]!, 0, 88);
    out[i] = pred / 32768.0;
  }

  return out;
}

/** G.711 μ-law encoder matching `VoiceCodec.encode_ulaw`. */
export function encodeUlaw(pcm: Float32Array | readonly number[]): Uint8Array {
  const n = pcm.length;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    let s = toI16(pcm[i]!);
    let sign = 0;
    if (s < 0) {
      sign = 0x80;
      s = -s;
    }
    s = Math.min(s, 32635) + 0x84;
    let exp = 7;
    let mask = 0x4000;
    while (exp > 0 && (s & mask) === 0) {
      exp -= 1;
      mask >>= 1;
    }
    const mant = (s >> (exp + 3)) & 0x0f;
    out[i] = ~(sign | (exp << 4) | mant) & 0xff;
  }
  return out;
}

/** G.711 μ-law decoder matching `VoiceCodec.decode_ulaw`. */
export function decodeUlaw(data: Uint8Array): Float32Array {
  const n = data.length;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const u = ~data[i]! & 0xff;
    const sign = u & 0x80;
    const exp = (u >> 4) & 7;
    const mant = u & 0x0f;
    const s = (((mant << 3) + 0x84) << exp) - 0x84;
    out[i] = (sign !== 0 ? -s : s) / 32768.0;
  }
  return out;
}

/** Dispatches by `NetProto` wire codec ID (`CODEC_ADPCM = 1`, `CODEC_ULAW = 2`). */
export function decodeVoiceFrame(codec: number, data: Uint8Array): Float32Array {
  if (codec === CODEC_ADPCM) {
    return decodeAdpcm(data, VOICE_FRAME);
  }
  if (codec === CODEC_ULAW) {
    return decodeUlaw(data);
  }
  return new Float32Array(0);
}

/** RMS amplitude in `[0, 1]` used for the speaking meter and noise gate. */
export function rmsLevel(pcm: Float32Array | readonly number[]): number {
  if (pcm.length === 0) return 0;
  let acc = 0;
  for (let i = 0; i < pcm.length; i++) {
    const v = pcm[i]!;
    acc += v * v;
  }
  return Math.sqrt(acc / pcm.length);
}

/**
 * Streaming box-filtered + linearly interpolated resampler matching
 * `VoiceCodec.Resampler` (`srcRate` → `dstRate`, default 16 kHz).
 * Chunk-invariant: pushing arbitrarily split chunks produces identical output
 * to pushing the whole buffer at once.
 */
export class StreamingResampler {
  readonly ratio: number;
  private pos = 0.0;
  private pending = new Float32Array(0);

  constructor(srcRate: number, dstRate: number = VOICE_RATE) {
    this.ratio = srcRate / dstRate;
  }

  reset(): void {
    this.pos = 0.0;
    this.pending = new Float32Array(0);
  }

  pushMono(samples: Float32Array | readonly number[]): Float32Array {
    const base = this.pending.length;
    const nextPending = new Float32Array(base + samples.length);
    nextPending.set(this.pending, 0);
    if (samples instanceof Float32Array) {
      nextPending.set(samples, base);
    } else {
      for (let i = 0; i < samples.length; i++) {
        nextPending[base + i] = samples[i]!;
      }
    }
    this.pending = nextPending;
    return this.drain();
  }

  pushStereo(
    left: Float32Array | readonly number[],
    right: Float32Array | readonly number[],
  ): Float32Array {
    const len = Math.min(left.length, right.length);
    const mono = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      mono[i] = (left[i]! + right[i]!) * 0.5;
    }
    return this.pushMono(mono);
  }

  private drain(): Float32Array {
    const half = Math.trunc(this.ratio * 0.5);
    const size = this.pending.length;
    const out: number[] = [];

    while (this.pos + 1.0 + half < size) {
      const i = Math.trunc(this.pos);
      const fr = this.pos - i;
      const a = this.box(i, half);
      const b = this.box(i + 1, half);
      out.push(a + (b - a) * fr);
      this.pos += this.ratio;
    }

    const drop = Math.trunc(this.pos) - half - 1;
    if (drop > 0) {
      this.pending = this.pending.slice(drop);
      this.pos -= drop;
    }

    return Float32Array.from(out);
  }

  private box(i: number, half: number): number {
    if (half < 1) {
      return this.pending[i]!;
    }
    let acc = 0.0;
    const lo = Math.max(0, i - half);
    const hi = i + half;
    for (let k = lo; k <= hi; k++) {
      acc += this.pending[k]!;
    }
    return acc / (hi + 1 - lo);
  }
}

export const VoiceCodec = {
  STEP: ADPCM_STEP_TABLE,
  INDEX: ADPCM_INDEX_TABLE,
  ADPCM_FRAME_BYTES,
  ULAW_FRAME_BYTES,
  createAdpcmState,
  encodeAdpcm,
  decodeAdpcm,
  encodeUlaw,
  decodeUlaw,
  decode: decodeVoiceFrame,
  level: rmsLevel,
  Resampler: StreamingResampler,
} as const;
