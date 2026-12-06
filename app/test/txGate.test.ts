import { describe, expect, it, vi } from "vitest";
import { encodeErrorResult, encodeFunctionData, type Address } from "viem";
import { loadAbi } from "@/core/chain/abiLoad";
import { addr } from "@/core/chain/addresses";
import { FACTS } from "@/core/chain/facts";
import { JournalBus } from "@/core/chain/journal";
import {
  DEFAULT_COMPANION_POLICY,
  DEFAULT_POLICY,
  classify,
  freshCounters,
  policyCheck,
  policyStorageKey,
  recordSpend,
} from "@/core/chain/policy";
import { isLocalForkRpc, orderedReadRpcs } from "@/core/chain/rpc";
import {
  decodeCustomError,
  dryRun,
  hintForDecodedError,
  revertDataOf,
  sendTransaction,
  type GateClient,
  type GateSigner,
} from "@/core/chain/txGate";

const TEST_ACCOUNT = "0x1111111111111111111111111111111111111111" as Address;
const UNKNOWN_QING = "0xd127839b83cbf537c29b7d268c135f745a0da2e8" as Address;

const CHEON_SU_DATA = encodeFunctionData({
  abi: [
    {
      type: "function",
      name: "Su",
      stateMutability: "nonpayable",
      inputs: [{ name: "Qing", type: "address" }],
      outputs: [],
    },
  ],
  functionName: "Su",
  args: [UNKNOWN_QING],
});

const CHO_VIEW_DATA = encodeFunctionData({
  abi: [
    {
      type: "function",
      name: "GetUserTokenAddress",
      stateMutability: "view",
      inputs: [{ name: "a", type: "address" }],
      outputs: [{ type: "address" }],
    },
  ],
  functionName: "GetUserTokenAddress",
  args: [TEST_ACCOUNT],
});

const QING_JOIN_DATA = encodeFunctionData({
  abi: [
    {
      type: "function",
      name: "Join",
      stateMutability: "nonpayable",
      inputs: [{ name: "UserToken", type: "address" }],
      outputs: [],
    },
  ],
  functionName: "Join",
  args: [TEST_ACCOUNT],
});

