import { useCallback, useEffect, useState } from "react";
import { APP_CONFIG } from "../lib/contracts";
import { formatGenesisFillPct, shortenAddress } from "../lib/format";
import { useProtocol } from "../lib/wallet";

export interface TerminalStep {
  readonly id: string;
  readonly tag?: string;
  readonly startMs: number;
  readonly kind: "log" | "bar";
  readonly text?: string;
  readonly barDurationMs?: number;
  readonly barDoneSuffix?: string;
  readonly accent?: boolean;
}

export type BannerTone = "dark" | "mid" | "bright" | "hi";

const BANNER_TONE_COLOR: Record<BannerTone, string> = {
  dark: "#197836",
  mid: "#28d65d",
  bright: "#6bff98",
  hi: "#d6ffe3",
};

type BannerSegment = readonly [BannerTone | null, string];

// #10 GreenEscape ASCII "PULSE" (45ch wide, 4-shade phosphor green — shared by header brand & boot banner)
const GREEN_ESCAPE_PULSE_ROWS: ReadonlyArray<ReadonlyArray<BannerSegment>> = [
  [
    ["dark", "┌"],
    ["mid", "──────"],
    ["bright", "┐"],
    [null, " "],
    ["dark", "┌"],
    ["mid", "─"],
    ["hi", "┐"],
    [null, "  "],
    ["dark", "┌"],
    ["mid", "─"],
    ["hi", "┐"],
    [null, " "],
    ["dark", "┌"],
    ["mid", "─"],
    ["hi", "┐"],
    [null, "      "],
    ["dark", "┌"],
    ["mid", "─────"],
    ["bright", "┐"],
    [null, "  "],
    ["dark", "┌"],
    ["mid", "──────"],
    ["bright", "┐"],
  ],
  [
    ["dark", "│"],
    [null, " "],
    ["mid", "┌"],
    ["dark", "──┌"],
    [null, " "],
    ["mid", "│"],
    [null, " "],
    ["dark", "│"],
    [null, " "],
    ["mid", "│"],
    [null, "  "],
    ["dark", "│"],
    [null, " "],
    ["mid", "│"],
    [null, " "],
    ["dark", "│"],
    [null, " "],
    ["mid", "│"],
    [null, "      "],
    ["dark", "│"],
    [null, " "],
    ["mid", "┌"],
    ["dark", "───"],
    ["mid", "┘"],
    [null, "  "],
    ["dark", "│"],
    [null, " "],
    ["mid", "┌"],
    ["dark", "────"],
    ["mid", "┘"],
  ],
  [
    ["dark", "│"],
    [null, " "],
    ["bright", "└"],
    ["mid", "──"],
    ["dark", "┘"],
    [null, " "],
    ["mid", "│"],
    [null, " "],
    ["dark", "│"],
    [null, " "],
    ["mid", "│"],
    [null, "  "],
    ["dark", "│"],
    [null, " "],
    ["mid", "│"],
    [null, " "],
    ["dark", "│"],
    [null, " "],
    ["mid", "│"],
    [null, "      "],
    ["dark", "│"],
    [null, " "],
    ["bright", "└"],
    ["mid", "────"],
    ["bright", "┐"],
    [null, " "],
    ["dark", "│"],
    [null, " "],
    ["bright", "└"],
    ["mid", "───"],
    ["bright", "┐"],
  ],
  [
    ["dark", "│"],
    [null, "  "],
    ["mid", "┌"],
    ["dark", "───"],
    ["mid", "┘"],
    [null, " "],
    ["dark", "│"],
    [null, " "],
    ["mid", "│"],
    [null, "  "],
    ["dark", "│"],
    [null, " "],
    ["mid", "│"],
    [null, " "],
    ["dark", "│"],
    [null, " "],
    ["mid", "│"],
    [null, "      "],
    ["dark", "└────┐"],
    [null, " "],
    ["mid", "│"],
    [null, " "],
    ["dark", "│"],
    [null, " "],
    ["mid", "┌"],
    ["dark", "───"],
    ["mid", "┘"],
  ],
  [
    ["dark", "│"],
    [null, "  "],
    ["mid", "│"],
    [null, "     "],
    ["dark", "│"],
    [null, " "],
    ["hi", "└"],
    ["mid", "──"],
    ["dark", "┘"],
    [null, " "],
    ["mid", "│"],
    [null, " "],
    ["dark", "│"],
    [null, " "],
    ["bright", "└"],
    ["mid", "────"],
    ["bright", "┐"],
    [null, " "],
    ["dark", "┌"],
    ["mid", "────"],
    ["dark", "┘"],
    [null, " "],
    ["mid", "│"],
    [null, " "],
    ["dark", "│"],
    [null, " "],
    ["bright", "└"],
    ["mid", "────"],
    ["bright", "┐"],
  ],
  [
    ["dark", "┴──"],
    ["hi", "┴"],
    ["mid", "─────"],
    ["dark", "┴──────"],
    ["hi", "┴"],
    ["mid", "─"],
    ["dark", "┴──────"],
    ["hi", "┴"],
    ["mid", "─"],
    ["dark", "└──────"],
    ["hi", "┴"],
    ["mid", "─"],
    ["dark", "┴──────"],
    ["hi", "┴"],
    ["mid", "─"],
  ],
];

