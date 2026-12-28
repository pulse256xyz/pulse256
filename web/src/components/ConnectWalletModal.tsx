import { useEffect, useRef, useState } from "react";
import { formatUserError } from "../lib/format";
import { useProtocol } from "../lib/wallet";
import { Modal } from "./Modal";
import { TuiAnchor, TuiButton } from "./TuiAction";
import { ArrowRightIcon, ArrowUpRightIcon } from "./TuiIcons";

type EmailStep = "idle" | "enter_email" | "enter_code";

export function ConnectWalletModal() {
  const {
    connectModalOpen,
    closeConnectModal,
    connecting,
    availableWallets,
    hasStoredEmbeddedPasskey,
    connectWith,
    connectEmbedded,
    walletConnectUri,
    walletConnectQrUrl,
    connectWalletConnect,
    cancelWalletConnect,
    sendEmbeddedEmailCode,
    walletError,
    clearWalletError,
  } = useProtocol();

  const [emailStep, setEmailStep] = useState<EmailStep>("idle");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sendingCode, setSendingCode] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [wcOpen, setWcOpen] = useState(false);
  const [uriCopyStatus, setUriCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  const copyTimerRef = useRef<number | null>(null);
  const wcOpenSeqRef = useRef(0);

  useEffect(() => {
    if (!connectModalOpen) {
      wcOpenSeqRef.current += 1;
      setEmailStep("idle");
      setEmail("");
      setCode("");
      setSendingCode(false);
      setLocalError(null);
      setWcOpen(false);
      setUriCopyStatus("idle");
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    }
  }, [connectModalOpen]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const busy = connecting || sendingCode;
  const activeError = localError || walletError;

  const handleOpenWalletConnect = async () => {
    const seq = ++wcOpenSeqRef.current;
    setLocalError(null);
    clearWalletError();
    setEmailStep("idle");
    setUriCopyStatus("idle");
    setWcOpen(true);
    const connected = await connectWalletConnect();
    if (!connected && wcOpenSeqRef.current === seq) setWcOpen(false);
  };

  const handleCopyWcUri = async () => {
    if (!walletConnectUri) return;
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    try {
      await navigator.clipboard.writeText(walletConnectUri);
      setUriCopyStatus("copied");
    } catch {
      setUriCopyStatus("failed");
    }
    copyTimerRef.current = window.setTimeout(() => {
      setUriCopyStatus("idle");
      copyTimerRef.current = null;
    }, 1800);
  };

  const handleSendCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setLocalError("Enter a valid email address.");
      return;
    }
    setLocalError(null);
    clearWalletError();
    setSendingCode(true);
    try {
      await sendEmbeddedEmailCode(trimmed);
      setEmailStep("enter_code");
    } catch (err) {
      setLocalError(formatUserError(err, "Failed to send verification code."));
    } finally {
      setSendingCode(false);
    }
  };

  const handleVerifyCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedCode = code.trim();
    if (trimmedCode.length < 4) {
      setLocalError("Enter the verification code sent to your email.");
      return;
    }
    setLocalError(null);
    clearWalletError();
    await connectEmbedded({
      strategy: "email",
      email: email.trim(),
      verificationCode: trimmedCode,
    });
  };

  return (
    <Modal
      open={connectModalOpen}
      title={wcOpen ? "[ WALLETCONNECT ]" : "[ CONNECT WALLET ]"}
      onClose={closeConnectModal}
      maxWidthClass="max-w-sm"
    >
      <div className="space-y-4">
        {activeError ? (
          <div
            role="alert"
            className="border border-[var(--danger)]/40 bg-[var(--danger-dim)] px-3 py-2 text-xs text-[var(--danger)]"
          >
            {activeError}
          </div>
        ) : null}

        {wcOpen ? (
          <div className="space-y-4">
            <div className="flex flex-col items-center gap-3">
              <div className="flex h-56 w-56 items-center justify-center bg-[#eceeeb] p-2">
                {walletConnectQrUrl ? (
                  <img
                    src={walletConnectQrUrl}
                    alt="WalletConnect QR code"
                    width={208}
                    height={208}
                    className="h-full w-full object-contain"
                  />
                ) : (
                  <span className="text-[11px] font-bold tracking-wider text-[#090b0a] uppercase">
                    GENERATING QR...
                  </span>
                )}
              </div>
              <div className="text-center text-[11px] text-[var(--fg-muted)]">
                Scan with any mobile wallet
              </div>
            </div>

            <div className="flex items-center gap-2">
              <TuiButton
                type="button"
                variant="secondary"
                disabled={!walletConnectUri}
                onClick={() => void handleCopyWcUri()}
                className="flex-1 justify-center border border-[var(--line-strong)] py-2 text-xs"
              >
                {uriCopyStatus === "copied"
                  ? "COPIED"
                  : uriCopyStatus === "failed"
                    ? "COPY FAILED"
                    : "COPY URI"}
              </TuiButton>
              {walletConnectUri ? (
                <TuiAnchor
                  variant="primary"
                  href={walletConnectUri}
                  className="flex-1 justify-center border border-[var(--accent)] bg-[var(--accent-dim)] py-2 text-xs"
                >
                  <span>OPEN WALLET</span>
                  <ArrowUpRightIcon className="h-3.5 w-3.5 shrink-0" />
                </TuiAnchor>
              ) : null}
            </div>
            <span className="sr-only" role="status">
              {uriCopyStatus === "copied"
                ? "WalletConnect URI copied"
                : uriCopyStatus === "failed"
                  ? "Copy failed"
                  : ""}
            </span>

            <div className="flex justify-start border-t border-[var(--line)] pt-4">
              <TuiButton
                type="button"
                variant="subtle"
                onClick={() => {
                  wcOpenSeqRef.current += 1;
                  setWcOpen(false);
                  setUriCopyStatus("idle");
                  cancelWalletConnect();
                }}
                className="-ml-3 px-3 py-2 text-xs"
              >
                BACK
              </TuiButton>
            </div>
          </div>
        ) : (
          <>
            {/* 1. Primary 1-wallet signless Passkey login */}
            <div className="space-y-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setLocalError(null);
                  void connectEmbedded({
                    strategy: "passkey",
                    type: hasStoredEmbeddedPasskey ? "sign-in" : "sign-up",
                  });
                }}
                className="group flex w-full cursor-pointer items-center justify-between gap-3 border border-[var(--accent)]/60 bg-[var(--accent-dim)] px-4 py-3 text-left transition-colors duration-150 hover:border-[var(--accent)] hover:bg-[color-mix(in_srgb,var(--accent)_20%,transparent)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <span className="min-w-0 space-y-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-extrabold tracking-wider text-[var(--accent)] uppercase">
                      [ PASSKEY ]
                    </span>
                    <span className="bg-[var(--accent)] px-1 text-[9px] leading-4 font-extrabold tracking-wider text-[var(--bg)] uppercase">
                      RECOMMENDED
                    </span>
                  </span>
                  <span className="block text-[11px] text-[var(--fg-muted)]">
                    FaceID / TouchID · 1-tap signless
                  </span>
                </span>
                <ArrowRightIcon
                  bold
                  className="shrink-0 text-sm text-[var(--accent)] transition-transform duration-150 group-hover:translate-x-0.5"
                />
              </button>

              {!hasStoredEmbeddedPasskey ? (
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setLocalError(null);
                      void connectEmbedded({ strategy: "passkey", type: "sign-in" });
                    }}
                    className="cursor-pointer px-1 py-1 text-[10px] font-bold tracking-wider text-[var(--fg-muted)] uppercase transition-colors hover:text-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    USE EXISTING PASSKEY →
                  </button>
                </div>
              ) : null}
            </div>

            {/* 2. Social & inline Email OTP signless login */}
            {emailStep === "idle" ? (
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setLocalError(null);
                    void connectEmbedded({ strategy: "google" });
                  }}
                  className="cursor-pointer border border-[var(--line-strong)] bg-[var(--bg)] px-2 py-2.5 text-center text-xs font-extrabold tracking-wider text-[var(--fg)] uppercase transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent-dim)] hover:text-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  GOOGLE
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setLocalError(null);
                    void connectEmbedded({ strategy: "apple" });
                  }}
                  className="cursor-pointer border border-[var(--line-strong)] bg-[var(--bg)] px-2 py-2.5 text-center text-xs font-extrabold tracking-wider text-[var(--fg)] uppercase transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent-dim)] hover:text-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  APPLE
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setLocalError(null);
                    clearWalletError();
                    setEmailStep("enter_email");
                  }}
                  className="cursor-pointer border border-[var(--line-strong)] bg-[var(--bg)] px-2 py-2.5 text-center text-xs font-extrabold tracking-wider text-[var(--fg)] uppercase transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent-dim)] hover:text-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  EMAIL
                </button>
              </div>
            ) : emailStep === "enter_email" ? (
              <form onSubmit={(e) => void handleSendCode(e)} className="space-y-3">
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@domain.com"
                  autoComplete="email"
                  disabled={busy}
                  className="w-full border border-[var(--line-strong)] bg-[var(--bg)] px-3 py-2.5 text-xs text-[var(--fg)] placeholder:text-[var(--fg-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
                <div className="flex items-center gap-2">
                  <TuiButton
                    type="button"
                    variant="subtle"
                    disabled={busy}
                    onClick={() => {
                      setLocalError(null);
                      setEmailStep("idle");
                    }}
                    className="-ml-3 shrink-0 px-3 py-2 text-xs"
                  >
                    BACK
                  </TuiButton>
                  <TuiButton
                    type="submit"
                    variant="primary"
                    disabled={busy || !email.trim()}
                    className="flex-1 justify-center border border-[var(--accent)] bg-[var(--accent-dim)] py-2 text-xs"
                  >
                    {sendingCode ? "SENDING..." : "SEND CODE"}
                  </TuiButton>
                </div>
              </form>
            ) : (
              <form onSubmit={(e) => void handleVerifyCode(e)} className="space-y-3">
                <div className="text-[11px] text-[var(--fg-muted)]">
                  Code sent to {email.trim()}
                </div>
                <input
                  type="text"
                  inputMode="numeric"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="6-digit code"
                  autoComplete="one-time-code"
                  disabled={busy}
                  className="w-full border border-[var(--line-strong)] bg-[var(--bg)] px-3 py-2.5 text-xs tracking-widest text-[var(--fg)] tabular-nums placeholder:tracking-normal placeholder:text-[var(--fg-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
                <div className="flex items-center gap-2">
                  <TuiButton
                    type="button"
                    variant="subtle"
                    disabled={busy}
                    onClick={() => {
                      setLocalError(null);
                      setCode("");
                      setEmailStep("enter_email");
                    }}
                    className="-ml-3 shrink-0 px-3 py-2 text-xs"
                  >
                    BACK
                  </TuiButton>
                  <TuiButton
                    type="submit"
                    variant="primary"
                    disabled={busy || !code.trim()}
                    className="flex-1 justify-center border border-[var(--accent)] bg-[var(--accent-dim)] py-2 text-xs"
                  >
                    {connecting ? "SIGNING IN..." : "VERIFY"}
                  </TuiButton>
                </div>
              </form>
            )}

            {/* 3. External wallets: detected browser extensions + always-available WalletConnect QR */}
            <div className="space-y-2 border-t border-[var(--line)] pt-4">
              {availableWallets.map((wallet) => (
                <button
                  key={wallet.id}
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setLocalError(null);
                    void connectWith(wallet.id);
                  }}
                  className="group flex w-full cursor-pointer items-center justify-between gap-3 border border-[var(--line-strong)] bg-[var(--bg)] px-4 py-3 text-left transition-colors duration-150 hover:border-[var(--accent)] hover:bg-[var(--accent-dim)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <span className="min-w-0 space-y-1">
                    <span className="block truncate text-xs font-extrabold tracking-wider text-[var(--fg)] uppercase group-hover:text-[var(--accent)]">
                      [ {wallet.name} ]
                    </span>
                    <span className="block text-[11px] text-[var(--fg-muted)]">Browser wallet</span>
                  </span>
                  <ArrowRightIcon
                    bold
                    className="shrink-0 text-sm text-[var(--fg-muted)] transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-[var(--accent)]"
                  />
                </button>
              ))}

              <button
                type="button"
                disabled={busy}
                onClick={() => void handleOpenWalletConnect()}
                className="group flex w-full cursor-pointer items-center justify-between gap-3 border border-[var(--line-strong)] bg-[var(--bg)] px-4 py-3 text-left transition-colors duration-150 hover:border-[var(--accent)] hover:bg-[var(--accent-dim)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <span className="min-w-0 space-y-1">
                  <span className="block truncate text-xs font-extrabold tracking-wider text-[var(--fg)] uppercase group-hover:text-[var(--accent)]">
                    [ WALLETCONNECT ]
                  </span>
                  <span className="block text-[11px] text-[var(--fg-muted)]">
                    Scan QR with mobile wallet
                  </span>
                </span>
                <ArrowRightIcon
                  bold
                  className="shrink-0 text-sm text-[var(--fg-muted)] transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-[var(--accent)]"
                />
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
