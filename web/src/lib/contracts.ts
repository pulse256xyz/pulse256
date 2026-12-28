import {
  type Address,
  type Chain,
  createPublicClient,
  type EIP1193Provider,
  fallback,
  formatEther,
  type Hash,
  type Hex,
  http,
  type PublicClient,
  parseAbi,
  parseEther,
  type TransactionReceipt,
} from "viem";
import { base, baseSepolia, foundry } from "viem/chains";

export const PULSE_TOKEN_ABI = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 value) returns (bool)",
  "function transfer(address to, uint256 value) returns (bool)",
  "function MAX_SUPPLY() view returns (uint256)",
  "function GENESIS_TARGET_ETH() view returns (uint256)",
  "function MIN_GENESIS_DEPOSIT() view returns (uint256)",
  "function MAX_GENESIS_DEPOSIT() view returns (uint256)",
  "function ENTRY_FEE_BPS() view returns (uint256)",
  "function REFERRED_ENTRY_FEE_BPS() view returns (uint256)",
  "function EXIT_FEE_BASE_BPS() view returns (uint256)",
  "function EXIT_FEE_MAX_BPS() view returns (uint256)",
  "function BURN_ADDRESS() view returns (address)",
  "function powTarget() view returns (uint256)",
  "function genesisStart() view returns (uint64)",
  "function genesisEnd() view returns (uint64)",
  "function genesisMaxEnd() view returns (uint64)",
  "function genesisTargetHitAt() view returns (uint64)",
  "function genesisFinalized() view returns (bool)",
  "function genesisFailed() view returns (bool)",
  "function totalGenesisParticipants() view returns (uint256)",
  "function totalGenesisEth() view returns (uint256)",
  "function genesisFillBps() view returns (uint256)",
  "function previewGenesisAllocation(address) view returns (uint256)",
  "function referrerOf(address) view returns (address)",
  "function entryFeeBpsFor(address) view returns (uint256)",
  "function getReferralStats(address) view returns (address referrer, uint16 genesisInvites, uint32 totalInvites, uint256 earnedPulse, uint256 savedFeePulse)",
  "function lpPool() view returns (address)",
  "function lpFee() view returns (uint24)",
  "function burnedLpTokenId() view returns (uint256)",
  "function miningStartEpoch() view returns (uint64)",
  "function currentEpoch() view returns (uint64)",
  "function minMinerHold() view returns (uint256)",
  "function currentExitFeeBps() view returns (uint256)",
  "function previewExitFeeBps(uint256 exitAmount) view returns (uint256)",
  "function isMiner(address) view returns (bool)",
  "function minerIdOf(address) view returns (uint64)",
  "function miners(uint64) view returns (address owner, bytes32 vaultHash, uint64 lastPulseEpoch, uint16 streak, uint64 pendingBalanceEpoch, uint256 pendingBalanceDelta)",
  "function genesisEntries(address) view returns (bytes32 vaultHash, uint96 ethDeposited, bool claimed, bool refunded)",
  "function rescueCommits(address) view returns (bytes32 commitHash, uint64 commitBlock)",
  "function userEpochWeight(uint64, uint64) view returns (uint256)",
  "function previewEpochReward(uint64, uint64) view returns (uint256 emissionReward, uint256 feeReward)",
  "function getGlobalTelemetry() view returns ((uint256 circulatingSupply, uint256 totalBurned, uint256 effectiveCap, uint256 remainingReserve, uint256 totalMinerSupply, uint64 totalMinerCount, uint64 currentEpoch, uint64 activeMinersToday, uint64 dormantMinersToday, uint256 averageStreakBps, uint256 currentExitFeeBps, uint256 minMinerHold, uint256 lastFinalizedEmission, uint256 lastFinalizedFeeReward, uint256 burnedToday, int256 netMinerInflowToday, uint256 pendingNextEpochFeePool))",
  "function joinGenesis(bytes32 vaultHash, address referrer) payable",
  "function finalizeGenesisLP()",
  "function claimGenesis()",
  "function refundGenesis()",
  "function switchToMiner(bytes32 vaultHash, address referrer)",
  "function epochs(uint64) view returns (bool finalized, uint64 activeCount, uint64 streakSum, uint256 totalWeight, uint256 emission, uint256 feeReward, uint256 perHumanBonus, uint256 hashPowerEmission, uint256 burned, int256 netMinerInflow)",
  "function carryoverFeePool() view returns (uint256)",
  "function compoundRewards(uint64[] claimEpochs) returns (uint256 emissionTotal, uint256 feeTotal)",
  "function switchToTrader(bytes32 secretS, uint64[] unclaimedEpochs)",
  "function pulse(uint256 nonce)",
  "function commitRescue(bytes32 commitHash)",
  "function executeRescue(address oldAddr, bytes32 secretS, bytes32 newVaultHash)",
  "function finalizeEpoch()",
  "error ZeroAddress()",
  "error InvalidGenesisWindow()",
  "error InvalidPowTarget()",
  "error GenesisNotOpen()",
  "error GenesisStillOpen()",
  "error GenesisAlreadyResolved()",
  "error GenesisNotFinalized()",
  "error GenesisNotFailed()",
  "error InvalidGenesisDeposit()",
  "error AlreadyJoinedGenesis()",
  "error NotGenesisParticipant()",
  "error AlreadyClaimedGenesis()",
  "error AlreadyRefundedGenesis()",
  "error InvalidVaultHash()",
  "error ForbiddenMinerAddress()",
  "error AlreadyMiner()",
  "error NotMiner()",
  "error MinerModeLocked()",
  "error BelowMinMinerHold(uint256 balance, uint256 required)",
  "error AlreadyPulsedToday()",
  "error ZeroEligibleBalance()",
  "error InvalidPoW()",
  "error InvalidSecret()",
  "error SecretReused()",
  "error EpochNotClosed(uint64 epoch)",
  "error NothingToClaim()",
  "error RescueTargetNotClean()",
  "error InvalidRescueTarget()",
  "error RescueCommitMissing()",
  "error RescueDelayNotMet()",
  "error RescueCommitExpired()",
  "error RescueCommitMismatch()",
  "error OnlyWeth()",
  "error EthTransferFailed()",
]);

