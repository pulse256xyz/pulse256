import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { EpochHistoryPoint, TelemetryData } from "../lib/api";
import {
  asciiLinePlot,
  asciiMeter,
  buildCumulativeEmissionCurve,
  cumulativeSchedule,
} from "../lib/asciiChart";
import { formatCompactNumber, formatEpochDate, MAX_SUPPLY } from "../lib/format";
import { ArrowRightIcon } from "./TuiIcons";

interface TerminalChartsProps {
  telemetry: TelemetryData;
  history: EpochHistoryPoint[];
}

function weiNum(value: string): number {
  return Number(BigInt(value || "0")) / 1e18;
}

function compactAxis(n: number, suffix = ""): string {
  const { short } = formatCompactNumber(n);
  return `${short}${suffix}`;
}

/**
 * Measures the exact character-column capacity of a <pre> slot using ResizeObserver + an inline
 * 10-char Braille probe so curves always fill 100% of their box with zero empty right margin.
 */
function useAutoCols(fallbackCols: number) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const probeRef = useRef<HTMLSpanElement | null>(null);
  const [cols, setCols] = useState(fallbackCols);

  useEffect(() => {
    const wrap = wrapRef.current;
    const probe = probeRef.current;
    if (!wrap || !probe) return;

    const measure = () => {
      const boxW = wrap.clientWidth;
      const sampleW = probe.getBoundingClientRect().width;
      if (boxW <= 0 || sampleW <= 0) return;
      const charW = sampleW / 10;
      const fitted = Math.max(16, Math.floor(boxW / charW));
      setCols(fitted);
    };

    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(wrap);
    if ("fonts" in document) {
      void document.fonts.ready.then(measure);
    }
    return () => ro.disconnect();
  }, []);

  return { wrapRef, probeRef, cols };
}

interface BraillePlotBoxProps {
  values: readonly number[];
  xLabels: readonly string[];
  formatY: (val: number) => string;
  rows: number;
  ariaLabel: string;
  fallbackCols: number;
}