// Suffix "     256" appended to PULSE in the 76ch TerminalBoot banner
const GREEN_ESCAPE_256_ROWS: ReadonlyArray<ReadonlyArray<BannerSegment>> = [
  [
    [null, "     "],
    ["dark", "┌"],
    ["mid", "──────"],
    ["hi", "┐"],
    [null, " "],
    ["dark", "┌"],
    ["mid", "──────"],
    ["hi", "┐"],
    [null, " "],
    ["dark", "┌"],
    ["mid", "──────"],
    ["bright", "┐"],
    [null, " "],
  ],
  [
    [null, "     "],
    ["dark", "└────┐ "],
    ["mid", "│"],
    [null, " "],
    ["dark", "│"],
    [null, " "],
    ["mid", "┌"],
    ["dark", "────"],
    ["mid", "┘"],
    [null, " "],
    ["dark", "│"],
    [null, " "],
    ["mid", "┌"],
    ["dark", "────"],
    ["mid", "┘"],
    [null, " "],
  ],
  [
    [null, "      "],
    ["dark", "┌"],
    ["mid", "────"],
    ["dark", "┘"],
    [null, " "],
    ["mid", "│"],
    [null, " "],
    ["dark", "│"],
    [null, " "],
    ["hi", "└"],
    ["mid", "───┐"],
    [null, "  "],
    ["dark", "│"],
    [null, " "],
    ["mid", "└────"],
    ["hi", "┐"],
    [null, " "],
  ],
  [
    [null, "      "],
    ["dark", "│"],
    [null, " "],
    ["mid", "┌"],
    ["dark", "────"],
    ["mid", "┘"],
    [null, " "],
    ["dark", "└────┐"],
    ["hi", "└┐"],
    [null, " "],
    ["dark", "│"],
    [null, " "],
    ["mid", "┌"],
    ["dark", "──┐"],
    [null, " "],
    ["mid", "│"],
    [null, " "],
  ],
  [
    [null, "     "],
    ["dark", "│"],
    [null, " "],
    ["hi", "└"],
    ["mid", "────"],
    ["hi", "┐"],
    [null, " "],
    ["dark", "┌"],
    ["mid", "────"],
    ["dark", "┘"],
    [null, " "],
    ["mid", "│"],
    [null, " "],
    ["dark", "│"],
    [null, " "],
    ["bright", "└"],
    ["mid", "──"],
    ["dark", "┘"],
    [null, " "],
    ["mid", "│"],
    [null, " "],
  ],
  [
    [null, "    "],
    ["dark", "┴──────"],
    ["hi", "┴"],
    ["mid", "─"],
    ["dark", "└──────"],
    ["hi", "┴"],
    ["mid", "─"],
    ["dark", "┴─────"],
    ["mid", "─"],
    ["hi", "┴"],
    ["mid", "─"],
  ],
];

