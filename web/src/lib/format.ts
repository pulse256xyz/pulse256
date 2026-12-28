import { decodeErrorResult, type Hex } from "viem";
import { FEE_CONVERTER_ABI, PULSE_TOKEN_ABI } from "./contracts";

export const MAX_SUPPLY = 21_000_000;
export const INITIAL_RESERVE = 20_800_000;
export const GENESIS_TOTAL = 200_000;
export const DAILY_DECAY_RATE = 1899 / 1_000_000; // 0.1899% / day -> 365-day half-life
export const DAILY_EMISSION_NUM = 1899n;
export const DAILY_EMISSION_DEN = 1_000_000n;
export const HUMAN_BONUS_POOL_BPS = 500n; // Mirrors PulseToken.HUMAN_BONUS_POOL_BPS (5%)
export const HUMAN_BONUS_MIN_HOLD_CAP_BPS = 50n; // Mirrors PulseToken.HUMAN_BONUS_MIN_HOLD_CAP_BPS (0.5%)
export const GENESIS_REFUND_ESCAPE_SEC = 7 * 86400; // Mirrors PulseToken.GENESIS_REFUND_ESCAPE_DELAY
export const RESCUE_MIN_DELAY_BLOCKS = 2; // Mirrors PulseToken.RESCUE_MIN_DELAY_BLOCKS
export const RESCUE_EXPIRY_BLOCKS = 1800; // Mirrors PulseToken.RESCUE_EXPIRY_BLOCKS
/** Strictly exceeds Worker D1 telemetry cache TTL (90s) so 30s polls never roll back a confirmed tx. */
export const TELEMETRY_FRESH_WINDOW_MS = 95_000;

/**
 * Formats wei-denominated PULSE with automatic compact units (PULSE / mPULSE / beats) per spec 3.5.
 */
export function formatPulse(weiInput: bigint | string | number, decimals = 2): string {
  const wei = typeof weiInput === "bigint" ? weiInput : BigInt(weiInput || "0");
  const neg = wei < 0n;
  const abs = neg ? -wei : wei;
  const sign = neg ? "-" : "";

  if (abs === 0n) return "0 PULSE";

  const num = Number(abs) / 1e18;
  if (num >= 1_000_000) {
    return `${sign}${(num / 1_000_000).toFixed(2)}M PULSE`;
  }
  if (num >= 1_000) {
    return `${sign}${num.toLocaleString("en-US", { maximumFractionDigits: decimals })} PULSE`;
  }
  if (num >= 1) {
    return `${sign}${num.toFixed(decimals)} PULSE`;
  }
  if (num >= 0.001) {
    return `${sign}${(num * 1_000).toFixed(2)} mPULSE`;
  }
  const beats = Number(abs) / 1e12;
  return `${sign}${beats.toFixed(2)} beats`;
}

