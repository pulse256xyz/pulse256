import type { ReactNode } from "react";

interface TuiCollapseProps {
  open: boolean;
  children: ReactNode;
  className?: string;
}

/** Smooth 0fr <-> 1fr grid collapse with zero layout jump for FAQs and drawers. */
export function TuiCollapse({ open, children, className = "" }: TuiCollapseProps) {
  return (
    <div className={`tui-collapse ${className}`.trim()} data-open={open ? "true" : "false"}>
      <div>{children}</div>
    </div>
  );
}
