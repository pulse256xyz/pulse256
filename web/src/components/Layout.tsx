import { type ReactNode, useEffect, useRef, useState } from "react";
import { NavLink, useLocation, useNavigate } from "react-router";
import { APP_CONFIG } from "../lib/contracts";
import { shortenAddress } from "../lib/format";
import {
  dismissAppUpdate,
  isAppUpdateAvailable,
  reloadForAppUpdate,
  subscribeAppUpdate,
} from "../lib/pwa";
import { useProtocol } from "../lib/wallet";
import { AccountDrawer } from "./AccountDrawer";
import { ConnectWalletModal } from "./ConnectWalletModal";
import { DitherBackdrop } from "./DitherBackdrop";
import { GREEN_ESCAPE_PULSE_LINES, TerminalBoot } from "./TerminalBoot";
import { pushToast, ToastViewport } from "./Toast";
import { TuiAnchor, TuiButton, TuiNavLink } from "./TuiAction";
import { ArrowUpRightIcon, DataIcon, HomeIcon, PulseIcon } from "./TuiIcons";

const PRIMARY_TABS = [
  { to: "/", label: "HOME", end: true, Icon: HomeIcon },
  { to: "/pulse", label: "PULSE", end: false, Icon: PulseIcon },
  { to: "/economy", label: "ECONOMY", end: false, Icon: DataIcon },
] as const;

