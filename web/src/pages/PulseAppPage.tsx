import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { type Address, encodeFunctionData, type Hex, parseEther } from "viem";
import { BuyPulsePanel } from "../components/BuyPulsePanel";
import { CompactNumber } from "../components/CompactNumber";
import { DirectMinerTransfer } from "../components/DirectMinerTransfer";
import { InstallApp } from "../components/InstallApp";
import { PulsePad } from "../components/PulsePad";
import { QuantumRescueDrawer } from "../components/QuantumRescueDrawer";
import { SecretBackupModal } from "../components/SecretBackupModal";
import { pushToast } from "../components/Toast";
import { Tooltip } from "../components/Tooltip";
import { TuiButton, TuiRouterLink } from "../components/TuiAction";
import { InfoIcon, MinerIcon, SwapIcon } from "../components/TuiIcons";
import { TuiSkeleton } from "../components/TuiSkeleton";
import { UtcDayCountdown } from "../components/UtcDayCountdown";
import { fetchMinerStatus } from "../lib/api";
import {
  APP_CONFIG,
  computeMaxEthInputWithBuffer,
  computeMinSwapOut,
  DEFAULT_SWAP_SLIPPAGE_BPS,
  executeContractWrite,
  isDeployedAddress,
  isSwitchBuyPresetAvailable,
  PULSE_TOKEN_ABI,
  QUICK_BUY_ETH_PRESETS,
  QUOTER_V2_ABI,
  SWAP_ROUTER_02_ABI,
  trySendBatchedCalls,
} from "../lib/contracts";
import {
  computeEffectiveMinerStats,
  computeGenesisUiState,
  createAsyncRaceGuard,
  estimateTodayMinerRewardWei,
  formatCompactNumber,
  formatEpochDate,
  formatUserError,
  isAccountStatusLoading,
  resolvePulseGenesisGate,
  shortenAddress,
} from "../lib/format";
import { estimateGenesisShareWei, parseReferrerAddress, resolveReferrerArg } from "../lib/referral";
import {
  type GeneratedSecret,
  listEncryptedBackupsForAddress,
  matchesVaultHash,
  parseSecretInput,
  restoreSecretWithPasskeyPrf,
} from "../lib/secret";
import { useProtocol } from "../lib/wallet";

type AppMode = "trader" | "miner";

function maxBigInt(a: bigint, b: bigint): bigint {
  return a >= b ? a : b;
}

interface SwitchBuyPlan {
  mode: "min" | "preset";
  presetLabel: string;
  shortfallWei: bigint;
  ethInWei: bigint;
  minPulseOutWei: bigint;
  targetPulseWei: bigint;
}

const STREAK_DAYS = Array.from({ length: 21 }, (_, i) => i + 1);

/**
 * Compact mobile-consistent Pulse workspace (max-w-md on desktop & mobile alike):
 * - Defaults to TRADER (everyone's starting mode) and auto-switches to MINER when connected as Miner.
 * - Clearly badges your actual on-chain mode inside the switcher so you never lose context.
 * - Keeps the primary mode switch + daily Pulse button above the fold without scrolling.
 */
