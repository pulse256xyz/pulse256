import { useEffect, useRef, useState } from "react";
import { type Address, type Hex, isAddress } from "viem";
import {
  APP_CONFIG,
  executeContractWrite,
  isDeployedAddress,
  PULSE_TOKEN_ABI,
} from "../lib/contracts";
import { computeRescueWindowState, formatUserError, RESCUE_EXPIRY_BLOCKS } from "../lib/format";
import {
  computeRescueCommit,
  type GeneratedSecret,
  listEncryptedBackupsForAddress,
  matchesVaultHash,
  parseSecretInput,
  restoreSecretWithPasskeyPrf,
} from "../lib/secret";
import { useProtocol } from "../lib/wallet";
import { SecretBackupModal } from "./SecretBackupModal";
import { TuiButton } from "./TuiAction";
import { TuiCollapse } from "./TuiCollapse";

const ZERO_BYTES32 = "0x0000000000000000000000000000000000000000000000000000000000000000";

interface QuantumRescueDrawerProps {
  onSuccess: (message: string) => void;
  onError: (message: string) => void;
}

/** Low-frequency emergency recovery folded cleanly out of daily Pulse flow. */
export function QuantumRescueDrawer({ onSuccess, onError }: QuantumRescueDrawerProps) {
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
  const [rescueOldAddr, setRescueOldAddr] = useState("");
  const [rescueOldSecret, setRescueOldSecret] = useState("");
  const [rescueCommitBlock, setRescueCommitBlock] = useState<bigint>(0n);
  const [currentBlock, setCurrentBlock] = useState<bigint>(0n);
  const [backupOpen, setBackupOpen] = useState(false);
  const [busyStep, setBusyStep] = useState<"commit" | "verify" | "execute" | null>(null);
  const [unlockingVault, setUnlockingVault] = useState(false);
  const busy = busyStep !== null;

  const onChain = minerStatus?.onChain;
  const isMiner = Boolean(onChain?.isMiner);
  const balanceWei = BigInt(onChain?.balance || "0");
  const isRescueEligible = Boolean(address && !isMiner);
  const hasRescuePasskeyVault = Boolean(
    isAddress(rescueOldAddr.trim()) &&
      listEncryptedBackupsForAddress(rescueOldAddr.trim()).length > 0,
  );

  const prevAddressRef = useRef<Address | null>(address);
  useEffect(() => {
    if (prevAddressRef.current === address) return;
    prevAddressRef.current = address;
    setRescueCommitBlock(0n);
    setRescueOldSecret("");
  }, [address]);

  useEffect(() => {
    if (!address || !isDeployedAddress(APP_CONFIG.pulseTokenAddress)) {
      setRescueCommitBlock(0n);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const [bn, commitTuple] = await Promise.all([
          publicClient.getBlockNumber(),
          publicClient.readContract({
            address: APP_CONFIG.pulseTokenAddress,
            abi: PULSE_TOKEN_ABI,
            functionName: "rescueCommits",
            args: [address],
          }),
        ]);
        if (!cancelled) {
          setCurrentBlock(bn);
          setRescueCommitBlock(commitTuple[0] !== ZERO_BYTES32 ? commitTuple[1] : 0n);
        }
      } catch {
        // Ignore read failures on unconfigured chain
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [address, publicClient]);

  const {
    blocksElapsed,
    ready: rescueReady,
    expired: rescueExpired,
  } = computeRescueWindowState(rescueCommitBlock, currentBlock);

  useEffect(() => {
    if (rescueCommitBlock === 0n || rescueExpired) return;
    const intervalMs = rescueReady ? 12_000 : 2_000;
    const id = window.setInterval(() => {
      void publicClient
        .getBlockNumber({ cacheTime: 0 })
        .then((bn) => setCurrentBlock(bn))
        .catch(() => undefined);
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [publicClient, rescueCommitBlock, rescueReady, rescueExpired]);

  const readOnChainMinerVaultHash = async (oldAddr: Address): Promise<Hex | null> => {
    const mId = await publicClient.readContract({
      address: APP_CONFIG.pulseTokenAddress,
      abi: PULSE_TOKEN_ABI,
      functionName: "minerIdOf",
      args: [oldAddr],
    });
    if (mId === 0n) return null;
    const mTuple = await publicClient.readContract({
      address: APP_CONFIG.pulseTokenAddress,
      abi: PULSE_TOKEN_ABI,
      functionName: "miners",
      args: [mId],
    });
    return mTuple[1];
  };

  const handleUnlockRescueVault = async () => {
    const oldTrimmed = rescueOldAddr.trim();
    if (!isAddress(oldTrimmed)) return;
    setUnlockingVault(true);
    onError("");
    try {
      let targetVaultHash: Hex | undefined;
      if (isDeployedAddress(APP_CONFIG.pulseTokenAddress)) {
        const fetched = await readOnChainMinerVaultHash(oldTrimmed as Address);
        if (!fetched) {
          onError("Address is not an active Miner on-chain.");
          return;
        }
        targetVaultHash = fetched;
      }
      const res = await restoreSecretWithPasskeyPrf({
        address: oldTrimmed,
        vaultHash: targetVaultHash,
      });
      if (res.ok && res.secretHex) {
        setRescueOldSecret(res.secretHex);
        onSuccess(res.message);
      } else {
        onError(res.message);
      }
    } catch (err) {
      onError(formatUserError(err, "Failed to verify Miner on-chain."));
    } finally {
      setUnlockingVault(false);
    }
  };

  const verifyRescueInputsOnChain = async (
    requireCommitMatch: boolean,
  ): Promise<{ oldAddr: Address; oldSecretHex: Hex; commitHash: Hex } | null> => {
    if (!address) return null;
    const oldTrimmed = rescueOldAddr.trim();
    if (!isAddress(oldTrimmed)) {
      onError("Enter a valid compromised Miner wallet address.");
      return null;
    }
    if (oldTrimmed.toLowerCase() === address.toLowerCase()) {
      onError("Connect a different non-Miner wallet to rescue into.");
      return null;
    }
    let oldSecretHex: Hex;
    try {
      oldSecretHex = parseSecretInput(rescueOldSecret);
    } catch (err) {
      onError(formatUserError(err, "Invalid Secret S."));
      return null;
    }

    const oldAddr = oldTrimmed as Address;
    const commitHash = computeRescueCommit(oldAddr, address, oldSecretHex);
    if (isDeployedAddress(APP_CONFIG.pulseTokenAddress)) {
      const [onChainVaultHash, commitTuple] = await Promise.all([
        readOnChainMinerVaultHash(oldAddr),
        requireCommitMatch
          ? publicClient.readContract({
              address: APP_CONFIG.pulseTokenAddress,
              abi: PULSE_TOKEN_ABI,
              functionName: "rescueCommits",
              args: [address],
            })
          : Promise.resolve(null),
      ]);
      if (!onChainVaultHash) {
        onError("Address is not an active Miner on-chain.");
        return null;
      }
      if (!matchesVaultHash(oldSecretHex, onChainVaultHash)) {
        onError("Secret S does not match that Miner's on-chain Vault Hash.");
        return null;
      }
      if (
        requireCommitMatch &&
        commitTuple &&
        commitTuple[0].toLowerCase() !== commitHash.toLowerCase()
      ) {
        onError("Address or Secret S does not match your Step 1 commit. Re-run Step 1.");
        return null;
      }
    }
    return { oldAddr, oldSecretHex, commitHash };
  };

  const handleCommitRescue = async () => {
    if (!address) {
      void connect();
      return;
    }
    if (!walletClient) return;
    onError("");
    setBusyStep("commit");
    try {
      const verified = await verifyRescueInputsOnChain(false);
      if (!verified) return;
      if (!(await ensureTargetChain())) return;
      onSuccess("Submitting...");
      const hash = await executeContractWrite(publicClient, walletClient, {
        address: APP_CONFIG.pulseTokenAddress,
        abi: PULSE_TOKEN_ABI,
        functionName: "commitRescue",
        args: [verified.commitHash],
        account: address,
      });
      const receipt = await waitForTx(hash);
      setCurrentBlock(receipt.blockNumber);
      setRescueCommitBlock(receipt.blockNumber);
      onSuccess("Confirmed.");
    } catch (err) {
      onError(formatUserError(err, "Rescue commit failed."));
    } finally {
      setBusyStep(null);
    }
  };

  const handleStep2Click = async () => {
    if (!address) {
      void connect();
      return;
    }
    onError("");
    setBusyStep("verify");
    try {
      const verified = await verifyRescueInputsOnChain(true);
      if (!verified) return;
      if (await ensureTargetChain()) setBackupOpen(true);
    } catch (err) {
      onError(formatUserError(err, "Failed to verify rescue proof on-chain."));
    } finally {
      setBusyStep(null);
    }
  };

  const handleExecuteRescueConfirmed = async (newSecret: GeneratedSecret) => {
    setBackupOpen(false);
    if (!walletClient || !address) return;
    onError("");
    let oldSecretHex: Hex;
    try {
      oldSecretHex = parseSecretInput(rescueOldSecret);
    } catch (err) {
      onError(formatUserError(err, "Invalid old Secret S."));
      return;
    }

    setBusyStep("execute");
    onSuccess("Submitting...");
    try {
      if (!(await ensureTargetChain())) {
        onSuccess("");
        return;
      }
      // executeContractWrite pre-simulates locally so a doomed tx never leaks plaintext secretS on-chain
      const hash = await executeContractWrite(publicClient, walletClient, {
        address: APP_CONFIG.pulseTokenAddress,
        abi: PULSE_TOKEN_ABI,
        functionName: "executeRescue",
        args: [rescueOldAddr.trim() as Address, oldSecretHex, newSecret.vaultHash],
        account: address,
      });
      await waitForTx(hash);
      setRescueOldSecret("");
      setRescueCommitBlock(0n);
      onSuccess("Confirmed.");
    } catch (err) {
      onError(formatUserError(err, "Execute Rescue failed."));
    } finally {
      setBusyStep(null);
    }
  };

  return (
    <>
      <div className="border-t border-[var(--line)] pt-4">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="flex w-full cursor-pointer items-baseline justify-between gap-2 text-left text-[11px] font-bold tracking-wider text-[var(--fg-muted)] transition-colors hover:text-[var(--accent)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent)] sm:text-xs"
        >
          <span>EMERGENCY · 2-STEP QUANTUM RESCUE</span>
          <span aria-hidden="true" className="shrink-0 text-[var(--accent)]">
            {open ? "[-]" : "[+]"}
          </span>
        </button>

        <TuiCollapse open={open}>
          <div className="mt-4 space-y-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="max-w-2xl text-xs leading-relaxed text-[var(--fg-muted)]">
                Wallet key compromised? Connect any non-Miner wallet. Step 1 blinds Secret S; Step 2
                (2-{RESCUE_EXPIRY_BLOCKS} blocks later) migrates 100% of Miner PULSE, rewards, and
                Streak in O(1) gas.
              </p>
              <span className="text-[11px] font-semibold text-[var(--accent)]">
                {!address
                  ? "NON-MINER WALLET REQUIRED"
                  : !isRescueEligible
                    ? "SWITCH TO NON-MINER WALLET"
                    : balanceWei > 0n
                      ? "READY (5% FEE ON EXISTING BALANCE)"
                      : "CLEAN WALLET READY"}
              </span>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <input
                type="text"
                placeholder="Compromised Miner Address (0x...)"
                value={rescueOldAddr}
                onChange={(e) => setRescueOldAddr(e.target.value)}
                className="min-w-0 border border-[var(--line-strong)] bg-[var(--surface)] px-3.5 py-2.5 text-xs text-[var(--fg)] focus:border-[var(--accent)] focus:outline-none"
              />
              <input
                type="password"
                autoComplete="off"
                placeholder="Paste original 16-word Secret phrase"
                value={rescueOldSecret}
                onChange={(e) => setRescueOldSecret(e.target.value)}
                className="min-w-0 border border-[var(--line-strong)] bg-[var(--surface)] px-3.5 py-2.5 text-xs text-[var(--fg)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {hasRescuePasskeyVault ? (
                <TuiButton
                  variant="secondary"
                  disabled={busy || unlockingVault}
                  onClick={() => void handleUnlockRescueVault()}
                  className="text-xs"
                >
                  {unlockingVault ? "UNLOCKING..." : "UNLOCK PASSKEY VAULT"}
                </TuiButton>
              ) : null}

              <TuiButton
                variant="secondary"
                disabled={
                  Boolean(address && isMiner) ||
                  busy ||
                  connecting ||
                  (Boolean(address) && (!rescueOldAddr.trim() || !rescueOldSecret.trim()))
                }
                onClick={() => void handleCommitRescue()}
                className="text-xs"
              >
                {busyStep === "commit" ? "COMMITTING..." : "STEP 1 · COMMIT PROOF"}
              </TuiButton>

              <TuiButton
                variant="primary"
                disabled={
                  Boolean(address && isMiner) ||
                  (Boolean(address) && !rescueReady) ||
                  busy ||
                  connecting ||
                  (Boolean(address) && (!rescueOldAddr.trim() || !rescueOldSecret.trim()))
                }
                onClick={() => void handleStep2Click()}
                className="text-xs"
              >
                {busyStep === "execute"
                  ? "RESCUING..."
                  : busyStep === "verify"
                    ? "VERIFYING..."
                    : rescueExpired
                      ? "EXPIRED · RE-COMMIT"
                      : rescueCommitBlock > 0n && !rescueReady
                        ? `WAIT BLOCKS (${blocksElapsed}/2)`
                        : "STEP 2 · EXECUTE RESCUE"}
              </TuiButton>
            </div>
          </div>
        </TuiCollapse>
      </div>

      <SecretBackupModal
        open={backupOpen}
        address={address ?? "0x0"}
        actionLabel="SEAL NEW SECRET & RESCUE"
        onClose={() => setBackupOpen(false)}
        onConfirmed={(secret) => void handleExecuteRescueConfirmed(secret)}
      />
    </>
  );
}