function mapBannerRows(rows: ReadonlyArray<ReadonlyArray<BannerSegment>>) {
  return rows.map((row, r) => ({
    id: `r${r}`,
    segments: row.map(([tone, text], s) => ({ id: `r${r}s${s}`, tone, text })),
  }));
}

export const GREEN_ESCAPE_PULSE_LINES = mapBannerRows(GREEN_ESCAPE_PULSE_ROWS);

const GREEN_ESCAPE_LINES = mapBannerRows(
  GREEN_ESCAPE_PULSE_ROWS.map((row, r) => [...row, ...(GREEN_ESCAPE_256_ROWS[r] ?? [])]),
);

const BAR_WIDTH = 16;

export const BOOT_HOLD_MS = 3200;
export const BOOT_EXIT_MS = 460;

export const TERMINAL_STEPS: readonly TerminalStep[] = [
  {
    id: "sys-kernel",
    tag: "[SYSTEM]",
    kind: "log",
    text: "init pulse256-os v1.0 (keccak-256)",
    startMs: 120,
  },
  {
    id: "sys-guard",
    tag: "[SYSTEM]",
    kind: "log",
    text: "human-only guard · anti-ai mode on",
    startMs: 260,
  },
  {
    id: "chain-dial",
    tag: "[CHAIN]",
    kind: "log",
    text: `dial base rpc (chainId=${APP_CONFIG.chainId})`,
    startMs: 410,
  },
  {
    id: "chain-bar",
    kind: "bar",
    startMs: 450,
    barDurationMs: 360,
    barDoneSuffix: "19ms",
  },
  {
    id: "contract",
    tag: "[CONTRACT]",
    kind: "log",
    text: `bind ${shortenAddress(APP_CONFIG.pulseTokenAddress)} (0% premine)`,
    startMs: 860,
  },
  {
    id: "vault",
    tag: "[VAULT]",
    kind: "log",
    text: "keccak256(S) seal · 0 ecdsa exposure",
    startMs: 1020,
  },
  {
    id: "indexer",
    tag: "[INDEXER]",
    kind: "log",
    text: "sync genesis, users & miner epochs",
    startMs: 1180,
  },
  {
    id: "indexer-bar",
    kind: "bar",
    startMs: 1220,
    barDurationMs: 400,
    barDoneSuffix: "synced",
  },
  {
    id: "metrics",
    tag: "[METRICS]",
    kind: "log",
    startMs: 1680,
  },
  {
    id: "pow",
    tag: "[POW]",
    kind: "log",
    text: "calibrate ~2s browser keccak-256",
    startMs: 1840,
  },
  {
    id: "pow-bar",
    kind: "bar",
    startMs: 1880,
    barDurationMs: 280,
    barDoneSuffix: "ready",
  },
  {
    id: "ready",
    tag: "[READY]",
    kind: "log",
    text: "human session granted -> entering ui",
    startMs: 2220,
    accent: true,
  },
] as const;

// Module-scoped latch: plays once on initial landing-page visit / hard reload,
// never replays during in-app route switches (HOME <-> PULSE <-> ECONOMY).
let hasPlayedBoot = false;

export function shouldShowTerminalBoot(
  pathname: string,
  hash: string,
  reducedMotion: boolean,
): boolean {
  if (hasPlayedBoot || reducedMotion || hash) return false;
  return pathname === "/";
}

export function renderAsciiProgressBar(
  elapsedMs: number,
  startMs: number,
  durationMs: number,
  width = BAR_WIDTH,
): { pct: number; filled: string; empty: string; done: boolean } {
  const raw = durationMs <= 0 ? 1 : (elapsedMs - startMs) / durationMs;
  const clamped = Math.max(0, Math.min(1, raw));
  // Slight step-like terminal easing so bar feels like real RPC/indexer chunks
  const eased = 1 - (1 - clamped) * (1 - clamped);
  const pct = clamped >= 1 ? 100 : Math.min(99, Math.round(eased * 100));
  const filledCount = Math.round((pct / 100) * width);
  return {
    pct,
    filled: "#".repeat(filledCount),
    empty: ".".repeat(width - filledCount),
    done: clamped >= 1,
  };
}

