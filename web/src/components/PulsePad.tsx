import { useEffect, useRef, useState } from "react";
import type { Address, Hex } from "viem";
import { APP_CONFIG, executeContractWrite, PULSE_TOKEN_ABI } from "../lib/contracts";
import { formatUserError } from "../lib/format";
import { type PoWProgress, solvePulsePoW } from "../lib/pow";
import { useProtocol } from "../lib/wallet";
import { pushToast } from "./Toast";
import { TuiButton } from "./TuiAction";
import { FingerprintIcon } from "./TuiIcons";

interface PulsePadProps {
  address: Address | null;
  disabled?: boolean;
  lockedPreGenesis?: boolean;
  onSuccess: (message: string) => void;
}

const PULSE_CELLS = Array.from({ length: 24 }, (_, i) => i);

/**
 * Pure 100% on-chain ~2s Keccak-256 PoW daily Human Pulse pad with tactile Fingerprint press
 * affordance and live CRT hash counter. Clicking while disconnected prompts wallet connection.
 */
export function PulsePad({ address, disabled, lockedPreGenesis, onSuccess }: PulsePadProps) {
  const {
    connecting,
    connect,
    ensureTargetChain,
    publicClient,
    walletClient,
    telemetry,
    waitForTx,
  } = useProtocol();
  const [phase, setPhase] = useState<"idle" | "mining" | "submitting">("idle");
  const [progress, setProgress] = useState<PoWProgress | null>(null);
  const [solvedHash, setSolvedHash] = useState<Hex | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const checkingChainRef = useRef(false);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const handleCancel = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setPhase("idle");
    setProgress(null);
    setSolvedHash(null);
    setStatus(null);
  };

  const handleRunPoW = async () => {
    if (lockedPreGenesis) return;
    if (!address) {
      void connect();
      return;
    }
    if (disabled || phase !== "idle" || checkingChainRef.current || !walletClient) return;
    checkingChainRef.current = true;
    try {
      if (!(await ensureTargetChain())) return;
    } finally {
      checkingChainRef.current = false;
    }
    setError(null);
    setSolvedHash(null);
    setPhase("mining");
    setProgress({
      attempts: 0,
      elapsedMs: 0,
      latestHash: "0x0000000000000000000000000000000000000000000000000000000000000000",
      latestNonce: 0n,
      hashesPerSec: 0,
    });
    setStatus("Mining...");

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const [powTarget, currentEpoch] = await Promise.all([
        publicClient.readContract({
          address: APP_CONFIG.pulseTokenAddress,
          abi: PULSE_TOKEN_ABI,
          functionName: "powTarget",
        }),
        publicClient.readContract({
          address: APP_CONFIG.pulseTokenAddress,
          abi: PULSE_TOKEN_ABI,
          functionName: "currentEpoch",
        }),
      ]);

      const solved = await solvePulsePoW({
        chainId: BigInt(telemetry.chainId),
        tokenAddress: APP_CONFIG.pulseTokenAddress,
        minerAddress: address,
        epoch: currentEpoch,
        powTarget,
        signal: controller.signal,
        onProgress: (p) => setProgress(p),
      });

      setSolvedHash(solved.hash);
      setProgress({
        attempts: solved.attempts,
        elapsedMs: solved.elapsedMs,
        latestHash: solved.hash,
        latestNonce: solved.nonce,
        hashesPerSec: Math.round((solved.attempts * 1000) / Math.max(1, solved.elapsedMs)),
      });
      setPhase("submitting");
      setStatus("Submitting...");

      const hash = await executeContractWrite(publicClient, walletClient, {
        address: APP_CONFIG.pulseTokenAddress,
        abi: PULSE_TOKEN_ABI,
        functionName: "pulse",
        args: [solved.nonce],
        account: address,
      });
      await waitForTx(hash);
      setPhase("idle");
      setProgress(null);
      setStatus(null);
      onSuccess("Confirmed.");
      pushToast("success", "Daily Human Pulse confirmed.");
    } catch (err) {
      setPhase("idle");
      setProgress(null);
      setStatus(null);
      if (err instanceof Error && err.message === "PoW cancelled") return;
      const msg = formatUserError(err, "Human Pulse failed — retry.");
      setError(msg);
      pushToast("error", msg);
    }
  };

  const activePulseHead = progress ? Math.floor(progress.attempts / 2048) % PULSE_CELLS.length : 0;
  const isDisabled = Boolean(lockedPreGenesis) || Boolean(address && disabled) || connecting;
  const isReady = !isDisabled;

  return (
    <div className="space-y-3">
      {phase === "idle" ? (
        <button
          type="button"
          disabled={isDisabled}
          onClick={() => void handleRunPoW()}
          aria-label={connecting ? "Connecting wallet" : "Tap to run daily Human Pulse"}
          className={`tui-pulse-pad group relative flex w-full cursor-pointer flex-col items-center justify-center gap-1.5 border px-4 py-3 text-center transition-colors duration-150 focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-45 ${
            isReady
              ? "border-[var(--accent)] bg-[var(--accent-dim)] hover:bg-[color-mix(in_srgb,var(--accent)_20%,var(--surface))]"
              : "border-[var(--line)] bg-[var(--surface)]"
          }`}
        >
          {/* Borderless centered fingerprint glyph merged cleanly into the pad surface */}
          <FingerprintIcon
            animated={isReady}
            className={`h-9 w-9 shrink-0 transition-transform duration-150 group-active:scale-[0.95] ${
              isReady ? "text-[var(--accent)]" : "text-[var(--fg-muted)]"
            }`}
          />

          {/* Tight CTA + caption stack directly underneath fingerprint (zero nested boxes) */}
          <span className="flex max-w-full flex-col items-center gap-1">
            <span
              className={`inline-flex max-w-full items-center gap-1.5 text-sm leading-none font-extrabold tracking-[0.1em] whitespace-nowrap transition-colors duration-150 sm:text-base ${
                isReady ? "text-[var(--accent)]" : "text-[var(--fg-muted)]"
              }`}
            >
              <span
                aria-hidden="true"
                className="tui-bracket tui-bracket-l inline-block transition-transform duration-200"
              >
                [
              </span>
              <span className="tui-pulse-cta-label">
                {connecting
                  ? "CONNECTING..."
                  : lockedPreGenesis
                    ? "OPENS POST-GENESIS"
                    : "PULSE TO MINE"}
              </span>
              <span
                aria-hidden="true"
                className="tui-bracket tui-bracket-r inline-block transition-transform duration-200"
              >
                ]
              </span>
            </span>

            <span className="block max-w-full truncate text-[10px] leading-tight whitespace-nowrap text-[var(--fg-muted)] sm:text-[11px]">
              1 tap/UTC day · ~2s Keccak-256
            </span>
          </span>
        </button>
      ) : (
        <div className="tui-page-enter space-y-4 border border-[var(--accent)] bg-[var(--surface)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-2 text-[11px] font-bold tracking-wider text-[var(--accent)] uppercase">
              <span className="tui-pow-beacon inline-block h-2 w-2 bg-[var(--accent)]" />
              {phase === "mining" ? "MINING KECCAK-256 PULSE..." : "PROOF LOCKED · CONFIRMING..."}
            </span>
            {phase === "mining" ? (
              <TuiButton variant="subtle" onClick={handleCancel} className="py-0.5 text-[11px]">
                CANCEL
              </TuiButton>
            ) : null}
          </div>

          <div className="overflow-hidden border-y border-[var(--line)] py-2.5">
            <div className="text-[10px] font-semibold tracking-wider text-[var(--fg-muted)]">
              {solvedHash ? "WINNING KECCAK-256 DIGEST" : "LIVE KECCAK-256 STREAM"}
            </div>
            <div className="mt-1 truncate text-xs font-bold tracking-wider text-[var(--accent)]">
              {solvedHash ?? progress?.latestHash}
            </div>
          </div>

          <div className="grid grid-cols-24 gap-1" aria-hidden="true">
            {PULSE_CELLS.map((cell) => {
              const dist = Math.abs(cell - activePulseHead);
              const lit = phase === "submitting" || dist <= 2;
              const trail = phase === "mining" && dist > 2 && dist <= 5;
              return (
                <span
                  key={cell}
                  className={`h-2 transition-colors duration-75 ${
                    lit
                      ? "bg-[var(--accent)]"
                      : trail
                        ? "bg-[var(--accent)]/40"
                        : "bg-[var(--line)]"
                  }`}
                />
              );
            })}
          </div>

          <div className="grid grid-cols-2 gap-2 text-[11px] text-[var(--fg-muted)]">
            <span>
              HASHES:{" "}
              <strong className="text-[var(--fg)] tabular-nums">
                {(progress?.attempts ?? 0).toLocaleString("en-US")}
              </strong>
            </span>
            <span>
              RATE:{" "}
              <strong className="text-[var(--accent)] tabular-nums">
                {((progress?.hashesPerSec ?? 0) / 1000).toFixed(1)} kH/s
              </strong>
            </span>
            <span>
              NONCE:{" "}
              <strong className="text-[var(--fg)] tabular-nums">
                {(progress?.latestNonce ?? 0n).toString()}
              </strong>
            </span>
            <span>
              TIME:{" "}
              <strong className="text-[var(--fg)] tabular-nums">
                {((progress?.elapsedMs ?? 0) / 1000).toFixed(2)}s
              </strong>
            </span>
          </div>
        </div>
      )}

      {status ? <p className="text-xs text-[var(--accent)]">{status}</p> : null}
      {error ? <p className="text-xs text-[var(--danger)]">{error}</p> : null}
    </div>
  );
}
