import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement>;

/** Crisp 18px stroke-1.5 icons inside 24x24 frames matching the cypherpunk TUI spec. */
function Frame({ className = "h-5 w-5 shrink-0", children, ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden="true"
      className={className}
      {...props}
    >
      {children}
    </svg>
  );
}

export function HomeIcon(props: IconProps) {
  return (
    <Frame {...props}>
      <path d="M4 10.5L12 4l8 6.5V20H4v-9.5Z" />
      <path d="M9.5 20v-6h5v6" />
    </Frame>
  );
}

export function PulseIcon(props: IconProps) {
  return (
    <Frame {...props}>
      <path d="M3 12h4l2.5-6 4 12 2.5-6H21" />
    </Frame>
  );
}

export function DataIcon(props: IconProps) {
  return (
    <Frame {...props}>
      <path d="M4 19h16" />
      <path d="M6 16v-5" />
      <path d="M10.5 16V8" />
      <path d="M15 16v-3" />
      <path d="M19 16V6" />
    </Frame>
  );
}

export function LockIcon(props: IconProps) {
  return (
    <Frame {...props}>
      <rect x="5" y="11" width="14" height="9" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
      <path d="M12 15v2" />
    </Frame>
  );
}

export function ShieldIcon(props: IconProps) {
  return (
    <Frame {...props}>
      <path d="M12 3.5L5 6.5v5.5c0 4.2 3 7.2 7 8.5 4-1.3 7-4.3 7-8.5V6.5L12 3.5Z" />
      <path d="M9 12l2 2 4-4" />
    </Frame>
  );
}

/** Authentic NerdFont nf-md-swap_horizontal_variant (\u{f08c1}) for Trader / Swap UI. */
export function SwapIcon({ className = "h-4 w-4 text-[16px]" }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`tui-nf inline-flex shrink-0 items-center justify-center ${className}`.trim()}
    >
      {"\u{f08c1}"}
    </span>
  );
}

/** Authentic NerdFont nf-fa-coins (\uede8) for Miner Mode icons. */
export function MinerIcon({ className = "h-4 w-4 text-[15px]" }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`tui-nf inline-flex shrink-0 items-center justify-center ${className}`.trim()}
    >
      {"\uede8"}
    </span>
  );
}

export function PhoneIcon(props: IconProps) {
  return (
    <Frame {...props}>
      <rect x="7" y="3.5" width="10" height="17" />
      <path d="M11 17.5h2" />
    </Frame>
  );
}

export function HashIcon(props: IconProps) {
  return (
    <Frame {...props}>
      <path d="M9.5 4.5L7.5 19.5" />
      <path d="M16.5 4.5L14.5 19.5" />
      <path d="M4.5 9.5h15" />
      <path d="M4.5 14.5h15" />
    </Frame>
  );
}

/** Authentic NerdFont nf-md-security (\u{f0483}) for Quantum Rescue icons. */
export function RescueIcon({ className = "h-4 w-4 text-[16px]" }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`tui-nf inline-flex shrink-0 items-center justify-center ${className}`.trim()}
    >
      {"\u{f0483}"}
    </span>
  );
}

export function ZapIcon(props: IconProps) {
  return (
    <Frame {...props}>
      <path d="M13 3.5L5.5 13h6L11 20.5 18.5 11h-6L13 3.5Z" />
    </Frame>
  );
}

export function CoinsIcon(props: IconProps) {
  return (
    <Frame {...props}>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 7.5v9" />
      <path d="M9 10.5h6M9 13.5h6" />
    </Frame>
  );
}