export function computeBootProgress(elapsedMs: number): {
  visibleSteps: number;
  pct: number;
  complete: boolean;
} {
  const clamped = Math.max(0, Math.min(BOOT_HOLD_MS, elapsedMs));
  const visibleSteps = TERMINAL_STEPS.filter((step) => elapsedMs >= step.startMs).length;
  const pct =
    elapsedMs >= BOOT_HOLD_MS - 120
      ? 100
      : Math.min(99, Math.round((clamped / BOOT_HOLD_MS) * 100));
  return { visibleSteps, pct, complete: elapsedMs >= BOOT_HOLD_MS };
}

export function TerminalBoot({ pathname, hash }: { pathname: string; hash: string }) {
  const { telemetry } = useProtocol();

  const [phase, setPhase] = useState<"active" | "exiting" | "done">(() => {
    if (typeof window === "undefined") return "done";
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
    if (!shouldShowTerminalBoot(pathname, hash, reduced)) return "done";
    hasPlayedBoot = true;
    return "active";
  });

  const [elapsedMs, setElapsedMs] = useState(0);

  const triggerExit = useCallback(() => {
    setPhase((prev) => (prev === "active" ? "exiting" : prev));
  }, []);

  // Lock page scroll strictly while active; always restore on exit/unmount
  useEffect(() => {
    if (phase !== "active") return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [phase]);

  // Lightweight 40ms ticker (~25Hz, negligible CPU) advancing terminal log lines & ASCII bars
  useEffect(() => {
    if (phase !== "active") return;
    const start = performance.now();
    const id = window.setInterval(() => {
      const next = performance.now() - start;
      setElapsedMs(next);
      if (next >= BOOT_HOLD_MS) {
        window.clearInterval(id);
        setPhase("exiting");
      }
    }, 40);
    return () => window.clearInterval(id);
  }, [phase]);

  // Unmount cleanly after CSS exit transition finishes (zero lingering DOM/GPU overhead)
  useEffect(() => {
    if (phase !== "exiting") return;
    const timer = window.setTimeout(() => setPhase("done"), BOOT_EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [phase]);

  // Real terminal keyboard shortcuts: Ctrl+C, Esc, Enter, Space skip immediately
  useEffect(() => {
    if (phase !== "active") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === "Escape" ||
        e.key === "Enter" ||
        e.key === " " ||
        ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c")
      ) {
        e.preventDefault();
        triggerExit();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [phase, triggerExit]);

  if (phase === "done") return null;

  const effectiveMs = phase === "exiting" ? BOOT_HOLD_MS : elapsedMs;
  const { visibleSteps } = computeBootProgress(effectiveMs);
  const exiting = phase === "exiting";

  const totalMiners = telemetry.network.totalMiners;
  const genesisFillPct = formatGenesisFillPct(telemetry.genesis.fillBps);
  const metricsText = `cap=21M  miners=${totalMiners}  genesis=${genesisFillPct}%`;

  const visibleList = TERMINAL_STEPS.slice(0, visibleSteps);

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Pulse256 terminal boot log"
      onPointerDown={triggerExit}
      className={`tui-boot-screen fixed inset-0 z-[60] flex cursor-pointer justify-center bg-[var(--bg)] select-none ${
        exiting ? "tui-boot-exit pointer-events-none" : ""
      }`}
    >
      {/* Full-height terminal column constrained to exact PulseAppPage max-w-md width */}
      <div className="flex h-dvh w-full max-w-md flex-col justify-between px-4 py-5 text-[11px] leading-[1.6] text-[var(--fg)] sm:px-5 sm:py-8 sm:text-[12px] sm:leading-[1.65]">
        <div className="min-h-0 overflow-hidden">
          {/* Shell command prompt */}
          <div className="whitespace-pre text-[var(--fg-muted)]">
            <span className="text-[var(--accent)]">user@base</span>
            <span>:</span>
            <span className="text-[var(--fg)]">~</span>
            <span>$ </span>
            <span className="text-[var(--fg)]">pulse256 --init --human</span>
          </div>

          {/* #10 GreenEscape ASCII banner (seamless line-height:1 joins, responsive fit inside max-w-md & mobile) */}
          <pre
            aria-hidden="true"
            className='mt-3 overflow-hidden leading-none font-normal whitespace-pre [font-feature-settings:"calt"_0,"liga"_0] text-[min(8.9px,calc((100vw-2rem)/46.2))] sm:text-[8.9px]'
          >
            {GREEN_ESCAPE_LINES.map((row) => (
              <span key={row.id} className="block">
                {row.segments.map((seg) =>
                  seg.tone ? (
                    <span key={seg.id} style={{ color: BANNER_TONE_COLOR[seg.tone] }}>
                      {seg.text}
                    </span>
                  ) : (
                    seg.text
                  ),
                )}
              </span>
            ))}
          </pre>
          <div className="mt-1.5 text-[var(--fg)]">{"// POST-QUANTUM TERMINAL FOR HUMANS"}</div>
          <div
            aria-hidden="true"
            className="mt-2 mb-3 overflow-hidden whitespace-nowrap text-[var(--line-strong)]"
          >
            {"─".repeat(44)}
          </div>

          {/* Sequential real-style developer logs & inline ASCII # progress bars */}
          <div className="space-y-1 font-normal">
            {visibleList.map((step, idx) => {
              const isLatest = idx === visibleList.length - 1;

              if (step.kind === "bar") {
                const bar = renderAsciiProgressBar(
                  effectiveMs,
                  step.startMs,
                  step.barDurationMs ?? 500,
                );
                return (
                  <div key={step.id} className="whitespace-pre tabular-nums">
                    <span className="inline-block w-[11ch]" />
                    <span className="text-[var(--fg-muted)]">[</span>
                    <span className="text-[var(--accent)]">{bar.filled}</span>
                    <span className="text-[var(--line-strong)]">{bar.empty}</span>
                    <span className="text-[var(--fg-muted)]">] </span>
                    <span className={bar.done ? "text-[var(--accent)]" : "text-[var(--fg)]"}>
                      {String(bar.pct).padStart(3, " ")}%
                    </span>
                    {bar.done && step.barDoneSuffix ? (
                      <span className="text-[var(--fg-muted)]"> {step.barDoneSuffix}</span>
                    ) : null}
                    {isLatest && !bar.done ? (
                      <span className="tui-boot-cursor ml-1 inline-block h-[1em] w-[0.55em] align-[-0.14em] bg-[var(--accent)]" />
                    ) : null}
                  </div>
                );
              }

              const lineText = step.id === "metrics" ? metricsText : (step.text ?? "");
              return (
                <div key={step.id} className="flex items-baseline whitespace-pre">
                  <span
                    className={`inline-block w-[11ch] shrink-0 font-bold ${
                      step.accent ? "text-[var(--accent)]" : "text-[var(--accent)]/80"
                    }`}
                  >
                    {step.tag}
                  </span>
                  <span
                    className={`min-w-0 truncate ${
                      step.accent ? "font-bold text-[var(--fg)]" : "text-[var(--fg-muted)]"
                    }`}
                  >
                    {lineText}
                  </span>
                  {isLatest ? (
                    <span className="tui-boot-cursor ml-1 inline-block h-[1em] w-[0.55em] shrink-0 align-[-0.14em] bg-[var(--accent)]" />
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>

        {/* Minimal tmux-style bottom status line (same uniform monospace size) */}
        <div className="flex items-center justify-between border-t border-[var(--line)] pt-2.5 text-[var(--fg-muted)] tabular-nums">
          <span>{`tty0 · base:${APP_CONFIG.chainId}`}</span>
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={triggerExit}
            className="cursor-pointer text-[var(--fg-muted)] transition-colors hover:text-[var(--accent)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent)]"
          >
            ^C / tap to skip
          </button>
        </div>
      </div>
    </div>
  );
}
