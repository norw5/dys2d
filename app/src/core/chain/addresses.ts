import raw from "../data/addresses.json";

export interface AddressConfig {
  readonly $provenance: string;
  readonly chainId: number;
  readonly explorer: string;
  readonly explorerTx: string;
  readonly knownMainnetRpc: readonly string[];
  readonly contracts: Readonly<Record<string, `0x${string}`>>;
  readonly infra: {
    readonly multicall3: `0x${string}`;
    readonly pulsexV2Router: `0x${string}`;
    readonly pulsexV2Factory: `0x${string}`;
    readonly wpls: `0x${string}`;
  };
  readonly abiAliases: Readonly<Record<string, string>>;
  readonly notes: Readonly<Record<string, string>>;
}

export const addressConfig = raw as AddressConfig;

export const CHAIN_ID = addressConfig.chainId;
export const EXPLORER_BASE = addressConfig.explorer;
export const EXPLORER_TX = addressConfig.explorerTx;
export const KNOWN_MAINNET_RPC: readonly string[] = addressConfig.knownMainnetRpc;
export const MULTICALL3 = addressConfig.infra.multicall3;
export const PULSEX_V2_ROUTER = addressConfig.infra.pulsexV2Router;
export const PULSEX_V2_FACTORY = addressConfig.infra.pulsexV2Factory;
export const WPLS = addressConfig.infra.wpls;
export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as const;

export type ContractName = keyof typeof raw.contracts;

export function addr(name: ContractName): `0x${string}` {
  const a = addressConfig.contracts[name];
  if (!a) {
    throw new Error(`Address not in perimeter table: ${String(name)}`);
  }
  return a;
}

export const PERIMETER = addressConfig.contracts;

// Canonical Dysnomia resource / token aliases matching dysnomia-game `contracts.gd`
export const FORNAX_ADDRESS = addr("FornaxSHIO");
export const ERIS_ADDRESS = addr("ErisSHIO");
export const TETHYS_ADDRESS = addr("CHO"); // CHO IS the Tethys SHIO of ZI
export const FOMALHAUTE_ADDRESS = addr("WorldChatSHIO");
export const PHOBOS_QING_ADDRESS = addr("PhobosQING");
export const AFFECTION_ADDRESS = addr("AFFECTION");
export const CHOA_ADDRESS = addr("CHOA");
export const CROWS_ADDRESS = addr("CROWS");
export const WITHOUT_ADDRESS = addr("WITHOUT");
