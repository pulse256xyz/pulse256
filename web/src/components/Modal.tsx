import { type ReactNode, useEffect } from "react";
import { createPortal } from "react-dom";
import { TuiButton } from "./TuiAction";

interface ModalProps {
  open: boolean;
  title: string;
  onClose: () => void;
  maxWidthClass?: string;
  children: ReactNode;
}

export function Modal({ open, title, onClose, maxWidthClass = "max-w-2xl", children }: ModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const content = (
    <div
      className="tui-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`tui-modal-panel max-h-[90vh] w-full ${maxWidthClass} overflow-y-auto border border-[var(--line-strong)] bg-[var(--surface)] p-4 sm:p-7`}
      >
        <div className="mb-4 flex items-center justify-between gap-3 border-b border-[var(--line)] pb-3 sm:mb-6 sm:pb-4">
          <h2 className="min-w-0 truncate text-xs font-bold tracking-widest whitespace-nowrap text-[var(--accent)] uppercase sm:text-sm">
            {title}
          </h2>
          <TuiButton
            variant="subtle"
            onClick={onClose}
            className="-mr-1.5 shrink-0 px-1.5 py-1 text-xs"
          >
            ESC
          </TuiButton>
        </div>
        {children}
      </div>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(content, document.body) : content;
}