describe("Canonical FACTS, ABIs, RPC ordering & Policy isolation", () => {
  it("loads canonical solc ABI JSON lazily", async () => {
    const qingAbi = await loadAbi("QING.json");
    expect(Array.isArray(qingAbi)).toBe(true);
    expect(qingAbi.length).toBeGreaterThan(20);
  });

  it("classifies perimeter writes, reads, and non-perimeter contracts honestly", () => {
    const suCls = classify({ to: addr("CHEON"), data: CHEON_SU_DATA, value: 0n, facts: FACTS });
    expect(suCls.tier).toBe("perimeter");
    expect(suCls.contract).toBe("CHEON");
    expect(suCls.risk).toBe("standard");

    const viewCls = classify({ to: addr("CHO"), data: CHO_VIEW_DATA, value: 0n, facts: FACTS });
    expect(viewCls.risk).toBe("read");

    const qingCls = classify({ to: UNKNOWN_QING, data: QING_JOIN_DATA, value: 0n, facts: FACTS });
    expect(qingCls.risk).toBe("unknown-contract");
    expect(qingCls.tier).toBe("unknown");
  });

  it("enforces read-path denial, value/count caps, and player vs companion policy isolation", () => {
    expect(policyStorageKey("player")).not.toBe(policyStorageKey("companion"));
    const counters = freshCounters(new Date("2026-12-02T12:00:00Z"));

    const readVerdict = policyCheck(
      { to: addr("CHO"), data: CHO_VIEW_DATA, value: 0n, facts: FACTS },
      DEFAULT_POLICY,
      counters,
    );
    expect(readVerdict.allowed).toBe(false);
    expect(readVerdict.reasons[0]).toMatch(/read-only/i);

    // Both player & companion default policies allow user-deployed Dysnomia contracts
    // (LAU Void Chat, QINGs, YUE, PulseX) ONLY with explicit extra-ack; disabling
    // allowUnknownDestinations hard-denies non-perimeter calls.
    const playerQing = policyCheck(
      { to: UNKNOWN_QING, data: QING_JOIN_DATA, value: 0n, facts: FACTS },
      DEFAULT_POLICY,
      counters,
    );
    expect(playerQing.allowed).toBe(true);
    expect(playerQing.requiresExtraAck).toBe(true);

    const companionQing = policyCheck(
      { to: UNKNOWN_QING, data: QING_JOIN_DATA, value: 0n, facts: FACTS },
      DEFAULT_COMPANION_POLICY,
      counters,
    );
    expect(companionQing.allowed).toBe(true);
    expect(companionQing.requiresExtraAck).toBe(true);

    const companionLockedQing = policyCheck(
      { to: UNKNOWN_QING, data: QING_JOIN_DATA, value: 0n, facts: FACTS },
      { ...DEFAULT_COMPANION_POLICY, allowUnknownDestinations: false },
      counters,
    );
    expect(companionLockedQing.allowed).toBe(false);

    // Per-tx native value cap blocks excessive PLS
    const tooBig = policyCheck(
      {
        to: addr("CHEON"),
        data: CHEON_SU_DATA,
        value: DEFAULT_POLICY.maxValuePerTxWei + 1n,
        facts: FACTS,
      },
      DEFAULT_POLICY,
      counters,
    );
    expect(tooBig.allowed).toBe(false);
    expect(tooBig.reasons.some((r) => r.includes("per-tx cap"))).toBe(true);
  });

  it("identifies loopback forks strictly and preserves RPC read fallback order", () => {
    expect(isLocalForkRpc("http://127.0.0.1:8545")).toBe(true);
    expect(isLocalForkRpc("http://localhost:8545")).toBe(true);
    expect(isLocalForkRpc("https://my-custom-pulse-node.example.com")).toBe(false);
    expect(orderedReadRpcs("http://127.0.0.1:8545")).toEqual(["http://127.0.0.1:8545"]);

    const customFirst = orderedReadRpcs("https://pulsechain-rpc.publicnode.com");
    expect(customFirst[0]).toBe("https://pulsechain-rpc.publicnode.com");
    expect(customFirst).toContain("https://rpc.pulsechain.com");
  });
});

