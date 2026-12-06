/**
 * Shared IndexedDB opener for Dys2D Core (`dys2d-core`).
 *
 * Distinct from `dys2d-terrain` (heightfield cache) and `dysnomia`
 * (`dysnomia-ai-core-ng`) so schemas never collide on shared localhost origins.
 * Whichever subsystem opens first runs `onupgradeneeded` and creates every store.
 */

export const CORE_DB_NAME = "dys2d-core";
export const CORE_DB_VERSION = 1;

/** Store name → keyPath (`undefined` = out-of-line keys, e.g. `"vault:player"`, `"vault:companion"`). */
export const CORE_DB_STORES = {
  journal: "id",
  keystore: undefined,
  runs: "id",
  sync: "id",
} as const;

export function openCoreDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(CORE_DB_NAME, CORE_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const [store, keyPath] of Object.entries(CORE_DB_STORES)) {
          if (!db.objectStoreNames.contains(store)) {
            db.createObjectStore(store, keyPath !== undefined ? { keyPath } : undefined);
          }
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}