export const FEE_CONVERTER_ABI = parseAbi([
  "function pool() view returns (address)",
  "function totalPulseConverted() view returns (uint256)",
  "function totalEthSent() view returns (uint256)",
  "function previewFlush() view returns (uint256 swapAmount, uint256 minEthOut, int24 twapTick, bool ready)",
  "function flushProtocolFeeToEth() returns (uint256 pulseSwapped, uint256 ethOut)",
  "error ZeroAddress()",
  "error OnlyPulseToken()",
  "error PoolAlreadySet()",
  "error PoolNotSet()",
  "error CooldownActive(uint64 nextAllowedTimestamp)",
  "error InsufficientFlushAmount(uint256 available, uint256 requiredMin)",
  "error PoolEmpty()",
  "error TwapDeviationTooHigh(int24 spotTick, int24 twapTick)",
  "error ZeroTwapQuote()",
  "error OnlyWeth()",
  "error EthTransferFailed()",
  "error TickOutOfBounds()",
]);

export const QUOTER_V2_ABI = parseAbi([
  "function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
  "function quoteExactOutputSingle((address tokenIn, address tokenOut, uint256 amount, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountIn, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
]);

export const SWAP_ROUTER_02_ABI = parseAbi([
  "function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)",
  "function unwrapWETH9(uint256 amountMinimum, address recipient) payable",
  "function multicall(uint256 deadline, bytes[] data) payable returns (bytes[] results)",
]);

const env = import.meta.env;
const configuredChainId = Number(env.VITE_CHAIN_ID || "8453");
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as Address;

const DEFAULT_WETH =
  configuredChainId === 8453 || configuredChainId === 84532
    ? "0x4200000000000000000000000000000000000006"
    : ZERO_ADDRESS;
const DEFAULT_SWAP_ROUTER =
  configuredChainId === 8453
    ? "0x2626664c2603336E57B271c5C0b26F421741e481"
    : configuredChainId === 84532
      ? "0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4"
      : ZERO_ADDRESS;
const DEFAULT_QUOTER_V2 =
  configuredChainId === 8453
    ? "0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a"
    : configuredChainId === 84532
      ? "0xC5290058841028F1614F3A6F0F5816cAd0df5E27"
      : ZERO_ADDRESS;

