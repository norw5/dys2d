import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createWalletClient, custom, http, stringToHex, type WalletClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { DEV_ENV } from "virtual:dys-dev-env";
import { pulsechain } from "../chain/client";
import { scopedJournal, type Journal } from "../chain/journal";
import type { GateSigner, WalletMode } from "../chain/txGate";
import {
  discoverProviders,
  providerList,
  subscribeProviders,
  type Eip1193Provider,
  type Eip6963AnnounceDetail,
  type Eip6963ProviderInfo,
} from "./eip6963";
import {
  PRIV_KEY_RE,
  decryptKey,
  encryptKey,
  generateLocalWalletKey,
  idbVault,
  type KeyVaultRecord,
  type VaultSlot,
} from "./keyStore";

/**
 * Full 3-Mode Dual-Wallet Provider (AGENTS.md §3.14 & §3.15):
 *  - Mode A: EIP-6963 / injected browser wallet (every send prompts wallet).
 *  - Mode B: Local key in memory or AES-GCM-256 encrypted in IndexedDB (`vault:player`
 *            or `vault:companion`), per-action UI approval, 10 min inactivity auto-lock.
 *  - Mode C: YOLO — unlocked local key with per-action approval OFF for standard
 *            perimeter sends (policy caps & extra-acks remain bound!). Also supports
 *            dev-only `virtual:dys-dev-env` (`DYS_DEV_PRIVKEY` / `DYS_COMPANION_PRIVKEY`)
 *            which compiles to `{}` in production `dist/`.
 *
 * Exposes unified `signMessage` (`personal_sign`) across Mode A, Mode B, and Mode C
 * so local encrypted vaults and dev keys can sign into `wss://game.enterdysnomia.com`
 * (`C_AUTH`) identically to browser wallets!
 */

const AUTO_LOCK_MS = 10 * 60 * 1000;

function modeStorageKey(slot: VaultSlot): string {
  return `dys2d.wallet.${slot}.mode`;
}

function readStoredMode(slot: VaultSlot): WalletMode {
  if (slot === "companion") return "B"; // Companion always uses local vault (Mode B/C)
  try {
    if (typeof window === "undefined") return "A";
    const v = window.localStorage.getItem(modeStorageKey(slot));
    return v === "B" ? "B" : "A";
  } catch {
    return "A";
  }
}

function readDevKeyForSlot(slot: VaultSlot): `0x${string}` | null {
  if (!import.meta.env.DEV) return null;
  const envKey = slot === "companion" ? "DYS_COMPANION_PRIVKEY" : "DYS_DEV_PRIVKEY";
  const raw = DEV_ENV[envKey]?.trim() ?? "";
  return PRIV_KEY_RE.test(raw) ? (raw as `0x${string}`) : null;
}

export interface WalletState {
  readonly slot: VaultSlot;
  readonly mode: WalletMode;
  readonly providers: readonly Eip6963AnnounceDetail[];
  readonly connected: Eip6963ProviderInfo | null;
  readonly accountA: `0x${string}` | null;
  readonly chainIdA: number | null;
  readonly walletError: string | null;
  readonly hasVault: boolean;
  readonly vaultAddress: `0x${string}` | null;
  readonly unlocked: boolean;
  readonly accountB: `0x${string}` | null;
  readonly memoryOnly: boolean;
  readonly yolo: boolean;
  readonly hasDevKey: boolean;
  readonly devKeyLoaded: boolean;
}

export interface WalletApi extends WalletState {
  /** Active checksummed address for the current wallet mode (or null). */
  readonly account: `0x${string}` | null;
  /** Human-readable provider/mode badge (e.g. "Rabby", "Vault · Mode B", "YOLO · Mode C"). */
  readonly providerLabel: string;
  refreshProviders(): void;
  connectProvider(detail: Eip6963AnnounceDetail): Promise<void>;
  disconnectA(): void;
  generateKey(): { readonly privateKey: `0x${string}`; readonly address: `0x${string}` };
  importKey(privateKeyHex: string, passphrase: string | null): Promise<`0x${string}`>;
  unlockVault(passphrase: string): Promise<`0x${string}`>;
  lock(): void;
  exportVaultJson(): Promise<string | null>;
  deleteVault(): Promise<void>;
  loadDevKey(enterYoloDirectly?: boolean): `0x${string}` | null;
  enterYolo(confirmText: string): boolean;
  exitYolo(): void;
  setMode(mode: WalletMode): void;
  /** Unified EIP-191 personal_sign across Mode A, Mode B, and Mode C (for `C_AUTH`). */
  signMessage(message: string): Promise<string | null>;
  /** Builds a GateSigner for `txGate` (never exposed for direct unsigned sends). */
  buildSigner(): GateSigner | null;
}

