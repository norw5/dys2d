import { describe, expect, it } from "vitest";
import { encodeAbiParameters, type Address, type Hex } from "viem";
import {
  SUNNY_BAR_DRINKS,
  buildSunnyDrinkCall,
  classifyEtaError,
  classifyEtaResult,
  decodeBeatReturn,
  decodeSuReturn,
  encodeAffectionAlpha,
  encodeAffectionBeta,
  encodeAffectionGenerate,
  encodeAffectionPi,
  encodeAffectionRho,
  encodeAffectionUpsilon,
  encodeBeat,
  encodeChoEnter,
  encodeChoaChat,
  encodeChoaPlay,
  encodeCreateLau,
  encodeErc20Approve,
  encodeErc20Transfer,
  encodeQingChat,
  encodeQingJoin,
  encodeSetUsername,
  encodeStartYue,
  encodeSu,
  encodeTicketWei,
  encodeVoidChat,
  isEtaNoLineageError,
  isEtaReady,
  isEtaZeroHoldingsError,
  isFreshEta,
} from "../src/core/chain/actions";
import { usernameError } from "../src/core/chain/identity";
import { captureCreatedLau, decodeNewLauPreview } from "../src/core/chain/pendingLau";
import type { GateOutcome } from "../src/core/chain/txGate";

const SAMPLE_QING = "0xd127839b83cbf537c29b7d268c135f745a0da2e8" as Address;
const SAMPLE_LAU = "0x1111111111111111111111111111111111111111" as Address;
const SAMPLE_FACTORY = "0xbA6CcD38992839aEE20D5bF9125b1d94190b091C" as Address;

