import type { Address, PublicClient } from "viem";
import { addr, ZERO_ADDRESS } from "./addresses";

/**
 * CHO system address book reader: anonymous Multicall3 walk of `CHO.Aliases(i)`
 * (contiguous success prefix) followed by `CHO.Addresses(alias)`.
 * All-failed round throws rather than pretending the book is empty (Truth Contract).
 */

export const choBookAbi = [
  {
    type: "function",
    name: "Aliases",
    stateMutability: "view",
    inputs: [{ name: "i", type: "uint256" }],
    outputs: [{ type: "string" }],
  },
  {
    type: "function",
    name: "Addresses",
    stateMutability: "view",
    inputs: [{ name: "alias", type: "string" }],
    outputs: [{ type: "address" }],
  },
] as const;

export const ALIASES_WALK_BOUND = 160;

export interface AddressBookRow {
  readonly index: number;
  readonly alias: string;
  readonly address: Address | null;
}

export interface AddressBook {
  readonly rows: readonly AddressBookRow[];
  readonly blockNumber: bigint | null;
  readonly fetchedAt: number;
}

type MulticallResult<T> = { status: "success"; result: T } | { status: "failure"; error: Error };

function ok<T>(r: MulticallResult<T> | undefined): T | null {
  return r && r.status === "success" ? r.result : null;
}

export async function loadAddressBook(client: PublicClient): Promise<AddressBook> {
  const walk = Array.from({ length: ALIASES_WALK_BOUND }, (_, i) => ({
    address: addr("CHO"),
    abi: choBookAbi,
    functionName: "Aliases" as const,
    args: [BigInt(i)] as const,
  }));
  const r1 = (await client.multicall({
    allowFailure: true,
    contracts: walk,
  })) as MulticallResult<unknown>[];

  if (r1.length > 0 && r1.every((r) => r.status === "failure")) {
    const first = r1[0] as { status: "failure"; error: Error };
    throw new Error(`address-book reads failed (aliases): ${first.error.message}`);
  }

  const aliases: Array<{ readonly index: number; readonly alias: string }> = [];
  for (let i = 0; i < r1.length; i++) {
    const r = r1[i]!;
    if (r.status === "failure") break;
    const alias = r.result as string;
    if (alias.length === 0) break;
    aliases.push({ index: i, alias });
  }

  const rows: AddressBookRow[] = [];
  if (aliases.length > 0) {
    const resolve = aliases.map(({ alias }) => ({
      address: addr("CHO"),
      abi: choBookAbi,
      functionName: "Addresses" as const,
      args: [alias] as const,
    }));
    const r2 = (await client.multicall({
      allowFailure: true,
      contracts: resolve,
    })) as MulticallResult<unknown>[];
    if (r2.length > 0 && r2.every((r) => r.status === "failure")) {
      const first = r2[0] as { status: "failure"; error: Error };
      throw new Error(`address-book reads failed (addresses): ${first.error.message}`);
    }
    for (let i = 0; i < aliases.length; i++) {
      const a = aliases[i]!;
      const hit = ok<string>(r2[i] as MulticallResult<string> | undefined);
      rows.push({
        index: a.index,
        alias: a.alias,
        address: hit && hit.toLowerCase() !== ZERO_ADDRESS ? (hit as Address) : null,
      });
    }
  }

  const blockNumber = await client.getBlockNumber().catch(() => null);
  return { rows, blockNumber, fetchedAt: Date.now() };
}

export function searchAddressBook(book: AddressBook, query: string): readonly AddressBookRow[] {
  const q = query.trim().toLowerCase();
  if (q.length === 0) return book.rows;
  return book.rows.filter(
    (r) =>
      r.alias.toLowerCase().includes(q) ||
      (r.address !== null && r.address.toLowerCase().startsWith(q)),
  );
}
