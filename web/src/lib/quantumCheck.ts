import {
  type Address,
  concat,
  encodeFunctionData,
  getAddress,
  keccak256,
  stringToBytes,
} from "viem";
import { APP_CONFIG, isDeployedAddress, PULSE_TOKEN_ABI } from "./contracts";

const ZERO_BYTES32 = "0x0000000000000000000000000000000000000000000000000000000000000000" as const;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const ENS_REGISTRY = "0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e";
const ETH_RPCS = [
  "https://ethereum-rpc.publicnode.com",
  "https://eth.drpc.org",
  "https://1rpc.io/eth",
] as const;

function getBaseRpcs(): string[] {
  const urls = [
    APP_CONFIG.rpcUrl,
    "https://base-rpc.publicnode.com",
    "https://base.drpc.org",
    "https://mainnet.base.org",
  ];
  return [...new Set(urls.filter((u) => /^https?:\/\//.test(u)))];
}

export type ExposureStatus = "exposed" | "hidden" | "contract";

export interface WalletExposureInput {
  ethNonce: number;
  baseNonce: number;
  ethCode: string;
  baseCode: string;
  isPulseMiner: boolean;
}

export interface WalletExposureResult extends WalletExposureInput {
  address: Address;
  ensName: string | null;
  status: ExposureStatus;
  ethEip7702: boolean;
  baseEip7702: boolean;
  ethIsContract: boolean;
  baseIsContract: boolean;
  totalOutgoingTxs: number;
}

export type ParsedCheckTarget =
  | { kind: "address"; address: Address }
  | { kind: "ens"; name: string }
  | { kind: "invalid" };

export function parseCheckInput(raw: string): ParsedCheckTarget {
  const trimmed = raw.trim();
  if (/^0x[0-9a-fA-F]{40}$/.test(trimmed)) {
    return { kind: "address", address: getAddress(trimmed) };
  }
  const lower = trimmed.toLowerCase();
  if (/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.eth$/.test(lower)) {
    return { kind: "ens", name: lower };
  }
  return { kind: "invalid" };
}

/** EIP-137 ENS namehash using viem's bundled keccak256. */
export function ensNamehash(name: string): `0x${string}` {
  let node: `0x${string}` = ZERO_BYTES32;
  const trimmed = name.trim().toLowerCase();
  if (!trimmed) return node;
  const labels = trimmed.split(".");
  for (let i = labels.length - 1; i >= 0; i--) {
    const label = labels[i];
    if (!label) continue;
    const labelHash = keccak256(stringToBytes(label));
    node = keccak256(concat([node, labelHash]));
  }
  return node;
}

/** EIP-7702 delegated EOAs carry a 23-byte 0xef0100 || 20-byte delegate designator and still expose an EOA secp256k1 key. */
export function isEip7702Code(code: string): boolean {
  const norm = code.trim().toLowerCase();
  return norm.startsWith("0xef0100") && norm.length === 48;
}

export function isSmartContractCode(code: string): boolean {
  const norm = code.trim().toLowerCase();
  return norm !== "0x" && norm.length > 2 && !isEip7702Code(norm);
}

export function classifyWalletExposure(input: WalletExposureInput): {
  status: ExposureStatus;
  ethEip7702: boolean;
  baseEip7702: boolean;
  ethIsContract: boolean;
  baseIsContract: boolean;
  totalOutgoingTxs: number;
} {
  const ethEip7702 = isEip7702Code(input.ethCode);
  const baseEip7702 = isEip7702Code(input.baseCode);
  const ethIsContract = isSmartContractCode(input.ethCode);
  const baseIsContract = isSmartContractCode(input.baseCode);
  // EIP-161 smart contract nonces track CREATE child deployments, never ECDSA EOA signatures.
  const ethEoaTxs = ethIsContract ? 0 : Math.max(0, input.ethNonce);
  const baseEoaTxs = baseIsContract ? 0 : Math.max(0, input.baseNonce);
  const totalOutgoingTxs = ethEoaTxs + baseEoaTxs;

  if (totalOutgoingTxs > 0 || ethEip7702 || baseEip7702) {
    return {
      status: "exposed",
      ethEip7702,
      baseEip7702,
      ethIsContract,
      baseIsContract,
      totalOutgoingTxs,
    };
  }
  if (ethIsContract || baseIsContract) {
    return {
      status: "contract",
      ethEip7702,
      baseEip7702,
      ethIsContract,
      baseIsContract,
      totalOutgoingTxs: 0,
    };
  }
  return {
    status: "hidden",
    ethEip7702,
    baseEip7702,
    ethIsContract,
    baseIsContract,
    totalOutgoingTxs: 0,
  };
}

async function rpcCall(
  urls: readonly string[],
  method: string,
  params: unknown[],
  signal?: AbortSignal,
): Promise<string> {
  let lastErr: Error | null = null;
  for (const url of urls) {
    const controller = new AbortController();
    const timeout = globalThis.setTimeout(() => controller.abort(), 5500);
    const onOuterAbort = () => controller.abort();
    signal?.addEventListener("abort", onOuterAbort, { once: true });
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
      const json = (await res.json()) as { result?: string; error?: { message?: string } };
      if (json.error) throw new Error(json.error.message || "RPC error");
      if (typeof json.result !== "string") throw new Error("Empty RPC result");
      return json.result;
    } catch (err) {
      if (signal?.aborted) throw err;
      lastErr = err instanceof Error ? err : new Error(String(err));
    } finally {
      globalThis.clearTimeout(timeout);
      signal?.removeEventListener("abort", onOuterAbort);
    }
  }
  throw lastErr ?? new Error("All RPC endpoints unavailable");
}

function decodeAbiAddress(hexWord: string): Address | null {
  if (!/^0x[0-9a-fA-F]{64}$/.test(hexWord)) return null;
  const addr = `0x${hexWord.slice(-40)}`;
  if (addr.toLowerCase() === ZERO_ADDRESS) return null;
  return getAddress(addr);
}

export async function resolveEnsAddress(
  name: string,
  signal?: AbortSignal,
): Promise<Address | null> {
  const node = ensNamehash(name).slice(2);
  // ENSRegistry.resolver(bytes32) = 0x0178b8bf
  const resolverRaw = await rpcCall(
    ETH_RPCS,
    "eth_call",
    [{ to: ENS_REGISTRY, data: `0x0178b8bf${node}` }, "latest"],
    signal,
  );
  const resolver = decodeAbiAddress(resolverRaw);
  if (!resolver) return null;

  // Resolver.addr(bytes32) = 0x3b3b57de
  const addrRaw = await rpcCall(
    ETH_RPCS,
    "eth_call",
    [{ to: resolver, data: `0x3b3b57de${node}` }, "latest"],
    signal,
  );
  return decodeAbiAddress(addrRaw);
}

export async function checkWalletQuantumExposure(
  rawInput: string,
  signal?: AbortSignal,
): Promise<WalletExposureResult> {
  const parsed = parseCheckInput(rawInput);
  if (parsed.kind === "invalid") {
    throw new Error("Enter a valid 0x address or .eth name.");
  }

  let address: Address;
  let ensName: string | null = null;
  if (parsed.kind === "ens") {
    const resolved = await resolveEnsAddress(parsed.name, signal);
    if (!resolved) {
      throw new Error(`No Ethereum address found for ${parsed.name}.`);
    }
    address = resolved;
    ensName = parsed.name;
  } else {
    address = parsed.address;
  }

  const baseRpcs = getBaseRpcs();
  const checkMiner = isDeployedAddress(APP_CONFIG.pulseTokenAddress);
  const minerCallData = checkMiner
    ? encodeFunctionData({
        abi: PULSE_TOKEN_ABI,
        functionName: "isMiner",
        args: [address],
      })
    : null;

  const [ethNonceHex, ethCode, baseNonceHex, baseCode, minerHex] = await Promise.all([
    rpcCall(ETH_RPCS, "eth_getTransactionCount", [address, "latest"], signal),
    rpcCall(ETH_RPCS, "eth_getCode", [address, "latest"], signal),
    rpcCall(baseRpcs, "eth_getTransactionCount", [address, "latest"], signal),
    rpcCall(baseRpcs, "eth_getCode", [address, "latest"], signal),
    minerCallData
      ? rpcCall(
          baseRpcs,
          "eth_call",
          [{ to: APP_CONFIG.pulseTokenAddress, data: minerCallData }, "latest"],
          signal,
        ).catch(() => ZERO_BYTES32)
      : Promise.resolve(ZERO_BYTES32),
  ]);

  const ethNonce = Number.parseInt(ethNonceHex, 16) || 0;
  const baseNonce = Number.parseInt(baseNonceHex, 16) || 0;
  const isPulseMiner = Boolean(/^0x[0-9a-fA-F]{64}$/.test(minerHex) && BigInt(minerHex) === 1n);

  const classified = classifyWalletExposure({
    ethNonce,
    baseNonce,
    ethCode,
    baseCode,
    isPulseMiner,
  });

  return {
    address,
    ensName,
    ethNonce,
    baseNonce,
    ethCode,
    baseCode,
    isPulseMiner,
    ...classified,
  };
}

export function buildExposureCheckUrl(target: string, origin = "https://pulse256.xyz"): string {
  const cleanOrigin = origin.replace(/\/$/, "");
  return `${cleanOrigin}/?check=${encodeURIComponent(target)}#check`;
}

/** Pre-filled X share intent — intentionally avoids `$PULSE` cashtag before DEX indexing. */
export function buildExposureShareUrl(result: WalletExposureResult): string {
  const label = result.ensName ?? `${result.address.slice(0, 6)}...${result.address.slice(-4)}`;
  let text: string;
  if (result.status === "exposed") {
    const txLabel =
      result.totalOutgoingTxs === 1
        ? "1 outgoing tx"
        : `${result.totalOutgoingTxs.toLocaleString("en-US")} outgoing txs`;
    text = `Checked ${label} on Pulse256: its secp256k1 public key is already permanently exposed on-chain (${txLabel} across ETH + Base).\n\nCheck any wallet in 2 seconds:\nhttps://pulse256.xyz/#check`;
  } else if (result.status === "contract") {
    text = `Checked ${label} on Pulse256: smart contract wallet (no native EOA key, check owner signers).\n\nCheck any ETH or Base address:\nhttps://pulse256.xyz/#check`;
  } else {
    text = `Checked ${label} on Pulse256: 0 outgoing txs across ETH + Base, so its public key is still hidden until first spend.\n\nCheck any wallet:\nhttps://pulse256.xyz/#check`;
  }
  return `https://x.com/intent/tweet?text=${encodeURIComponent(text)}`;
}
