import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { encodeFunctionData, maxUint256 } from "viem";
import {
  APP_CONFIG,
  buildUniswapTradeUrl,
  computeMinSwapOut,
  DEFAULT_SWAP_SLIPPAGE_BPS,
  executeContractWrite,
  formatSlippagePct,
  formatWeiForInput,
  isDeployedAddress,
  isEthBalanceInsufficient,
  isSwapQuoteValidForInput,
  PULSE_TOKEN_ABI,
  parsePositiveWeiInput,
  parseSlippagePctToBps,
  QUICK_BUY_ETH_PRESETS,
  QUOTER_V2_ABI,
  SWAP_ROUTER_02_ABI,
  type SwapQuote,
  type SwapSide,
  trySendBatchedCalls,
} from "../lib/contracts";
import { formatUserError } from "../lib/format";
import { useProtocol } from "../lib/wallet";
import { CompactNumber } from "./CompactNumber";
import { pushToast } from "./Toast";
import { TuiAnchor, TuiButton } from "./TuiAction";
import { ArrowUpRightIcon, SwapIcon } from "./TuiIcons";
import { TuiSkeleton } from "./TuiSkeleton";

const QUICK_SELL_PCTS = [
  { label: "25%", pct: 25n },
  { label: "50%", pct: 50n },
  { label: "MAX", pct: 100n },
] as const;

interface BuyPulsePanelProps {
  onSuccess: (message: string) => void;
  onError: (message: string) => void;
}

