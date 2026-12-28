import { useEffect, useRef, useState } from "react";
import { computeUtcDayClock, formatCountdown } from "../lib/format";

interface UtcDayCountdownProps {
  /** Called once (after a short L2 block buffer) whenever the UTC day rolls across 00:00:00. */
  onRollover?: () => void;
}

/**
 * Isolated 1s UTC-midnight countdown leaf (zero parent re-renders, pauses on hidden tab).
 * Shared by /pulse (RESET / NEXT PULSE WINDOW) and /economy (DECAY).
 */
export function UtcDayCountdown({ onRollover }: UtcDayCountdownProps) {
  const [secondsLeft, setSecondsLeft] = useState(() => computeUtcDayClock(Date.now()).secondsLeft);
  const lastDayRef = useRef(computeUtcDayClock(Date.now()).utcDay);
  const onRolloverRef = useRef(onRollover);
  onRolloverRef.current = onRollover;

  useEffect(() => {
    let rolloverTimer: number | null = null;
    let tickTimer: number | null = null;
    const sync = () => {
      const next = computeUtcDayClock(Date.now());
      setSecondsLeft(next.secondsLeft);
      if (next.utcDay > lastDayRef.current) {
        lastDayRef.current = next.utcDay;
        if (onRolloverRef.current) {
          if (rolloverTimer !== null) window.clearTimeout(rolloverTimer);
          // 2.5s buffer so Base's 2s block timestamp has crossed midnight before fresh RPC read
          rolloverTimer = window.setTimeout(() => {
            rolloverTimer = null;
            onRolloverRef.current?.();
          }, 2500);
        }
      }
    };
    // Align every instance to the wall-clock second boundary so paired timers never differ by 1s
    const scheduleNext = () => {
      if (tickTimer !== null) window.clearTimeout(tickTimer);
      const delay = 1000 - (Date.now() % 1000) + 15;
      tickTimer = window.setTimeout(() => {
        tickTimer = null;
        if (!document.hidden) sync();
        scheduleNext();
      }, delay);
    };
    sync();
    scheduleNext();
    const onVis = () => {
      if (!document.hidden) {
        sync();
        scheduleNext();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      if (tickTimer !== null) window.clearTimeout(tickTimer);
      if (rolloverTimer !== null) window.clearTimeout(rolloverTimer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  return <>{secondsLeft === 86400 ? "24:00:00" : formatCountdown(secondsLeft)}</>;
}
