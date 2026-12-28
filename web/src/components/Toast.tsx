import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export type ToastTone = "error" | "success" | "info";

export interface ToastItem {
  id: number;
  tone: ToastTone;
  message: string;
  durationMs: number;
}

type ToastListener = (items: ToastItem[]) => void;

export const DEFAULT_ERROR_TOAST_MS = 8_000;
export const DEFAULT_TOAST_MS = 4_500;

let nextToastId = 1;
let toastQueue: ToastItem[] = [];
const listeners = new Set<ToastListener>();
const timers = new Map<number, ReturnType<typeof setTimeout>>();
const pausedIds = new Set<number>();

function emitToasts() {
  for (const listener of listeners) {
    listener(toastQueue);
  }
}

function clearToastTimer(id: number) {
  const t = timers.get(id);
  if (t) {
    clearTimeout(t);
    timers.delete(id);
  }
}

function scheduleToastDismiss(id: number, durationMs: number) {
  clearToastTimer(id);
  const timer = setTimeout(() => dismissToast(id), durationMs);
  timers.set(id, timer);
}

export function dismissToast(id: number) {
  clearToastTimer(id);
  pausedIds.delete(id);
  toastQueue = toastQueue.filter((item) => item.id !== id);
  emitToasts();
}

export function pauseToastTimer(id: number) {
  pausedIds.add(id);
  clearToastTimer(id);
}

export function resumeToastTimer(id: number) {
  pausedIds.delete(id);
  const item = toastQueue.find((t) => t.id === id);
  if (!item) return;
  scheduleToastDismiss(id, item.durationMs);
}

export function resumeAllPausedToasts() {
  for (const id of [...pausedIds]) {
    resumeToastTimer(id);
  }
}

export function getActiveToasts(): readonly ToastItem[] {
  return toastQueue;
}

export function clearAllToasts() {
  for (const item of toastQueue) {
    clearToastTimer(item.id);
  }
  pausedIds.clear();
  toastQueue = [];
  emitToasts();
}

export function pushToast(tone: ToastTone, message: string, durationMs?: number) {
  const trimmed = message.trim();
  if (!trimmed) return;
  const resolvedDuration =
    durationMs ?? (tone === "error" ? DEFAULT_ERROR_TOAST_MS : DEFAULT_TOAST_MS);

  // Deduplicate identical active toasts instead of stacking duplicate cards
  const existing = toastQueue.find((t) => t.tone === tone && t.message === trimmed);
  if (existing) {
    existing.durationMs = resolvedDuration;
    toastQueue = [...toastQueue];
    emitToasts();
    if (!pausedIds.has(existing.id)) {
      scheduleToastDismiss(existing.id, resolvedDuration);
    }
    return;
  }

  const id = nextToastId++;
  for (const evicted of toastQueue.slice(0, -1)) {
    clearToastTimer(evicted.id);
    pausedIds.delete(evicted.id);
  }
  toastQueue = [
    ...toastQueue.slice(-1),
    { id, tone, message: trimmed, durationMs: resolvedDuration },
  ];
  emitToasts();
  scheduleToastDismiss(id, resolvedDuration);
}

/**
 * Portaled terminal toast viewport for concise user-facing feedback without pushing page layout.
 * Hovering or tapping keeps a toast open; moving out or tapping outside restarts auto-dismiss.
 */
export function ToastViewport() {
  const [items, setItems] = useState<ToastItem[]>(toastQueue);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    listeners.add(setItems);
    setItems(toastQueue);
    return () => {
      listeners.delete(setItems);
    };
  }, []);

  useEffect(() => {
    if (items.length === 0) return;
    const onOutsidePointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        resumeAllPausedToasts();
      }
    };
    document.addEventListener("pointerdown", onOutsidePointerDown, true);
    return () => document.removeEventListener("pointerdown", onOutsidePointerDown, true);
  }, [items.length]);

  if (items.length === 0) return null;

  const content = (
    <div
      ref={containerRef}
      aria-live="polite"
      className="pointer-events-none fixed inset-x-3 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-[60] flex flex-col items-stretch gap-2 sm:inset-x-auto sm:top-20 sm:right-6 sm:bottom-auto sm:w-[380px]"
    >
      {items.map((item) => {
        const toneStyles =
          item.tone === "error"
            ? "border-[var(--danger)] bg-[color-mix(in_srgb,var(--surface-elevated)_96%,var(--danger)_4%)] text-[var(--fg)]"
            : item.tone === "success"
              ? "border-[var(--accent)] bg-[color-mix(in_srgb,var(--surface-elevated)_96%,var(--accent)_4%)] text-[var(--fg)]"
              : "border-[var(--line-strong)] bg-[var(--surface-elevated)] text-[var(--fg)]";
        const tagColor =
          item.tone === "error"
            ? "text-[var(--danger)]"
            : item.tone === "success"
              ? "text-[var(--accent)]"
              : "text-[var(--fg-muted)]";
        const tag = item.tone === "error" ? "ERR" : item.tone === "success" ? "OK" : "SYS";

        return (
          <div
            key={item.id}
            role={item.tone === "error" ? "alert" : "status"}
            className={`pointer-events-auto flex items-start justify-between gap-2.5 border px-3 py-2.5 text-xs shadow-[0_14px_36px_rgba(0,0,0,0.85)] ${toneStyles}`}
          >
            <button
              type="button"
              onPointerDown={() => pauseToastTimer(item.id)}
              onClick={() => pauseToastTimer(item.id)}
              onMouseEnter={() => pauseToastTimer(item.id)}
              onMouseLeave={() => resumeToastTimer(item.id)}
              className="min-w-0 flex-1 cursor-pointer text-left leading-snug break-words focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent)]"
            >
              <strong className={`mr-2 font-extrabold tracking-wider ${tagColor}`}>[{tag}]</strong>
              {item.message}
            </button>
            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={() => dismissToast(item.id)}
              className="shrink-0 cursor-pointer px-1 text-[11px] font-bold text-[var(--fg-muted)] transition-colors hover:text-[var(--accent)]"
            >
              [×]
            </button>
          </div>
        );
      })}
    </div>
  );

  return typeof document !== "undefined" ? createPortal(content, document.body) : content;
}
