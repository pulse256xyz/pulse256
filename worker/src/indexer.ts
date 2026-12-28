import {
  type Address,
  createPublicClient,
  fallback,
  formatUnits,
  http,
  parseAbi,
  parseAbiItem,
} from "viem";
import type { Env, EpochHistoryPoint, SupplyResponse, TelemetryResponse } from "./types";

export const PULSE_TOKEN_ABI = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "function MAX_SUPPLY() view returns (uint256)",
  "function BURN_ADDRESS() view returns (address)",
  "function effectiveCap() view returns (uint256)",
  "function totalBurned() view returns (uint256)",
  "function treasury() view returns (address)",
  "function feeConverter() view returns (address)",
  "function GENESIS_TARGET_ETH() view returns (uint256)",
  "function MIN_GENESIS_DEPOSIT() view returns (uint256)",
  "function MAX_GENESIS_DEPOSIT() view returns (uint256)",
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
  "function getReferralStats(address) view returns (address referrer, uint16 genesisInvites, uint32 totalInvites, uint256 earnedPulse, uint256 savedFeePulse)",
  "function lpPool() view returns (address)",
  "function lpFee() view returns (uint24)",
  "function burnedLpTokenId() view returns (uint256)",
  "function miningStartEpoch() view returns (uint64)",
  "function currentEpoch() view returns (uint64)",
  "function lastFinalizedEpoch() view returns (uint64)",
  "function isMiner(address) view returns (bool)",
  "function minerIdOf(address) view returns (uint64)",
  "function miners(uint64) view returns (address owner, bytes32 vaultHash, uint64 lastPulseEpoch, uint16 streak, uint64 pendingBalanceEpoch, uint256 pendingBalanceDelta)",
  "function genesisEntries(address) view returns (bytes32 vaultHash, uint96 ethDeposited, bool claimed, bool refunded)",
  "function epochs(uint64) view returns (bool finalized, uint64 activeCount, uint64 streakSum, uint256 totalWeight, uint256 emission, uint256 feeReward, uint256 perHumanBonus, uint256 hashPowerEmission, uint256 burned, int256 netMinerInflow)",
  "function carryoverFeePool() view returns (uint256)",
  "function userEpochWeight(uint64, uint64) view returns (uint256)",
  "function previewEpochReward(uint64, uint64) view returns (uint256 emissionReward, uint256 feeReward)",
  "function getGlobalTelemetry() view returns ((uint256 circulatingSupply, uint256 totalBurned, uint256 effectiveCap, uint256 remainingReserve, uint256 totalMinerSupply, uint64 totalMinerCount, uint64 currentEpoch, uint64 activeMinersToday, uint64 dormantMinersToday, uint256 averageStreakBps, uint256 currentExitFeeBps, uint256 minMinerHold, uint256 lastFinalizedEmission, uint256 lastFinalizedFeeReward, uint256 burnedToday, int256 netMinerInflowToday, uint256 pendingNextEpochFeePool))",
]);

export const FEE_CONVERTER_ABI = parseAbi([
  "function pool() view returns (address)",
  "function totalPulseConverted() view returns (uint256)",
  "function totalEthSent() view returns (uint256)",
  "function previewFlush() view returns (uint256 swapAmount, uint256 minEthOut, int24 twapTick, bool ready)",
]);

const PULSED_EVENT = parseAbiItem(
  "event Pulsed(address indexed miner, uint64 indexed minerId, uint64 indexed epoch, uint256 weight, uint16 streak)",
);
const COMPOUNDED_EVENT = parseAbiItem(
  "event RewardsCompounded(address indexed miner, uint64 indexed minerId, uint256 emissionReward, uint256 feeReward)",
);
const EXITED_EVENT = parseAbiItem(
  "event SwitchedToTrader(address indexed account, uint64 indexed minerId, uint256 claimedRewards, uint256 grossExitBalance, uint256 exitFeeBps, uint256 feeAmount, uint256 netTraderAmount)",
);

const MAX_SUPPLY_NUM = 21_000_000;
const WEI_DIVISOR = 1e18;

export const RPC_BATCH_CONFIG = { batchSize: 100, wait: 10 } as const;
export const RPC_CHUNK_SIZE = 100;
export const D1_IN_CHUNK_SIZE = 90;
export const D1_PAIR_CHUNK_SIZE = 45;
export const INDEXED_FROM_EPOCH_KEY = "indexed_from_epoch";

export function parseRpcUrls(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((u) => u.trim())
    .filter(Boolean);
}

export function resolveRpcUrls(env: Pick<Env, "BASE_RPC_PRIMARY_URL" | "BASE_RPC_URL">): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const u of [...parseRpcUrls(env.BASE_RPC_PRIMARY_URL), ...parseRpcUrls(env.BASE_RPC_URL)]) {
    if (!seen.has(u)) {
      seen.add(u);
      out.push(u);
    }
  }
  return out;
}

export function createRpcClient(env: Env) {
  const urls = resolveRpcUrls(env);
  const transport =
    urls.length > 1
      ? fallback(
          urls.map((u) => http(u, { batch: RPC_BATCH_CONFIG, retryCount: 1, timeout: 10_000 })),
          { rank: false },
        )
      : http(urls[0] ?? env.BASE_RPC_URL, { batch: RPC_BATCH_CONFIG });
  return createPublicClient({ transport });
}

function weiToFloat(wei: bigint): number {
  return Number(wei) / WEI_DIVISOR;
}

export function isConfiguredAddress(addr: string | undefined): addr is Address {
  return (
    typeof addr === "string" &&
    /^0x[0-9a-fA-F]{40}$/.test(addr) &&
    addr !== "0x0000000000000000000000000000000000000000"
  );
}

