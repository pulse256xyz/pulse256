import { memo, useEffect, useRef, useState } from "react";
import { ArrowRightIcon, MinerIcon, PulseIcon, RescueIcon, SwapIcon } from "./TuiIcons";

const NODES = [
  {
    id: "trader",
    step: "01",
    title: "TRADER",
    badge: "0% DEX TAX",
    Icon: SwapIcon,
    detail:
      "Buy, sell, and transfer $PULSE on Base DEXs with 0% transfer tax. Switching into Miner Mode pays a 5% $PULSE switch fee.",
    edgeFrom: "5% $PULSE FEE",
    edgeTo: "LOCK H(S)",
  },
  {
    id: "miner",
    step: "02",
    title: "MINER VAULT",
    badge: "5% IN · 8-20% OUT",
    Icon: MinerIcon,
    detail:
      "Sealed behind Keccak-256(S) in your own wallet — stolen keys cannot move it. Switching between Miner and Trader pays the $PULSE switch fee (40% burned, 40% to Active Miners).",
    edgeFrom: "2s PoW",
    edgeTo: "DAILY PULSE",
  },
  {
    id: "pulse",
    step: "03",
    title: "DAILY PULSE",
    badge: "UP TO 2.0X",
    Icon: PulseIcon,
    detail:
      "Tap once per UTC day to mine daily emissions + 40% of all $PULSE switch fees as Real Yield. Auto-compound mined $PULSE at 0% fee.",
    edgeFrom: "8-20% $PULSE EXIT OR RESCUE",
    edgeTo: null,
  },
  {
    id: "rescue",
    step: "04",
    title: "RESCUE",
    badge: "2-BLOCK COMMIT",
    Icon: RescueIcon,
    detail:
      "Wallet key compromised? Commit-reveal Secret S from any non-Miner wallet to migrate 100% of balance, rewards, and Streak intact.",
    edgeFrom: "STAYS HASH-LOCKED",
    edgeTo: null,
  },
] as const;

/** Interactive animated TUI architecture diagram explaining the protocol flow in 3 seconds. */
export const ProtocolFlowVisual = memo(function ProtocolFlowVisual() {
  const sectionRef = useRef<HTMLElement | null>(null);
  const [active, setActive] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused) return;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) return;
    let visible = true;
    const el = sectionRef.current;
    const io =
      el && typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(
            (entries) => {
              visible = entries[0]?.isIntersecting ?? true;
            },
            { threshold: 0.05 },
          )
        : null;
    if (el) io?.observe(el);
    const id = window.setInterval(() => {
      if (!visible || document.hidden) return;
      setActive((prev) => (prev + 1) % NODES.length);
    }, 3400);
    return () => {
      window.clearInterval(id);
      io?.disconnect();
    };
  }, [paused]);

  const current = NODES[active] ?? NODES[0];

  return (
    <section ref={sectionRef} className="space-y-6" aria-label="How Pulse256 works">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-extrabold tracking-tight text-[var(--fg)] sm:text-2xl">
          HOW <span className="text-[var(--accent)]">MINER MODE</span> WORKS
        </h2>
        <span className="inline-flex items-center gap-1 text-[11px] text-[var(--fg-muted)]">
          <span>TAP STAGE TO INSPECT · 01</span>
          <ArrowRightIcon />
          <span>04</span>
        </span>
      </div>

      {/* 4-stage visual pipeline (2x2 on mobile, 4-col on desktop) */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-4">
        {NODES.map((node, idx) => {
          const isActive = idx === active;
          const Icon = node.Icon;
          return (
            <button
              key={node.id}
              type="button"
              onClick={() => {
                setActive(idx);
                setPaused(true);
              }}
              className={`group relative cursor-pointer border p-4 text-left transition-all duration-150 ${
                isActive
                  ? "border-[var(--accent)] bg-[var(--accent-dim)]"
                  : "border-[var(--line)] bg-[var(--surface)] hover:border-[var(--line-strong)] hover:bg-[var(--surface-elevated)]"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`text-[10px] font-bold tracking-widest ${
                    isActive ? "text-[var(--accent)]" : "text-[var(--fg-muted)]"
                  }`}
                >
                  {node.step}
                </span>
                <Icon
                  className={`h-[18px] w-[18px] text-[18px] transition-colors ${
                    isActive
                      ? "text-[var(--accent)]"
                      : "text-[var(--fg-muted)] group-hover:text-[var(--fg)]"
                  }`}
                />
              </div>

              <div className="mt-3 text-xs font-extrabold tracking-wider text-[var(--fg)] sm:text-sm">
                {node.title}
              </div>

              <div
                className={`mt-1 text-[10px] font-bold tracking-wider ${
                  isActive ? "text-[var(--accent)]" : "text-[var(--fg-muted)]"
                }`}
              >
                {node.badge}
              </div>

              <div className="mt-3 h-0.5 w-full bg-[var(--line)]">
                <div
                  className={`h-full transition-all duration-300 ${
                    isActive ? "w-full bg-[var(--accent)]" : "w-0 bg-transparent"
                  }`}
                />
              </div>
            </button>
          );
        })}
      </div>

      {/* Live readout bar — label and detail share exact baseline alignment */}
      <div className="flex flex-col gap-2 border-y border-[var(--line)] py-4 text-xs leading-relaxed sm:flex-row sm:items-baseline sm:justify-between sm:gap-6">
        <div className="flex items-baseline gap-2.5">
          <span className="shrink-0 font-bold text-[var(--accent)]">
            [{current.step}/{current.title}]
          </span>
          <span className="text-[var(--fg)]">{current.detail}</span>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1.5 text-[11px] font-semibold tracking-wider text-[var(--accent)]">
          <ArrowRightIcon bold />
          <span>{current.edgeFrom}</span>
          {current.edgeTo ? (
            <>
              <ArrowRightIcon bold />
              <span>{current.edgeTo}</span>
            </>
          ) : null}
        </span>
      </div>
    </section>
  );
});
