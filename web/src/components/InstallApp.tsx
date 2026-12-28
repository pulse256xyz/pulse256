import { type ReactNode, useEffect, useState } from "react";
import {
  clearDeferredInstallPrompt,
  getDeferredInstallPrompt,
  isMobileUserAgent,
  isStandalonePwa,
  manualInstallInstructions,
  subscribePwaInstall,
} from "../lib/pwa";
import { Modal } from "./Modal";
import { TuiButton } from "./TuiAction";
import { PhoneIcon } from "./TuiIcons";

interface InstallAppProps {
  label?: string;
  variant?: "primary" | "secondary" | "subtle";
  className?: string;
  /** Optional inline tip label rendered alongside the button (auto-hidden when already installed). */
  prefix?: ReactNode;
  wrapperClassName?: string;
}

/**
 * Triggers the native browser install sheet on mobile Chromium (Android Chrome/Edge/Brave)
 * and displays compact phone-first steps on iOS Safari & desktop browsers.
 */
export function InstallApp({
  label = "INSTALL ON PHONE",
  variant = "secondary",
  className = "text-xs",
  prefix,
  wrapperClassName = "",
}: InstallAppProps) {
  const [promptEvent, setPromptEvent] = useState(getDeferredInstallPrompt);
  const [installed, setInstalled] = useState(isStandalonePwa);
  const [showHelp, setShowHelp] = useState(false);

  useEffect(() => {
    const sync = () => {
      setPromptEvent(getDeferredInstallPrompt());
      setInstalled(isStandalonePwa());
    };
    sync();
    return subscribePwaInstall(sync);
  }, []);

  if (installed) return null;

  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  const isMobile = isMobileUserAgent(ua);
  const host = typeof window !== "undefined" ? window.location.host : undefined;
  const steps = manualInstallInstructions(ua, host);

  const install = async () => {
    // On mobile browsers where Chromium exposed beforeinstallprompt, pop the native OS install sheet immediately.
    // On desktop browsers, emphasize opening on phone rather than silently installing a desktop shortcut.
    if (isMobile && promptEvent) {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      clearDeferredInstallPrompt();
      if (choice.outcome === "dismissed") setShowHelp(true);
      return;
    }
    setShowHelp((current) => !current);
  };

  const iconSizeClass = className.includes("sm:text-sm")
    ? className.includes("text-[11px]")
      ? "h-3.5 w-3.5 sm:h-[18px] sm:w-[18px]"
      : "h-4 w-4 sm:h-[18px] sm:w-[18px]"
    : className.includes("text-sm")
      ? "h-[18px] w-[18px]"
      : "h-4 w-4";

  const button = (
    <TuiButton variant={variant} onClick={() => void install()} className={className}>
      <PhoneIcon className={iconSizeClass} />
      <span>{label}</span>
    </TuiButton>
  );

  const helpBlock = showHelp ? (
    <div
      className="mt-2.5 max-w-sm space-y-1 border-l-2 border-[var(--accent)] pl-3 text-left text-[11px] leading-relaxed text-[var(--fg-muted)]"
      role="status"
    >
      {steps.map((line, idx) => (
        <p
          key={line}
          className={idx === 0 && steps.length > 1 ? "font-semibold text-[var(--fg)]" : ""}
        >
          {line}
        </p>
      ))}
    </div>
  ) : null;

  if (prefix) {
    return (
      <div className={`flex flex-col ${wrapperClassName}`.trim()}>
        <div className="flex flex-wrap items-center justify-between gap-2 sm:justify-start sm:gap-2.5">
          <span>{prefix}</span>
          {button}
        </div>
        {helpBlock}
      </div>
    );
  }

  return (
    <>
      {button}
      <Modal
        open={showHelp}
        title="INSTALL ON PHONE"
        maxWidthClass="max-w-md"
        onClose={() => setShowHelp(false)}
      >
        <div className="space-y-2 border-l-2 border-[var(--accent)] pl-3 text-left text-xs leading-relaxed text-[var(--fg-muted)]">
          {steps.map((line, idx) => (
            <p
              key={line}
              className={idx === 0 && steps.length > 1 ? "font-semibold text-[var(--fg)]" : ""}
            >
              {line}
            </p>
          ))}
        </div>
      </Modal>
    </>
  );
}
