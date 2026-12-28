import { type ReactNode, useEffect, useMemo, useState } from "react";
import { backupSecretWithPasskeyPrf, type GeneratedSecret, generateSecret256 } from "../lib/secret";
import { Modal } from "./Modal";
import { pushToast } from "./Toast";
import { TuiButton } from "./TuiAction";
import { ArrowRightIcon } from "./TuiIcons";

interface SecretBackupModalProps {
  open: boolean;
  address: string;
  actionLabel: string;
  summaryNote?: ReactNode;
  confirmDisabled?: boolean;
  onClose: () => void;
  onConfirmed: (secret: GeneratedSecret) => void;
}

/** Picks 1 deterministic token index in [0..15] from secretHex using an unsigned 32-bit shift. */
export function selectQuizIndex(secretHex: string): number {
  const seed = Number.parseInt(secretHex.slice(2, 10), 16) >>> 0;
  return seed % 16;
}

/**
 * Compact 2-step Secret S backup flow (Threat #4 defense):
 * 1. Fits in 1 mobile screen with zero scrolling: copy/download the single 16-word recovery phrase
 *    (public vault hash H(S) is omitted from UI/clipboard so users can never paste H(S) by mistake).
 * 2. Quick 1-word check before submitting joinGenesis, switchToMiner, or executeRescue.
 */
