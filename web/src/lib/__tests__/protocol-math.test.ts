import { describe, expect, test } from "bun:test";
import { encodeAbiParameters, encodeErrorResult, encodePacked, keccak256 } from "viem";
import { formatGenesisEcgBadge } from "../../components/GenesisEcgBanner";
import { selectQuizIndex } from "../../components/SecretBackupModal";
import {
  BOOT_HOLD_MS,
  computeBootProgress,
  renderAsciiProgressBar,
  shouldShowTerminalBoot,
  TERMINAL_STEPS,
} from "../../components/TerminalBoot";
import {
  clearAllToasts,
  DEFAULT_ERROR_TOAST_MS,
  DEFAULT_TOAST_MS,
  getActiveToasts,
  pushToast,
} from "../../components/Toast";
import { computeTooltipPosition } from "../../components/Tooltip";
import {
  buildPreLaunchFallbackTelemetry,
  collectClosedEpochsInRange,
  collectRecentClosedEpochs,
} from "../api";
import {
  asciiLinePlot,
  asciiMeter,
  buildCumulativeEmissionCurve,
  cumulativeSchedule,
} from "../asciiChart";
import {
  buildBrowserWalletList,
  buildThirdwebExportUrl,
  buildThirdwebOAuthPopupUrl,
  detectInjectedWalletName,
  EMBEDDED_CONNECTOR_ID,
  INJECTED_CONNECTOR_ID,
  mergeDiscoveredWallet,
  normalizeEip6963Announcement,
  parseRpcQuantityBigInt,
  parseWalletConnectSessionAccount,
  resolveConnectAction,
  resolveSilentReconnectCandidate,
  resolveWalletConnectNextChainId,
  shouldResetAccountOnChange,
  WALLETCONNECT_CONNECTOR_ID,
  type WalletProvider,
} from "../connectors";
import {
  awaitConfirmedReceipt,
  buildUniswapTradeUrl,
  checkWalletRpcHealth,
  computeMaxEthInputWithBuffer,
  computeMaxSendableEthWei,
  computeMinSwapOut,
  DEFAULT_SWAP_SLIPPAGE_BPS,
  executeContractWrite,
  extractRpcErrorCode,
  FEE_CONVERTER_ABI,
  formatSlippagePct,
  formatWeiForInput,
  isEthBalanceInsufficient,
  isQuoteValidForInput,
  isSwapQuoteValidForInput,
  isSwitchBuyPresetAvailable,
  PULSE_TOKEN_ABI,
  parseChainId,
  parseGenesisTargetTs,
  parsePositiveWeiInput,
  parseSlippagePctToBps,
  switchProviderToChain,
  trySendBatchedCalls,
} from "../contracts";
import {
  computeEffectiveMinerStats,
  computeEmissionSchedule,
  computeGenesisUiState,
  computeRescueWindowState,
  computeUtcDayClock,
  createAsyncRaceGuard,
  estimateTodayMinerRewardWei,
  formatCompactNumber,
  formatCountdown,
  formatEpochDate,
  formatGenesisFillPct,
  formatPulse,
  formatUserError,
  GENESIS_REFUND_ESCAPE_SEC,
  isAccountStatusLoading,
  RESCUE_EXPIRY_BLOCKS,
  resolveMinerTabBannerCta,
  resolvePulseGenesisGate,
  resolveTelemetryFreshWindow,
  TELEMETRY_FRESH_WINDOW_MS,
} from "../format";
import { computePoWHashJs, solvePulsePoW } from "../pow";
import {
  APP_UPDATE_CHECK_COOLDOWN_MS,
  CHUNK_RELOAD_GUARD_WINDOW_MS,
  canAutoReloadForChunkError,
  isNewerBuildVersion,
  manualInstallInstructions,
  shouldCheckAppUpdate,
} from "../pwa";
import {
  buildInviteUrl,
  buildXShareUrl,
  captureReferrerFromSearch,
  computeGenesisBonusStreak,
  estimateGenesisShareWei,
  getActivePendingReferrer,
  isGenesisInvitePhase,
  parseReferrerAddress,
  resolveReferrerArg,
  shouldClearStoredReferrer,
  ZERO_ADDRESS,
} from "../referral";
import {
  backupSecretWithPasskeyPrf,
  computeRescueCommit,
  computeVaultHash,
  generateSecret256,
  matchesVaultHash,
  parseSecretInput,
  restoreSecretWithPasskeyPrf,
  ZERO_VAULT_HASH,
} from "../secret";

describe("ASCII / Braille telemetry chart regression coverage", () => {
  test("plots singleton, constant, empty, and malformed values in Unicode Braille within bounds", () => {
    const empty = asciiLinePlot([], 8, 3).split("\n");
    expect(empty).toHaveLength(3);
    expect(empty.every((row) => row.length === 8)).toBe(true);
    for (const values of [[4], [7, 7, 7], [Number.NaN, Number.POSITIVE_INFINITY, -2]]) {
      const plot = asciiLinePlot(values, 12, 5).split("\n");
      expect(plot).toHaveLength(5);
      expect(plot.every((row) => row.length === 12)).toBe(true);
      expect(plot.join("")).toMatch(/[\u2801-\u28FF]/);
      expect(plot.join("")).not.toContain("@");
    }
  });

  test("renders btop block meters and smooth monotonic 5-year emission curve", () => {
    expect(asciiMeter(0, 10)).toBe("░░░░░░░░░░");
    expect(asciiMeter(50, 10)).toBe("█████░░░░░");
    expect(asciiMeter(150, 10)).toBe("██████████");

    const curvePoints = buildCumulativeEmissionCurve(32);
    expect(curvePoints).toHaveLength(32);
    expect(curvePoints[0]).toBe(200_000);
    for (let i = 1; i < curvePoints.length; i++) {
      expect(curvePoints[i] ?? 0).toBeGreaterThan(curvePoints[i - 1] ?? 0);
    }
    expect(curvePoints[curvePoints.length - 1] ?? 0).toBeLessThan(21_000_000);

    expect(
      cumulativeSchedule([
        { cumulative: 3 },
        { cumulative: 2 },
        { cumulative: Number.NaN },
        { cumulative: 7 },
      ]),
    ).toEqual([3, 3, 3, 7]);
    const curve = asciiLinePlot(cumulativeSchedule([{ cumulative: 3 }, { cumulative: 7 }]), 4, 3);
    expect(curve.split("\n")).toHaveLength(3);
  });
});

describe("Swap action availability", () => {
  test("does not mistake a disconnected wallet for an insufficient ETH balance", () => {
    expect(isEthBalanceInsufficient(false, 1n, 0n)).toBe(false);
    expect(isEthBalanceInsufficient(true, 1n, 0n)).toBe(true);
    expect(isEthBalanceInsufficient(true, 1n, 1n)).toBe(false);
  });
});

describe("PWA install fallback guidance", () => {
  test("returns phone-first compact install steps for iOS, Android, and desktop", () => {
    const iosSafari = manualInstallInstructions(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1",
    ).join(" ");
    expect(iosSafari).toContain("Safari");
    expect(iosSafari).toContain("Add to Home Screen");

    const iosChrome = manualInstallInstructions(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) CriOS/124.0",
    ).join(" ");
    expect(iosChrome).toContain("Open in Safari");

    const android = manualInstallInstructions("Mozilla/5.0 (Linux; Android 14)").join(" ");
    expect(android).toContain("Install app");

    const desktopDefault = manualInstallInstructions(
      "Mozilla/5.0 (X11; Linux x86_64) Chrome/124",
      "127.0.0.1:4182",
    ).join(" ");
    expect(desktopDefault).toContain("pulse256.xyz");
    expect(desktopDefault).toContain("phone browser");
    expect(desktopDefault).toContain("Add to Home Screen");
    expect(desktopDefault).toContain("Install app");

    const desktopCustomHost = manualInstallInstructions(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X) Safari/605",
      "demo.pulse256.xyz",
    ).join(" ");
    expect(desktopCustomHost).toContain("demo.pulse256.xyz");
  });

  test("PWA update detector rejects malformed versions, enforces check cooldown, and blocks chunk-reload loops", () => {
    expect(isNewerBuildVersion("m1abc", "m1def")).toBe(true);
    expect(isNewerBuildVersion("m1abc", "m1abc")).toBe(false);
    expect(isNewerBuildVersion("m1abc", "  m1abc ")).toBe(false);
    expect(isNewerBuildVersion("m1abc", "")).toBe(false);
    expect(isNewerBuildVersion("m1abc", null)).toBe(false);
    expect(isNewerBuildVersion("", "m1def")).toBe(false);

    const t0 = 1_000_000;
    expect(shouldCheckAppUpdate(t0 + APP_UPDATE_CHECK_COOLDOWN_MS - 1, t0)).toBe(false);
    expect(shouldCheckAppUpdate(t0 + APP_UPDATE_CHECK_COOLDOWN_MS, t0)).toBe(true);

    expect(canAutoReloadForChunkError(t0, null)).toBe(true);
    expect(canAutoReloadForChunkError(t0 + CHUNK_RELOAD_GUARD_WINDOW_MS - 1, t0)).toBe(false);
    expect(canAutoReloadForChunkError(t0 + CHUNK_RELOAD_GUARD_WINDOW_MS, t0)).toBe(true);
  });
});

