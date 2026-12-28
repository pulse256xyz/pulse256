import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

interface TooltipProps {
  content: ReactNode;
  children: ReactNode;
  align?: "center" | "left" | "right";
  placement?: "top" | "bottom";
}

export interface TooltipRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}

export interface TooltipPosition {
  top: number;
  left: number;
  width?: number;
  placed: "top" | "bottom";
}

/**
 * Pure viewport-clamping layout math for tooltips:
 * auto-flips top<->bottom when near viewport/header/bottom-nav edges and clamps left/right/top/bottom
 * so a tooltip can never clip off any side of desktop, tablet, or mobile viewports.
 */
export function computeTooltipPosition(params: {
  trigger: TooltipRect;
  tooltip: { width: number; height: number };
  viewport: { width: number; height: number };
  align?: "center" | "left" | "right";
  placement?: "top" | "bottom";
  gap?: number;
  padX?: number;
  headerHeight?: number;
  mobileBottomNavHeight?: number;
}): TooltipPosition {
  const {
    trigger,
    tooltip,
    viewport,
    align = "center",
    placement = "top",
    gap = 10,
    padX = 12,
    headerHeight = 68,
    mobileBottomNavHeight = 68,
  } = params;

  const isMobile = viewport.width < 640;
  const maxAvailableWidth = Math.max(0, viewport.width - padX * 2);
  const effectiveWidth = isMobile ? maxAvailableWidth : Math.min(tooltip.width, maxAvailableWidth);

  const safeTop = Math.min(headerHeight, Math.max(12, viewport.height - tooltip.height - 12));
  const safeBottom = isMobile
    ? Math.max(safeTop + tooltip.height, viewport.height - mobileBottomNavHeight)
    : viewport.height - 12;

  const spaceAbove = trigger.top - gap - safeTop;
  const spaceBelow = safeBottom - (trigger.bottom + gap);

  let placed: "top" | "bottom" = placement;
  if (placement === "bottom" && spaceBelow < tooltip.height && spaceAbove > spaceBelow) {
    placed = "top";
  } else if (placement === "top" && spaceAbove < tooltip.height && spaceBelow > spaceAbove) {
    placed = "bottom";
  }

  const rawTop = placed === "top" ? trigger.top - gap - tooltip.height : trigger.bottom + gap;
  const maxTop = Math.max(safeTop, safeBottom - tooltip.height);
  const top = Math.round(Math.max(safeTop, Math.min(rawTop, maxTop)));

  let rawLeft: number;
  if (isMobile) {
    rawLeft = padX;
  } else if (align === "left") {
    rawLeft = trigger.left;
  } else if (align === "right") {
    rawLeft = trigger.right - effectiveWidth;
  } else {
    rawLeft = trigger.left + trigger.width / 2 - effectiveWidth / 2;
  }

  const maxLeft = Math.max(padX, viewport.width - padX - effectiveWidth);
  const left = Math.round(Math.max(padX, Math.min(rawLeft, maxLeft)));

  return {
    top,
    left,
    width: isMobile ? effectiveWidth : undefined,
    placed,
  };
}

/**
 * Custom viewport-aware accessible CRT tooltip rendered in a fixed body portal
 * (hover, keyboard focus, and iOS/Android tap; never clipped by scroll containers or screen edges).
 */
export function Tooltip({ content, children, align = "center", placement = "top" }: TooltipProps) {
  const id = useId();
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const tooltipRef = useRef<HTMLSpanElement | null>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<TooltipPosition | null>(null);

  const reposition = useCallback(() => {
    const triggerEl = triggerRef.current;
    const tipEl = tooltipRef.current;
    if (!triggerEl || !tipEl) return;

    const triggerRect = triggerEl.getBoundingClientRect();
    const tipRect = tipEl.getBoundingClientRect();
    setPos(
      computeTooltipPosition({
        trigger: triggerRect,
        tooltip: { width: tipRect.width || 320, height: tipRect.height || 80 },
        viewport: { width: window.innerWidth, height: window.innerHeight },
        align,
        placement,
      }),
    );
  }, [align, placement]);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    reposition();
  }, [open, reposition]);

  useEffect(() => {
    const el = triggerRef.current;
    if (!el) return;
    const onPointerEnter = (e: PointerEvent) => {
      if (e.pointerType !== "touch") setOpen(true);
    };
    const onPointerLeave = (e: PointerEvent) => {
      if (e.pointerType !== "touch") setOpen(false);
    };
    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === "touch") setOpen((v) => !v);
    };
    const onFocusIn = () => setOpen(true);
    const onFocusOut = (e: FocusEvent) => {
      const next = e.relatedTarget as Node | null;
      if (!next || !el.contains(next)) setOpen(false);
    };
    el.addEventListener("pointerenter", onPointerEnter);
    el.addEventListener("pointerleave", onPointerLeave);
    el.addEventListener("pointerdown", onPointerDown);
    el.addEventListener("focusin", onFocusIn);
    el.addEventListener("focusout", onFocusOut);
    return () => {
      el.removeEventListener("pointerenter", onPointerEnter);
      el.removeEventListener("pointerleave", onPointerLeave);
      el.removeEventListener("pointerdown", onPointerDown);
      el.removeEventListener("focusin", onFocusIn);
      el.removeEventListener("focusout", onFocusOut);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onScrollOrResize = () => reposition();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onOutsidePointer = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (triggerRef.current && target && !triggerRef.current.contains(target)) {
        setOpen(false);
      }
    };
    window.addEventListener("scroll", onScrollOrResize, { passive: true, capture: true });
    window.addEventListener("resize", onScrollOrResize, { passive: true });
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onOutsidePointer);
    return () => {
      window.removeEventListener("scroll", onScrollOrResize, true);
      window.removeEventListener("resize", onScrollOrResize);
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onOutsidePointer);
    };
  }, [open, reposition]);

  const portalNode =
    open && typeof document !== "undefined"
      ? createPortal(
          <span
            ref={tooltipRef}
            id={id}
            role="tooltip"
            style={
              pos
                ? {
                    top: `${pos.top}px`,
                    left: `${pos.left}px`,
                    width: pos.width !== undefined ? `${pos.width}px` : undefined,
                  }
                : { top: "-9999px", left: "-9999px" }
            }
            className={`pointer-events-none fixed z-[70] w-[calc(100vw-24px)] max-w-[calc(100vw-24px)] border border-[var(--line-strong)] bg-[var(--surface-elevated)] px-3.5 py-2.5 text-left text-[11px] font-normal leading-relaxed text-[var(--fg)] shadow-2xl transition-opacity duration-150 ease-out sm:w-80 ${
              pos ? "visible opacity-100" : "invisible opacity-0"
            }`}
          >
            {content}
          </span>,
          document.body,
        )
      : null;

  return (
    <span ref={triggerRef} className="relative inline-flex items-center">
      <span aria-describedby={open ? id : undefined} className="inline-flex items-center">
        {children}
      </span>
      {portalNode}
    </span>
  );
}
