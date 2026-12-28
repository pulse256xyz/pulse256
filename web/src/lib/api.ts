import type { Address } from "viem";
import {
  APP_CONFIG,
  createBatchedRpcClient,
  FEE_CONVERTER_ABI,
  isDeployedAddress,
  PULSE_TOKEN_ABI,
} from "./contracts";

export interface TelemetryData {
  source: "d1" | "rpc" | "fallback";
  capturedAt: number;
  chainId: number;
  pulseTokenAddress: string;
  feeConverterAddress: string;
  genesis: {
    start: number;
    end: number;
    maxEnd: number;
    targetHitAt: number;
    finalized: boolean;
    failed: boolean;
    totalParticipants: number;
    totalEth: string;
    targetEth: string;
    minDeposit: string;
    maxDeposit: string;
    fillBps: number;
    lpPool: string;
    lpFee: number;
    burnedLpTokenId: string;
  };
  supply: {
    maxSupply: string;
    circulating: string;
    percentMined: number;
    permanentlyBurned: string;
    effectiveCap: string;
    remainingReserve: string;
    minerSupply: string;
    liquidTraderSupply: string;
    minerHoldRatioPct: number;
  };
  inflation: {
    dailyGrossEmission: string;
    dailyBurned: string;
    netAnnualizedInflationPct: number;
    isNetDeflationary: boolean;
    stockToFlow: number;
    nextDecayEpoch: number;
    secondsUntilNextEpoch: number;
  };
  yield: {
    emissionApyPct: number;
    realFeeApyPct: number;
    liveExitTaxBps: number;
    liveExitTaxPct: number;
    pendingNextEpochFeePool: string;
    lastFinalizedFeeReward: string;
  };
  network: {
    currentEpoch: number;
    totalMiners: number;
    activeNodes24h: number;
    dormantMiners: number;
    averageStreakDays: number;
    averageStreakMultiplier: number;
    netMinerInflow24h: string;
    minMinerHold: string;
  };
  converter: {
    pulseBalance: string;
    totalPulseConverted: string;
    totalEthSent: string;
    readyToFlush: boolean;
    nextFlushChunk: string;
  };
}

export interface EpochHistoryPoint {
  epoch: number;
  recordedAt: number;
  circulatingSupply: string;
  minerSupply: string;
  liquidSupply: string;
  totalBurned: string;
  dailyEmission: string;
  dailyBurned: string;
  feeReward: string;
  activeNodes: number;
  dormantNodes: number;
  avgStreakBps: number;
  exitTaxBps: number;
  netMinerInflow: string;
}

export interface MinerApiStatus {
  address: string;
  onChain: {
    balance: string;
    isMiner: boolean;
    minerId: string;
    genesis: {
      vaultHash: string;
      joined: boolean;
      ethDeposited: string;
      estimatedAllocation: string;
      claimed: boolean;
      refunded: boolean;
    };
    referral: {
      referrer: string;
      genesisInvites: number;
      totalInvites: number;
      earnedPulse: string;
      savedFeePulse: string;
    };
    miner: {
      owner: string;
      vaultHash: string;
      lastPulseEpoch: number;
      streak: number;
      pendingBalanceEpoch: number;
      pendingBalanceDelta: string;
      pulsedToday: boolean;
      todayWeight: string;
      todayActiveCount?: number;
      todayTotalWeight?: string;
      todayFeePool?: string;
    } | null;
    unclaimedEpochs: Array<{
      epoch: number;
      emissionReward: string;
      feeReward: string;
    }>;
  } | null;
}

const apiUrl = (path: string) => `${APP_CONFIG.apiBase}${path}`;

/**
 * Default pre-launch telemetry shown gracefully before contract deployment or when RPC is unreachable.
 * Uses an explicit off-chain target timestamp (VITE_GENESIS_TARGET_TS) when configured so reloads stay synced.
 */