export function SecretBackupModal({
  open,
  address,
  actionLabel,
  summaryNote,
  confirmDisabled = false,
  onClose,
  onConfirmed,
}: SecretBackupModalProps) {
  const [secret, setSecret] = useState<GeneratedSecret>(() => generateSecret256());
  const [copied, setCopied] = useState(false);
  const [savedOffline, setSavedOffline] = useState(false);
  const [prfStatus, setPrfStatus] = useState<string | null>(null);
  const [prfSaved, setPrfSaved] = useState(false);
  const [prfBusy, setPrfBusy] = useState(false);
  const [step, setStep] = useState<"save" | "verify">("save");
  const [answer, setAnswer] = useState("");
  const [verifyError, setVerifyError] = useState<string | null>(null);

  const hasWebAuthn =
    typeof window !== "undefined" && Boolean(window.PublicKeyCredential && navigator.credentials);

  const quizIndex = useMemo(() => selectQuizIndex(secret.secretHex), [secret.secretHex]);

  useEffect(() => {
    if (open) {
      setSecret(generateSecret256());
      setCopied(false);
      setSavedOffline(false);
      setPrfStatus(null);
      setPrfSaved(false);
      setPrfBusy(false);
      setStep("save");
      setAnswer("");
      setVerifyError(null);
    }
  }, [open]);

  const handleCopy = async () => {
    try {
      // Copy ONLY the clean 16-word phrase so pasting directly into Switch to Trader works immediately
      await navigator.clipboard.writeText(secret.phrase);
      setCopied(true);
      setSavedOffline(true);
      pushToast("success", "16-word secret copied — store it offline.");
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard API may be blocked in restricted WebViews — still let user proceed after saving manually
      setSavedOffline(true);
      pushToast("info", "Save or download the 16-word phrase before continuing.");
    }
  };

  const handleDownload = () => {
    const text = [
      "PULSE256 ($PULSE) — SECRET RECOVERY PHRASE",
      "WARNING: Losing this phrase permanently locks your Miner PULSE (zero protocol recovery).",
      "",
      `16-TOKEN RECOVERY PHRASE: ${secret.phrase}`,
      "",
      `Wallet: ${address}`,
      `Public Vault Hash (on-chain lock only — do NOT paste to exit): ${secret.vaultHash}`,
    ].join("\n");
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `pulse256-secret-${secret.vaultHash.slice(2, 10)}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setSavedOffline(true);
    pushToast("success", "Backup .txt downloaded.");
  };

  const handlePrfBackup = async () => {
    setPrfBusy(true);
    const res = await backupSecretWithPasskeyPrf({
      address,
      secretHex: secret.secretHex,
      vaultHash: secret.vaultHash,
    });
    setPrfSaved(res.ok);
    setPrfStatus(
      res.ok
        ? "Passkey vault sealed on this device."
        : "Passkey unavailable in this browser — offline phrase works everywhere.",
    );
    setPrfBusy(false);
  };

  const handlePrimarySaveStep = async () => {
    if (!savedOffline && !prfSaved) {
      await handleCopy();
      return;
    }
    setStep("verify");
  };

  const handleVerifySubmit = () => {
    const expected = secret.tokens[quizIndex]?.toLowerCase() ?? "";
    const got = answer.trim().toLowerCase();
    if (got !== expected) {
      setVerifyError(`Word #${quizIndex + 1} does not match. Check your backup and retry.`);
      return;
    }
    setVerifyError(null);
    onConfirmed(secret);
  };

  const readyToVerify = savedOffline || prfSaved;
  const quizSlotLabel = String(quizIndex + 1).padStart(2, "0");

  return (
    <Modal open={open} title="SEAL SECRET S" onClose={onClose} maxWidthClass="max-w-lg">
      {step === "save" ? (
        <div className="space-y-3 sm:space-y-4">
          {summaryNote ? (
            <div className="border border-[var(--accent)]/40 bg-[var(--accent-dim)] px-2.5 py-2 text-[11px] leading-snug text-[var(--fg)] sm:px-3 sm:text-xs">
              {summaryNote}
            </div>
          ) : null}

          <p className="text-[11px] leading-snug text-[var(--fg-muted)] sm:text-xs">
            Save these 16 words offline — needed to exit Miner Mode or rescue funds.
          </p>

          {/* Compact 4x4 grid fits all 16 tokens + action buttons above the fold on 375px phones */}
          <div className="grid grid-cols-4 gap-1 sm:gap-1.5">
            {secret.tokens.map((tok, i) => {
              const slotNum = i + 1;
              return (
                <div
                  key={`token-slot-${slotNum}`}
                  className="flex items-baseline justify-between gap-1 bg-[var(--bg)] px-1.5 py-1.5 sm:px-2 sm:py-2"
                >
                  <span className="shrink-0 text-[9px] text-[var(--fg-muted)] tabular-nums sm:text-[10px]">
                    {String(slotNum).padStart(2, "0")}
                  </span>
                  <span className="truncate text-[10px] font-semibold text-[var(--fg)] sm:text-xs">
                    {tok}
                  </span>
                </div>
              );
            })}
          </div>

          {/* Offline Save Controls — equal flex row on mobile */}
          <div className="flex items-center gap-2">
            <TuiButton
              variant="secondary"
              onClick={() => void handleCopy()}
              className="flex-1 justify-center border border-[var(--line-strong)] py-2 text-xs sm:flex-none sm:px-3"
            >
              {copied ? "COPIED" : "COPY PHRASE"}
            </TuiButton>
            <TuiButton
              variant="secondary"
              onClick={handleDownload}
              className="flex-1 justify-center border border-[var(--line-strong)] py-2 text-xs sm:flex-none sm:px-3"
            >
              SAVE .TXT
            </TuiButton>
          </div>

          {/* Optional Passkey PRF convenience backup — never blocks wallet in-app browsers */}
          {hasWebAuthn ? (
            <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
              <TuiButton
                variant="subtle"
                disabled={prfBusy || prfSaved}
                onClick={() => void handlePrfBackup()}
                className="-ml-1 px-1 py-0.5 text-[11px]"
              >
                {prfBusy
                  ? "SEALING PASSKEY..."
                  : prfSaved
                    ? "✓ PASSKEY SEALED"
                    : "+ PASSKEY VAULT (OPTIONAL)"}
              </TuiButton>
              {prfStatus ? <span className="text-[var(--fg-muted)]">{prfStatus}</span> : null}
            </div>
          ) : null}

          {/* Single unmistakable primary Next CTA */}
          <div>
            <TuiButton
              variant="primary"
              disabled={prfBusy}
              onClick={() => void handlePrimarySaveStep()}
              className="w-full justify-center border border-[var(--accent)] bg-[var(--accent-dim)] py-2.5 text-xs sm:text-sm"
            >
              <span>{readyToVerify ? "NEXT · VERIFY 1 WORD" : "COPY PHRASE TO CONTINUE"}</span>
              {readyToVerify ? <ArrowRightIcon bold /> : null}
            </TuiButton>
          </div>
        </div>
      ) : (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            handleVerifySubmit();
          }}
        >
          <p className="text-xs leading-relaxed text-[var(--fg-muted)]">
            Enter word <strong className="text-[var(--accent)]">#{quizSlotLabel}</strong> from your
            saved phrase to confirm backup before signing.
          </p>

          <label className="block space-y-1.5">
            <span className="text-xs font-semibold text-[var(--fg-muted)]">
              TOKEN #{quizSlotLabel}
            </span>
            <input
              type="text"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder="word-xx"
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              className="w-full border border-[var(--line-strong)] bg-[var(--bg)] px-3 py-2.5 text-sm text-[var(--fg)] transition-colors focus:border-[var(--accent)] focus:outline-none sm:text-xs"
            />
          </label>

          {verifyError ? <p className="text-xs text-[var(--danger)]">{verifyError}</p> : null}

          <div className="flex items-center justify-between gap-3 pt-1">
            <TuiButton
              variant="subtle"
              onClick={() => setStep("save")}
              className="-ml-2 shrink-0 px-2 py-2 text-xs"
            >
              BACK
            </TuiButton>
            <TuiButton
              type="submit"
              variant="primary"
              disabled={confirmDisabled}
              className="flex-1 justify-center border border-[var(--accent)] bg-[var(--accent-dim)] py-2.5 text-xs sm:flex-none sm:px-4"
            >
              {actionLabel}
            </TuiButton>
          </div>
        </form>
      )}
    </Modal>
  );
}