/** Parses an optional off-chain Genesis target Unix timestamp (seconds). */
export function parseGenesisTargetTs(raw: string | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^\d{9,12}$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

/** Builds pre-launch telemetry driven by GENESIS_TARGET_TS before PulseToken is deployed. */
export function buildPreLaunchTelemetry(
  env: Env,
  targetTs: number,
  nowMs = Date.now(),
): TelemetryResponse {
  const nowSec = Math.floor(nowMs / 1000);
  const currentEpoch = Math.floor(nowSec / 86400);
  const zeroAddr = "0x0000000000000000000000000000000000000000";
  return {
    source: "fallback",
    capturedAt: nowMs,
    chainId: Number(env.CHAIN_ID || "8453"),
    pulseTokenAddress: env.PULSE_TOKEN_ADDRESS || zeroAddr,
    feeConverterAddress: env.FEE_CONVERTER_ADDRESS || zeroAddr,
    genesis: {
      start: targetTs,
      end: targetTs + 7 * 86400,
      maxEnd: targetTs + 7 * 86400,
      targetHitAt: 0,
      finalized: false,
      failed: false,
      totalParticipants: 0,
      totalEth: "0",
      targetEth: (2n * 10n ** 18n).toString(),
      minDeposit: (10n ** 16n).toString(),
      maxDeposit: (10n ** 17n).toString(),
      fillBps: 0,
      lpPool: zeroAddr,
      lpFee: 3000,
      burnedLpTokenId: "0",
    },
    supply: {
      maxSupply: (21_000_000n * 10n ** 18n).toString(),
      circulating: "0",
      percentMined: 0,
      permanentlyBurned: "0",
      effectiveCap: (21_000_000n * 10n ** 18n).toString(),
      remainingReserve: (20_800_000n * 10n ** 18n).toString(),
      minerSupply: "0",
      liquidTraderSupply: "0",
      minerHoldRatioPct: 0,
    },
    inflation: {
      dailyGrossEmission: (39_499n * 10n ** 18n).toString(),
      dailyBurned: "0",
      netAnnualizedInflationPct: 0,
      isNetDeflationary: false,
      stockToFlow: 0,
      nextDecayEpoch: currentEpoch + 1,
      secondsUntilNextEpoch: (currentEpoch + 1) * 86400 - nowSec,
    },
    yield: {
      emissionApyPct: 0,
      realFeeApyPct: 0,
      liveExitTaxBps: 800,
      liveExitTaxPct: 8,
      pendingNextEpochFeePool: "0",
      lastFinalizedFeeReward: "0",
    },
    network: {
      currentEpoch,
      totalMiners: 0,
      activeNodes24h: 0,
      dormantMiners: 0,
      averageStreakDays: 0,
      averageStreakMultiplier: 1,
      netMinerInflow24h: "0",
      minMinerHold: (100n * 10n ** 18n).toString(),
    },
    converter: {
      pulseBalance: "0",
      totalPulseConverted: "0",
      totalEthSent: "0",
      readyToFlush: false,
      nextFlushChunk: "0",
    },
  };
}

/**
 * Shared recent closed-epoch scanner: always covers closed days <= min(lastPulseEpoch, nowEpoch - 1)
 * even when the miner already pulsed today (lastPulseEpoch === nowEpoch).
 */
export function collectRecentClosedEpochs(
  lastPulseEpoch: number,
  nowEpoch: number,
  lookbackDays = 30,
): number[] {
  if (lastPulseEpoch <= 0 || nowEpoch <= 1) return [];
  const endScan = Math.min(lastPulseEpoch, nowEpoch - 1);
  if (endScan < 1) return [];
  const startScan = Math.max(1, endScan - lookbackDays);
  const epochs: number[] = [];
  for (let ep = startScan; ep <= endScan; ep++) {
    epochs.push(ep);
  }
  return epochs;
}

/**
 * Shared full closed-epoch scanner: covers every closed day from miningStartEpoch through
 * min(lastPulseEpoch, nowEpoch - 1) so multi-year or cold-D1 lookups never truncate unclaimed rewards.
 */
export function collectClosedEpochsInRange(
  miningStartEpoch: number,
  lastPulseEpoch: number,
  nowEpoch: number,
  fallbackLookbackDays = 30,
): number[] {
  if (lastPulseEpoch <= 0 || nowEpoch <= 1) return [];
  const endScan = Math.min(lastPulseEpoch, nowEpoch - 1);
  if (endScan < 1) return [];
  if (miningStartEpoch > 0 && endScan < miningStartEpoch) return [];
  const startScan =
    miningStartEpoch > 0 ? miningStartEpoch : Math.max(1, endScan - fallbackLookbackDays);
  const epochs: number[] = [];
  for (let ep = startScan; ep <= endScan; ep++) {
    epochs.push(ep);
  }
  return epochs;
}

/**
 * Builds chunked D1 UPDATE statements marking (miner_id, epoch) pairs claimed while staying
 * strictly under Cloudflare D1's 100-bind-parameter and 50-query/invocation Free-tier limits.
 */
export function buildMarkClaimedStatements(
  db: D1Database,
  pairs: Array<{ mId: number; ep: number }>,
): D1PreparedStatement[] {
  if (pairs.length === 0) return [];
  const stmts: D1PreparedStatement[] = [];
  const uniqueMiners = new Set(pairs.map((p) => p.mId));

  if (uniqueMiners.size === 1) {
    const mId = pairs[0]?.mId;
    if (mId === undefined) return [];
    const epochs = pairs.map((p) => p.ep);
    for (let offset = 0; offset < epochs.length; offset += D1_IN_CHUNK_SIZE) {
      const chunk = epochs.slice(offset, offset + D1_IN_CHUNK_SIZE);
      const placeholders = chunk.map(() => "?").join(", ");
      stmts.push(
        db
          .prepare(
            `UPDATE miner_epochs SET claimed = 1 WHERE miner_id = ? AND epoch IN (${placeholders})`,
          )
          .bind(mId, ...chunk),
      );
    }
    return stmts;
  }

  for (let offset = 0; offset < pairs.length; offset += D1_PAIR_CHUNK_SIZE) {
    const chunk = pairs.slice(offset, offset + D1_PAIR_CHUNK_SIZE);
    const clauses = chunk.map(() => "(miner_id = ? AND epoch = ?)").join(" OR ");
    const binds: number[] = [];
    for (const item of chunk) {
      binds.push(item.mId, item.ep);
    }
    stmts.push(db.prepare(`UPDATE miner_epochs SET claimed = 1 WHERE ${clauses}`).bind(...binds));
  }
  return stmts;
}

const TELEMETRY_CACHE_KEY = "latest_telemetry_json";
const TELEMETRY_CACHE_TTL_MS = 90_000;
const SNAPSHOT_RETENTION_MS = 24 * 60 * 60 * 1000;

export async function readCachedTelemetry(
  env: Env,
  nowMs = Date.now(),
): Promise<TelemetryResponse | null> {
  const row = await env.DB.prepare("SELECT value FROM indexer_meta WHERE key = ?")
    .bind(TELEMETRY_CACHE_KEY)
    .first<{ value: string }>();
  if (!row?.value) return null;

  try {
    const parsed = JSON.parse(row.value) as TelemetryResponse;
    if (
      !parsed ||
      typeof parsed.capturedAt !== "number" ||
      typeof parsed.genesis?.fillBps !== "number" ||
      nowMs - parsed.capturedAt > TELEMETRY_CACHE_TTL_MS ||
      parsed.pulseTokenAddress.toLowerCase() !== env.PULSE_TOKEN_ADDRESS.toLowerCase()
    ) {
      return null;
    }
    const nowSec = Math.floor(nowMs / 1000);
    const nextEpochStart = (parsed.network.currentEpoch + 1) * 86400;
    const rawSecondsLeft = nextEpochStart - nowSec;
    const secondsUntilNextEpoch =
      rawSecondsLeft > 86400 ? rawSecondsLeft % 86400 : Math.max(0, rawSecondsLeft);
    return {
      ...parsed,
      source: "d1",
      inflation: {
        ...parsed.inflation,
        secondsUntilNextEpoch,
      },
    };
  } catch {
    return null;
  }
}

export async function writeCachedTelemetry(env: Env, telemetry: TelemetryResponse): Promise<void> {
  const payload = JSON.stringify({ ...telemetry, source: "d1" });
  await env.DB.prepare(
    `INSERT INTO indexer_meta (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  )
    .bind(TELEMETRY_CACHE_KEY, payload)
    .run();
}

/**
 * Computes economist-grade derived telemetry (inflation, S2F, Emission APY, Real Fee APY, Hold Ratio)
 * from raw on-chain uint256 figures.
 */
export function buildTelemetryResponse(params: {
  source: "d1" | "rpc";
  capturedAt: number;
  chainId: number;
  pulseTokenAddress: string;
  feeConverterAddress: string;
  genesis: TelemetryResponse["genesis"];
  raw: {
    circulatingSupply: bigint;
    totalBurned: bigint;
    effectiveCap: bigint;
    remainingReserve: bigint;
    totalMinerSupply: bigint;
    totalMinerCount: number;
    currentEpoch: number;
    activeMinersToday: number;
    dormantMinersToday: number;
    averageStreakBps: number;
    currentExitFeeBps: number;
    minMinerHold: bigint;
    lastFinalizedEmission: bigint;
    lastFinalizedFeeReward: bigint;
    burnedToday: bigint;
    netMinerInflowToday: bigint;
    pendingNextEpochFeePool: bigint;
  };
  converter: {
    pulseBalance: bigint;
    totalPulseConverted: bigint;
    totalEthSent: bigint;
    readyToFlush: boolean;
    nextFlushChunk: bigint;
  };
}): TelemetryResponse {
  const { raw, genesis, converter } = params;
  const circFloat = weiToFloat(raw.circulatingSupply);
  const burnedFloat = weiToFloat(raw.totalBurned);
  const minerFloat = weiToFloat(raw.totalMinerSupply);
  const liquidSupply =
    raw.circulatingSupply > raw.totalMinerSupply
      ? raw.circulatingSupply - raw.totalMinerSupply
      : 0n;

  const totalMinedFloat = circFloat + burnedFloat;
  const percentMined = Math.min(100, (totalMinedFloat / MAX_SUPPLY_NUM) * 100);
  const minerHoldRatioPct = circFloat > 0 ? Math.min(100, (minerFloat / circFloat) * 100) : 0;

  const dailyEmitFloat = weiToFloat(raw.lastFinalizedEmission);
  const dailyBurnFloat = weiToFloat(raw.burnedToday);
  const netDailySupplyDelta = dailyEmitFloat - dailyBurnFloat;
  const netAnnualizedInflationPct =
    circFloat > 0 ? ((netDailySupplyDelta * 365) / circFloat) * 100 : 0;
  const isNetDeflationary = dailyBurnFloat > dailyEmitFloat;

  const annualizedFlow = dailyEmitFloat * 365;
  const stockToFlow = annualizedFlow > 0 ? circFloat / annualizedFlow : 0;

  const feeFloat = weiToFloat(
    raw.lastFinalizedFeeReward > 0n ? raw.lastFinalizedFeeReward : raw.pendingNextEpochFeePool,
  );
  const emissionApyPct = minerFloat > 0 ? ((dailyEmitFloat * 365) / minerFloat) * 100 : 0;
  const realFeeApyPct = minerFloat > 0 ? ((feeFloat * 365) / minerFloat) * 100 : 0;

  const avgStreakMultiplier = raw.averageStreakBps > 0 ? raw.averageStreakBps / 10_000 : 1;
  const averageStreakDays =
    raw.averageStreakBps >= 10_000 ? 1 + (raw.averageStreakBps - 10_000) / 500 : 0;

  const nowSec = Math.floor(params.capturedAt / 1000);
  const nextEpochStart = (raw.currentEpoch + 1) * 86400;
  const rawSecondsLeft = nextEpochStart - nowSec;
  const secondsUntilNextEpoch =
    rawSecondsLeft > 86400 ? rawSecondsLeft % 86400 : Math.max(0, rawSecondsLeft);

  return {
    source: params.source,
    capturedAt: params.capturedAt,
    chainId: params.chainId,
    pulseTokenAddress: params.pulseTokenAddress,
    feeConverterAddress: params.feeConverterAddress,
    genesis,
    supply: {
      maxSupply: (21_000_000n * 10n ** 18n).toString(),
      circulating: raw.circulatingSupply.toString(),
      percentMined: Number(percentMined.toFixed(4)),
      permanentlyBurned: raw.totalBurned.toString(),
      effectiveCap: raw.effectiveCap.toString(),
      remainingReserve: raw.remainingReserve.toString(),
      minerSupply: raw.totalMinerSupply.toString(),
      liquidTraderSupply: liquidSupply.toString(),
      minerHoldRatioPct: Number(minerHoldRatioPct.toFixed(2)),
    },
    inflation: {
      dailyGrossEmission: raw.lastFinalizedEmission.toString(),
      dailyBurned: raw.burnedToday.toString(),
      netAnnualizedInflationPct: Number(netAnnualizedInflationPct.toFixed(2)),
      isNetDeflationary,
      stockToFlow: Number(stockToFlow.toFixed(2)),
      nextDecayEpoch: raw.currentEpoch + 1,
      secondsUntilNextEpoch,
    },
    yield: {
      emissionApyPct: Number(emissionApyPct.toFixed(2)),
      realFeeApyPct: Number(realFeeApyPct.toFixed(2)),
      liveExitTaxBps: raw.currentExitFeeBps,
      liveExitTaxPct: Number((raw.currentExitFeeBps / 100).toFixed(2)),
      pendingNextEpochFeePool: raw.pendingNextEpochFeePool.toString(),
      lastFinalizedFeeReward: raw.lastFinalizedFeeReward.toString(),
    },
    network: {
      currentEpoch: raw.currentEpoch,
      totalMiners: raw.totalMinerCount,
      activeNodes24h: raw.activeMinersToday,
      dormantMiners: raw.dormantMinersToday,
      averageStreakDays: Number(averageStreakDays.toFixed(2)),
      averageStreakMultiplier: Number(avgStreakMultiplier.toFixed(2)),
      netMinerInflow24h: raw.netMinerInflowToday.toString(),
      minMinerHold: raw.minMinerHold.toString(),
    },
    converter: {
      pulseBalance: converter.pulseBalance.toString(),
      totalPulseConverted: converter.totalPulseConverted.toString(),
      totalEthSent: converter.totalEthSent.toString(),
      readyToFlush: converter.readyToFlush,
      nextFlushChunk: converter.nextFlushChunk.toString(),
    },
  };
}

/**
 * Fetches live contract state via RPC (used both by the 1-min cron indexer and cold-start reads).
 */
export async function fetchLiveChainState(env: Env): Promise<{
  blockNumber: bigint;
  lastFinalizedEpoch: number;
  telemetry: TelemetryResponse;
}> {
  if (!isConfiguredAddress(env.PULSE_TOKEN_ADDRESS)) {
    throw new Error("PULSE_TOKEN_ADDRESS is not configured");
  }

  const client = createRpcClient(env);
  const tokenAddr = env.PULSE_TOKEN_ADDRESS;
  const converterAddr = isConfiguredAddress(env.FEE_CONVERTER_ADDRESS)
    ? env.FEE_CONVERTER_ADDRESS
    : undefined;

  const [
    blockNumber,
    globalTel,
    genesisStart,
    genesisEnd,
    genesisMaxEnd,
    genesisTargetHitAt,
    genesisFinalized,
    genesisFailed,
    totalGenesisParticipants,
    totalGenesisEth,
    genesisFillBps,
    targetEth,
    minDeposit,
    maxDeposit,
    lpPool,
    lpFee,
    burnedLpTokenId,
    lastFinalizedEp,
  ] = await Promise.all([
    client.getBlockNumber(),
    client.readContract({
      address: tokenAddr,
      abi: PULSE_TOKEN_ABI,
      functionName: "getGlobalTelemetry",
    }),
    client.readContract({ address: tokenAddr, abi: PULSE_TOKEN_ABI, functionName: "genesisStart" }),
    client.readContract({ address: tokenAddr, abi: PULSE_TOKEN_ABI, functionName: "genesisEnd" }),
    client.readContract({
      address: tokenAddr,
      abi: PULSE_TOKEN_ABI,
      functionName: "genesisMaxEnd",
    }),
    client.readContract({
      address: tokenAddr,
      abi: PULSE_TOKEN_ABI,
      functionName: "genesisTargetHitAt",
    }),
    client.readContract({
      address: tokenAddr,
      abi: PULSE_TOKEN_ABI,
      functionName: "genesisFinalized",
    }),
    client.readContract({
      address: tokenAddr,
      abi: PULSE_TOKEN_ABI,
      functionName: "genesisFailed",
    }),
    client.readContract({
      address: tokenAddr,
      abi: PULSE_TOKEN_ABI,
      functionName: "totalGenesisParticipants",
    }),
    client.readContract({
      address: tokenAddr,
      abi: PULSE_TOKEN_ABI,
      functionName: "totalGenesisEth",
    }),
    client.readContract({
      address: tokenAddr,
      abi: PULSE_TOKEN_ABI,
      functionName: "genesisFillBps",
    }),
    client.readContract({
      address: tokenAddr,
      abi: PULSE_TOKEN_ABI,
      functionName: "GENESIS_TARGET_ETH",
    }),
    client.readContract({
      address: tokenAddr,
      abi: PULSE_TOKEN_ABI,
      functionName: "MIN_GENESIS_DEPOSIT",
    }),
    client.readContract({
      address: tokenAddr,
      abi: PULSE_TOKEN_ABI,
      functionName: "MAX_GENESIS_DEPOSIT",
    }),
    client.readContract({ address: tokenAddr, abi: PULSE_TOKEN_ABI, functionName: "lpPool" }),
    client.readContract({ address: tokenAddr, abi: PULSE_TOKEN_ABI, functionName: "lpFee" }),
    client.readContract({
      address: tokenAddr,
      abi: PULSE_TOKEN_ABI,
      functionName: "burnedLpTokenId",
    }),
    client.readContract({
      address: tokenAddr,
      abi: PULSE_TOKEN_ABI,
      functionName: "lastFinalizedEpoch",
    }),
  ]);

  let convPulseBal = 0n;
  let convPulseConverted = 0n;
  let convEthSent = 0n;
  let convReady = false;
  let convNextChunk = 0n;

  if (converterAddr) {
    const [bal, converted, ethSent, preview] = await Promise.all([
      client.readContract({
        address: tokenAddr,
        abi: PULSE_TOKEN_ABI,
        functionName: "balanceOf",
        args: [converterAddr],
      }),
      client.readContract({
        address: converterAddr,
        abi: FEE_CONVERTER_ABI,
        functionName: "totalPulseConverted",
      }),
      client.readContract({
        address: converterAddr,
        abi: FEE_CONVERTER_ABI,
        functionName: "totalEthSent",
      }),
      client.readContract({
        address: converterAddr,
        abi: FEE_CONVERTER_ABI,
        functionName: "previewFlush",
      }),
    ]);
    convPulseBal = bal;
    convPulseConverted = converted;
    convEthSent = ethSent;
    convNextChunk = preview[0];
    convReady = preview[3];
  }

  const telemetry = buildTelemetryResponse({
    source: "rpc",
    capturedAt: Date.now(),
    chainId: Number(env.CHAIN_ID || "8453"),
    pulseTokenAddress: tokenAddr,
    feeConverterAddress: converterAddr ?? "0x0000000000000000000000000000000000000000",
    genesis: {
      start: Number(genesisStart),
      end: Number(genesisEnd),
      maxEnd: Number(genesisMaxEnd),
      targetHitAt: Number(genesisTargetHitAt),
      finalized: genesisFinalized,
      failed: genesisFailed,
      totalParticipants: Number(totalGenesisParticipants),
      totalEth: totalGenesisEth.toString(),
      targetEth: targetEth.toString(),
      minDeposit: minDeposit.toString(),
      maxDeposit: maxDeposit.toString(),
      fillBps: Number(genesisFillBps),
      lpPool,
      lpFee: Number(lpFee) || 3000,
      burnedLpTokenId: burnedLpTokenId.toString(),
    },
    raw: {
      circulatingSupply: globalTel.circulatingSupply,
      totalBurned: globalTel.totalBurned,
      effectiveCap: globalTel.effectiveCap,
      remainingReserve: globalTel.remainingReserve,
      totalMinerSupply: globalTel.totalMinerSupply,
      totalMinerCount: Number(globalTel.totalMinerCount),
      currentEpoch: Number(globalTel.currentEpoch),
      activeMinersToday: Number(globalTel.activeMinersToday),
      dormantMinersToday: Number(globalTel.dormantMinersToday),
      averageStreakBps: Number(globalTel.averageStreakBps),
      currentExitFeeBps: Number(globalTel.currentExitFeeBps),
      minMinerHold: globalTel.minMinerHold,
      lastFinalizedEmission: globalTel.lastFinalizedEmission,
      lastFinalizedFeeReward: globalTel.lastFinalizedFeeReward,
      burnedToday: globalTel.burnedToday,
      netMinerInflowToday: globalTel.netMinerInflowToday,
      pendingNextEpochFeePool: globalTel.pendingNextEpochFeePool,
    },
    converter: {
      pulseBalance: convPulseBal,
      totalPulseConverted: convPulseConverted,
      totalEthSent: convEthSent,
      readyToFlush: convReady,
      nextFlushChunk: convNextChunk,
    },
  });

  return { blockNumber, lastFinalizedEpoch: Number(lastFinalizedEp), telemetry };
}

/**
 * Pure BigInt supply calculator for CoinGecko / CoinMarketCap / DexScreener supply endpoints.
 * Deducts protocol-held non-circulating balances (contract fee escrow, ProtocolFeeConverter,
 * treasury) and any voluntary 0xdead burns with exact 18-decimal precision and zero underflow.
 * Miner Mode balances remain circulating (no time-lock; exitable anytime via switchToTrader).
 */
export function computeSupplySnapshot(params: {
  chainId: number;
  capturedAt: number;
  tokenAddress: string;
  feeConverterAddress: string;
  treasuryAddress: string;
  deadAddress: string;
  totalSupplyWei: bigint;
  totalBurnedWei: bigint;
  effectiveCapWei: bigint;
  maxSupplyWei: bigint;
  contractEscrowWei: bigint;
  feeConverterWei: bigint;
  treasuryWei: bigint;
  deadBalanceWei: bigint;
}): SupplyResponse {
  const effectiveTotalWei =
    params.totalSupplyWei > params.deadBalanceWei
      ? params.totalSupplyWei - params.deadBalanceWei
      : 0n;
  const burnedTotalWei = params.totalBurnedWei + params.deadBalanceWei;
  const effectiveMaxWei =
    params.effectiveCapWei > params.deadBalanceWei
      ? params.effectiveCapWei - params.deadBalanceWei
      : 0n;

  // Deduplicate excluded addresses by lowercase address so no balance can ever be double-subtracted.
  const deadLower = params.deadAddress.toLowerCase();
  const seen = new Set<string>([deadLower]);
  let nonCirculatingWei = 0n;
  const excludedBuckets: Array<[string, bigint]> = [
    [params.tokenAddress, params.contractEscrowWei],
    [params.feeConverterAddress, params.feeConverterWei],
    [params.treasuryAddress, params.treasuryWei],
  ];
  for (const [addr, bal] of excludedBuckets) {
    const key = addr.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    nonCirculatingWei += bal;
  }

  const circulatingWei =
    effectiveTotalWei > nonCirculatingWei ? effectiveTotalWei - nonCirculatingWei : 0n;

  return {
    circulating_supply: formatUnits(circulatingWei, 18),
    total_supply: formatUnits(effectiveTotalWei, 18),
    max_supply: formatUnits(effectiveMaxWei, 18),
    burned_supply: formatUnits(burnedTotalWei, 18),
    hard_cap: formatUnits(params.maxSupplyWei, 18),
    excluded: {
      contract_fee_escrow: formatUnits(params.contractEscrowWei, 18),
      fee_converter: formatUnits(params.feeConverterWei, 18),
      treasury: formatUnits(params.treasuryWei, 18),
      dead_address: formatUnits(params.deadBalanceWei, 18),
    },
    addresses: {
      token: params.tokenAddress,
      fee_converter: params.feeConverterAddress,
      treasury: params.treasuryAddress,
      dead_address: params.deadAddress,
    },
    decimals: 18,
    chain_id: params.chainId,
    captured_at: params.capturedAt,
  };
}

/**
 * Fetches live supply breakdown directly from PulseToken on-chain (source of truth for
 * CoinGecko JSON `/api/supply` and CoinMarketCap plain-text `/api/supply/*` feeds).
 */
export async function fetchLiveSupply(env: Env): Promise<SupplyResponse> {
  if (!isConfiguredAddress(env.PULSE_TOKEN_ADDRESS)) {
    throw new Error("PULSE_TOKEN_ADDRESS is not configured");
  }

  const client = createRpcClient(env);
  const tokenAddr = env.PULSE_TOKEN_ADDRESS;

  const [
    totalSupplyWei,
    totalBurnedWei,
    effectiveCapWei,
    maxSupplyWei,
    treasuryAddr,
    feeConverterAddr,
    deadAddr,
  ] = await Promise.all([
    client.readContract({ address: tokenAddr, abi: PULSE_TOKEN_ABI, functionName: "totalSupply" }),
    client.readContract({ address: tokenAddr, abi: PULSE_TOKEN_ABI, functionName: "totalBurned" }),
    client.readContract({ address: tokenAddr, abi: PULSE_TOKEN_ABI, functionName: "effectiveCap" }),
    client.readContract({ address: tokenAddr, abi: PULSE_TOKEN_ABI, functionName: "MAX_SUPPLY" }),
    client.readContract({ address: tokenAddr, abi: PULSE_TOKEN_ABI, functionName: "treasury" }),
    client.readContract({ address: tokenAddr, abi: PULSE_TOKEN_ABI, functionName: "feeConverter" }),
    client.readContract({ address: tokenAddr, abi: PULSE_TOKEN_ABI, functionName: "BURN_ADDRESS" }),
  ]);

  const [contractEscrowWei, feeConverterWei, treasuryWei, deadBalanceWei] = await Promise.all([
    client.readContract({
      address: tokenAddr,
      abi: PULSE_TOKEN_ABI,
      functionName: "balanceOf",
      args: [tokenAddr],
    }),
    client.readContract({
      address: tokenAddr,
      abi: PULSE_TOKEN_ABI,
      functionName: "balanceOf",
      args: [feeConverterAddr],
    }),
    client.readContract({
      address: tokenAddr,
      abi: PULSE_TOKEN_ABI,
      functionName: "balanceOf",
      args: [treasuryAddr],
    }),
    client.readContract({
      address: tokenAddr,
      abi: PULSE_TOKEN_ABI,
      functionName: "balanceOf",
      args: [deadAddr],
    }),
  ]);

  return computeSupplySnapshot({
    chainId: Number(env.CHAIN_ID || "8453"),
    capturedAt: Date.now(),
    tokenAddress: tokenAddr,
    feeConverterAddress: feeConverterAddr,
    treasuryAddress: treasuryAddr,
    deadAddress: deadAddr,
    totalSupplyWei,
    totalBurnedWei,
    effectiveCapWei,
    maxSupplyWei,
    contractEscrowWei,
    feeConverterWei,
    treasuryWei,
    deadBalanceWei,
  });
}

/**
 * 1-minute Cron indexer: snapshots global monetary metrics, caches telemetry in D1, seals finalized
 * past epochs in epoch_history, prunes old snapshots, and incrementally indexes miner events.
 */
export async function runIndexerTick(
  env: Env,
): Promise<{ blockNumber: number; indexedLogs: number }> {
  if (!isConfiguredAddress(env.PULSE_TOKEN_ADDRESS)) {
    return { blockNumber: 0, indexedLogs: 0 };
  }

  const client = createRpcClient(env);
  const { blockNumber, lastFinalizedEpoch, telemetry } = await fetchLiveChainState(env);
  const nowMs = telemetry.capturedAt;
  const bn = Number(blockNumber);
  const curEpoch = telemetry.network.currentEpoch;

  // Live open epoch projected emission (0 if currently 0 active miners; sealed with exact on-chain
  // finalized emission/feeReward once the UTC day closes)
  const openDayEmission =
    telemetry.network.activeNodes24h > 0
      ? ((BigInt(telemetry.supply.remainingReserve) * 1899n) / 1_000_000n).toString()
      : "0";

  // 1. Store telemetry snapshot, cache latest telemetry for GET /api/telemetry, prune > 24h snapshots,
  //    and upsert open-epoch telemetry row
  const stmtSnapshot = env.DB.prepare(
    `INSERT INTO telemetry_snapshots (
      captured_at, block_number, epoch, circulating_supply, total_burned, effective_cap,
      remaining_reserve, miner_supply, miner_count, active_nodes, dormant_nodes,
      avg_streak_bps, exit_tax_bps, min_miner_hold, daily_emission, daily_fee_reward,
      burned_today, net_miner_inflow_today, pending_next_fee_pool
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    nowMs,
    bn,
    curEpoch,
    telemetry.supply.circulating,
    telemetry.supply.permanentlyBurned,
    telemetry.supply.effectiveCap,
    telemetry.supply.remainingReserve,
    telemetry.supply.minerSupply,
    telemetry.network.totalMiners,
    telemetry.network.activeNodes24h,
    telemetry.network.dormantMiners,
    Math.round(telemetry.network.averageStreakMultiplier * 10_000),
    telemetry.yield.liveExitTaxBps,
    telemetry.network.minMinerHold,
    telemetry.inflation.dailyGrossEmission,
    telemetry.yield.lastFinalizedFeeReward,
    telemetry.inflation.dailyBurned,
    telemetry.network.netMinerInflow24h,
    telemetry.yield.pendingNextEpochFeePool,
  );

  const stmtCacheTelemetry = env.DB.prepare(
    `INSERT INTO indexer_meta (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).bind(TELEMETRY_CACHE_KEY, JSON.stringify({ ...telemetry, source: "d1" }));

  const stmtPruneSnapshots = env.DB.prepare(
    "DELETE FROM telemetry_snapshots WHERE captured_at < ?",
  ).bind(nowMs - SNAPSHOT_RETENTION_MS);

  // Only record epoch_history rows once Genesis has finalized so pre-launch days never
  // pollute /telemetry charts with zero-supply / zero-emission baseline rows.
  const openEpochStmts: D1PreparedStatement[] = [];
  if (telemetry.genesis.finalized) {
    openEpochStmts.push(
      env.DB.prepare(
        `INSERT INTO epoch_history (
          epoch, recorded_at, circulating_supply, miner_supply, liquid_supply, total_burned,
          daily_emission, daily_burned, fee_reward, active_nodes, dormant_nodes,
          avg_streak_bps, exit_tax_bps, net_miner_inflow
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(epoch) DO UPDATE SET
          recorded_at = excluded.recorded_at,
          circulating_supply = excluded.circulating_supply,
          miner_supply = excluded.miner_supply,
          liquid_supply = excluded.liquid_supply,
          total_burned = excluded.total_burned,
          daily_emission = excluded.daily_emission,
          daily_burned = excluded.daily_burned,
          fee_reward = excluded.fee_reward,
          active_nodes = excluded.active_nodes,
          dormant_nodes = excluded.dormant_nodes,
          avg_streak_bps = excluded.avg_streak_bps,
          exit_tax_bps = excluded.exit_tax_bps,
          net_miner_inflow = excluded.net_miner_inflow`,
      ).bind(
        curEpoch,
        nowMs,
        telemetry.supply.circulating,
        telemetry.supply.minerSupply,
        telemetry.supply.liquidTraderSupply,
        telemetry.supply.permanentlyBurned,
        openDayEmission,
        telemetry.inflation.dailyBurned,
        "0",
        telemetry.network.activeNodes24h,
        telemetry.network.dormantMiners,
        Math.round(telemetry.network.averageStreakMultiplier * 10_000),
        telemetry.yield.liveExitTaxBps,
        telemetry.network.netMinerInflow24h,
      ),
    );
  }

  // 2. Seal closed past epochs from on-chain epochs(ep) so Charts #2 & #4 show exact finalized figures
  //    (never shifted by 1 day, never missing final-minute burns, exact 0 on Zero-Active days, and
  //    never synthesizing phantom rows prior to Genesis finalization)
  const closedCandidates = new Set<number>();
  const genesisEndEpoch = Math.floor(telemetry.genesis.end / 86400);
  if (telemetry.genesis.finalized) {
    if (lastFinalizedEpoch > 0 && lastFinalizedEpoch < curEpoch) {
      closedCandidates.add(lastFinalizedEpoch);
    }
    if (curEpoch > 1 && curEpoch - 1 >= genesisEndEpoch) {
      closedCandidates.add(curEpoch - 1);
    }
  }

  const sealStmts: D1PreparedStatement[] = [];
  if (closedCandidates.size > 0) {
    const epList = Array.from(closedCandidates);
    const epTuples = await Promise.all(
      epList.map((ep) =>
        client.readContract({
          address: env.PULSE_TOKEN_ADDRESS as Address,
          abi: PULSE_TOKEN_ABI,
          functionName: "epochs",
          args: [BigInt(ep)],
        }),
      ),
    );
    for (let i = 0; i < epList.length; i++) {
      const ep = epList[i];
      const ed = epTuples[i];
      if (ep === undefined || !ed) continue;
      const [finalized, activeCount, streakSum, , emission, feeReward, , , burned, netInflow] = ed;
      // Seal if finalized on-chain OR closed Zero-Active day (activeCount == 0 -> exact 0 emission/fee)
      if (!finalized && activeCount > 0n) continue;
      const activeNum = Number(activeCount);
      const avgStreakBps =
        activeNum > 0
          ? Math.round(10_000 + (Number(streakSum - activeCount) * 500) / activeNum)
          : 0;
      const dormantNum = Math.max(0, telemetry.network.totalMiners - activeNum);
      sealStmts.push(
        env.DB.prepare(
          `INSERT INTO epoch_history (
            epoch, recorded_at, circulating_supply, miner_supply, liquid_supply, total_burned,
            daily_emission, daily_burned, fee_reward, active_nodes, dormant_nodes,
            avg_streak_bps, exit_tax_bps, net_miner_inflow
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(epoch) DO UPDATE SET
            recorded_at = excluded.recorded_at,
            daily_emission = excluded.daily_emission,
            daily_burned = excluded.daily_burned,
            fee_reward = excluded.fee_reward,
            active_nodes = excluded.active_nodes,
            avg_streak_bps = excluded.avg_streak_bps,
            net_miner_inflow = excluded.net_miner_inflow`,
        ).bind(
          ep,
          nowMs,
          telemetry.supply.circulating,
          telemetry.supply.minerSupply,
          telemetry.supply.liquidTraderSupply,
          telemetry.supply.permanentlyBurned,
          emission.toString(),
          burned.toString(),
          feeReward.toString(),
          activeNum,
          dormantNum,
          avgStreakBps,
          telemetry.yield.liveExitTaxBps,
          netInflow.toString(),
        ),
      );
    }
  }

  await env.DB.batch([
    stmtSnapshot,
    stmtCacheTelemetry,
    stmtPruneSnapshots,
    ...openEpochStmts,
    ...sealStmts,
  ]);

  // 3. Incrementally index Pulsed / Compound / Exit logs for fast unclaimed-epoch lookups
  const metaRow = await env.DB.prepare(
    "SELECT value FROM indexer_meta WHERE key = 'last_indexed_block'",
  ).first<{ value: string }>();
  let lastIndexed: bigint;
  if (metaRow) {
    lastIndexed = BigInt(metaRow.value);
  } else if (env.START_BLOCK && /^\d+$/.test(env.START_BLOCK) && BigInt(env.START_BLOCK) > 0n) {
    lastIndexed = BigInt(env.START_BLOCK) - 1n;
  } else {
    lastIndexed = blockNumber > 2000n ? blockNumber - 2000n : 0n;
  }
  const fromBlock = lastIndexed + 1n;
  let indexedLogs = 0;

  if (fromBlock <= blockNumber) {
    const toBlock = blockNumber - fromBlock > 5000n ? fromBlock + 5000n : blockNumber;

    const [pulsedLogs, compoundedLogs, exitedLogs] = await Promise.all([
      client.getLogs({
        address: env.PULSE_TOKEN_ADDRESS,
        event: PULSED_EVENT,
        fromBlock,
        toBlock,
      }),
      client.getLogs({
        address: env.PULSE_TOKEN_ADDRESS,
        event: COMPOUNDED_EVENT,
        fromBlock,
        toBlock,
      }),
      client.getLogs({
        address: env.PULSE_TOKEN_ADDRESS,
        event: EXITED_EVENT,
        fromBlock,
        toBlock,
      }),
    ]);

    const statements: D1PreparedStatement[] = [];
    if (!metaRow) {
      // If indexing started before Genesis finalized or from chain genesis block, D1 provably covers
      // from miningStartEpoch onward; otherwise mark curEpoch + 1 so pre-boot epochs still scan on-chain.
      const indexedFromEpoch = !telemetry.genesis.finalized || fromBlock <= 1n ? 1 : curEpoch + 1;
      statements.push(
        env.DB.prepare(`INSERT OR IGNORE INTO indexer_meta (key, value) VALUES (?, ?)`).bind(
          INDEXED_FROM_EPOCH_KEY,
          String(indexedFromEpoch),
        ),
      );
    }

    const pulsedRows: Array<[number, number, string, string, number]> = [];
    for (const log of pulsedLogs) {
      if (!log.args.miner || log.args.minerId === undefined || log.args.epoch === undefined)
        continue;
      pulsedRows.push([
        Number(log.args.minerId),
        Number(log.args.epoch),
        log.args.miner.toLowerCase(),
        (log.args.weight ?? 0n).toString(),
        Number(log.args.streak ?? 1),
      ]);
      indexedLogs++;
    }
    const PULSED_BATCH_ROWS = 15; // 15 * 5 = 75 bind params (strictly < D1 100-param limit)
    for (let offset = 0; offset < pulsedRows.length; offset += PULSED_BATCH_ROWS) {
      const chunk = pulsedRows.slice(offset, offset + PULSED_BATCH_ROWS);
      const valuesSql = chunk.map(() => "(?, ?, ?, ?, ?, 0)").join(", ");
      const binds: Array<number | string> = [];
      for (const row of chunk) {
        binds.push(row[0], row[1], row[2], row[3], row[4]);
      }
      statements.push(
        env.DB.prepare(
          `INSERT INTO miner_epochs (miner_id, epoch, miner_address, weight, streak, claimed)
           VALUES ${valuesSql}
           ON CONFLICT(miner_id, epoch) DO UPDATE SET
             miner_address = excluded.miner_address,
             weight = excluded.weight,
             streak = excluded.streak`,
        ).bind(...binds),
      );
    }

    // When a miner exits completely, all prior unclaimed epochs on that minerId are cleared (chunked IN)
    const exitedMinerIds: number[] = [];
    const exitedSeen = new Set<number>();
    for (const log of exitedLogs) {
      if (log.args.minerId === undefined) continue;
      const mId = Number(log.args.minerId);
      if (!exitedSeen.has(mId)) {
        exitedSeen.add(mId);
        exitedMinerIds.push(mId);
      }
      indexedLogs++;
    }
    for (let offset = 0; offset < exitedMinerIds.length; offset += D1_IN_CHUNK_SIZE) {
      const idChunk = exitedMinerIds.slice(offset, offset + D1_IN_CHUNK_SIZE);
      const placeholders = idChunk.map(() => "?").join(", ");
      statements.push(
        env.DB.prepare(
          `UPDATE miner_epochs SET claimed = 1 WHERE miner_id IN (${placeholders})`,
        ).bind(...idChunk),
      );
    }

    // Reconcile miner_epochs.claimed = 1 for any miner that compounded rewards (chunked D1 + chunked RPC)
    const compoundedMinerIds = new Set<number>();
    for (const log of compoundedLogs) {
      if (log.args.minerId !== undefined) {
        compoundedMinerIds.add(Number(log.args.minerId));
      }
      indexedLogs++;
    }
    const openChecks: Array<{ mId: number; ep: number }> = [];
    const compoundedIds = Array.from(compoundedMinerIds);
    for (let offset = 0; offset < compoundedIds.length; offset += D1_IN_CHUNK_SIZE) {
      const idChunk = compoundedIds.slice(offset, offset + D1_IN_CHUNK_SIZE);
      const placeholders = idChunk.map(() => "?").join(", ");
      const openRows = await env.DB.prepare(
        `SELECT miner_id, epoch FROM miner_epochs WHERE claimed = 0 AND epoch < ? AND miner_id IN (${placeholders})`,
      )
        .bind(curEpoch, ...idChunk)
        .all<{ miner_id: number; epoch: number }>();
      for (const row of openRows.results ?? []) {
        openChecks.push({ mId: row.miner_id, ep: row.epoch });
      }
    }
    const claimedPairs: Array<{ mId: number; ep: number }> = [];
    for (let offset = 0; offset < openChecks.length; offset += RPC_CHUNK_SIZE) {
      const chunk = openChecks.slice(offset, offset + RPC_CHUNK_SIZE);
      const weights = await Promise.all(
        chunk.map(({ mId, ep }) =>
          client.readContract({
            address: env.PULSE_TOKEN_ADDRESS as Address,
            abi: PULSE_TOKEN_ABI,
            functionName: "userEpochWeight",
            args: [BigInt(mId), BigInt(ep)],
          }),
        ),
      );
      for (let i = 0; i < chunk.length; i++) {
        const item = chunk[i];
        if (item && weights[i] === 0n) {
          claimedPairs.push(item);
        }
      }
    }
    statements.push(...buildMarkClaimedStatements(env.DB, claimedPairs));

    statements.push(
      env.DB.prepare(
        `INSERT INTO indexer_meta (key, value) VALUES ('last_indexed_block', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ).bind(toBlock.toString()),
    );

    await env.DB.batch(statements);
  }

  return { blockNumber: bn, indexedLogs };
}

export async function readEpochHistory(env: Env, days = 90): Promise<EpochHistoryPoint[]> {
  const limit = Math.max(1, Math.min(365, days));
  const res = await env.DB.prepare(
    `SELECT epoch, recorded_at, circulating_supply, miner_supply, liquid_supply, total_burned,
            daily_emission, daily_burned, fee_reward, active_nodes, dormant_nodes,
            avg_streak_bps, exit_tax_bps, net_miner_inflow
     FROM epoch_history
     ORDER BY epoch DESC
     LIMIT ?`,
  )
    .bind(limit)
    .all<{
      epoch: number;
      recorded_at: number;
      circulating_supply: string;
      miner_supply: string;
      liquid_supply: string;
      total_burned: string;
      daily_emission: string;
      daily_burned: string;
      fee_reward: string;
      active_nodes: number;
      dormant_nodes: number;
      avg_streak_bps: number;
      exit_tax_bps: number;
      net_miner_inflow: string;
    }>();

  return (res.results ?? []).reverse().map((r) => ({
    epoch: r.epoch,
    recordedAt: r.recorded_at,
    circulatingSupply: r.circulating_supply,
    minerSupply: r.miner_supply,
    liquidSupply: r.liquid_supply,
    totalBurned: r.total_burned,
    dailyEmission: r.daily_emission,
    dailyBurned: r.daily_burned,
    feeReward: r.fee_reward,
    activeNodes: r.active_nodes,
    dormantNodes: r.dormant_nodes,
    avgStreakBps: r.avg_streak_bps,
    exitTaxBps: r.exit_tax_bps,
    netMinerInflow: r.net_miner_inflow,
  }));
}