export function parseGenesisTargetTs(raw: unknown): number | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!/^\d{9,12}$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export const APP_CONFIG = {
  chainId: configuredChainId,
  rpcUrl: (env.VITE_RPC_URL as string) || "https://mainnet.base.org",
  pulseTokenAddress: ((env.VITE_PULSE_TOKEN_ADDRESS as string) || ZERO_ADDRESS) as Address,
  feeConverterAddress: ((env.VITE_FEE_CONVERTER_ADDRESS as string) || ZERO_ADDRESS) as Address,
  wethAddress: ((env.VITE_WETH_ADDRESS as string) || DEFAULT_WETH) as Address,
  swapRouterAddress: ((env.VITE_SWAP_ROUTER_ADDRESS as string) || DEFAULT_SWAP_ROUTER) as Address,
  quoterV2Address: ((env.VITE_QUOTER_V2_ADDRESS as string) || DEFAULT_QUOTER_V2) as Address,
  apiBase: ((env.VITE_API_BASE as string) || "").replace(/\/$/, ""),
  explorerBase:
    configuredChainId === 84532 ? "https://sepolia.basescan.org" : "https://basescan.org",
  thirdwebClientId: ((env.VITE_THIRDWEB_CLIENT_ID as string) || "").trim(),
  walletConnectProjectId: ((env.VITE_WALLETCONNECT_PROJECT_ID as string) || "").trim(),
  genesisTargetTs: parseGenesisTargetTs(env.VITE_GENESIS_TARGET_TS),
};

export function getConfiguredChain() {
  if (APP_CONFIG.chainId === 31337) {
    return {
      ...foundry,
      rpcUrls: { default: { http: [APP_CONFIG.rpcUrl] } },
    };
  }
  if (APP_CONFIG.chainId === 84532) return baseSepolia;
  return base;
}

export function isDeployedAddress(addr: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(addr) && addr !== ZERO_ADDRESS;
}

export const DEFAULT_SWAP_SLIPPAGE_BPS = 500;
export const MIN_SWAP_SLIPPAGE_BPS = 10;
export const MAX_SWAP_SLIPPAGE_BPS = 1500;
/** Shared quick ETH buy presets used identically by Trader Buy and Switch-to-Miner Auto-Buy. */
export const QUICK_BUY_ETH_PRESETS = ["0.01", "0.05", "0.1"] as const;

export function parseSlippagePctToBps(input: string): number | null {
  const cleaned = input.trim().replace(/%$/, "").trim();
  if (!cleaned || !/^\d+(\.\d{0,2})?$/.test(cleaned)) return null;
  const pct = Number.parseFloat(cleaned);
  if (!Number.isFinite(pct)) return null;
  const bps = Math.round(pct * 100);
  if (bps < MIN_SWAP_SLIPPAGE_BPS || bps > MAX_SWAP_SLIPPAGE_BPS) return null;
  return bps;
}

export function formatSlippagePct(bps: number): string {
  const pct = bps / 100;
  return Number.isInteger(pct) ? `${pct}%` : `${pct.toFixed(2).replace(/\.?0+$/, "")}%`;
}

export function computeMinSwapOut(
  quotedOutWei: bigint,
  slippageBps = DEFAULT_SWAP_SLIPPAGE_BPS,
): bigint {
  if (quotedOutWei <= 0n) return 0n;
  const boundedBps = Math.min(9_900, Math.max(0, Math.floor(slippageBps)));
  const minOut = (quotedOutWei * BigInt(10_000 - boundedBps)) / 10_000n;
  return minOut > 0n ? minOut : 1n;
}

/**
 * Adds a slippage cushion to a reverse-quoted ETH input so a Buy-and-Switch swap always clears
 * the on-chain minimum Miner balance even if price ticks slightly before confirmation.
 */
export function computeMaxEthInputWithBuffer(
  quotedEthInWei: bigint,
  slippageBps = DEFAULT_SWAP_SLIPPAGE_BPS,
): bigint {
  if (quotedEthInWei <= 0n) return 0n;
  const boundedBps = Math.min(2_500, Math.max(100, Math.floor(slippageBps)));
  return (quotedEthInWei * BigInt(10_000 + boundedBps)) / 10_000n + 1n;
}

/**
 * Validates whether a quick ETH preset inside Switch-to-Miner Auto-Buy can clear the
 * minimum Miner balance without exceeding the wallet's available ETH.
 */