export function Layout({ children }: { children: ReactNode }) {
  const location = useLocation();
  const navigate = useNavigate();
  const {
    address,
    isWrongChain,
    walletRpcHealth,
    connecting,
    switchingChain,
    walletError,
    clearWalletError,
    minerStatus,
    connect,
    switchToTargetChain,
    updateWalletRpc,
  } = useProtocol();

  const [scrolled, setScrolled] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [copiedRpc, setCopiedRpc] = useState(false);
  const [updateAvailable, setUpdateAvailable] = useState(() => isAppUpdateAvailable());
  const accountTriggerRef = useRef<HTMLDivElement | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const isPulseRoute = location.pathname === "/pulse";

  useEffect(() => {
    setUpdateAvailable(isAppUpdateAvailable());
    return subscribeAppUpdate(() => setUpdateAvailable(isAppUpdateAvailable()));
  }, []);

  useEffect(() => {
    if (!address) setDrawerOpen(false);
  }, [address]);

  // Always start at the top when entering a page without an explicit anchor hash (e.g. HOME -> PULSE)
  useEffect(() => {
    if (!location.pathname || location.hash) return;
    shellRef.current?.scrollTo({ top: 0, left: 0, behavior: "instant" });
    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  }, [location.pathname, location.hash]);

  useEffect(() => {
    const shell = shellRef.current;
    const onScroll = () => setScrolled((shell?.scrollTop ?? 0) > 10 || window.scrollY > 10);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    shell?.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      shell?.removeEventListener("scroll", onScroll);
    };
  }, []);

  const isMiner = Boolean(minerStatus?.onChain?.isMiner);

  // Instant single-click jump to #security whether already on Home or navigating from another tab
  const handleSecurityJump = () => {
    if (location.pathname === "/") {
      const target = document.getElementById("security");
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "start" });
        window.history.replaceState(null, "", "/#security");
        return;
      }
    }
    void navigate("/#security");
  };

  return (
    <div
      ref={shellRef}
      className="pwa-app-shell relative min-h-screen overflow-x-clip bg-[var(--bg)] text-[var(--fg)]"
    >
      <TerminalBoot pathname={location.pathname} hash={location.hash} />
      <DitherBackdrop routeKey={location.pathname} />
      <ToastViewport />

      {/* Floating top navigation bar (sticky with subtle glass blur + seamless iOS status-bar merge) */}
      <header
        className={`sticky top-0 z-30 border-b pt-[env(safe-area-inset-top)] transition-all duration-200 ${
          scrolled
            ? "border-[var(--line-strong)] bg-[color-mix(in_srgb,var(--bg)_84%,transparent)] backdrop-blur-md shadow-[0_8px_28px_rgba(0,0,0,0.45)]"
            : "border-transparent bg-[color-mix(in_srgb,var(--bg)_55%,transparent)] backdrop-blur-xs"
        }`}
      >
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-3 sm:h-16 sm:px-8">
          <NavLink
            to="/"
            aria-label="Pulse256 Home"
            className="tui-brand-ascii inline-flex shrink-0 items-center select-none focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-4 focus-visible:outline-[var(--accent)]"
          >
            <pre
              aria-hidden="true"
              className='m-0 leading-none font-normal whitespace-pre [font-feature-settings:"calt"_0,"liga"_0] text-[4px] sm:text-[4.6px]'
            >
              {GREEN_ESCAPE_PULSE_LINES.map((row) => (
                <span key={row.id} className="block">
                  {row.segments.map((seg) =>
                    seg.tone ? (
                      <span key={seg.id} className={`tui-tone-${seg.tone}`}>
                        {seg.text}
                      </span>
                    ) : (
                      seg.text
                    ),
                  )}
                </span>
              ))}
            </pre>
          </NavLink>

          {/* Desktop primary nav — exact same TUI hover/press physics as buttons */}
          <nav aria-label="Primary" className="hidden items-center gap-1 sm:flex">
            {PRIMARY_TABS.map(({ to, label, end }) => (
              <TuiNavLink key={to} to={to} end={end} className="text-xs">
                {label}
              </TuiNavLink>
            ))}
            <TuiButton
              variant={location.hash === "#security" ? "primary" : "subtle"}
              active={location.hash === "#security"}
              onClick={handleSecurityJump}
              className="text-xs"
            >
              SECURITY
            </TuiButton>
          </nav>

          {/* Top-right account/connect action — always easy to reach on mobile & desktop */}
          <div
            ref={accountTriggerRef}
            className="relative flex shrink-0 items-center gap-1.5 sm:gap-2"
          >
            {address ? (
              <>
                {isWrongChain ? (
                  <TuiButton
                    variant="danger"
                    disabled={switchingChain}
                    onClick={() => void switchToTargetChain()}
                    className="hidden px-2 py-1 text-xs sm:inline-flex"
                  >
                    {switchingChain ? "SWITCHING..." : "SWITCH BASE"}
                  </TuiButton>
                ) : null}
                <TuiButton
                  variant={drawerOpen ? "primary" : "secondary"}
                  active={drawerOpen}
                  aria-expanded={drawerOpen}
                  aria-haspopup="dialog"
                  onClick={() => setDrawerOpen((v) => !v)}
                  aria-label={`Account and referral details for ${address}`}
                  className="-mr-2 px-2 py-1 text-[11px] sm:text-xs"
                >
                  <span
                    className={`inline-block h-1.5 w-1.5 ${
                      isMiner ? "bg-[var(--accent)]" : "bg-[var(--fg-muted)]"
                    }`}
                  />
                  <span>{shortenAddress(address)}</span>
                </TuiButton>
              </>
            ) : (
              <TuiButton
                variant="primary"
                disabled={connecting}
                onClick={() => void connect()}
                className="-mr-2 px-2 py-1 text-[11px] sm:-mr-2.5 sm:px-2.5 sm:py-1.5 sm:text-xs"
              >
                {connecting ? "CONNECTING..." : "CONNECT"}
              </TuiButton>
            )}
          </div>
        </div>

        {/* Non-intrusive PWA / app update strip shown only when a newer build is live */}
        {updateAvailable ? (
          <div role="status" className="border-t border-[var(--accent)]/40 bg-[var(--accent-dim)]">
            <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-3 py-2 text-[11px] sm:px-8">
              <span className="font-bold tracking-wider text-[var(--accent)]">
                UPDATE AVAILABLE
              </span>
              <div className="flex items-center gap-2">
                <TuiButton
                  variant="primary"
                  onClick={reloadForAppUpdate}
                  className="shrink-0 px-2 py-1 text-[11px]"
                >
                  RELOAD
                </TuiButton>
                <button
                  type="button"
                  onClick={dismissAppUpdate}
                  aria-label="Dismiss update notification"
                  className="-mr-1 shrink-0 cursor-pointer px-1 py-1 text-[11px] font-bold text-[var(--accent)] opacity-80 transition-opacity hover:opacity-100"
                >
                  [×]
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {/* Mobile wrong-chain strip below header row so the top-right address pill never clips on 375px screens */}
        {address && isWrongChain ? (
          <div className="flex items-center justify-between gap-2 border-t border-[var(--danger)]/40 bg-[var(--danger-dim)] px-4 py-1.5 text-[11px] sm:hidden">
            <span className="font-bold tracking-wider text-[var(--danger)]">WRONG NETWORK</span>
            <TuiButton
              variant="danger"
              disabled={switchingChain}
              onClick={() => void switchToTargetChain()}
              className="-mr-2 shrink-0 px-2 py-0.5 text-[11px]"
            >
              {switchingChain ? "SWITCHING..." : "SWITCH BASE"}
            </TuiButton>
          </div>
        ) : null}

        {/* Stale/offline wallet RPC strip — surfaces immediately before user fills modals or signs */}
        {address && !isWrongChain && walletRpcHealth !== "ok" ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--danger)]/40 bg-[var(--danger-dim)] px-3 py-1.5 text-[11px] sm:px-8">
            <span className="font-bold tracking-wider text-[var(--danger)]">
              {walletRpcHealth === "wrong_deployment"
                ? "WALLET RPC OUTDATED"
                : "WALLET RPC OFFLINE"}
            </span>
            <div className="flex items-center gap-1.5">
              <TuiButton
                variant="danger"
                onClick={() => void updateWalletRpc()}
                className="shrink-0 px-2 py-0.5 text-[11px]"
              >
                UPDATE RPC
              </TuiButton>
              <TuiButton
                variant="secondary"
                onClick={() => {
                  void navigator.clipboard
                    ?.writeText(APP_CONFIG.rpcUrl)
                    .then(() => {
                      setCopiedRpc(true);
                      pushToast("info", "RPC URL copied — paste into wallet Network settings.");
                      window.setTimeout(() => setCopiedRpc(false), 2000);
                    })
                    .catch(() => {
                      pushToast("info", APP_CONFIG.rpcUrl);
                    });
                }}
                className="-mr-2 shrink-0 px-2 py-0.5 text-[11px]"
              >
                {copiedRpc ? "COPIED" : "COPY RPC"}
              </TuiButton>
            </div>
          </div>
        ) : null}
        {/* Sticky wallet/network error strip pinned directly below WRONG NETWORK / WALLET RPC */}
        {walletError ? (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 border-t border-[var(--danger)]/40 bg-[var(--danger-dim)] px-3 py-1.5 text-[11px] text-[var(--danger)] sm:px-8"
          >
            <span className="min-w-0 leading-snug">{walletError}</span>
            <button
              type="button"
              onClick={clearWalletError}
              aria-label="Dismiss wallet error"
              className="shrink-0 cursor-pointer px-1 py-0.5 text-[11px] font-bold text-[var(--danger)] opacity-80 transition-opacity hover:opacity-100"
            >
              [×]
            </button>
          </div>
        ) : null}
      </header>

      {/* Rendered outside <header> so backdrop-blur never traps fixed mobile bottom-sheet positioning */}
      {address ? (
        <AccountDrawer
          open={drawerOpen}
          address={address}
          onClose={() => setDrawerOpen(false)}
          triggerRef={accountTriggerRef}
        />
      ) : null}

      {/* Unified TUI wallet picker — Passkey / Social / Email (signless 1-EOA) + extensions + WalletConnect */}
      <ConnectWalletModal />

      <div className="relative z-10 mx-auto flex max-w-6xl flex-col px-3 sm:min-h-[calc(100vh-4rem)] sm:px-8">
        <main
          className={
            isPulseRoute
              ? "pt-3 pb-6 sm:flex-1 sm:pt-5 sm:pb-12"
              : "py-6 pb-8 sm:flex-1 sm:py-14 sm:pb-16"
          }
        >
          <div key={location.pathname} className="tui-page-enter">
            {children}
          </div>
        </main>

        {/* Clean minimal TUI footer (single tidy mobile row + desktop inline, zero ragged wrap) */}
        <footer className="mb-[calc(4.5rem+env(safe-area-inset-bottom))] border-t border-[var(--line)] py-4 text-[10px] text-[var(--fg-muted)] sm:mb-0 sm:py-8 sm:text-[11px]">
          <div className="flex items-center justify-between gap-2 sm:gap-3">
            <div className="flex items-center gap-x-2 whitespace-nowrap sm:gap-x-3">
              <span className="font-bold text-[var(--accent)]">pulse*</span>
              <span aria-hidden="true">/</span>
              <span>BASE {APP_CONFIG.chainId}</span>
              <span aria-hidden="true" className="hidden sm:inline">
                /
              </span>
              <span className="hidden sm:inline">KECCAK-256</span>
            </div>
            <div className="flex items-center gap-1 sm:gap-2">
              <TuiAnchor
                variant="subtle"
                href="https://github.com/pulse256xyz/pulse256"
                target="_blank"
                rel="noreferrer"
                className="shrink-0 px-1 py-0.5 text-[10px] sm:px-1.5 sm:py-1 sm:text-[11px]"
              >
                <span>GITHUB</span>
                <ArrowUpRightIcon className="h-3 w-3 shrink-0 sm:h-3.5 sm:w-3.5" />
              </TuiAnchor>
              <TuiAnchor
                variant="subtle"
                href={`${APP_CONFIG.explorerBase}/address/${APP_CONFIG.pulseTokenAddress}`}
                target="_blank"
                rel="noreferrer"
                className="-mr-1 shrink-0 px-1 py-0.5 text-[10px] sm:-mr-1.5 sm:px-1.5 sm:py-1 sm:text-[11px]"
              >
                <span>CONTRACT</span>
                <ArrowUpRightIcon className="h-3 w-3 shrink-0 sm:h-3.5 sm:w-3.5" />
              </TuiAnchor>
            </div>
          </div>
        </footer>
      </div>

      {/* Mobile-only app bottom bar: active tab highlights icon + label cleanly so the bar merges seamlessly into the iOS home area */}
      <nav
        aria-label="Mobile navigation"
        className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-3 border-t border-[var(--line)] bg-[color-mix(in_srgb,var(--bg)_94%,transparent)] backdrop-blur-md sm:hidden"
      >
        {PRIMARY_TABS.map(({ to, label, end, Icon }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            className={({ isActive }) =>
              `flex w-full flex-col items-center justify-center gap-1 px-2 pt-2.5 pb-[max(0.625rem,calc(env(safe-area-inset-bottom)-0.375rem))] text-[10px] font-bold tracking-[0.14em] transition-colors active:opacity-75 ${
                isActive ? "text-[var(--accent)]" : "text-[var(--fg-muted)] hover:text-[var(--fg)]"
              }`
            }
          >
            <Icon className="h-[18px] w-[18px]" />
            <span>{label}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
