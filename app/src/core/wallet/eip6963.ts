/**
 * EIP-6963 multi-wallet discovery + legacy `window.ethereum` fallback (Mode A).
 * Deduplicates by `rdns` and provider object identity so the same wallet
 * extension never shows twice.
 */

export interface Eip6963ProviderInfo {
  readonly uuid: string;
  readonly name: string;
  readonly icon: string;
  readonly rdns: string;
}

export interface Eip1193Provider {
  request(args: { readonly method: string; readonly params?: unknown[] | object }): Promise<unknown>;
  on?(event: string, handler: (...args: unknown[]) => void): void;
  removeListener?(event: string, handler: (...args: unknown[]) => void): void;
}

export interface Eip6963AnnounceDetail {
  readonly info: Eip6963ProviderInfo;
  readonly provider: Eip1193Provider;
  readonly source: "eip6963" | "injected";
}

const announced = new Map<string, Eip6963AnnounceDetail>();
const listeners = new Set<(list: readonly Eip6963AnnounceDetail[]) => void>();
let listenerAttached = false;

function isWindowLike(w: unknown): w is Window {
  return (
    typeof w === "object" &&
    w !== null &&
    "dispatchEvent" in w &&
    "addEventListener" in w
  );
}

function notify(): void {
  const list = providerList();
  for (const fn of listeners) fn(list);
}

function registerLegacyInjected(): void {
  if (typeof globalThis === "undefined") return;
  const eth = (globalThis as { ethereum?: Eip1193Provider }).ethereum;
  if (!eth || typeof eth.request !== "function") return;
  for (const item of announced.values()) {
    if (item.provider === eth) return;
  }
  if (!announced.has("legacy:injected")) {
    announced.set("legacy:injected", {
      info: {
        uuid: "legacy-injected",
        name: "Browser Wallet",
        icon: "",
        rdns: "legacy.injected",
      },
      provider: eth,
      source: "injected",
    });
    notify();
  }
}

/** Idempotent EIP-6963 probe (re-dispatches `eip6963:requestProvider` on repeat calls). */
export function discoverProviders(): readonly Eip6963AnnounceDetail[] {
  if (!isWindowLike(globalThis)) return [];
  if (!listenerAttached) {
    listenerAttached = true;
    const handler = (e: Event) => {
      const detail = (
        e as CustomEvent<{ info?: Eip6963ProviderInfo; provider?: Eip1193Provider }>
      ).detail;
      if (!detail?.info?.rdns || !detail.provider || typeof detail.provider.request !== "function") {
        return;
      }
      const key = detail.info.rdns.toLowerCase();
      const legacy = announced.get("legacy:injected");
      if (legacy && legacy.provider === detail.provider) {
        announced.delete("legacy:injected");
      }
      if (!announced.has(key)) {
        announced.set(key, {
          info: detail.info,
          provider: detail.provider,
          source: "eip6963",
        });
        notify();
      }
    };
    globalThis.addEventListener("eip6963:announceProvider", handler as EventListener);
  }
  globalThis.dispatchEvent(new Event("eip6963:requestProvider"));
  registerLegacyInjected();
  return providerList();
}

export function providerList(): readonly Eip6963AnnounceDetail[] {
  return [...announced.values()];
}

export function subscribeProviders(
  fn: (list: readonly Eip6963AnnounceDetail[]) => void,
): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