export function isSwitchBuyPresetAvailable(
  presetEthWei: bigint,
  minEthInWei: bigint,
  ethBalanceWei: bigint | null,
): boolean {
  if (presetEthWei <= 0n || presetEthWei < minEthInWei) return false;
  return ethBalanceWei === null || presetEthWei <= ethBalanceWei;
}

export const RPC_BATCH_CONFIG = { batchSize: 100, wait: 10 } as const;

export function createBatchedRpcClient(rpcUrl = APP_CONFIG.rpcUrl) {
  const urls = rpcUrl
    .split(",")
    .map((u) => u.trim())
    .filter(Boolean);
  const transport =
    urls.length > 1
      ? fallback(
          urls.map((u) => http(u, { batch: RPC_BATCH_CONFIG, retryCount: 1, timeout: 12_000 })),
          { rank: false },
        )
      : http(urls[0] ?? rpcUrl, { batch: RPC_BATCH_CONFIG, timeout: 15_000 });
  return createPublicClient({ transport });
}

export type SwapSide = "buy" | "sell";

export interface SwapQuote {
  side: SwapSide;
  amountInWei: bigint;
  amountOutWei: bigint;
}

export interface BuyQuote {
  ethWei: bigint;
  pulseWei: bigint;
}

export function isEthBalanceInsufficient(
  connected: boolean,
  requiredWei: bigint,
  balanceWei: bigint | null,
): boolean {
  return connected && balanceWei !== null && requiredWei > balanceWei;
}

/** Parses a decimal token input into positive wei (returns 0n on empty, zero, negative, or invalid input). */
export function parsePositiveWeiInput(raw: string): bigint {
  const trimmed = raw.trim();
  if (!trimmed) return 0n;
  try {
    const parsed = parseEther(trimmed);
    return parsed > 0n ? parsed : 0n;
  } catch {
    return 0n;
  }
}

export function isQuoteValidForInput(
  quote: BuyQuote | null,
  currentEthWei: bigint,
): quote is BuyQuote {
  return (
    quote !== null && currentEthWei > 0n && quote.ethWei === currentEthWei && quote.pulseWei > 0n
  );
}

export function isSwapQuoteValidForInput(
  quote: SwapQuote | null,
  currentSide: SwapSide,
  currentAmountInWei: bigint,
): quote is SwapQuote {
  return (
    quote !== null &&
    currentAmountInWei > 0n &&
    quote.side === currentSide &&
    quote.amountInWei === currentAmountInWei &&
    quote.amountOutWei > 0n
  );
}

/** Leaves a small Base L2 gas reserve when computing a 1-tap MAX native ETH transfer. */
export const DEFAULT_ETH_SEND_GAS_RESERVE_WEI = 150_000_000_000_000n; // 0.00015 ETH

export function computeMaxSendableEthWei(
  balanceWei: bigint,
  gasReserveWei = DEFAULT_ETH_SEND_GAS_RESERVE_WEI,
): bigint {
  return balanceWei > gasReserveWei ? balanceWei - gasReserveWei : 0n;
}

/** Exact wei -> decimal string for swap percentage presets without float rounding overflow. */
export function formatWeiForInput(wei: bigint): string {
  if (wei <= 0n) return "0";
  const raw = formatEther(wei);
  if (!raw.includes(".")) return raw;
  return raw.replace(/\.?0+$/, "");
}

export const TX_RECEIPT_TIMEOUT_MS = 45_000;

/**
 * Waits for transaction confirmation with a bounded timeout (never hangs forever on nonce-gapped or
 * dropped mempool txs), refreshes protocol state via onSettled, and diagnoses stale wallet nonces.
 */
