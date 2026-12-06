import { describe, expect, it } from "vitest";
import { encodeAbiParameters } from "viem";
import { FOMALHAUTE_CONTRACT_ADDRESS } from "@/world/interiors";
import { ILLINOIS_QING } from "@/world/registry";
import {
  cleanChainChatText,
  decodeRoomLogEvent,
  decodeVoidLogEvent,
  extractEchoSpeakers,
  formatBlockAge,
  mergeChainChatLines,
  normalizeClaimName,
  verdictForClaim,
  type NameClaimsTable,
} from "@/world/roomFeed";

const SAMPLE_CLAIMS: NameClaimsTable = {
  names: {
    enteh: "123456789",
    ratklng: "987654321",
  },
  generic: new Set(["anon", "player"]),
};

describe("On-Chain Room & Void LogEvent Feed (roomFeed.ts)", () => {
  it("normalizes lookalike names and assigns authentic OG / imposter / generic badges", () => {
    expect(normalizeClaimName("RatKing")).toBe("ratklng");
    // Cyrillic 'Е' + '1' + '0' lookalike folding
    expect(normalizeClaimName("Еnteh")).toBe("enteh");
    expect(normalizeClaimName("RatK1ng")).toBe("ratklng");

    expect(verdictForClaim("enteh", "123456789", SAMPLE_CLAIMS)).toBe("og");
    expect(verdictForClaim("Еnteh", "999999999", SAMPLE_CLAIMS)).toBe("imposter");
    expect(verdictForClaim("anon", "123456789", SAMPLE_CLAIMS)).toBe("");
    expect(verdictForClaim("NewTraveler", "555", SAMPLE_CLAIMS)).toBe("");
  });

  it("decodes QING Room LogEvent(string,uint64,uint64,string) and rejects spoofed emitters", () => {
    const encoded = encodeAbiParameters(
      [{ type: "string" }, { type: "uint64" }, { type: "uint64" }, { type: "string" }],
      ["enteh", 42n, 123456789n, "Hello from Illinois Coin Hall!"],
    );

    const decoded = decodeRoomLogEvent(
      {
        address: ILLINOIS_QING,
        data: encoded,
        blockNumber: "0x1ad2748",
        logIndex: "0x3",
        transactionHash: "0x" + "aa".repeat(32),
      },
      ILLINOIS_QING,
      SAMPLE_CLAIMS,
    );

    expect(decoded).not.toBeNull();
    expect(decoded?.mode).toBe("room");
    expect(decoded?.name).toBe("enteh");
    expect(decoded?.soul).toBe("42");
    expect(decoded?.aura).toBe("123456789");
    expect(decoded?.badge).toBe("og");
    expect(decoded?.text).toBe("Hello from Illinois Coin Hall!");
    expect(decoded?.block).toBe(0x1ad2748);
    expect(decoded?.logIndex).toBe(3);

    // Spoofed emitter address must be rejected cleanly
    const spoofed = decodeRoomLogEvent(
      {
        address: "0x9999999999999999999999999999999999999999",
        data: encoded,
        blockNumber: "0x1ad2748",
        logIndex: "0x3",
        transactionHash: "0x" + "bb".repeat(32),
      },
      ILLINOIS_QING,
      SAMPLE_CLAIMS,
    );
    expect(spoofed).toBeNull();
  });

  it("decodes Fomalhaute Void LogEvent(uint64,uint64,string) and parses <Speaker> lines", () => {
    const encoded = encodeAbiParameters(
      [{ type: "uint64" }, { type: "uint64" }, { type: "string" }],
      [777n, 987654321n, "<RatKing> The Void remembers every word."],
    );

    const decoded = decodeVoidLogEvent(
      {
        address: FOMALHAUTE_CONTRACT_ADDRESS,
        data: encoded,
        blockNumber: 28_100_000,
        logIndex: 5,
        transactionHash: "0x" + "cc".repeat(32),
      },
      SAMPLE_CLAIMS,
    );

    expect(decoded).not.toBeNull();
    expect(decoded?.mode).toBe("void");
    expect(decoded?.name).toBe("RatKing");
    expect(decoded?.text).toBe("The Void remembers every word.");
    expect(decoded?.badge).toBe("og");

    // Non-Fomalhaute emitter must be rejected
    const wrongEmitter = decodeVoidLogEvent(
      {
        address: ILLINOIS_QING,
        data: encoded,
        blockNumber: 28_100_000,
        logIndex: 5,
        transactionHash: "0x" + "dd".repeat(32),
      },
      SAMPLE_CLAIMS,
    );
    expect(wrongEmitter).toBeNull();
  });

  it("cleans data URIs, encrypted DM payloads, and direction overrides cleanly", () => {
    expect(cleanChainChatText("data:image/png;base64,AAAAAAAA")).toBe("[image · 6 B]");
    expect(cleanChainChatText("[DM:0x1234] ciphertext")).toBe("(private message)");
    expect(cleanChainChatText("[ENABLE_DM:pubkey]")).toBe("(turned on private messages)");
    expect(cleanChainChatText("line 1\nline 2\u202Espoof")).toBe("line 1 line 2spoof");
  });

  it("merges lines in ascending (block, logIndex) order, extracts up to 6 unique echoes & formats block age", () => {
    const mk = (block: number, logIndex: number, name: string, soul: string, text: string) => ({
      key: `0x${block.toString(16)}:${logIndex}`,
      mode: "room" as const,
      emitter: ILLINOIS_QING,
      block,
      logIndex,
      tx: `0x${block.toString(16)}`,
      soul,
      aura: "1",
      name,
      text,
      badge: "" as const,
      colorHex: "#8cd8ff",
    });

    const a = mk(28_000_010, 2, "RatKing", "1", "Second message");
    const b = mk(28_000_005, 1, "Sunny", "2", "First message");
    const c = mk(28_000_010, 5, "RatKing", "1", "Third message");
    const d = mk(28_000_012, 0, "BearLord", "3", "Hello echoes");

    const merged = mergeChainChatLines([a, b], [a, c, d]);
    expect(merged.map((l) => l.text)).toEqual([
      "First message",
      "Second message",
      "Third message",
      "Hello echoes",
    ]);

    const echoes = extractEchoSpeakers(merged, 6);
    expect(echoes).toHaveLength(3);
    expect(echoes[0]?.name).toBe("BearLord");
    expect(echoes[0]?.head).toBe("bear");
    expect(echoes[1]?.name).toBe("RatKing");
    expect(echoes[1]?.head).toBe("rat");
    expect(echoes[1]?.lineCount).toBe(2);
    expect(echoes[1]?.latestText).toBe("Third message");

    expect(formatBlockAge(28_000_000, 28_000_002)).toBe("now");
    expect(formatBlockAge(28_000_000, 28_000_060)).toBe("10 min");
    expect(formatBlockAge(28_000_000, 28_002_100)).toBe("6 h");
    expect(formatBlockAge(28_000_000, 28_084_000)).toBe("10 d");
    expect(formatBlockAge(-1, 28_000_000)).toBe("—");
  });
});