function BraillePlotBox({
  values,
  xLabels,
  formatY,
  rows,
  ariaLabel,
  fallbackCols,
}: BraillePlotBoxProps) {
  const { wrapRef, probeRef, cols } = useAutoCols(fallbackCols);
  const preRef = useRef<HTMLPreElement | null>(null);
  const [activeCol, setActiveCol] = useState<number | null>(null);

  const lines = useMemo(
    () =>
      asciiLinePlot(values, cols, rows)
        .split("\n")
        .map((text, n) => ({ id: `row-${rows}-${n}`, text })),
    [values, cols, rows],
  );

  useEffect(() => {
    if (activeCol === null) return;
    const onOutside = (e: PointerEvent) => {
      if (wrapRef.current?.contains(e.target as Node)) return;
      setActiveCol(null);
    };
    window.addEventListener("pointerdown", onOutside);
    return () => window.removeEventListener("pointerdown", onOutside);
  }, [activeCol, wrapRef]);

  const updateFromClientX = (clientX: number) => {
    const el = preRef.current;
    if (!el || cols <= 0) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.min(0.9999, Math.max(0, (clientX - rect.left) / rect.width));
    setActiveCol(Math.floor(ratio * cols));
  };

  const activePoint = useMemo(() => {
    if (activeCol === null || values.length === 0 || cols <= 0) return null;
    const denom = Math.max(1, cols - 1);
    const ratio = Math.min(1, Math.max(0, activeCol / denom));
    const idx = Math.round(ratio * (values.length - 1));
    const xLabel = xLabels[idx] ?? `#${idx + 1}`;
    const yVal = values[idx] ?? 0;
    return {
      col: activeCol,
      pct: ratio * 100,
      xLabel,
      yLabel: formatY(yVal),
    };
  }, [activeCol, cols, formatY, values, xLabels]);

  const badgeTransform =
    activePoint === null
      ? "translateX(-50%)"
      : activePoint.pct < 24
        ? "translateX(0%)"
        : activePoint.pct > 76
          ? "translateX(-100%)"
          : "translateX(-50%)";

  const badgeLeft =
    activePoint === null
      ? "50%"
      : activePoint.pct < 24
        ? "0%"
        : activePoint.pct > 76
          ? "100%"
          : `${activePoint.pct.toFixed(1)}%`;

  return (
    <div
      ref={wrapRef}
      className="relative min-w-0 flex-1 select-none"
      onPointerMove={(e) => {
        if (e.pointerType === "mouse" || e.buttons > 0 || activeCol !== null) {
          updateFromClientX(e.clientX);
        }
      }}
      onPointerDown={(e) => {
        updateFromClientX(e.clientX);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === "mouse") setActiveCol(null);
      }}
    >
      <span
        ref={probeRef}
        aria-hidden="true"
        className="pointer-events-none invisible absolute left-0 top-0 whitespace-pre text-[11px] leading-[1.15] sm:text-xs"
      >
        {"⣿".repeat(10)}
      </span>

      {/* Floating X/Y readout badge on hover/tap */}
      {activePoint ? (
        <div
          role="status"
          style={{ left: badgeLeft, transform: badgeTransform }}
          className="pointer-events-none absolute -top-7 z-20 inline-flex items-center gap-1.5 border border-[var(--accent)] bg-[var(--surface-elevated)] px-2 py-0.5 text-[10px] font-bold whitespace-nowrap text-[var(--fg)] tabular-nums shadow-[0_6px_18px_rgba(0,0,0,0.85)]"
        >
          <span className="text-[var(--fg-muted)]">{activePoint.xLabel}</span>
          <span aria-hidden="true" className="text-[var(--line-strong)]">
            ·
          </span>
          <span className="text-[var(--accent)]">{activePoint.yLabel}</span>
        </div>
      ) : null}

      <pre
        ref={preRef}
        role="img"
        aria-label={ariaLabel}
        className="w-full cursor-crosshair overflow-hidden whitespace-pre text-[11px] leading-[1.15] text-[var(--accent)] touch-pan-y sm:text-xs"
      >
        {activeCol === null
          ? lines.map((l) => l.text).join("\n")
          : lines.map(({ id, text }) => {
              const clamped = Math.min(Math.max(0, activeCol), Math.max(0, text.length - 1));
              const before = text.slice(0, clamped);
              const hit = text.slice(clamped, clamped + 1);
              const after = text.slice(clamped + 1);
              return (
                <span key={id} className="block">
                  <span className="opacity-25 transition-opacity duration-100">{before}</span>
                  <span className="text-[var(--accent)] [text-shadow:0_0_8px_rgba(46,255,106,0.95)]">
                    {hit}
                  </span>
                  <span className="opacity-25 transition-opacity duration-100">{after}</span>
                </span>
              );
            })}
      </pre>
    </div>
  );
}

interface MetricChartCardProps {
  code: string;
  label: string;
  values: number[];
  xLabels: string[];
  formatY: (val: number) => string;
  liveValue: string;
  snapshotPct: number;
  snapshotNote: ReactNode;
  hasTrend: boolean;
  unitSuffix?: string;
  accent?: boolean;
}

function MetricChartCard({
  code,
  label,
  values,
  xLabels,
  formatY,
  liveValue,
  snapshotPct,
  snapshotNote,
  hasTrend,
  unitSuffix = "",
  accent = false,
}: MetricChartCardProps) {
  const min = values.length > 0 ? Math.min(...values) : 0;
  const max = values.length > 0 ? Math.max(...values) : 0;

  return (
    <section className="tui-panel min-w-0 p-3 sm:p-4">
      <div className="flex items-baseline justify-between gap-2 border-b border-[var(--line)] pb-2.5 text-[11px]">
        <h3 className="font-bold tracking-wider text-[var(--fg-muted)]">
          <span className="text-[var(--accent)]">{code}</span> {label}
        </h3>
        <span
          className={`shrink-0 font-extrabold tabular-nums ${
            accent ? "text-[var(--accent)]" : "text-[var(--fg)]"
          }`}
        >
          {liveValue}
        </span>
      </div>

      {hasTrend ? (
        <>
          <div className="mt-4 flex items-stretch gap-2">
            <div className="flex flex-col justify-between text-[9px] text-[var(--fg-muted)] tabular-nums">
              <span>{compactAxis(max, unitSuffix)}</span>
              <span>{compactAxis(min, unitSuffix)}</span>
            </div>
            <BraillePlotBox
              values={values}
              xLabels={xLabels}
              formatY={formatY}
              rows={5}
              ariaLabel={`${label} Braille trend chart`}
              fallbackCols={36}
            />
          </div>
          <div className="mt-2 flex items-center justify-between text-[10px] text-[var(--fg-muted)] tabular-nums">
            <span>{xLabels[0] ?? "START"}</span>
            <span className="inline-flex items-center gap-1">
              <span>{values.length}D</span>
              <ArrowRightIcon />
              <span>{xLabels[xLabels.length - 1] ?? "NOW"}</span>
            </span>
          </div>
        </>
      ) : (
        <div className="mt-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="tracking-wider text-[var(--accent)]">
              {asciiMeter(snapshotPct, 18)}
            </span>
            <span className="text-[10px] text-[var(--fg-muted)] tabular-nums">
              {snapshotPct.toFixed(1)}%
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 border-t border-dashed border-[var(--line)] pt-2 text-[10px] text-[var(--fg-muted)]">
            <span>{snapshotNote}</span>
            <span className="text-[var(--accent)]">◉ LIVE</span>
          </div>
        </div>
      )}
    </section>
  );
}

