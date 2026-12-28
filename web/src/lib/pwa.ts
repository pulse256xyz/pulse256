export type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

let deferredPrompt: InstallPromptEvent | null = null;
let installedFlag = false;
let listenerInitialized = false;
const listeners = new Set<() => void>();

function notify(): void {
  for (const fn of listeners) fn();
}

export function isMobileUserAgent(userAgent: string): boolean {
  return /Android|iPhone|iPad|iPod|Mobile/i.test(userAgent);
}

export function isStandalonePwa(): boolean {
  if (installedFlag) return true;
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    ("standalone" in navigator &&
      Boolean((navigator as Navigator & { standalone?: boolean }).standalone))
  );
}

/**
 * Captures Chromium's one-shot beforeinstallprompt globally on boot so navigating to /pulse
 * never misses the native mobile browser install sheet.
 */
export function initPwaInstallListener(): void {
  if (listenerInitialized || typeof window === "undefined") return;
  listenerInitialized = true;
  installedFlag = isStandalonePwa();

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredPrompt = event as InstallPromptEvent;
    notify();
  });

  window.addEventListener("appinstalled", () => {
    installedFlag = true;
    deferredPrompt = null;
    notify();
  });
}

export function getDeferredInstallPrompt(): InstallPromptEvent | null {
  return deferredPrompt;
}

export function clearDeferredInstallPrompt(): void {
  deferredPrompt = null;
  notify();
}

export function subscribePwaInstall(listener: () => void): () => void {
  initPwaInstallListener();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resolveInstallHost(rawHost?: string): string {
  const host = (rawHost ?? "").trim();
  if (!host || /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)) {
    return "pulse256.xyz";
  }
  return host;
}

/** Compact phone-first arrow steps for browsers without a native install prompt (iOS Safari & desktop). */
export function manualInstallInstructions(userAgent: string, host?: string): string[] {
  if (/iPad|iPhone|iPod/i.test(userAgent)) {
    const isNonSafariIos = /CriOS|FxiOS|EdgiOS|OPiOS/i.test(userAgent);
    return isNonSafariIos
      ? ["Open in Safari → tap Share (↑) → Add to Home Screen → Add."]
      : ["Safari → tap Share (↑) at bottom → Add to Home Screen → Add."];
  }
  if (/Android/i.test(userAgent)) {
    return ["Browser menu (⋮) → Install app (or Add to Home screen) → Install."];
  }
  const site = resolveInstallHost(host);
  return [
    `Open ${site} in your phone browser:`,
    "iPhone (Safari) → Share (↑) → Add to Home Screen",
    "Android (Chrome) → Menu (⋮) → Install app",
  ];
}
