import { DAILY_DECAY_RATE, GENESIS_TOTAL, INITIAL_RESERVE } from "./format";

// Unicode Braille dot bitmasks for a 2x4 sub-pixel cell (crisp terminal line plot)
const BRAILLE_BASE = 0x2800;
const LEFT_BITS = [0x01, 0x02, 0x04, 0x40] as const;
const RIGHT_BITS = [0x08, 0x10, 0x20, 0x80] as const;

/**
 * Render numeric samples as a clean, continuous, high-resolution Unicode Braille line curve.
 * Uses a smooth connected stroke (zero patchy checkerboard fill) with an optional subtle baseline.
 */
export function asciiLinePlot(
  values: readonly number[],
  width = 36,
  height = 6,
  options?: { baseline?: boolean },
): string {
  const cols = Math.max(2, Math.floor(width));
  const rows = Math.max(2, Math.floor(height));
  if (values.length === 0) {
    return Array.from({ length: rows }, () => "\u2800".repeat(cols)).join("\n");
  }

  const clean = values.map((v) => (Number.isFinite(v) ? v : 0));
  const min = Math.min(...clean);
  const max = Math.max(...clean);
  const spread = max - min;

  const pxW = cols * 2;
  const pxH = rows * 4;
  const showBaseline = options?.baseline ?? true;

  const grid = Array.from({ length: rows }, () => new Uint8Array(cols));
  const setDot = (px: number, py: number) => {
    if (px < 0 || px >= pxW || py < 0 || py >= pxH) return;
    const col = px >> 1;
    const row = py >> 2;
    const subY = py & 3;
    const bit = (px & 1) === 0 ? (LEFT_BITS[subY] ?? 0) : (RIGHT_BITS[subY] ?? 0);
    const r = grid[row];
    if (r) r[col] = (r[col] ?? 0) | bit;
  };

  // Optional crisp uniform baseline across the bottom pixel row
  if (showBaseline) {
    for (let px = 0; px < pxW; px += 2) {
      setDot(px, pxH - 1);
    }
  }

  // Reserve bottom baseline row when plotting curve so line never collides with ticks
  const usableMaxPy = showBaseline ? Math.max(1, pxH - 2) : pxH - 1;

  let prevPy = -1;
  for (let px = 0; px < pxW; px += 1) {
    const pos = clean.length === 1 ? 0 : (px / (pxW - 1)) * (clean.length - 1);
    const lo = Math.floor(pos);
    const hi = Math.min(clean.length - 1, lo + 1);
    const ratio = pos - lo;
    const val = (clean[lo] ?? 0) * (1 - ratio) + (clean[hi] ?? 0) * ratio;

    const norm = spread > 0 ? (val - min) / spread : 0.5;
    const py = Math.max(0, Math.min(usableMaxPy, Math.round(usableMaxPy * (1 - norm))));

    // Clean 2-dot-thick smooth curve stroke
    setDot(px, py);
    if (py + 1 <= usableMaxPy) setDot(px, py + 1);

    if (prevPy >= 0 && Math.abs(py - prevPy) > 1) {
      const low = Math.min(prevPy, py);
      const high = Math.max(prevPy, py);
      for (let y = low + 1; y < high; y += 1) {
        setDot(px, y);
      }
    }
    prevPy = py;
  }

  return grid
    .map((row) => Array.from(row, (mask) => String.fromCharCode(BRAILLE_BASE + mask)).join(""))
    .join("\n");
}

/** Crisp terminal block gauge, e.g. `██████░░░░░░░░░░`. */
export function asciiMeter(pct: number, width = 16): string {
  const clamped = Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : 0;
  const filled = Math.round((clamped / 100) * width);
  return `${"█".repeat(filled)}${"░".repeat(Math.max(0, width - filled))}`;
}

export function cumulativeSchedule(schedule: readonly { cumulative: number }[]): number[] {
  let previous = 0;
  return schedule.map(({ cumulative }) => {
    const current = Number.isFinite(cumulative) ? Math.max(0, cumulative) : previous;
    previous = Math.max(previous, current);
    return previous;
  });
}

/** Smooth 5-year daily cumulative supply series (Day 0 -> Day 1825) for the Braille curve. */
export function buildCumulativeEmissionCurve(samples = 128): number[] {
  const count = Math.max(2, Math.floor(samples));
  const totalDays = 1825;
  return Array.from({ length: count }, (_, i) => {
    const day = (i / (count - 1)) * totalDays;
    const remaining = INITIAL_RESERVE * (1 - DAILY_DECAY_RATE) ** day;
    return GENESIS_TOTAL + (INITIAL_RESERVE - remaining);
  });
}
