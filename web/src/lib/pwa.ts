declare const __APP_BUILD_ID__: string | undefined;

export type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

export const APP_UPDATE_CHECK_COOLDOWN_MS = 5 * 60_000;
export const CHUNK_RELOAD_GUARD_WINDOW_MS = 60_000;
const CHUNK_RELOAD_STORAGE_KEY = "pulse256:chunk-reload-ts";

let deferredPrompt: InstallPromptEvent | null = null;
let installedFlag = false;
let listenerInitialized = false;
const listeners = new Set<() => void>();

let updateMonitorInitialized = false;
let latestAvailableVersion: string | null = null;
let dismissedVersion: string | null = null;
let lastUpdateCheckAtMs = 0;
let updateCheckInFlight = false;
const updateListeners = new Set<() => void>();

function notify(): void {
  for (const fn of listeners) fn();
}

function notifyUpdate(): void {
  for (const fn of updateListeners) fn();
}

export function getAppBuildId(): string {
  return typeof __APP_BUILD_ID__ === "string" ? __APP_BUILD_ID__ : "";
}

export function isNewerBuildVersion(currentBuildId: string, remoteBuildId: unknown): boolean {
  const cur = currentBuildId.trim();
  const remote = typeof remoteBuildId === "string" ? remoteBuildId.trim() : "";
  return Boolean(cur && remote && remote !== cur);
}

export function shouldCheckAppUpdate(
  nowMs: number,
  lastCheckedAtMs: number,
  cooldownMs = APP_UPDATE_CHECK_COOLDOWN_MS,
): boolean {
  return nowMs - lastCheckedAtMs >= cooldownMs;
}

export function canAutoReloadForChunkError(
  nowMs: number,
  lastAttemptMs: number | null,
  windowMs = CHUNK_RELOAD_GUARD_WINDOW_MS,
): boolean {
  if (lastAttemptMs === null || !Number.isFinite(lastAttemptMs)) return true;
  return nowMs - lastAttemptMs >= windowMs;
}

export function isAppUpdateAvailable(): boolean {
  return Boolean(latestAvailableVersion && latestAvailableVersion !== dismissedVersion);
}

export function dismissAppUpdate(): void {
  if (!latestAvailableVersion) return;
  dismissedVersion = latestAvailableVersion;
  notifyUpdate();
}

export function reloadForAppUpdate(): void {
  if (typeof window === "undefined") return;
  if ("serviceWorker" in navigator) {
    void navigator.serviceWorker
      .getRegistration()
      .then((reg) => reg?.update())
      .catch(() => undefined);
  }
  window.location.reload();
}

export function subscribeAppUpdate(listener: () => void): () => void {
  updateListeners.add(listener);
  return () => {
    updateListeners.delete(listener);
  };
}

async function checkForAppUpdate(force = false): Promise<void> {
  if (typeof window === "undefined" || updateCheckInFlight) return;
  const currentBuild = getAppBuildId();
  if (!currentBuild) return;

  const nowMs = Date.now();
  if (!force && !shouldCheckAppUpdate(nowMs, lastUpdateCheckAtMs)) return;

  updateCheckInFlight = true;
  lastUpdateCheckAtMs = nowMs;
  try {
    const res = await fetch(`/version.json?t=${nowMs}`, { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as { v?: unknown };
    if (isNewerBuildVersion(currentBuild, data?.v)) {
      const nextVersion = (data.v as string).trim();
      if (latestAvailableVersion !== nextVersion) {
        latestAvailableVersion = nextVersion;
        notifyUpdate();
      }
    }
  } catch {
    // Ignore transient offline / network errors
  } finally {
    updateCheckInFlight = false;
  }
}

/**
 * Checks /version.json when a user resumes a backgrounded PWA/tab (throttled to 5m, 0 background timers)
 * and recovers once automatically if a stale lazy-loaded JS chunk 404s after a deploy.
 */
export function initAppUpdateMonitor(): void {
  if (updateMonitorInitialized || typeof window === "undefined") return;
  updateMonitorInitialized = true;
  lastUpdateCheckAtMs = Date.now();

  const onResume = () => {
    if (document.hidden) return;
    void checkForAppUpdate(false);
  };

  document.addEventListener("visibilitychange", onResume);
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) void checkForAppUpdate(false);
  });

  window.addEventListener("vite:preloadError", (event) => {
    const nowMs = Date.now();
    let lastAttemptMs: number | null = null;
    try {
      const raw = window.sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY);
      if (raw) lastAttemptMs = Number(raw);
    } catch {
      // Ignore storage access errors in private contexts
    }
    if (canAutoReloadForChunkError(nowMs, lastAttemptMs)) {
      event.preventDefault();
      try {
        window.sessionStorage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(nowMs));
      } catch {
        // Ignore storage errors
      }
      reloadForAppUpdate();
      return;
    }
    void checkForAppUpdate(true);
  });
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