export async function awaitConfirmedReceipt(
  client: Pick<PublicClient, "waitForTransactionReceipt"> &
    Partial<Pick<PublicClient, "getTransaction" | "getTransactionCount">>,
  hash: Hash,
  onSettled?: () => Promise<void>,
  timeoutMs = TX_RECEIPT_TIMEOUT_MS,
): Promise<TransactionReceipt> {
  let receipt: TransactionReceipt;
  try {
    receipt = await client.waitForTransactionReceipt({ hash, timeout: timeoutMs });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err ?? "");
    if (/timed out|timeout/i.test(rawMsg)) {
      try {
        const tx = await client.getTransaction?.({ hash });
        if (tx?.from && typeof tx.nonce === "number" && client.getTransactionCount) {
          const confirmedNonce = await client.getTransactionCount({ address: tx.from });
          if (tx.nonce > confirmedNonce) {
            throw new Error(
              "Tx queued behind stale wallet nonce — clear wallet activity/nonce and retry.",
            );
          }
        }
      } catch (diagErr) {
        if (diagErr instanceof Error && /stale wallet nonce/i.test(diagErr.message)) {
          throw diagErr;
        }
      }
      throw new Error("Tx still pending — check your wallet activity before retrying.");
    }
    throw err;
  }
  if (onSettled) {
    await onSettled();
  }
  if (receipt.status === "reverted") {
    throw new Error(`Transaction reverted on-chain (${hash.slice(0, 10)}...).`);
  }
  return receipt;
}

export function buildUniswapTradeUrl(
  tokenAddress: string,
  chainId = APP_CONFIG.chainId,
  side: SwapSide = "buy",
): string {
  const chainSlug = chainId === 84532 ? "base_sepolia" : "base";
  const params = new URLSearchParams({ chain: chainSlug });
  if (side === "sell" && isDeployedAddress(tokenAddress)) {
    params.set("inputCurrency", tokenAddress);
    params.set("outputCurrency", "NATIVE");
  } else {
    params.set("inputCurrency", "NATIVE");
    if (isDeployedAddress(tokenAddress)) {
      params.set("outputCurrency", tokenAddress);
    }
  }
  return `https://app.uniswap.org/swap?${params.toString()}`;
}

function parseNumericCode(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string" && /^-?\d+$/.test(val.trim())) {
    const n = Number.parseInt(val.trim(), 10);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function extractRpcErrorCode(err: unknown): number | null {
  if (!err || typeof err !== "object") return null;
  const obj = err as {
    code?: unknown;
    cause?: unknown;
    error?: unknown;
    data?: { code?: unknown; originalError?: unknown };
  };
  const ownCode = parseNumericCode(obj.code);
  // MetaMask Mobile wraps specific EIP-1193 codes (e.g. 4902, 4001) inside a generic -32603/-32000 envelope.
  const nestedCode =
    extractRpcErrorCode(obj.data?.originalError) ??
    parseNumericCode(obj.data?.code) ??
    extractRpcErrorCode(obj.cause) ??
    extractRpcErrorCode(obj.error);
  if ((ownCode === -32603 || ownCode === -32000) && nestedCode !== null) {
    return nestedCode;
  }
  if (ownCode !== null) return ownCode;
  return nestedCode;
}

export function extractRpcErrorMessage(err: unknown): string | null {
  if (typeof err === "string" && err.trim()) return err.trim();
  if (!err || typeof err !== "object") return null;
  const obj = err as {
    shortMessage?: unknown;
    message?: unknown;
    cause?: unknown;
    error?: unknown;
    data?: { message?: unknown; originalError?: unknown };
  };
  const nested =
    extractRpcErrorMessage(obj.data?.originalError) ??
    (typeof obj.data?.message === "string" && obj.data.message.trim()
      ? obj.data.message.trim()
      : null);
  const direct =
    (typeof obj.shortMessage === "string" && obj.shortMessage.trim()
      ? obj.shortMessage.trim()
      : null) ??
    (typeof obj.message === "string" && obj.message.trim() ? obj.message.trim() : null);
  // Prefer specific nested wallet reason over generic "Internal JSON-RPC error"
  if (direct && /internal json-rpc error/i.test(direct) && nested) return nested;
  return direct ?? nested ?? extractRpcErrorMessage(obj.cause) ?? extractRpcErrorMessage(obj.error);
}

export interface VerifiedWriteParams {
  address: Address;
  abi: readonly unknown[];
  functionName: string;
  args?: readonly unknown[];
  value?: bigint;
  account: Address;
}

type SimulatingClient = {
  simulateContract: (args: never) => Promise<unknown>;
  estimateContractGas: (args: never) => Promise<bigint>;
};

type SigningWalletClient = {
  chain?: Chain;
  writeContract: (args: never) => Promise<Hash>;
  request: (args: never) => Promise<unknown>;
};

export type WalletRpcHealth = "ok" | "unreachable" | "wrong_deployment";

/**
 * Probes the connected wallet's own configured RPC (not publicClient) to detect dead or stale
 * custom network RPC URLs before the user wastes time signing or completing SecretBackupModal.
 * Treats -32601 (method unsupported) as "ok" so restricted smart-wallet providers are never blocked.
 */
export async function checkWalletRpcHealth(
  provider: { request: (args: never) => Promise<unknown> },
  contractAddress: Address = APP_CONFIG.pulseTokenAddress,
  timeoutMs = 6000,
  retries = 1,
): Promise<WalletRpcHealth> {
  if (!isDeployedAddress(contractAddress)) return "ok";
  for (let attempt = 0; attempt <= retries; attempt++) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const code = await Promise.race([
        provider.request({
          method: "eth_getCode",
          params: [contractAddress, "latest"],
        } as never),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("rpc-timeout")), timeoutMs);
        }),
      ]);
      if (timer) clearTimeout(timer);
      if (typeof code === "string" && /^0x0*$/i.test(code.trim())) {
        return "wrong_deployment";
      }
      return "ok";
    } catch (err) {
      if (timer) clearTimeout(timer);
      if (extractRpcErrorCode(err) === -32601) return "ok";
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 150));
      }
    }
  }
  return "unreachable";
}

