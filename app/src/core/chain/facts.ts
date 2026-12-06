import raw from "../data/contract-facts.json";

/**
 * Generated per-contract interaction facts (selector / mutability / gate /
 * meter / reverts) copied verbatim from canonical PulseChain contract facts.
 */

export interface FnFacts {
  readonly selector: `0x${string}`;
  readonly mutability: "view" | "pure" | "nonpayable" | "payable";
  readonly gate: string | null;
  readonly metered: boolean;
  readonly reverts: readonly string[];
}

export interface ContractEntry {
  readonly name: string;
  readonly sourceContract: string;
  readonly file: string | null;
  readonly address: `0x${string}`;
  readonly abiFile: string;
  readonly factsCovered: boolean;
  readonly functions: Readonly<Record<string, FnFacts>>;
}

export interface ContractFacts {
  readonly generated: string;
  readonly contracts: readonly ContractEntry[];
  readonly byAddress: Readonly<
    Record<
      string,
      {
        readonly name: string;
        readonly contract: ContractEntry;
        readonly bySelector: Readonly<Record<string, string>>;
      }
    >
  >;
}

function buildFacts(): ContractFacts {
  const doc = raw as unknown as {
    $generated: string;
    contracts: Record<string, Omit<ContractEntry, "name">>;
  };
  const contracts: ContractEntry[] = [];
  const byAddress: Record<
    string,
    {
      readonly name: string;
      readonly contract: ContractEntry;
      readonly bySelector: Record<string, string>;
    }
  > = {};

  for (const [name, c] of Object.entries(doc.contracts)) {
    const entry: ContractEntry = { ...c, name };
    const bySelector: Record<string, string> = {};
    for (const [sig, fn] of Object.entries(entry.functions)) {
      bySelector[fn.selector.toLowerCase()] = sig;
    }
    byAddress[entry.address.toLowerCase()] = { name, contract: entry, bySelector };
    contracts.push(entry);
  }
  contracts.sort((a, b) => a.name.localeCompare(b.name));
  return { generated: doc.$generated, contracts, byAddress };
}

export const FACTS: ContractFacts = buildFacts();
