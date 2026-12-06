/**
 * Async territory heightfield loader: in-memory LRU → IndexedDB cache
 * (`v4_<addr>_<samples>`) → off-thread Vite Web Worker (with graceful inline
 * fallback in non-browser/test environments).
 */

import { DeepField, type DeepFieldParams, type TerritoryLike } from "./deepField";
import {
  HEIGHTFIELD_VERSION,
  JuliaHeightfield,
  SAMPLES,
  heightfieldCacheKey,
  type ProgressCallback,
} from "./heightfield";
import type {
  HeightfieldWorkerRequest,
  HeightfieldWorkerResponse,
} from "./heightfieldWorker";

const IDB_NAME = "dys2d-terrain";
const IDB_VERSION = 1;
const IDB_STORE = "heightfields";
const MEMORY_CACHE_MAX = 6;

interface CachedRecord {
  readonly key: string;
  readonly version: number;
  readonly address: string;
  readonly n: number;
  readonly coreHeight: number;
  readonly heightsBuffer: ArrayBuffer;
  readonly insideBuffer: ArrayBuffer;
  readonly savedAt: number;
}

export interface HeightfieldLoadOptions {
  readonly samples?: number;
  readonly skipCache?: boolean;
  readonly onProgress?: ProgressCallback;
}

export interface HeightfieldLoadResult {
  readonly heightfield: JuliaHeightfield;
  readonly cacheKey: string;
  readonly fromCache: "memory" | "idb" | "computed";
  readonly elapsedMs: number;
}

const memoryCache = new Map<string, JuliaHeightfield>();
const inflightLoads = new Map<string, Promise<HeightfieldLoadResult>>();

function rememberInMemory(key: string, hf: JuliaHeightfield): void {
  if (memoryCache.has(key)) {
    memoryCache.delete(key);
  }
  memoryCache.set(key, hf);
  while (memoryCache.size > MEMORY_CACHE_MAX) {
    const oldest = memoryCache.keys().next().value;
    if (oldest !== undefined) {
      memoryCache.delete(oldest);
    }
  }
}

// --- IndexedDB helpers -------------------------------------------------------

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") {
    return Promise.resolve(null);
  }
  if (dbPromise !== null) {
    return dbPromise;
  }
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: "key" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

