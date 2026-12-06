/**
 * Module Web Worker for off-thread JuliaHeightfield v4 computation.
 * Transfers the resulting Float32Array and Uint8Array buffers zero-copy back
 * to the main thread so territory loads never block rendering or UI input.
 */

import type { DeepFieldParams } from "./deepField";
import { JuliaHeightfield } from "./heightfield";

export interface HeightfieldWorkerRequest {
  readonly id: number;
  readonly params: DeepFieldParams;
  readonly address: string;
  readonly samples: number;
}

export type HeightfieldWorkerResponse =
  | {
      readonly id: number;
      readonly type: "progress";
      readonly progress: number;
    }
  | {
      readonly id: number;
      readonly type: "done";
      readonly address: string;
      readonly n: number;
      readonly coreHeight: number;
      readonly computeMs: number;
      readonly heightsBuffer: ArrayBuffer;
      readonly insideBuffer: ArrayBuffer;
    }
  | {
      readonly id: number;
      readonly type: "error";
      readonly error: string;
    };

interface WorkerGlobalLike {
  onmessage: ((ev: MessageEvent<HeightfieldWorkerRequest>) => void) | null;
  postMessage(message: HeightfieldWorkerResponse, transfer?: Transferable[]): void;
}

const workerScope = self as unknown as WorkerGlobalLike;

workerScope.onmessage = (ev: MessageEvent<HeightfieldWorkerRequest>) => {
  const { id, params, address, samples } = ev.data;
  try {
    const t0 = performance.now();
    let lastReported = -1;
    const hf = JuliaHeightfield.compute(params, address, samples, (progress) => {
      if (progress - lastReported >= 0.04 || progress >= 1) {
        lastReported = progress;
        workerScope.postMessage({ id, type: "progress", progress });
      }
    });
    const computeMs = performance.now() - t0;
    const heightsBuffer = hf.heights.buffer as ArrayBuffer;
    const insideBuffer = hf.inside.buffer as ArrayBuffer;
    workerScope.postMessage(
      {
        id,
        type: "done",
        address: hf.address,
        n: hf.n,
        coreHeight: hf.coreHeight,
        computeMs,
        heightsBuffer,
        insideBuffer,
      },
      [heightsBuffer, insideBuffer],
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    workerScope.postMessage({ id, type: "error", error: message });
  }
};