describe("Session 7 — Canonical Dysnomia Action Encoders & Selectors", () => {
  it("matches every 4-byte selector pinned in dysnomia-game/scripts/chain/contracts.gd", () => {
    expect(encodeSu(SAMPLE_QING).slice(0, 10)).toBe("0x753a0c09"); // CHEON.Su(address)
    expect(encodeBeat(123456789n).slice(0, 10)).toBe("0xd5215e06"); // META.Beat(uint256)
    expect(encodeQingChat(SAMPLE_LAU, "hello").slice(0, 10)).toBe("0xb340a780"); // QING.Chat(address,string)
    expect(encodeChoaChat(SAMPLE_QING, "hello").slice(0, 10)).toBe("0xb340a780"); // CHOA.Chat(address,string)
    expect(encodeVoidChat("hello void").slice(0, 10)).toBe("0x21516fc4"); // LAU.Chat(string)
    expect(encodeQingJoin(SAMPLE_LAU).slice(0, 10)).toBe("0x0764c80c"); // QING.Join(address)
    expect(encodeCreateLau("Star", "STR").slice(0, 10)).toBe("0x8c6dc5ec"); // LAUFactory.New(string,string)
    expect(encodeChoEnter(SAMPLE_LAU).slice(0, 10)).toBe("0x37a2e752"); // CHO.Enter(address)
    expect(encodeSetUsername("Nova").slice(0, 10)).toBe("0xc6bf2b65"); // LAU.Username(string)
    expect(encodeStartYue(SAMPLE_LAU, "Nova Yue", "YUE").slice(0, 10)).toBe("0x78519019"); // SEI.Start(address,string,string)
    expect(encodeChoaPlay(SAMPLE_LAU).slice(0, 10)).toBe("0x74ff4718"); // CHOA.Play(address)
    expect(encodeErc20Approve(SAMPLE_QING, 101n).slice(0, 10)).toBe("0x095ea7b3"); // approve(address,uint256)
    expect(encodeErc20Transfer(SAMPLE_QING, 10n ** 18n).slice(0, 10)).toBe("0xa9059cbb"); // transfer(address,uint256)
  });

  it("matches all six AFFECTION bar op selectors & TicketCode drink encoding", () => {
    expect(encodeAffectionPi().slice(0, 10)).toBe("0x5c13dbf0");
    expect(encodeAffectionRho().slice(0, 10)).toBe("0xa4566950");
    expect(encodeAffectionGenerate().slice(0, 10)).toBe("0xd805b650");
    expect(encodeAffectionAlpha(42).slice(0, 10)).toBe("0xe95b237f");
    expect(encodeAffectionBeta(99).slice(0, 10)).toBe("0x7ab0960d");
    expect(encodeAffectionUpsilon(777, true).slice(0, 10)).toBe("0xdf4c7406");

    // Round for the House: item 20, plays 1, 1 Ⓐ => 1e18 + 20 wei
    expect(encodeTicketWei(20, 1, 1)).toBe(10n ** 18n + 20n);
    // Strip of 10 plays of item 8 at 10 Ⓐ => 10e18 + 1008 wei
    expect(encodeTicketWei(8, 10, 10)).toBe(10n * 10n ** 18n + 1008n);

    // Verify all 8 Sunny's Pub bar drinks encode cleanly
    expect(SUNNY_BAR_DRINKS).toHaveLength(8);
    for (const d of SUNNY_BAR_DRINKS) {
      const call = buildSunnyDrinkCall(d, SAMPLE_QING, 12345, true);
      expect(call.data.startsWith("0x")).toBe(true);
      expect(call.data.length).toBeGreaterThanOrEqual(10);
    }
  });

  it("enforces strict 12-byte UTF-8 Username cap on-chain", () => {
    expect(usernameError("")).toBe("empty");
    expect(usernameError("StarWalker")).toBeNull(); // 10 ASCII bytes
    expect(usernameError("123456789012")).toBeNull(); // exact 12 ASCII bytes
    expect(usernameError("1234567890123")).not.toBeNull(); // 13 bytes rejected
    expect(usernameError("☀️🌻☀️🌻")).not.toBeNull(); // multi-byte UTF-8 > 12 bytes
    expect(() => encodeSetUsername("ThirteenBytes")).toThrow(/12 bytes/);
  });

  it("decodes simulated Su and Beat return tuples cleanly", () => {
    const suBytes = encodeAbiParameters(
      [{ type: "uint256" }, { type: "uint256" }, { type: "uint256" }],
      [42n, 1500n, 88n],
    );
    expect(decodeSuReturn(suBytes)).toEqual({
      charge: 42n,
      hypobarAfter: 1500n,
      epibarAfter: 88n,
    });

    const beatBytes = encodeAbiParameters(
      [{ type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }],
      [500n, 12n, 9n, 3n],
    );
    expect(decodeBeatReturn(beatBytes)).toEqual({
      dione: 500n,
      charge: 12n,
      deimos: 9n,
      yeo: 3n,
    });
  });

  it("classifies RING.Eta() readiness states & custom revert selectors accurately", () => {
    expect(isFreshEta([14n, 0n, 0n, 0n])).toBe(true);
    expect(isEtaReady([14n, 0n, 0n, 0n])).toBe(false);
    expect(classifyEtaResult([14n, 0n, 0n, 0n]).status).toBe("unseeded");

    expect(isEtaReady([14n, 120n, 0n, 5n])).toBe(false);
    expect(isEtaReady([14n, 120n, 33n, 5n])).toBe(true);
    expect(classifyEtaResult([14n, 120n, 33n, 5n]).status).toBe("ready");

    const notStartedErr = { cause: { data: "0x12efd4670000000000000000000000001111111111111111111111111111111111111111" } };
    expect(isEtaNoLineageError(notStartedErr)).toBe(true);
    expect(classifyEtaError(notStartedErr).status).toBe("not-started");

    const zeroHoldErr = { cause: { data: "0x98aaa2930000000000000000000000001111111111111111111111111111111111111111" } };
    expect(isEtaZeroHoldingsError(zeroHoldErr)).toBe(true);
    expect(classifyEtaError(zeroHoldErr).status).toBe("zero-holdings");
  });

  it("extracts newly created LAU address from DRYRUN return or constructor Transfer logs", () => {
    const encodedAddr = encodeAbiParameters([{ type: "address" }], [SAMPLE_LAU]) as Hex;
    expect(decodeNewLauPreview(encodedAddr)?.toLowerCase()).toBe(SAMPLE_LAU.toLowerCase());

    const mockOutcome = {
      status: "sent" as const,
      txHash: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as Hex,
      receipt: {
        status: "success" as const,
        gasUsed: 1_200_000n,
        blockNumber: 28_210_000n,
        contractAddress: null,
        logs: [],
      },
      receiptError: null,
      movements: [
        {
          token: SAMPLE_LAU,
          from: "0x0000000000000000000000000000000000000000",
          to: "0x2222222222222222222222222222222222222222",
          amount: 10n ** 18n,
        },
      ],
      capBreaches: [],
      envelope: {
        request: { to: SAMPLE_FACTORY, data: "0x8c6dc5ec" as Hex, account: SAMPLE_LAU },
        cls: {
          risk: "standard" as const,
          tier: "perimeter" as const,
          gate: null,
          metered: false,
          reverts: [],
          contract: "LAUFactory",
          functionSig: "New(string,string)",
        },
        policy: { allowed: true, reasons: [], risk: "standard" as const, tier: "perimeter" as const, requiresExtraAck: false },
        sim: { ok: true, result: null, gas: 1_200_000n, error: null },
      },
    } satisfies GateOutcome;

    expect(captureCreatedLau(mockOutcome, SAMPLE_FACTORY)?.toLowerCase()).toBe(
      SAMPLE_LAU.toLowerCase(),
    );
  });
});
