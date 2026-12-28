import { useCallback, useState } from "react";
import { CompactNumber } from "../components/CompactNumber";
import { TerminalCharts } from "../components/TerminalCharts";
import { pushToast } from "../components/Toast";
import { TuiButton } from "../components/TuiAction";
import { ArrowRightIcon } from "../components/TuiIcons";
import { TuiSkeleton } from "../components/TuiSkeleton";
import { UtcDayCountdown } from "../components/UtcDayCountdown";
import { asciiMeter } from "../lib/asciiChart";
import { APP_CONFIG, executeContractWrite, FEE_CONVERTER_ABI } from "../lib/contracts";
import { formatCompactNumber, formatEpochDate, formatUserError } from "../lib/format";
import { useProtocol } from "../lib/wallet";

export function TelemetryPage() {
  const {
    address,
    connecting,
    connect,
    ensureTargetChain,
    loadingData,
    publicClient,
    walletClient,
    telemetry,
    history,
    refresh,
    waitForTx,
  } = useProtocol();
  const [flushing, setFlushing] = useState(false);

  const handleUtcRollover = useCallback(() => {
    void refresh({ fresh: true });
  }, [refresh]);

  const surgeRatio = Math.min(100, Math.max(0, ((telemetry.yield.liveExitTaxPct - 8) / 12) * 100));

  const handleFlushConverter = async () => {
    if (!address) {
      void connect();
      return;
    }
    if (!walletClient || flushing) return;
    setFlushing(true);
    try {
      if (!(await ensureTargetChain())) return;
      const hash = await executeContractWrite(publicClient, walletClient, {
        address: APP_CONFIG.feeConverterAddress,
        abi: FEE_CONVERTER_ABI,
        functionName: "flushProtocolFeeToEth",
        account: address,
      });
      await waitForTx(hash);
      pushToast("success", "Fee converter flushed to ETH.");
    } catch (err) {
      pushToast("error", formatUserError(err, "Flush reverted."));
    } finally {
      setFlushing(false);
    }
  };

  return (
    <div className="space-y-8 sm:space-y-10">
      {/* ptop Top Status Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line-strong)] pb-4 text-[11px]">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="font-extrabold tracking-[0.14em] text-[var(--accent)]">
            {"ptop // PULSE256 ECONOMY"}
          </h1>
          {telemetry.inflation.isNetDeflationary ? (
            <span className="border border-[var(--accent)] bg-[var(--accent-dim)] px-2 py-0.5 text-[10px] font-extrabold tracking-widest text-[var(--accent)]">
              NET DEFLATIONARY
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[var(--fg-muted)] tabular-nums">
          <span>{formatEpochDate(telemetry.network.currentEpoch)}</span>
          <span aria-hidden="true">·</span>
          <span>
            DECAY <UtcDayCountdown onRollover={handleUtcRollover} />
          </span>
          <span aria-hidden="true">·</span>
          <span>{telemetry.source.toUpperCase()}</span>
        </div>
      </div>

      {/* 2x2 ptop System Monitor Panels */}
      <div className="grid gap-4 lg:grid-cols-2">
        {/* 01 // SUPPLY & SCARCITY */}
        <section className="tui-panel space-y-4 p-3 sm:p-5">
          <div className="flex items-center justify-between border-b border-[var(--line)] pb-2 text-[11px]">
            <h2 className="font-extrabold tracking-wider text-[var(--accent)]">{"01 // SUPPLY"}</h2>
            <span className="text-[var(--fg-muted)] tabular-nums">
              {telemetry.supply.percentMined.toFixed(2)}% OF 21M
            </span>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1">
              <div className="text-[10px] text-[var(--fg-muted)]">CIRCULATING</div>
              <div className="text-sm font-extrabold text-[var(--fg)] tabular-nums sm:text-base">
                {loadingData ? (
                  <TuiSkeleton className="h-5 w-24" />
                ) : (
                  <CompactNumber
                    value={BigInt(telemetry.supply.circulating || "0")}
                    unit="PULSE"
                    align="left"
                  />
                )}
              </div>
            </div>
            <div className="space-y-1">
              <div className="text-[10px] text-[var(--fg-muted)]">PERMANENTLY BURNED</div>
              <div className="text-sm font-extrabold text-[var(--accent)] tabular-nums sm:text-base">
                {loadingData ? (
                  <TuiSkeleton className="h-5 w-24" />
                ) : (
                  <CompactNumber
                    value={BigInt(telemetry.supply.permanentlyBurned || "0")}
                    unit="PULSE"
                    align="right"
                  />
                )}
              </div>
            </div>
            <div className="space-y-1">
              <div className="text-[10px] text-[var(--fg-muted)]">EFFECTIVE CAP</div>
              <div className="text-sm font-extrabold text-[var(--fg)] tabular-nums sm:text-base">
                {loadingData ? (
                  <TuiSkeleton className="h-5 w-24" />
                ) : (
                  <CompactNumber
                    value={BigInt(telemetry.supply.effectiveCap || "0")}
                    unit="PULSE"
                    align="left"
                  />
                )}
              </div>
            </div>
            <div className="space-y-1">
              <div className="text-[10px] text-[var(--fg-muted)]">MINER HOLD RATIO</div>
              <div className="text-sm font-extrabold text-[var(--accent)] tabular-nums sm:text-base">
                {loadingData ? (
                  <TuiSkeleton className="h-5 w-16" />
                ) : (
                  `${telemetry.supply.minerHoldRatioPct.toFixed(2)}%`
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-[var(--line)] pt-2.5 text-[10px]">
            <span className="text-[var(--fg-muted)]">MINER LOCK</span>
            <span className="text-[var(--accent)]">
              {asciiMeter(telemetry.supply.minerHoldRatioPct, 18)}
            </span>
          </div>
        </section>

        {/* 02 // INFLATION & DEFLATION */}
        <section className="tui-panel space-y-4 p-3 sm:p-5">
          <div className="flex items-center justify-between border-b border-[var(--line)] pb-2 text-[11px]">
            <h2 className="font-extrabold tracking-wider text-[var(--accent)]">
              {"02 // EMISSION & BURN"}
            </h2>
            <span className="text-[var(--fg-muted)] tabular-nums">
              S2F {telemetry.inflation.stockToFlow.toFixed(2)}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1">
              <div className="text-[10px] text-[var(--fg-muted)]">24H EMISSION</div>
              <div className="text-sm font-extrabold text-[var(--fg)] tabular-nums sm:text-base">
                {loadingData ? (
                  <TuiSkeleton className="h-5 w-24" />
                ) : (
                  <CompactNumber
                    value={BigInt(telemetry.inflation.dailyGrossEmission || "0")}
                    unit="PULSE"
                    align="left"
                  />
                )}
              </div>
            </div>
            <div className="space-y-1">
              <div className="text-[10px] text-[var(--fg-muted)]">24H BURNED</div>
              <div className="text-sm font-extrabold text-[var(--accent)] tabular-nums sm:text-base">
                {loadingData ? (
                  <TuiSkeleton className="h-5 w-24" />
                ) : (
                  <CompactNumber
                    value={BigInt(telemetry.inflation.dailyBurned || "0")}
                    unit="PULSE"
                    align="right"
                  />
                )}
              </div>
            </div>
            <div className="space-y-1">
              <div className="text-[10px] text-[var(--fg-muted)]">NET ANNUAL INFLATION</div>
              <div
                className={`text-sm font-extrabold tabular-nums sm:text-base ${
                  telemetry.inflation.isNetDeflationary
                    ? "text-[var(--accent)]"
                    : "text-[var(--fg)]"
                }`}
              >
                {loadingData ? (
                  <TuiSkeleton className="h-5 w-16" />
                ) : (
                  <>
                    {telemetry.inflation.netAnnualizedInflationPct > 0 ? "+" : ""}
                    {telemetry.inflation.netAnnualizedInflationPct.toFixed(2)}%
                  </>
                )}
              </div>
            </div>
            <div className="space-y-1">
              <div className="text-[10px] text-[var(--fg-muted)]">STOCK-TO-FLOW</div>
              <div className="text-sm font-extrabold text-[var(--fg)] tabular-nums sm:text-base">
                {loadingData ? (
                  <TuiSkeleton className="h-5 w-14" />
                ) : (
                  telemetry.inflation.stockToFlow.toFixed(2)
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-[var(--line)] pt-2.5 text-[10px] text-[var(--fg-muted)]">
            <span>DECAY CURVE</span>
            <span>0.1899% / DAY · 365D HALF-LIFE</span>
          </div>
        </section>

        {/* 03 // REAL YIELD & EXIT TAX SURGE */}
        <section className="tui-panel space-y-4 p-3 sm:p-5">
          <div className="flex items-center justify-between border-b border-[var(--line)] pb-2 text-[11px]">
            <h2 className="font-extrabold tracking-wider text-[var(--accent)]">
              {"03 // YIELD & EXIT TAX"}
            </h2>
            <span className="font-bold text-[var(--accent)] tabular-nums">
              EXIT {telemetry.yield.liveExitTaxPct.toFixed(2)}%
            </span>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1">
              <div className="text-[10px] text-[var(--fg-muted)]">EMISSION APY</div>
              <div className="text-sm font-extrabold text-[var(--fg)] tabular-nums sm:text-base">
                {loadingData ? (
                  <TuiSkeleton className="h-5 w-16" />
                ) : (
                  `${telemetry.yield.emissionApyPct.toFixed(2)}%`
                )}
              </div>
            </div>
            <div className="space-y-1">
              <div className="text-[10px] text-[var(--fg-muted)]">REAL FEE APY (40%)</div>
              <div className="text-sm font-extrabold text-[var(--accent)] tabular-nums sm:text-base">
                {loadingData ? (
                  <TuiSkeleton className="h-5 w-16" />
                ) : (
                  `${telemetry.yield.realFeeApyPct.toFixed(2)}%`
                )}
              </div>
            </div>
            <div className="col-span-2 space-y-1">
              <div className="text-[10px] text-[var(--fg-muted)]">NEXT-EPOCH FEE DRIP</div>
              <div className="text-sm font-extrabold text-[var(--fg)] tabular-nums sm:text-base">
                {loadingData ? (
                  <TuiSkeleton className="h-5 w-28" />
                ) : (
                  <CompactNumber
                    value={BigInt(telemetry.yield.pendingNextEpochFeePool || "0")}
                    unit="PULSE"
                    align="left"
                  />
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-[var(--line)] pt-2.5 text-[10px]">
            <span className="inline-flex items-center gap-1 text-[var(--fg-muted)]">
              <span>SURGE 8%</span>
              <ArrowRightIcon />
              <span>20%</span>
            </span>
            <span className="text-[var(--accent)]">{asciiMeter(Math.max(6, surgeRatio), 18)}</span>
          </div>
        </section>

        {/* 04 // HUMAN NETWORK HEALTH */}
        <section className="tui-panel space-y-4 p-3 sm:p-5">
          <div className="flex items-center justify-between border-b border-[var(--line)] pb-2 text-[11px]">
            <h2 className="font-extrabold tracking-wider text-[var(--accent)]">
              {"04 // HUMAN NODES"}
            </h2>
            <span className="text-[var(--fg-muted)] tabular-nums">
              {telemetry.network.averageStreakMultiplier.toFixed(2)}x AVG
            </span>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1">
              <div className="text-[10px] text-[var(--fg-muted)]">ACTIVE (24H)</div>
              <div className="text-sm font-extrabold text-[var(--accent)] tabular-nums sm:text-base">
                {loadingData ? (
                  <TuiSkeleton className="h-5 w-14" />
                ) : (
                  telemetry.network.activeNodes24h.toLocaleString("en-US")
                )}
              </div>
            </div>
            <div className="space-y-1">
              <div className="text-[10px] text-[var(--fg-muted)]">DORMANT</div>
              <div className="text-sm font-extrabold text-[var(--fg)] tabular-nums sm:text-base">
                {loadingData ? (
                  <TuiSkeleton className="h-5 w-14" />
                ) : (
                  telemetry.network.dormantMiners.toLocaleString("en-US")
                )}
              </div>
            </div>
            <div className="space-y-1">
              <div className="text-[10px] text-[var(--fg-muted)]">AVG STREAK</div>
              <div className="text-sm font-extrabold text-[var(--fg)] tabular-nums sm:text-base">
                {loadingData ? (
                  <TuiSkeleton className="h-5 w-20" />
                ) : (
                  `${telemetry.network.averageStreakDays.toFixed(1)}D`
                )}
              </div>
            </div>
            <div className="space-y-1">
              <div className="text-[10px] text-[var(--fg-muted)]">24H NET INFLOW</div>
              <div className="text-sm font-extrabold text-[var(--fg)] tabular-nums sm:text-base">
                {loadingData ? (
                  <TuiSkeleton className="h-5 w-24" />
                ) : (
                  <CompactNumber
                    value={BigInt(telemetry.network.netMinerInflow24h || "0")}
                    unit="PULSE"
                    align="right"
                  />
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-[var(--line)] pt-2.5 text-[10px] text-[var(--fg-muted)]">
            <span>MIN MINER HOLD</span>
            <span className="tabular-nums">
              <CompactNumber
                value={BigInt(telemetry.network.minMinerHold || "0")}
                unit="PULSE"
                align="right"
              />
            </span>
          </div>
        </section>
      </div>

      {/* Protocol Fee Converter (TWAP ETH Pipeline) */}
      <section className="tui-panel flex flex-col justify-between gap-4 p-3 text-xs sm:flex-row sm:items-center sm:px-5 sm:py-4">
        <div className="grid grid-cols-3 gap-3 text-center sm:flex sm:flex-wrap sm:gap-8 sm:text-left">
          <div>
            <div className="text-[10px] text-[var(--fg-muted)]">BUFFER</div>
            <strong className="text-[var(--fg)] tabular-nums">
              <CompactNumber
                value={BigInt(telemetry.converter.pulseBalance || "0")}
                unit="PULSE"
                align="left"
              />
            </strong>
          </div>
          <div>
            <div className="text-[10px] text-[var(--fg-muted)]">CONVERTED</div>
            <strong className="text-[var(--fg)] tabular-nums">
              <CompactNumber
                value={BigInt(telemetry.converter.totalPulseConverted || "0")}
                unit="PULSE"
              />
            </strong>
          </div>
          <div>
            <div className="text-[10px] text-[var(--fg-muted)]">ETH ROUTED</div>
            <strong className="text-[var(--accent)] tabular-nums">
              <CompactNumber
                value={BigInt(telemetry.converter.totalEthSent || "0")}
                unit="ETH"
                align="right"
              />
            </strong>
          </div>
        </div>

        <TuiButton
          variant="secondary"
          disabled={!telemetry.converter.readyToFlush || flushing || connecting}
          onClick={() => void handleFlushConverter()}
          className="-ml-2 self-start px-2 text-xs sm:-mr-2 sm:ml-0 sm:self-auto"
        >
          {flushing ? (
            "FLUSHING..."
          ) : telemetry.converter.readyToFlush ? (
            <>
              <span>
                FLUSH{" "}
                {
                  formatCompactNumber(BigInt(telemetry.converter.nextFlushChunk || "0"), {
                    unit: "PULSE",
                  }).short
                }
              </span>
              <ArrowRightIcon bold />
              <span>ETH</span>
            </>
          ) : (
            "TWAP STANDBY"
          )}
        </TuiButton>
      </section>

      {/* ptop Braille Curves */}
      <TerminalCharts telemetry={telemetry} history={history} />
    </div>
  );
}
