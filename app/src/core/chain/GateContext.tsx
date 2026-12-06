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
import { KNOWN_MAINNET_RPC } from "./addresses";
import { makeClient } from "./client";
import { FACTS } from "./facts";
import { loadGateSettings, saveGateSettings, type GateSettings } from "./gateSettings";
import {
  scopedJournal,
  type ActorSlot,
  type Journal,
  type JournalBus,
  type JournalEvent,
} from "./journal";
import {
  freshCounters,
  loadPolicyForActor,
  savePolicyForActor,
  type PolicyConfig,
  type SessionDayCounters,
} from "./policy";
import { waitForReceiptResilient } from "./receipt";
import { isLocalForkRpc, normalizeRpcUrl } from "./rpc";
import {
  dryRun,
  sendTransaction,
  type GateClient,
  type GateDeps,
  type GateEnvelope,
  type GateOutcome,
  type GateRequest,
  type GateSigner,
  type SendOptions,
} from "./txGate";
import { useCompanionWallet, useWallet, type WalletApi } from "../wallet/WalletContext";

/**
 * Runtime for the ONE mandatory transaction gate (AGENTS.md §3.13 & §3.15).
 * Instantiates completely separate `PolicyConfig`, `GateSettings`,
 * `SessionDayCounters`, and approval queues for `player` vs `companion` so
 * companion limits can never touch or drain player spend caps.
 */

export interface PendingApprovalItem {
  readonly actor: ActorSlot;
  readonly envelope: GateEnvelope;
}

export interface GateApi {
  readonly actor: ActorSlot;
  readonly journal: Journal;
  readonly events: readonly JournalEvent[];
  readonly policy: PolicyConfig;
  setPolicy(p: PolicyConfig): void;
  readonly gateSettings: GateSettings;
  setGateSettings(s: GateSettings): void;
  readonly counters: SessionDayCounters;
  dryRun(request: GateRequest): Promise<GateEnvelope>;
  send(
    request: GateRequest,
    opts?: SendOptions,
  ): Promise<GateOutcome | { readonly status: "no-signer" }>;
  sendWithSigner(
    request: GateRequest,
    signer: GateSigner,
    opts?: SendOptions,
  ): Promise<GateOutcome | { readonly status: "no-signer" }>;
  readonly pendingApproval: PendingApprovalItem | null;
  resolveApproval(accept: boolean): void;
  clearJournal(): Promise<void>;
}

export interface DualGateContextValue {
  readonly player: GateApi;
  readonly companion: GateApi;
  readonly activePendingApproval: PendingApprovalItem | null;
  resolveActiveApproval(accept: boolean): void;
}

