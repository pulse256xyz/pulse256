import { type Address, getAddress, isAddress } from "viem";
import type { GenesisUiPhase } from "./format";

export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as Address;
export const REFERRER_STORAGE_KEY = "pulse256_referrer";
export const GENESIS_MINER_POOL_WEI = 100_000n * 10n ** 18n;
export const GENESIS_STREAK_BONUS_PER_INVITE = 2;
export const GENESIS_MAX_BONUS_STREAK = 10;

export function parseReferrerAddress(raw: string | null | undefined): Address | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!isAddress(trimmed)) return null;
  const checksummed = getAddress(trimmed);
  if (checksummed === ZERO_ADDRESS) return null;
  return checksummed;
}

export function captureReferrerFromSearch(search: string): Address | null {
  if (!search) return null;
  const params = new URLSearchParams(search);
  return parseReferrerAddress(params.get("ref"));
}

export function loadStoredReferrer(): Address | null {
  if (typeof window === "undefined") return null;
  try {
    return parseReferrerAddress(window.localStorage.getItem(REFERRER_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function saveStoredReferrer(referrer: Address | null): void {
  if (typeof window === "undefined") return;
  try {
    if (referrer) {
      window.localStorage.setItem(REFERRER_STORAGE_KEY, referrer);
    } else {
      window.localStorage.removeItem(REFERRER_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota / private mode failures
  }
}

/**
 * Returns the pending ?ref= address only if it is valid, not self, and the user is not yet bound on-chain.
 */
export function getActivePendingReferrer(
  pendingReferrer: Address | null,
  connectedAddress: Address | null,
  onChainReferrer?: string | null,
): Address | null {
  if (parseReferrerAddress(onChainReferrer)) return null;
  if (!pendingReferrer) return null;
  if (connectedAddress && pendingReferrer.toLowerCase() === connectedAddress.toLowerCase()) {
    return null;
  }
  return pendingReferrer;
}

export function resolveReferrerArg(
  pendingReferrer: Address | null,
  connectedAddress: Address | null,
  onChainReferrer?: string | null,
): Address {
  return (
    getActivePendingReferrer(pendingReferrer, connectedAddress, onChainReferrer) ?? ZERO_ADDRESS
  );
}

/**
 * Clears localStorage pending referrer once the connected wallet is bound on-chain OR matches
 * the stored referrer itself (prevents self-ref link testing from polluting shared browsers).
 */
export function shouldClearStoredReferrer(
  storedReferrer: Address | null,
  connectedAddress: Address | null,
  onChainReferrer?: string | null,
): boolean {
  if (!storedReferrer) return false;
  if (parseReferrerAddress(onChainReferrer)) return true;
  if (connectedAddress && storedReferrer.toLowerCase() === connectedAddress.toLowerCase()) {
    return true;
  }
  return false;
}

export function resolveOrigin(explicitOrigin?: string): string {
  const raw =
    explicitOrigin ||
    (typeof window !== "undefined" && window.location?.origin
      ? window.location.origin
      : "https://pulse256.xyz");
  return raw.replace(/\/$/, "");
}

export function buildInviteUrl(address: Address, origin?: string): string {
  return `${resolveOrigin(origin)}/?ref=${getAddress(address)}`;
}

export function isGenesisInvitePhase(phase: GenesisUiPhase): boolean {
  return phase === "pre" || phase === "open_seeking_target" || phase === "open_overflow";
}

export function buildXShareUrl(params: {
  address: Address;
  origin?: string;
  phase?: GenesisUiPhase;
  fillPct?: number;
}): string {
  const inviteUrl = buildInviteUrl(params.address, params.origin);
  const phase = params.phase ?? "finalized";
  const genesisLive = isGenesisInvitePhase(phase);
  const fillTag =
    phase === "open_overflow" && typeof params.fillPct === "number" && params.fillPct >= 100
      ? ` (${Math.round(params.fillPct)}% filled — 24h overflow live)`
      : "";
  const text = genesisLive
    ? `Joining the Pulse256 ($PULSE) Genesis Pulse on Base${fillTag} — 0% pre-mine, 100% ETH permanently burned into LP, Keccak-256 Quantum Rescue.\n\nUse my link for 4.5% Miner entry (vs 5% standard) forever:`
    : "Mining $PULSE on Base — 21M hard cap, 0% pre-mine, Keccak-256 hash-locked Miner Mode.\n\nEnter Miner Mode at 4.5% fee (vs 5% standard) forever via my link:";
  const qs = new URLSearchParams({ text, url: inviteUrl });
  return `https://x.com/intent/tweet?${qs.toString()}`;
}

export interface GenesisBonusStreakInfo {
  invitesCounted: number;
  bonusDays: number;
  firstPulseDay: number;
  firstPulseMultiplier: number;
}

export function computeGenesisBonusStreak(genesisInvites: number): GenesisBonusStreakInfo {
  const clean = Math.max(0, Math.floor(genesisInvites));
  const invitesCounted = Math.min(5, clean);
  const bonusDays = Math.min(GENESIS_MAX_BONUS_STREAK, clean * GENESIS_STREAK_BONUS_PER_INVITE);
  const firstPulseDay = bonusDays + 1;
  const firstPulseMultiplier = Number((1 + (firstPulseDay - 1) * 0.05).toFixed(2));
  return { invitesCounted, bonusDays, firstPulseDay, firstPulseMultiplier };
}

export function estimateGenesisShareWei(
  selectedDepositWei: bigint,
  currentTotalEthWei: bigint,
  userAlreadyDepositedWei = 0n,
): bigint {
  if (userAlreadyDepositedWei > 0n) {
    if (currentTotalEthWei <= 0n) return 0n;
    return (GENESIS_MINER_POOL_WEI * userAlreadyDepositedWei) / currentTotalEthWei;
  }
  if (selectedDepositWei <= 0n) return 0n;
  return (GENESIS_MINER_POOL_WEI * selectedDepositWei) / (currentTotalEthWei + selectedDepositWei);
}
