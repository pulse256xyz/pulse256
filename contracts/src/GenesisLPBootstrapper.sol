// SPDX-License-Identifier: MIT
pragma solidity ^0.8.34;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ProtocolFeeConverter} from "./ProtocolFeeConverter.sol";
import {INonfungiblePositionManager, IUniswapV3Pool, IWETH9} from "./interfaces/IUniswapV3.sol";

/// @title GenesisLPBootstrapper
/// @notice Single-use immutable Uniswap V3 LP creation, 4-tier anti-griefing price reset,
///         dual single-sided fallback, and 0xdead NFT burn helper strictly owned by PulseToken.
contract GenesisLPBootstrapper {
    address public immutable pulseToken;
    IWETH9 public immutable weth;
    INonfungiblePositionManager public immutable positionManager;
    ProtocolFeeConverter public immutable feeConverter;
    address public immutable burnAddress;

    // Transient Uniswap V3 pool-reset guard (only active during createAndBurnGenesisLP)
    address private _resettingPool;
    uint160 private _resetTargetSqrt;
    uint256 private _resetPulseBudget;
    uint256 private _resetInitPulse;
    uint256 private _resetInitWeth;
    bool private _resetRequireTarget;

    error OnlyPulseToken();
    error EthTransferFailed();
    error PoolGriefed();
    error InvalidSwapCallback();

    event GenesisLpPositionBurned(
        address indexed pool,
        uint24 fee,
        uint256 indexed tokenId,
        int24 tickLower,
        int24 tickUpper,
        uint256 pulseUsed,
        uint256 wethUsed,
        address indexed burnAddress
    );

    constructor(
        address pulseToken_,
        address weth_,
        address positionManager_,
        address feeConverter_,
        address burnAddress_
    ) {
        pulseToken = pulseToken_;
        weth = IWETH9(weth_);
        positionManager = INonfungiblePositionManager(positionManager_);
        feeConverter = ProtocolFeeConverter(payable(feeConverter_));
        burnAddress = burnAddress_;
    }

    function createAndBurnGenesisLP(uint256 lpPulseDesired, uint256 genesisEth)
        external
        returns (
            address poolAddr,
            uint24 chosenFee,
            uint256 tokenId,
            uint256 pulseUsed,
            uint256 wethUsed
        )
    {
        if (msg.sender != pulseToken) revert OnlyPulseToken();

        bool pulseIsToken0 = pulseToken < address(weth);
        address token0 = pulseIsToken0 ? pulseToken : address(weth);
        address token1 = pulseIsToken0 ? address(weth) : pulseToken;
        uint160 targetSqrtPriceX96 = _computeSqrtPriceX96(
            pulseIsToken0 ? lpPulseDesired : genesisEth,
            pulseIsToken0 ? genesisEth : lpPulseDesired
        );

        uint24[4] memory feeTiers = [uint24(3000), uint24(10000), uint24(500), uint24(100)];
        int24[4] memory tickSpacings = [int24(60), int24(200), int24(10), int24(1)];
        int24[4] memory maxTicks = [int24(887220), int24(887200), int24(887270), int24(887272)];

        address[4] memory candidates;
        int24 tickBound;
        int24 spacing;
        int24 fallbackTick;
        int24 targetTick;
        bool dualFallback;

        for (uint256 attempt = 0; attempt < 5; ++attempt) {
            bool isFallbackPass = (attempt == 4);
            uint256 idx = isFallbackPass ? 0 : attempt;
            uint24 fee = feeTiers[idx];
            int24 curSpacing = tickSpacings[idx];
            int24 curBound = maxTicks[idx];
            address candidate = isFallbackPass
                ? candidates[0]
                : positionManager.createAndInitializePoolIfNecessary(token0, token1, fee, targetSqrtPriceX96);
            if (!isFallbackPass) candidates[idx] = candidate;

            (uint160 currentSqrt, int24 slotTick,,,,,) = IUniswapV3Pool(candidate).slot0();
            bool shouldSweep = isFallbackPass
                ? ((pulseIsToken0 && slotTick >= curBound - curSpacing)
                    || (!pulseIsToken0 && slotTick <= -curBound + curSpacing))
                : (currentSqrt != targetSqrtPriceX96);

            if (shouldSweep) {
                bool zeroForOne = currentSqrt > targetSqrtPriceX96;
                uint256 sweepBudget = isFallbackPass ? lpPulseDesired / 1000 : lpPulseDesired / 5;
                int256 amountSpec = (zeroForOne == pulseIsToken0 && sweepBudget > 0)
                    ? int256(sweepBudget)
                    : int256(1);
                _resettingPool = candidate;
                _resetTargetSqrt = targetSqrtPriceX96;
                _resetPulseBudget = sweepBudget;
                _resetInitPulse = lpPulseDesired;
                _resetInitWeth = genesisEth;
                _resetRequireTarget = !isFallbackPass;
                try IUniswapV3Pool(candidate).swap(
                    address(this), zeroForOne, amountSpec, targetSqrtPriceX96, ""
                ) {} catch {}
                _resettingPool = address(0);
                _resetTargetSqrt = 0;
                _resetPulseBudget = 0;
                _resetInitPulse = 0;
                _resetInitWeth = 0;
                _resetRequireTarget = false;
                (currentSqrt, slotTick,,,,,) = IUniswapV3Pool(candidate).slot0();
            }

            if (isFallbackPass) {
                dualFallback = true;
                poolAddr = candidate;
                chosenFee = fee;
                tickBound = curBound;
                spacing = curSpacing;
                fallbackTick = slotTick;
                targetTick = feeConverter.getTickAtSqrtRatio(targetSqrtPriceX96);
                break;
            }

            if (_isWithinTargetSqrt(currentSqrt, targetSqrtPriceX96)) {
                poolAddr = candidate;
                chosenFee = fee;
                tickBound = curBound;
                spacing = curSpacing;
                break;
            }
        }

        IUniswapV3Pool(poolAddr).increaseObservationCardinalityNext(180);

        IERC20 pulse = IERC20(pulseToken);
        if (!pulse.approve(address(positionManager), pulse.balanceOf(address(this)))) {
            revert EthTransferFailed();
        }
        if (!weth.approve(address(positionManager), weth.balanceOf(address(this)))) {
            revert EthTransferFailed();
        }

        for (uint256 pass = 0; pass < 2; ++pass) {
            int24 tl;
            int24 tu;
            uint256 a0;
            uint256 a1;
            uint256 m0;
            uint256 m1;

            if (!dualFallback && pass == 0) {
                tl = -tickBound;
                tu = tickBound;
                uint256 pAvail = pulse.balanceOf(address(this));
                uint256 wAvail = weth.balanceOf(address(this));
                uint256 matchedW = Math.mulDiv(pAvail, genesisEth, lpPulseDesired);
                if (matchedW > wAvail) matchedW = wAvail;
                a0 = pulseIsToken0 ? pAvail : matchedW;
                a1 = pulseIsToken0 ? matchedW : pAvail;
                m0 = (a0 * 98) / 100;
                m1 = (a1 * 98) / 100;
            } else if (!dualFallback || pass == 0) {
                uint256 wAvail = weth.balanceOf(address(this));
                if (!dualFallback && wAvail < 1e9) break;
                int24 refTick = fallbackTick;
                int24 capTick = targetTick;
                if (!dualFallback) {
                    (, refTick,,,,,) = IUniswapV3Pool(poolAddr).slot0();
                    capTick = refTick;
                }
                (tl, tu) = _singleSidedWethBounds(refTick, capTick, spacing, tickBound, pulseIsToken0);
                if (tl >= tu) {
                    if (dualFallback) revert PoolGriefed();
                    break;
                }
                a0 = pulseIsToken0 ? 0 : wAvail;
                a1 = pulseIsToken0 ? wAvail : 0;
                if (dualFallback) {
                    m0 = (a0 * 98) / 100;
                    m1 = (a1 * 98) / 100;
                }
            } else {
                int24 curFloored = _floorTick(fallbackTick, spacing);
                (tl, tu) = pulseIsToken0
                    ? (curFloored + spacing, tickBound)
                    : (-tickBound, curFloored);
                if (tl >= tu) revert PoolGriefed();
                uint256 pAvail = pulse.balanceOf(address(this));
                a0 = pulseIsToken0 ? pAvail : 0;
                a1 = pulseIsToken0 ? 0 : pAvail;
                m0 = (a0 * 98) / 100;
                m1 = (a1 * 98) / 100;
            }

            (uint256 mintedId,, uint256 u0, uint256 u1) = positionManager.mint(
                INonfungiblePositionManager.MintParams({
                    token0: token0,
                    token1: token1,
                    fee: chosenFee,
                    tickLower: tl,
                    tickUpper: tu,
                    amount0Desired: a0,
                    amount1Desired: a1,
                    amount0Min: m0,
                    amount1Min: m1,
                    recipient: address(this),
                    deadline: block.timestamp
                })
            );
            positionManager.transferFrom(address(this), burnAddress, mintedId);
            uint256 passPulse = pulseIsToken0 ? u0 : u1;
            uint256 passWeth = pulseIsToken0 ? u1 : u0;
            if (pass == 0) tokenId = mintedId;
            pulseUsed += passPulse;
            wethUsed += passWeth;
            emit GenesisLpPositionBurned(
                poolAddr, chosenFee, mintedId, tl, tu, passPulse, passWeth, burnAddress
            );
        }

        if (!pulse.approve(address(positionManager), 0)) revert EthTransferFailed();
        if (!weth.approve(address(positionManager), 0)) revert EthTransferFailed();

        // Return leftover tick-rounding PULSE to PulseToken for reserve restoration; burn tiny WETH dust
        uint256 leftoverPulse = pulse.balanceOf(address(this));
        if (leftoverPulse > 0) {
            if (!pulse.transfer(pulseToken, leftoverPulse)) revert EthTransferFailed();
        }
        uint256 leftoverWeth = weth.balanceOf(address(this));
        if (leftoverWeth > 0) {
            if (!weth.transfer(burnAddress, leftoverWeth)) revert EthTransferFailed();
        }
    }

    function uniswapV3SwapCallback(int256 amount0Delta, int256 amount1Delta, bytes calldata) external {
        address pool = _resettingPool;
        if (msg.sender != pool || pool == address(0)) revert InvalidSwapCallback();

        if (_resetRequireTarget) {
            (uint160 postSqrt,,,,,,) = IUniswapV3Pool(pool).slot0();
            if (!_isWithinTargetSqrt(postSqrt, _resetTargetSqrt)) revert InvalidSwapCallback();
        }

        bool pulseIsToken0 = pulseToken < address(weth);
        int256 pulseDelta = pulseIsToken0 ? amount0Delta : amount1Delta;
        int256 wethDelta = pulseIsToken0 ? amount1Delta : amount0Delta;
        if (wethDelta > 0 || pulseDelta > int256(_resetPulseBudget)) revert InvalidSwapCallback();

        if (pulseDelta > 0) {
            uint256 paid = uint256(pulseDelta);
            if (paid > _resetInitPulse / 1000) {
                uint256 wethReceived = wethDelta < 0 ? uint256(-wethDelta) : 0;
                if (wethReceived * _resetInitPulse * 100 < paid * _resetInitWeth * 98) {
                    revert InvalidSwapCallback();
                }
            }
            _resetPulseBudget -= paid;
            if (!IERC20(pulseToken).transfer(pool, paid)) revert EthTransferFailed();
        }
    }

    function _floorTick(int24 tick, int24 spacing) internal pure returns (int24) {
        int24 rem = tick % spacing;
        return rem < 0 ? tick - rem - spacing : tick - rem;
    }

    function _singleSidedWethBounds(
        int24 curTick,
        int24 targetTick,
        int24 spacing,
        int24 tickBound,
        bool pulseIsToken0
    ) internal pure returns (int24 lower, int24 upper) {
        int24 curFloored = _floorTick(curTick, spacing);
        int24 targetFloored = _floorTick(targetTick, spacing);
        if (pulseIsToken0) {
            lower = -tickBound;
            upper = targetFloored < curFloored ? targetFloored : curFloored;
        } else {
            int24 minLower = curFloored + spacing;
            int24 targetCeil = targetFloored + spacing;
            lower = targetCeil > minLower ? targetCeil : minLower;
            upper = tickBound;
        }
    }

    function _isWithinTargetSqrt(uint160 actual, uint160 target) internal pure returns (bool) {
        unchecked {
            uint256 diff = actual > target ? uint256(actual) - target : uint256(target) - actual;
            return diff * 250 <= uint256(target);
        }
    }

    function _computeSqrtPriceX96(uint256 amount0, uint256 amount1) internal pure returns (uint160) {
        if (amount1 / amount0 < (uint256(1) << 64)) {
            uint256 ratioX192 = Math.mulDiv(amount1, uint256(1) << 192, amount0);
            return uint160(Math.sqrt(ratioX192));
        }
        uint256 ratioX128 = Math.mulDiv(amount1, uint256(1) << 128, amount0);
        return uint160(Math.sqrt(ratioX128) << 32);
    }
}