export function TerminalCharts({ telemetry, history }: TerminalChartsProps) {
  const hasTrend = history.length >= 2;
  const emissionCurve = useMemo(() => buildCumulativeEmissionCurve(160), []);
  const emissionDayLabels = useMemo(
    () =>
      emissionCurve.map((_, idx) => {
        const day = Math.round((idx / Math.max(1, emissionCurve.length - 1)) * 1825);
        return `DAY ${day}`;
      }),
    [emissionCurve],
  );
  const epochLabels = useMemo(
    () => history.map((p) => formatEpochDate(p.epoch, "date")),
    [history],
  );

  const dailyEmissionSeries = history.map((p) => weiNum(p.dailyEmission));
  const dailyBurnSeries = history.map((p) => weiNum(p.dailyBurned));
  const activeNodeSeries = history.map((p) => p.activeNodes);
  const feeApySeries = history.map((p) => {
    const miner = weiNum(p.minerSupply);
    return miner > 0 ? ((weiNum(p.feeReward) * 365) / miner) * 100 : 0;
  });
  const exitTaxSeries = history.map((p) => p.exitTaxBps / 100);
  const supplySeries = history.map((p) => weiNum(p.circulatingSupply));

  const totalMiners = telemetry.network.activeNodes24h + telemetry.network.dormantMiners;
  const activeRatioPct =
    totalMiners > 0 ? (telemetry.network.activeNodes24h / totalMiners) * 100 : 0;
  const exitSurgePct = Math.min(
    100,
    Math.max(0, ((telemetry.yield.liveExitTaxPct - 8) / 12) * 100),
  );
  const emissionVal = weiNum(telemetry.inflation.dailyGrossEmission);
  const burnVal = weiNum(telemetry.inflation.dailyBurned);
  const burnVsEmitPct = emissionVal > 0 ? Math.min(100, (burnVal / emissionVal) * 100) : 0;

  return (
    <section className="space-y-6" aria-label="ptop terminal network charts">
      <div className="flex flex-wrap items-center justify-between gap-2 border-y border-[var(--line)] py-3 text-[11px]">
        <h2 className="font-extrabold tracking-[0.14em] text-[var(--accent)]">
          {"ptop // NETWORK CURVES"}
        </h2>
        <span className="text-[var(--fg-muted)]">
          {hasTrend
            ? `${history.length} DAYS · LIVE CURVES`
            : `${formatEpochDate(telemetry.network.currentEpoch)} · LIVE SNAPSHOT`}
        </span>
      </div>

      {/* Hero Full-Width Edge-to-Edge Braille Curve: Cumulative Emission Schedule */}
      <section className="tui-panel-accent p-3 sm:p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--line)] pb-3 text-[11px]">
          <h3 className="flex flex-wrap items-center gap-x-1.5 font-extrabold tracking-wider text-[var(--accent)]">
            <span>{"00 // CUMULATIVE EMISSION CURVE ·"}</span>
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              <span>YEAR 0</span>
              <ArrowRightIcon bold />
              <span>5</span>
            </span>
          </h3>
          <span className="text-[var(--fg-muted)]">
            365D HALF-LIFE · CAP {(MAX_SUPPLY / 1_000_000).toFixed(0)}M
          </span>
        </div>

        <div className="mt-5 flex items-stretch gap-2.5">
          <div className="flex shrink-0 flex-col justify-between text-[9px] text-[var(--fg-muted)] tabular-nums sm:text-[10px]">
            <span>21.0M</span>
            <span>10.5M</span>
            <span>0.2M</span>
          </div>
          <BraillePlotBox
            values={emissionCurve}
            xLabels={emissionDayLabels}
            formatY={(v) =>
              `${formatCompactNumber(v, { unit: "PULSE" }).short} (${((v / MAX_SUPPLY) * 100).toFixed(1)}%)`
            }
            rows={7}
            ariaLabel="Cumulative 5-year emission curve Braille chart"
            fallbackCols={64}
          />
        </div>

        <div className="mt-3 grid grid-cols-4 border-t border-[var(--line)] pt-2.5 text-[10px] text-[var(--fg-muted)]">
          <span>DAY 0</span>
          <span className="text-center">Y1 · 50.5%</span>
          <span className="text-center">Y3 · 87.6%</span>
          <span className="text-right text-[var(--accent)]">Y5 · 96.9%</span>
        </div>
      </section>

      {/* 6 Live Protocol Telemetry Panels */}
      <div className="grid gap-4 sm:grid-cols-2">
        <MetricChartCard
          code="01"
          label="CIRCULATING"
          values={supplySeries}
          xLabels={epochLabels}
          formatY={(v) => formatCompactNumber(v, { unit: "PULSE" }).short}
          liveValue={`${telemetry.supply.percentMined.toFixed(2)}%`}
          snapshotPct={telemetry.supply.percentMined}
          snapshotNote="OF 21M HARD CAP MINED"
          hasTrend={hasTrend}
        />

        <MetricChartCard
          code="02"
          label="DAILY EMISSION"
          values={dailyEmissionSeries}
          xLabels={epochLabels}
          formatY={(v) => formatCompactNumber(v, { unit: "PULSE" }).short}
          liveValue={compactAxis(emissionVal, " P")}
          snapshotPct={Math.min(100, (emissionVal / 39_500) * 100)}
          snapshotNote="0.1899% / DAY DECAY RATE"
          hasTrend={hasTrend}
        />

        <MetricChartCard
          code="03"
          label="DAILY BURN"
          values={dailyBurnSeries}
          xLabels={epochLabels}
          formatY={(v) => formatCompactNumber(v, { unit: "PULSE" }).short}
          liveValue={compactAxis(burnVal, " P")}
          snapshotPct={burnVsEmitPct}
          snapshotNote="40% OF SWITCH FEES BURNED"
          hasTrend={hasTrend}
          accent
        />

        <MetricChartCard
          code="04"
          label="ACTIVE NODES"
          values={activeNodeSeries}
          xLabels={epochLabels}
          formatY={(v) => `${Math.round(v)} NODES`}
          liveValue={`${telemetry.network.activeNodes24h} ACTIVE`}
          snapshotPct={activeRatioPct}
          snapshotNote={`${telemetry.network.dormantMiners} DORMANT MINERS`}
          hasTrend={hasTrend}
          accent
        />

        <MetricChartCard
          code="05"
          label="REAL FEE APY"
          values={feeApySeries}
          xLabels={epochLabels}
          formatY={(v) => `${v.toFixed(2)}%`}
          liveValue={`${telemetry.yield.realFeeApyPct.toFixed(2)}%`}
          snapshotPct={Math.min(100, telemetry.yield.realFeeApyPct)}
          snapshotNote="40% SWITCH FEES TO MINERS"
          hasTrend={hasTrend}
          unitSuffix="%"
        />

        <MetricChartCard
          code="06"
          label="EXIT SURGE TAX"
          values={exitTaxSeries}
          xLabels={epochLabels}
          formatY={(v) => `${v.toFixed(2)}%`}
          liveValue={`${telemetry.yield.liveExitTaxPct.toFixed(2)}%`}
          snapshotPct={Math.max(8, exitSurgePct)}
          snapshotNote={
            <span className="inline-flex items-center gap-1">
              <span>8% BASE</span>
              <ArrowRightIcon />
              <span>20% PANIC CAP</span>
            </span>
          }
          hasTrend={hasTrend}
          unitSuffix="%"
        />
      </div>
    </section>
  );
}

export { cumulativeSchedule };
