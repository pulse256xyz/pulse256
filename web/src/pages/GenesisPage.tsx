import { type ReactNode, useCallback, useEffect, useState } from "react";
import { useLocation } from "react-router";
import { parseEther } from "viem";
import { CompactNumber } from "../components/CompactNumber";
import { GenesisEcgBanner } from "../components/GenesisEcgBanner";
import { HeroAsciiFigure } from "../components/HeroAsciiFigure";
import { InstallApp } from "../components/InstallApp";
import { MobileAppPreview } from "../components/MobileAppPreview";
import { ProtocolFlowVisual } from "../components/ProtocolFlowVisual";
import { QuantumExposureChecker } from "../components/QuantumExposureChecker";
import { SecretBackupModal } from "../components/SecretBackupModal";
import { pushToast } from "../components/Toast";
import { Tooltip } from "../components/Tooltip";
import { TuiAnchor, TuiButton, TuiRouterLink } from "../components/TuiAction";
import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  CoinsIcon,
  InfoIcon,
  LockIcon,
  PulseIcon,
} from "../components/TuiIcons";
import { TuiSkeleton } from "../components/TuiSkeleton";
import {
  APP_CONFIG,
  executeContractWrite,
  isDeployedAddress,
  isEthBalanceInsufficient,
  PULSE_TOKEN_ABI,
} from "../lib/contracts";
import {
  computeGenesisUiState,
  formatCompactNumber,
  formatCountdown,
  formatGenesisFillPct,
  formatUserError,
  GENESIS_REFUND_ESCAPE_SEC,
  isAccountStatusLoading,
  shortenAddress,
} from "../lib/format";
import {
  buildInviteUrl,
  buildXShareUrl,
  computeGenesisBonusStreak,
  estimateGenesisShareWei,
  isGenesisInvitePhase,
  resolveReferrerArg,
} from "../lib/referral";
import type { GeneratedSecret } from "../lib/secret";
import { useProtocol } from "../lib/wallet";
import { SecurityPage } from "./SecurityPage";

const GENESIS_DEPOSIT_PRESETS = ["0.01", "0.05", "0.1"] as const;

/** Isolated 1s countdown leaf so Home never re-renders ~1,200 DOM nodes every second. */
function GenesisCountdown({
  targetSec,
  onBoundary,
}: {
  targetSec: number;
  onBoundary: () => void;
}) {
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    let notified = false;
    const sync = () => {
      const next = Math.floor(Date.now() / 1000);
      setNowSec(next);
      if (!notified && targetSec > 0 && next >= targetSec) {
        notified = true;
        onBoundary();
      }
    };
    const tick = () => {
      if (document.hidden) return;
      sync();
    };
    sync();
    const id = window.setInterval(tick, 1000);
    const onVis = () => {
      if (!document.hidden) sync();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [targetSec, onBoundary]);

  return <>{formatCountdown(Math.max(0, targetSec - nowSec))}</>;
}

/** Matches exact browser ::selection highlight — zero horizontal shift, darker accent tint, full vertical line-box height. */
function Mark({ children }: { children: ReactNode }) {
  return (
    <mark className="bg-[color-mix(in_srgb,var(--accent)_76%,var(--bg))] px-0 py-[0.16em] font-normal whitespace-nowrap text-[#051007]">
      {children}
    </mark>
  );
}

const STEPS = [
  {
    num: "01",
    title: "21M HARD CAP",
    detail: (
      <>
        <Mark>0%</Mark> pre-mine · 100% ETH <ArrowRightIcon /> <Mark>burned</Mark> LP.
      </>
    ),
    Icon: CoinsIcon,
  },
  {
    num: "02",
    title: "LOCK MINER MODE",
    detail: (
      <>
        Seal PULSE behind Keccak-256(S) for <Mark>Hash-Power</Mark>.
      </>
    ),
    Icon: LockIcon,
  },
  {
    num: "03",
    title: "PULSE DAILY",
    detail: (
      <>
        ~2s browser <Mark>PoW</Mark> check-in · up to <Mark>2.0x</Mark> Streak.
      </>
    ),
    Icon: PulseIcon,
  },
] as const;

const FAIRNESS_PROOFS: ReadonlyArray<{
  title: string;
  desc: ReactNode;
  tooltip?: ReactNode;
}> = [
  {
    title: "0% PRE-MINE",
    desc: (
      <>
        <Mark>0%</Mark> dev allocation or Genesis take
      </>
    ),
  },
  {
    title: "100% BURNED LP",
    desc: (
      <>
        All Genesis ETH auto-paired <ArrowRightIcon /> <Mark>0xdead</Mark>
      </>
    ),
  },
  {
    title: "0.01-0.1 ETH · 7D REFUND",
    desc: (
      <>
        2 ETH target <ArrowRightIcon /> 24h overflow, or <Mark>100% refund</Mark>
      </>
    ),
  },
  {
    title: "100K + 100K POOL",
    desc: <>100k pro-rata to Miners + 100k matched LP</>,
    tooltip: (
      <span className="block space-y-2">
        <span className="block">
          <strong className="text-[var(--accent)]">100,000 PULSE → Participants:</strong> Split
          pro-rata by ETH deposited and claimed into Miner Mode at 0% fee.
        </span>
        <span className="block">
          <strong className="text-[var(--accent)]">100,000 PULSE → Burned LP:</strong> Paired with
          100% of raised ETH on Uniswap V3 and sent to 0xdead forever — DEX opens at exact Genesis
          price.
        </span>
      </span>
    ),
  },
];