export function formatPulseExact(weiInput: bigint | string): string {
  const wei = typeof weiInput === "bigint" ? weiInput : BigInt(weiInput || "0");
  const num = Number(wei) / 1e18;
  return num.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

export function formatEth(weiInput: bigint | string): string {
  const wei = typeof weiInput === "bigint" ? weiInput : BigInt(weiInput || "0");
  const eth = Number(wei) / 1e18;
  if (eth === 0) return "0 ETH";
  if (eth < 0.0001) return `${eth.toFixed(6)} ETH`;
  return `${eth.toFixed(4)} ETH`;
}

export function formatCountdown(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (days > 0) return `${pad(days)}D:${pad(hours)}H:${pad(mins)}M:${pad(secs)}S`;
  return `${pad(hours)}:${pad(mins)}:${pad(secs)}`;
}

const UTC_MONTHS = [
  "JAN",
  "FEB",
  "MAR",
  "APR",
  "MAY",
  "JUN",
  "JUL",
  "AUG",
  "SEP",
  "OCT",
  "NOV",
  "DEC",
] as const;

/**
 * Converts a raw UTC epoch integer (floor(unixSec / 86400)) into a human-readable UTC date.
 * - "full": "UTC DEC 17, 2026"
 * - "date": "DEC 17, 2026"
 * - "short": "DEC 17"
 */
export function formatEpochDate(epoch: number, style: "full" | "date" | "short" = "full"): string {
  if (!Number.isFinite(epoch) || epoch <= 0) {
    return style === "full" ? "UTC —" : "—";
  }
  const d = new Date(Math.floor(epoch) * 86_400_000);
  const mon = UTC_MONTHS[d.getUTCMonth()] ?? "JAN";
  const day = d.getUTCDate();
  const year = d.getUTCFullYear();
  if (style === "short") return `${mon} ${day}`;
  if (style === "date") return `${mon} ${day}, ${year}`;
  return `UTC ${mon} ${day}, ${year}`;
}

/**
 * Mirrors PulseToken._computeEpochSplit + previewEpochReward for the still-open current UTC day
 * so Miners who already pulsed today see their live estimated reward settling at 00:00 UTC.
 */
export function estimateTodayMinerRewardWei(params: {
  pulsedToday: boolean;
  todayWeightWei: bigint;
  todayTotalWeightWei: bigint;
  todayActiveCount: number;
  remainingReserveWei: bigint;
  minMinerHoldWei: bigint;
  todayFeePoolWei: bigint;
}): { emissionWei: bigint; feeWei: bigint; totalWei: bigint } {
  if (
    !params.pulsedToday ||
    params.todayWeightWei <= 0n ||
    params.todayTotalWeightWei <= 0n ||
    params.todayActiveCount <= 0
  ) {
    return { emissionWei: 0n, feeWei: 0n, totalWei: 0n };
  }
  const active = BigInt(params.todayActiveCount);
  const emitAmt = (params.remainingReserveWei * DAILY_EMISSION_NUM) / DAILY_EMISSION_DEN;
  const perHumanCap = (params.minMinerHoldWei * HUMAN_BONUS_MIN_HOLD_CAP_BPS) / 10_000n;
  const maxBonusPool = (emitAmt * HUMAN_BONUS_POOL_BPS) / 10_000n;
  const capTotal = perHumanCap * active;
  const bonusTotal = maxBonusPool < capTotal ? maxBonusPool : capTotal;
  const perHuman = bonusTotal / active;
  const hashPool = emitAmt - perHuman * active;
  const emissionWei = perHuman + (hashPool * params.todayWeightWei) / params.todayTotalWeightWei;
  const feeWei = (params.todayFeePoolWei * params.todayWeightWei) / params.todayTotalWeightWei;
  return { emissionWei, feeWei, totalWei: emissionWei + feeWei };
}

export function shortenAddress(addr: string): string {
  if (!addr || addr.length < 10) return addr;
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}

export interface EmissionScheduleRow {
  label: string;
  day: number;
  dailyEmit: number;
  cumulative: number;
  pctCap: number;
  halvingTag?: string;
}

/**
 * Computes exact mathematical forward gross emission milestones (0.1899%/day smooth 365-day half-life).
 */
export function computeEmissionSchedule(): EmissionScheduleRow[] {
  const checkpoints: Array<{ label: string; day: number; halvingTag?: string }> = [
    { label: "Day 1", day: 1 },
    { label: "Month 1", day: 30 },
    { label: "Month 3", day: 90 },
    { label: "Month 6", day: 182 },
    { label: "Year 1", day: 365, halvingTag: "[HALVING 1]" },
    { label: "Year 2", day: 730, halvingTag: "[HALVING 2]" },
    { label: "Year 3", day: 1095, halvingTag: "[HALVING 3]" },
    { label: "Year 4", day: 1460, halvingTag: "[HALVING 4]" },
    { label: "Year 5", day: 1825, halvingTag: "[HALVING 5]" },
  ];

  const rows: EmissionScheduleRow[] = [];
  let reserve = INITIAL_RESERVE;
  let emitted = GENESIS_TOTAL;
  let nextIdx = 0;

  for (let d = 1; d <= 1825 && nextIdx < checkpoints.length; d++) {
    const daily = reserve * DAILY_DECAY_RATE;
    reserve -= daily;
    emitted += daily;

    const target = checkpoints[nextIdx];
    if (target && d === target.day) {
      rows.push({
        label: target.label,
        day: d,
        dailyEmit: Math.round(daily),
        cumulative: emitted,
        pctCap: (emitted / MAX_SUPPLY) * 100,
        halvingTag: target.halvingTag,
      });
      nextIdx++;
    }
  }

  return rows;
}

export interface EffectiveMinerStats {
  effectiveStreak: number;
  streakBroken: boolean;
  multiplier: number;
  eligibleBalanceWei: bigint;
  pendingNextDayWei: bigint;
  hashPowerWei: bigint;
}

/**
 * Mirrors PulseToken._executePulse exact Streak & mid-epoch pendingBalanceDelta rules:
 * - Streak resets to 0 (1.00x) once a UTC day is missed (currentEpoch > lastPulseEpoch + 1).
 * - Mid-epoch top-ups / compounds (pendingBalanceEpoch === currentEpoch) count starting next UTC day.
 * - When already pulsed today, live Hash-Power equals registered on-chain todayWeight.
 */
export function computeEffectiveMinerStats(params: {
  isMiner: boolean;
  balanceWei: bigint;
  rawStreak: number;
  lastPulseEpoch: number;
  currentEpoch: number;
  pulsedToday: boolean;
  todayWeightWei: bigint;
  pendingBalanceEpoch: number;
  pendingBalanceDeltaWei: bigint;
}): EffectiveMinerStats {
  if (!params.isMiner) {
    return {
      effectiveStreak: 0,
      streakBroken: false,
      multiplier: 1,
      eligibleBalanceWei: 0n,
      pendingNextDayWei: 0n,
      hashPowerWei: 0n,
    };
  }
  const hasPendingGenesisBoost = params.lastPulseEpoch === 0 && params.rawStreak > 0;
  const isActiveOrConsecutive =
    params.lastPulseEpoch > 0 &&
    (params.lastPulseEpoch === params.currentEpoch ||
      params.lastPulseEpoch + 1 === params.currentEpoch);
  const effectiveStreak = hasPendingGenesisBoost
    ? Math.min(21, params.rawStreak + 1)
    : isActiveOrConsecutive
      ? Math.min(21, Math.max(0, params.rawStreak))
      : 0;
  const streakBroken = params.rawStreak > 0 && !isActiveOrConsecutive && !hasPendingGenesisBoost;
  const multiplier = effectiveStreak > 0 ? 1 + (effectiveStreak - 1) * 0.05 : 1;

  const pendingNextDayWei =
    params.pendingBalanceEpoch === params.currentEpoch ? params.pendingBalanceDeltaWei : 0n;
  const eligibleBalanceWei =
    params.balanceWei > pendingNextDayWei ? params.balanceWei - pendingNextDayWei : 0n;

  const hashPowerWei = params.pulsedToday
    ? params.todayWeightWei
    : (eligibleBalanceWei * BigInt(Math.round(multiplier * 100))) / 100n;

  return {
    effectiveStreak,
    streakBroken,
    multiplier,
    eligibleBalanceWei,
    pendingNextDayWei,
    hashPowerWei,
  };
}

export type GenesisUiPhase =
  | "pre"
  | "open_seeking_target"
  | "open_overflow"
  | "awaiting_finalize"
  | "finalized"
  | "failed";

/**
 * Mirrors PulseToken Genesis v2 lifecycle:
 * - pre: before genesisStart
 * - open_seeking_target: open, < 2 ETH raised (countdown to 7d max expiry)
 * - open_overflow: open, >= 2 ETH raised (24h overflow sprint to dynamic genesisEnd)
 * - awaiting_finalize: past genesisEnd with >= 2 ETH raised (7d non-custodial refund escape hatch if unfinalized)
 * - finalized: LP burned to 0xdead, claims live
 * - failed: either genesisFailed == true OR past genesisEnd with < 2 ETH (instant 100% ETH refund)
 */
export function computeGenesisUiState(params: {
  deployed?: boolean;
  start: number;
  end: number;
  maxEnd?: number;
  targetHitAt?: number;
  totalEthWei?: bigint;
  targetEthWei?: bigint;
  finalized: boolean;
  failed: boolean;
  nowSec: number;
}): {
  phase: GenesisUiPhase;
  countdownSec: number;
  refundEscapeOpen: boolean;
  targetReached: boolean;
  fillPct: number;
} {
  if (params.deployed === false) {
    return {
      phase: "pre",
      countdownSec: Math.max(0, params.start - params.nowSec),
      refundEscapeOpen: false,
      targetReached: false,
      fillPct: 0,
    };
  }
  const targetEth = params.targetEthWei ?? 2n * 10n ** 18n;
  const totalEth = params.totalEthWei ?? 0n;
  const targetReached = (params.targetHitAt ?? 0) > 0 || (targetEth > 0n && totalEth >= targetEth);
  const missedTargetAtExpiry =
    !params.finalized &&
    !params.failed &&
    params.end > 0 &&
    params.nowSec >= params.end &&
    !targetReached;

  const phase: GenesisUiPhase = params.finalized
    ? "finalized"
    : params.failed || missedTargetAtExpiry
      ? "failed"
      : params.nowSec < params.start
        ? "pre"
        : params.nowSec < params.end
          ? targetReached
            ? "open_overflow"
            : "open_seeking_target"
          : "awaiting_finalize";

  const countdownSec =
    phase === "pre"
      ? Math.max(0, params.start - params.nowSec)
      : phase === "open_seeking_target" || phase === "open_overflow"
        ? Math.max(0, params.end - params.nowSec)
        : 0;

  const refundEscapeOpen =
    phase === "awaiting_finalize" &&
    params.end > 0 &&
    params.nowSec >= params.end + GENESIS_REFUND_ESCAPE_SEC;

  const fillPct = targetEth > 0n ? Number((totalEth * 10_000n) / targetEth) / 100 : 0;

  return { phase, countdownSec, refundEscapeOpen, targetReached, fillPct };
}

/**
 * Formats Genesis fillBps with 1-decimal precision (e.g. 50 bps -> "0.5", 150 bps -> "1.5")
 * while flooring below 10_000 bps so < 2 ETH never falsely rounds up to 100%.
 */
export function formatGenesisFillPct(fillBps: number): string {
  if (!Number.isFinite(fillBps) || fillBps <= 0) return "0.0";
  if (fillBps < 10_000) {
    return (Math.floor(fillBps / 10) / 10).toFixed(1);
  }
  const tenths = Math.round(fillBps / 10);
  return tenths % 10 === 0 ? String(tenths / 10) : (tenths / 10).toFixed(1);
}

/** True while a connected wallet's initial on-chain account status is still fetching. */
export function isAccountStatusLoading(
  address: string | null | undefined,
  loadingMiner: boolean,
  minerStatus: unknown,
): boolean {
  return Boolean(address) && loadingMiner && !minerStatus;
}

/**
 * Resolves the Miner-tab banner CTA when a Trader inspects the Miner workspace so
 * "BUY PULSE FIRST" stays clickable to route back to the Trader Buy panel.
 */
export function resolveMinerTabBannerCta(params: {
  canEnterMiner: boolean;
  busy: boolean;
  connecting: boolean;
  genesisFinalized?: boolean;
  loadingAccount?: boolean;
}): { label: string; disabled: boolean; action: "enter_miner" | "goto_trader" } {
  if (params.genesisFinalized === false) {
    return { label: "OPENS POST-GENESIS", disabled: true, action: "goto_trader" };
  }
  if (params.loadingAccount) {
    return { label: "SYNCING...", disabled: true, action: "goto_trader" };
  }
  const disabled = params.busy || params.connecting;
  if (params.canEnterMiner) {
    return { label: "SWITCH TO MINER", disabled, action: "enter_miner" };
  }
  return { label: "BUY PULSE FIRST", disabled, action: "goto_trader" };
}

export type PulseGenesisGateKind = "none" | "pre_launch" | "genesis_failed" | "claim_genesis";

export interface PulseGenesisGateState {
  kind: PulseGenesisGateKind;
  minerActionsLocked: boolean;
  headline: string;
  ctaLabel: string;
}

/**
 * Shared Genesis gate for /pulse so pre-Genesis visitors, failed-Genesis refund claimants,
 * and unclaimed Genesis participants always see an explicit next step instead of a dead end.
 */
export function resolvePulseGenesisGate(params: {
  deployed: boolean;
  genesisFinalized: boolean;
  genesisFailed: boolean;
  phase: GenesisUiPhase;
  joined: boolean;
  claimed: boolean;
  refunded: boolean;
  estimatedAllocationWei: bigint;
  ethDepositedWei: bigint;
}): PulseGenesisGateState {
  if (!params.deployed) {
    return {
      kind: "pre_launch",
      minerActionsLocked: true,
      headline: "MINING OPENS POST-GENESIS",
      ctaLabel: "VIEW GENESIS",
    };
  }
  if (params.genesisFailed || params.phase === "failed") {
    const canRefund = params.joined && !params.refunded && params.ethDepositedWei > 0n;
    return {
      kind: "genesis_failed",
      minerActionsLocked: true,
      headline: canRefund
        ? `GENESIS CLOSED < 2 ETH · ${formatEth(params.ethDepositedWei)} REFUND READY`
        : "GENESIS CLOSED < 2 ETH · 100% REFUNDS OPEN",
      ctaLabel: canRefund ? "CLAIM REFUND" : "VIEW GENESIS",
    };
  }
  if (!params.genesisFinalized) {
    const headline =
      params.phase === "awaiting_finalize"
        ? "GENESIS CLOSED · FINALIZE LP TO START MINING"
        : params.joined
          ? "GENESIS JOINED · MINING OPENS AFTER LP BURN"
          : params.phase === "open_seeking_target" || params.phase === "open_overflow"
            ? "GENESIS LIVE · JOIN BEFORE MINING OPENS"
            : "GENESIS NOT OPEN YET · MINING OPENS AFTER LP BURN";
    return {
      kind: "pre_launch",
      minerActionsLocked: true,
      headline,
      ctaLabel: params.phase === "awaiting_finalize" ? "FINALIZE ON HOME" : "GO TO GENESIS",
    };
  }
  if (params.joined && !params.claimed) {
    const compactAlloc = formatCompactNumber(params.estimatedAllocationWei, {
      unit: "PULSE",
    }).short;
    return {
      kind: "claim_genesis",
      minerActionsLocked: false,
      headline: `UNCLAIMED GENESIS · ${compactAlloc}`,
      ctaLabel: `CLAIM ${compactAlloc} · 0% FEE`,
    };
  }
  return { kind: "none", minerActionsLocked: false, headline: "", ctaLabel: "" };
}

/** Computes current UTC day number and exact seconds remaining until the next 00:00:00 UTC reset. */
export function computeUtcDayClock(nowMs: number): { utcDay: number; secondsLeft: number } {
  const nowSec = Math.floor(nowMs / 1000);
  const utcDay = Math.floor(nowSec / 86400);
  const nextMidnight = (utcDay + 1) * 86400;
  return { utcDay, secondsLeft: Math.max(0, nextMidnight - nowSec) };
}

/**
 * Maintains a short direct-RPC freshness window after any user tx or UTC/Genesis boundary so
 * periodic 30s polls hitting Worker's 90s D1 cache never roll the UI backwards to stale state.
 */
export function resolveTelemetryFreshWindow(
  freshRequested: boolean,
  nowMs: number,
  currentFreshUntilMs: number,
  windowMs = TELEMETRY_FRESH_WINDOW_MS,
): { useFresh: boolean; nextFreshUntilMs: number } {
  if (freshRequested) {
    return { useFresh: true, nextFreshUntilMs: Math.max(currentFreshUntilMs, nowMs + windowMs) };
  }
  return { useFresh: nowMs < currentFreshUntilMs, nextFreshUntilMs: currentFreshUntilMs };
}

export interface RescueWindowState {
  blocksElapsed: number;
  ready: boolean;
  expired: boolean;
}

/**
 * Mirrors PulseToken.executeRescue block window: ready strictly when
 * RESCUE_MIN_DELAY_BLOCKS (2) <= currentBlock - commitBlock <= RESCUE_EXPIRY_BLOCKS (1800).
 */
export function computeRescueWindowState(
  commitBlock: bigint,
  currentBlock: bigint,
): RescueWindowState {
  if (commitBlock <= 0n || currentBlock < commitBlock) {
    return { blocksElapsed: 0, ready: false, expired: false };
  }
  const blocksElapsed = Number(currentBlock - commitBlock);
  const expired = blocksElapsed > RESCUE_EXPIRY_BLOCKS;
  const ready = blocksElapsed >= RESCUE_MIN_DELAY_BLOCKS && !expired;
  return { blocksElapsed, ready, expired };
}

export interface CompactNumberResult {
  short: string;
  exact: string;
  abbreviated: boolean;
}

function trimTrailingZeros(s: string): string {
  return s.includes(".") ? s.replace(/\.?0+$/, "") : s;
}

function formatScaledCompact(abs: number): string {
  const formatUnit = (scaled: number, suffix: string): string => {
    const decimals = scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2;
    return `${trimTrailingZeros(scaled.toFixed(decimals))}${suffix}`;
  };
  if (abs >= 1_000_000_000) return formatUnit(abs / 1_000_000_000, "B");
  if (abs >= 1_000_000) return formatUnit(abs / 1_000_000, "M");
  if (abs >= 1_000) return formatUnit(abs / 1_000, "K");
  if (abs >= 100) return trimTrailingZeros(abs.toFixed(1));
  if (abs >= 1) return trimTrailingZeros(abs.toFixed(2));
  if (abs >= 0.0001) return trimTrailingZeros(abs.toFixed(4));
  if (abs > 0) return "<0.0001";
  return "0";
}

function weiToDecimalString(wei: bigint, decimals: number, maxFrac: number): string {
  const neg = wei < 0n;
  const abs = neg ? -wei : wei;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const rem = abs % base;
  const wholeFormatted = whole.toLocaleString("en-US");
  if (rem === 0n || maxFrac <= 0) return `${neg ? "-" : ""}${wholeFormatted}`;
  const fracRaw = rem.toString().padStart(decimals, "0").slice(0, maxFrac);
  const fracTrimmed = fracRaw.replace(/0+$/, "");
  if (!fracTrimmed) return `${neg ? "-" : ""}${wholeFormatted}`;
  return `${neg ? "-" : ""}${wholeFormatted}.${fracTrimmed}`;
}

/**
 * Shared number normalizer for compact display (e.g. 1234.0334 -> "1.23K") paired with its exact
 * human-readable value for hover/tap inspection.
 */
export function formatCompactNumber(
  value: number | bigint,
  opts?: {
    decimals?: number;
    unit?: string;
    maxExactDecimals?: number;
  },
): CompactNumberResult {
  const unitSuffix = opts?.unit ? ` ${opts.unit}` : "";
  const maxExactDecimals = opts?.maxExactDecimals ?? 6;

  let num: number;
  let exactNum: string;
  if (typeof value === "bigint") {
    const decimals = opts?.decimals ?? 18;
    num = Number(value) / 10 ** decimals;
    exactNum = weiToDecimalString(value, decimals, maxExactDecimals);
  } else {
    num = Number.isFinite(value) ? value : 0;
    exactNum = num.toLocaleString("en-US", {
      minimumFractionDigits: 0,
      maximumFractionDigits: maxExactDecimals,
    });
  }

  const sign = num < 0 ? "-" : "";
  const abs = Math.abs(num);
  const shortCore = `${sign}${formatScaledCompact(abs)}`;
  const normalizedExact = exactNum.replace(/,/g, "");
  const abbreviated = abs >= 1_000 || shortCore !== normalizedExact;

  return {
    short: `${shortCore}${unitSuffix}`,
    exact: `${exactNum}${unitSuffix}`,
    abbreviated,
  };
}

const KNOWN_ERROR_PATTERNS: ReadonlyArray<{ pattern: RegExp; message: string }> = [
  {
    pattern: /user rejected|user denied|rejected the request|action_rejected|code:\s*4001/i,
    message: "Transaction cancelled.",
  },
  {
    pattern: /wallet rpc unreachable/i,
    message: "Wallet RPC unreachable — update network RPC URL in wallet settings.",
  },
  {
    pattern: /wallet rpc points to an older testnet/i,
    message: "Wallet RPC points to an older testnet — update network RPC URL in wallet settings.",
  },
  {
    pattern: /wallet has a pending prompt/i,
    message: "Wallet has a pending prompt — check your wallet or reopen the app and retry.",
  },
  {
    pattern: /wallet rejected tx/i,
    message: "Wallet rejected tx (stale nonce or RPC) — clear wallet activity/nonce and retry.",
  },
  {
    pattern:
      /requested resource not available|resource unavailable|already pending|code:\s*-32002/i,
    message: "Wallet RPC offline or pending prompt — update network RPC URL or reopen wallet.",
  },
  {
    pattern: /insufficient funds|exceeds the balance|not enough eth/i,
    message: "Insufficient ETH for amount + gas.",
  },
  {
    pattern:
      /too little received|too much requested|v3toolittlereceived|v3toomuchrequested|transaction too old|slippage/i,
    message: "Price moved past slippage limit — raise slippage or retry.",
  },
  {
    pattern: /\bstf\b|safe transfer failed|transfer_from_failed|insufficient allowance/i,
    message: "Token transfer failed — check balance and approval.",
  },
  {
    pattern: /genesisnotopen/i,
    message: "Genesis window is closed or not open yet.",
  },
  {
    pattern: /genesisstillopen/i,
    message: "Genesis is still open — wait for the countdown to finish.",
  },
  {
    pattern: /alreadyjoinedgenesis|genesisalreadyjoined/i,
    message: "This wallet already joined Genesis.",
  },
  {
    pattern: /invalidgenesisdeposit/i,
    message: "Genesis deposit must be between 0.01 and 0.1 ETH.",
  },
  {
    pattern: /genesisalreadyresolved|genesisalreadyfinalized/i,
    message: "Genesis is already settled.",
  },
  {
    pattern: /genesisnotfinalized/i,
    message: "Genesis has not finalized yet.",
  },
  {
    pattern: /genesisnotfailed/i,
    message: "Refunds only open if Genesis finishes below 2 ETH (or 7d after close).",
  },
  {
    pattern: /notgenesisparticipant/i,
    message: "This wallet did not join Genesis.",
  },
  {
    pattern: /alreadyclaimedgenesis/i,
    message: "Genesis allocation already claimed.",
  },
  {
    pattern: /alreadyrefundedgenesis/i,
    message: "Genesis ETH already refunded.",
  },
  {
    pattern: /alreadyminer/i,
    message: "Wallet is already in Miner Mode.",
  },
  {
    pattern: /notminer/i,
    message: "Wallet is not in Miner Mode.",
  },
  {
    pattern: /minermodelocked/i,
    message: "Miner balance is locked — exit to Trader Mode first.",
  },
  {
    pattern: /alreadypulsedtoday/i,
    message: "Already pulsed for this UTC day.",
  },
  {
    pattern: /zeroeligiblebalance/i,
    message: "New Miner balance activates next UTC day.",
  },
  {
    pattern: /invalidpow/i,
    message: "PoW nonce expired across UTC reset — tap Pulse again.",
  },
  {
    pattern: /invalidsecret|vaultmismatch/i,
    message: "Secret S does not match this Miner's Vault Hash.",
  },
  {
    pattern: /secretreused/i,
    message: "Generate a fresh Secret S (previous secret cannot be reused).",
  },
  {
    pattern: /invalidvaulthash/i,
    message: "Invalid Vault Hash — regenerate Secret S and retry.",
  },
  {
    pattern: /forbiddenmineraddress/i,
    message: "This system address cannot enter Miner Mode.",
  },
  {
    pattern: /belowminminerhold/i,
    message: "Balance is below the 100 PULSE Miner minimum.",
  },
  {
    pattern: /epochnotclosed/i,
    message: "Today's UTC epoch is still open — compound closed days tomorrow.",
  },
  {
    pattern: /nothingtoclaim/i,
    message: "No unclaimed rewards available yet.",
  },
  {
    pattern: /cooldownactive/i,
    message: "Cooldown active — wait before flushing again.",
  },
  {
    pattern: /insufficientflushamount/i,
    message: "Fee converter balance is below minimum flush threshold.",
  },
  {
    pattern: /twapdeviationtoohigh/i,
    message: "Pool spot price deviates too far from TWAP — retry shortly.",
  },
  {
    pattern: /poolempty|poolnotset|zerotwapquote/i,
    message: "Liquidity pool not ready yet.",
  },
  {
    pattern: /rescuetargetnotclean|invalidrescuetarget/i,
    message: "Connect a clean non-Miner wallet with 0 PULSE to receive the rescue.",
  },
  {
    pattern: /rescuecommitmissing/i,
    message: "Submit Step 1 Rescue Commit before Step 2.",
  },
  {
    pattern: /rescuedelaynotmet|rescuenotready/i,
    message: "Wait at least 2 blocks after Step 1 commit.",
  },
  {
    pattern: /rescuecommitexpired|rescueexpired/i,
    message: "Rescue commit expired — submit Step 1 again.",
  },
  {
    pattern: /rescuecommitmismatch/i,
    message: "Address or Secret S does not match your Step 1 commit.",
  },
  {
    pattern: /tx queued behind stale wallet nonce/i,
    message: "Tx queued behind stale wallet nonce — clear wallet activity/nonce and retry.",
  },
  {
    pattern: /tx still pending/i,
    message: "Tx still pending — check your wallet activity before retrying.",
  },
  {
    pattern: /nonce too low|nonce has already been used|replacement transaction underpriced/i,
    message: "Wallet nonce out of sync — clear wallet activity/nonce and retry.",
  },
  {
    pattern: /invalid merged permissions/i,
    message:
      "Wallet permissions out of sync — disconnect this site in MetaMask Connected Sites, reload, and reconnect.",
  },
  {
    pattern: /internal json-rpc error|failed to fetch|unable to connect|network error|timeout/i,
    message: "Network RPC error — check connection or wallet network settings and retry.",
  },
];

const ERROR_DECODE_ABIS = [PULSE_TOKEN_ABI, FEE_CONVERTER_ABI] as const;

function tryDecodeRevertHex(hexData: string): string | null {
  if (!/^0x[0-9a-fA-F]{8,}$/.test(hexData)) return null;
  for (const abi of ERROR_DECODE_ABIS) {
    try {
      const decoded = decodeErrorResult({ abi, data: hexData as Hex });
      if (decoded.errorName) return decoded.errorName;
    } catch {
      // Try next ABI
    }
  }
  return null;
}

function collectErrorDiagnostics(err: unknown): {
  code: number | null;
  texts: string[];
  decodedErrorName: string | null;
} {
  const texts: string[] = [];
  let code: number | null = null;
  let decodedErrorName: string | null = null;

  let cur: unknown = err;
  for (let depth = 0; depth < 5 && cur != null; depth++) {
    if (typeof cur === "string") {
      texts.push(cur);
      break;
    }
    if (typeof cur !== "object") break;

    const obj = cur as {
      code?: unknown;
      shortMessage?: unknown;
      message?: unknown;
      details?: unknown;
      reason?: unknown;
      metaMessages?: unknown;
      data?: unknown;
      cause?: unknown;
    };

    if (code === null && typeof obj.code === "number") code = obj.code;
    if (typeof obj.reason === "string" && obj.reason.trim()) texts.push(obj.reason.trim());
    if (typeof obj.shortMessage === "string" && obj.shortMessage.trim()) {
      texts.push(obj.shortMessage.trim());
    }
    if (typeof obj.details === "string" && obj.details.trim()) texts.push(obj.details.trim());
    if (Array.isArray(obj.metaMessages)) {
      for (const line of obj.metaMessages) {
        if (typeof line === "string" && line.trim()) texts.push(line.trim());
      }
    }
    if (typeof obj.message === "string" && obj.message.trim()) texts.push(obj.message.trim());

    if (!decodedErrorName) {
      const rawData =
        typeof obj.data === "string"
          ? obj.data
          : obj.data && typeof obj.data === "object"
            ? ((obj.data as { data?: unknown; originalError?: { data?: unknown } }).data ??
              (obj.data as { originalError?: { data?: unknown } }).originalError?.data)
            : null;
      if (typeof rawData === "string") {
        decodedErrorName = tryDecodeRevertHex(rawData);
      }
    }

    cur = obj.cause;
  }

  if (!decodedErrorName) {
    const joined = texts.join("\n");
    const sigMatch = joined.match(/signature:\s*(0x[0-9a-fA-F]{8,})/i);
    if (sigMatch?.[1]) {
      decodedErrorName = tryDecodeRevertHex(sigMatch[1]);
    }
  }

  return { code, texts, decodedErrorName };
}

/**
 * Converts verbose viem/wallet/RPC error dumps into a crisp 1-line user-facing message.
 * Decodes custom Solidity error selectors and never leaks Contract Call calldata, Docs URLs,
 * or truncated "The contract function X reverted with the following reason:" headers.
 */
export function formatUserError(err: unknown, fallback = "Transaction failed. Try again."): string {
  const { code, texts, decodedErrorName } = collectErrorDiagnostics(err);
  if (code === 4001) return "Transaction cancelled.";

  const combined = [decodedErrorName ?? "", ...texts].filter(Boolean).join("\n");
  if (!combined.trim()) return fallback;

  for (const { pattern, message } of KNOWN_ERROR_PATTERNS) {
    if (pattern.test(combined)) return message;
  }

  const candidate = texts[0] ?? combined;
  // Strip viem's multi-line revert wrapper header so the actual reason on line 2 isn't chopped off
  const unwrapped = candidate
    .replace(
      /^The contract function "[^"]+" reverted(?:\s+with the following (?:reason|signature))?:?\s*/i,
      "",
    )
    .replace(/^Execution reverted(?: with reason)?:?\s*/i, "")
    .trim();

  const lines = unwrapped
    .split(/\r?\n/)
    .map((line) =>
      line.replace(/\s*(Contract Call|Request Arguments|Docs|Details|Version):.*$/i, "").trim(),
    )
    .filter((line) => line.length >= 3 && !/^0x[0-9a-f]{8,}$/i.test(line));
  // If line 1 is only a header ending with ":" (e.g. MetaMask multi-line wrapper), prefer the substantive line 2.
  const meaningfulLine = lines.length >= 2 && lines[0]?.endsWith(":") ? lines[1] : lines[0];

  if (!meaningfulLine) return fallback;
  return meaningfulLine.length > 120 ? `${meaningfulLine.slice(0, 117)}...` : meaningfulLine;
}

export interface AsyncRaceGuard {
  next: () => number;
  invalidate: () => void;
  isCurrent: (seq: number) => boolean;
}

/**
 * Monotonic generation guard preventing slow in-flight account fetches from overwriting state
 * after wallet switch or disconnect.
 */
export function createAsyncRaceGuard(): AsyncRaceGuard {
  let current = 0;
  return {
    next: () => {
      current += 1;
      return current;
    },
    invalidate: () => {
      current += 1;
    },
    isCurrent: (seq: number) => seq === current,
  };
}
