import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { type Address, getAddress, isAddress } from "viem";
import {
  APP_CONFIG,
  computeMaxSendableEthWei,
  executeContractWrite,
  formatWeiForInput,
  isDeployedAddress,
  isEthBalanceInsufficient,
  PULSE_TOKEN_ABI,
  parsePositiveWeiInput,
} from "../lib/contracts";
import {
  computeGenesisUiState,
  formatUserError,
  isAccountStatusLoading,
  shortenAddress,
} from "../lib/format";
import {
  buildInviteUrl,
  buildXShareUrl,
  computeGenesisBonusStreak,
  isGenesisInvitePhase,
  parseReferrerAddress,
} from "../lib/referral";
import { type EmbeddedExportSession, useProtocol } from "../lib/wallet";
import { CompactNumber } from "./CompactNumber";
import { Modal } from "./Modal";
import { pushToast } from "./Toast";
import { Tooltip } from "./Tooltip";
import { TuiAnchor, TuiButton } from "./TuiAction";
import { ArrowRightIcon, ArrowUpRightIcon, InfoIcon } from "./TuiIcons";

interface AccountDrawerProps {
  open: boolean;
  address: Address;
  onClose: () => void;
  triggerRef: React.RefObject<HTMLDivElement | null>;
}

type DrawerPanel = "none" | "deposit" | "send";
type SendAsset = "ETH" | "PULSE";

/**
 * Right-edge sliding Account, Cash-In/Cash-Out, & Referral Drawer (both mobile & desktop):
 * - Portaled to document.body above sticky header & mobile bottom nav.
 * - Houses wallet balances (PULSE + ETH), Deposit address copy, Send/Withdraw (ETH & liquid PULSE),
 *   Export Private Key (for embedded wallets), Switch Fee, invite sharing, and referral telemetry.
 */