export function PulseAppPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const {
    address,
    ethBalanceWei,
    connecting,
    loadingData,
    loadingMiner,
    publicClient,
    walletClient,
    telemetry,
    minerStatus,
    pendingReferrer,
    connect,
    ensureTargetChain,
    refresh,
    waitForTx,
  } = useProtocol();

  const handleUtcRollover = useCallback(() => {
    void refresh({ fresh: true });
  }, [refresh]);

  const onChain = minerStatus?.onChain;
  const boundReferrer = parseReferrerAddress(onChain?.referral?.referrer);
  const hasReferralDiscount = Boolean(boundReferrer || pendingReferrer);
  const entryFeePct = hasReferralDiscount ? "4.5%" : "5.0%";
  const isMiner = Boolean(onChain?.isMiner);
  const currentMode: AppMode = address && isMiner ? "miner" : "trader";

  const explicitParam = searchParams.get("view");
  const [activeTab, setActiveTab] = useState<AppMode>(
    explicitParam === "miner" ? "miner" : "trader",
  );
  const userPickedTabRef = useRef(Boolean(explicitParam));

  // Auto-align default tab with connected wallet's actual on-chain mode unless user explicitly switched
  useEffect(() => {
    if (userPickedTabRef.current) return;
    setActiveTab(currentMode);
  }, [currentMode]);

  const [backupModalOpen, setBackupModalOpen] = useState(false);
  const [minBuyPlan, setMinBuyPlan] = useState<SwitchBuyPlan | null>(null);
  const [pendingBuyPlan, setPendingBuyPlan] = useState<SwitchBuyPlan | null>(null);
  const [quotingSwitch, setQuotingSwitch] = useState(false);
  const [quotingPreset, setQuotingPreset] = useState(false);
  const switchPresetGuardRef = useRef(createAsyncRaceGuard());
  const [switchStepLabel, setSwitchStepLabel] = useState("LOCKING...");
  const [exitSecretInput, setExitSecretInput] = useState("");
  const [previewExitBps, setPreviewExitBps] = useState(telemetry.yield.liveExitTaxBps);
  const [unlockingVault, setUnlockingVault] = useState(false);
  const [busy, setBusy] = useState(false);
  const [claimingGenesis, setClaimingGenesis] = useState(false);

  const selectTab = (next: AppMode) => {
    userPickedTabRef.current = true;
    setActiveTab(next);
    setSearchParams({ view: next }, { replace: true });
  };

  const prevAddressRef = useRef<Address | null>(address);
  useEffect(() => {
    if (prevAddressRef.current === address) return;
    prevAddressRef.current = address;
    userPickedTabRef.current = false;
    setExitSecretInput("");
    setMinBuyPlan(null);
    setPendingBuyPlan(null);
    setQuotingPreset(false);
  }, [address]);

  const miner = onChain?.miner;
  const balanceWei = BigInt(onChain?.balance || "0");
  const minHoldWei = BigInt(telemetry.network.minMinerHold || "100000000000000000000");
  const pulsedToday = Boolean(miner?.pulsedToday);
  const unclaimed = onChain?.unclaimedEpochs ?? [];
  const totalUnclaimedEmission = unclaimed.reduce((acc, e) => acc + BigInt(e.emissionReward), 0n);
  const totalUnclaimedFee = unclaimed.reduce((acc, e) => acc + BigInt(e.feeReward), 0n);
  const totalUnclaimed = totalUnclaimedEmission + totalUnclaimedFee;

  const minerVaultHash = miner?.vaultHash as Hex | undefined;
  const hasMinerPasskeyVault = Boolean(
    address &&
      listEncryptedBackupsForAddress(address).some(
        (b) => !minerVaultHash || b.vaultHash.toLowerCase() === minerVaultHash.toLowerCase(),
      ),
  );

  const {
    effectiveStreak: streak,
    multiplier,
    pendingNextDayWei,
    hashPowerWei,
  } = computeEffectiveMinerStats({
    isMiner,
    balanceWei,
    rawStreak: miner?.streak ?? 0,
    lastPulseEpoch: miner?.lastPulseEpoch ?? 0,
    currentEpoch: telemetry.network.currentEpoch,
    pulsedToday,
    todayWeightWei: BigInt(miner?.todayWeight || "0"),
    pendingBalanceEpoch: miner?.pendingBalanceEpoch ?? 0,
    pendingBalanceDeltaWei: BigInt(miner?.pendingBalanceDelta || "0"),
  });

  useEffect(() => {
    if (!address || !isMiner || !isDeployedAddress(APP_CONFIG.pulseTokenAddress)) {
      setPreviewExitBps(telemetry.yield.liveExitTaxBps);
      return;
    }
    let cancelled = false;
    void publicClient
      .readContract({
        address: APP_CONFIG.pulseTokenAddress,
        abi: PULSE_TOKEN_ABI,
        functionName: "previewExitFeeBps",
        args: [balanceWei + totalUnclaimed],
      })
      .then((bps) => {
        if (!cancelled) setPreviewExitBps(Number(bps));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [address, balanceWei, isMiner, publicClient, telemetry.yield.liveExitTaxBps, totalUnclaimed]);

  const handleAutoCompound = async () => {
    if (!address) {
      void connect();
      return;
    }
    if (!walletClient || unclaimed.length === 0 || busy) return;
    setBusy(true);
    try {
      if (!(await ensureTargetChain())) return;
      const hash = await executeContractWrite(publicClient, walletClient, {
        address: APP_CONFIG.pulseTokenAddress,
        abi: PULSE_TOKEN_ABI,
        functionName: "compoundRewards",
        args: [unclaimed.map((u) => BigInt(u.epoch))],
        account: address,
      });
      await waitForTx(hash);
      pushToast("success", "Rewards compounded at 0% fee.");
    } catch (err) {
      pushToast("error", formatUserError(err, "Auto-compound failed."));
    } finally {
      setBusy(false);
    }
  };

  const handleClaimGenesis = async () => {
    if (!address) {
      void connect();
      return;
    }
    if (!walletClient || claimingGenesis) return;
    setClaimingGenesis(true);
    try {
      if (!(await ensureTargetChain())) return;
      const hash = await executeContractWrite(publicClient, walletClient, {
        address: APP_CONFIG.pulseTokenAddress,
        abi: PULSE_TOKEN_ABI,
        functionName: "claimGenesis",
        account: address,
      });
      await waitForTx(hash);
      selectTab("miner");
      pushToast("success", "Genesis allocation claimed into Miner Mode.");
    } catch (err) {
      pushToast("error", formatUserError(err, "Genesis claim failed."));
    } finally {
      setClaimingGenesis(false);
    }
  };

  const handleSwitchToMinerClick = async () => {
    if (!telemetry.genesis.finalized) return;
    if (!address) {
      void connect();
      return;
    }
    if (!(await ensureTargetChain())) return;

    if (balanceWei >= minHoldWei) {
      setMinBuyPlan(null);
      setPendingBuyPlan(null);
      setBackupModalOpen(true);
      return;
    }

    // Smooth 1-flow Buy + Switch: auto-quote exact ETH needed to clear Miner minimum
    if (
      !isDeployedAddress(APP_CONFIG.wethAddress) ||
      !isDeployedAddress(APP_CONFIG.swapRouterAddress) ||
      !isDeployedAddress(APP_CONFIG.quoterV2Address)
    ) {
      pushToast("error", "Swap router unavailable — buy PULSE first.");
      return;
    }

    setQuotingSwitch(true);
    try {
      const shortfallWei = minHoldWei - balanceWei;
      // Add 3% PULSE cushion so swap output clears minHoldWei cleanly after any pool tick
      const targetPulseWei = (shortfallWei * 103n) / 100n;
      const lpFee = telemetry.genesis.lpFee || 3000;
      const { result } = await publicClient.simulateContract({
        address: APP_CONFIG.quoterV2Address,
        abi: QUOTER_V2_ABI,
        functionName: "quoteExactOutputSingle",
        args: [
          {
            tokenIn: APP_CONFIG.wethAddress,
            tokenOut: APP_CONFIG.pulseTokenAddress,
            amount: targetPulseWei,
            fee: lpFee,
            sqrtPriceLimitX96: 0n,
          },
        ],
      });
      const quotedEthWei = result[0];
      const ethInWei = computeMaxEthInputWithBuffer(quotedEthWei, DEFAULT_SWAP_SLIPPAGE_BPS);
      if (ethInWei <= 0n) {
        pushToast("error", "Unable to quote PULSE — try buying on Trader tab.");
        return;
      }
      if (ethBalanceWei !== null && ethInWei > ethBalanceWei) {
        const neededStr = formatCompactNumber(ethInWei, { unit: "ETH" }).short;
        pushToast("error", `Need ~${neededStr} to buy PULSE and enter Miner Mode.`);
        return;
      }
      const initialPlan: SwitchBuyPlan = {
        mode: "min",
        presetLabel: "MIN",
        shortfallWei,
        ethInWei,
        minPulseOutWei: shortfallWei,
        targetPulseWei,
      };
      setMinBuyPlan(initialPlan);
      setPendingBuyPlan(initialPlan);
      setBackupModalOpen(true);
    } catch (err) {
      pushToast("error", formatUserError(err, "Unable to quote ETH for Miner Mode."));
    } finally {
      setQuotingSwitch(false);
    }
  };

  const handleSelectSwitchBuyPreset = async (
    label: "MIN" | (typeof QUICK_BUY_ETH_PRESETS)[number],
  ) => {
    if (!minBuyPlan) return;
    if (label === "MIN") {
      switchPresetGuardRef.current.invalidate();
      setQuotingPreset(false);
      setPendingBuyPlan(minBuyPlan);
      return;
    }
    const presetEthWei = parseEther(label);
    if (!isSwitchBuyPresetAvailable(presetEthWei, minBuyPlan.ethInWei, ethBalanceWei)) return;

    const seq = switchPresetGuardRef.current.next();
    setQuotingPreset(true);
    try {
      const lpFee = telemetry.genesis.lpFee || 3000;
      const { result } = await publicClient.simulateContract({
        address: APP_CONFIG.quoterV2Address,
        abi: QUOTER_V2_ABI,
        functionName: "quoteExactInputSingle",
        args: [
          {
            tokenIn: APP_CONFIG.wethAddress,
            tokenOut: APP_CONFIG.pulseTokenAddress,
            amountIn: presetEthWei,
            fee: lpFee,
            sqrtPriceLimitX96: 0n,
          },
        ],
      });
      if (!switchPresetGuardRef.current.isCurrent(seq)) return;
      const quotedPulseOut = result[0];
      if (quotedPulseOut < minBuyPlan.shortfallWei) {
        pushToast("error", `${label} ETH is below the minimum PULSE required for Miner Mode.`);
        return;
      }
      const slipMinOut = computeMinSwapOut(quotedPulseOut, DEFAULT_SWAP_SLIPPAGE_BPS);
      setPendingBuyPlan({
        mode: "preset",
        presetLabel: label,
        shortfallWei: minBuyPlan.shortfallWei,
        ethInWei: presetEthWei,
        minPulseOutWei: maxBigInt(slipMinOut, minBuyPlan.shortfallWei),
        targetPulseWei: quotedPulseOut,
      });
    } catch (err) {
      if (switchPresetGuardRef.current.isCurrent(seq)) {
        pushToast("error", formatUserError(err, `Unable to quote ${label} ETH.`));
      }
    } finally {
      if (switchPresetGuardRef.current.isCurrent(seq)) setQuotingPreset(false);
    }
  };

  const handleJumpToTraderBuy = () => {
    switchPresetGuardRef.current.invalidate();
    setBackupModalOpen(false);
    setMinBuyPlan(null);
    setPendingBuyPlan(null);
    setQuotingPreset(false);
    selectTab("trader");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleSwitchToMinerConfirmed = async (secret: GeneratedSecret) => {
    switchPresetGuardRef.current.invalidate();
    setBackupModalOpen(false);
    const buyPlan = pendingBuyPlan;
    setMinBuyPlan(null);
    setPendingBuyPlan(null);
    setQuotingPreset(false);
    if (!walletClient || !address || busy) return;
    setBusy(true);
    setSwitchStepLabel(buyPlan ? "BUYING & LOCKING..." : "LOCKING...");
    try {
      if (!(await ensureTargetChain())) return;
      const refArg = resolveReferrerArg(pendingReferrer, address, onChain?.referral?.referrer);
      const lpFee = telemetry.genesis.lpFee || 3000;

      if (buyPlan) {
        // Re-quote live pool right before signing so volatile ticks never revert on stale quotes
        let effectiveEthInWei = buyPlan.ethInWei;
        let effectiveMinOutWei = buyPlan.minPulseOutWei;
        try {
          if (buyPlan.mode === "min") {
            const { result } = await publicClient.simulateContract({
              address: APP_CONFIG.quoterV2Address,
              abi: QUOTER_V2_ABI,
              functionName: "quoteExactOutputSingle",
              args: [
                {
                  tokenIn: APP_CONFIG.wethAddress,
                  tokenOut: APP_CONFIG.pulseTokenAddress,
                  amount: buyPlan.targetPulseWei,
                  fee: lpFee,
                  sqrtPriceLimitX96: 0n,
                },
              ],
            });
            const refreshedEthIn = computeMaxEthInputWithBuffer(
              result[0],
              DEFAULT_SWAP_SLIPPAGE_BPS,
            );
            if (refreshedEthIn > (buyPlan.ethInWei * 110n) / 100n) {
              pushToast("error", "PULSE price moved >10% — tap Switch to Miner to re-quote.");
              return;
            }
            if (refreshedEthIn > 0n) {
              effectiveEthInWei = refreshedEthIn;
            }
          } else {
            const { result } = await publicClient.simulateContract({
              address: APP_CONFIG.quoterV2Address,
              abi: QUOTER_V2_ABI,
              functionName: "quoteExactInputSingle",
              args: [
                {
                  tokenIn: APP_CONFIG.wethAddress,
                  tokenOut: APP_CONFIG.pulseTokenAddress,
                  amountIn: buyPlan.ethInWei,
                  fee: lpFee,
                  sqrtPriceLimitX96: 0n,
                },
              ],
            });
            const slipMin = computeMinSwapOut(result[0], DEFAULT_SWAP_SLIPPAGE_BPS);
            effectiveMinOutWei = maxBigInt(slipMin, buyPlan.shortfallWei);
          }
        } catch {
          // Keep originally quoted values if transient quoter call fails
        }

        const buyCalldata = encodeFunctionData({
          abi: SWAP_ROUTER_02_ABI,
          functionName: "exactInputSingle",
          args: [
            {
              tokenIn: APP_CONFIG.wethAddress,
              tokenOut: APP_CONFIG.pulseTokenAddress,
              fee: lpFee,
              recipient: address,
              amountIn: effectiveEthInWei,
              amountOutMinimum: effectiveMinOutWei,
              sqrtPriceLimitX96: 0n,
            },
          ],
        });
        const lockCalldata = encodeFunctionData({
          abi: PULSE_TOKEN_ABI,
          functionName: "switchToMiner",
          args: [secret.vaultHash, refArg],
        });

        // Try EIP-5792 atomic 1-tx batch first (Coinbase Smart Wallet & EIP-5792 wallets)
        const batched = await trySendBatchedCalls(walletClient, {
          from: address,
          calls: [
            {
              to: APP_CONFIG.swapRouterAddress,
              data: buyCalldata,
              value: effectiveEthInWei,
            },
            {
              to: APP_CONFIG.pulseTokenAddress,
              data: lockCalldata,
            },
          ],
          isSettled: () =>
            publicClient.readContract({
              address: APP_CONFIG.pulseTokenAddress,
              abi: PULSE_TOKEN_ABI,
              functionName: "isMiner",
              args: [address],
            }),
        });
        if (batched) {
          await refresh({ fresh: true });
        }

        if (!batched) {
          setSwitchStepLabel("1/2 BUYING...");
          const buyHash = await executeContractWrite(publicClient, walletClient, {
            address: APP_CONFIG.swapRouterAddress,
            abi: SWAP_ROUTER_02_ABI,
            functionName: "exactInputSingle",
            args: [
              {
                tokenIn: APP_CONFIG.wethAddress,
                tokenOut: APP_CONFIG.pulseTokenAddress,
                fee: lpFee,
                recipient: address,
                amountIn: effectiveEthInWei,
                amountOutMinimum: effectiveMinOutWei,
                sqrtPriceLimitX96: 0n,
              },
            ],
            value: effectiveEthInWei,
            account: address,
          });
          await waitForTx(buyHash);

          setSwitchStepLabel("2/2 LOCKING...");
          const lockHash = await executeContractWrite(publicClient, walletClient, {
            address: APP_CONFIG.pulseTokenAddress,
            abi: PULSE_TOKEN_ABI,
            functionName: "switchToMiner",
            args: [secret.vaultHash, refArg],
            account: address,
          });
          await waitForTx(lockHash);
        }
      } else {
        const hash = await executeContractWrite(publicClient, walletClient, {
          address: APP_CONFIG.pulseTokenAddress,
          abi: PULSE_TOKEN_ABI,
          functionName: "switchToMiner",
          args: [secret.vaultHash, refArg],
          account: address,
        });
        await waitForTx(hash);
      }

      selectTab("miner");
      pushToast("success", "Miner Mode active.");
    } catch (err) {
      pushToast("error", formatUserError(err, "Switch to Miner failed."));
    } finally {
      setBusy(false);
    }
  };

  const handleUnlockExitVault = async () => {
    if (!address) return;
    setUnlockingVault(true);
    const res = await restoreSecretWithPasskeyPrf({ address, vaultHash: minerVaultHash });
    if (res.ok && res.secretHex) {
      setExitSecretInput(res.secretHex);
      pushToast("success", "Secret S unlocked from Passkey.");
    } else {
      pushToast("error", res.message);
    }
    setUnlockingVault(false);
  };

  const handleSwitchToTrader = async () => {
    if (!address) {
      void connect();
      return;
    }
    if (!walletClient) return;
    let secretHex: Hex;
    try {
      secretHex = parseSecretInput(exitSecretInput);
    } catch (err) {
      pushToast("error", formatUserError(err, "Invalid Secret S."));
      return;
    }
    if (minerVaultHash && !matchesVaultHash(secretHex, minerVaultHash)) {
      pushToast("error", "Secret S does not match this Miner's Vault Hash.");
      return;
    }

    if (busy) return;
    setBusy(true);
    try {
      if (!(await ensureTargetChain())) return;
      const fresh = await fetchMinerStatus(address);
      const freshVaultHash = fresh?.onChain?.miner?.vaultHash ?? minerVaultHash;
      if (freshVaultHash && !matchesVaultHash(secretHex, freshVaultHash)) {
        pushToast("error", "Secret S does not match this Miner's Vault Hash.");
        return;
      }
      const epochsToClaim = (fresh?.onChain?.unclaimedEpochs ?? unclaimed).map((u) =>
        BigInt(u.epoch),
      );
      const hash = await executeContractWrite(publicClient, walletClient, {
        address: APP_CONFIG.pulseTokenAddress,
        abi: PULSE_TOKEN_ABI,
        functionName: "switchToTrader",
        args: [secretHex, epochsToClaim],
        account: address,
      });
      await waitForTx(hash);
      setExitSecretInput("");
      selectTab("trader");
      pushToast("success", "Exited to Trader Mode.");
    } catch (err) {
      pushToast("error", formatUserError(err, "Switch to Trader failed."));
    } finally {
      setBusy(false);
    }
  };

  const accountLoading = isAccountStatusLoading(address, loadingMiner, minerStatus);
  const showSkeleton = loadingData || accountLoading;
  const g = telemetry.genesis;
  const userGenesis = onChain?.genesis;
  const totalEthWei = BigInt(g.totalEth || "0");
  const targetEthWei = BigInt(g.targetEth || "2000000000000000000");
  const userDepositedWei = BigInt(userGenesis?.ethDeposited || "0");
  const userEstAllocWei =
    BigInt(userGenesis?.estimatedAllocation || "0") ||
    estimateGenesisShareWei(0n, totalEthWei, userDepositedWei);
  const deployed = isDeployedAddress(APP_CONFIG.pulseTokenAddress);
  const { phase: genesisPhase } = computeGenesisUiState({
    deployed,
    start: g.start,
    end: g.end,
    maxEnd: g.maxEnd,
    targetHitAt: g.targetHitAt,
    totalEthWei,
    targetEthWei,
    finalized: g.finalized,
    failed: g.failed,
    nowSec: Math.floor(Date.now() / 1000),
  });
  const genesisGate = resolvePulseGenesisGate({
    deployed,
    genesisFinalized: g.finalized,
    genesisFailed: g.failed,
    phase: genesisPhase,
    joined: Boolean(userGenesis?.joined),
    claimed: Boolean(userGenesis?.claimed),
    refunded: Boolean(userGenesis?.refunded),
    estimatedAllocationWei: userEstAllocWei,
    ethDepositedWei: userDepositedWei,
  });

  const todayEstReward = estimateTodayMinerRewardWei({
    pulsedToday,
    todayWeightWei: BigInt(miner?.todayWeight || "0"),
    todayTotalWeightWei:
      BigInt(miner?.todayTotalWeight || "0") || BigInt(miner?.todayWeight || "0"),
    todayActiveCount: Math.max(1, miner?.todayActiveCount ?? telemetry.network.activeNodes24h),
    remainingReserveWei: BigInt(telemetry.supply.remainingReserve || "0"),
    minMinerHoldWei: minHoldWei,
    todayFeePoolWei: BigInt(miner?.todayFeePool || "0"),
  });

  const pendingEthLabel = pendingBuyPlan
    ? formatCompactNumber(pendingBuyPlan.ethInWei, { unit: "ETH" }).short
    : "";
  const switchModalSummary =
    pendingBuyPlan && minBuyPlan ? (
      <div className="space-y-2">
        <div className="space-y-1">
          <div className="flex flex-wrap items-baseline gap-x-1">
            <span>Auto-buy</span>
            <strong className="text-[var(--accent)] tabular-nums">
              {quotingPreset
                ? "..."
                : `~${formatCompactNumber(pendingBuyPlan.targetPulseWei, { unit: "PULSE" }).short}`}
            </strong>
            <span className="whitespace-nowrap tabular-nums">
              ({pendingBuyPlan.mode === "min" && !pendingEthLabel.startsWith("<") ? "~" : ""}
              {pendingEthLabel})
            </span>
            <span aria-hidden="true">·</span>
            <strong className="whitespace-nowrap text-[var(--accent)]">{entryFeePct} fee</strong>
          </div>
          <div className="flex items-center justify-between gap-2 text-[10px] text-[var(--fg-muted)]">
            <span>More PULSE = higher Hash-Power.</span>
            <button
              type="button"
              onClick={handleJumpToTraderBuy}
              className="shrink-0 cursor-pointer font-bold tracking-wider text-[var(--accent)] uppercase transition-opacity hover:opacity-80"
            >
              CUSTOM →
            </button>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          {(["MIN", ...QUICK_BUY_ETH_PRESETS] as const).map((label) => {
            const active = pendingBuyPlan.presetLabel === label;
            const disabled =
              label !== "MIN" &&
              !isSwitchBuyPresetAvailable(parseEther(label), minBuyPlan.ethInWei, ethBalanceWei);
            return (
              <button
                key={label}
                type="button"
                disabled={disabled}
                onClick={() => void handleSelectSwitchBuyPreset(label)}
                className={`flex-1 cursor-pointer border py-1 text-center text-[10px] font-extrabold tracking-wider whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-30 ${
                  active
                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--bg)]"
                    : "border-[var(--line-strong)] bg-[var(--bg)] text-[var(--fg)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                }`}
              >
                {label}
              </button>
            );
          })}
          <span className="shrink-0 text-[10px] font-semibold text-[var(--fg-muted)]">ETH</span>
        </div>
      </div>
    ) : (
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          Locks{" "}
          <strong className="text-[var(--accent)] tabular-nums">
            {formatCompactNumber(balanceWei, { unit: "PULSE" }).short}
          </strong>{" "}
          as Hash-Power ·{" "}
          <strong className="whitespace-nowrap text-[var(--accent)]">{entryFeePct} fee</strong>
        </span>
        <button
          type="button"
          onClick={handleJumpToTraderBuy}
          className="shrink-0 cursor-pointer text-[10px] font-bold tracking-wider text-[var(--accent)] uppercase transition-opacity hover:opacity-80"
        >
          BUY MORE →
        </button>
      </div>
    );

  return (
    <div className="mx-auto max-w-md space-y-5">
      {/* Slim compact UTC Date strip — leaves maximum above-the-fold space for core actions */}
      <div className="flex items-center justify-between text-[10px] tracking-wider text-[var(--fg-muted)]">
        <strong className="text-[var(--accent)]">
          {formatEpochDate(telemetry.network.currentEpoch)}
        </strong>
        <span className="tabular-nums">
          RESET <UtcDayCountdown onRollover={handleUtcRollover} />
        </span>
      </div>

      {/* Genesis Lifecycle Gate — prevents pre-Genesis / unclaimed-Genesis dead ends on /pulse */}
      {!loadingData && genesisGate.kind !== "none" ? (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 border px-3.5 py-2.5 text-[11px] ${
            genesisGate.kind === "genesis_failed"
              ? "border-[var(--danger)]/60 bg-[var(--danger-dim)] text-[var(--danger)]"
              : "border-[var(--accent)]/60 bg-[var(--accent-dim)] text-[var(--fg)]"
          }`}
        >
          <span className="min-w-0 font-bold tracking-wider">{genesisGate.headline}</span>
          {genesisGate.kind === "claim_genesis" ? (
            <TuiButton
              variant="primary"
              disabled={claimingGenesis || busy || connecting}
              onClick={() => void handleClaimGenesis()}
              className="-mr-2 shrink-0 px-2 py-1 text-[11px]"
            >
              {claimingGenesis ? "CLAIMING..." : genesisGate.ctaLabel}
            </TuiButton>
          ) : (
            <TuiRouterLink
              to="/#genesis"
              variant="primary"
              className="-mr-2 shrink-0 px-2 py-1 text-[11px]"
            >
              {genesisGate.ctaLabel}
            </TuiRouterLink>
          )}
        </div>
      ) : null}

      {/* Unified Mode Switcher — explicitly badges your wallet's ACTUAL active mode */}
      <div
        role="tablist"
        aria-label="Protocol wallet mode"
        className="grid grid-cols-2 divide-x divide-[var(--line-strong)] border border-[var(--line-strong)] bg-[var(--surface)]"
      >
        <TuiButton
          role="tab"
          aria-selected={activeTab === "trader"}
          variant={activeTab === "trader" ? "primary" : "subtle"}
          active={activeTab === "trader"}
          onClick={() => selectTab("trader")}
          className={`w-full border-b-2 py-2.5 text-xs ${
            activeTab === "trader"
              ? "border-b-[var(--accent)] bg-[var(--accent-dim)]"
              : "border-b-transparent"
          }`}
        >
          <SwapIcon className="h-4 w-4 text-[16px]" />
          <span>TRADER</span>
          {!accountLoading && currentMode === "trader" ? (
            <span
              aria-hidden="true"
              className="tui-mode-blink inline-block h-2 w-2 shrink-0 bg-[var(--accent)]"
            />
          ) : null}
        </TuiButton>

        <TuiButton
          role="tab"
          aria-selected={activeTab === "miner"}
          variant={activeTab === "miner" ? "primary" : "subtle"}
          active={activeTab === "miner"}
          onClick={() => selectTab("miner")}
          className={`w-full border-b-2 py-2.5 text-xs ${
            activeTab === "miner"
              ? "border-b-[var(--accent)] bg-[var(--accent-dim)]"
              : "border-b-transparent"
          }`}
        >
          <MinerIcon className="h-4 w-4 text-[14px]" />
          <span>MINER</span>
          {!accountLoading && currentMode === "miner" ? (
            <span
              aria-hidden="true"
              className="tui-mode-blink inline-block h-2 w-2 shrink-0 bg-[var(--accent)]"
            />
          ) : null}
        </TuiButton>
      </div>

      {/* Compact Mode Rule (tracks selected tab) + Single Switch Action (tracks actual mode) */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] pb-3 text-[11px] text-[var(--fg-muted)]">
        <span className="min-w-0">
          {activeTab === "miner"
            ? "Mines daily · locked from trading."
            : "Trades at 0% tax · no mining."}
          {!(address && isMiner) && pendingReferrer && !boundReferrer ? (
            <span className="ml-1 text-[var(--accent)]">
              (4.5% via {shortenAddress(pendingReferrer)})
            </span>
          ) : null}
        </span>
        {address && isMiner ? (
          activeTab === "miner" ? (
            <TuiButton
              variant="secondary"
              onClick={() => selectTab("trader")}
              className="shrink-0 border border-[var(--line-strong)] px-2 py-1 text-[11px]"
            >
              SWITCH TO TRADER
            </TuiButton>
          ) : null
        ) : (
          <TuiButton
            variant="primary"
            disabled={
              busy ||
              quotingSwitch ||
              claimingGenesis ||
              connecting ||
              accountLoading ||
              genesisGate.minerActionsLocked
            }
            onClick={() => void handleSwitchToMinerClick()}
            className="shrink-0 border border-[var(--accent)] bg-[var(--accent-dim)] px-2 py-1 text-[11px]"
          >
            {busy
              ? switchStepLabel
              : quotingSwitch
                ? "QUOTING..."
                : genesisGate.minerActionsLocked
                  ? "OPENS POST-GENESIS"
                  : accountLoading
                    ? "SYNCING..."
                    : `SWITCH TO MINER · ${entryFeePct}`}
          </TuiButton>
        )}
      </div>

      {/* Mode Workspace (animated cleanly on tab switch) */}
      {activeTab === "trader" ? (
        <div key="tab-trader" className="tui-page-enter space-y-4">
          {address && isMiner ? (
            <section className="tui-panel-accent space-y-3 p-3 sm:p-4">
              <div className="flex items-center justify-between gap-2 text-xs">
                <strong className="tracking-wider text-[var(--fg)]">SWITCH TO TRADER</strong>
                <span className="text-[11px] font-bold whitespace-nowrap text-[var(--accent)]">
                  {(previewExitBps / 100).toFixed(2)}% EXIT FEE
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 border-y border-[var(--line)] py-2 text-xs">
                <span className="text-[var(--fg-muted)]">
                  LOCKED{" "}
                  <strong className="text-[var(--fg)]">
                    <CompactNumber value={balanceWei} unit="PULSE" align="left" />
                  </strong>
                </span>
                <span className="text-[var(--fg-muted)]">
                  AUTO-CLAIM{" "}
                  <strong className="text-[var(--accent)]">
                    <CompactNumber value={totalUnclaimed} unit="PULSE" prefix="+" align="right" />
                  </strong>
                </span>
              </div>
              <p className="text-xs leading-relaxed text-[var(--fg-muted)]">
                Reveal Secret S to auto-claim closed days and unlock 0%-tax liquid PULSE.
              </p>

              {pulsedToday ? (
                <p className="border border-[var(--danger)]/50 bg-[var(--danger-dim)] px-2.5 py-1.5 text-[11px] text-[var(--danger)]">
                  Pulsed today ({formatEpochDate(telemetry.network.currentEpoch, "date")}): exiting
                  cancels today&apos;s weight.
                </p>
              ) : null}

              <input
                type="password"
                autoComplete="off"
                placeholder="Paste your 16-word Secret phrase"
                value={exitSecretInput}
                onChange={(e) => setExitSecretInput(e.target.value)}
                className="w-full border border-[var(--line-strong)] bg-[var(--bg)] px-3 py-2.5 text-sm text-[var(--fg)] focus:border-[var(--accent)] focus:outline-none sm:text-xs"
              />

              <div className="flex flex-nowrap items-center gap-2">
                {hasMinerPasskeyVault ? (
                  <TuiButton
                    variant="secondary"
                    disabled={busy || unlockingVault}
                    onClick={() => void handleUnlockExitVault()}
                    className="flex-1 justify-center border border-[var(--line-strong)] py-2 text-xs sm:flex-none sm:px-3"
                  >
                    {unlockingVault ? "UNLOCKING..." : "UNLOCK PASSKEY"}
                  </TuiButton>
                ) : null}
                <TuiButton
                  variant="primary"
                  disabled={busy || !exitSecretInput.trim()}
                  onClick={() => void handleSwitchToTrader()}
                  className="flex-1 justify-center border border-[var(--accent)] bg-[var(--accent-dim)] py-2 text-xs sm:flex-none sm:px-3"
                >
                  {busy ? "EXITING..." : "SWITCH TO TRADER"}
                </TuiButton>
              </div>
            </section>
          ) : null}

          {/* Buy/Sell PULSE Panel — sits immediately above the fold in Trader Mode */}
          {!isMiner ? (
            <BuyPulsePanel onSuccess={() => undefined} onError={() => undefined} />
          ) : null}
        </div>
      ) : (
        <div key="tab-miner" className="tui-page-enter space-y-4">
          {/* Compact Miner HUD (2x2) */}
          <div className="grid grid-cols-2 gap-3 border-b border-[var(--line)] pb-3.5">
            <div className="space-y-0.5">
              <div className="text-[10px] text-[var(--fg-muted)]">STATUS</div>
              <div className="text-sm font-extrabold text-[var(--accent)]">
                {showSkeleton ? (
                  <TuiSkeleton className="h-4 w-16" />
                ) : genesisGate.kind === "genesis_failed" ? (
                  "CLOSED"
                ) : genesisGate.minerActionsLocked ? (
                  "PRE-GENESIS"
                ) : !address ? (
                  "READY"
                ) : !isMiner ? (
                  "NOT LOCKED"
                ) : pulsedToday ? (
                  "PULSED TODAY"
                ) : (
                  "NOT PULSED"
                )}
              </div>
            </div>
            <div className="space-y-0.5 text-right">
              <div className="text-[10px] text-[var(--fg-muted)]">STREAK</div>
              <div className="text-sm font-extrabold text-[var(--fg)] tabular-nums">
                {showSkeleton ? (
                  <TuiSkeleton className="h-4 w-16" />
                ) : (
                  `${multiplier.toFixed(2)}x (${streak}/21)`
                )}
              </div>
            </div>
            <div className="space-y-0.5">
              <div className="text-[10px] text-[var(--fg-muted)]">MINER BALANCE</div>
              <div className="text-sm font-extrabold text-[var(--fg)] tabular-nums">
                {showSkeleton ? (
                  <TuiSkeleton className="h-4 w-20" />
                ) : (
                  <CompactNumber value={balanceWei} unit="PULSE" align="left" />
                )}
              </div>
            </div>
            <div className="space-y-0.5 text-right">
              <div className="text-[10px] text-[var(--fg-muted)]">HASH-POWER</div>
              <div className="text-sm font-extrabold text-[var(--fg)] tabular-nums">
                {showSkeleton ? (
                  <TuiSkeleton className="h-4 w-20" />
                ) : isMiner ? (
                  <CompactNumber value={hashPowerWei} unit="PULSE" align="right" />
                ) : (
                  "0 PULSE"
                )}
              </div>
              {!showSkeleton && isMiner && pendingNextDayWei > 0n ? (
                <div className="text-[10px] font-semibold text-[var(--accent)]/85 tabular-nums">
                  <CompactNumber value={pendingNextDayWei} unit="PULSE" prefix="+" align="right" />{" "}
                  NEXT UTC DAY
                </div>
              ) : null}
            </div>
          </div>

          {/* Compact 21-Day Streak Bar */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[10px] text-[var(--fg-muted)]">
              <span>DAY 1 · 1.00x</span>
              <span>DAY 21 · 2.00x</span>
            </div>
            <div className="grid grid-cols-21 gap-0.5">
              {STREAK_DAYS.map((dayNum) => (
                <div
                  key={dayNum}
                  className={`h-1.5 transition-colors duration-200 ${
                    dayNum <= streak ? "bg-[var(--accent)]" : "bg-[var(--line)]"
                  }`}
                />
              ))}
            </div>
          </div>

          {/* Primary Daily Action — Tactile Fingerprint Press Pad */}
          {address && isMiner && pulsedToday ? (
            <section className="tui-panel-accent space-y-1 px-4 py-4 text-center">
              <div className="text-xs font-extrabold tracking-wider text-[var(--accent)]">
                ■ PULSED TODAY · {formatEpochDate(telemetry.network.currentEpoch)}
              </div>
              <div className="text-[11px] text-[var(--fg-muted)] tabular-nums">
                NEXT PULSE WINDOW IN <UtcDayCountdown />
              </div>
            </section>
          ) : (
            <PulsePad
              address={address}
              lockedPreGenesis={genesisGate.minerActionsLocked}
              disabled={Boolean(address && !isMiner)}
              onSuccess={() => undefined}
            />
          )}

          {/* Compact Unclaimed Rewards + Auto-Compound */}
          <section className="tui-panel space-y-3 p-3 sm:p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h2 className="text-[11px] font-extrabold tracking-wider text-[var(--fg)]">
                  UNCLAIMED
                </h2>
                <Tooltip
                  content={
                    <span className="block space-y-2">
                      <span className="block">
                        <strong className="text-[var(--accent)]">
                          Claim &amp; Compound (0% Fee):
                        </strong>{" "}
                        Claims mined rewards into your Miner Balance at 0% fee (external top-ups pay
                        5%).
                      </span>
                      <span className="block">
                        <strong className="text-[var(--accent)]">Activation:</strong> Claimed
                        Hash-Power starts counting on the next UTC day&apos;s Pulse.
                      </span>
                    </span>
                  }
                >
                  <button
                    type="button"
                    aria-label="Claim and compound fee details"
                    className="inline-flex cursor-help items-center p-0.5 text-[var(--fg-muted)] transition-colors hover:text-[var(--accent)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent)]"
                  >
                    <InfoIcon className="h-3.5 w-3.5 shrink-0" />
                  </button>
                </Tooltip>
              </div>
              <span className="text-sm font-extrabold text-[var(--accent)] tabular-nums">
                {showSkeleton ? (
                  <TuiSkeleton className="h-4 w-20" />
                ) : (
                  <CompactNumber value={totalUnclaimed} unit="PULSE" align="right" />
                )}
              </span>
            </div>

            <div className="flex items-center justify-between text-[11px] text-[var(--fg-muted)]">
              <span>
                EMIT <CompactNumber value={totalUnclaimedEmission} unit="PULSE" align="left" />
              </span>
              <span>
                FEE <CompactNumber value={totalUnclaimedFee} unit="PULSE" />
              </span>
              <span>{unclaimed.length}D</span>
            </div>

            {address && isMiner && pulsedToday && todayEstReward.totalWei > 0n ? (
              <div className="flex items-center justify-between gap-2 border-t border-[var(--line)] pt-2.5 text-[11px]">
                <span className="text-[var(--fg-muted)]">EST. TODAY (00:00 UTC)</span>
                <strong className="font-bold text-[var(--accent)] tabular-nums">
                  <CompactNumber
                    value={todayEstReward.totalWei}
                    unit="PULSE"
                    prefix="+"
                    align="right"
                  />
                </strong>
              </div>
            ) : null}

            <div className="pt-0.5">
              <TuiButton
                variant="primary"
                disabled={
                  busy ||
                  claimingGenesis ||
                  connecting ||
                  genesisGate.minerActionsLocked ||
                  Boolean(address && (!isMiner || unclaimed.length === 0))
                }
                onClick={() => void handleAutoCompound()}
                className="w-full justify-center border border-[var(--accent)] bg-[var(--accent-dim)] py-2 text-xs"
              >
                {busy ? "CLAIMING..." : "CLAIM & COMPOUND · 0% FEE"}
              </TuiButton>
            </div>
          </section>

          {/* Compact PWA Tip — visible on both mobile browser & desktop, auto-hidden once installed */}
          <InstallApp
            label="INSTALL PWA"
            variant="subtle"
            className="-mr-2 px-2 text-[11px] sm:mr-0"
            prefix="TIP // Install on phone for daily Pulse"
            wrapperClassName="border-t border-[var(--line)] pt-3 text-[11px] text-[var(--fg-muted)]"
          />
        </div>
      )}

      {/* Folded Low-Frequency Utilities (smooth grid collapse) */}
      <div className="space-y-4 pt-1">
        <DirectMinerTransfer />
        <QuantumRescueDrawer
          onSuccess={(msg) => {
            if (msg === "Confirmed.") pushToast("success", "Rescue transaction confirmed.");
          }}
          onError={(msg) => {
            if (msg) pushToast("error", msg);
          }}
        />
      </div>

      <SecretBackupModal
        open={backupModalOpen}
        address={address ?? "0x0"}
        summaryNote={switchModalSummary}
        confirmDisabled={quotingPreset}
        actionLabel={pendingBuyPlan ? "BUY & ENTER MINER MODE" : "ENTER MINER MODE"}
        onClose={() => {
          switchPresetGuardRef.current.invalidate();
          setBackupModalOpen(false);
          setMinBuyPlan(null);
          setPendingBuyPlan(null);
          setQuotingPreset(false);
        }}
        onConfirmed={(secret) => void handleSwitchToMinerConfirmed(secret)}
      />
    </div>
  );
}
