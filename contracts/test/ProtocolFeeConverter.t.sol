// SPDX-License-Identifier: MIT
pragma solidity ^0.8.34;

import {Test} from "forge-std/Test.sol";
import {PulseToken} from "../src/PulseToken.sol";
import {ProtocolFeeConverter} from "../src/ProtocolFeeConverter.sol";
import {
    MockNonfungiblePositionManager,
    MockSwapRouter02,
    MockUniswapV3Factory,
    MockUniswapV3Pool,
    MockWETH9
} from "./mocks/MockUniswapV3.sol";

contract ProtocolFeeConverterTest is Test {
    PulseToken public token;
    ProtocolFeeConverter public converter;
    MockWETH9 public weth;
    MockUniswapV3Factory public factory;
    MockNonfungiblePositionManager public npm;
    MockSwapRouter02 public router;

    address public treasury = makeAddr("treasury");

    function setUp() public {
        vm.warp(1_796_083_200);
        weth = new MockWETH9();
        factory = new MockUniswapV3Factory();
        npm = new MockNonfungiblePositionManager(address(factory));
        router = new MockSwapRouter02(address(factory));

        token = new PulseToken(
            treasury,
            address(weth),
            address(npm),
            address(router),
            uint64(block.timestamp),
            14
        );
        converter = token.feeConverter();

        // Complete 200-participant Genesis (200 * 0.01 ETH = 2.0 ETH) -> 100,000 PULSE + 2.0 ETH in LP
        for (uint256 i = 0; i < 200; ++i) {
            address u = makeAddr(string.concat("g_", vm.toString(i)));
            bytes32 sec = keccak256(abi.encodePacked("s_", i));
            bytes32 vh = token.computeVaultHash(sec);
            vm.deal(u, 1 ether);
            vm.prank(u);
            token.joinGenesis{value: 0.01 ether}(vh, address(0));
        }
        vm.warp(token.genesisEnd());
        token.finalizeGenesisLP();

        // Generate substantial converter balance (~1,000 PULSE) via miner exits
        for (uint256 i = 0; i < 200; ++i) {
            address u = makeAddr(string.concat("g_", vm.toString(i)));
            vm.prank(u);
            token.claimGenesis();
        }
        // Exit 20 miners (500 each -> ~10,000 PULSE exited -> ~1,500 PULSE total fees -> ~150+ PULSE to converter)
        for (uint256 i = 0; i < 20; ++i) {
            address u = makeAddr(string.concat("g_", vm.toString(i)));
            vm.prank(u);
            token.switchToTrader(keccak256(abi.encodePacked("s_", i)), new uint64[](0));
        }

        // Advance 31 minutes so 30-min TWAP window is populated
        skip(31 minutes);
    }

    function test_Flush_CapsAtQuarterPercentPoolDepth_AndSendsEthToTreasury() public {
        // Send extra PULSE into converter so balance > 0.25% of pool depth (100,000 * 0.25% = 250 PULSE)
        address trader = makeAddr("g_0");
        vm.prank(trader);
        assertTrue(token.transfer(address(converter), 400e18));

        uint256 poolDepth = token.balanceOf(token.lpPool());
        uint256 expectedMaxChunk = (poolDepth * 25) / 10_000; // 250 PULSE
        assertGt(token.balanceOf(address(converter)), expectedMaxChunk);

        uint256 treasuryEthBefore = treasury.balance;
        (uint256 previewSwap, uint256 previewMinEth,, bool ready) = converter.previewFlush();
        assertTrue(ready);
        assertEq(previewSwap, expectedMaxChunk);
        assertGt(previewMinEth, 0);

        // Anyone (permissionless keeper) can trigger flushProtocolFeeToEth()
        address keeper = makeAddr("keeper");
        vm.prank(keeper);
        (uint256 swapped, uint256 ethOut) = converter.flushProtocolFeeToEth();

        assertEq(swapped, expectedMaxChunk);
        assertGe(ethOut, previewMinEth);
        assertEq(treasury.balance, treasuryEthBefore + ethOut);
        assertEq(converter.totalPulseConverted(), expectedMaxChunk);
        assertEq(converter.totalEthSent(), ethOut);
    }

    function test_Flush_EnforcesCooldownBetweenChunks() public {
        address trader = makeAddr("g_0");
        vm.prank(trader);
        assertTrue(token.transfer(address(converter), 400e18));

        converter.flushProtocolFeeToEth();

        // Immediate second call reverts CooldownActive (blocks single-block multi-call depth bypass!)
        vm.expectRevert(
            abi.encodeWithSelector(
                ProtocolFeeConverter.CooldownActive.selector,
                uint64(vm.getBlockTimestamp() + converter.FLUSH_COOLDOWN())
            )
        );
        converter.flushProtocolFeeToEth();

        // After 5 minutes cooldown, second chunk succeeds!
        skip(5 minutes);
        (uint256 swapped2, uint256 ethOut2) = converter.flushProtocolFeeToEth();
        assertGt(swapped2, 0);
        assertGt(ethOut2, 0);
    }

    function test_Flush_RejectsManipulatedSpotTwapDeviation() public {
        MockUniswapV3Pool pool = MockUniswapV3Pool(token.lpPool());
        (, int24 currentTick,,,,,) = pool.slot0();

        // Simulate spot pushed 500 ticks away from 30-min TWAP (sandwich attack!)
        pool.setSpotAndTwapTicks(currentTick + 500, currentTick);

        vm.expectRevert(
            abi.encodeWithSelector(
                ProtocolFeeConverter.TwapDeviationTooHigh.selector, currentTick + 500, currentTick
            )
        );
        converter.flushProtocolFeeToEth();
    }

    function test_Flush_AllowsNormalLaunchSlippageWithin350Bps() public {
        // Simulate 2.5% normal post-launch price drift + pool fee below 30m TWAP (within 3.5% MAX_SLIPPAGE_BPS)
        router.setForcedSlippageBps(250);
        uint256 treasuryBefore = treasury.balance;
        (uint256 swapped, uint256 ethOut) = converter.flushProtocolFeeToEth();
        assertGt(swapped, 0);
        assertGt(ethOut, 0);
        assertEq(treasury.balance, treasuryBefore + ethOut);
    }

    function test_Flush_RejectsExcessiveSwapSlippage() public {
        // Simulate 5% MEV sandwich execution slippage below TWAP quote (exceeds 3.5% MAX_SLIPPAGE_BPS)
        router.setForcedSlippageBps(500);
        vm.expectRevert("TOO_LITTLE_RECEIVED");
        converter.flushProtocolFeeToEth();
    }

    function test_AccessControl_OnlyPulseSetsPoolOnce_AndOnlyWethSendsEth() public {
        vm.expectRevert(ProtocolFeeConverter.OnlyPulseToken.selector);
        converter.setPool(address(0x1234), 3000);

        vm.prank(address(token));
        vm.expectRevert(ProtocolFeeConverter.PoolAlreadySet.selector);
        converter.setPool(address(0x1234), 3000);

        vm.deal(address(this), 1 ether);
        (bool ok,) = address(converter).call{value: 0.1 ether}("");
        assertFalse(ok);
    }

    function test_QuoteAtTick_ExtremeTicksNoOverflow() public view {
        uint256 qPos = converter.getQuoteAtTick(100_000, 100e18, address(0x1), address(0x2));
        uint256 qNeg = converter.getQuoteAtTick(-100_000, 100e18, address(0x1), address(0x2));
        uint256 qExtremeHigh = converter.getQuoteAtTick(500_000, 1e18, address(0x1), address(0x2));
        assertGt(qPos, 0);
        assertGt(qNeg, 0);
        assertGt(qExtremeHigh, 0);
    }

    function test_GetTickAtSqrtRatio_RoundTripsFullTickRange() public view {
        int24[7] memory ticks =
            [int24(-887272), int24(-127160), int24(-1), int24(0), int24(1), int24(127160), int24(887272)];
        for (uint256 i = 0; i < ticks.length; ++i) {
            uint160 sq = converter.getSqrtRatioAtTick(ticks[i]);
            assertEq(converter.getTickAtSqrtRatio(sq), ticks[i]);
            if (ticks[i] < 887272) {
                // One wei above tick's sqrtPrice still maps to ticks[i] (largest tick <= sqrtPrice)
                assertEq(converter.getTickAtSqrtRatio(sq + 1), ticks[i]);
            }
        }
    }

    function test_GrowOracleCardinality_StepsSafelyToBase30MinDepth() public {
        MockUniswapV3Pool pool = MockUniswapV3Pool(token.lpPool());
        (,,,, uint16 initialNext,,) = pool.slot0();
        assertEq(initialNext, 180);

        // Step-grow permissionlessly up to 901 (30m @ 2s Base blocks) in gas-safe 180-slot increments
        assertEq(converter.growOracleCardinality(), 360);
        assertEq(converter.growOracleCardinality(), 540);
        assertEq(converter.growOracleCardinality(), 720);
        assertEq(converter.growOracleCardinality(), 900);
        assertEq(converter.growOracleCardinality(), 901);
        // Already at target -> idempotent no-op
        assertEq(converter.growOracleCardinality(), 901);
        (,,,, uint16 finalNext,,) = pool.slot0();
        assertEq(finalNext, 901);
    }
}
