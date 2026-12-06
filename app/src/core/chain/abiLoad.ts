import type { Abi } from "viem";

/**
 * Lazy canonical-ABI loader over `src/core/abi/*.json` (compiled by solc,
 * never hand-transcribed). Works identically in Vite production bundles
 * (code-split per ABI JSON) and in Vitest unit tests.
 */

const ABI_FILES = import.meta.glob("../abi/*.json") as Record<
  string,
  () => Promise<{ default: Abi }>
>;

const cache = new Map<string, Promise<Abi>>();

export function hasAbi(abiFile: string): boolean {
  return Object.prototype.hasOwnProperty.call(ABI_FILES, `../abi/${abiFile}`);
}

export function loadAbi(abiFile: string): Promise<Abi> {
  const hit = cache.get(abiFile);
  if (hit) return hit;
  const loader = ABI_FILES[`../abi/${abiFile}`];
  if (!loader) {
    return Promise.reject(new Error(`ABI not found: ${abiFile}`));
  }
  const promise = loader().then((m) => m.default);
  cache.set(abiFile, promise);
  return promise;
}