function useActorGate(
  actor: ActorSlot,
  rpcUrl: string,
  wallet: WalletApi,
  rawJournal: Journal,
  events: readonly JournalEvent[],
): GateApi {
  const journal = useMemo(() => scopedJournal(rawJournal, actor), [rawJournal, actor]);
  const [policy, setPolicyState] = useState<PolicyConfig>(() => loadPolicyForActor(actor));
  const [gateSettings, setGateSettingsState] = useState<GateSettings>(() =>
    loadGateSettings(actor),
  );
  const [counters, setCounters] = useState<SessionDayCounters>(() => freshCounters(new Date()));
  const [pendingApproval, setPendingApproval] = useState<PendingApprovalItem | null>(null);
  const approvalResolve = useRef<((accept: boolean) => void) | null>(null);

  const client = useMemo(() => makeClient(rpcUrl), [rpcUrl]);

  const gateClient: GateClient = useMemo(
    () => ({
      call: async (args) => {
        const r = await client.call({
          to: args.to,
          data: args.data,
          ...(args.value !== undefined ? { value: args.value } : {}),
          account: args.account,
        });
        return (r.data ?? "0x") as `0x${string}`;
      },
      estimateGas: async (args) =>
        client.estimateGas({
          to: args.to,
          data: args.data,
          ...(args.value !== undefined ? { value: args.value } : {}),
          account: args.account,
        }),
      waitForReceipt: async (txHash, timeoutMs) => {
        const fallbackUrls = isLocalForkRpc(rpcUrl)
          ? []
          : KNOWN_MAINNET_RPC.filter((u) => normalizeRpcUrl(u) !== normalizeRpcUrl(rpcUrl));
        const { receipt } = await waitForReceiptResilient({
          client,
          txHash,
          timeoutMs,
          fallbackUrls,
          onFallback: (source) =>
            journal.emit(
              "gate.receipt",
              `receipt via fallback RPC ${source} (selected RPC lagged)`,
              { txHash },
            ),
        });
        return receipt;
      },
    }),
    [client, journal, rpcUrl],
  );

  const setPolicy = useCallback(
    (p: PolicyConfig) => {
      setPolicyState(p);
      savePolicyForActor(actor, p);
    },
    [actor],
  );

  const setGateSettings = useCallback(
    (s: GateSettings) => {
      setGateSettingsState(s);
      saveGateSettings(s, actor);
    },
    [actor],
  );

  const buildDeps = useCallback(
    (signerOverride?: GateSigner): GateDeps | null => {
      const signer = signerOverride ?? wallet.buildSigner();
      if (!signer) return null;
      return {
        client: gateClient,
        signer,
        signerMode: signer.mode,
        facts: FACTS,
        policy,
        modeCBreadth: gateSettings.modeCBreadth,
        journal,
        counters: freshCounters(new Date(), counters),
        onCounters: setCounters,
        receiptTimeoutMs: 180_000,
        approval: async (envelope) => {
          setPendingApproval({ actor, envelope });
          return await new Promise<boolean>((resolve) => {
            approvalResolve.current = resolve;
          });
        },
      };
    },
    [actor, gateClient, policy, gateSettings, journal, counters, wallet],
  );

  const runDryRun = useCallback(
    async (request: GateRequest): Promise<GateEnvelope> =>
      dryRun(
        {
          client: gateClient,
          facts: FACTS,
          policy,
          journal,
          counters: freshCounters(new Date(), counters),
        },
        request,
      ),
    [gateClient, policy, journal, counters],
  );

  const runSend = useCallback(
    async (
      request: GateRequest,
      opts: SendOptions = {},
    ): Promise<GateOutcome | { readonly status: "no-signer" }> => {
      const deps = buildDeps();
      if (!deps) return { status: "no-signer" };
      return sendTransaction(deps, request, opts);
    },
    [buildDeps],
  );

  const runSendWithSigner = useCallback(
    async (
      request: GateRequest,
      signer: GateSigner,
      opts: SendOptions = {},
    ): Promise<GateOutcome | { readonly status: "no-signer" }> => {
      const deps = buildDeps(signer);
      if (!deps) return { status: "no-signer" };
      return sendTransaction(deps, request, opts);
    },
    [buildDeps],
  );

  const resolveApproval = useCallback((accept: boolean) => {
    setPendingApproval(null);
    approvalResolve.current?.(accept);
    approvalResolve.current = null;
  }, []);

  const clearJournal = useCallback(async () => {
    await rawJournal.wipe();
  }, [rawJournal]);

  return useMemo<GateApi>(
    () => ({
      actor,
      journal,
      events,
      policy,
      setPolicy,
      gateSettings,
      setGateSettings,
      counters,
      dryRun: runDryRun,
      send: runSend,
      sendWithSigner: runSendWithSigner,
      pendingApproval,
      resolveApproval,
      clearJournal,
    }),
    [
      actor,
      journal,
      events,
      policy,
      setPolicy,
      gateSettings,
      setGateSettings,
      counters,
      runDryRun,
      runSend,
      runSendWithSigner,
      pendingApproval,
      resolveApproval,
      clearJournal,
    ],
  );
}

const DualGateCtx = createContext<DualGateContextValue | null>(null);

export function GateProvider({
  children,
  rpcUrl,
  journal,
}: {
  readonly children: ReactNode;
  readonly rpcUrl: string;
  readonly journal: JournalBus;
}) {
  const playerWallet = useWallet();
  const companionWallet = useCompanionWallet();
  const [events, setEvents] = useState<readonly JournalEvent[]>(() => [...journal.snapshot()]);

  useEffect(() => {
    let alive = true;
    void journal.loadRecent().then(() => {
      if (alive) setEvents([...journal.snapshot()]);
    });
    const off = journal.subscribe(() => {
      if (alive) setEvents([...journal.snapshot()]);
    });
    return () => {
      alive = false;
      off();
    };
  }, [journal]);

  const player = useActorGate("player", rpcUrl, playerWallet, journal, events);
  const companion = useActorGate("companion", rpcUrl, companionWallet, journal, events);

  const activePendingApproval = player.pendingApproval ?? companion.pendingApproval;
  const resolveActiveApproval = useCallback(
    (accept: boolean) => {
      if (player.pendingApproval) {
        player.resolveApproval(accept);
      } else if (companion.pendingApproval) {
        companion.resolveApproval(accept);
      }
    },
    [player, companion],
  );

  const value = useMemo<DualGateContextValue>(
    () => ({
      player,
      companion,
      activePendingApproval,
      resolveActiveApproval,
    }),
    [player, companion, activePendingApproval, resolveActiveApproval],
  );

  return <DualGateCtx.Provider value={value}>{children}</DualGateCtx.Provider>;
}

export function useGate(): GateApi {
  const v = useContext(DualGateCtx);
  if (!v) throw new Error("useGate outside GateProvider");
  return v.player;
}

export function useCompanionGate(): GateApi {
  const v = useContext(DualGateCtx);
  if (!v) throw new Error("useCompanionGate outside GateProvider");
  return v.companion;
}

export function usePendingGateApproval(): {
  readonly pending: PendingApprovalItem | null;
  readonly resolve: (accept: boolean) => void;
} {
  const v = useContext(DualGateCtx);
  if (!v) throw new Error("usePendingGateApproval outside GateProvider");
  return {
    pending: v.activePendingApproval,
    resolve: v.resolveActiveApproval,
  };
}
