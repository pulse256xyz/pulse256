import { useEffect, useMemo, useRef, useState } from "react";
import { isAddress } from "viem";
import {
  APP_CONFIG,
  executeContractWrite,
  isEthBalanceInsufficient,
  PULSE_TOKEN_ABI,
  parsePositiveWeiInput,
} from "../lib/contracts";
import { formatUserError } from "../lib/format";
import { useProtocol } from "../lib/wallet";
import { pushToast } from "./Toast";
import { TuiButton } from "./TuiAction";
import { TuiCollapse } from "./TuiCollapse";

export function DirectMinerTransfer() {
  const {
    address,
    connecting,
    connect,
    ensureTargetChain,
    publicClient,
    walletClient,
    minerStatus,
    waitForTx,
  } = useProtocol();
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState("");
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const prevAddressRef = useRef(address);

  const isMiner = Boolean(minerStatus?.onChain?.isMiner);
  const pulseBalanceWei = BigInt(minerStatus?.onChain?.balance ?? "0");
  const parsedAmountWei = useMemo(() => parsePositiveWeiInput(amount), [amount]);
  const insufficientBalance = isEthBalanceInsufficient(
    Boolean(address),
    parsedAmountWei,
    minerStatus ? pulseBalanceWei : null,
  );

  useEffect(() => {
    if (prevAddressRef.current !== address) {
      prevAddressRef.current = address;
      setAmount("");
      setMessage(null);
    }
  }, [address]);

  useEffect(() => {
    if (message !== "Confirmed.") return;
    const id = window.setTimeout(() => setMessage(null), 2500);
    return () => window.clearTimeout(id);
  }, [message]);

  const send = async () => {
    if (!address) {
      void connect();
      return;
    }
    const recipient = target.trim();
    if (!isAddress(recipient)) {
      setMessage("Enter a valid Miner address.");
      return;
    }
    const amountWei = parsePositiveWeiInput(amount);
    if (amountWei <= 0n) {
      setMessage("Enter a positive PULSE amount.");
      return;
    }
    if (isEthBalanceInsufficient(true, amountWei, minerStatus ? pulseBalanceWei : null)) {
      setMessage("Insufficient PULSE balance.");
      return;
    }
    if (!walletClient || busy) return;
    setBusy(true);
    setMessage("Submitting...");
    try {
      if (!(await ensureTargetChain())) {
        setMessage(null);
        return;
      }
      const hash = await executeContractWrite(publicClient, walletClient, {
        address: APP_CONFIG.pulseTokenAddress,
        abi: PULSE_TOKEN_ABI,
        functionName: "transfer",
        args: [recipient, amountWei],
        account: address,
      });
      await waitForTx(hash);
      setAmount("");
      setMessage("Confirmed.");
      pushToast("success", "PULSE sent to Miner.");
    } catch (error) {
      const msg = formatUserError(error, "Transfer failed.");
      setMessage(msg);
      pushToast("error", msg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="border-t border-[var(--line)] pt-4">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full cursor-pointer items-baseline justify-between gap-2 text-left text-[11px] font-bold tracking-wider text-[var(--fg-muted)] transition-colors hover:text-[var(--accent)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent)] sm:text-xs"
      >
        <span>DIRECT SEND TO MINER (5% / 4.5% FEE)</span>
        <span aria-hidden="true" className="shrink-0 text-[var(--accent)]">
          {open ? "[-]" : "[+]"}
        </span>
      </button>

      <TuiCollapse open={open}>
        <div className="mt-4 space-y-4">
          <p className="text-xs leading-relaxed text-[var(--fg-muted)]">
            Send Trader PULSE directly into any Miner address. 5% entry fee applies automatically
            (4.5% if recipient has a referrer); added Hash-Power activates next UTC day.
          </p>
          <div className="grid gap-3 sm:grid-cols-[1fr_11rem_auto]">
            <input
              aria-label="Miner wallet address"
              autoComplete="off"
              placeholder="Miner address (0x...)"
              value={target}
              onChange={(event) => setTarget(event.target.value)}
              className="min-w-0 border border-[var(--line-strong)] bg-[var(--surface)] px-3 py-2.5 text-xs text-[var(--fg)] focus:border-[var(--accent)] focus:outline-none"
            />
            <input
              aria-label="PULSE amount"
              inputMode="decimal"
              placeholder="PULSE amount"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              className="min-w-0 border border-[var(--line-strong)] bg-[var(--surface)] px-3 py-2.5 text-xs text-[var(--fg)] focus:border-[var(--accent)] focus:outline-none"
            />
            <TuiButton
              variant="secondary"
              disabled={
                Boolean(address && isMiner) ||
                insufficientBalance ||
                busy ||
                connecting ||
                (Boolean(address) && (!target.trim() || !amount.trim()))
              }
              onClick={() => void send()}
              className="w-full text-xs sm:w-auto"
            >
              {busy ? "SENDING..." : insufficientBalance ? "LOW PULSE" : "SEND PULSE"}
            </TuiButton>
          </div>
          {address && isMiner ? (
            <p className="text-[11px] text-[var(--fg-muted)]">
              Connected wallet is locked in Miner Mode. Send from a Trader wallet.
            </p>
          ) : null}
          {message ? (
            <p className="text-xs text-[var(--fg-muted)]" role="status">
              {message}
            </p>
          ) : null}
        </div>
      </TuiCollapse>
    </div>
  );
}