export function BuyPulsePanel({ onSuccess, onError }: BuyPulsePanelProps) {
  const {
    address,
    ethBalanceWei,
    minerStatus,
    connecting,
    loadingData,
    publicClient,
    walletClient,
    telemetry,
    connect,
    ensureTargetChain,
    refresh,
    waitForTx,
  } = useProtocol();

  const [side, setSide] = useState<SwapSide>("buy");
  const [buyEthInput, setBuyEthInput] = useState("0.01");
  const [sellPulseInput, setSellPulseInput] = useState("");
  const [slippageBps, setSlippageBps] = useState(DEFAULT_SWAP_SLIPPAGE_BPS);
  const [editingSlippage, setEditingSlippage] = useState(false);
  const [slippageDraft, setSlippageDraft] = useState("5");
  const slippageInputRef = useRef<HTMLInputElement | null>(null);
  const [swapQuote, setSwapQuote] = useState<SwapQuote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [quoteUnavailable, setQuoteUnavailable] = useState(false);
  const quoteReqIdRef = useRef(0);
  const prevAddressRef = useRef(address);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [busyLabel, setBusyLabel] = useState("SWAPPING...");

  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);

  useEffect(() => {
    if (editingSlippage) {
      slippageInputRef.current?.focus();
      slippageInputRef.current?.select();
    }
  }, [editingSlippage]);

  // Clear sell input when switching or disconnecting wallets so prior account amounts never linger
  useEffect(() => {
    if (prevAddressRef.current !== address) {
      prevAddressRef.current = address;
      setSellPulseInput("");
    }
  }, [address]);

  const pulseBalanceWei = BigInt(minerStatus?.onChain?.balance ?? "0");
  const lpFee = telemetry.genesis.lpFee || 3000;
  const swapConfigured =
    telemetry.genesis.finalized &&
    isDeployedAddress(APP_CONFIG.pulseTokenAddress) &&
    isDeployedAddress(APP_CONFIG.wethAddress) &&
    isDeployedAddress(APP_CONFIG.swapRouterAddress) &&
    isDeployedAddress(APP_CONFIG.quoterV2Address);
  const uniswapUrl = buildUniswapTradeUrl(APP_CONFIG.pulseTokenAddress, APP_CONFIG.chainId, side);

  const activeInput = side === "buy" ? buyEthInput : sellPulseInput;
  const amountInWei = useMemo(() => parsePositiveWeiInput(activeInput), [activeInput]);

  const fetchSwapQuote = useCallback(async () => {
    const reqId = ++quoteReqIdRef.current;
    const requestedSide = side;
    const requestedInWei = amountInWei;
    if (!swapConfigured || requestedInWei <= 0n) {
      setSwapQuote(null);
      setQuoting(false);
      setQuoteUnavailable(false);
      return;
    }
    setQuoting(true);
    setQuoteUnavailable(false);
    try {
      const tokenIn =
        requestedSide === "buy" ? APP_CONFIG.wethAddress : APP_CONFIG.pulseTokenAddress;
      const tokenOut =
        requestedSide === "buy" ? APP_CONFIG.pulseTokenAddress : APP_CONFIG.wethAddress;
      const { result } = await publicClient.simulateContract({
        address: APP_CONFIG.quoterV2Address,
        abi: QUOTER_V2_ABI,
        functionName: "quoteExactInputSingle",
        args: [
          {
            tokenIn,
            tokenOut,
            amountIn: requestedInWei,
            fee: lpFee,
            sqrtPriceLimitX96: 0n,
          },
        ],
      });
      if (reqId !== quoteReqIdRef.current) return;
      if (result[0] > 0n) {
        setSwapQuote({ side: requestedSide, amountInWei: requestedInWei, amountOutWei: result[0] });
        setQuoteUnavailable(false);
      } else {
        setSwapQuote(null);
        setQuoteUnavailable(true);
      }
    } catch {
      if (reqId !== quoteReqIdRef.current) return;
      setSwapQuote(null);
      setQuoteUnavailable(true);
    } finally {
      if (reqId === quoteReqIdRef.current) setQuoting(false);
    }
  }, [amountInWei, lpFee, publicClient, side, swapConfigured]);

  useEffect(() => {
    quoteReqIdRef.current += 1;
    setSwapQuote(null);
    setQuoteUnavailable(false);
    if (!swapConfigured || amountInWei <= 0n) {
      setQuoting(false);
      return;
    }
    setQuoting(true);
    const timer = window.setTimeout(() => {
      void fetchSwapQuote();
    }, 250);
    const poll = window.setInterval(() => {
      if (!document.hidden && !busyRef.current) void fetchSwapQuote();
    }, 10_000);
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(poll);
    };
  }, [amountInWei, fetchSwapQuote, swapConfigured]);

  const quoteValid = isSwapQuoteValidForInput(swapQuote, side, amountInWei);
  const insufficientBalance = isEthBalanceInsufficient(
    Boolean(address),
    amountInWei,
    side === "buy" ? ethBalanceWei : minerStatus ? pulseBalanceWei : null,
  );

  const commitSlippageDraft = () => {
    const parsed = parseSlippagePctToBps(slippageDraft);
    if (parsed !== null) setSlippageBps(parsed);
    setEditingSlippage(false);
  };

  const switchSide = (next: SwapSide) => {
    if (next === side) return;
    quoteReqIdRef.current += 1;
    setSwapQuote(null);
    setQuoteUnavailable(false);
    setSide(next);
  };

  const handleSwap = async () => {
    if (!address) {
      void connect();
      return;
    }
    if (
      !walletClient ||
      !swapConfigured ||
      !isSwapQuoteValidForInput(swapQuote, side, amountInWei)
    ) {
      return;
    }
    if (busy) return;
    setBusy(true);
    setBusyLabel("SWAPPING...");
    onError("");
    try {
      if (!(await ensureTargetChain())) return;
      const queryLatestOut = async (fallbackOut: bigint): Promise<bigint> => {
        try {
          const tokenIn = side === "buy" ? APP_CONFIG.wethAddress : APP_CONFIG.pulseTokenAddress;
          const tokenOut = side === "buy" ? APP_CONFIG.pulseTokenAddress : APP_CONFIG.wethAddress;
          const { result } = await publicClient.simulateContract({
            address: APP_CONFIG.quoterV2Address,
            abi: QUOTER_V2_ABI,
            functionName: "quoteExactInputSingle",
            args: [
              {
                tokenIn,
                tokenOut,
                amountIn: amountInWei,
                fee: lpFee,
                sqrtPriceLimitX96: 0n,
              },
            ],
          });
          if (result[0] > 0n) {
            setSwapQuote({ side, amountInWei, amountOutWei: result[0] });
            return result[0];
          }
        } catch {
          // Fall back to latest displayed quote if pre-submit quoter call transiently fails
        }
        return fallbackOut;
      };

      if (side === "buy") {
        // Refresh quote immediately prior to signing so volatile pool movement never reverts on stale minOut
        const effectiveOutWei = await queryLatestOut(swapQuote.amountOutWei);
        const minOut = computeMinSwapOut(effectiveOutWei, slippageBps);
        onSuccess("Submitting...");
        const hash = await executeContractWrite(publicClient, walletClient, {
          address: APP_CONFIG.swapRouterAddress,
          abi: SWAP_ROUTER_02_ABI,
          functionName: "exactInputSingle",
          args: [
            {
              tokenIn: APP_CONFIG.wethAddress,
              tokenOut: APP_CONFIG.pulseTokenAddress,
              fee: lpFee,
              recipient: address,
              amountIn: amountInWei,
              amountOutMinimum: minOut,
              sqrtPriceLimitX96: 0n,
            },
          ],
          value: amountInWei,
          account: address,
        });
        await waitForTx(hash);
        await fetchSwapQuote();
        onSuccess("Confirmed.");
        pushToast("success", "PULSE bought.");
      } else {
        const buildSellMulticall = (minOut: bigint) => {
          const deadline = BigInt(Math.floor(Date.now() / 1000) + 1800);
          const swapCalldata = encodeFunctionData({
            abi: SWAP_ROUTER_02_ABI,
            functionName: "exactInputSingle",
            args: [
              {
                tokenIn: APP_CONFIG.pulseTokenAddress,
                tokenOut: APP_CONFIG.wethAddress,
                fee: lpFee,
                recipient: APP_CONFIG.swapRouterAddress,
                amountIn: amountInWei,
                amountOutMinimum: minOut,
                sqrtPriceLimitX96: 0n,
              },
            ],
          });
          const unwrapCalldata = encodeFunctionData({
            abi: SWAP_ROUTER_02_ABI,
            functionName: "unwrapWETH9",
            args: [minOut, address],
          });
          return {
            deadline,
            calls: [swapCalldata, unwrapCalldata] as const,
            data: encodeFunctionData({
              abi: SWAP_ROUTER_02_ABI,
              functionName: "multicall",
              args: [deadline, [swapCalldata, unwrapCalldata]],
            }),
          };
        };

        const [allowance, prevPulseBal] = await Promise.all([
          publicClient.readContract({
            address: APP_CONFIG.pulseTokenAddress,
            abi: PULSE_TOKEN_ABI,
            functionName: "allowance",
            args: [address, APP_CONFIG.swapRouterAddress],
          }),
          publicClient.readContract({
            address: APP_CONFIG.pulseTokenAddress,
            abi: PULSE_TOKEN_ABI,
            functionName: "balanceOf",
            args: [address],
          }),
        ]);

        let soldViaBatch = false;
        if (allowance < amountInWei) {
          // Try atomic 1-tap EIP-5792 batch (approve maxUint256 + sell) in Coinbase Smart Wallet first
          const effectiveOutWei = await queryLatestOut(swapQuote.amountOutWei);
          const minOut = computeMinSwapOut(effectiveOutWei, slippageBps);
          const approveCalldata = encodeFunctionData({
            abi: PULSE_TOKEN_ABI,
            functionName: "approve",
            args: [APP_CONFIG.swapRouterAddress, maxUint256],
          });
          const sellPayload = buildSellMulticall(minOut);
          setBusyLabel("SELLING...");
          onSuccess("Submitting...");
          soldViaBatch = await trySendBatchedCalls(walletClient, {
            from: address,
            calls: [
              { to: APP_CONFIG.pulseTokenAddress, data: approveCalldata },
              { to: APP_CONFIG.swapRouterAddress, data: sellPayload.data },
            ],
            isSettled: async () => {
              const curBal = await publicClient.readContract({
                address: APP_CONFIG.pulseTokenAddress,
                abi: PULSE_TOKEN_ABI,
                functionName: "balanceOf",
                args: [address],
              });
              return curBal < prevPulseBal;
            },
          });
          if (soldViaBatch) {
            await refresh({ fresh: true });
          } else {
            // Standard EOA fallback: one-time maxUint256 router approval so every future sell is 1 tx
            setBusyLabel("1/2 APPROVING...");
            onSuccess("Approving...");
            const approveHash = await executeContractWrite(publicClient, walletClient, {
              address: APP_CONFIG.pulseTokenAddress,
              abi: PULSE_TOKEN_ABI,
              functionName: "approve",
              args: [APP_CONFIG.swapRouterAddress, maxUint256],
              account: address,
            });
            await waitForTx(approveHash);
          }
        }

        if (!soldViaBatch) {
          // Re-quote AFTER approve confirms so sell minOut reflects live post-approval pool price
          const effectiveOutWei = await queryLatestOut(swapQuote.amountOutWei);
          const minOut = computeMinSwapOut(effectiveOutWei, slippageBps);
          const sellPayload = buildSellMulticall(minOut);
          setBusyLabel(allowance < amountInWei ? "2/2 SELLING..." : "SELLING...");
          onSuccess("Submitting...");
          const hash = await executeContractWrite(publicClient, walletClient, {
            address: APP_CONFIG.swapRouterAddress,
            abi: SWAP_ROUTER_02_ABI,
            functionName: "multicall",
            args: [sellPayload.deadline, sellPayload.calls],
            account: address,
          });
          await waitForTx(hash);
        }
        setSellPulseInput("");
        onSuccess("Confirmed.");
        pushToast("success", "PULSE sold for ETH.");
      }
    } catch (err) {
      const msg = formatUserError(
        err,
        side === "buy" ? "Buy failed — raise slippage or retry." : "Sell failed — retry.",
      );
      onError(msg);
      pushToast("error", msg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="tui-panel space-y-3 p-3 sm:space-y-3.5 sm:p-4">
      <div className="flex flex-nowrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <SwapIcon className="h-4 w-4 shrink-0 text-[16px] text-[var(--accent)]" />
          <div
            role="tablist"
            aria-label="Swap direction"
            className="inline-flex shrink-0 items-center text-xs font-bold tracking-[0.06em]"
          >
            <span aria-hidden="true" className="text-[var(--fg-muted)]">
              [
            </span>
            <button
              type="button"
              role="tab"
              aria-selected={side === "buy"}
              onClick={() => switchSide("buy")}
              className={`cursor-pointer px-2 py-1 transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent)] ${
                side === "buy"
                  ? "bg-[var(--accent-dim)] text-[var(--accent)]"
                  : "text-[var(--fg-muted)] hover:bg-[var(--accent)] hover:text-[#041006]"
              }`}
            >
              BUY
            </button>
            <span aria-hidden="true" className="px-0.5 text-[var(--line-strong)]">
              |
            </span>
            <button
              type="button"
              role="tab"
              aria-selected={side === "sell"}
              onClick={() => switchSide("sell")}
              className={`cursor-pointer px-2 py-1 transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent)] ${
                side === "sell"
                  ? "bg-[var(--accent-dim)] text-[var(--accent)]"
                  : "text-[var(--fg-muted)] hover:bg-[var(--accent)] hover:text-[#041006]"
              }`}
            >
              SELL
            </button>
            <span aria-hidden="true" className="text-[var(--fg-muted)]">
              ]
            </span>
          </div>
          <span className="hidden text-[11px] font-bold whitespace-nowrap text-[var(--fg-muted)] sm:inline">
            · 0% TAX
          </span>
        </div>

        {editingSlippage ? (
          <label className="inline-flex shrink-0 items-center gap-1 border border-[var(--accent)] bg-[var(--bg)] px-2 py-1 text-[11px] text-[var(--accent)] sm:text-xs">
            <span>SLIP</span>
            <input
              ref={slippageInputRef}
              type="text"
              inputMode="decimal"
              aria-label="Max slippage percent"
              value={slippageDraft}
              onChange={(e) => setSlippageDraft(e.target.value)}
              onBlur={commitSlippageDraft}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitSlippageDraft();
                if (e.key === "Escape") setEditingSlippage(false);
              }}
              className="w-8 bg-transparent text-right text-[11px] font-bold text-[var(--fg)] focus:outline-none sm:text-xs"
            />
            <span>%</span>
          </label>
        ) : (
          <TuiButton
            variant={slippageBps > 500 ? "danger" : "subtle"}
            onClick={() => {
              setSlippageDraft(formatSlippagePct(slippageBps).replace(/%$/, ""));
              setEditingSlippage(true);
            }}
            className="-mr-2 shrink-0 px-2 py-1 text-[11px] sm:text-xs"
          >
            SLIP {formatSlippagePct(slippageBps)}
          </TuiButton>
        )}
      </div>

      <div className="space-y-2">
        <div className="flex flex-nowrap items-center justify-between gap-2">
          <label
            htmlFor="swap-pulse-input"
            className="shrink-0 text-[11px] font-semibold tracking-wider whitespace-nowrap text-[var(--fg-muted)]"
          >
            {side === "buy" ? "PAY ETH" : "SELL PULSE"}
          </label>
          <div className="inline-flex shrink-0 flex-nowrap items-center text-xs font-semibold">
            <span aria-hidden="true" className="text-[var(--fg-muted)]">
              [
            </span>
            {side === "buy"
              ? QUICK_BUY_ETH_PRESETS.map((preset, idx) => (
                  <span key={preset} className="inline-flex items-center">
                    {idx > 0 ? (
                      <span aria-hidden="true" className="px-0.5 text-[var(--line-strong)]">
                        |
                      </span>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => setBuyEthInput(preset)}
                      className={`cursor-pointer px-2 py-1 transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent)] ${
                        buyEthInput === preset
                          ? "bg-[var(--accent-dim)] text-[var(--accent)]"
                          : "text-[var(--fg-muted)] hover:bg-[var(--accent)] hover:text-[#041006]"
                      }`}
                    >
                      {preset}
                    </button>
                  </span>
                ))
              : QUICK_SELL_PCTS.map(({ label, pct }, idx) => {
                  const targetWei = (pulseBalanceWei * pct) / 100n;
                  const targetStr = formatWeiForInput(targetWei);
                  const isActive = pulseBalanceWei > 0n && sellPulseInput === targetStr;
                  return (
                    <span key={label} className="inline-flex items-center">
                      {idx > 0 ? (
                        <span aria-hidden="true" className="px-0.5 text-[var(--line-strong)]">
                          |
                        </span>
                      ) : null}
                      <button
                        type="button"
                        disabled={pulseBalanceWei <= 0n}
                        onClick={() => setSellPulseInput(targetStr)}
                        className={`cursor-pointer px-2 py-1 transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-40 ${
                          isActive
                            ? "bg-[var(--accent-dim)] text-[var(--accent)]"
                            : "text-[var(--fg-muted)] hover:bg-[var(--accent)] hover:text-[#041006]"
                        }`}
                      >
                        {label}
                      </button>
                    </span>
                  );
                })}
            <span aria-hidden="true" className="text-[var(--fg-muted)]">
              ]
            </span>
          </div>
        </div>
        <input
          id="swap-pulse-input"
          type="text"
          inputMode="decimal"
          placeholder={side === "buy" ? "0.01" : "100"}
          value={activeInput}
          onChange={(e) =>
            side === "buy" ? setBuyEthInput(e.target.value) : setSellPulseInput(e.target.value)
          }
          className="w-full border border-[var(--line-strong)] bg-[var(--bg)] px-3 py-2.5 text-sm text-[var(--fg)] transition-colors focus:border-[var(--accent)] focus:outline-none"
        />
      </div>

      <div className="flex items-end justify-between gap-3 border-t border-[var(--line)] pt-2.5">
        <div className="min-w-0 space-y-0.5">
          <div className="text-[10px] font-semibold tracking-wider text-[var(--fg-muted)]">
            EST. OUTPUT
          </div>
          <div className="text-sm font-extrabold text-[var(--accent)] tabular-nums sm:text-base">
            {loadingData ? (
              <TuiSkeleton className="h-5 w-24" />
            ) : !telemetry.genesis.finalized ? (
              <span className="text-xs text-[var(--fg-muted)]">OPENS POST-GENESIS</span>
            ) : quoting && !quoteValid ? (
              <TuiSkeleton className="h-5 w-24" />
            ) : quoteValid && swapQuote ? (
              <CompactNumber
                value={swapQuote.amountOutWei}
                unit={side === "buy" ? "PULSE" : "ETH"}
                prefix="≈ "
                align="left"
              />
            ) : quoteUnavailable ? (
              <span className="text-xs text-[var(--fg-muted)]">QUOTE UNAVAILABLE</span>
            ) : side === "buy" ? (
              "0 PULSE"
            ) : (
              "0 ETH"
            )}
          </div>
        </div>
        {address ? (
          <div className="shrink-0 space-y-0.5 text-right">
            <div className="text-[10px] font-semibold tracking-wider text-[var(--fg-muted)]">
              {side === "buy" ? "ETH BAL" : "PULSE BAL"}
            </div>
            <div className="text-xs font-extrabold text-[var(--fg)] tabular-nums sm:text-sm">
              {side === "buy" ? (
                ethBalanceWei === null ? (
                  "..."
                ) : (
                  <CompactNumber value={ethBalanceWei} unit="ETH" align="right" />
                )
              ) : minerStatus ? (
                <CompactNumber value={pulseBalanceWei} unit="PULSE" align="right" />
              ) : (
                "..."
              )}
            </div>
          </div>
        ) : null}
      </div>

      <div className="flex flex-nowrap items-center gap-2 pt-0.5 sm:gap-3">
        <TuiButton
          variant="primary"
          disabled={
            busy ||
            connecting ||
            !swapConfigured ||
            (Boolean(address) && (quoting || !quoteValid || insufficientBalance))
          }
          onClick={() => void handleSwap()}
          className="flex-1 justify-center border border-[var(--accent)] bg-[var(--accent-dim)] py-2 text-xs sm:flex-none sm:px-3.5"
        >
          {busy
            ? busyLabel
            : insufficientBalance
              ? side === "buy"
                ? "LOW ETH"
                : "LOW PULSE"
              : side === "buy"
                ? "BUY PULSE"
                : "SELL PULSE"}
        </TuiButton>

        <TuiAnchor
          variant="secondary"
          href={uniswapUrl}
          target="_blank"
          rel="noreferrer"
          className="flex-1 justify-center border border-[var(--line-strong)] py-2 text-xs sm:flex-none sm:px-3.5"
        >
          <span>UNISWAP</span>
          <ArrowUpRightIcon className="h-3.5 w-3.5 shrink-0" />
        </TuiAnchor>
      </div>
    </section>
  );
}
