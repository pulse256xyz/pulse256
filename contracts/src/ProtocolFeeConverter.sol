// SPDX-License-Identifier: MIT
pragma solidity ^0.8.34;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ISwapRouter02, IUniswapV3Pool, IWETH9} from "./interfaces/IUniswapV3.sol";

/// @title ProtocolFeeConverter
/// @notice Holds half of the 20% protocol switch-fee share (10% of total fees) in PULSE and
///         converts it out-of-band into ETH for the protocol treasury using capped chunks
///         (<= 0.25% of pool depth per call), cooldown pacing, and Uniswap V3 TWAP slippage protection.
///         Has zero admin withdraw functions so protocol conversion is fully transparent and non-extractable.
contract ProtocolFeeConverter is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant BPS_DENOMINATOR = 10_000;
    /// @notice Maximum chunk per flush: 0.25% (25 bps) of the pool's PULSE balance.
    uint256 public constant MAX_POOL_DEPTH_BPS = 25;
    /// @notice Minimum floor to avoid dust swaps (1 PULSE).
    uint256 public constant MIN_FLUSH_FLOOR = 1e18;
    /// @notice Target minimum threshold before flushing when pool depth allows (10 PULSE).
    uint256 public constant DEFAULT_MIN_FLUSH = 10e18;
    /// @notice Maximum slippage allowed below the Uniswap V3 TWAP quote (3.5%).
    uint256 public constant MAX_SLIPPAGE_BPS = 350;
    /// @notice Maximum spot vs TWAP tick divergence (~3% = 300 ticks) to reject active sandwich windows.
    int24 public constant MAX_TICK_DEVIATION = 300;
    /// @notice TWAP observation window (30 minutes).
    uint32 public constant TWAP_WINDOW = 1800;
    /// @notice Target oracle cardinality covering a full 30-min TWAP at Base's 2s block time (900 + 1).
    uint16 public constant TARGET_ORACLE_CARDINALITY = 901;
    /// @notice Maximum oracle slots expanded per call to stay safely under Base's per-tx gas limit.
    uint16 public constant MAX_CARDINALITY_STEP = 180;
    /// @notice Minimum interval between flushes to prevent single-block multi-call depth bypass.
    uint64 public constant FLUSH_COOLDOWN = 5 minutes;

    int24 private constant MIN_TICK = -887272;
    int24 private constant MAX_TICK = 887272;

    IERC20 public immutable pulse;
    address public immutable treasury;
    IWETH9 public immutable weth;
    ISwapRouter02 public immutable swapRouter;

    address public pool;
    uint24 public poolFee;
    uint64 public lastFlushTimestamp;
    uint256 public totalPulseConverted;
    uint256 public totalEthSent;

    error ZeroAddress();
    error OnlyPulseToken();
    error PoolAlreadySet();
    error PoolNotSet();
    error CooldownActive(uint64 nextAllowedTimestamp);
    error InsufficientFlushAmount(uint256 available, uint256 requiredMin);
    error PoolEmpty();
    error TwapDeviationTooHigh(int24 spotTick, int24 twapTick);
    error ZeroTwapQuote();
    error OnlyWeth();
    error EthTransferFailed();
    error TickOutOfBounds();

    event PoolConfigured(address indexed pool, uint24 fee);
    event ProtocolFeeFlushed(
        uint256 pulseSwapped,
        uint256 ethReceived,
        uint256 minEthOut,
        int24 twapTick,
        address indexed caller
    );

    constructor(address pulse_, address treasury_, address weth_, address swapRouter_) {
        if (
            pulse_ == address(0) || treasury_ == address(0) || weth_ == address(0)
                || swapRouter_ == address(0)
        ) revert ZeroAddress();
        pulse = IERC20(pulse_);
        treasury = treasury_;
        weth = IWETH9(weth_);
        swapRouter = ISwapRouter02(swapRouter_);
    }

    receive() external payable {
        if (msg.sender != address(weth)) revert OnlyWeth();
    }

    /// @notice One-time wiring called by PulseToken during finalizeGenesisLP().
    function setPool(address pool_, uint24 fee_) external {
        if (msg.sender != address(pulse)) revert OnlyPulseToken();
        if (pool != address(0)) revert PoolAlreadySet();
        if (pool_ == address(0)) revert ZeroAddress();
        pool = pool_;
        poolFee = fee_;
        emit PoolConfigured(pool_, fee_);
    }

    /// @notice Permissionlessly grows the canonical pool's Uniswap V3 TWAP oracle ring buffer in
    ///         gas-safe steps up to TARGET_ORACLE_CARDINALITY (901 slots = 30m at Base 2s blocks).
    function growOracleCardinality() external returns (uint16 newCardinalityNext) {
        address poolAddr = pool;
        if (poolAddr == address(0)) revert PoolNotSet();
        (,,,, uint16 currentNext,,) = IUniswapV3Pool(poolAddr).slot0();
        if (currentNext >= TARGET_ORACLE_CARDINALITY) return currentNext;
        uint16 target = currentNext + MAX_CARDINALITY_STEP;
        if (target > TARGET_ORACLE_CARDINALITY) target = TARGET_ORACLE_CARDINALITY;
        IUniswapV3Pool(poolAddr).increaseObservationCardinalityNext(target);
        return target;
    }

    /// @notice Returns the maximum PULSE amount eligible for a single flush call right now.
    function previewFlush()
        external
        view
        returns (uint256 swapAmount, uint256 minEthOut, int24 twapTick, bool ready)
    {
        if (pool == address(0)) return (0, 0, 0, false);
        uint256 poolDepth = pulse.balanceOf(pool);
        uint256 bal = pulse.balanceOf(address(this));
        if (poolDepth == 0 || bal == 0) return (0, 0, 0, false);

        uint256 maxChunk = (poolDepth * MAX_POOL_DEPTH_BPS) / BPS_DENOMINATOR;
        if (maxChunk < MIN_FLUSH_FLOOR) return (0, 0, 0, false);

        uint256 effectiveMin = DEFAULT_MIN_FLUSH < maxChunk ? DEFAULT_MIN_FLUSH : maxChunk;
        swapAmount = bal > maxChunk ? maxChunk : bal;
        if (swapAmount < effectiveMin) return (swapAmount, 0, 0, false);

        if (lastFlushTimestamp != 0 && block.timestamp < uint256(lastFlushTimestamp) + FLUSH_COOLDOWN) {
            return (swapAmount, 0, 0, false);
        }

        (bool ok, int24 meanTick, int24 spotTick) = _tryObserveTwap();
        if (!ok) return (swapAmount, 0, 0, false);

        int24 diff = spotTick >= meanTick ? spotTick - meanTick : meanTick - spotTick;
        if (diff > MAX_TICK_DEVIATION) return (swapAmount, 0, meanTick, false);

        uint256 quote = getQuoteAtTick(meanTick, swapAmount, address(pulse), address(weth));
        minEthOut = (quote * (BPS_DENOMINATOR - MAX_SLIPPAGE_BPS)) / BPS_DENOMINATOR;
        ready = minEthOut > 0;
        twapTick = meanTick;
    }

    /// @notice Permissionless keeper function that converts a capped PULSE chunk into ETH for treasury.
    function flushProtocolFeeToEth() external nonReentrant returns (uint256 pulseSwapped, uint256 ethOut) {
        address poolAddr = pool;
        if (poolAddr == address(0)) revert PoolNotSet();

        if (lastFlushTimestamp != 0) {
            uint64 nextAllowed = lastFlushTimestamp + FLUSH_COOLDOWN;
            if (block.timestamp < nextAllowed) revert CooldownActive(nextAllowed);
        }

        uint256 poolDepth = pulse.balanceOf(poolAddr);
        if (poolDepth == 0) revert PoolEmpty();

        uint256 maxChunk = (poolDepth * MAX_POOL_DEPTH_BPS) / BPS_DENOMINATOR;
        if (maxChunk < MIN_FLUSH_FLOOR) revert PoolEmpty();

        uint256 effectiveMin = DEFAULT_MIN_FLUSH < maxChunk ? DEFAULT_MIN_FLUSH : maxChunk;
        uint256 bal = pulse.balanceOf(address(this));
        pulseSwapped = bal > maxChunk ? maxChunk : bal;
        if (pulseSwapped < effectiveMin) {
            revert InsufficientFlushAmount(pulseSwapped, effectiveMin);
        }

        (int24 twapTick, int24 spotTick) = _observeTwap(poolAddr);
        int24 diff = spotTick >= twapTick ? spotTick - twapTick : twapTick - spotTick;
        if (diff > MAX_TICK_DEVIATION) revert TwapDeviationTooHigh(spotTick, twapTick);

        uint256 twapQuote = getQuoteAtTick(twapTick, pulseSwapped, address(pulse), address(weth));
        uint256 minEthOut = (twapQuote * (BPS_DENOMINATOR - MAX_SLIPPAGE_BPS)) / BPS_DENOMINATOR;
        if (minEthOut == 0) revert ZeroTwapQuote();

        lastFlushTimestamp = uint64(block.timestamp);

        pulse.forceApprove(address(swapRouter), pulseSwapped);
        ethOut = swapRouter.exactInputSingle(
            ISwapRouter02.ExactInputSingleParams({
                tokenIn: address(pulse),
                tokenOut: address(weth),
                fee: poolFee,
                recipient: address(this),
                amountIn: pulseSwapped,
                amountOutMinimum: minEthOut,
                sqrtPriceLimitX96: 0
            })
        );
        pulse.forceApprove(address(swapRouter), 0);

        totalPulseConverted += pulseSwapped;
        totalEthSent += ethOut;

        weth.withdraw(ethOut);
        (bool sent,) = treasury.call{value: ethOut}("");
        if (!sent) revert EthTransferFailed();

        emit ProtocolFeeFlushed(pulseSwapped, ethOut, minEthOut, twapTick, msg.sender);
    }

    function _observeTwap(address poolAddr) internal view returns (int24 twapTick, int24 spotTick) {
        uint32[] memory secondsAgos = new uint32[](2);
        secondsAgos[0] = TWAP_WINDOW;
        secondsAgos[1] = 0;

        (int56[] memory tickCumulatives,) = IUniswapV3Pool(poolAddr).observe(secondsAgos);
        int56 tickDelta = tickCumulatives[1] - tickCumulatives[0];
        int56 window = int56(uint56(TWAP_WINDOW));
        twapTick = int24(tickDelta / window);
        if (tickDelta < 0 && (tickDelta % window != 0)) {
            twapTick--;
        }
        (, spotTick,,,,,) = IUniswapV3Pool(poolAddr).slot0();
    }

    function _tryObserveTwap() internal view returns (bool ok, int24 twapTick, int24 spotTick) {
        uint32[] memory secondsAgos = new uint32[](2);
        secondsAgos[0] = TWAP_WINDOW;
        secondsAgos[1] = 0;

        try IUniswapV3Pool(pool).observe(secondsAgos) returns (
            int56[] memory tickCumulatives, uint160[] memory
        ) {
            int56 tickDelta = tickCumulatives[1] - tickCumulatives[0];
            int56 window = int56(uint56(TWAP_WINDOW));
            twapTick = int24(tickDelta / window);
            if (tickDelta < 0 && (tickDelta % window != 0)) {
                twapTick--;
            }
            (, spotTick,,,,,) = IUniswapV3Pool(pool).slot0();
            return (true, twapTick, spotTick);
        } catch {
            return (false, 0, 0);
        }
    }

    /// @notice Computes the exact Uniswap V3 quote amount at a given tick (overflow-safe across full tick range).
    function getQuoteAtTick(int24 tick, uint256 baseAmount, address baseToken, address quoteToken)
        public
        pure
        returns (uint256 quoteAmount)
    {
        uint160 sqrtRatioX96 = getSqrtRatioAtTick(tick);
        if (sqrtRatioX96 <= type(uint128).max) {
            uint256 ratioX192 = uint256(sqrtRatioX96) * uint256(sqrtRatioX96);
            quoteAmount = baseToken < quoteToken
                ? Math.mulDiv(ratioX192, baseAmount, 1 << 192)
                : Math.mulDiv(1 << 192, baseAmount, ratioX192);
        } else {
            uint256 ratioX128 = Math.mulDiv(sqrtRatioX96, sqrtRatioX96, 1 << 64);
            quoteAmount = baseToken < quoteToken
                ? Math.mulDiv(ratioX128, baseAmount, 1 << 128)
                : Math.mulDiv(1 << 128, baseAmount, ratioX128);
        }
    }

    /// @notice Exact Uniswap V3 TickMath.getSqrtRatioAtTick implementation.
    function getSqrtRatioAtTick(int24 tick) public pure returns (uint160 sqrtPriceX96) {
        unchecked {
            uint256 absTick = tick < 0 ? uint256(-int256(tick)) : uint256(int256(tick));
            if (absTick > uint256(int256(MAX_TICK))) revert TickOutOfBounds();

            uint256 ratio = (absTick & 0x1 != 0)
                ? 0xfffcb933bd6fad37aa2d162d1a594001
                : 0x100000000000000000000000000000000;
            if (absTick & 0x2 != 0) ratio = (ratio * 0xfff97272373d413259a46990580e213a) >> 128;
            if (absTick & 0x4 != 0) ratio = (ratio * 0xfff2e50f5f656932ef12357cf3c7fdcc) >> 128;
            if (absTick & 0x8 != 0) ratio = (ratio * 0xffe5caca7e10e4e61c3624eaa0941cd0) >> 128;
            if (absTick & 0x10 != 0) ratio = (ratio * 0xffcb9843d60f6159c9db58835c926644) >> 128;
            if (absTick & 0x20 != 0) ratio = (ratio * 0xff973b41fa98c081472e6896dfb254c0) >> 128;
            if (absTick & 0x40 != 0) ratio = (ratio * 0xff2ea16466c96a3843ec78b326b52861) >> 128;
            if (absTick & 0x80 != 0) ratio = (ratio * 0xfe5dee046a99a2a811c461f1969c3053) >> 128;
            if (absTick & 0x100 != 0) ratio = (ratio * 0xfcbe86c7900a88aedcffc83b479aa3a4) >> 128;
            if (absTick & 0x200 != 0) ratio = (ratio * 0xf987a7253ac413176f2b074cf7815e54) >> 128;
            if (absTick & 0x400 != 0) ratio = (ratio * 0xf3392b0822b70005940c7a398e4b70f3) >> 128;
            if (absTick & 0x800 != 0) ratio = (ratio * 0xe7159475a2c29b7443b29c7fa6e889d9) >> 128;
            if (absTick & 0x1000 != 0) ratio = (ratio * 0xd097f3bdfd2022b8845ad8f792aa5825) >> 128;
            if (absTick & 0x2000 != 0) ratio = (ratio * 0xa9f746462d870fdf8a65dc1f90e061e5) >> 128;
            if (absTick & 0x4000 != 0) ratio = (ratio * 0x70d869a156d2a1b890bb3df62baf32f7) >> 128;
            if (absTick & 0x8000 != 0) ratio = (ratio * 0x31be135f97d08fd981231505542fcfa6) >> 128;
            if (absTick & 0x10000 != 0) ratio = (ratio * 0x9aa508b5b7a84e1c677de54f3e99bc9) >> 128;
            if (absTick & 0x20000 != 0) ratio = (ratio * 0x5d6af8dedb81196699c329225ee604) >> 128;
            if (absTick & 0x40000 != 0) ratio = (ratio * 0x2216e584f5fa1ea926041bedfe98) >> 128;
            if (absTick & 0x80000 != 0) ratio = (ratio * 0x48a170391f7dc42444e8fa2) >> 128;

            if (tick > 0) ratio = type(uint256).max / ratio;
            sqrtPriceX96 = uint160((ratio >> 32) + (ratio % (1 << 32) == 0 ? 0 : 1));
        }
    }

    /// @notice Returns the largest tick such that getSqrtRatioAtTick(tick) <= sqrtPriceX96.
    function getTickAtSqrtRatio(uint160 sqrtPriceX96) external pure returns (int24) {
        int24 lo = MIN_TICK;
        int24 hi = MAX_TICK;
        while (lo < hi) {
            int24 mid = lo + ((hi - lo + 1) / 2);
            if (getSqrtRatioAtTick(mid) <= sqrtPriceX96) {
                lo = mid;
            } else {
                hi = mid - 1;
            }
        }
        return lo;
    }
}
