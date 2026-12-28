import { formatCompactNumber } from "../lib/format";
import { Tooltip } from "./Tooltip";

interface CompactNumberProps {
  value: number | bigint;
  decimals?: number;
  unit?: string;
  prefix?: string;
  maxExactDecimals?: number;
  align?: "left" | "center" | "right";
  placement?: "top" | "bottom";
  className?: string;
}

/**
 * Displays a compact normalized number (e.g. 1.23K, 4.56M) to prevent wrapping on small viewports,
 * while revealing the exact full-precision figure on hover (desktop) or tap (mobile).
 */
export function CompactNumber({
  value,
  decimals,
  unit,
  prefix = "",
  maxExactDecimals,
  align = "center",
  placement = "top",
  className = "",
}: CompactNumberProps) {
  const { short, exact, abbreviated } = formatCompactNumber(value, {
    decimals,
    unit,
    maxExactDecimals,
  });

  if (!abbreviated) {
    return (
      <span className={`whitespace-nowrap tabular-nums ${className}`.trim()}>
        {prefix}
        {short}
      </span>
    );
  }

  return (
    <Tooltip content={`${prefix}${exact}`} align={align} placement={placement}>
      <button
        type="button"
        aria-label={`${prefix}${exact}`}
        className={`inline cursor-help border-0 bg-transparent p-0 font-inherit text-inherit whitespace-nowrap tabular-nums underline decoration-[var(--line-strong)] decoration-dotted underline-offset-4 focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent)] ${className}`.trim()}
      >
        {prefix}
        {short}
      </button>
    </Tooltip>
  );
}
