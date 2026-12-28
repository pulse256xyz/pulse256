interface TuiSkeletonProps {
  className?: string;
}

/**
 * Sharp 0px CRT phosphor scanline skeleton block for zero-layout-shift loading states.
 */
export function TuiSkeleton({ className = "h-6 w-28" }: TuiSkeletonProps) {
  return <span aria-hidden="true" className={`tui-skeleton ${className}`.trim()} />;
}