const FP_DIM_PATH =
  "M4 0h2v1h-2zM8 0h1v1h-1zM10 0h1v1h-1zM4 1h1v1h-1zM8 1h2v1h-2zM4 2h2v1h-2zM8 2h1v1h-1zM3 3h1v1h-1zM11 3h2v1h-2zM14 3h1v1h-1zM16 3h1v1h-1zM4 4h2v1h-2zM10 4h1v1h-1zM21 4h1v1h-1zM23 4h1v1h-1zM1 5h2v1h-2zM9 5h1v1h-1zM23 5h1v1h-1zM2 6h1v1h-1zM4 6h1v1h-1zM13 6h1v1h-1zM22 6h1v1h-1zM24 6h1v1h-1zM4 7h1v1h-1zM8 7h1v1h-1zM14 7h1v1h-1zM23 7h1v1h-1zM2 8h3v1h-3zM16 8h1v1h-1zM22 8h4v1h-4zM0 9h2v1h-2zM3 9h1v1h-1zM6 9h1v1h-1zM16 9h1v1h-1zM23 9h1v1h-1zM25 9h1v1h-1zM0 10h1v1h-1zM2 10h1v1h-1zM9 10h1v1h-1zM22 10h1v1h-1zM24 10h1v1h-1zM2 11h1v1h-1zM9 11h1v1h-1zM14 11h1v1h-1zM23 11h1v1h-1zM1 12h1v1h-1zM11 12h1v1h-1zM14 12h1v1h-1zM19 12h1v1h-1zM23 12h1v1h-1zM1 13h2v1h-2zM6 13h1v1h-1zM23 13h1v1h-1zM0 14h1v1h-1zM2 14h1v1h-1zM21 14h1v1h-1zM24 14h1v1h-1zM0 15h2v1h-2zM23 15h1v1h-1zM18 16h1v1h-1zM24 16h1v1h-1zM1 17h1v1h-1zM4 17h1v1h-1zM10 17h1v1h-1zM20 17h1v1h-1zM23 17h1v1h-1zM25 17h1v1h-1zM10 18h1v1h-1zM24 18h2v1h-2zM2 19h2v1h-2zM5 19h1v1h-1zM8 19h1v1h-1zM15 19h1v1h-1zM22 19h2v1h-2zM4 20h2v1h-2zM8 20h1v1h-1zM10 20h2v1h-2zM14 20h1v1h-1zM20 20h1v1h-1zM22 20h1v1h-1zM24 20h1v1h-1zM3 21h1v1h-1zM8 21h1v1h-1zM13 21h2v1h-2zM17 21h3v1h-3zM21 21h2v1h-2zM5 22h2v1h-2zM10 22h2v1h-2zM13 22h1v1h-1zM15 22h1v1h-1zM18 22h5v1h-5zM3 23h1v1h-1zM6 23h2v1h-2zM15 23h1v1h-1zM8 24h1v1h-1zM11 24h1v1h-1zM13 24h1v1h-1zM15 24h1v1h-1zM20 24h1v1h-1zM22 24h1v1h-1zM8 25h2v1h-2z";

const FP_MID_PATH =
  "M0 0h1v1h-1zM6 2h1v1h-1zM5 3h1v1h-1zM13 3h1v1h-1zM15 3h1v1h-1zM6 4h1v1h-1zM11 4h1v1h-1zM20 4h1v1h-1zM22 4h1v1h-1zM5 5h1v1h-1zM18 5h1v1h-1zM5 6h1v1h-1zM14 6h1v1h-1zM18 6h1v1h-1zM11 7h1v1h-1zM13 7h1v1h-1zM19 7h1v1h-1zM0 8h1v1h-1zM10 8h1v1h-1zM19 8h1v1h-1zM2 9h1v1h-1zM10 9h1v1h-1zM3 10h1v1h-1zM13 10h2v1h-2zM19 10h1v1h-1zM1 11h1v1h-1zM6 11h1v1h-1zM13 11h1v1h-1zM0 12h1v1h-1zM2 12h2v1h-2zM9 12h1v1h-1zM22 12h1v1h-1zM24 12h1v1h-1zM3 13h1v1h-1zM9 13h1v1h-1zM11 13h1v1h-1zM22 13h1v1h-1zM3 14h1v1h-1zM9 14h1v1h-1zM11 14h1v1h-1zM23 14h1v1h-1zM2 15h1v1h-1zM6 15h1v1h-1zM11 15h1v1h-1zM15 15h1v1h-1zM22 15h1v1h-1zM0 16h4v1h-4zM7 16h1v1h-1zM9 16h2v1h-2zM22 16h1v1h-1zM3 17h1v1h-1zM7 17h1v1h-1zM21 17h1v1h-1zM4 18h1v1h-1zM7 18h1v1h-1zM11 18h1v1h-1zM20 18h3v1h-3zM10 19h1v1h-1zM20 19h1v1h-1zM9 20h1v1h-1zM13 20h1v1h-1zM19 20h1v1h-1zM21 20h1v1h-1zM9 21h1v1h-1zM2 22h1v1h-1zM4 22h1v1h-1zM7 22h3v1h-3zM16 22h1v1h-1zM11 23h2v1h-2zM17 23h1v1h-1zM12 24h1v1h-1zM16 24h1v1h-1zM19 24h1v1h-1zM7 25h1v1h-1z";

