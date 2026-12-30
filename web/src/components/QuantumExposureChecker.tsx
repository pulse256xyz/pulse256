import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import { useLocation } from "react-router";
import { shortenAddress } from "../lib/format";
import {
  buildExposureCheckUrl,
  buildExposureShareUrl,
  checkWalletQuantumExposure,
  parseCheckInput,
  type WalletExposureResult,
} from "../lib/quantumCheck";
import { useProtocol } from "../lib/wallet";
import { TuiAnchor, TuiButton } from "./TuiAction";
import { ArrowUpRightIcon, LockIcon, ShieldIcon } from "./TuiIcons";

const EXAMPLE_TARGET = "vitalik.eth";

export function QuantumExposureChecker({ onJumpToGenesis }: { onJumpToGenesis: () => void }) {
  const { address } = useProtocol();
  const location = useLocation();
  const inputId = useId();
  const errorId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [query, setQuery] = useState("");
  const [touched, setTouched] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<WalletExposureResult | null>(null);
  const [copied, setCopied] = useState(false);

  const runCheck = useCallback(async (raw: string) => {
    const trimmed = raw.trim();
    const parsed = parseCheckInput(trimmed);
    if (parsed.kind === "invalid") {
      setTouched(true);
      setError("Enter a valid 0x address or .eth name.");
      setResult(null);
      inputRef.current?.focus();
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setQuery(trimmed);
    setTouched(false);
    setError(null);
    setChecking(true);
    try {
      const next = await checkWalletQuantumExposure(trimmed, controller.signal);
      if (controller.signal.aborted) return;
      setResult(next);
    } catch (err) {
      if (controller.signal.aborted) return;
      setResult(null);
      setError(err instanceof Error ? err.message : "Could not check wallet right now.");
    } finally {
      if (!controller.signal.aborted) setChecking(false);
    }
  }, []);

  // Auto-run when arriving via a shared link such as /?check=vitalik.eth#check
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const initial = params.get("check") || params.get("addr");
    if (initial && parseCheckInput(initial).kind !== "invalid") {
      void runCheck(initial);
    }
    return () => abortRef.current?.abort();
  }, [location.search, runCheck]);

  const trimmed = query.trim();
  const formatInvalid =
    touched && trimmed.length > 0 && parseCheckInput(trimmed).kind === "invalid";
  const visibleError = error ?? (formatInvalid ? "Enter a valid 0x address or .eth name." : null);

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void runCheck(query);
  };

  const handleCopyResultLink = async () => {
    if (!result) return;
    try {
      const origin =
        typeof window !== "undefined" ? window.location.origin : "https://pulse256.xyz";
      await navigator.clipboard.writeText(
        buildExposureCheckUrl(result.ensName ?? result.address, origin),
      );
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  return (
    <section id="check" className="scroll-mt-20 border-t border-[var(--line)] pt-12">
      <div className="tui-panel space-y-6 px-3 py-6 sm:px-8 sm:py-8">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-base font-extrabold tracking-tight text-[var(--fg)] sm:text-xl">
            <ShieldIcon className="h-[18px] w-[18px] text-[var(--accent)]" />
            <span>
              QUANTUM <span className="text-[var(--accent)]">EXPOSURE CHECK</span>
            </span>
          </h2>
          <span className="text-[11px] font-semibold tracking-wider text-[var(--fg-muted)]">
            ETH + BASE · CLIENT-SIDE RPC
          </span>
        </div>

        <form onSubmit={handleSubmit} noValidate className="space-y-3">
          <label htmlFor={inputId} className="sr-only">
            Ethereum or Base wallet address or ENS name
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              ref={inputRef}
              id={inputId}
              type="text"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                if (error) setError(null);
              }}
              onBlur={() => {
                if (query.trim().length > 0) setTouched(true);
              }}
              placeholder="0x... or vitalik.eth"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              aria-invalid={visibleError ? "true" : "false"}
              aria-describedby={visibleError ? errorId : undefined}
              className={`min-w-0 flex-1 border bg-[var(--bg)] px-3.5 py-2.5 text-xs text-[var(--fg)] placeholder:text-[var(--fg-muted)]/60 transition-colors focus:outline-none sm:text-sm ${
                visibleError
                  ? "border-[var(--danger)] focus:border-[var(--danger)]"
                  : "border-[var(--line-strong)] focus:border-[var(--accent)]"
              }`}
            />
            <TuiButton
              type="submit"
              variant="primary"
              disabled={checking}
              className="w-full justify-center border border-[var(--accent)] bg-[var(--accent-dim)] px-5 py-2.5 text-xs sm:w-auto sm:text-sm"
            >
              {checking ? "CHECKING..." : "CHECK WALLET"}
            </TuiButton>
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[var(--fg-muted)]">
            {address ? (
              <button
                type="button"
                onClick={() => void runCheck(address)}
                className="cursor-pointer font-semibold text-[var(--accent)] underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent)]"
              >
                USE CONNECTED ({shortenAddress(address)})
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => void runCheck(EXAMPLE_TARGET)}
              className="cursor-pointer underline-offset-4 transition-colors hover:text-[var(--fg)] hover:underline focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent)]"
            >
              TRY {EXAMPLE_TARGET}
            </button>
          </div>

          {visibleError ? (
            <p id={errorId} role="alert" className="text-xs font-semibold text-[var(--danger)]">
              Error: {visibleError}
            </p>
          ) : null}
        </form>

        <div
          aria-live="polite"
          className={result ? "space-y-5 border-t border-[var(--line)] pt-5" : ""}
        >
          {result ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1.5 border px-2.5 py-1 text-xs font-extrabold tracking-wider ${
                      result.status === "exposed"
                        ? "border-[var(--danger)]/60 bg-[var(--danger-dim)] text-[var(--danger)]"
                        : result.status === "hidden"
                          ? "border-[var(--accent)]/60 bg-[var(--accent-dim)] text-[var(--accent)]"
                          : "border-[var(--line-strong)] bg-[var(--surface-elevated)] text-[var(--fg)]"
                    }`}
                  >
                    {result.status === "exposed"
                      ? "■ PUBLIC KEY EXPOSED"
                      : result.status === "hidden"
                        ? "■ PUBLIC KEY HIDDEN"
                        : "■ SMART CONTRACT"}
                  </span>

                  {result.ethEip7702 || result.baseEip7702 ? (
                    <span className="inline-flex items-center border border-[var(--line-strong)] px-2 py-1 text-[11px] font-bold tracking-wider text-[var(--fg-muted)]">
                      EIP-7702 EOA
                    </span>
                  ) : null}

                  {result.isPulseMiner ? (
                    <span className="inline-flex items-center gap-1 border border-[var(--accent)]/60 bg-[var(--accent-dim)] px-2.5 py-1 text-xs font-bold tracking-wider text-[var(--accent)]">
                      <LockIcon className="h-3.5 w-3.5" />
                      <span>PULSE256 KECCAK-256 SEALED</span>
                    </span>
                  ) : null}
                </div>

                <span className="text-xs text-[var(--fg-muted)] tabular-nums">
                  {result.ensName ? `${result.ensName} · ` : ""}
                  {shortenAddress(result.address)}
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2 border-y border-[var(--line)] py-4 text-center sm:gap-6">
                <div className="space-y-1">
                  <div className="text-[11px] font-semibold tracking-wider text-[var(--fg-muted)]">
                    ETH TXS
                  </div>
                  <div className="text-sm font-extrabold text-[var(--fg)] tabular-nums sm:text-xl">
                    {result.ethIsContract ? "CONTRACT" : result.ethNonce.toLocaleString("en-US")}
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="text-[11px] font-semibold tracking-wider text-[var(--fg-muted)]">
                    BASE TXS
                  </div>
                  <div className="text-sm font-extrabold text-[var(--fg)] tabular-nums sm:text-xl">
                    {result.baseIsContract ? "CONTRACT" : result.baseNonce.toLocaleString("en-US")}
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="text-[11px] font-semibold tracking-wider text-[var(--fg-muted)]">
                    SECP256K1 KEY
                  </div>
                  <div
                    className={`text-sm font-extrabold sm:text-xl ${
                      result.status === "exposed"
                        ? "text-[var(--danger)]"
                        : result.status === "hidden"
                          ? "text-[var(--accent)]"
                          : "text-[var(--fg)]"
                    }`}
                  >
                    {result.status === "exposed"
                      ? "RECOVERABLE"
                      : result.status === "hidden"
                        ? "HASH-HIDDEN"
                        : "NO EOA KEY"}
                  </div>
                </div>
              </div>

              <p className="text-xs leading-relaxed text-[var(--fg-muted)]">
                {result.status === "exposed"
                  ? result.isPulseMiner
                    ? "Your EOA secp256k1 public key is permanently recoverable on-chain, but your PULSE256 Miner vault stays sealed behind off-chain Keccak-256(S)."
                    : "At least one outgoing signature already revealed this wallet's raw secp256k1 public key permanently across all EVM chains. PULSE256 Miner Mode adds an off-chain Keccak-256(S) vault lock on Base."
                  : result.status === "contract"
                    ? "Contract bytecode has no direct EOA secp256k1 key. Check the owner or signer EOA addresses that control this wallet."
                    : "Zero outgoing transactions detected on Ethereum and Base. The public key stays hidden behind its address hash until your first outgoing spend."}
              </p>

              <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                <TuiButton
                  variant="primary"
                  onClick={onJumpToGenesis}
                  className="flex-1 justify-center border border-[var(--accent)] bg-[var(--accent-dim)] px-4 py-2 text-xs sm:flex-none"
                >
                  SEAL IN GENESIS · 0% FEE
                </TuiButton>
                <TuiAnchor
                  variant="secondary"
                  href={buildExposureShareUrl(result)}
                  target="_blank"
                  rel="noreferrer"
                  className="flex-1 justify-center border border-[var(--line-strong)] px-3.5 py-2 text-xs sm:flex-none"
                >
                  <span>SHARE ON X</span>
                  <ArrowUpRightIcon className="h-3.5 w-3.5 shrink-0" />
                </TuiAnchor>
                <TuiButton
                  variant="subtle"
                  onClick={() => void handleCopyResultLink()}
                  className="px-3 py-2 text-xs"
                >
                  {copied ? "COPIED" : "COPY LINK"}
                </TuiButton>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </section>
  );
}