export async function readCachedHeightfield(
  key: string,
  expectedSamples: number,
  params: DeepFieldParams,
): Promise<JuliaHeightfield | null> {
  const db = await openCacheDb();
  if (!db) return null;
  return new Promise<JuliaHeightfield | null>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => {
        const rec = req.result as CachedRecord | undefined;
        if (
          !rec ||
          rec.version !== HEIGHTFIELD_VERSION ||
          rec.n !== expectedSamples ||
          rec.heightsBuffer.byteLength !== expectedSamples * expectedSamples * 4 ||
          rec.insideBuffer.byteLength !== expectedSamples * expectedSamples
        ) {
          resolve(null);
          return;
        }
        resolve(
          new JuliaHeightfield({
            n: rec.n,
            heights: new Float32Array(rec.heightsBuffer),
            inside: new Uint8Array(rec.insideBuffer),
            coreHeight: rec.coreHeight,
            params,
            address: rec.address,
          }),
        );
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function writeCachedHeightfield(key: string, hf: JuliaHeightfield): Promise<boolean> {
  const db = await openCacheDb();
  if (!db) return false;
  return new Promise<boolean>((resolve) => {
    try {
      const heightsCopy = new Float32Array(hf.heights).buffer;
      const insideCopy = new Uint8Array(hf.inside).buffer;
      const record: CachedRecord = {
        key,
        version: HEIGHTFIELD_VERSION,
        address: hf.address,
        n: hf.n,
        coreHeight: hf.coreHeight,
        heightsBuffer: heightsCopy,
        insideBuffer: insideCopy,
        savedAt: Date.now(),
      };
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put(record);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export async function clearHeightfieldCache(): Promise<void> {
  memoryCache.clear();
  const db = await openCacheDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

// --- Web Worker pool (single reusable module worker) -------------------------

interface PendingJob {
  readonly params: DeepFieldParams;
  readonly onProgress?: ProgressCallback;
  readonly resolve: (hf: JuliaHeightfield) => void;
  readonly reject: (err: Error) => void;
}

let sharedWorker: Worker | null = null;
let nextJobId = 1;
const pendingJobs = new Map<number, PendingJob>();

function getWorker(): Worker | null {
  if (typeof Worker === "undefined") {
    return null;
  }
  if (sharedWorker !== null) {
    return sharedWorker;
  }
  try {
    const worker = new Worker(new URL("./heightfieldWorker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = (ev: MessageEvent<HeightfieldWorkerResponse>) => {
      const msg = ev.data;
      const job = pendingJobs.get(msg.id);
      if (!job) return;
      if (msg.type === "progress") {
        job.onProgress?.(msg.progress);
        return;
      }
      pendingJobs.delete(msg.id);
      if (msg.type === "error") {
        job.reject(new Error(msg.error));
        return;
      }
      const hf = new JuliaHeightfield({
        n: msg.n,
        heights: new Float32Array(msg.heightsBuffer),
        inside: new Uint8Array(msg.insideBuffer),
        coreHeight: msg.coreHeight,
        params: job.params,
        address: msg.address,
      });
      job.resolve(hf);
    };
    worker.onerror = (ev: ErrorEvent) => {
      const err = new Error(ev.message || "Heightfield worker error");
      for (const [, job] of pendingJobs) {
        job.reject(err);
      }
      pendingJobs.clear();
      sharedWorker = null;
    };
    sharedWorker = worker;
    return worker;
  } catch {
    return null;
  }
}

export function disposeHeightfieldWorker(): void {
  if (sharedWorker) {
    sharedWorker.terminate();
    sharedWorker = null;
  }
  for (const [, job] of pendingJobs) {
    job.reject(new Error("Heightfield worker disposed"));
  }
  pendingJobs.clear();
}

export function computeHeightfieldAsync(
  params: DeepFieldParams,
  address: string,
  samples: number = SAMPLES,
  onProgress?: ProgressCallback,
): Promise<JuliaHeightfield> {
  const worker = getWorker();
  if (!worker) {
    const hf = JuliaHeightfield.compute(params, address, samples, onProgress);
    return Promise.resolve(hf);
  }
  const id = nextJobId++;
  return new Promise<JuliaHeightfield>((resolve, reject) => {
    const job: PendingJob = onProgress
      ? { params, onProgress, resolve, reject }
      : { params, resolve, reject };
    pendingJobs.set(id, job);
    const req: HeightfieldWorkerRequest = { id, params, address, samples };
    worker.postMessage(req);
  });
}

/**
 * Loads a territory heightfield via memory LRU → IndexedDB (`v4_<addr>_<n>`) →
 * off-thread Web Worker, deduplicating concurrent requests for the same key.
 */
export async function loadTerritoryHeightfield(
  territory: TerritoryLike,
  options: HeightfieldLoadOptions = {},
): Promise<HeightfieldLoadResult> {
  const samples = options.samples ?? SAMPLES;
  const skipCache = options.skipCache ?? false;
  const cacheKey = heightfieldCacheKey(territory.address, samples);
  const t0 = performance.now();

  if (!skipCache) {
    const inMem = memoryCache.get(cacheKey);
    if (inMem) {
      options.onProgress?.(1.0);
      return {
        heightfield: inMem,
        cacheKey,
        fromCache: "memory",
        elapsedMs: performance.now() - t0,
      };
    }

    const existing = inflightLoads.get(cacheKey);
    if (existing) {
      return existing;
    }
  }

  const run = (async (): Promise<HeightfieldLoadResult> => {
    const params = DeepField.forTerritory(territory);

    if (!skipCache) {
      const fromIdb = await readCachedHeightfield(cacheKey, samples, params);
      if (fromIdb) {
        rememberInMemory(cacheKey, fromIdb);
        options.onProgress?.(1.0);
        return {
          heightfield: fromIdb,
          cacheKey,
          fromCache: "idb",
          elapsedMs: performance.now() - t0,
        };
      }
    }

    const computed = await computeHeightfieldAsync(
      params,
      territory.address,
      samples,
      options.onProgress,
    );
    rememberInMemory(cacheKey, computed);
    if (!skipCache) {
      void writeCachedHeightfield(cacheKey, computed);
    }
    return {
      heightfield: computed,
      cacheKey,
      fromCache: "computed",
      elapsedMs: performance.now() - t0,
    };
  })();

  if (!skipCache) {
    inflightLoads.set(cacheKey, run);
    try {
      return await run;
    } finally {
      inflightLoads.delete(cacheKey);
    }
  }
  return run;
}
