import { type Address, type Hex, hexToBytes, keccak256 } from "viem";

/**
 * Exact byte-for-byte match for PulseToken.computePoWHash:
 * keccak256(abi.encodePacked(uint256(chainId), address(token), address(miner), uint64(epoch), uint256(nonce)))
 */
export function buildPoWBuffer(
  chainId: bigint,
  tokenAddress: Address,
  minerAddress: Address,
  epoch: bigint,
  nonce: bigint,
): Uint8Array {
  const buf = new Uint8Array(112); // 32 + 20 + 20 + 8 + 32
  const view = new DataView(buf.buffer);

  // uint256 chainId (write lower 64 bits at offset 24)
  view.setBigUint64(24, chainId, false);
  // address token (offset 32..52)
  buf.set(hexToBytes(tokenAddress), 32);
  // address miner (offset 52..72)
  buf.set(hexToBytes(minerAddress), 52);
  // uint64 epoch (offset 72..80)
  view.setBigUint64(72, epoch, false);
  // uint256 nonce (write lower 64 bits at offset 104)
  view.setBigUint64(104, nonce, false);

  return buf;
}

export function computePoWHashJs(
  chainId: bigint,
  tokenAddress: Address,
  minerAddress: Address,
  epoch: bigint,
  nonce: bigint,
): Hex {
  return keccak256(buildPoWBuffer(chainId, tokenAddress, minerAddress, epoch, nonce));
}

export interface PoWProgress {
  attempts: number;
  elapsedMs: number;
  latestHash: Hex;
  latestNonce: bigint;
  hashesPerSec: number;
}

export interface PoWSolveResult {
  nonce: bigint;
  hash: Hex;
  attempts: number;
  elapsedMs: number;
}

/**
 * Solves PulseToken's ~2s permissionless Keccak-256 PoW in non-blocking chunks so the live CRT
 * hash counter renders smoothly at high frame rate.
 */
export async function solvePulsePoW(params: {
  chainId: bigint;
  tokenAddress: Address;
  minerAddress: Address;
  epoch: bigint;
  powTarget: bigint;
  onProgress?: (progress: PoWProgress) => void;
  signal?: AbortSignal;
}): Promise<PoWSolveResult> {
  const buf = buildPoWBuffer(
    params.chainId,
    params.tokenAddress,
    params.minerAddress,
    params.epoch,
    0n,
  );
  const view = new DataView(buf.buffer);
  const startMs = performance.now();
  const CHUNK_SIZE = 1024;

  let nonce = BigInt(Math.floor(Math.random() * 1_000_000));
  let attempts = 0;
  let lastHash: Hex = "0x0000000000000000000000000000000000000000000000000000000000000000";

  while (true) {
    if (params.signal?.aborted) {
      throw new Error("PoW cancelled");
    }

    for (let i = 0; i < CHUNK_SIZE; i++) {
      view.setBigUint64(104, nonce, false);
      const hash = keccak256(buf);
      lastHash = hash;
      attempts++;
      if (BigInt(hash) <= params.powTarget) {
        return {
          nonce,
          hash,
          attempts,
          elapsedMs: Math.round(performance.now() - startMs),
        };
      }
      nonce++;
    }

    const elapsedMs = Math.max(1, Math.round(performance.now() - startMs));
    params.onProgress?.({
      attempts,
      elapsedMs,
      latestHash: lastHash,
      latestNonce: nonce,
      hashesPerSec: Math.round((attempts * 1000) / elapsedMs),
    });
    await new Promise((r) => setTimeout(r, 0));
  }
}