const HERO_CTA_CLASS =
  "flex-1 justify-center px-1.5 py-2.5 text-xs leading-4 tracking-[0.04em] sm:flex-none sm:px-3.5 sm:py-2.5 sm:text-sm sm:leading-5 sm:tracking-[0.08em]";
const HERO_CTA_ICON_CLASS = "h-4 w-4 sm:h-[18px] sm:w-[18px]";
const HERO_CTA_ARROW_CLASS = "h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4";

export function GenesisPage() {
  const location = useLocation();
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

  // Only re-evaluate Genesis phase when a real timestamp boundary or telemetry refresh occurs
  const [phaseNowSec, setPhaseNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const bumpPhaseClock = useCallback(() => {
    setPhaseNowSec(Math.floor(Date.now() / 1000));
    void refresh({ fresh: true });
  }, [refresh]);
  useEffect(() => {
    if (telemetry.capturedAt > 0) {
      setPhaseNowSec(Math.floor(Date.now() / 1000));
    }
  }, [telemetry.capturedAt]);
  const [selectedPreset, setSelectedPreset] =
    useState<(typeof GENESIS_DEPOSIT_PRESETS)[number]>("0.01");
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [backupOpen, setBackupOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  // Immediately scroll to #genesis or #security when arriving from another tab on first click
  useEffect(() => {
    const targetId = location.hash.replace(/^#/, "");
    if (!targetId) return;
    const rafId = window.requestAnimationFrame(() => {
      document.getElementById(targetId)?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [location.hash]);

  const g = telemetry.genesis;
  const accountLoading = isAccountStatusLoading(address, loadingMiner, minerStatus);
  const userGenesis = minerStatus?.onChain?.genesis;
  const userReferral = minerStatus?.onChain?.referral;
  const deployed = isDeployedAddress(APP_CONFIG.pulseTokenAddress);

  const totalEthWei = BigInt(g.totalEth || "0");
  const targetEthWei = BigInt(g.targetEth || "2000000000000000000");
  const selectedDepositWei = parseEther(selectedPreset);
  const insufficientGenesisEth = isEthBalanceInsufficient(
    Boolean(address),
    selectedDepositWei,
    ethBalanceWei,
  );
  const userDepositedWei = BigInt(userGenesis?.ethDeposited || "0");
  const userEstAllocWei =
    BigInt(userGenesis?.estimatedAllocation || "0") ||
    estimateGenesisShareWei(0n, totalEthWei, userDepositedWei);
  const previewShareWei = estimateGenesisShareWei(selectedDepositWei, totalEthWei);

  const { phase, refundEscapeOpen } = computeGenesisUiState({
    deployed,
    start: g.start,
    end: g.end,
    maxEnd: g.maxEnd,
    targetHitAt: g.targetHitAt,
    totalEthWei,
    targetEthWei,
    finalized: g.finalized,
    failed: g.failed,
    nowSec: phaseNowSec,
  });

  // Schedule a single one-shot wake if waiting for the Day+7 refund escape hatch
  useEffect(() => {
    if (phase !== "awaiting_finalize" || refundEscapeOpen || g.end <= 0) return;
    const waitMs = Math.max(
      1000,
      Math.min(2_147_483_647, (g.end + GENESIS_REFUND_ESCAPE_SEC - phaseNowSec) * 1000 + 250),
    );
    const id = window.setTimeout(bumpPhaseClock, waitMs);
    const onVis = () => {
      if (!document.hidden) bumpPhaseClock();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.clearTimeout(id);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [phase, refundEscapeOpen, g.end, phaseNowSec, bumpPhaseClock]);

  const countdownTargetSec = phase === "pre" ? g.start : g.end;

  const isLiveOpen = phase === "open_seeking_target" || phase === "open_overflow";
  const showGenesisHeroCta = phase !== "finalized" && phase !== "failed";
  const isGenesisInviteLive = isGenesisInvitePhase(phase);
  const fillPctDisplay = formatGenesisFillPct(g.fillBps);
  const genesisInvites = userReferral?.genesisInvites ?? 0;
  const streakBonus = computeGenesisBonusStreak(genesisInvites);

  const handleCopyInvite = async () => {
    if (!address) {
      void connect();
      return;
    }
    try {
      await navigator.clipboard.writeText(buildInviteUrl(address));
      setCopiedInvite(true);
      window.setTimeout(() => setCopiedInvite(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const runTx = async (fn: () => Promise<`0x${string}`>, okMessage = "Confirmed.") => {
    if (busy) return;
    setBusy(true);
    try {
      if (!(await ensureTargetChain())) return;
      const hash = await fn();
      await waitForTx(hash);
      pushToast("success", okMessage);
    } catch (err) {
      pushToast("error", formatUserError(err, "Transaction failed."));
    } finally {
      setBusy(false);
    }
  };

  const handleJoinClick = async () => {
    if (!address) {
      void connect();
      return;
    }
    if (busy || insufficientGenesisEth) return;
    setBusy(true);
    try {
      if (!(await ensureTargetChain())) return;
      setBackupOpen(true);
    } finally {
      setBusy(false);
    }
  };

  const handleJoinConfirmed = (secret: GeneratedSecret) => {
    setBackupOpen(false);
    if (!walletClient || !address) return;
    const refArg = resolveReferrerArg(pendingReferrer, address, userReferral?.referrer);
    void runTx(
      () =>
        executeContractWrite(publicClient, walletClient, {
          address: APP_CONFIG.pulseTokenAddress,
          abi: PULSE_TOKEN_ABI,
          functionName: "joinGenesis",
          args: [secret.vaultHash, refArg],
          value: selectedDepositWei,
          account: address,
        }),
      "Joined Genesis.",
    );
  };

  const handleFinalize = () => {
    if (!address) {
      void connect();
      return;
    }
    if (!walletClient) return;
    void runTx(
      () =>
        executeContractWrite(publicClient, walletClient, {
          address: APP_CONFIG.pulseTokenAddress,
          abi: PULSE_TOKEN_ABI,
          functionName: "finalizeGenesisLP",
          account: address,
        }),
      "Genesis LP finalized & burned to 0xdead.",
    );
  };

  const handleClaim = () => {
    if (!address) {
      void connect();
      return;
    }
    if (!walletClient) return;
    void runTx(
      () =>
        executeContractWrite(publicClient, walletClient, {
          address: APP_CONFIG.pulseTokenAddress,
          abi: PULSE_TOKEN_ABI,
          functionName: "claimGenesis",
          account: address,
        }),
      "Genesis PULSE claimed into Miner Mode.",
    );
  };

  const handleRefund = () => {
    if (!address) {
      void connect();
      return;
    }
    if (!walletClient) return;
    void runTx(
      () =>
        executeContractWrite(publicClient, walletClient, {
          address: APP_CONFIG.pulseTokenAddress,
          abi: PULSE_TOKEN_ABI,
          functionName: "refundGenesis",
          account: address,
        }),
      "Genesis ETH refunded.",
    );
  };

  const handleJumpToGenesis = () => {
    document.getElementById("genesis")?.scrollIntoView({ behavior: "smooth", block: "start" });
    window.history.replaceState(null, "", "/#genesis");
  };

  return (
    <div className="space-y-16 sm:space-y-20">
      {/* 1. Hero Section with Interactive Right-Side ASCII Human Silhouette */}
      <section className="relative space-y-6 pt-2 sm:space-y-9 sm:pt-4">
        <HeroAsciiFigure />

        <h1 className="relative z-10 max-w-3xl text-[26px] font-extrabold leading-[1.18] tracking-tight text-[var(--fg)] [text-shadow:0_2px_18px_rgba(4,7,5,0.92)] sm:text-5xl sm:leading-[1.12]">
          The World Wants Hash-Based Security by Late 2027.
          <span className="mt-2 block text-[var(--accent)]">PULSE Hash-Locks on Base Today.</span>
        </h1>

        <p className="relative z-10 max-w-xl text-sm leading-relaxed text-[var(--fg)]/85 [text-shadow:0_2px_12px_rgba(4,7,5,0.9)] sm:text-base">
          Hold Bitcoin against fiat debasement. Hold{" "}
          <strong className="text-[var(--accent)]">PULSE</strong> as your asymmetric cryptographic
          hedge against the day AI or quantum breaks algebraic keys.
        </p>

        {/* Primary Entry CTAs — full-width flex row on mobile, compact natural row on desktop */}
        <div className="relative z-10 flex w-full flex-nowrap items-stretch gap-2 sm:w-auto sm:flex-wrap sm:items-start sm:gap-5">
          {showGenesisHeroCta ? (
            <>
              <TuiButton
                variant="primary"
                onClick={handleJumpToGenesis}
                className={`${HERO_CTA_CLASS} border border-[var(--accent)] bg-[var(--accent-dim)] sm:-ml-3.5 sm:border-0 sm:bg-transparent`}
              >
                <PulseIcon className={HERO_CTA_ICON_CLASS} />
                <span>{phase === "awaiting_finalize" ? "FINALIZE LP" : "JOIN GENESIS"}</span>
              </TuiButton>
              <TuiRouterLink
                to="/pulse"
                variant="secondary"
                className={`${HERO_CTA_CLASS} border border-[var(--line-strong)] sm:border-0`}
              >
                <span>OPEN PULSE APP</span>
                <ArrowUpRightIcon className={HERO_CTA_ARROW_CLASS} />
              </TuiRouterLink>
            </>
          ) : (
            <>
              <TuiRouterLink
                to="/pulse"
                variant="primary"
                className={`${HERO_CTA_CLASS} border border-[var(--accent)] bg-[var(--accent-dim)] sm:-ml-3.5 sm:border-0 sm:bg-transparent`}
              >
                <span>OPEN PULSE APP</span>
                <ArrowUpRightIcon className={HERO_CTA_ARROW_CLASS} />
              </TuiRouterLink>
              <InstallApp
                className={`${HERO_CTA_CLASS} border border-[var(--line-strong)] sm:border-0`}
              />
            </>
          )}
        </div>

        {/* Numbered TUI Participation Steps — number, icon, and title share one centered baseline */}
        <ol className="relative z-10 grid gap-5 border-y border-[var(--line)] bg-[var(--bg)]/70 py-5 sm:grid-cols-3 sm:gap-6 sm:py-6">
          {STEPS.map(({ num, title, detail, Icon }) => (
            <li key={num} className="space-y-1.5">
              <div className="flex items-center gap-2">
                <span className="text-xs font-extrabold text-[var(--accent)]">{num}</span>
                <Icon className="h-4 w-4 text-[var(--accent)]" />
                <strong className="text-xs font-extrabold tracking-wider text-[var(--fg)]">
                  {title}
                </strong>
              </div>
              <p className="text-xs leading-relaxed text-[var(--fg-muted)]">{detail}</p>
            </li>
          ))}
        </ol>
      </section>

      {/* 2. Prominent Centerpiece: GENESIS PULSE Lifecycle Module */}
      <section id="genesis" className="tui-panel-accent scroll-mt-20">
        <GenesisEcgBanner phase={phase} fillBps={g.fillBps} />

        <div className="space-y-5 px-3 py-5 text-center sm:space-y-8 sm:px-10 sm:py-11">
          <div className="space-y-2">
            <h2 className="inline-flex items-center justify-center gap-2 text-sm font-extrabold tracking-[0.18em] text-[var(--accent)] sm:text-xl sm:tracking-[0.2em]">
              <PulseIcon className="h-4 w-4 sm:h-5 sm:w-5" />
              <span>GENESIS PULSE</span>
            </h2>
            <p className="text-[10px] font-semibold tracking-[0.12em] text-[var(--fg-muted)] sm:text-[11px] sm:tracking-[0.14em]">
              {loadingData
                ? "SYNCING BASE NETWORK..."
                : phase === "pre"
                  ? "OPENS IN"
                  : phase === "open_seeking_target"
                    ? "TARGET 2 ETH · 7D MAX EXPIRY IN"
                    : phase === "open_overflow"
                      ? "TARGET HIT · 24H OVERFLOW ENDS IN"
                      : phase === "awaiting_finalize"
                        ? "WINDOW CLOSED · READY TO BURN LP"
                        : phase === "finalized"
                          ? "SETTLED · LP PERMANENTLY BURNED"
                          : "BELOW 2 ETH TARGET · 100% ETH REFUNDS OPEN"}
            </p>
          </div>

          {/* Single prominent tabular countdown / settlement headline — scales smoothly down to 320px phones */}
          <div
            className="text-[clamp(1.25rem,5.8vw,1.875rem)] font-extrabold tracking-tight whitespace-nowrap text-[var(--accent)] tabular-nums sm:text-5xl md:text-6xl"
            aria-live="off"
          >
            {loadingData ? (
              <TuiSkeleton className="mx-auto h-12 w-56" />
            ) : phase === "pre" || isLiveOpen ? (
              <GenesisCountdown targetSec={countdownTargetSec} onBoundary={bumpPhaseClock} />
            ) : phase === "finalized" ? (
              "LP BURNED"
            ) : phase === "failed" ? (
              "100% REFUND"
            ) : (
              "FINALIZE LP"
            )}
          </div>

          {/* Deposit Preset Selector + Primary Action CTA */}
          <div className="flex flex-col items-center justify-center gap-3">
            {(!deployed ||
              phase === "pre" ||
              (isLiveOpen && !accountLoading && !userGenesis?.joined)) && (
              <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-2 text-xs">
                <fieldset
                  aria-label="Genesis ETH deposit preset"
                  className="m-0 inline-flex items-center border-0 p-0 font-bold"
                >
                  <span aria-hidden="true" className="text-[var(--fg-muted)]">
                    [
                  </span>
                  {GENESIS_DEPOSIT_PRESETS.map((preset, idx) => (
                    <span key={preset} className="inline-flex items-center">
                      {idx > 0 ? (
                        <span aria-hidden="true" className="px-0.5 text-[var(--line-strong)]">
                          |
                        </span>
                      ) : null}
                      <button
                        type="button"
                        aria-pressed={selectedPreset === preset}
                        onClick={() => setSelectedPreset(preset)}
                        className={`cursor-pointer px-2 py-1 transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent)] ${
                          selectedPreset === preset
                            ? "bg-[var(--accent-dim)] text-[var(--accent)]"
                            : "text-[var(--fg-muted)] hover:bg-[var(--accent)] hover:text-[#041006]"
                        }`}
                      >
                        {preset}
                      </button>
                    </span>
                  ))}
                  <span aria-hidden="true" className="text-[var(--fg-muted)]">
                    ]
                  </span>
                  <span className="ml-1.5 text-[11px] font-bold tracking-wider text-[var(--fg-muted)]">
                    ETH
                  </span>
                </fieldset>

                {isLiveOpen ? (
                  <span className="text-xs text-[var(--fg-muted)] tabular-nums">
                    EST. SHARE{" "}
                    <strong className="text-[var(--accent)]">
                      <CompactNumber value={previewShareWei} unit="PULSE" prefix="≈ " />
                    </strong>
                  </span>
                ) : null}
              </div>
            )}

            {!deployed || phase === "pre" ? (
              <>
                <TuiButton
                  variant="primary"
                  disabled
                  className="border border-[var(--line-strong)] px-4 py-2.5 text-xs"
                >
                  JOIN GENESIS · {selectedPreset} ETH
                </TuiButton>
                <span className="max-w-md text-xs leading-relaxed text-[var(--fg-muted)]">
                  {!deployed
                    ? "1 wallet = 1 deposit (0.01-0.1 ETH). If < 2 ETH raised by Day 7, 100% ETH refunds unlock automatically."
                    : "Unlocks at 00:00:00 · If < 2 ETH raised by Day 7, 100% ETH refunds unlock automatically."}
                </span>
              </>
            ) : (
              <div className="flex flex-col items-center gap-3">
                {/* Post-Genesis personal receipt — shown strictly for wallets that joined Genesis */}
                {phase === "finalized" && userGenesis?.joined ? (
                  <div className="inline-flex flex-wrap items-center justify-center gap-x-2 gap-y-1 border border-[var(--accent)]/50 bg-[var(--accent-dim)] px-3 py-2 text-xs text-[var(--fg)] tabular-nums">
                    <span className="font-bold text-[var(--accent)]">
                      {userGenesis.claimed ? "■ CLAIMED" : "■ YOUR GENESIS"}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <CompactNumber value={userDepositedWei} unit="ETH" />
                      <ArrowRightIcon />
                      <strong className="text-[var(--accent)]">
                        <CompactNumber value={userEstAllocWei} unit="PULSE" />
                      </strong>
                    </span>
                  </div>
                ) : null}

                <div className="flex w-full flex-wrap items-center justify-center gap-2 sm:w-auto sm:gap-3">
                  {isLiveOpen && accountLoading ? (
                    <TuiButton
                      variant="primary"
                      disabled
                      className="border border-[var(--line-strong)] px-4 py-2.5 text-xs sm:text-sm"
                    >
                      SYNCING...
                    </TuiButton>
                  ) : null}

                  {isLiveOpen && !accountLoading && !userGenesis?.joined ? (
                    <TuiButton
                      variant="primary"
                      disabled={busy || connecting || insufficientGenesisEth}
                      onClick={() => void handleJoinClick()}
                      className="w-full justify-center border border-[var(--accent)] bg-[var(--accent-dim)] px-4 py-2.5 text-xs sm:w-auto sm:text-sm"
                    >
                      {busy
                        ? "SUBMITTING..."
                        : connecting
                          ? "CONNECTING..."
                          : insufficientGenesisEth
                            ? `LOW ETH · NEED ${selectedPreset} ETH`
                            : `JOIN GENESIS · ${selectedPreset} ETH`}
                    </TuiButton>
                  ) : null}

                  {isLiveOpen && userGenesis?.joined ? (
                    <span className="inline-flex flex-wrap items-center justify-center gap-x-2 gap-y-1 border border-[var(--accent)] bg-[var(--accent-dim)] px-3 py-2 text-xs font-bold text-[var(--accent)] tabular-nums">
                      <span>■ DEPOSITED</span>
                      <CompactNumber value={userDepositedWei} unit="ETH" />
                      <span>· EST.</span>
                      <CompactNumber value={userEstAllocWei} unit="PULSE" />
                    </span>
                  ) : null}

                  {phase === "awaiting_finalize" ? (
                    <TuiButton
                      variant="primary"
                      disabled={busy || connecting}
                      onClick={handleFinalize}
                      className="w-full justify-center border border-[var(--accent)] bg-[var(--accent-dim)] px-4 py-2.5 text-xs sm:w-auto"
                    >
                      {busy ? "FINALIZING..." : "FINALIZE & BURN LP NFT"}
                    </TuiButton>
                  ) : null}

                  {phase === "finalized" && userGenesis?.joined && !userGenesis.claimed ? (
                    <TuiButton
                      variant="primary"
                      disabled={busy || connecting}
                      onClick={handleClaim}
                      className="w-full justify-center border border-[var(--accent)] bg-[var(--accent-dim)] px-4 py-2.5 text-xs sm:w-auto"
                    >
                      {busy
                        ? "CLAIMING..."
                        : `CLAIM ${formatCompactNumber(userEstAllocWei, { unit: "PULSE" }).short} · 0% FEE`}
                    </TuiButton>
                  ) : null}

                  {phase === "finalized" && userGenesis?.joined && userGenesis.claimed ? (
                    <TuiRouterLink
                      to="/pulse?view=miner"
                      variant="primary"
                      className="border border-[var(--accent)] bg-[var(--accent-dim)] px-4 py-2 text-xs"
                    >
                      <span>OPEN MINER MODE</span>
                      <ArrowUpRightIcon className="h-3.5 w-3.5 shrink-0" />
                    </TuiRouterLink>
                  ) : null}

                  {(phase === "failed" || refundEscapeOpen) &&
                  (!address || (userGenesis?.joined && !userGenesis.refunded)) ? (
                    <TuiButton
                      variant="primary"
                      disabled={busy || connecting}
                      onClick={handleRefund}
                      className="w-full justify-center border border-[var(--accent)] bg-[var(--accent-dim)] px-4 py-2.5 text-xs sm:w-auto"
                    >
                      {busy
                        ? "REFUNDING..."
                        : userDepositedWei > 0n
                          ? `REFUND ${formatCompactNumber(userDepositedWei, { unit: "ETH" }).short}`
                          : "CLAIM 100% ETH REFUND"}
                    </TuiButton>
                  ) : null}

                  {phase === "finalized" && g.burnedLpTokenId !== "0" ? (
                    <TuiAnchor
                      variant="secondary"
                      href={`${APP_CONFIG.explorerBase}/address/${g.lpPool}`}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs"
                    >
                      <span>LP NFT #{g.burnedLpTokenId}</span>
                      <ArrowRightIcon bold />
                      <span>0xdead</span>
                      <ArrowUpRightIcon className="h-3.5 w-3.5 shrink-0" />
                    </TuiAnchor>
                  ) : null}
                </div>

                {isLiveOpen ? (
                  <p className="max-w-md text-xs text-[var(--fg-muted)]">
                    {pendingReferrer && !userGenesis?.joined ? (
                      <>
                        Referrer{" "}
                        <strong className="text-[var(--accent)]">
                          {shortenAddress(pendingReferrer)}
                        </strong>{" "}
                        (4.5% Miner entry) ·{" "}
                      </>
                    ) : null}
                    {phase === "open_overflow"
                      ? "2 ETH target cleared — 100% of raised ETH pairs into burned LP at close."
                      : "If < 2 ETH raised by Day 7, 100% ETH refunds unlock automatically on-chain."}
                  </p>
                ) : null}
              </div>
            )}
          </div>

          {/* Live / Settlement Genesis Metrics — evenly centered across 3 columns on mobile & desktop */}
          <div className="grid grid-cols-3 gap-2 border-t border-[var(--line)] pt-5 text-center sm:gap-8 sm:pt-6">
            <div className="space-y-1">
              <div className="flex h-4 items-center justify-center text-[11px] font-semibold tracking-wider text-[var(--fg-muted)]">
                JOINED
              </div>
              <div className="text-sm font-extrabold text-[var(--fg)] tabular-nums sm:text-2xl">
                {loadingData ? (
                  <TuiSkeleton className="mx-auto h-5 w-12 sm:h-6 sm:w-14" />
                ) : (
                  <CompactNumber value={g.totalParticipants} />
                )}
              </div>
            </div>

            <div className="space-y-1">
              <div className="flex h-4 items-center justify-center text-[11px] font-semibold tracking-wider text-[var(--fg-muted)]">
                ETH RAISED
              </div>
              <div className="text-sm font-extrabold whitespace-nowrap text-[var(--fg)] tabular-nums sm:text-2xl">
                {loadingData ? (
                  <TuiSkeleton className="mx-auto h-5 w-16 sm:h-6 sm:w-20" />
                ) : (
                  <>
                    <CompactNumber value={totalEthWei} />
                    <span className="text-[10px] font-semibold text-[var(--fg-muted)] sm:text-base">
                      /{formatCompactNumber(targetEthWei).short} ETH
                    </span>
                  </>
                )}
              </div>
            </div>

            <div className="space-y-1">
              <div className="flex h-4 items-center justify-center text-[11px] font-semibold tracking-wider text-[var(--fg-muted)]">
                {phase === "finalized" ? "EMITTED" : "TARGET %"}
              </div>
              <div className="text-sm font-extrabold whitespace-nowrap text-[var(--accent)] tabular-nums sm:text-2xl">
                {loadingData ? (
                  <TuiSkeleton className="mx-auto h-5 w-16 sm:h-6 sm:w-20" />
                ) : phase === "finalized" ? (
                  <CompactNumber value={100_000} unit="PULSE" align="right" />
                ) : (
                  `${fillPctDisplay}%`
                )}
              </div>
            </div>
          </div>

          {/* Compact Fairness Spec Grid (with interactive tooltip explaining 100K + 100K pool split) */}
          <div className="grid grid-cols-1 gap-3 border-t border-[var(--line)] pt-6 text-left sm:grid-cols-2 lg:grid-cols-4">
            {FAIRNESS_PROOFS.map(({ title, desc, tooltip }) => (
              <div key={title} className="space-y-0.5">
                <div className="flex items-center gap-1.5 text-[11px] font-bold tracking-wider text-[var(--accent)]">
                  <span>■ {title}</span>
                  {tooltip ? (
                    <Tooltip content={tooltip} align="right" placement="bottom">
                      <button
                        type="button"
                        aria-label={`Details for ${title}`}
                        className="inline-flex cursor-help items-center text-[var(--fg-muted)] transition-colors hover:text-[var(--accent)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent)]"
                      >
                        <InfoIcon className="h-3.5 w-3.5" />
                      </button>
                    </Tooltip>
                  ) : null}
                </div>
                <div className="text-[11px] leading-snug text-[var(--fg-muted)]">{desc}</div>
              </div>
            ))}
          </div>

          {/* Compact Subordinate Invite Strip — Genesis 1.50x Streak while open, forever 10% fees post-close */}
          {phase !== "failed" ? (
            <div className="flex flex-col items-center justify-between gap-3 border-t border-[var(--line)] pt-5 text-left sm:flex-row sm:items-center">
              <div className="flex flex-wrap items-center justify-center gap-1.5 text-[11px] text-[var(--fg-muted)] sm:justify-start">
                <span className="inline-flex items-center gap-1.5 font-bold tracking-wider text-[var(--fg)]">
                  <span>{isGenesisInviteLive ? "INVITE BOOST" : "INVITE & EARN"}</span>
                  <Tooltip
                    align="left"
                    placement="bottom"
                    content={
                      isGenesisInviteLive ? (
                        <span className="block space-y-2">
                          <span className="block">
                            <strong className="text-[var(--accent)]">
                              Genesis Boost (up to 1.50x):
                            </strong>{" "}
                            Join Genesis &amp; share your link. Each depositing friend adds +2
                            starting Streak days (5 friends = 1.50x mining power on Day 1).
                          </span>
                          <span className="block">
                            <strong className="text-[var(--accent)]">For Friends:</strong> Pay 4.5%
                            to enter Miner Mode instead of 5% — 10% off forever.
                          </span>
                          <span className="block">
                            <strong className="text-[var(--accent)]">For You:</strong> Earn 10% of
                            friends&apos; Miner entry &amp; exit fees in $PULSE (auto-compounded at
                            0% fee if Miner).
                          </span>
                        </span>
                      ) : (
                        <span className="block space-y-2">
                          <span className="block">
                            <strong className="text-[var(--accent)]">For Friends:</strong> Pay 4.5%
                            to enter Miner Mode instead of 5% — 10% off forever.
                          </span>
                          <span className="block">
                            <strong className="text-[var(--accent)]">For You:</strong> Earn 10% of
                            friends&apos; Miner entry &amp; exit fees in $PULSE (auto-compounded at
                            0% fee if Miner).
                          </span>
                        </span>
                      )
                    }
                  >
                    <button
                      type="button"
                      aria-label="Invite rules"
                      className="inline-flex cursor-help items-center text-[var(--fg-muted)] transition-colors hover:text-[var(--accent)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent)]"
                    >
                      <InfoIcon className="h-3.5 w-3.5" />
                    </button>
                  </Tooltip>
                </span>
                <span aria-hidden="true" className="hidden sm:inline">
                  ·
                </span>
                {isGenesisInviteLive ? (
                  address && genesisInvites > 0 ? (
                    <span>
                      Unlocked <Mark>{streakBonus.firstPulseMultiplier.toFixed(2)}x</Mark> Day-1
                      mining boost ({streakBonus.invitesCounted}/5) · earn 10% of friends&apos; fees
                    </span>
                  ) : (
                    <span>
                      Start with up to <Mark>1.50x</Mark> mining power (5 invites) · earn 10% of
                      friends&apos; fees
                    </span>
                  )
                ) : (
                  <span>
                    Friends save <Mark>10% off</Mark> entry fee (4.5% vs 5%) · you earn{" "}
                    <Mark>10%</Mark> of their fees
                  </span>
                )}
              </div>

              <div className="flex w-full shrink-0 flex-nowrap items-center gap-2 sm:w-auto">
                <TuiButton
                  variant="primary"
                  onClick={() => void handleCopyInvite()}
                  className="flex-1 justify-center border border-[var(--accent)] bg-[var(--accent-dim)] py-2 text-xs sm:flex-none sm:px-3.5"
                >
                  {copiedInvite ? "COPIED LINK" : "COPY INVITE"}
                </TuiButton>
                {address ? (
                  <TuiAnchor
                    variant="secondary"
                    href={buildXShareUrl({
                      address,
                      phase,
                      fillPct: g.fillBps / 100,
                    })}
                    target="_blank"
                    rel="noreferrer"
                    className="flex-1 justify-center border border-[var(--line-strong)] py-2 text-xs sm:flex-none sm:px-3.5"
                  >
                    <span>SHARE ON X</span>
                    <ArrowUpRightIcon className="h-3.5 w-3.5 shrink-0" />
                  </TuiAnchor>
                ) : (
                  <TuiButton
                    variant="secondary"
                    disabled={connecting}
                    onClick={() => void connect()}
                    className="flex-1 justify-center border border-[var(--line-strong)] py-2 text-xs sm:flex-none sm:px-3.5"
                  >
                    <span>SHARE ON X</span>
                    <ArrowUpRightIcon className="h-3.5 w-3.5 shrink-0" />
                  </TuiButton>
                )}
              </div>
            </div>
          ) : null}
        </div>
      </section>

      {/* 3. Interactive Client-Side Wallet Quantum Exposure Checker */}
      <QuantumExposureChecker onJumpToGenesis={handleJumpToGenesis} />

      {/* 4. Animated Interactive Protocol Flow */}
      <ProtocolFlowVisual />

      {/* 4. Security Comparison, PQC Landscape, Threat Model, Sources & FAQ */}
      <section id="security" className="scroll-mt-20 border-t border-[var(--line)] pt-12">
        <SecurityPage />
      </section>

      {/* 5. Final Bottom CTA — split desktop layout with monochrome iPhone /pulse PWA preview */}
      <section
        id="bottom-cta"
        className="tui-panel px-3 py-8 text-center sm:px-6 sm:py-12 md:px-10 md:py-12 md:text-left"
      >
        <div className="flex flex-col items-center gap-6 md:flex-row md:items-center md:justify-between md:gap-10">
          <div className="flex w-full flex-col items-center space-y-6 md:max-w-lg md:items-start">
            <div className="space-y-3">
              <h2 className="text-lg font-extrabold tracking-tight text-[var(--fg)] sm:text-2xl">
                ENTER THE <span className="text-[var(--accent)]">PULSE256</span> VAULT.
              </h2>
              <p className="mx-auto max-w-lg text-xs leading-relaxed text-[var(--fg-muted)] md:mx-0">
                Backed by pure <Mark>Keccak-256</Mark> hash-locked security on Base. Install on your
                phone for a 2-second daily Human Pulse check-in — <Mark>zero servers</Mark>, zero
                biometrics.
              </p>
            </div>
            {showGenesisHeroCta ? (
              <div className="flex w-full flex-col items-center gap-2.5 sm:gap-3 md:items-start">
                <div className="flex w-full flex-nowrap items-stretch justify-center gap-2 sm:w-auto sm:flex-wrap sm:items-start sm:gap-5 md:justify-start">
                  <TuiButton
                    variant="primary"
                    onClick={handleJumpToGenesis}
                    className={`${HERO_CTA_CLASS} border border-[var(--accent)] bg-[var(--accent-dim)] sm:border-0 sm:bg-transparent md:-ml-3.5`}
                  >
                    <PulseIcon className={HERO_CTA_ICON_CLASS} />
                    <span>{phase === "awaiting_finalize" ? "FINALIZE LP" : "JOIN GENESIS"}</span>
                  </TuiButton>
                  <TuiRouterLink
                    to="/pulse"
                    variant="secondary"
                    className={`${HERO_CTA_CLASS} border border-[var(--line-strong)] sm:border-0`}
                  >
                    <span>OPEN PULSE APP</span>
                    <ArrowUpRightIcon className={HERO_CTA_ARROW_CLASS} />
                  </TuiRouterLink>
                </div>
                <InstallApp
                  variant="subtle"
                  className="px-3 py-2 text-xs sm:px-3.5 sm:text-sm md:-ml-3.5"
                />
              </div>
            ) : (
              <div className="flex w-full flex-nowrap items-stretch justify-center gap-2 sm:w-auto sm:flex-wrap sm:items-start sm:gap-5 md:justify-start">
                <TuiRouterLink
                  to="/pulse"
                  variant="primary"
                  className={`${HERO_CTA_CLASS} border border-[var(--accent)] bg-[var(--accent-dim)] sm:border-0 sm:bg-transparent md:-ml-3.5`}
                >
                  <span>OPEN PULSE APP</span>
                  <ArrowUpRightIcon className={HERO_CTA_ARROW_CLASS} />
                </TuiRouterLink>
                <InstallApp
                  className={`${HERO_CTA_CLASS} border border-[var(--line-strong)] sm:border-0`}
                />
              </div>
            )}
          </div>

          <MobileAppPreview />
        </div>
      </section>

      <SecretBackupModal
        open={backupOpen}
        address={address ?? "0x0"}
        actionLabel="SEAL HASH & JOIN GENESIS"
        onClose={() => setBackupOpen(false)}
        onConfirmed={handleJoinConfirmed}
      />
    </div>
  );
}