/**
 * Shared contract write pipeline for every on-chain user action:
 * 1. Simulates on publicClient first so any Solidity custom error / Uniswap revert is decoded cleanly
 *    before the wallet popup opens (never masked as MetaMask's opaque "Internal JSON-RPC error").
 * 2. Estimates gas with a +25% headroom so mobile wallets don't fail estimation on tight/custom RPCs.
 * 3. If simulation passed but the wallet still rejects with -32603/-32000/-32002, probes the wallet's
 *    own RPC to surface an actionable wallet-RPC / pending-prompt / nonce error instead of misblaming
 *    contract logic or slippage.
 */
export async function executeContractWrite(
  publicClient: SimulatingClient,
  walletClient: SigningWalletClient,
  params: VerifiedWriteParams,
): Promise<Hash> {
  const callArgs = {
    address: params.address,
    abi: params.abi,
    functionName: params.functionName,
    account: params.account,
    ...(params.args !== undefined ? { args: params.args } : {}),
    ...(params.value !== undefined ? { value: params.value } : {}),
  };

  await publicClient.simulateContract(callArgs as never);

  let gas: bigint | undefined;
  try {
    const estimated = await publicClient.estimateContractGas(callArgs as never);
    if (estimated > 0n) {
      gas = (estimated * 125n) / 100n + 15_000n;
    }
  } catch {
    // Simulation already succeeded; fall back to wallet gas estimation if estimateContractGas failed
  }

  try {
    return await walletClient.writeContract({
      ...callArgs,
      chain: walletClient.chain,
      ...(gas !== undefined ? { gas } : {}),
    } as never);
  } catch (err) {
    const code = extractRpcErrorCode(err);
    if (code === 4001) throw err;

    const rawMsg =
      err instanceof Error ? err.message : typeof err === "string" ? err : String(err ?? "");
    const isResourceUnavailable =
      code === -32002 ||
      /requested resource not available|resource unavailable|already pending/i.test(rawMsg);
    const isOpaqueWalletRpcError =
      isResourceUnavailable ||
      code === -32603 ||
      code === -32000 ||
      /internal json-rpc error|json-rpc error/i.test(rawMsg);

    if (isOpaqueWalletRpcError) {
      const health = await checkWalletRpcHealth(walletClient, params.address, 4000, 1);
      if (health === "unreachable") {
        throw new Error(
          "Wallet RPC unreachable — update the network RPC URL in your wallet settings.",
        );
      }
      if (health === "wrong_deployment") {
        throw new Error(
          "Wallet RPC points to an older testnet — update the network RPC URL in your wallet settings.",
        );
      }
      if (isResourceUnavailable) {
        throw new Error(
          "Wallet has a pending prompt — check your wallet or reopen the app and retry.",
        );
      }
      throw new Error(
        "Wallet rejected tx (stale nonce or RPC mismatch) — clear wallet activity/nonce and retry.",
      );
    }
    throw err;
  }
}

export interface BatchedCall {
  to: Address;
  data: Hex;
  value?: bigint;
}