const FP_HI_PATH =
  "M16 4h1v1h-1zM17 5h1v1h-1zM21 5h1v1h-1zM8 6h1v1h-1zM3 7h1v1h-1zM12 7h1v1h-1zM15 7h1v1h-1zM7 8h1v1h-1zM19 9h1v1h-1zM6 10h1v1h-1zM16 10h1v1h-1zM3 11h1v1h-1zM19 11h1v1h-1zM6 12h1v1h-1zM16 12h1v1h-1zM19 13h1v1h-1zM6 14h1v1h-1zM16 14h1v1h-1zM22 14h1v1h-1zM9 15h1v1h-1zM18 15h1v1h-1zM21 15h1v1h-1zM4 16h1v1h-1zM6 16h1v1h-1zM14 16h1v1h-1zM21 16h1v1h-1zM11 17h1v1h-1zM17 17h1v1h-1zM16 18h1v1h-1zM11 19h1v1h-1zM19 19h1v1h-1zM12 20h1v1h-1zM18 20h1v1h-1zM11 21h1v1h-1zM12 22h1v1h-1zM14 22h1v1h-1zM10 24h1v1h-1zM18 24h1v1h-1zM11 25h1v1h-1z";

/** Low-granularity negative-space biometric fingerprint: dark curved grooves veiled inside noisy phosphor pixels. */
export function FingerprintIcon({
  animated = false,
  className = "h-full w-full shrink-0",
  ...props
}: IconProps & { animated?: boolean }) {
  return (
    <svg
      viewBox="0 0 26 26"
      shapeRendering="crispEdges"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <path
        fill="currentColor"
        fillOpacity={0.2}
        className={animated ? "tui-finger-ridge tui-finger-ridge-1" : undefined}
        d={FP_DIM_PATH}
      />
      <path
        fill="currentColor"
        fillOpacity={0.44}
        className={animated ? "tui-finger-ridge tui-finger-ridge-2" : undefined}
        d={FP_MID_PATH}
      />
      <path
        fill="currentColor"
        fillOpacity={0.68}
        className={animated ? "tui-finger-ridge tui-finger-ridge-3" : undefined}
        d={FP_HI_PATH}
      />
    </svg>
  );
}

/** Crisp short 1:sqrt(2):1 up-right arrow matching nf-oct-arrow_up_right (). */
export function ArrowUpRightIcon(props: IconProps) {
  return (
    <Frame strokeWidth={2} strokeLinecap="butt" {...props}>
      <path d="M7 7.5H16.5V17" />
      <path d="M7.2 16.8L16.2 7.8" />
    </Frame>
  );
}

/**
 * Authentic NerdFont right arrow:
 * - regular/small surrounding text: nf-cod-arrow_right (\uea9c)
 * - bold/highlighted surrounding text: nf-fa-arrow_right (\uf061)
 */
export function ArrowRightIcon({
  bold = false,
  className = "",
}: {
  bold?: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={`tui-nf inline-flex shrink-0 items-center justify-center text-[0.92em] ${className}`.trim()}
    >
      {bold ? "\uf061" : "\uea9c"}
    </span>
  );
}

/** Square terminal info badge replacing mismatched OS fallback ⓘ glyph. */
export function InfoIcon(props: IconProps) {
  return (
    <Frame {...props}>
      <rect x="4" y="4" width="16" height="16" />
      <path d="M12 11v5" />
      <path d="M12 8h.01" />
    </Frame>
  );
}