describe("Pulse256 frontend protocol math & cryptography", () => {
  test("256-bit Secret S -> 16-token recovery phrase round-trips bit-for-bit", () => {
    const gen = generateSecret256();
    expect(gen.secretHex).toMatch(/^0x[0-9a-f]{64}$/);
    expect(gen.tokens.length).toBe(16);
    expect(parseSecretInput(gen.phrase)).toBe(gen.secretHex);
    expect(parseSecretInput(gen.secretHex)).toBe(gen.secretHex);
    expect(computeVaultHash(gen.secretHex)).toBe(keccak256(gen.secretHex));

    expect(() => parseSecretInput("only three words")).toThrow();
    expect(() => parseSecretInput(`${gen.tokens.slice(0, 15).join(" ")} notaword-ff`)).toThrow();
  });

  test("computeRescueCommit matches Solidity keccak256(abi.encode(oldAddr, newAddr, secretS))", () => {
    const oldAddr = "0x1111111111111111111111111111111111111111" as const;
    const newAddr = "0x2222222222222222222222222222222222222222" as const;
    const secret = generateSecret256().secretHex;

    const ours = computeRescueCommit(oldAddr, newAddr, secret);
    const solEquivalent = keccak256(
      encodeAbiParameters(
        [{ type: "address" }, { type: "address" }, { type: "bytes32" }],
        [oldAddr, newAddr, secret],
      ),
    );
    expect(ours).toBe(solEquivalent);
  });

  test("computePoWHashJs matches Solidity abi.encodePacked(uint256,address,address,uint64,uint256)", async () => {
    const chainId = 8453n;
    const token = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as const;
    const miner = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as const;
    const epoch = 20789n;
    const nonce = 424242n;

    const ours = computePoWHashJs(chainId, token, miner, epoch, nonce);
    const packed = keccak256(
      encodePacked(
        ["uint256", "address", "address", "uint64", "uint256"],
        [chainId, token, miner, epoch, nonce],
      ),
    );
    expect(ours).toBe(packed);

    // Solve with fast 10-bit target to verify solver loop
    const target = ((1n << 256n) - 1n) >> 10n;
    const solved = await solvePulsePoW({
      chainId,
      tokenAddress: token,
      minerAddress: miner,
      epoch,
      powTarget: target,
    });
    expect(BigInt(solved.hash) <= target).toBe(true);
    expect(computePoWHashJs(chainId, token, miner, epoch, solved.nonce)).toBe(solved.hash);
  });

  test("forward emission schedule matches exact 365-day half-life milestones", () => {
    const rows = computeEmissionSchedule();
    expect(rows.length).toBe(9);
    const day1 = rows[0];
    const year1 = rows.find((r) => r.label === "Year 1");
    const year5 = rows.find((r) => r.label === "Year 5");
    if (!day1 || !year1 || !year5) throw new Error("Missing expected emission schedule rows");

    expect(day1.dailyEmit).toBe(39499);
    expect(year1.pctCap).toBeGreaterThan(50.3);
    expect(year1.pctCap).toBeLessThan(50.7);
    expect(year5.pctCap).toBeGreaterThan(96.5);
    expect(year5.pctCap).toBeLessThan(97.3);
    expect(year5.cumulative).toBeLessThan(21_000_000);
  });

  test("compact PULSE / mPULSE / beats and countdown formatting", () => {
    expect(formatPulse(500n * 10n ** 18n)).toBe("500.00 PULSE");
    expect(formatPulse(5n * 10n ** 16n)).toBe("50.00 mPULSE");
    expect(formatPulse(5n * 10n ** 13n)).toBe("50.00 beats");
    expect(formatCountdown(90061)).toBe("01D:01H:01M:01S");
  });

  test("Issue #3 regression: collectRecentClosedEpochs still scans closed past days when lastPulseEpoch === nowEpoch", () => {
    // Already pulsed today (20790) -> must still scan 20789 and 30 prior closed epochs, never including 20790
    const sameDay = collectRecentClosedEpochs(20790, 20790, 30);
    expect(sameDay[0]).toBe(20759);
    expect(sameDay[sameDay.length - 1]).toBe(20789);
    expect(sameDay).not.toContain(20790);

    // Dormant miner whose lastPulseEpoch < nowEpoch -> scans up to lastPulseEpoch
    const dormant = collectRecentClosedEpochs(20780, 20790, 10);
    expect(dormant[0]).toBe(20770);
    expect(dormant[dormant.length - 1]).toBe(20780);
    expect(collectRecentClosedEpochs(0, 20790)).toEqual([]);
  });

  test("Issue #5 regression: Passkey PRF two-step WebAuthn L3 create()+get() encrypts & restores exact Secret S, rejects wrong PRF key, and distinguishes cancel vs unsupported", async () => {
    const store = new Map<string, string>();
    const origWindow = globalThis.window;
    const origNavigator = globalThis.navigator;
    const origLocalStorage = globalThis.localStorage;

    const prfKeyA = new Uint8Array(32).fill(0x5a).buffer;
    const prfKeyWrong = new Uint8Array(32).fill(0x99).buffer;
    const rawIdBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    let activeGetPrf = prfKeyA;
    let createMode: "two-step" | "cancel" | "unsupported" = "two-step";

    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    });
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        PublicKeyCredential: class {},
        location: { hostname: "pulse256.xyz" },
      },
    });
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        credentials: {
          async create() {
            if (createMode === "cancel") {
              const e = new Error("User cancelled");
              e.name = "NotAllowedError";
              throw e;
            }
            return {
              id: "AQIDBAUGBwg",
              rawId: rawIdBytes.buffer,
              getClientExtensionResults() {
                if (createMode === "unsupported") return { prf: { enabled: false } };
                // WebAuthn L3 Safari/iOS/macOS behavior: create() returns enabled=true without results.first
                return { prf: { enabled: true } };
              },
            };
          },
          async get() {
            return {
              id: "AQIDBAUGBwg",
              rawId: rawIdBytes.buffer,
              getClientExtensionResults() {
                return { prf: { results: { first: activeGetPrf } } };
              },
            };
          },
        },
      },
    });

    try {
      const addr = "0x1111111111111111111111111111111111111111";
      const gen = generateSecret256();

      // 1. Two-step L3 backup succeeds
      const backedUp = await backupSecretWithPasskeyPrf({
        address: addr,
        secretHex: gen.secretHex,
        vaultHash: gen.vaultHash,
      });
      expect(backedUp.ok).toBe(true);
      expect(backedUp.prfSupported).toBe(true);

      // 2. Restore decrypts exact bit-for-bit Secret S matching vaultHash
      const restored = await restoreSecretWithPasskeyPrf({
        address: addr,
        vaultHash: gen.vaultHash,
      });
      expect(restored.ok).toBe(true);
      expect(restored.secretHex).toBe(gen.secretHex);

      // 3. Wrong PRF output fails AES-GCM decryption cleanly
      activeGetPrf = prfKeyWrong;
      const wrongKeyRes = await restoreSecretWithPasskeyPrf({
        address: addr,
        vaultHash: gen.vaultHash,
      });
      expect(wrongKeyRes.ok).toBe(false);

      // 4. User cancellation returns cancelled=true (blocks modal bypass)
      createMode = "cancel";
      const cancelRes = await backupSecretWithPasskeyPrf({
        address: addr,
        secretHex: gen.secretHex,
        vaultHash: gen.vaultHash,
      });
      expect(cancelRes.ok).toBe(false);
      expect(cancelRes.cancelled).toBe(true);

      // 5. Hardware without PRF returns prfSupported=false, cancelled=false
      createMode = "unsupported";
      const unsupRes = await backupSecretWithPasskeyPrf({
        address: addr,
        secretHex: gen.secretHex,
        vaultHash: gen.vaultHash,
      });
      expect(unsupRes.ok).toBe(false);
      expect(unsupRes.prfSupported).toBe(false);
      expect(unsupRes.cancelled).toBe(false);
    } finally {
      Object.defineProperty(globalThis, "window", { configurable: true, value: origWindow });
      Object.defineProperty(globalThis, "navigator", { configurable: true, value: origNavigator });
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: origLocalStorage,
      });
    }
  });

  test("Issue #9 regression: computeEffectiveMinerStats resets broken streaks and excludes same-day pendingBalanceDelta", () => {
    const E = 20790;
    const baseBal = 1000n * 10n ** 18n;
    const topUp = 500n * 10n ** 18n;

    // 1. Broken streak (missed yesterday: lastPulseEpoch = E - 2) -> streak resets to 0 / 1.00x
    const broken = computeEffectiveMinerStats({
      isMiner: true,
      balanceWei: baseBal,
      rawStreak: 21,
      lastPulseEpoch: E - 2,
      currentEpoch: E,
      pulsedToday: false,
      todayWeightWei: 0n,
      pendingBalanceEpoch: 0,
      pendingBalanceDeltaWei: 0n,
    });
    expect(broken.effectiveStreak).toBe(0);
    expect(broken.streakBroken).toBe(true);
    expect(broken.multiplier).toBe(1);
    expect(broken.hashPowerWei).toBe(baseBal);

    // 2. Consecutive dormant (lastPulseEpoch = E - 1) with same-day mid-epoch top-up -> excludes topUp from today's Hash-Power
    const consec = computeEffectiveMinerStats({
      isMiner: true,
      balanceWei: baseBal + topUp,
      rawStreak: 11, // 1.50x
      lastPulseEpoch: E - 1,
      currentEpoch: E,
      pulsedToday: false,
      todayWeightWei: 0n,
      pendingBalanceEpoch: E,
      pendingBalanceDeltaWei: topUp,
    });
    expect(consec.effectiveStreak).toBe(11);
    expect(consec.multiplier).toBe(1.5);
    expect(consec.eligibleBalanceWei).toBe(baseBal);
    expect(consec.hashPowerWei).toBe(1500n * 10n ** 18n);

    // 3. Already pulsed today -> uses exact on-chain todayWeightWei despite mid-epoch top-up
    const activeToday = computeEffectiveMinerStats({
      isMiner: true,
      balanceWei: baseBal + topUp,
      rawStreak: 21,
      lastPulseEpoch: E,
      currentEpoch: E,
      pulsedToday: true,
      todayWeightWei: 2000n * 10n ** 18n,
      pendingBalanceEpoch: E,
      pendingBalanceDeltaWei: topUp,
    });
    expect(activeToday.effectiveStreak).toBe(21);
    expect(activeToday.hashPowerWei).toBe(2000n * 10n ** 18n);

    // 4. Pending Genesis invite boost (lastPulseEpoch === 0 && rawStreak === 10) shows unlocked Day 11 = 1.50x before first pulse
    const boosted = computeEffectiveMinerStats({
      isMiner: true,
      balanceWei: baseBal,
      rawStreak: 10,
      lastPulseEpoch: 0,
      currentEpoch: E,
      pulsedToday: false,
      todayWeightWei: 0n,
      pendingBalanceEpoch: 0,
      pendingBalanceDeltaWei: 0n,
    });
    expect(boosted.effectiveStreak).toBe(11);
    expect(boosted.streakBroken).toBe(false);
    expect(boosted.multiplier).toBe(1.5);
    expect(boosted.hashPowerWei).toBe(1500n * 10n ** 18n);
  });

  test("Genesis v2 computeGenesisUiState covers pre, seeking target, 24h overflow, Day-7 instant fail, and 7d escape", () => {
    const start = 1_800_000_000;
    const maxEnd = start + 7 * 86_400;
    const overflowEnd = start + 86_400;
    const targetEthWei = 2n * 10n ** 18n;

    expect(
      computeGenesisUiState({
        start,
        end: maxEnd,
        totalEthWei: 0n,
        targetEthWei,
        finalized: false,
        failed: false,
        nowSec: start - 10,
      }),
    ).toMatchObject({ phase: "pre", countdownSec: 10, refundEscapeOpen: false, fillPct: 0 });

    // Open & seeking 2 ETH target (82% filled)
    expect(
      computeGenesisUiState({
        start,
        end: maxEnd,
        totalEthWei: 1_640_000_000_000_000_000n,
        targetEthWei,
        finalized: false,
        failed: false,
        nowSec: start + 100,
      }),
    ).toMatchObject({
      phase: "open_seeking_target",
      countdownSec: maxEnd - (start + 100),
      targetReached: false,
      fillPct: 82,
    });

    // Open & >= 2 ETH raised (420% oversubscribed -> 24h overflow sprint)
    expect(
      computeGenesisUiState({
        start,
        end: overflowEnd,
        targetHitAt: start + 21_600,
        totalEthWei: 8_400_000_000_000_000_000n,
        targetEthWei,
        finalized: false,
        failed: false,
        nowSec: start + 25_000,
      }),
    ).toMatchObject({
      phase: "open_overflow",
      countdownSec: overflowEnd - (start + 25_000),
      targetReached: true,
      fillPct: 420,
    });

    // Past Day-7 maxEnd with < 2 ETH -> immediately failed (instant 100% ETH refund without waiting)
    expect(
      computeGenesisUiState({
        start,
        end: maxEnd,
        totalEthWei: 1_900_000_000_000_000_000n,
        targetEthWei,
        finalized: false,
        failed: false,
        nowSec: maxEnd,
      }),
    ).toMatchObject({ phase: "failed", countdownSec: 0, refundEscapeOpen: false });

    // Target hit, 1 second prior to 7-day escape deadline -> awaiting finalize, escape closed
    expect(
      computeGenesisUiState({
        start,
        end: overflowEnd,
        targetHitAt: start + 21_600,
        totalEthWei: targetEthWei,
        targetEthWei,
        finalized: false,
        failed: false,
        nowSec: overflowEnd + GENESIS_REFUND_ESCAPE_SEC - 1,
      }),
    ).toMatchObject({ phase: "awaiting_finalize", countdownSec: 0, refundEscapeOpen: false });

    // Target hit, exactly at 7-day escape deadline -> refundEscapeOpen unlocks
    expect(
      computeGenesisUiState({
        start,
        end: overflowEnd,
        targetHitAt: start + 21_600,
        totalEthWei: targetEthWei,
        targetEthWei,
        finalized: false,
        failed: false,
        nowSec: overflowEnd + GENESIS_REFUND_ESCAPE_SEC,
      }),
    ).toMatchObject({ phase: "awaiting_finalize", countdownSec: 0, refundEscapeOpen: true });

    // Once finalized, refund escape stays false even past end + 7 days
    expect(
      computeGenesisUiState({
        start,
        end: overflowEnd,
        targetHitAt: start + 21_600,
        totalEthWei: targetEthWei,
        targetEthWei,
        finalized: true,
        failed: false,
        nowSec: overflowEnd + GENESIS_REFUND_ESCAPE_SEC + 100,
      }),
    ).toMatchObject({ phase: "finalized", countdownSec: 0, refundEscapeOpen: false });
  });

  test("Genesis v2 & 1-tier referral helpers validate ?ref=, block self-ref, compute streak cap, share preview, ECG badges, and 5% default slippage", () => {
    const alice = "0x1111111111111111111111111111111111111111" as const;
    const bob = "0x2222222222222222222222222222222222222222" as const;

    expect(DEFAULT_SWAP_SLIPPAGE_BPS).toBe(500);
    expect(parseReferrerAddress(ZERO_ADDRESS)).toBeNull();
    expect(parseReferrerAddress("not-an-address")).toBeNull();
    expect(captureReferrerFromSearch(`?foo=1&ref=${alice}`)).toBe(alice);
    expect(captureReferrerFromSearch("?ref=invalid")).toBeNull();

    // Self-referral and already-bound on-chain referrers return null / ZERO_ADDRESS
    expect(getActivePendingReferrer(alice, alice, ZERO_ADDRESS)).toBeNull();
    expect(resolveReferrerArg(alice, alice, ZERO_ADDRESS)).toBe(ZERO_ADDRESS);
    expect(getActivePendingReferrer(alice, bob, ZERO_ADDRESS)).toBe(alice);
    expect(resolveReferrerArg(alice, bob, ZERO_ADDRESS)).toBe(alice);
    expect(getActivePendingReferrer(alice, bob, alice)).toBeNull();

    // Dynamic invite URL & X intent builder
    expect(buildInviteUrl(alice, "https://staging.pulse256.xyz/")).toBe(
      `https://staging.pulse256.xyz/?ref=${alice}`,
    );
    const xUrl = buildXShareUrl({
      address: alice,
      origin: "https://pulse256.xyz",
      phase: "open_overflow",
      fillPct: 420,
    });
    expect(xUrl).toContain("https://x.com/intent/tweet?");
    expect(xUrl).toContain(encodeURIComponent(`https://pulse256.xyz/?ref=${alice}`));
    expect(xUrl).toContain("420%25+filled");
    expect(xUrl).toContain("24h+overflow+live");

    // Genesis starting streak boost: 0..7 invites -> 1.00x .. 1.50x hard cap
    expect(computeGenesisBonusStreak(0)).toEqual({
      invitesCounted: 0,
      bonusDays: 0,
      firstPulseDay: 1,
      firstPulseMultiplier: 1,
    });
    expect(computeGenesisBonusStreak(1)).toEqual({
      invitesCounted: 1,
      bonusDays: 2,
      firstPulseDay: 3,
      firstPulseMultiplier: 1.1,
    });
    expect(computeGenesisBonusStreak(3)).toEqual({
      invitesCounted: 3,
      bonusDays: 6,
      firstPulseDay: 7,
      firstPulseMultiplier: 1.3,
    });
    expect(computeGenesisBonusStreak(5)).toEqual({
      invitesCounted: 5,
      bonusDays: 10,
      firstPulseDay: 11,
      firstPulseMultiplier: 1.5,
    });
    expect(computeGenesisBonusStreak(7)).toEqual({
      invitesCounted: 5,
      bonusDays: 10,
      firstPulseDay: 11,
      firstPulseMultiplier: 1.5,
    });

    // Pro-rata share preview (0.01 ETH into 9.99 ETH = 10 ETH total -> exact 100 PULSE)
    expect(estimateGenesisShareWei(10n ** 16n, 999n * 10n ** 16n)).toBe(100n * 10n ** 18n);
    // Already-deposited user (0.1 ETH out of 2 ETH -> 5,000 PULSE)
    expect(estimateGenesisShareWei(0n, 2n * 10n ** 18n, 10n ** 17n)).toBe(5_000n * 10n ** 18n);

    // Live ECG badge formatting across all phases & fill milestones
    expect(formatGenesisEcgBadge("pre", 0)).toBe("STANDBY");
    expect(formatGenesisEcgBadge("open_seeking_target", 150)).toBe("● 1.5% TARGET");
    expect(formatGenesisEcgBadge("open_seeking_target", 8200)).toBe("● 82.0% TARGET");
    expect(formatGenesisEcgBadge("open_overflow", 10_000)).toBe("● 100% · 24H OVERFLOW");
    expect(formatGenesisEcgBadge("open_overflow", 10_250)).toBe("● 102.5% OVERSUBSCRIBED");
    expect(formatGenesisEcgBadge("open_overflow", 42_000)).toBe("● 420% OVERSUBSCRIBED");
    expect(formatGenesisEcgBadge("finalized", 25_000)).toBe("■ SETTLED · 250%");
    expect(formatGenesisEcgBadge("failed", 6400)).toBe("× REFUND OPEN");
  });

  test("Audit #3 regression: restoreSecretWithPasskeyPrf selects exact on-chain vaultHash even when newer orphaned draft backups exist", async () => {
    const store = new Map<string, string>();
    const origWindow = globalThis.window;
    const origNavigator = globalThis.navigator;
    const origLocalStorage = globalThis.localStorage;

    const prfKey = new Uint8Array(32).fill(0x3c).buffer;
    const rawIdBytes = new Uint8Array([9, 8, 7, 6, 5, 4, 3, 2]);

    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    });
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { PublicKeyCredential: class {}, location: { hostname: "pulse256.xyz" } },
    });
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        credentials: {
          async create() {
            return {
              id: "CQgHBgUEAwI",
              rawId: rawIdBytes.buffer,
              getClientExtensionResults: () => ({
                prf: { enabled: true, results: { first: prfKey } },
              }),
            };
          },
          async get() {
            return {
              id: "CQgHBgUEAwI",
              rawId: rawIdBytes.buffer,
              getClientExtensionResults: () => ({ prf: { results: { first: prfKey } } }),
            };
          },
        },
      },
    });

    try {
      const addr = "0x9999999999999999999999999999999999999999";
      const activeSecret = generateSecret256();
      const orphanDraft = generateSecret256();

      // Seal active on-chain secret first, then an orphaned newer draft backup (e.g. cancelled modal / reverted tx)
      const r1 = await backupSecretWithPasskeyPrf({
        address: addr,
        secretHex: activeSecret.secretHex,
        vaultHash: activeSecret.vaultHash,
      });
      expect(r1.ok).toBe(true);
      await Bun.sleep(5);
      const r2 = await backupSecretWithPasskeyPrf({
        address: addr,
        secretHex: orphanDraft.secretHex,
        vaultHash: orphanDraft.vaultHash,
      });
      expect(r2.ok).toBe(true);

      // Passing exact on-chain vaultHash MUST restore activeSecret, NOT the newer orphanDraft!
      const restored = await restoreSecretWithPasskeyPrf({
        address: addr,
        vaultHash: activeSecret.vaultHash,
      });
      expect(restored.ok).toBe(true);
      expect(restored.secretHex).toBe(activeSecret.secretHex);

      // Passing an unknown vaultHash rejects cleanly instead of returning a wrong secret
      const missing = await restoreSecretWithPasskeyPrf({
        address: addr,
        vaultHash: "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
      });
      expect(missing.ok).toBe(false);
    } finally {
      Object.defineProperty(globalThis, "window", { configurable: true, value: origWindow });
      Object.defineProperty(globalThis, "navigator", { configurable: true, value: origNavigator });
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: origLocalStorage,
      });
    }
  });

  test("computeMinSwapOut and buildUniswapTradeUrl handle slippage bounds and chain URLs cleanly", () => {
    expect(computeMinSwapOut(0n, 200)).toBe(0n);
    expect(computeMinSwapOut(10_000n, 200)).toBe(9_800n);
    expect(computeMinSwapOut(1n, 200)).toBe(1n); // Never drops positive dust quote to 0 minOut

    const token = "0x1234567890abcdef1234567890abcdef12345678";
    expect(buildUniswapTradeUrl(token, 8453)).toBe(
      `https://app.uniswap.org/swap?chain=base&inputCurrency=NATIVE&outputCurrency=${token}`,
    );
    expect(buildUniswapTradeUrl(token, 84532)).toBe(
      `https://app.uniswap.org/swap?chain=base_sepolia&inputCurrency=NATIVE&outputCurrency=${token}`,
    );
    expect(buildUniswapTradeUrl("0x0000000000000000000000000000000000000000", 8453)).toBe(
      "https://app.uniswap.org/swap?chain=base&inputCurrency=NATIVE",
    );

    expect(parseSlippagePctToBps("2")).toBe(200);
    expect(parseSlippagePctToBps("0.5%")).toBe(50);
    expect(parseSlippagePctToBps("3.25")).toBe(325);
    expect(parseSlippagePctToBps("0.05")).toBeNull(); // Below 0.1% min
    expect(parseSlippagePctToBps("25")).toBeNull(); // Above 15% safety cap
    expect(parseSlippagePctToBps("abc")).toBeNull();
    expect(formatSlippagePct(200)).toBe("2%");
    expect(formatSlippagePct(250)).toBe("2.5%");
    expect(formatSlippagePct(125)).toBe("1.25%");
  });

  test("Audit #1 regression: computeRescueWindowState bounds readiness strictly to [2, 1800] blocks", () => {
    expect(computeRescueWindowState(0n, 100n)).toEqual({
      blocksElapsed: 0,
      ready: false,
      expired: false,
    });
    expect(computeRescueWindowState(100n, 99n)).toEqual({
      blocksElapsed: 0,
      ready: false,
      expired: false,
    });
    expect(computeRescueWindowState(100n, 101n)).toEqual({
      blocksElapsed: 1,
      ready: false,
      expired: false,
    });
    expect(computeRescueWindowState(100n, 102n)).toEqual({
      blocksElapsed: 2,
      ready: true,
      expired: false,
    });
    expect(computeRescueWindowState(100n, 100n + BigInt(RESCUE_EXPIRY_BLOCKS))).toEqual({
      blocksElapsed: RESCUE_EXPIRY_BLOCKS,
      ready: true,
      expired: false,
    });
    expect(computeRescueWindowState(100n, 100n + BigInt(RESCUE_EXPIRY_BLOCKS + 1))).toEqual({
      blocksElapsed: RESCUE_EXPIRY_BLOCKS + 1,
      ready: false,
      expired: true,
    });
  });

  test("Audit #3 regression: awaitConfirmedReceipt refreshes and throws on reverted receipts, and resolves with receipt on success", async () => {
    const hash = "0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef" as const;
    let settledCount = 0;

    const okClient = {
      async waitForTransactionReceipt() {
        return { status: "success", blockNumber: 777n } as never;
      },
    };
    const okReceipt = await awaitConfirmedReceipt(okClient, hash, async () => {
      settledCount++;
    });
    expect(okReceipt.blockNumber).toBe(777n);
    expect(settledCount).toBe(1);

    const revertedClient = {
      async waitForTransactionReceipt() {
        return { status: "reverted", blockNumber: 778n } as never;
      },
    };
    await expect(
      awaitConfirmedReceipt(revertedClient, hash, async () => {
        settledCount++;
      }),
    ).rejects.toThrow("Transaction reverted on-chain");
    // Must still refresh state even when tx reverted so UI reflects true chain state
    expect(settledCount).toBe(2);

    // Timeout with nonce gap (tx.nonce > confirmedNonce) surfaces actionable stale-nonce error
    const nonceGapClient = {
      async waitForTransactionReceipt() {
        throw new Error("Timed out while waiting for transaction with hash 0x1234...");
      },
      async getTransaction() {
        return {
          from: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
          nonce: 10,
        } as never;
      },
      async getTransactionCount() {
        return 0;
      },
    };
    await expect(awaitConfirmedReceipt(nonceGapClient, hash, undefined, 50)).rejects.toThrow(
      /stale wallet nonce/i,
    );

    // Timeout without nonce gap surfaces clean pending-tx error instead of hanging forever
    const slowPendingClient = {
      async waitForTransactionReceipt() {
        throw new Error("Timed out while waiting for transaction");
      },
      async getTransaction() {
        return null as never;
      },
    };
    await expect(awaitConfirmedReceipt(slowPendingClient, hash, undefined, 50)).rejects.toThrow(
      /Tx still pending/i,
    );
  });

  test("Audit #4 regression: collectClosedEpochsInRange scans all closed epochs from miningStartEpoch without 30-day truncation", () => {
    // 90 days active without compounding (miningStartEpoch = 20700, now = 20790) -> must include ALL 90 closed days
    const fullRange = collectClosedEpochsInRange(20700, 20790, 20790, 30);
    expect(fullRange.length).toBe(90);
    expect(fullRange[0]).toBe(20700);
    expect(fullRange[fullRange.length - 1]).toBe(20789);
    expect(fullRange).not.toContain(20790);

    // Dormant miner (lastPulseEpoch < nowEpoch - 1) stops at lastPulseEpoch
    const dormant = collectClosedEpochsInRange(20700, 20745, 20790, 30);
    expect(dormant.length).toBe(46);
    expect(dormant[0]).toBe(20700);
    expect(dormant[dormant.length - 1]).toBe(20745);

    // Zero miningStartEpoch falls back to 30-day lookback safely
    const fallback = collectClosedEpochsInRange(0, 20790, 20790, 30);
    expect(fallback[0]).toBe(20759);
    expect(fallback[fallback.length - 1]).toBe(20789);

    // Day 0 of mining (miningStartEpoch === nowEpoch) scans zero pre-mining epochs
    expect(collectClosedEpochsInRange(20790, 20790, 20790, 30)).toEqual([]);
  });

  test("Audit #5 regression: isQuoteValidForInput rejects stale quotes from prior ETH input amounts", () => {
    const staleQuote = { ethWei: 10n ** 16n, pulseWei: 300n * 10n ** 18n }; // 0.01 ETH quote
    const newEthInput = 10n ** 17n; // User clicked 0.1 ETH preset
    expect(isQuoteValidForInput(staleQuote, newEthInput)).toBe(false);
    expect(isQuoteValidForInput(null, newEthInput)).toBe(false);
    expect(isQuoteValidForInput({ ethWei: newEthInput, pulseWei: 0n }, newEthInput)).toBe(false);
    expect(isQuoteValidForInput(staleQuote, 0n)).toBe(false);
    expect(isQuoteValidForInput(staleQuote, 10n ** 16n)).toBe(true);
  });

  test("Buy/Sell swap helpers enforce cross-side quote isolation, exact wei formatting, and Uniswap deep links", () => {
    const buyQuote = {
      side: "buy" as const,
      amountInWei: 10n ** 16n,
      amountOutWei: 300n * 10n ** 18n,
    };
    // Switching to SELL with same numeric wei must NEVER accept a BUY quote
    expect(isSwapQuoteValidForInput(buyQuote, "sell", 10n ** 16n)).toBe(false);
    expect(isSwapQuoteValidForInput(buyQuote, "buy", 10n ** 16n)).toBe(true);
    expect(isSwapQuoteValidForInput(buyQuote, "buy", 2n * 10n ** 16n)).toBe(false);

    const sellQuote = {
      side: "sell" as const,
      amountInWei: 125n * 10n ** 18n,
      amountOutWei: 4n * 10n ** 15n,
    };
    expect(isSwapQuoteValidForInput(sellQuote, "sell", 125n * 10n ** 18n)).toBe(true);
    expect(isSwapQuoteValidForInput(sellQuote, "buy", 125n * 10n ** 18n)).toBe(false);

    expect(formatWeiForInput(0n)).toBe("0");
    expect(formatWeiForInput(100n * 10n ** 18n)).toBe("100");
    expect(formatWeiForInput(12_500_000_000_000_000_000n)).toBe("12.5");
    expect(formatWeiForInput(1n)).toBe("0.000000000000000001");

    const token = "0x1111111111111111111111111111111111111111";
    const buyUrl = buildUniswapTradeUrl(token, 8453, "buy");
    expect(buyUrl).toContain("inputCurrency=NATIVE");
    expect(buyUrl).toContain(`outputCurrency=${token}`);
    const sellUrl = buildUniswapTradeUrl(token, 8453, "sell");
    expect(sellUrl).toContain(`inputCurrency=${token}`);
    expect(sellUrl).toContain("outputCurrency=NATIVE");
  });

  test("Audit #6 regression: createAsyncRaceGuard discards slow Wallet A refresh after Wallet B switch or disconnect", async () => {
    const guard = createAsyncRaceGuard();
    let appliedOwner: string | null = null;

    // Start slow refresh for Wallet A
    const seqA = guard.next();
    const slowA = new Promise<void>((resolve) => {
      setTimeout(() => {
        if (guard.isCurrent(seqA)) appliedOwner = "walletA";
        resolve();
      }, 25);
    });

    // Fast switch to Wallet B invalidates A and completes immediately
    guard.invalidate();
    const seqB = guard.next();
    if (guard.isCurrent(seqB)) appliedOwner = "walletB";
    await slowA;
    expect(appliedOwner).toBe("walletB");

    // In-flight refresh for Wallet B invalidated by disconnect() must NOT overwrite cleared state
    const seqB2 = guard.next();
    const slowB = new Promise<void>((resolve) => {
      setTimeout(() => {
        if (guard.isCurrent(seqB2)) appliedOwner = "walletB";
        resolve();
      }, 15);
    });
    guard.invalidate();
    appliedOwner = null;
    await slowB;
    expect(appliedOwner).toBeNull();
  });

  test("Audit regressions: Miner banner BUY PULSE FIRST stays enabled, X share tracks Genesis phase, and <100% fill never rounds up to 100%", () => {
    const alice = "0x1111111111111111111111111111111111111111" as const;

    // 1. Miner-tab banner CTA must remain clickable when !canEnterMiner so Trader can jump back to Buy panel
    expect(
      resolveMinerTabBannerCta({ canEnterMiner: false, busy: false, connecting: false }),
    ).toEqual({ label: "BUY PULSE FIRST", disabled: false, action: "goto_trader" });
    expect(
      resolveMinerTabBannerCta({ canEnterMiner: true, busy: false, connecting: false }),
    ).toEqual({ label: "SWITCH TO MINER", disabled: false, action: "enter_miner" });
    expect(
      resolveMinerTabBannerCta({ canEnterMiner: false, busy: true, connecting: false }).disabled,
    ).toBe(true);
    expect(
      resolveMinerTabBannerCta({ canEnterMiner: true, busy: false, connecting: true }).disabled,
    ).toBe(true);

    // 2. X share intent & Genesis invite strip phase gating across all 6 phases
    expect(isGenesisInvitePhase("pre")).toBe(true);
    expect(isGenesisInvitePhase("open_seeking_target")).toBe(true);
    expect(isGenesisInvitePhase("open_overflow")).toBe(true);
    expect(isGenesisInvitePhase("awaiting_finalize")).toBe(false);
    expect(isGenesisInvitePhase("finalized")).toBe(false);
    expect(isGenesisInvitePhase("failed")).toBe(false);

    const seekingUrl = buildXShareUrl({
      address: alice,
      origin: "https://pulse256.xyz",
      phase: "open_seeking_target",
      fillPct: 99.5,
    });
    expect(seekingUrl).toContain("Genesis+Pulse+on+Base");
    expect(seekingUrl).not.toContain("overflow+live");

    const overflowUrl = buildXShareUrl({
      address: alice,
      origin: "https://pulse256.xyz",
      phase: "open_overflow",
      fillPct: 420,
    });
    expect(overflowUrl).toContain("Genesis+Pulse+on+Base");
    expect(overflowUrl).toContain("420%25+filled");
    expect(overflowUrl).toContain("24h+overflow+live");

    for (const closedPhase of ["awaiting_finalize", "finalized", "failed"] as const) {
      const closedUrl = buildXShareUrl({
        address: alice,
        origin: "https://pulse256.xyz",
        phase: closedPhase,
        fillPct: 420,
      });
      expect(closedUrl).toContain("Mining+%24PULSE+on+Base");
      expect(closedUrl).not.toContain("Genesis+Pulse");
      expect(closedUrl).not.toContain("overflow+live");
    }

    // 3. Shared Genesis fill formatter shows 1 decimal below 100% and floors below 10_000 bps (never fakes 100%)
    expect(formatGenesisFillPct(-50)).toBe("0.0");
    expect(formatGenesisFillPct(Number.NaN)).toBe("0.0");
    expect(formatGenesisFillPct(0)).toBe("0.0");
    expect(formatGenesisFillPct(50)).toBe("0.5");
    expect(formatGenesisFillPct(150)).toBe("1.5");
    expect(formatGenesisFillPct(8200)).toBe("82.0");
    expect(formatGenesisFillPct(9950)).toBe("99.5");
    expect(formatGenesisFillPct(9999)).toBe("99.9");
    expect(formatGenesisFillPct(10_000)).toBe("100");
    expect(formatGenesisFillPct(10_050)).toBe("100.5");
    expect(formatGenesisFillPct(42_000)).toBe("420");
    expect(formatGenesisEcgBadge("open_seeking_target", 9950)).toBe("● 99.5% TARGET");
    expect(formatGenesisEcgBadge("open_seeking_target", 9999)).toBe("● 99.9% TARGET");

    // 4. Viewport-clamped portal tooltip auto-flips and never overflows top, bottom, left, or right on any screen
    const bottomTrigger = computeTooltipPosition({
      trigger: { top: 750, bottom: 768, left: 220, right: 236, width: 16, height: 18 },
      tooltip: { width: 320, height: 200 },
      viewport: { width: 1280, height: 800 },
      align: "left",
      placement: "bottom",
    });
    expect(bottomTrigger.placed).toBe("top");
    expect(bottomTrigger.top + 200).toBeLessThanOrEqual(788);
    expect(bottomTrigger.top).toBeGreaterThanOrEqual(68);

    const topHeaderTrigger = computeTooltipPosition({
      trigger: { top: 82, bottom: 100, left: 400, right: 416, width: 16, height: 18 },
      tooltip: { width: 320, height: 180 },
      viewport: { width: 1280, height: 800 },
      align: "center",
      placement: "top",
    });
    expect(topHeaderTrigger.placed).toBe("bottom");
    expect(topHeaderTrigger.top).toBeGreaterThanOrEqual(110);

    const rightEdgeTrigger = computeTooltipPosition({
      trigger: { top: 300, bottom: 318, left: 730, right: 750, width: 20, height: 18 },
      tooltip: { width: 320, height: 150 },
      viewport: { width: 768, height: 1024 },
      align: "left",
      placement: "bottom",
    });
    expect(rightEdgeTrigger.left + 320).toBeLessThanOrEqual(768 - 12);
    expect(rightEdgeTrigger.left).toBeGreaterThanOrEqual(12);

    const leftEdgeTrigger = computeTooltipPosition({
      trigger: { top: 300, bottom: 318, left: 10, right: 26, width: 16, height: 18 },
      tooltip: { width: 320, height: 150 },
      viewport: { width: 768, height: 1024 },
      align: "right",
      placement: "bottom",
    });
    expect(leftEdgeTrigger.left).toBeGreaterThanOrEqual(12);

    const mobileBottomTrigger = computeTooltipPosition({
      trigger: { top: 710, bottom: 728, left: 180, right: 196, width: 16, height: 18 },
      tooltip: { width: 351, height: 190 },
      viewport: { width: 375, height: 812 },
      align: "center",
      placement: "bottom",
    });
    expect(mobileBottomTrigger.placed).toBe("top");
    expect(mobileBottomTrigger.left).toBe(12);
    expect(mobileBottomTrigger.width).toBe(351);
    expect(mobileBottomTrigger.top + 190).toBeLessThanOrEqual(812 - 68);
  });

  test("TerminalBoot gates to clean landing visits and streams logs & ASCII # progress bars to 100%", () => {
    expect(shouldShowTerminalBoot("/", "", false)).toBe(true);
    expect(shouldShowTerminalBoot("/", "#security", false)).toBe(false);
    expect(shouldShowTerminalBoot("/pulse", "", false)).toBe(false);
    expect(shouldShowTerminalBoot("/", "", true)).toBe(false);
    expect(BOOT_HOLD_MS).toBe(3200);

    const start = computeBootProgress(0);
    expect(start.pct).toBe(0);
    expect(start.visibleSteps).toBe(0);
    expect(start.complete).toBe(false);

    const mid = computeBootProgress(1800);
    expect(mid.visibleSteps).toBeGreaterThan(4);
    expect(mid.visibleSteps).toBeLessThan(TERMINAL_STEPS.length);
    expect(mid.complete).toBe(false);

    const end = computeBootProgress(BOOT_HOLD_MS);
    expect(end.pct).toBe(100);
    expect(end.visibleSteps).toBe(TERMINAL_STEPS.length);
    expect(end.complete).toBe(true);
    // Final [READY] line holds clearly (~980ms) before exiting while total duration stays 3200ms
    const lastStep = TERMINAL_STEPS[TERMINAL_STEPS.length - 1];
    expect(BOOT_HOLD_MS - (lastStep?.startMs ?? 0)).toBeGreaterThanOrEqual(800);

    const bar0 = renderAsciiProgressBar(840, 840, 500, 16);
    expect(bar0).toEqual({ pct: 0, filled: "", empty: "................", done: false });
    const barHalf = renderAsciiProgressBar(1090, 840, 500, 16);
    expect(barHalf.pct).toBeGreaterThan(50);
    expect(barHalf.filled.length + barHalf.empty.length).toBe(16);
    expect(barHalf.done).toBe(false);
    const barDone = renderAsciiProgressBar(1340, 840, 500, 16);
    expect(barDone).toEqual({ pct: 100, filled: "################", empty: "", done: true });
  });

  test("35-day audit regressions: fresh post-tx telemetry window, /pulse Genesis gate, UTC midnight clock, low-ETH Genesis guard, and self-ref cleanup", () => {
    // 1. Anti-rollback fresh telemetry window strictly exceeds Worker 90s D1 cache TTL
    expect(TELEMETRY_FRESH_WINDOW_MS).toBeGreaterThan(90_000);
    const t0 = 1_797_000_000_000;
    expect(resolveTelemetryFreshWindow(false, t0, 0)).toEqual({
      useFresh: false,
      nextFreshUntilMs: 0,
    });
    const postTx = resolveTelemetryFreshWindow(true, t0, 0);
    expect(postTx.useFresh).toBe(true);
    expect(postTx.nextFreshUntilMs).toBe(t0 + TELEMETRY_FRESH_WINDOW_MS);
    // 30s and 60s background polls inside window MUST stay fresh so stale D1 cache cannot roll UI back
    expect(resolveTelemetryFreshWindow(false, t0 + 30_000, postTx.nextFreshUntilMs).useFresh).toBe(
      true,
    );
    expect(resolveTelemetryFreshWindow(false, t0 + 90_000, postTx.nextFreshUntilMs).useFresh).toBe(
      true,
    );
    // Past window cleanly returns to Worker D1 cache
    expect(
      resolveTelemetryFreshWindow(false, t0 + TELEMETRY_FRESH_WINDOW_MS, postTx.nextFreshUntilMs)
        .useFresh,
    ).toBe(false);

    // 2. /pulse Genesis gate handles pre-Genesis, awaiting-finalize, failed-refund, unclaimed-Genesis, and settled states
    const preGate = resolvePulseGenesisGate({
      deployed: true,
      genesisFinalized: false,
      genesisFailed: false,
      phase: "pre",
      joined: false,
      claimed: false,
      refunded: false,
      estimatedAllocationWei: 0n,
      ethDepositedWei: 0n,
    });
    expect(preGate.kind).toBe("pre_launch");
    expect(preGate.minerActionsLocked).toBe(true);
    expect(preGate.ctaLabel).toBe("GO TO GENESIS");
    expect(
      resolveMinerTabBannerCta({
        canEnterMiner: true,
        busy: false,
        connecting: false,
        genesisFinalized: false,
      }),
    ).toEqual({ label: "OPENS POST-GENESIS", disabled: true, action: "goto_trader" });

    const awaitFinGate = resolvePulseGenesisGate({
      deployed: true,
      genesisFinalized: false,
      genesisFailed: false,
      phase: "awaiting_finalize",
      joined: true,
      claimed: false,
      refunded: false,
      estimatedAllocationWei: 3_000n * 10n ** 18n,
      ethDepositedWei: 10n ** 17n,
    });
    expect(awaitFinGate.kind).toBe("pre_launch");
    expect(awaitFinGate.minerActionsLocked).toBe(true);
    expect(awaitFinGate.ctaLabel).toBe("FINALIZE ON HOME");

    const failedRefundGate = resolvePulseGenesisGate({
      deployed: true,
      genesisFinalized: false,
      genesisFailed: true,
      phase: "failed",
      joined: true,
      claimed: false,
      refunded: false,
      estimatedAllocationWei: 0n,
      ethDepositedWei: 10n ** 17n,
    });
    expect(failedRefundGate.kind).toBe("genesis_failed");
    expect(failedRefundGate.minerActionsLocked).toBe(true);
    expect(failedRefundGate.ctaLabel).toBe("CLAIM REFUND");

    const claimGate = resolvePulseGenesisGate({
      deployed: true,
      genesisFinalized: true,
      genesisFailed: false,
      phase: "finalized",
      joined: true,
      claimed: false,
      refunded: false,
      estimatedAllocationWei: 3_225_810_000_000_000_000_000n,
      ethDepositedWei: 10n ** 17n,
    });
    expect(claimGate.kind).toBe("claim_genesis");
    expect(claimGate.minerActionsLocked).toBe(false);
    expect(claimGate.ctaLabel).toContain("CLAIM");
    expect(claimGate.ctaLabel).toContain("0% FEE");

    const claimedGate = resolvePulseGenesisGate({
      deployed: true,
      genesisFinalized: true,
      genesisFailed: false,
      phase: "finalized",
      joined: true,
      claimed: true,
      refunded: false,
      estimatedAllocationWei: 3_225_810_000_000_000_000_000n,
      ethDepositedWei: 10n ** 17n,
    });
    expect(claimedGate.kind).toBe("none");
    expect(claimedGate.minerActionsLocked).toBe(false);

    // 3. Low-ETH Genesis guard blocks broke connected wallet BEFORE SecretBackupModal
    expect(isEthBalanceInsufficient(false, 10n ** 16n, 0n)).toBe(false);
    expect(isEthBalanceInsufficient(true, 10n ** 16n, 5n * 10n ** 15n)).toBe(true);
    expect(isEthBalanceInsufficient(true, 10n ** 16n, 10n ** 16n)).toBe(false);
    expect(isEthBalanceInsufficient(true, 5n * 10n ** 16n, 10n ** 16n)).toBe(true);

    // 4. Shared UTC midnight clock rolls cleanly from 23:59:59 -> 00:00:00 -> 00:00:01
    const dayStartMs = 20_805 * 86_400 * 1000;
    expect(computeUtcDayClock(dayStartMs - 1000)).toEqual({ utcDay: 20_804, secondsLeft: 1 });
    expect(computeUtcDayClock(dayStartMs)).toEqual({ utcDay: 20_805, secondsLeft: 86_400 });
    expect(computeUtcDayClock(dayStartMs + 1000)).toEqual({ utcDay: 20_805, secondsLeft: 86_399 });

    // 5. Same-day pending top-up exposes pendingNextDayWei for Miner HUD and clears next UTC day
    const day3TopUp = computeEffectiveMinerStats({
      isMiner: true,
      balanceWei: 2_422_780_000_000_000_000_000n,
      rawStreak: 1,
      lastPulseEpoch: 20_805,
      currentEpoch: 20_806,
      pulsedToday: false,
      todayWeightWei: 0n,
      pendingBalanceEpoch: 20_806,
      pendingBalanceDeltaWei: 191n * 10n ** 18n,
    });
    expect(day3TopUp.pendingNextDayWei).toBe(191n * 10n ** 18n);
    expect(day3TopUp.hashPowerWei).toBe(2_231_780_000_000_000_000_000n);
    const day4Settled = computeEffectiveMinerStats({
      isMiner: true,
      balanceWei: 2_422_780_000_000_000_000_000n,
      rawStreak: 2,
      lastPulseEpoch: 20_806,
      currentEpoch: 20_807,
      pulsedToday: false,
      todayWeightWei: 0n,
      pendingBalanceEpoch: 20_806,
      pendingBalanceDeltaWei: 191n * 10n ** 18n,
    });
    expect(day4Settled.pendingNextDayWei).toBe(0n);

    // 6. Self-ref localStorage cleanup clears own ?ref= while preserving valid third-party referrals
    const dave = "0x1Fa400000000000000000000000000000000CCaE" as const;
    const alice = "0x179400000000000000000000000000000000E98A" as const;
    expect(shouldClearStoredReferrer(null, dave, null)).toBe(false);
    expect(shouldClearStoredReferrer(dave, dave, null)).toBe(true);
    expect(shouldClearStoredReferrer(dave, dave.toLowerCase() as `0x${string}`, null)).toBe(true);
    expect(shouldClearStoredReferrer(alice, dave, null)).toBe(false);
    expect(shouldClearStoredReferrer(alice, dave, alice)).toBe(true);
  });

  test("Wrong-chain switchProviderToChain: syncs eth_chainId without events, never double-prompts on 4001 reject, only adds chain on 4902, and rejects silent non-switches", async () => {
    const baseChain = {
      id: 8453,
      name: "Base",
      nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    };

    expect(parseChainId("0x2105")).toBe(8453);
    expect(parseChainId("8453")).toBe(8453);
    expect(parseChainId(8453)).toBe(8453);
    expect(parseChainId("0x0")).toBeNull();
    expect(parseChainId("bad")).toBeNull();
    expect(extractRpcErrorCode({ code: 4001 })).toBe(4001);
    expect(extractRpcErrorCode({ code: "4902" })).toBe(4902);
    expect(extractRpcErrorCode({ cause: { code: 4902 } })).toBe(4902);
    expect(extractRpcErrorCode({ data: { originalError: { code: 4902 } } })).toBe(4902);
    // MetaMask Mobile wraps 4902 inside a generic -32603 envelope
    expect(
      extractRpcErrorCode({
        code: -32603,
        message: "Internal JSON-RPC error.",
        data: { originalError: { code: 4902 } },
      }),
    ).toBe(4902);
    expect(extractRpcErrorCode(null)).toBeNull();

    // 1. Successful switch re-probes eth_chainId immediately (works even when wallet emits no chainChanged)
    const calls1: string[] = [];
    const okRes = await switchProviderToChain(
      {
        request: async ({ method }: { method: string }) => {
          calls1.push(method);
          if (method === "eth_chainId") return "0x2105";
          return null;
        },
      } as never,
      baseChain,
    );
    expect(okRes).toEqual({ ok: true, chainId: 8453, error: null });
    expect(calls1).toEqual(["wallet_switchEthereumChain", "eth_chainId"]);

    // 2. User rejection (4001) MUST NOT fall back to wallet_addEthereumChain
    const calls2: string[] = [];
    const rejectRes = await switchProviderToChain(
      {
        request: async ({ method }: { method: string }) => {
          calls2.push(method);
          throw Object.assign(new Error("User rejected"), { code: 4001 });
        },
      } as never,
      baseChain,
    );
    expect(rejectRes).toEqual({ ok: false, chainId: null, error: "Network switch cancelled." });
    expect(calls2).toEqual(["wallet_switchEthereumChain"]);

    // 3. Unrecognized chain (4902, including nested MetaMask Mobile shape) falls back to wallet_addEthereumChain
    const calls3: string[] = [];
    const addRes = await switchProviderToChain(
      {
        request: async ({ method }: { method: string }) => {
          calls3.push(method);
          if (method === "wallet_switchEthereumChain") {
            throw { data: { originalError: { code: 4902 } } };
          }
          if (method === "eth_chainId") return "0x2105";
          return null;
        },
      } as never,
      baseChain,
    );
    expect(addRes).toEqual({ ok: true, chainId: 8453, error: null });
    expect(calls3).toEqual([
      "wallet_switchEthereumChain",
      "wallet_addEthereumChain",
      "eth_chainId",
    ]);

    // 4. Rejecting the fallback add-chain prompt returns clean error without throwing
    const addRejectRes = await switchProviderToChain(
      {
        request: async ({ method }: { method: string }) => {
          if (method === "wallet_switchEthereumChain") throw { code: 4902 };
          throw { code: 4001 };
        },
      } as never,
      baseChain,
    );
    expect(addRejectRes).toEqual({ ok: false, chainId: null, error: "Network switch cancelled." });

    // 5. Non-4902 RPC error (-32002) never triggers wallet_addEthereumChain
    const calls5: string[] = [];
    const busyRes = await switchProviderToChain(
      {
        request: async ({ method }: { method: string }) => {
          calls5.push(method);
          throw Object.assign(new Error("Request already pending"), { code: -32002 });
        },
      } as never,
      baseChain,
    );
    expect(busyRes).toEqual({ ok: false, chainId: null, error: "Request already pending" });
    expect(calls5).toEqual(["wallet_switchEthereumChain"]);

    // 6. Wallet silently resolves without switching (eth_chainId stays 0x1) -> returns ok: false + actual chainId
    const staleRes = await switchProviderToChain(
      {
        request: async ({ method }: { method: string }) => {
          if (method === "eth_chainId") return "0x1";
          return null;
        },
      } as never,
      baseChain,
    );
    expect(staleRes).toEqual({
      ok: false,
      chainId: 1,
      error: "Switch wallet to Base to continue.",
    });

    // 7. MetaMask Mobile -32603 wrapping 4902 + add-without-auto-switch -> adds chain AND issues follow-up switch
    const calls7: string[] = [];
    let added7 = false;
    let switched7 = false;
    const mmMobileRes = await switchProviderToChain(
      {
        request: async ({ method }: { method: string }) => {
          calls7.push(method);
          if (method === "wallet_switchEthereumChain") {
            if (!added7) {
              throw {
                code: -32603,
                message:
                  'Unrecognized chain ID "0x14a34". Try adding the chain using wallet_addEthereumChain first.',
                data: { originalError: { code: 4902 } },
              };
            }
            switched7 = true;
            return null;
          }
          if (method === "wallet_addEthereumChain") {
            added7 = true;
            return null;
          }
          if (method === "eth_chainId") return switched7 ? "0x2105" : "0x1";
          return null;
        },
      } as never,
      baseChain,
    );
    expect(mmMobileRes).toEqual({ ok: true, chainId: 8453, error: null });
    expect(calls7).toEqual([
      "wallet_switchEthereumChain",
      "wallet_addEthereumChain",
      "eth_chainId",
      "wallet_switchEthereumChain",
      "eth_chainId",
    ]);

    // 8. MetaMask Mobile bare -32603 (with or without unrecognized-chain message) still triggers add-chain
    const calls8: string[] = [];
    const mmMsgOnlyRes = await switchProviderToChain(
      {
        request: async ({ method }: { method: string }) => {
          calls8.push(method);
          if (method === "wallet_switchEthereumChain") {
            throw { code: -32603, message: "Internal JSON-RPC error." };
          }
          if (method === "eth_chainId") return "0x2105";
          return null;
        },
      } as never,
      baseChain,
    );
    expect(mmMsgOnlyRes).toEqual({ ok: true, chainId: 8453, error: null });
    expect(calls8).toEqual([
      "wallet_switchEthereumChain",
      "wallet_addEthereumChain",
      "eth_chainId",
    ]);

    // 9. Plain JSON-RPC error object (non-Error instance) preserves its real message instead of generic fallback
    const plainErrRes = await switchProviderToChain(
      {
        request: async () => {
          throw { code: -32002, message: "Wallet has a pending network request." };
        },
      } as never,
      baseChain,
    );
    expect(plainErrRes).toEqual({
      ok: false,
      chainId: null,
      error: "Wallet has a pending network request.",
    });

    // 10. MetaMask Mobile stale CAIP-25 `Invalid merged permissions for subject` auto-heals via
    //     wallet_revokePermissions -> eth_requestAccounts -> wallet_switchEthereumChain (never false wallet_addEthereumChain)
    const calls10: string[] = [];
    let revoked10 = false;
    const mergedRes = await switchProviderToChain(
      {
        request: async ({ method }: { method: string }) => {
          calls10.push(method);
          if (method === "wallet_switchEthereumChain") {
            if (!revoked10) {
              throw {
                code: -32603,
                message:
                  'Invalid merged permissions for subject "https://example.ngrok-free.dev":\nendowment:caip25 error: unsupported scope eip155:31337',
              };
            }
            return null;
          }
          if (method === "wallet_revokePermissions") {
            revoked10 = true;
            return null;
          }
          if (method === "eth_requestAccounts") {
            return ["0x56f3379Aa050520Aa2Dce9F05ed864416859bdfb"];
          }
          if (method === "eth_chainId") return "0x2105";
          return null;
        },
      } as never,
      baseChain,
    );
    expect(mergedRes).toEqual({
      ok: true,
      chainId: 8453,
      account: "0x56f3379Aa050520Aa2Dce9F05ed864416859bdfb",
      error: null,
    });
    expect(calls10).toEqual([
      "wallet_switchEthereumChain",
      "wallet_revokePermissions",
      "eth_requestAccounts",
      "wallet_switchEthereumChain",
      "eth_chainId",
    ]);

    // 11. If wallet_revokePermissions fails on Invalid merged permissions, return actionable Connected Sites guidance
    const mergedFallbackRes = await switchProviderToChain(
      {
        request: async ({ method }: { method: string }) => {
          if (method === "wallet_switchEthereumChain") {
            throw {
              code: -32603,
              message:
                'Invalid merged permissions for subject "https://example.ngrok-free.dev":\nendowment:caip25 error',
            };
          }
          throw { code: -32601, message: "Method not supported" };
        },
      } as never,
      baseChain,
    );
    expect(mergedFallbackRes.ok).toBe(false);
    expect(mergedFallbackRes.error).toContain("Connected Sites");

    // 12. formatUserError unwraps multi-line headers ending with ":" instead of chopping at the colon
    expect(
      formatUserError(
        new Error(
          'Permission validation failed for origin "https://pulse256.xyz":\nScope eip155:31337 unsupported',
        ),
      ),
    ).toBe("Scope eip155:31337 unsupported");
  });

  test("Multi-wallet onboarding: EIP-6963 discovery, Thirdweb embedded URL/RPC normalization, WalletConnect, and send-ETH gas reserve", () => {
    const mockProvider = (flags: Partial<WalletProvider> = {}): WalletProvider =>
      ({
        request: async () => [],
        ...flags,
      }) as unknown as WalletProvider;

    // 0 browser wallets -> still opens unified TUI picker (Passkey/Google/Apple/Email + WalletConnect)
    const empty = buildBrowserWalletList([], null);
    expect(empty).toEqual([]);
    expect(resolveConnectAction(empty)).toBe("open_picker");

    // Legacy window.ethereum only -> single named fallback -> opens picker
    const rabbyLegacy = mockProvider({ isRabby: true, isMetaMask: true });
    expect(detectInjectedWalletName(rabbyLegacy)).toBe("Rabby Wallet");
    expect(detectInjectedWalletName(mockProvider({ isMetaMask: true }))).toBe("MetaMask");
    expect(detectInjectedWalletName(mockProvider({ isPhantom: true }))).toBe("Phantom");
    expect(detectInjectedWalletName(mockProvider())).toBe("Browser Wallet");
    const legacyList = buildBrowserWalletList([], rabbyLegacy);
    expect(legacyList.map((w) => ({ id: w.id, name: w.name }))).toEqual([
      { id: INJECTED_CONNECTOR_ID, name: "Rabby Wallet" },
    ]);
    expect(resolveConnectAction(legacyList)).toBe("open_picker");

    // EIP-6963 announcements normalize, deduplicate by rdns, ignore malformed entries, and suppress duplicate window.ethereum
    const pRabby = mockProvider({ isRabby: true });
    const pMeta = mockProvider({ isMetaMask: true });
    const w1 = normalizeEip6963Announcement({
      info: { uuid: "u1", name: "Rabby Wallet", rdns: "IO.Rabby" },
      provider: pRabby,
    });
    const w1Dup = normalizeEip6963Announcement({
      info: { uuid: "u2", name: "Rabby Wallet", rdns: "io.rabby" },
      provider: pRabby,
    });
    const w2 = normalizeEip6963Announcement({
      info: { uuid: "u3", name: "MetaMask" },
      provider: pMeta,
    });
    expect(normalizeEip6963Announcement({ info: { name: "Broken" } })).toBeNull();
    expect(w1?.id).toBe("io.rabby");
    expect(w2?.id).toBe("eip6963:metamask");
    if (!w1 || !w1Dup || !w2) throw new Error("Expected normalized EIP-6963 wallets");

    let discovered = mergeDiscoveredWallet([], w1);
    discovered = mergeDiscoveredWallet(discovered, w1Dup);
    discovered = mergeDiscoveredWallet(discovered, w2);
    const eipList = buildBrowserWalletList(discovered, rabbyLegacy);
    expect(eipList.map((w) => ({ id: w.id, name: w.name }))).toEqual([
      { id: "io.rabby", name: "Rabby Wallet" },
      { id: "eip6963:metamask", name: "MetaMask" },
    ]);
    expect(resolveConnectAction(eipList)).toBe("open_picker");

    // Silent reconnect MUST stay null when disconnected / fresh (savedConnectorId === null), never zombie-reconnecting availableWallets[0]
    expect(resolveSilentReconnectCandidate(null, eipList)).toBeNull();
    expect(resolveSilentReconnectCandidate("", eipList)).toBeNull();
    expect(resolveSilentReconnectCandidate(EMBEDDED_CONNECTOR_ID, eipList)).toEqual({
      kind: "embedded",
      id: EMBEDDED_CONNECTOR_ID,
    });
    expect(resolveSilentReconnectCandidate(WALLETCONNECT_CONNECTOR_ID, [])).toEqual({
      kind: "walletconnect",
      id: WALLETCONNECT_CONNECTOR_ID,
    });
    expect(
      parseWalletConnectSessionAccount(
        [
          "eip155:1:0x1111111111111111111111111111111111111111",
          "eip155:8453:0x2222222222222222222222222222222222222222",
        ],
        8453,
      ),
    ).toEqual({
      address: "0x2222222222222222222222222222222222222222",
      chainId: 8453,
    });
    expect(
      parseWalletConnectSessionAccount(
        ["eip155:1:0x1111111111111111111111111111111111111111"],
        8453,
      ),
    ).toEqual({
      address: "0x1111111111111111111111111111111111111111",
      chainId: 1,
    });
    expect(parseWalletConnectSessionAccount(["solana:5eykt:abc", "bad"], 8453)).toBeNull();

    // Same-address accountsChanged re-emit (e.g. WalletConnect chain switch) MUST NOT wipe minerStatus or strand SYNCING...
    expect(
      shouldResetAccountOnChange(
        "0x1111111111111111111111111111111111111111",
        "0x1111111111111111111111111111111111111111",
      ),
    ).toBe(false);
    expect(
      shouldResetAccountOnChange(
        "0xAbCdEf0000000000000000000000000000000001",
        "0xabcdef0000000000000000000000000000000001",
      ),
    ).toBe(false);
    expect(
      shouldResetAccountOnChange(
        "0x1111111111111111111111111111111111111111",
        "0x2222222222222222222222222222222222222222",
      ),
    ).toBe(true);
    expect(shouldResetAccountOnChange(null, "0x1111111111111111111111111111111111111111")).toBe(
      true,
    );

    // Multi-chain WC v2 sessions with Base (8453) approved ignore stray chainChanged=1 events from mobile UI
    expect(
      resolveWalletConnectNextChainId({
        reportedChainId: 1,
        targetChainId: 8453,
        approvedAccounts: [
          "eip155:1:0x1111111111111111111111111111111111111111",
          "eip155:8453:0x1111111111111111111111111111111111111111",
        ],
      }),
    ).toBe(8453);
    // When Base is NOT approved yet, non-target chainId surfaces SWITCH BASE accurately
    expect(
      resolveWalletConnectNextChainId({
        reportedChainId: 1,
        targetChainId: 8453,
        approvedAccounts: ["eip155:1:0x1111111111111111111111111111111111111111"],
      }),
    ).toBe(1);
    expect(
      resolveWalletConnectNextChainId({
        reportedChainId: null,
        targetChainId: 8453,
        approvedAccounts: [],
      }),
    ).toBeNull();
    expect(resolveSilentReconnectCandidate("io.rabby", eipList)).toEqual({
      kind: "browser",
      id: "io.rabby",
      provider: pRabby,
    });
    // Saved EIP-6963 wallet not yet announced returns null cleanly (waits for announcement)
    expect(resolveSilentReconnectCandidate("io.unknown", eipList)).toBeNull();

    // Thirdweb OAuth popup URL, dark export-key enclave URL, and EIP-1193 hex quantity normalization
    expect(buildThirdwebOAuthPopupUrl("google", "abc123")).toBe(
      "https://embedded-wallet.thirdweb.com/api/2024-05-05/login/google?clientId=abc123",
    );
    expect(buildThirdwebExportUrl("abc123")).toBe(
      "https://embedded-wallet.thirdweb.com/sdk/2022-08-12/embedded-wallet/export-private-key?clientId=abc123&theme=dark",
    );
    expect(parseRpcQuantityBigInt("0x5af3107a4000")).toBe(100_000_000_000_000n);
    expect(parseRpcQuantityBigInt("0x0")).toBe(0n);
    expect(parseRpcQuantityBigInt(21_000)).toBe(21_000n);
    expect(parseRpcQuantityBigInt(42n)).toBe(42n);
    expect(parseRpcQuantityBigInt("invalid")).toBeUndefined();
    expect(parseRpcQuantityBigInt(undefined)).toBeUndefined();

    // MAX native ETH send leaves Base L2 gas reserve cleanly without underflow
    expect(computeMaxSendableEthWei(100_000_000_000_000n)).toBe(0n);
    expect(computeMaxSendableEthWei(1_000_000_000_000_000n)).toBe(850_000_000_000_000n);

    // Switch-to-Miner quick ETH presets enforce both minimum Miner hold floor and wallet ETH ceiling
    expect(isSwitchBuyPresetAvailable(0n, 1_000n, 10_000n)).toBe(false);
    expect(isSwitchBuyPresetAvailable(500n, 1_000n, 10_000n)).toBe(false); // below min required ETH
    expect(isSwitchBuyPresetAvailable(1_000n, 1_000n, 10_000n)).toBe(true);
    expect(isSwitchBuyPresetAvailable(10_000n, 1_000n, 10_000n)).toBe(true);
    expect(isSwitchBuyPresetAvailable(10_001n, 1_000n, 10_000n)).toBe(false); // above wallet ETH
    expect(isSwitchBuyPresetAvailable(5_000n, 1_000n, null)).toBe(true); // unloaded balance not falsely blocked

    // Unloaded balance (null) MUST NOT falsely flag funded wallets as LOW ETH while getBalance() is in flight
    expect(isEthBalanceInsufficient(true, 10n ** 16n, null)).toBe(false);
    expect(isEthBalanceInsufficient(true, 10n ** 16n, 0n)).toBe(true);
    expect(isEthBalanceInsufficient(true, 10n ** 16n, 5n * 10n ** 15n)).toBe(true);
    expect(isEthBalanceInsufficient(true, 10n ** 16n, 10n ** 16n)).toBe(false);
  });

  test("Audit v4 regressions: account loading guard prevents Trader/Miner flash and matchesVaultHash rejects wrong/zero/malformed secrets", () => {
    const addr = "0x1111111111111111111111111111111111111111";
    // Disconnected, settled, or already-populated status -> NOT loading
    expect(isAccountStatusLoading(null, true, null)).toBe(false);
    expect(isAccountStatusLoading(addr, false, null)).toBe(false);
    expect(isAccountStatusLoading(addr, true, { address: addr, onChain: null })).toBe(false);
    // Connected while initial minerStatus is in flight -> loading
    expect(isAccountStatusLoading(addr, true, null)).toBe(true);

    // Miner-tab banner CTA never renders BUY PULSE FIRST while account status is still loading
    expect(
      resolveMinerTabBannerCta({
        canEnterMiner: false,
        busy: false,
        connecting: false,
        genesisFinalized: true,
        loadingAccount: true,
      }),
    ).toEqual({ label: "SYNCING...", disabled: true, action: "goto_trader" });
    expect(
      resolveMinerTabBannerCta({
        canEnterMiner: false,
        busy: false,
        connecting: false,
        genesisFinalized: true,
        loadingAccount: false,
      }),
    ).toEqual({ label: "BUY PULSE FIRST", disabled: false, action: "goto_trader" });

    // Local vaultHash verification for exit & 2-step Quantum Rescue
    const s1 = generateSecret256();
    const s2 = generateSecret256();
    expect(matchesVaultHash(s1.secretHex, s1.vaultHash)).toBe(true);
    expect(matchesVaultHash(s1.secretHex, s1.vaultHash.toUpperCase())).toBe(true);
    expect(matchesVaultHash(s1.secretHex, `  ${s1.vaultHash}  `)).toBe(true);
    expect(matchesVaultHash(s2.secretHex, s1.vaultHash)).toBe(false);
    expect(matchesVaultHash(s1.secretHex, ZERO_VAULT_HASH)).toBe(false);
    expect(matchesVaultHash(s1.secretHex, "0x1234")).toBe(false);
    expect(matchesVaultHash(s1.secretHex, null)).toBe(false);
    expect(matchesVaultHash(s1.secretHex, undefined)).toBe(false);

    // Shared positive wei parser + DirectMinerTransfer / BuyPulsePanel balance guard edge cases
    expect(parsePositiveWeiInput("")).toBe(0n);
    expect(parsePositiveWeiInput("   ")).toBe(0n);
    expect(parsePositiveWeiInput("0")).toBe(0n);
    expect(parsePositiveWeiInput("-5")).toBe(0n);
    expect(parsePositiveWeiInput("abc")).toBe(0n);
    expect(parsePositiveWeiInput(" 500.25 ")).toBe(500_250_000_000_000_000_000n);
    const sendWei = parsePositiveWeiInput("500");
    expect(isEthBalanceInsufficient(true, sendWei, 0n)).toBe(true);
    expect(isEthBalanceInsufficient(true, sendWei, 499n * 10n ** 18n)).toBe(true);
    expect(isEthBalanceInsufficient(true, sendWei, 500n * 10n ** 18n)).toBe(false);
    expect(isEthBalanceInsufficient(true, sendWei, null)).toBe(false);
    expect(isEthBalanceInsufficient(false, sendWei, 0n)).toBe(false);
  });

  test("Mobile UX regressions: formatCompactNumber, formatUserError sanitization, and Buy+Switch ETH buffer", () => {
    // 1. Shared number normalizer (e.g. 1234.0334 -> 1.23K with exact hover value)
    const sample = formatCompactNumber(1234.0334, { unit: "PULSE" });
    expect(sample.short).toBe("1.23K PULSE");
    expect(sample.exact).toBe("1,234.0334 PULSE");
    expect(sample.abbreviated).toBe(true);

    const exact100k = formatCompactNumber(100_000n * 10n ** 18n, { unit: "PULSE" });
    expect(exact100k.short).toBe("100K PULSE");
    expect(exact100k.exact).toBe("100,000 PULSE");
    expect(exact100k.abbreviated).toBe(true);

    const millions = formatCompactNumber(21_000_000, { unit: "PULSE" });
    expect(millions.short).toBe("21M PULSE");
    expect(millions.exact).toBe("21,000,000 PULSE");

    const tiny = formatCompactNumber(10n ** 12n, { unit: "ETH" });
    expect(tiny.short).toBe("<0.0001 ETH");
    expect(tiny.exact).toBe("0.000001 ETH");
    expect(tiny.abbreviated).toBe(true);

    const zero = formatCompactNumber(0n, { unit: "PULSE" });
    expect(zero.short).toBe("0 PULSE");
    expect(zero.abbreviated).toBe(false);

    // 2. User-facing error sanitizer never leaks viem Contract Call / Docs / Version dumps
    //    and never falsely blames slippage on unrelated exactInputSingle RPC errors
    const rawViemRpcFail = new Error(
      'The contract function "exactInputSingle" reverted with the following reason: Internal JSON-RPC error.\nContract Call:\naddress: 0x2626664c2603336E57B271c5C0b26F421741e481\nDocs: https://viem.sh/docs/contract/writeContract\nVersion: viem@2.58.8',
    );
    const sanitizedRpc = formatUserError(rawViemRpcFail, "Swap failed.");
    expect(sanitizedRpc).toBe(
      "Network RPC error — check connection or wallet network settings and retry.",
    );
    expect(sanitizedRpc).not.toContain("slippage");
    expect(sanitizedRpc).not.toContain("Contract Call");
    expect(sanitizedRpc).not.toContain("viem@");

    // Genuine Uniswap V3 slippage / deadline reverts map to slippage guidance
    expect(
      formatUserError(
        new Error(
          'The contract function "exactInputSingle" reverted with the following reason:\nToo little received',
        ),
      ),
    ).toBe("Price moved past slippage limit — raise slippage or retry.");
    expect(formatUserError(new Error("execution reverted: Transaction too old"))).toBe(
      "Price moved past slippage limit — raise slippage or retry.",
    );

    // Multi-line viem revert strips the header and never outputs a truncated "reverted with the following reason:"
    const multiLineGenesis = {
      shortMessage:
        'The contract function "joinGenesis" reverted with the following reason:\nGenesisNotOpen()',
      message:
        'The contract function "joinGenesis" reverted with the following reason:\nGenesisNotOpen()\nContract Call:\naddress: 0x1234',
    };
    expect(formatUserError(multiLineGenesis)).toBe("Genesis window is closed or not open yet.");

    const unknownMultiLine = {
      shortMessage:
        'The contract function "joinGenesis" reverted with the following reason:\nCustom pool paused',
    };
    expect(formatUserError(unknownMultiLine)).toBe("Custom pool paused");

    // Raw 4-byte custom error selectors from PulseToken & ProtocolFeeConverter decode cleanly
    const genesisNotOpenHex = encodeErrorResult({
      abi: PULSE_TOKEN_ABI,
      errorName: "GenesisNotOpen",
    });
    expect(
      formatUserError({
        shortMessage: `The contract function "joinGenesis" reverted with the following signature:\n${genesisNotOpenHex}`,
        data: genesisNotOpenHex,
      }),
    ).toBe("Genesis window is closed or not open yet.");

    const alreadyJoinedHex = encodeErrorResult({
      abi: PULSE_TOKEN_ABI,
      errorName: "AlreadyJoinedGenesis",
    });
    expect(formatUserError({ data: alreadyJoinedHex })).toBe("This wallet already joined Genesis.");

    const rescueDelayHex = encodeErrorResult({
      abi: PULSE_TOKEN_ABI,
      errorName: "RescueDelayNotMet",
    });
    expect(formatUserError({ data: rescueDelayHex })).toBe(
      "Wait at least 2 blocks after Step 1 commit.",
    );

    const cooldownHex = encodeErrorResult({
      abi: FEE_CONVERTER_ABI,
      errorName: "CooldownActive",
      args: [1800000000n],
    });
    expect(formatUserError({ data: cooldownHex })).toBe(
      "Cooldown active — wait before flushing again.",
    );

    expect(formatUserError({ code: 4001, message: "User rejected" })).toBe(
      "Transaction cancelled.",
    );
    expect(formatUserError(new Error("insufficient funds for gas * price + value"))).toBe(
      "Insufficient ETH for amount + gas.",
    );
    expect(formatUserError(new Error("execution reverted: AlreadyPulsedToday()"))).toBe(
      "Already pulsed for this UTC day.",
    );

    expect(formatUserError({ code: -32002, message: "Requested resource not available." })).toBe(
      "Wallet RPC offline or pending prompt — update network RPC URL or reopen wallet.",
    );

    // 3. Buy + Switch-to-Miner reverse quote ETH buffer
    expect(computeMaxEthInputWithBuffer(0n, 500)).toBe(0n);
    expect(computeMaxEthInputWithBuffer(10n ** 16n, 500)).toBe(10_500_000_000_000_001n);

    // 4. Error toasts stay 8s for mobile reading (vs 4.5s for ok/info)
    expect(DEFAULT_ERROR_TOAST_MS).toBe(8_000);
    expect(DEFAULT_TOAST_MS).toBe(4_500);

    // 5. SecretBackupModal 1-word quiz index stays in [0..15] even when high bit >= 0x80000000
    for (const prefix of ["0x00000000", "0x7fffffff", "0x80000000", "0xffffffff", "0xf1234567"]) {
      const idx = selectQuizIndex(`${prefix}${"ab".repeat(28)}`);
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(idx).toBeLessThanOrEqual(15);
    }
  });

  test("executeContractWrite pre-simulates, adds gas buffer, and diagnoses wallet RPC errors", async () => {
    const account = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" as const;
    const token = "0x809DAc986FC47b36C6EcBda6d573b9872F5Bcdc6" as const;
    const fakeHash = `0x${"ab".repeat(32)}` as const;

    // 1. Contract revert during simulateContract aborts BEFORE calling walletClient.writeContract
    let walletCalled = false;
    await expect(
      executeContractWrite(
        {
          simulateContract: async () => {
            throw new Error(
              'The contract function "joinGenesis" reverted with the following reason:\nGenesisNotOpen()',
            );
          },
          estimateContractGas: async () => 100_000n,
        },
        {
          writeContract: async () => {
            walletCalled = true;
            return fakeHash;
          },
          request: async () => "0x1",
        },
        {
          address: token,
          abi: PULSE_TOKEN_ABI,
          functionName: "joinGenesis",
          args: [`0x${"11".repeat(32)}`, "0x0000000000000000000000000000000000000000"],
          value: 10n ** 16n,
          account,
        },
      ),
    ).rejects.toThrow(/GenesisNotOpen/);
    expect(walletCalled).toBe(false);

    // 2. Successful simulation passes +25% + 15,000 gas headroom to walletClient.writeContract
    let receivedGas: bigint | undefined;
    const okHash = await executeContractWrite(
      {
        simulateContract: async () => ({ result: undefined }),
        estimateContractGas: async () => 100_000n,
      },
      {
        writeContract: async (args: Record<string, unknown>) => {
          receivedGas = args.gas as bigint | undefined;
          return fakeHash;
        },
        request: async () => "0x1",
      },
      {
        address: token,
        abi: PULSE_TOKEN_ABI,
        functionName: "claimGenesis",
        account,
      },
    );
    expect(okHash).toBe(fakeHash);
    expect(receivedGas).toBe(140_000n);

    // 3. Simulation passes, wallet throws -32603 or -32002, wallet eth_getCode fails -> RPC unreachable
    await expect(
      executeContractWrite(
        {
          simulateContract: async () => ({ result: undefined }),
          estimateContractGas: async () => 100_000n,
        },
        {
          writeContract: async () => {
            throw { code: -32002, message: "Requested resource not available." };
          },
          request: async () => {
            throw new Error("Failed to fetch");
          },
        },
        {
          address: token,
          abi: PULSE_TOKEN_ABI,
          functionName: "claimGenesis",
          account,
        },
      ),
    ).rejects.toThrow(/Wallet RPC unreachable/i);

    // 3b. Simulation passes, wallet throws -32002, wallet eth_getCode returns "0x" -> older testnet
    await expect(
      executeContractWrite(
        {
          simulateContract: async () => ({ result: undefined }),
          estimateContractGas: async () => 100_000n,
        },
        {
          writeContract: async () => {
            throw { code: -32002, message: "Requested resource not available." };
          },
          request: async () => "0x",
        },
        {
          address: token,
          abi: PULSE_TOKEN_ABI,
          functionName: "claimGenesis",
          account,
        },
      ),
    ).rejects.toThrow(/older testnet/i);

    // 3c. Simulation passes, wallet throws -32002, wallet eth_getCode has bytecode -> pending prompt
    await expect(
      executeContractWrite(
        {
          simulateContract: async () => ({ result: undefined }),
          estimateContractGas: async () => 100_000n,
        },
        {
          writeContract: async () => {
            throw { code: -32002, message: "Requested resource not available." };
          },
          request: async () => "0x60806040",
        },
        {
          address: token,
          abi: PULSE_TOKEN_ABI,
          functionName: "claimGenesis",
          account,
        },
      ),
    ).rejects.toThrow(/pending prompt/i);

    // 4. Simulation passes, wallet throws -32603, wallet eth_getCode has bytecode -> stale nonce/RPC mismatch
    await expect(
      executeContractWrite(
        {
          simulateContract: async () => ({ result: undefined }),
          estimateContractGas: async () => 100_000n,
        },
        {
          writeContract: async () => {
            throw { code: -32603, message: "Internal JSON-RPC error." };
          },
          request: async () => "0x60806040",
        },
        {
          address: token,
          abi: PULSE_TOKEN_ABI,
          functionName: "claimGenesis",
          account,
        },
      ),
    ).rejects.toThrow(/Wallet rejected tx/i);

    // 4b. Direct checkWalletRpcHealth coverage (ok, wrong_deployment, unreachable, -32601 unsupported)
    expect(await checkWalletRpcHealth({ request: async () => "0x6080" }, token)).toBe("ok");
    expect(await checkWalletRpcHealth({ request: async () => "0x" }, token)).toBe(
      "wrong_deployment",
    );
    expect(
      await checkWalletRpcHealth(
        {
          request: async () => {
            throw new Error("network down");
          },
        },
        token,
      ),
    ).toBe("unreachable");
    expect(
      await checkWalletRpcHealth(
        {
          request: async () => {
            throw { code: -32601, message: "Method not supported" };
          },
        },
        token,
      ),
    ).toBe("ok");

    // 4c. Transient timeout/error recovers on retry instead of false-flagging unreachable
    let probeCalls = 0;
    expect(
      await checkWalletRpcHealth(
        {
          request: async () => {
            probeCalls++;
            if (probeCalls === 1) throw new Error("Failed to fetch");
            return "0x6080";
          },
        },
        token,
        500,
        1,
      ),
    ).toBe("ok");
    expect(probeCalls).toBe(2);

    // 5. User rejection (4001) passes straight through as Transaction cancelled
    try {
      await executeContractWrite(
        {
          simulateContract: async () => ({ result: undefined }),
          estimateContractGas: async () => 100_000n,
        },
        {
          writeContract: async () => {
            throw { code: 4001, message: "User rejected request" };
          },
          request: async () => "0x1",
        },
        {
          address: token,
          abi: PULSE_TOKEN_ABI,
          functionName: "claimGenesis",
          account,
        },
      );
      expect.unreachable("should have thrown 4001");
    } catch (err) {
      expect(formatUserError(err)).toBe("Transaction cancelled.");
    }
  });

  test("Toast deduplication prevents identical stacked notifications", () => {
    clearAllToasts();
    pushToast("error", "Wallet RPC timed out — tap [UPDATE RPC] or [COPY RPC] in the top bar.");
    pushToast("error", "Wallet RPC timed out — tap [UPDATE RPC] or [COPY RPC] in the top bar.");
    expect(getActiveToasts().length).toBe(1);

    // Different tone or message stays distinct (up to 2 visible)
    pushToast("info", "RPC URL copied — paste into wallet Network settings.");
    expect(getActiveToasts().length).toBe(2);

    // Repeating an existing message still keeps count at 2 without evicting the other toast
    pushToast("error", "Wallet RPC timed out — tap [UPDATE RPC] or [COPY RPC] in the top bar.");
    expect(getActiveToasts().length).toBe(2);
    clearAllToasts();
  });

  test("parseSecretInput extracts clean phrase from pasted .txt backup without confusing public vault hash", () => {
    const generated = generateSecret256();
    // 1. Plain 16-word phrase copied from modal works directly
    expect(parseSecretInput(generated.phrase)).toBe(generated.secretHex);

    // 2. Full downloaded .txt backup block works even though public vaultHash appears in the file
    const txtBackup = [
      "PULSE256 ($PULSE) — SECRET RECOVERY PHRASE",
      `16-TOKEN RECOVERY PHRASE: ${generated.phrase}`,
      `Wallet: 0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC`,
      `Public Vault Hash (on-chain lock only — do NOT paste to exit): ${generated.vaultHash}`,
    ].join("\n");
    expect(parseSecretInput(txtBackup)).toBe(generated.secretHex);

    // 3. Legacy backup block with VAULT HASH H(S) above 16-TOKEN PHRASE still extracts the secret, never H(S)
    const legacyBackup = [
      "PULSE256 KECCAK-256 SECRET S",
      `VAULT HASH H(S): ${generated.vaultHash}`,
      `SECRET HEX: ${generated.secretHex}`,
      `16-TOKEN PHRASE: ${generated.phrase}`,
    ].join("\n");
    expect(parseSecretInput(legacyBackup)).toBe(generated.secretHex);

    // 4. Pasting ONLY the public vault hash still fails matchesVaultHash locally
    expect(matchesVaultHash(parseSecretInput(generated.vaultHash), generated.vaultHash)).toBe(
      false,
    );
  });

  test("trySendBatchedCalls handles EIP-5792 confirmation, reverted receipt, 4001 cancel, and EOA fallback", async () => {
    const from = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" as const;
    const to = "0x809DAc986FC47b36C6EcBda6d573b9872F5Bcdc6" as const;
    const calls = [{ to, data: "0x12345678" as const }];

    // 1. Confirmed via wallet_getCallsStatus (EIP-5792 v1)
    const ok = await trySendBatchedCalls(
      {
        request: async (args: { method: string }) => {
          if (args.method === "wallet_sendCalls") return "0xbundle1";
          if (args.method === "wallet_getCallsStatus") {
            return { status: "CONFIRMED", receipts: [{ status: "0x1" }] };
          }
          return null;
        },
      },
      { from, chainId: 8453, calls, pollIntervalMs: 0 },
    );
    expect(ok).toBe(true);

    // 2. Reverted receipt inside batch (EIP-5792 v2 status 200 with 0x0 receipt) throws
    await expect(
      trySendBatchedCalls(
        {
          request: async (args: { method: string }) => {
            if (args.method === "wallet_sendCalls") return { id: "0xbundle2" };
            return { status: 200, receipts: [{ status: "0x0" }] };
          },
        },
        { from, chainId: 8453, calls, pollIntervalMs: 0 },
      ),
    ).rejects.toThrow(/reverted/i);

    // 3. User rejection (4001) rethrows immediately instead of falling back to sequential txs
    await expect(
      trySendBatchedCalls(
        {
          request: async () => {
            throw { code: 4001, message: "User rejected" };
          },
        },
        { from, chainId: 8453, calls, pollIntervalMs: 0 },
      ),
    ).rejects.toMatchObject({ code: 4001 });

    // 4. Unsupported wallet (-32601) returns false cleanly for EOA sequential fallback
    const fallback = await trySendBatchedCalls(
      {
        request: async () => {
          throw { code: -32601, message: "Method not supported" };
        },
      },
      { from, chainId: 8453, calls, pollIntervalMs: 0 },
    );
    expect(fallback).toBe(false);
  });

  test("formatEpochDate formats raw UTC epochs cleanly and estimateTodayMinerRewardWei mirrors PulseToken math", () => {
    // 20804 = 2026-12-17T00:00:00Z (1797465600 / 86400)
    const dec17 = Math.floor(Date.UTC(2026, 11, 17) / 86_400_000);
    expect(formatEpochDate(dec17, "full")).toBe("UTC DEC 17, 2026");
    expect(formatEpochDate(dec17, "date")).toBe("DEC 17, 2026");
    expect(formatEpochDate(dec17, "short")).toBe("DEC 17");
    expect(formatEpochDate(0, "full")).toBe("UTC —");

    // Not pulsed today -> 0 estimate
    expect(
      estimateTodayMinerRewardWei({
        pulsedToday: false,
        todayWeightWei: 1_000n * 10n ** 18n,
        todayTotalWeightWei: 10_000n * 10n ** 18n,
        todayActiveCount: 10,
        remainingReserveWei: 20_800_000n * 10n ** 18n,
        minMinerHoldWei: 100n * 10n ** 18n,
        todayFeePoolWei: 500n * 10n ** 18n,
      }).totalWei,
    ).toBe(0n);

    // Pulsed today with 10% of total weight among 10 active miners:
    // emitAmt = 20_800_000 * 1899 / 1_000_000 = 39_499.2 PULSE
    // perHumanCap = 100 * 50 / 10_000 = 0.5 PULSE -> bonusTotal = 5 PULSE (< 5% pool 1974.96)
    // hashPool = 39_494.2 PULSE -> 10% share = 3_949.42 PULSE; emission = 0.5 + 3_949.42 = 3_949.92 PULSE
    // fee = 10% of 500 = 50 PULSE -> total = 3_999.92 PULSE
    const est = estimateTodayMinerRewardWei({
      pulsedToday: true,
      todayWeightWei: 1_000n * 10n ** 18n,
      todayTotalWeightWei: 10_000n * 10n ** 18n,
      todayActiveCount: 10,
      remainingReserveWei: 20_800_000n * 10n ** 18n,
      minMinerHoldWei: 100n * 10n ** 18n,
      todayFeePoolWei: 500n * 10n ** 18n,
    });
    expect(est.emissionWei).toBe(3_949_920_000_000_000_000_000n);
    expect(est.feeWei).toBe(50_000_000_000_000_000_000n);
    expect(est.totalWei).toBe(3_999_920_000_000_000_000_000n);
  });

  test("off-chain GENESIS_TARGET_TS keeps pre-deploy countdown synced and never flips to failed/open before contract deploy", () => {
    expect(parseGenesisTargetTs("1800000000")).toBe(1_800_000_000);
    expect(parseGenesisTargetTs("  1800432000 ")).toBe(1_800_432_000);
    expect(parseGenesisTargetTs("")).toBeNull();
    expect(parseGenesisTargetTs("abc")).toBeNull();
    expect(parseGenesisTargetTs("12345")).toBeNull();

    const nowSec = 1_799_000_000;
    const explicit = buildPreLaunchFallbackTelemetry(nowSec, 1_800_000_000);
    expect(explicit.genesis.start).toBe(1_800_000_000);
    expect(explicit.genesis.end).toBe(1_800_000_000 + 7 * 86400);

    const rolling = buildPreLaunchFallbackTelemetry(nowSec, null);
    expect(rolling.genesis.start).toBe(nowSec + 48 * 3600);

    // Even if nowSec passes the off-chain target before contract deployment, deployed=false clamps safely to "pre"
    const pastTarget = computeGenesisUiState({
      deployed: false,
      start: 1_800_000_000,
      end: 1_800_000_000 + 7 * 86400,
      finalized: false,
      failed: false,
      nowSec: 1_800_000_000 + 10 * 86400,
    });
    expect(pastTarget.phase).toBe("pre");
    expect(pastTarget.countdownSec).toBe(0);
    expect(pastTarget.refundEscapeOpen).toBe(false);
  });
});