export function AccountDrawer({ open, address, onClose, triggerRef }: AccountDrawerProps) {
  const {
    ethBalanceWei,
    minerStatus,
    loadingMiner,
    pendingReferrer,
    telemetry,
    isEmbeddedWallet,
    publicClient,
    walletClient,
    ensureTargetChain,
    waitForTx,
    getEmbeddedExportSession,
    disconnect,
  } = useProtocol();

  const panelRef = useRef<HTMLDivElement | null>(null);
  const exportIframeRef = useRef<HTMLIFrameElement | null>(null);

  const [copiedAddr, setCopiedAddr] = useState(false);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [activePanel, setActivePanel] = useState<DrawerPanel>("none");

  // Send / Withdraw state
  const [sendAsset, setSendAsset] = useState<SendAsset>("ETH");
  const [sendTo, setSendTo] = useState("");
  const [sendAmount, setSendAmount] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  // Embedded Private Key export modal state
  const [exportOpen, setExportOpen] = useState(false);
  const [exportSession, setExportSession] = useState<EmbeddedExportSession | null>(null);
  const [exportLoading, setExportLoading] = useState(true);

  const prevAddressRef = useRef<Address>(address);

  // Reset transient inputs when switching connected wallets
  useEffect(() => {
    if (prevAddressRef.current === address) return;
    prevAddressRef.current = address;
    setSendTo("");
    setSendAmount("");
    setSendError(null);
    setActivePanel("none");
    setExportOpen(false);
    setExportSession(null);
  }, [address]);

  useEffect(() => {
    if (!open || exportOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (panelRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open, exportOpen, onClose, triggerRef]);

  // Handshake auth token strictly to Thirdweb's official secure enclave origin when Export modal opens
  useEffect(() => {
    if (!exportOpen || !exportSession) return;
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== exportSession.origin) return;
      if (
        typeof e.data === "object" &&
        e.data !== null &&
        (e.data as { eventType?: string }).eventType === "exportPrivateKeyIframeLoaded"
      ) {
        exportIframeRef.current?.contentWindow?.postMessage(
          {
            authToken: exportSession.authToken,
            eventType: "initExportPrivateKey",
          },
          exportSession.origin,
        );
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [exportOpen, exportSession]);

  const onChain = minerStatus?.onChain;
  const accountLoading = isAccountStatusLoading(address, loadingMiner, minerStatus);
  const isMiner = Boolean(onChain?.isMiner);
  const pulseBalanceWei = BigInt(onChain?.balance ?? "0");
  const ref = onChain?.referral;
  const boundReferrer = parseReferrerAddress(ref?.referrer);
  const hasRefDiscount = Boolean(boundReferrer || pendingReferrer);
  const genesisInvites = ref?.genesisInvites ?? 0;
  const totalInvites = ref?.totalInvites ?? 0;
  const earnedPulse = BigInt(ref?.earnedPulse ?? "0");
  const savedFeePulse = BigInt(ref?.savedFeePulse ?? "0");
  const streakBonus = computeGenesisBonusStreak(genesisInvites);

  const g = telemetry.genesis;
  const { phase: genesisPhase } = computeGenesisUiState({
    deployed: isDeployedAddress(APP_CONFIG.pulseTokenAddress),
    start: g.start,
    end: g.end,
    maxEnd: g.maxEnd,
    targetHitAt: g.targetHitAt,
    totalEthWei: BigInt(g.totalEth || "0"),
    targetEthWei: BigInt(g.targetEth || "2000000000000000000"),
    finalized: g.finalized,
    failed: g.failed,
    nowSec: Math.floor(Date.now() / 1000),
  });
  const isGenesisInviteLive = isGenesisInvitePhase(genesisPhase);
  const inviteUrl = buildInviteUrl(address);
  const inviteDisplay = inviteUrl.replace(/^https?:\/\//, "");
  const xShareUrl = buildXShareUrl({
    address,
    phase: genesisPhase,
    fillPct: g.fillBps / 100,
  });

  const parsedSendWei = parsePositiveWeiInput(sendAmount);
  const sendBalanceWei = sendAsset === "ETH" ? ethBalanceWei : minerStatus ? pulseBalanceWei : null;
  const sendBalanceInsufficient = isEthBalanceInsufficient(true, parsedSendWei, sendBalanceWei);
  const pulseLockedByMiner = sendAsset === "PULSE" && isMiner;

  const copyText = async (text: string, which: "addr" | "invite") => {
    try {
      await navigator.clipboard.writeText(text);
      if (which === "addr") {
        setCopiedAddr(true);
        pushToast("success", "Base address copied.");
        window.setTimeout(() => setCopiedAddr(false), 1600);
      } else {
        setCopiedInvite(true);
        pushToast("success", "Invite link copied.");
        window.setTimeout(() => setCopiedInvite(false), 1600);
      }
    } catch {
      // Ignore clipboard permission errors
    }
  };

  const handleOpenExport = async () => {
    const session = await getEmbeddedExportSession();
    if (!session) {
      pushToast("error", "Private key export is only available for embedded sign-in sessions.");
      return;
    }
    setExportLoading(true);
    setExportSession(session);
    setExportOpen(true);
  };

  const handleSetMax = () => {
    setSendError(null);
    if (sendAsset === "ETH") {
      if (ethBalanceWei === null) return;
      const maxEth = computeMaxSendableEthWei(ethBalanceWei);
      setSendAmount(formatWeiForInput(maxEth));
    } else {
      setSendAmount(formatWeiForInput(pulseBalanceWei));
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!walletClient || sending) return;
    const trimmedTo = sendTo.trim();
    if (!isAddress(trimmedTo)) {
      setSendError("Enter a valid Base 0x address.");
      return;
    }
    if (parsedSendWei <= 0n) {
      setSendError(`Enter a valid ${sendAsset} amount.`);
      return;
    }
    if (pulseLockedByMiner) {
      setSendError("Miner PULSE is hash-locked — switch to Trader to withdraw.");
      return;
    }
    if (sendBalanceInsufficient) {
      setSendError(`Insufficient ${sendAsset} balance.`);
      return;
    }

    setSendError(null);
    setSending(true);
    try {
      const ok = await ensureTargetChain();
      if (!ok) return;
      const recipient = getAddress(trimmedTo);
      let hash: `0x${string}`;
      if (sendAsset === "ETH") {
        hash = await walletClient.sendTransaction({
          account: address,
          chain: walletClient.chain,
          to: recipient,
          value: parsedSendWei,
        });
      } else {
        hash = await executeContractWrite(publicClient, walletClient, {
          address: APP_CONFIG.pulseTokenAddress,
          abi: PULSE_TOKEN_ABI,
          functionName: "transfer",
          args: [recipient, parsedSendWei],
          account: address,
        });
      }
      await waitForTx(hash);
      setSendTo("");
      setSendAmount("");
      setActivePanel("none");
      pushToast("success", `${sendAsset} sent.`);
    } catch (err) {
      const friendly = formatUserError(err, `Failed to send ${sendAsset}.`);
      setSendError(friendly);
      pushToast("error", friendly);
    } finally {
      setSending(false);
    }
  };

  const drawerContent = (
    <div
      aria-hidden={!open}
      className={`fixed inset-0 z-50 transition-opacity duration-200 ${
        open ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0"
      }`}
    >
      {/* Dimmed backdrop */}
      <div
        aria-hidden="true"
        onClick={onClose}
        className="absolute inset-0 bg-black/70 backdrop-blur-[2px]"
      />

      {/* Right-edge sliding drawer panel */}
      <aside
        ref={panelRef}
        role="dialog"
        aria-modal={open}
        aria-label="Account and referral details"
        className={`fixed inset-y-0 right-0 flex w-[min(88vw,360px)] flex-col border-l border-[var(--line-strong)] bg-[var(--surface-elevated)] text-left shadow-[-16px_0_48px_rgba(0,0,0,0.85)] transition-transform duration-250 ease-out sm:w-[380px] ${
          open ? "translate-x-0" : "translate-x-full"
        }`}
      >
        {/* 1. Identity Header */}
        <div className="flex items-start justify-between gap-2 border-b border-[var(--line)] px-4 py-4">
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2">
              <span
                className={`inline-block h-2 w-2 shrink-0 ${
                  isMiner ? "bg-[var(--accent)]" : "bg-[var(--fg-muted)]"
                }`}
              />
              <span className="truncate text-sm font-extrabold whitespace-nowrap text-[var(--fg)] tabular-nums">
                {shortenAddress(address)}
              </span>
            </div>
            <div className="flex items-center gap-2 text-[11px] tracking-wider text-[var(--fg-muted)]">
              <span>BASE {APP_CONFIG.chainId}</span>
              <span
                className={`border px-1.5 py-0.5 text-[10px] font-extrabold tracking-wider ${
                  isMiner
                    ? "border-[var(--accent)]/50 bg-[var(--accent-dim)] text-[var(--accent)]"
                    : "border-[var(--line-strong)] text-[var(--fg-muted)]"
                }`}
              >
                {accountLoading ? "SYNCING" : isMiner ? "MINER" : "TRADER"}
              </span>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <TuiButton
              variant="subtle"
              onClick={() => void copyText(address, "addr")}
              className="px-1.5 py-1 text-[11px]"
            >
              {copiedAddr ? "COPIED" : "COPY"}
            </TuiButton>
            <TuiButton
              variant="subtle"
              onClick={onClose}
              className="-mr-1.5 px-1.5 py-1 text-[11px]"
            >
              CLOSE
            </TuiButton>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 space-y-5 overflow-y-auto px-4 py-4">
          {/* 2. Wallet Balances, Switch Fee, & Deposit / Send Cash-In/Out */}
          <div className="space-y-4 border-b border-[var(--line)] pb-4">
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="space-y-1">
                <div className="text-[10px] font-semibold tracking-wider text-[var(--fg-muted)]">
                  PULSE
                </div>
                <div className="text-sm font-extrabold text-[var(--fg)] tabular-nums sm:text-base">
                  {accountLoading ? "..." : <CompactNumber value={pulseBalanceWei} align="left" />}
                </div>
              </div>
              <div className="space-y-1">
                <div className="text-[10px] font-semibold tracking-wider text-[var(--fg-muted)]">
                  ETH
                </div>
                <div className="text-sm font-extrabold text-[var(--fg)] tabular-nums sm:text-base">
                  {ethBalanceWei === null ? "..." : <CompactNumber value={ethBalanceWei} />}
                </div>
              </div>
              <div className="space-y-1">
                <div className="text-[10px] font-semibold tracking-wider text-[var(--fg-muted)]">
                  SWITCH FEE
                </div>
                <div className="text-sm font-extrabold text-[var(--accent)] tabular-nums sm:text-base">
                  {hasRefDiscount ? "4.5%" : "5.0%"}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <TuiButton
                variant={activePanel === "deposit" ? "primary" : "secondary"}
                onClick={() => {
                  setSendError(null);
                  setActivePanel((p) => (p === "deposit" ? "none" : "deposit"));
                }}
                className={`flex-1 justify-center border py-2 text-xs ${
                  activePanel === "deposit"
                    ? "border-[var(--accent)] bg-[var(--accent-dim)]"
                    : "border-[var(--line-strong)]"
                }`}
              >
                DEPOSIT
              </TuiButton>
              <TuiButton
                variant={activePanel === "send" ? "primary" : "secondary"}
                onClick={() => {
                  setSendError(null);
                  setActivePanel((p) => (p === "send" ? "none" : "send"));
                }}
                className={`flex-1 justify-center border py-2 text-xs ${
                  activePanel === "send"
                    ? "border-[var(--accent)] bg-[var(--accent-dim)]"
                    : "border-[var(--line-strong)]"
                }`}
              >
                SEND
              </TuiButton>
            </div>

            {activePanel === "deposit" ? (
              <div className="space-y-2 border-t border-[var(--line)] pt-3">
                <div className="flex items-center justify-between text-[11px] font-bold tracking-wider text-[var(--fg-muted)]">
                  <span>BASE NETWORK ({APP_CONFIG.chainId})</span>
                  <span className="text-[var(--accent)]">ETH / PULSE</span>
                </div>
                <div className="break-all bg-[var(--bg)] px-3 py-2 text-[11px] text-[var(--fg)] tabular-nums">
                  {address}
                </div>
                <TuiButton
                  variant="primary"
                  onClick={() => void copyText(address, "addr")}
                  className="w-full justify-center border border-[var(--accent)] bg-[var(--accent-dim)] py-2 text-xs"
                >
                  {copiedAddr ? "ADDRESS COPIED" : "COPY DEPOSIT ADDRESS"}
                </TuiButton>
              </div>
            ) : null}

            {activePanel === "send" ? (
              <form
                onSubmit={(e) => void handleSend(e)}
                className="space-y-3 border-t border-[var(--line)] pt-3"
              >
                <div className="grid grid-cols-2 gap-2">
                  {(["ETH", "PULSE"] as const).map((asset) => (
                    <button
                      key={asset}
                      type="button"
                      disabled={sending}
                      onClick={() => {
                        setSendAsset(asset);
                        setSendAmount("");
                        setSendError(null);
                      }}
                      className={`cursor-pointer border py-1.5 text-xs font-extrabold tracking-wider transition-colors ${
                        sendAsset === asset
                          ? "border-[var(--accent)] bg-[var(--accent-dim)] text-[var(--accent)]"
                          : "border-[var(--line-strong)] bg-[var(--bg)] text-[var(--fg-muted)] hover:text-[var(--fg)]"
                      }`}
                    >
                      {asset}
                    </button>
                  ))}
                </div>

                {pulseLockedByMiner ? (
                  <p className="text-[11px] text-[var(--fg-muted)]">
                    Miner PULSE is hash-locked. Switch to Trader to withdraw.
                  </p>
                ) : (
                  <>
                    <input
                      type="text"
                      value={sendTo}
                      onChange={(e) => setSendTo(e.target.value)}
                      placeholder="Recipient 0x... (Base)"
                      disabled={sending}
                      className="w-full border border-[var(--line-strong)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--fg)] tabular-nums placeholder:text-[var(--fg-muted)] focus:border-[var(--accent)] focus:outline-none"
                    />
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        inputMode="decimal"
                        value={sendAmount}
                        onChange={(e) => setSendAmount(e.target.value)}
                        placeholder={`Amount (${sendAsset})`}
                        disabled={sending}
                        className="min-w-0 flex-1 border border-[var(--line-strong)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--fg)] tabular-nums placeholder:text-[var(--fg-muted)] focus:border-[var(--accent)] focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={sending}
                        onClick={handleSetMax}
                        className="shrink-0 cursor-pointer border border-[var(--line-strong)] bg-[var(--bg)] px-2.5 py-2 text-[11px] font-bold text-[var(--accent)] transition-colors hover:border-[var(--accent)]"
                      >
                        MAX
                      </button>
                    </div>
                  </>
                )}

                {sendError ? (
                  <p role="alert" className="text-[11px] text-[var(--danger)]">
                    {sendError}
                  </p>
                ) : null}

                {!pulseLockedByMiner ? (
                  <TuiButton
                    type="submit"
                    variant="primary"
                    disabled={
                      sending || !sendTo.trim() || parsedSendWei <= 0n || sendBalanceInsufficient
                    }
                    className="w-full justify-center border border-[var(--accent)] bg-[var(--accent-dim)] py-2 text-xs"
                  >
                    {sending
                      ? "SUBMITTING..."
                      : sendBalanceInsufficient
                        ? `LOW ${sendAsset}`
                        : `SEND ${sendAsset}`}
                  </TuiButton>
                ) : null}
              </form>
            ) : null}
          </div>

          {/* 3. Personal 1-Tier Invite Link */}
          <div className="space-y-2.5 border-b border-[var(--line)] pb-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold tracking-wider text-[var(--fg-muted)]">
                INVITE LINK
              </span>
              <Tooltip
                align="right"
                placement="bottom"
                content={
                  <span className="block space-y-2">
                    <span className="block">
                      <strong className="text-[var(--accent)]">For Friends:</strong> Pay 4.5% to
                      enter Miner Mode instead of 5% — 10% off forever.
                    </span>
                    <span className="block">
                      <strong className="text-[var(--accent)]">For You:</strong> Earn 10% of
                      friends&apos; Miner entry &amp; exit fees in $PULSE (auto-compounded at 0% fee
                      if Miner).
                    </span>
                    {isGenesisInviteLive ? (
                      <span className="block">
                        <strong className="text-[var(--accent)]">Genesis Bonus:</strong> Each
                        depositing friend adds +2 starting Streak days (5 friends = 1.50x mining
                        power on Day 1).
                      </span>
                    ) : null}
                  </span>
                }
              >
                <button
                  type="button"
                  aria-label="Referral reward and Genesis streak rules"
                  className="inline-flex cursor-help items-center gap-1 text-[11px] text-[var(--accent)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent)]"
                >
                  <span>
                    {isGenesisInviteLive ? "10% FEES · 1.50x BOOST" : "10% FEES · 4.5% VS 5%"}
                  </span>
                  <InfoIcon className="h-3.5 w-3.5 shrink-0" />
                </button>
              </Tooltip>
            </div>

            <div className="truncate border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--fg)] tabular-nums">
              {inviteDisplay}
            </div>

            <div className="flex items-center gap-2">
              <TuiButton
                variant="primary"
                onClick={() => void copyText(inviteUrl, "invite")}
                className="flex-1 justify-center border border-[var(--accent)] bg-[var(--accent-dim)] py-2 text-xs"
              >
                {copiedInvite ? "LINK COPIED" : "COPY LINK"}
              </TuiButton>
              <TuiAnchor
                variant="secondary"
                href={xShareUrl}
                target="_blank"
                rel="noreferrer"
                className="flex-1 justify-center border border-[var(--line-strong)] py-2 text-xs"
              >
                <span>SHARE X</span>
                <ArrowUpRightIcon className="h-3.5 w-3.5 shrink-0" />
              </TuiAnchor>
            </div>
          </div>

          {/* 4. 2x2 On-Chain Referral Telemetry */}
          <div className="grid grid-cols-2 gap-x-4 gap-y-4">
            <div className="space-y-1">
              <div className="text-[11px] font-semibold tracking-wider text-[var(--fg-muted)]">
                INVITED
              </div>
              <div className="flex flex-wrap items-baseline gap-1.5 text-sm font-extrabold text-[var(--fg)] tabular-nums sm:text-base">
                <CompactNumber value={totalInvites} align="left" />
                {genesisInvites > 0 ? (
                  <span className="inline-flex items-center gap-0.5 text-[11px] font-bold text-[var(--accent)]">
                    <span>({streakBonus.invitesCounted}/5</span>
                    <ArrowRightIcon />
                    <span>{streakBonus.firstPulseMultiplier.toFixed(2)}x)</span>
                  </span>
                ) : null}
              </div>
            </div>

            <div className="space-y-1 text-right">
              <div className="text-[11px] font-semibold tracking-wider text-[var(--fg-muted)]">
                REF REWARDS
              </div>
              <div className="text-sm font-extrabold text-[var(--accent)] tabular-nums sm:text-base">
                <CompactNumber value={earnedPulse} unit="PULSE" align="right" />
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-[11px] font-semibold tracking-wider text-[var(--fg-muted)]">
                SAVED FEES
              </div>
              <div className="text-sm font-extrabold text-[var(--fg)] tabular-nums sm:text-base">
                <CompactNumber value={savedFeePulse} unit="PULSE" align="left" />
              </div>
            </div>

            <div className="space-y-1 text-right">
              <div className="text-[11px] font-semibold tracking-wider text-[var(--fg-muted)]">
                REFERRER
              </div>
              <div className="truncate text-xs font-extrabold tabular-nums sm:text-sm">
                {boundReferrer ? (
                  <span className="text-[var(--accent)]">{shortenAddress(boundReferrer)}</span>
                ) : pendingReferrer ? (
                  <span className="text-[var(--accent)]">{shortenAddress(pendingReferrer)}</span>
                ) : (
                  <span className="text-[var(--fg-muted)]">NONE</span>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* 5. Footer: Export Key (embedded wallet) + Disconnect */}
        <div className="flex items-center justify-between gap-2 border-t border-[var(--line)] px-4 py-3">
          {isEmbeddedWallet ? (
            <TuiButton
              variant="subtle"
              onClick={() => void handleOpenExport()}
              className="-ml-2 shrink-0 px-2 py-1 text-[11px]"
            >
              EXPORT KEY
            </TuiButton>
          ) : (
            <span />
          )}
          <TuiButton
            variant="danger"
            onClick={() => {
              onClose();
              disconnect();
            }}
            className="-mr-2 shrink-0 px-2 py-1 text-[11px]"
          >
            DISCONNECT
          </TuiButton>
        </div>
      </aside>

      {/* Isolated secure-enclave private key export modal (keys never touch app JS) */}
      <Modal
        open={exportOpen}
        title="[ EXPORT PRIVATE KEY ]"
        onClose={() => {
          setExportOpen(false);
          setExportSession(null);
        }}
        maxWidthClass="max-w-sm"
      >
        <div className="space-y-3">
          <p className="text-xs leading-relaxed text-[var(--fg-muted)]">
            Import this private key into MetaMask, Rabby, or any EVM wallet to control your Base
            address externally. Never share it.
          </p>
          {exportSession ? (
            <div className="relative h-[260px] w-full overflow-hidden border border-[var(--line)] bg-[var(--bg)]">
              {exportLoading ? (
                <div className="absolute inset-0 flex items-center justify-center text-xs text-[var(--fg-muted)]">
                  LOADING ENCLAVE...
                </div>
              ) : null}
              <iframe
                ref={exportIframeRef}
                title="Export Private Key"
                src={exportSession.iframeUrl}
                allow="clipboard-read; clipboard-write"
                onLoad={() => setExportLoading(false)}
                className="h-full w-full border-0"
                style={{ visibility: exportLoading ? "hidden" : "visible" }}
              />
            </div>
          ) : null}
        </div>
      </Modal>
    </div>
  );

  return typeof document !== "undefined"
    ? createPortal(drawerContent, document.body)
    : drawerContent;
}