export function buildPreLaunchFallbackTelemetry(
  nowSec = Math.floor(Date.now() / 1000),
  overrideTargetTs?: number | null,
): TelemetryData {
  const currentEpoch = Math.floor(nowSec / 86400);
  const configuredTs =
    overrideTargetTs !== undefined ? overrideTargetTs : APP_CONFIG.genesisTargetTs;
  const genesisStart = configuredTs && configuredTs > 0 ? configuredTs : nowSec + 48 * 3600;
  return {
    source: "fallback",
    capturedAt: Date.now(),
    chainId: APP_CONFIG.chainId,
    pulseTokenAddress: APP_CONFIG.pulseTokenAddress,
    feeConverterAddress: APP_CONFIG.feeConverterAddress,
    genesis: {
      start: genesisStart,
      end: genesisStart + 7 * 86400,
      maxEnd: genesisStart + 7 * 86400,
      targetHitAt: 0,
      finalized: false,
      failed: false,
      totalParticipants: 0,
      totalEth: "0",
      targetEth: (2n * 10n ** 18n).toString(),
      minDeposit: (10n ** 16n).toString(),
      maxDeposit: (10n ** 17n).toString(),
      fillBps: 0,
      lpPool: "0x0000000000000000000000000000000000000000",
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

export interface TelemetryFetchOptions {
  /** Skip Worker's 90s D1 cache and read directly from chain RPC first (e.g. post-tx / UTC rollover). */
  fresh?: boolean;
}

async function fetchTelemetryFromWorker(): Promise<TelemetryData | null> {
  try {
    const res = await fetch(apiUrl("/api/telemetry"));
    if (res.ok) {
      const parsed = (await res.json()) as TelemetryData;
      if (typeof parsed?.genesis?.fillBps === "number") {
        return parsed;
      }
    }
  } catch {
    // Fall through to direct RPC read (censorship/outage resilience!)
  }
  return null;
}

export async function fetchTelemetry(opts?: TelemetryFetchOptions): Promise<TelemetryData> {
  if (!opts?.fresh) {
    const cached = await fetchTelemetryFromWorker();
    if (cached) return cached;
  }

  if (isDeployedAddress(APP_CONFIG.pulseTokenAddress)) {
    try {
      const client = createBatchedRpcClient();
      const addr = APP_CONFIG.pulseTokenAddress;
      const [
        g,
        gs,
        ge,
        gmax,
        ghit,
        gfin,
        gfail,
        gparts,
        geth,
        gfill,
        gtarget,
        gminDep,
        gmaxDep,
        lpPool,
        lpFee,
        lpId,
      ] = await Promise.all([
        client.readContract({
          address: addr,
          abi: PULSE_TOKEN_ABI,
          functionName: "getGlobalTelemetry",
        }),
        client.readContract({ address: addr, abi: PULSE_TOKEN_ABI, functionName: "genesisStart" }),
        client.readContract({ address: addr, abi: PULSE_TOKEN_ABI, functionName: "genesisEnd" }),
        client.readContract({
          address: addr,
          abi: PULSE_TOKEN_ABI,
          functionName: "genesisMaxEnd",
        }),
        client.readContract({
          address: addr,
          abi: PULSE_TOKEN_ABI,
          functionName: "genesisTargetHitAt",
        }),
        client.readContract({
          address: addr,
          abi: PULSE_TOKEN_ABI,
          functionName: "genesisFinalized",
        }),
        client.readContract({ address: addr, abi: PULSE_TOKEN_ABI, functionName: "genesisFailed" }),
        client.readContract({
          address: addr,
          abi: PULSE_TOKEN_ABI,
          functionName: "totalGenesisParticipants",
        }),
        client.readContract({
          address: addr,
          abi: PULSE_TOKEN_ABI,
          functionName: "totalGenesisEth",
        }),
        client.readContract({
          address: addr,
          abi: PULSE_TOKEN_ABI,
          functionName: "genesisFillBps",
        }),
        client.readContract({
          address: addr,
          abi: PULSE_TOKEN_ABI,
          functionName: "GENESIS_TARGET_ETH",
        }),
        client.readContract({
          address: addr,
          abi: PULSE_TOKEN_ABI,
          functionName: "MIN_GENESIS_DEPOSIT",
        }),
        client.readContract({
          address: addr,
          abi: PULSE_TOKEN_ABI,
          functionName: "MAX_GENESIS_DEPOSIT",
        }),
        client.readContract({ address: addr, abi: PULSE_TOKEN_ABI, functionName: "lpPool" }),
        client.readContract({ address: addr, abi: PULSE_TOKEN_ABI, functionName: "lpFee" }),
        client.readContract({
          address: addr,
          abi: PULSE_TOKEN_ABI,
          functionName: "burnedLpTokenId",
        }),
      ]);

      let convBal = 0n;
      let convPulse = 0n;
      let convEth = 0n;
      let convReady = false;
      let convChunk = 0n;
      if (isDeployedAddress(APP_CONFIG.feeConverterAddress)) {
        const cAddr = APP_CONFIG.feeConverterAddress;
        const [b, p, e, prev] = await Promise.all([
          client.readContract({
            address: addr,
            abi: PULSE_TOKEN_ABI,
            functionName: "balanceOf",
            args: [cAddr],
          }),
          client.readContract({
            address: cAddr,
            abi: FEE_CONVERTER_ABI,
            functionName: "totalPulseConverted",
          }),
          client.readContract({
            address: cAddr,
            abi: FEE_CONVERTER_ABI,
            functionName: "totalEthSent",
          }),
          client.readContract({
            address: cAddr,
            abi: FEE_CONVERTER_ABI,
            functionName: "previewFlush",
          }),
        ]);
        convBal = b;
        convPulse = p;
        convEth = e;
        convChunk = prev[0];
        convReady = prev[3];
      }

      const circ = Number(g.circulatingSupply) / 1e18;
      const burned = Number(g.totalBurned) / 1e18;
      const miner = Number(g.totalMinerSupply) / 1e18;
      const emitDaily = Number(g.lastFinalizedEmission) / 1e18;
      const burnDaily = Number(g.burnedToday) / 1e18;
      const feeDaily =
        Number(
          g.lastFinalizedFeeReward > 0n ? g.lastFinalizedFeeReward : g.pendingNextEpochFeePool,
        ) / 1e18;
      const liquid =
        g.circulatingSupply > g.totalMinerSupply ? g.circulatingSupply - g.totalMinerSupply : 0n;
      const nowSec = Math.floor(Date.now() / 1000);
      const curEp = Number(g.currentEpoch);

      return {
        source: "rpc",
        capturedAt: Date.now(),
        chainId: APP_CONFIG.chainId,
        pulseTokenAddress: addr,
        feeConverterAddress: APP_CONFIG.feeConverterAddress,
        genesis: {
          start: Number(gs),
          end: Number(ge),
          maxEnd: Number(gmax),
          targetHitAt: Number(ghit),
          finalized: gfin,
          failed: gfail,
          totalParticipants: Number(gparts),
          totalEth: geth.toString(),
          targetEth: gtarget.toString(),
          minDeposit: gminDep.toString(),
          maxDeposit: gmaxDep.toString(),
          fillBps: Number(gfill),
          lpPool,
          lpFee: Number(lpFee) || 3000,
          burnedLpTokenId: lpId.toString(),
        },
        supply: {
          maxSupply: (21_000_000n * 10n ** 18n).toString(),
          circulating: g.circulatingSupply.toString(),
          percentMined: Number(Math.min(100, ((circ + burned) / 21_000_000) * 100).toFixed(4)),
          permanentlyBurned: g.totalBurned.toString(),
          effectiveCap: g.effectiveCap.toString(),
          remainingReserve: g.remainingReserve.toString(),
          minerSupply: g.totalMinerSupply.toString(),
          liquidTraderSupply: liquid.toString(),
          minerHoldRatioPct: circ > 0 ? Number(((miner / circ) * 100).toFixed(2)) : 0,
        },
        inflation: {
          dailyGrossEmission: g.lastFinalizedEmission.toString(),
          dailyBurned: g.burnedToday.toString(),
          netAnnualizedInflationPct:
            circ > 0 ? Number(((((emitDaily - burnDaily) * 365) / circ) * 100).toFixed(2)) : 0,
          isNetDeflationary: burnDaily > emitDaily,
          stockToFlow: emitDaily > 0 ? Number((circ / (emitDaily * 365)).toFixed(2)) : 0,
          nextDecayEpoch: curEp + 1,
          secondsUntilNextEpoch: Math.max(0, (curEp + 1) * 86400 - nowSec),
        },
        yield: {
          emissionApyPct: miner > 0 ? Number((((emitDaily * 365) / miner) * 100).toFixed(2)) : 0,
          realFeeApyPct: miner > 0 ? Number((((feeDaily * 365) / miner) * 100).toFixed(2)) : 0,
          liveExitTaxBps: Number(g.currentExitFeeBps),
          liveExitTaxPct: Number((Number(g.currentExitFeeBps) / 100).toFixed(2)),
          pendingNextEpochFeePool: g.pendingNextEpochFeePool.toString(),
          lastFinalizedFeeReward: g.lastFinalizedFeeReward.toString(),
        },
        network: {
          currentEpoch: curEp,
          totalMiners: Number(g.totalMinerCount),
          activeNodes24h: Number(g.activeMinersToday),
          dormantMiners: Number(g.dormantMinersToday),
          averageStreakDays:
            Number(g.averageStreakBps) >= 10_000
              ? Number((1 + (Number(g.averageStreakBps) - 10_000) / 500).toFixed(2))
              : 0,
          averageStreakMultiplier:
            Number(g.averageStreakBps) > 0
              ? Number((Number(g.averageStreakBps) / 10_000).toFixed(2))
              : 1,
          netMinerInflow24h: g.netMinerInflowToday.toString(),
          minMinerHold: g.minMinerHold.toString(),
        },
        converter: {
          pulseBalance: convBal.toString(),
          totalPulseConverted: convPulse.toString(),
          totalEthSent: convEth.toString(),
          readyToFlush: convReady,
          nextFlushChunk: convChunk.toString(),
        },
      };
    } catch {
      // Fall through to Worker fallback (if fresh RPC failed) or pre-launch defaults
    }
  }

  if (opts?.fresh) {
    const fallbackWorker = await fetchTelemetryFromWorker();
    if (fallbackWorker) return fallbackWorker;
  }

  return buildPreLaunchFallbackTelemetry();
}

export async function fetchTelemetryHistory(days = 90): Promise<EpochHistoryPoint[]> {
  try {
    const res = await fetch(apiUrl(`/api/telemetry/history?days=${days}`));
    if (!res.ok) return [];
    const body = (await res.json()) as { history?: EpochHistoryPoint[] };
    return body.history ?? [];
  } catch {
    return [];
  }
}

export function collectRecentClosedEpochs(
  lastPulseEpoch: number,
  nowEpoch: number,
  lookbackDays = 30,
): number[] {
  if (lastPulseEpoch <= 0 || nowEpoch <= 1) return [];
  const endScan = Math.min(lastPulseEpoch, nowEpoch - 1);
  if (endScan < 1) return [];
  const startScan = Math.max(1, endScan - lookbackDays);
  const out: number[] = [];
  for (let e = startScan; e <= endScan; e++) out.push(e);
  return out;
}

/**
 * Direct-RPC closed-epoch scanner: scans from miningStartEpoch (when finalized) through
 * min(lastPulseEpoch, nowEpoch - 1) so multi-month miners never forfeit older unclaimed epochs
 * when Cloudflare Worker is unavailable.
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
  const out: number[] = [];
  for (let e = startScan; e <= endScan; e++) out.push(e);
  return out;
}

export async function fetchMinerStatus(
  address: Address,
  opts?: { fresh?: boolean },
): Promise<MinerApiStatus | null> {
  try {
    const query = opts?.fresh ? "?fresh=1" : "";
    const res = await fetch(apiUrl(`/api/miner/${address}${query}`));
    if (res.ok) {
      const parsed = (await res.json()) as MinerApiStatus;
      if (!parsed.onChain || parsed.onChain.referral) return parsed;
    }
  } catch {
    // Fallback to direct RPC below
  }

  if (!isDeployedAddress(APP_CONFIG.pulseTokenAddress)) return null;
  try {
    const client = createBatchedRpcClient();
    const addr = APP_CONFIG.pulseTokenAddress;
    const [bal, isM, mId, gen, estAlloc, refStats, nowEp, startEp] = await Promise.all([
      client.readContract({
        address: addr,
        abi: PULSE_TOKEN_ABI,
        functionName: "balanceOf",
        args: [address],
      }),
      client.readContract({
        address: addr,
        abi: PULSE_TOKEN_ABI,
        functionName: "isMiner",
        args: [address],
      }),
      client.readContract({
        address: addr,
        abi: PULSE_TOKEN_ABI,
        functionName: "minerIdOf",
        args: [address],
      }),
      client.readContract({
        address: addr,
        abi: PULSE_TOKEN_ABI,
        functionName: "genesisEntries",
        args: [address],
      }),
      client.readContract({
        address: addr,
        abi: PULSE_TOKEN_ABI,
        functionName: "previewGenesisAllocation",
        args: [address],
      }),
      client.readContract({
        address: addr,
        abi: PULSE_TOKEN_ABI,
        functionName: "getReferralStats",
        args: [address],
      }),
      client.readContract({ address: addr, abi: PULSE_TOKEN_ABI, functionName: "currentEpoch" }),
      client.readContract({
        address: addr,
        abi: PULSE_TOKEN_ABI,
        functionName: "miningStartEpoch",
      }),
    ]);

    let miner: NonNullable<MinerApiStatus["onChain"]>["miner"] = null;
    const unclaimedEpochs: Array<{ epoch: number; emissionReward: string; feeReward: string }> = [];

    if (isM && mId > 0n) {
      const [m, tw, todayEpTuple, feePoolBig] = await Promise.all([
        client.readContract({
          address: addr,
          abi: PULSE_TOKEN_ABI,
          functionName: "miners",
          args: [mId],
        }),
        client.readContract({
          address: addr,
          abi: PULSE_TOKEN_ABI,
          functionName: "userEpochWeight",
          args: [mId, nowEp],
        }),
        client
          .readContract({
            address: addr,
            abi: PULSE_TOKEN_ABI,
            functionName: "epochs",
            args: [nowEp],
          })
          .catch(() => null),
        client
          .readContract({
            address: addr,
            abi: PULSE_TOKEN_ABI,
            functionName: "carryoverFeePool",
          })
          .catch(() => 0n),
      ]);
      miner = {
        owner: m[0],
        vaultHash: m[1],
        lastPulseEpoch: Number(m[2]),
        streak: Number(m[3]),
        pendingBalanceEpoch: Number(m[4]),
        pendingBalanceDelta: m[5].toString(),
        pulsedToday: tw > 0n,
        todayWeight: tw.toString(),
        todayActiveCount: todayEpTuple ? Number(todayEpTuple[1]) : 0,
        todayTotalWeight: todayEpTuple ? todayEpTuple[3].toString() : "0",
        todayFeePool: feePoolBig.toString(),
      };
      const lastP = Number(m[2]);
      const nowE = Number(nowEp);
      const candidates = collectClosedEpochsInRange(Number(startEp), lastP, nowE, 30);
      const CHUNK_SIZE = 100;
      for (let offset = 0; offset < candidates.length; offset += CHUNK_SIZE) {
        const chunk = candidates.slice(offset, offset + CHUNK_SIZE);
        const previews = await Promise.all(
          chunk.map((e) =>
            client.readContract({
              address: addr,
              abi: PULSE_TOKEN_ABI,
              functionName: "previewEpochReward",
              args: [mId, BigInt(e)],
            }),
          ),
        );
        for (let i = 0; i < chunk.length; i++) {
          const ep = chunk[i];
          const res = previews[i];
          if (ep === undefined || !res) continue;
          const [em, fee] = res;
          if (em > 0n || fee > 0n) {
            unclaimedEpochs.push({
              epoch: ep,
              emissionReward: em.toString(),
              feeReward: fee.toString(),
            });
          }
        }
      }
    }

    const ethDeposited = gen[1];
    return {
      address,
      onChain: {
        balance: bal.toString(),
        isMiner: isM,
        minerId: mId.toString(),
        genesis: {
          vaultHash: gen[0],
          joined: ethDeposited > 0n,
          ethDeposited: ethDeposited.toString(),
          estimatedAllocation: estAlloc.toString(),
          claimed: gen[2],
          refunded: gen[3],
        },
        referral: {
          referrer: refStats[0],
          genesisInvites: Number(refStats[1]),
          totalInvites: Number(refStats[2]),
          earnedPulse: refStats[3].toString(),
          savedFeePulse: refStats[4].toString(),
        },
        miner,
        unclaimedEpochs,
      },
    };
  } catch {
    return null;
  }
}