/**
 * Attempts an atomic EIP-5792 `wallet_sendCalls` batch (Coinbase Smart Wallet & EIP-5792 wallets).
 * - Rethrows immediately on user cancel (4001) or explicit on-chain batch failure.
 * - Returns false cleanly when the wallet lacks EIP-5792 support so callers fall back to sequential txs.
 */
export async function trySendBatchedCalls(
  walletClient: Pick<SigningWalletClient, "chain" | "request">,
  params: {
    from: Address;
    chainId?: number;
    calls: readonly BatchedCall[];
    isSettled?: () => Promise<boolean>;
    maxPollAttempts?: number;
    pollIntervalMs?: number;
  },
): Promise<boolean> {
  const chainHex = `0x${(params.chainId ?? walletClient.chain?.id ?? APP_CONFIG.chainId).toString(16)}`;
  let bundleRes: unknown;
  try {
    bundleRes = await walletClient.request({
      method: "wallet_sendCalls",
      params: [
        {
          version: "1.0",
          chainId: chainHex,
          from: params.from,
          calls: params.calls.map(({ to, data, value }) => ({
            to,
            data,
            ...(value !== undefined && value > 0n ? { value: `0x${value.toString(16)}` } : {}),
          })),
        },
      ],
    } as never);
  } catch (err) {
    if (extractRpcErrorCode(err) === 4001) throw err;
    return false;
  }

  const bundleId =
    typeof bundleRes === "string"
      ? bundleRes
      : bundleRes &&
          typeof bundleRes === "object" &&
          typeof (bundleRes as { id?: unknown }).id === "string"
        ? (bundleRes as { id: string }).id
        : null;

  const maxAttempts = params.maxPollAttempts ?? 20;
  const intervalMs = params.pollIntervalMs ?? 1500;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0 && intervalMs > 0) {
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    if (bundleId) {
      try {
        const statusRes = (await walletClient.request({
          method: "wallet_getCallsStatus",
          params: [bundleId],
        } as never)) as {
          status?: string | number;
          receipts?: Array<{ status?: string }>;
        } | null;
        const st = statusRes?.status;
        if (st === "CONFIRMED" || st === 200) {
          if (statusRes?.receipts?.some((r) => r.status === "0x0")) {
            throw new Error("Batched transaction reverted on-chain.");
          }
          return true;
        }
        if (st === "FAILED" || (typeof st === "number" && st >= 400)) {
          throw new Error("Batched transaction failed.");
        }
      } catch (statusErr) {
        if (
          statusErr instanceof Error &&
          /batched transaction (reverted|failed)/i.test(statusErr.message)
        ) {
          throw statusErr;
        }
        // Wallet doesn't support wallet_getCallsStatus — fall through to on-chain condition poll
      }
    }
    if (params.isSettled) {
      const done = await params.isSettled().catch(() => false);
      if (done) return true;
    }
  }
  return true;
}