export interface DualWalletContextValue {
  readonly player: WalletApi;
  readonly companion: WalletApi;
}

function useWalletController(slot: VaultSlot, rpcUrl: string, rawJournal: Journal): WalletApi {
  const journal = useMemo(() => scopedJournal(rawJournal, slot), [rawJournal, slot]);
  const devKeyHex = useMemo(() => readDevKeyForSlot(slot), [slot]);

  const [mode, setModeState] = useState<WalletMode>(() => readStoredMode(slot));
  const [providers, setProviders] = useState<readonly Eip6963AnnounceDetail[]>(() =>
    slot === "player" ? providerList() : [],
  );
  const [connected, setConnected] = useState<Eip6963ProviderInfo | null>(null);
  const [accountA, setAccountA] = useState<`0x${string}` | null>(null);
  const [chainIdA, setChainIdA] = useState<number | null>(null);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [hasVault, setHasVault] = useState(false);
  const [vaultAddress, setVaultAddress] = useState<`0x${string}` | null>(null);
  const [unlocked, setUnlocked] = useState(false);
  const [accountB, setAccountB] = useState<`0x${string}` | null>(null);
  const [memoryOnly, setMemoryOnly] = useState(false);
  const [yolo, setYolo] = useState(false);
  const [devKeyLoaded, setDevKeyLoaded] = useState(false);

  const providerRef = useRef<Eip1193Provider | null>(null);
  const accountRef = useRef<ReturnType<typeof privateKeyToAccount> | null>(null);
  const vault = useMemo(() => idbVault(slot), [slot]);
  const rpcRef = useRef(rpcUrl);
  rpcRef.current = rpcUrl;

  useEffect(() => {
    if (slot !== "player") return;
    const off = subscribeProviders(setProviders);
    setProviders(discoverProviders());
    return off;
  }, [slot]);

  useEffect(() => {
    let alive = true;
    void vault.get().then((r: KeyVaultRecord | null) => {
      if (!alive) return;
      setHasVault(r !== null);
      setVaultAddress(r?.address ?? null);
    });
    return () => {
      alive = false;
    };
  }, [vault]);

  const lock = useCallback(() => {
    accountRef.current = null;
    setUnlocked(false);
    setAccountB(null);
    setYolo(false);
    setMemoryOnly(false);
    setDevKeyLoaded(false);
    setModeState((cur) => (cur === "C" ? "B" : cur));
    journal.emit("wallet.account", `[${slot}] local key locked (cleared from memory)`);
  }, [journal, slot]);

  // Inactivity auto-lock for player local key (Modes B/C)
  const lastActivity = useRef(Date.now());
  useEffect(() => {
    if (!unlocked || slot !== "player") return;
    const bump = () => {
      lastActivity.current = Date.now();
    };
    const evs: (keyof WindowEventMap)[] = ["pointerdown", "keydown", "focus"];
    for (const e of evs) window.addEventListener(e, bump);
    const t = window.setInterval(() => {
      if (Date.now() - lastActivity.current > AUTO_LOCK_MS) lock();
    }, 20_000);
    lastActivity.current = Date.now();
    return () => {
      for (const e of evs) window.removeEventListener(e, bump);
      window.clearInterval(t);
    };
  }, [unlocked, lock, slot]);

  // Distinct visual indicator on <body> while player is in Mode C (YOLO)
  useEffect(() => {
    if (slot !== "player") return;
    document.body.classList.toggle("yolo", yolo);
    return () => document.body.classList.remove("yolo");
  }, [yolo, slot]);

  const refreshProviders = useCallback(() => {
    if (slot !== "player") return;
    setProviders(discoverProviders());
  }, [slot]);

  const setMode = useCallback(
    (m: WalletMode) => {
      if (m === "C") return; // Mode C is entered via enterYolo / loadDevKey(true), never directly
      if (slot === "companion" && m === "A") return;
      setModeState(m);
      setYolo(false);
      setWalletError(null);
      try {
        window.localStorage.setItem(modeStorageKey(slot), m);
      } catch {
        /* storage unavailable */
      }
      journal.emit("wallet.mode", `[${slot}] wallet mode set to ${m}`);
    },
    [journal, slot],
  );

  const connectProvider = useCallback(
    async (detail: Eip6963AnnounceDetail) => {
      if (slot !== "player") return;
      setWalletError(null);
      const provider = detail.provider;
      try {
        const accounts = (await provider.request({ method: "eth_requestAccounts" })) as string[];
        if (!Array.isArray(accounts) || accounts.length === 0 || !accounts[0]) {
          throw new Error("no accounts returned by browser wallet");
        }
        const chainHex = (await provider.request({ method: "eth_chainId" })) as string;
        let chain = Number.parseInt(chainHex, 16);
        if (chain !== pulsechain.id) {
          try {
            await provider.request({
              method: "wallet_switchEthereumChain",
              params: [{ chainId: `0x${pulsechain.id.toString(16)}` }],
            });
            const again = (await provider.request({ method: "eth_chainId" })) as string;
            chain = Number.parseInt(again, 16);
          } catch {
            /* try adding PulseChain 369 if unknown to wallet */
            try {
              await provider.request({
                method: "wallet_addEthereumChain",
                params: [
                  {
                    chainId: `0x${pulsechain.id.toString(16)}`,
                    chainName: "PulseChain",
                    nativeCurrency: { name: "Pulse", symbol: "PLS", decimals: 18 },
                    rpcUrls: ["https://rpc.pulsechain.com"],
                    blockExplorerUrls: ["https://ipfs.scan.pulsechain.com"],
                  },
                ],
              });
              const again = (await provider.request({ method: "eth_chainId" })) as string;
              chain = Number.parseInt(again, 16);
            } catch {
              /* user declined switch/add */
            }
          }
        }
        providerRef.current = provider;
        setConnected(detail.info);
        setAccountA(accounts[0] as `0x${string}`);
        setChainIdA(chain);
        setModeState("A");
        setYolo(false);
        try {
          window.localStorage.setItem(modeStorageKey(slot), "A");
        } catch {
          /* ignore */
        }
        if (chain !== pulsechain.id) {
          setWalletError(
            `Wallet is on chain ${chain} — switch to PulseChain (369) before sending on-chain transactions.`,
          );
        }
        journal.emit("wallet.account", `[${slot}] connected ${detail.info.name} · ${accounts[0]}`);

        provider.on?.("accountsChanged", (nextAccounts: unknown) => {
          const list = Array.isArray(nextAccounts) ? nextAccounts : [];
          const a = typeof list[0] === "string" ? (list[0] as `0x${string}`) : null;
          setAccountA(a);
          if (!a) {
            setConnected(null);
            providerRef.current = null;
          }
        });
        provider.on?.("chainChanged", (hex: unknown) => {
          if (typeof hex === "string") {
            const parsed = Number.parseInt(hex, 16);
            setChainIdA(parsed);
            if (parsed === pulsechain.id) {
              setWalletError(null);
            } else {
              setWalletError(
                `Wallet switched to chain ${parsed} — switch back to PulseChain (369) to send.`,
              );
            }
          }
        });
      } catch (e) {
        setWalletError(e instanceof Error ? e.message : String(e));
      }
    },
    [journal, slot],
  );

  const disconnectA = useCallback(() => {
    providerRef.current = null;
    setConnected(null);
    setAccountA(null);
    setChainIdA(null);
    setWalletError(null);
    journal.emit("wallet.account", `[${slot}] browser wallet disconnected`);
  }, [journal, slot]);

  const generateKey = useCallback(() => generateLocalWalletKey(), []);

  const importKey = useCallback(
    async (privateKeyHex: string, passphrase: string | null): Promise<`0x${string}`> => {
      setWalletError(null);
      const hex = privateKeyHex.trim();
      if (!PRIV_KEY_RE.test(hex)) {
        throw new Error("not a valid private key (expected 0x + 64 hex chars)");
      }
      const account = privateKeyToAccount(hex as `0x${string}`);
      if (passphrase !== null) {
        const record = await encryptKey(hex, passphrase, { slot, address: account.address });
        await vault.set(record);
        setHasVault(true);
        setVaultAddress(account.address);
      }
      accountRef.current = account;
      setUnlocked(true);
      setAccountB(account.address);
      setMemoryOnly(passphrase === null);
      setDevKeyLoaded(false);
      setModeState("B");
      setYolo(false);
      try {
        window.localStorage.setItem(modeStorageKey(slot), "B");
      } catch {
        /* ignore */
      }
      journal.emit(
        "wallet.account",
        `[${slot}] key ${passphrase === null ? "loaded in session memory" : `encrypted to ${vault.key}`} · ${account.address}`,
      );
      return account.address;
    },
    [vault, journal, slot],
  );

  const unlockVault = useCallback(
    async (passphrase: string): Promise<`0x${string}`> => {
      setWalletError(null);
      const record = await vault.get();
      if (!record) throw new Error("no encrypted vault stored");
      const hex = await decryptKey(record, passphrase);
      const account = privateKeyToAccount(hex);
      accountRef.current = account;
      setUnlocked(true);
      setAccountB(account.address);
      setMemoryOnly(false);
      setDevKeyLoaded(false);
      setModeState("B");
      setYolo(false);
      try {
        window.localStorage.setItem(modeStorageKey(slot), "B");
      } catch {
        /* ignore */
      }
      journal.emit("wallet.account", `[${slot}] vault unlocked (${vault.key}) · ${account.address}`);
      return account.address;
    },
    [vault, journal, slot],
  );

  const exportVaultJson = useCallback(async (): Promise<string | null> => {
    const rec = await vault.get();
    return rec ? JSON.stringify(rec, null, 2) : null;
  }, [vault]);

  const deleteVault = useCallback(async () => {
    await vault.delete();
    setHasVault(false);
    setVaultAddress(null);
    lock();
    journal.emit("wallet.account", `[${slot}] encrypted vault wiped (${vault.key})`);
  }, [vault, lock, journal, slot]);

  const loadDevKey = useCallback(
    (enterYoloDirectly = false): `0x${string}` | null => {
      if (!import.meta.env.DEV || !devKeyHex) return null;
      setWalletError(null);
      const account = privateKeyToAccount(devKeyHex);
      accountRef.current = account;
      setUnlocked(true);
      setAccountB(account.address);
      setMemoryOnly(true);
      setDevKeyLoaded(true);
      if (enterYoloDirectly) {
        setYolo(true);
        setModeState("C");
        journal.emit(
          "wallet.mode",
          `[${slot}] dev key loaded from .env into Mode C (YOLO) · ${account.address}`,
        );
      } else {
        setYolo(false);
        setModeState("B");
        journal.emit(
          "wallet.account",
          `[${slot}] dev key loaded from .env in memory (Mode B) · ${account.address}`,
        );
      }
      return account.address;
    },
    [devKeyHex, journal, slot],
  );

  const enterYolo = useCallback(
    (confirmText: string): boolean => {
      if (!unlocked) return false;
      if (confirmText.trim() !== "DANGERS") return false;
      setYolo(true);
      setModeState("C");
      journal.emit(
        "wallet.mode",
        `[${slot}] YOLO mode (C) entered — per-action approval OFF, policy caps remain bound`,
      );
      return true;
    },
    [unlocked, journal, slot],
  );

  const exitYolo = useCallback(() => {
    setYolo(false);
    setModeState("B");
    journal.emit("wallet.mode", `[${slot}] YOLO exited — back to Mode B`);
  }, [journal, slot]);

  const signMessage = useCallback(
    async (message: string): Promise<string | null> => {
      if (message.trim() === "") return null;
      if (mode === "A") {
        const provider = providerRef.current;
        if (!provider || !accountA) return null;
        try {
          const res = await provider.request({
            method: "personal_sign",
            params: [stringToHex(message), accountA],
          });
          const sig = typeof res === "string" ? res.trim() : "";
          return /^0x[0-9a-fA-F]{128,132}$/.test(sig) ? sig : null;
        } catch {
          return null;
        }
      }
      const account = accountRef.current;
      if (!account) return null;
      try {
        const sig = await account.signMessage({ message });
        return /^0x[0-9a-fA-F]{128,132}$/.test(sig) ? sig : null;
      } catch {
        return null;
      }
    },
    [mode, accountA],
  );

  const buildSigner = useCallback((): GateSigner | null => {
    if (mode === "A") {
      const provider = providerRef.current;
      if (!provider || !accountA || chainIdA !== pulsechain.id) return null;
      const client: WalletClient = createWalletClient({
        account: accountA,
        chain: pulsechain,
        transport: custom(provider),
      });
      return {
        mode: "A",
        account: accountA,
        sendTransaction: async (args) =>
          client.sendTransaction({
            to: args.to,
            data: args.data,
            ...(args.value !== undefined ? { value: args.value } : {}),
            ...(args.gas !== undefined ? { gas: args.gas } : {}),
            account: accountA,
            chain: pulsechain,
          }),
      };
    }
    const account = accountRef.current;
    if (!account) return null;
    const client = createWalletClient({
      account,
      chain: pulsechain,
      transport: http(rpcRef.current),
    });
    return {
      mode,
      account: account.address,
      sendTransaction: async (args) =>
        client.sendTransaction({
          to: args.to,
          data: args.data,
          ...(args.value !== undefined ? { value: args.value } : {}),
          ...(args.gas !== undefined ? { gas: args.gas } : {}),
          account,
          chain: pulsechain,
        }),
    };
  }, [mode, accountA, chainIdA]);

  const account = mode === "A" ? accountA : accountB;
  const providerLabel =
    mode === "A"
      ? (connected?.name ?? "Browser Wallet")
      : mode === "C"
        ? devKeyLoaded
          ? "Dev Key · YOLO (C)"
          : "Vault · YOLO (C)"
        : devKeyLoaded
          ? "Dev Key (B)"
          : memoryOnly
            ? "Session Key (B)"
            : "Encrypted Vault (B)";

  return useMemo<WalletApi>(
    () => ({
      slot,
      mode,
      providers,
      connected,
      accountA,
      chainIdA,
      walletError,
      hasVault,
      vaultAddress,
      unlocked,
      accountB,
      memoryOnly,
      yolo,
      hasDevKey: devKeyHex !== null,
      devKeyLoaded,
      account,
      providerLabel,
      refreshProviders,
      connectProvider,
      disconnectA,
      generateKey,
      importKey,
      unlockVault,
      lock,
      exportVaultJson,
      deleteVault,
      loadDevKey,
      enterYolo,
      exitYolo,
      setMode,
      signMessage,
      buildSigner,
    }),
    [
      slot,
      mode,
      providers,
      connected,
      accountA,
      chainIdA,
      walletError,
      hasVault,
      vaultAddress,
      unlocked,
      accountB,
      memoryOnly,
      yolo,
      devKeyHex,
      devKeyLoaded,
      account,
      providerLabel,
      refreshProviders,
      connectProvider,
      disconnectA,
      generateKey,
      importKey,
      unlockVault,
      lock,
      exportVaultJson,
      deleteVault,
      loadDevKey,
      enterYolo,
      exitYolo,
      setMode,
      signMessage,
      buildSigner,
    ],
  );
}

const DualWalletCtx = createContext<DualWalletContextValue | null>(null);

export function WalletProvider({
  children,
  rpcUrl,
  journal,
}: {
  readonly children: ReactNode;
  readonly rpcUrl: string;
  readonly journal: Journal;
}) {
  const player = useWalletController("player", rpcUrl, journal);
  const companion = useWalletController("companion", rpcUrl, journal);
  const value = useMemo(() => ({ player, companion }), [player, companion]);
  return <DualWalletCtx.Provider value={value}>{children}</DualWalletCtx.Provider>;
}

export function useWallet(): WalletApi {
  const v = useContext(DualWalletCtx);
  if (!v) throw new Error("useWallet outside WalletProvider");
  return v.player;
}

export function useCompanionWallet(): WalletApi {
  const v = useContext(DualWalletCtx);
  if (!v) throw new Error("useCompanionWallet outside WalletProvider");
  return v.companion;
}