describe("Mandatory txGate Pipeline (DRYRUN -> Approval -> Send -> Receipt -> Journal)", () => {
  function makeMockClient(overrides: Partial<GateClient> = {}): GateClient {
    return {
      call: vi.fn().mockResolvedValue("0x"),
      estimateGas: vi.fn().mockResolvedValue(100_000n),
      waitForReceipt: vi.fn().mockResolvedValue({
        status: "success",
        gasUsed: 84_000n,
        logs: [],
        blockNumber: 28_500_000n,
        contractAddress: null,
        source: "selected RPC",
      }),
      ...overrides,
    };
  }

  it("extracts nested viem revert bytes and decodes Dysnomia custom errors with hints", () => {
    const encoded = encodeErrorResult({
      abi: [{ type: "error", name: "NotAdmitted", inputs: [{ name: "soul", type: "uint64" }] }],
      errorName: "NotAdmitted",
      args: [4242n],
    });
    const nestedErr = {
      message: "CallExecutionError",
      cause: { cause: { data: encoded } },
    };
    const raw = revertDataOf(nestedErr);
    expect(raw).toBe(encoded);

    const decoded = decodeCustomError(undefined, raw);
    expect(decoded).toBe("NotAdmitted(4242)");
    expect(hintForDecodedError(decoded)).toMatch(/QING\.Join\(LAU\) first/i);
  });

  it("aborts BEFORE approval or send when DRYRUN simulation reverts", async () => {
    const encoded = encodeErrorResult({
      abi: [{ type: "error", name: "Forbidden", inputs: [{ name: "sender", type: "address" }] }],
      errorName: "Forbidden",
      args: [TEST_ACCOUNT],
    });
    const client = makeMockClient({
      call: vi.fn().mockRejectedValue({
        message: "execution reverted",
        cause: { cause: { data: encoded } },
      }),
    });
    const sendFn = vi.fn();
    const approvalFn = vi.fn().mockResolvedValue(true);
    const signer: GateSigner = {
      mode: "B",
      account: TEST_ACCOUNT,
      sendTransaction: sendFn,
    };
    const journal = new JournalBus(false);

    const outcome = await sendTransaction(
      {
        client,
        signer,
        signerMode: "B",
        facts: FACTS,
        policy: DEFAULT_POLICY,
        journal,
        counters: freshCounters(new Date()),
        approval: approvalFn,
      },
      { to: addr("CHEON"), data: CHEON_SU_DATA, account: TEST_ACCOUNT },
    );

    expect(outcome.status).toBe("sim-failed");
    if (outcome.status === "sim-failed") {
      expect(outcome.envelope.sim?.error?.decoded).toContain("Forbidden");
      expect(outcome.envelope.sim?.error?.hint).toMatch(/WITHOUT/i);
    }
    expect(approvalFn).not.toHaveBeenCalled();
    expect(sendFn).not.toHaveBeenCalled();
  });

  it("aborts cleanly if the user rejects in the approval modal", async () => {
    const client = makeMockClient();
    const sendFn = vi.fn();
    const approvalFn = vi.fn().mockResolvedValue(false);
    const journal = new JournalBus(false);

    const outcome = await sendTransaction(
      {
        client,
        signer: { mode: "B", account: TEST_ACCOUNT, sendTransaction: sendFn },
        signerMode: "B",
        facts: FACTS,
        policy: DEFAULT_POLICY,
        journal,
        counters: freshCounters(new Date()),
        approval: approvalFn,
      },
      { to: addr("CHEON"), data: CHEON_SU_DATA, account: TEST_ACCOUNT },
    );

    expect(outcome.status).toBe("aborted");
    expect(approvalFn).toHaveBeenCalledTimes(1);
    expect(sendFn).not.toHaveBeenCalled();
    expect(journal.snapshot().some((e) => e.line.includes("REJECTED"))).toBe(true);
  });

  it("broadcasts with +20% padded gas, parses Transfer logs, updates counters, and journals", async () => {
    const transferTopic =
      "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
    const paddedFrom = `0x000000000000000000000000${TEST_ACCOUNT.slice(2)}`;
    const paddedTo = "0x0000000000000000000000002222222222222222222222222222222222222222";
    const client = makeMockClient({
      estimateGas: vi.fn().mockResolvedValue(100_000n),
      waitForReceipt: vi.fn().mockResolvedValue({
        status: "success",
        gasUsed: 91_234n,
        logs: [
          {
            address: addr("AFFECTION"),
            topics: [transferTopic, paddedFrom, paddedTo],
            data: "0x0000000000000000000000000000000000000000000000000de0b6b3a7640000", // 1e18
          },
        ],
        blockNumber: 28_500_010n,
        contractAddress: null,
        source: "selected RPC",
      }),
    });

    const txHash =
      "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as const;
    const sendFn = vi.fn().mockResolvedValue(txHash);
    const onCounters = vi.fn();
    const journal = new JournalBus(false);

    const policy = {
      ...DEFAULT_POLICY,
      perTokenSessionCapWei: {
        [addr("AFFECTION").toLowerCase()]: 500_000_000_000_000_000n, // 0.5 token cap to test breach alert
      },
    };

    const outcome = await sendTransaction(
      {
        client,
        signer: { mode: "B", account: TEST_ACCOUNT, sendTransaction: sendFn },
        signerMode: "B",
        facts: FACTS,
        policy,
        journal,
        counters: freshCounters(new Date()),
        onCounters,
        approval: vi.fn().mockResolvedValue(true),
      },
      { to: addr("CHEON"), data: CHEON_SU_DATA, account: TEST_ACCOUNT },
    );

    expect(outcome.status).toBe("sent");
    expect(sendFn).toHaveBeenCalledWith(
      expect.objectContaining({
        to: addr("CHEON"),
        gas: 120_000n, // 100_000 + 20%
      }),
    );
    if (outcome.status === "sent") {
      expect(outcome.txHash).toBe(txHash);
      expect(outcome.movements).toHaveLength(1);
      expect(outcome.movements[0]!.amount).toBe(10n ** 18n);
      expect(outcome.capBreaches).toHaveLength(1);
    }
    expect(onCounters).toHaveBeenCalledTimes(1);
    const kinds = journal.snapshot().map((e) => e.kind);
    expect(kinds).toContain("gate.policy");
    expect(kinds).toContain("gate.sim");
    expect(kinds).toContain("gate.approval");
    expect(kinds).toContain("gate.send");
    expect(kinds).toContain("gate.receipt");
    expect(kinds).toContain("gate.token-cap");
  });

  it("Mode C auto-sends standard perimeter calls within policy while still asking on unknown contracts unless breadth is enabled", async () => {
    const client = makeMockClient();
    const sendFn = vi
      .fn()
      .mockResolvedValue("0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
    const approvalFn = vi.fn().mockResolvedValue(false);
    const journal = new JournalBus(false);

    // 1. Standard perimeter in Mode C -> skips approval modal
    const stdOut = await sendTransaction(
      {
        client,
        signer: { mode: "C", account: TEST_ACCOUNT, sendTransaction: sendFn },
        signerMode: "C",
        facts: FACTS,
        policy: DEFAULT_POLICY,
        journal,
        counters: freshCounters(new Date()),
        approval: approvalFn,
      },
      { to: addr("CHEON"), data: CHEON_SU_DATA, account: TEST_ACCOUNT },
    );
    expect(stdOut.status).toBe("sent");
    expect(approvalFn).not.toHaveBeenCalled();

    // 2. Non-perimeter contract in Mode C with breadth OFF -> MUST ask approval
    const qingOut = await sendTransaction(
      {
        client,
        signer: { mode: "C", account: TEST_ACCOUNT, sendTransaction: sendFn },
        signerMode: "C",
        modeCBreadth: false,
        facts: FACTS,
        policy: DEFAULT_POLICY,
        journal,
        counters: freshCounters(new Date()),
        approval: approvalFn,
      },
      { to: UNKNOWN_QING, data: QING_JOIN_DATA, account: TEST_ACCOUNT },
    );
    expect(qingOut.status).toBe("aborted");
    expect(approvalFn).toHaveBeenCalledTimes(1);

    // 3. Pure dryRun never sends
    const env = await dryRun(
      {
        client,
        facts: FACTS,
        policy: DEFAULT_POLICY,
        journal,
        counters: freshCounters(new Date()),
      },
      { to: addr("CHEON"), data: CHEON_SU_DATA, account: TEST_ACCOUNT },
    );
    expect(env.sim?.ok).toBe(true);
    expect(sendFn).toHaveBeenCalledTimes(1);
  });

  it("recordSpend accumulates session/day counts and native PLS totals accurately", () => {
    const base = freshCounters(new Date("2026-12-02T00:00:00Z"));
    const { counters, breaches } = recordSpend(
      base,
      500n,
      [],
      TEST_ACCOUNT,
      DEFAULT_POLICY,
    );
    expect(counters.sessionTx).toBe(1);
    expect(counters.dayTx).toBe(1);
    expect(counters.sessionValueWei).toBe(500n);
    expect(breaches).toHaveLength(0);
  });
});