export function parseChainId(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isInteger(raw) && raw > 0) return raw;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const parsed = trimmed.startsWith("0x")
    ? Number.parseInt(trimmed, 16)
    : Number.parseInt(trimmed, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export interface ChainSwitchResult {
  ok: boolean;
  chainId: number | null;
  account?: Address | null;
  error: string | null;
}

/**
 * Switches an EIP-1193 wallet provider to the target chain:
 * - Only falls back to wallet_addEthereumChain on 4902 / unrecognized-chain (never on 4001 reject or -32002).
 * - Auto-recovers from MetaMask Mobile's stale CAIP-25 `Invalid merged permissions for subject` error by
 *   revoking the corrupted site permission (`wallet_revokePermissions`), re-binding accounts (`eth_requestAccounts`),
 *   and retrying the chain switch once cleanly.
 * - Re-reads eth_chainId after switching so wallets that don't emit chainChanged immediately still sync state.
 * - Never throws an unhandled rejection.
 */
export async function switchProviderToChain(
  provider: Pick<EIP1193Provider, "request">,
  targetChain: Pick<Chain, "id" | "name" | "nativeCurrency">,
  rpcUrl = APP_CONFIG.rpcUrl,
  explorerBase = APP_CONFIG.explorerBase,
): Promise<ChainSwitchResult> {
  const targetHex = `0x${targetChain.id.toString(16)}`;
  let recoveredAccount: Address | null | undefined;

  const verifyChain = async (): Promise<ChainSwitchResult> => {
    try {
      const probed = parseChainId(await provider.request({ method: "eth_chainId" }));
      if (probed !== null && probed !== targetChain.id) {
        return {
          ok: false,
          chainId: probed,
          ...(recoveredAccount !== undefined ? { account: recoveredAccount } : {}),
          error: `Switch wallet to ${targetChain.name} to continue.`,
        };
      }
      return {
        ok: true,
        chainId: probed ?? targetChain.id,
        ...(recoveredAccount !== undefined ? { account: recoveredAccount } : {}),
        error: null,
      };
    } catch {
      return {
        ok: true,
        chainId: targetChain.id,
        ...(recoveredAccount !== undefined ? { account: recoveredAccount } : {}),
        error: null,
      };
    }
  };

  const attemptSwitchOrAdd = async (allowPermissionReset: boolean): Promise<ChainSwitchResult> => {
    try {
      await provider.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: targetHex }],
      });
      return await verifyChain();
    } catch (err) {
      const code = extractRpcErrorCode(err);
      const rawMsg = extractRpcErrorMessage(err) ?? "";
      if (code === 4001) {
        return {
          ok: false,
          chainId: null,
          ...(recoveredAccount !== undefined ? { account: recoveredAccount } : {}),
          error: "Network switch cancelled.",
        };
      }

      // MetaMask Mobile throws `Invalid merged permissions for subject "<origin>"` when a previously
      // granted CAIP-25 scope (e.g. a deleted custom network) poisons incremental chain updates.
      // Revoking `eth_accounts` wipes the stale `endowment:caip25` entry so re-auth + switch succeeds.
      const isMergedPermissionError = /invalid merged permissions/i.test(rawMsg);
      if (isMergedPermissionError && allowPermissionReset) {
        try {
          await provider.request({
            method: "wallet_revokePermissions",
            params: [{ eth_accounts: {} }],
          });
          const accs = (await provider.request({ method: "eth_requestAccounts" })) as string[];
          if (Array.isArray(accs) && accs[0]) {
            recoveredAccount = accs[0] as Address;
          }
          return await attemptSwitchOrAdd(false);
        } catch (resetErr) {
          const resetCode = extractRpcErrorCode(resetErr);
          return {
            ok: false,
            chainId: null,
            error:
              resetCode === 4001
                ? "Network switch cancelled."
                : "Wallet permissions out of sync — disconnect this site in MetaMask Connected Sites, reload, and reconnect.",
          };
        }
      }

      const isUnaddedChain =
        code === 4902 ||
        /unrecognized chain|wallet_addethereumchain|chain.*not.*added|unknown chain/i.test(
          rawMsg,
        ) ||
        (code === -32603 &&
          !isMergedPermissionError &&
          (!rawMsg || /^internal json-rpc error\.?$/i.test(rawMsg)));

      if (isUnaddedChain) {
        try {
          await provider.request({
            method: "wallet_addEthereumChain",
            params: [
              {
                chainId: targetHex,
                chainName: targetChain.name,
                nativeCurrency: targetChain.nativeCurrency,
                rpcUrls: [rpcUrl],
                blockExplorerUrls: [explorerBase],
              },
            ],
          });
          const afterAdd = await verifyChain();
          if (afterAdd.ok) return afterAdd;
          // Some mobile wallets add the chain without auto-switching; issue one follow-up switch
          try {
            await provider.request({
              method: "wallet_switchEthereumChain",
              params: [{ chainId: targetHex }],
            });
          } catch {
            // Let verifyChain report the actual current chainId below
          }
          return await verifyChain();
        } catch (addErr) {
          const addCode = extractRpcErrorCode(addErr);
          return {
            ok: false,
            chainId: null,
            ...(recoveredAccount !== undefined ? { account: recoveredAccount } : {}),
            error:
              addCode === 4001
                ? "Network switch cancelled."
                : (extractRpcErrorMessage(addErr) ?? `Failed to add ${targetChain.name}.`),
          };
        }
      }

      return {
        ok: false,
        chainId: null,
        ...(recoveredAccount !== undefined ? { account: recoveredAccount } : {}),
        error: isMergedPermissionError
          ? "Wallet permissions out of sync — disconnect this site in MetaMask Connected Sites, reload, and reconnect."
          : rawMsg || `Failed to switch to ${targetChain.name}.`,
      };
    }
  };

  return await attemptSwitchOrAdd(true);
}
