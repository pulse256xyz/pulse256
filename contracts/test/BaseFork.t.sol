// SPDX-License-Identifier: MIT
pragma solidity ^0.8.34;

import {Test} from "forge-std/Test.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {PulseToken} from "../src/PulseToken.sol";
import {ProtocolFeeConverter} from "../src/ProtocolFeeConverter.sol";
import {
    INonfungiblePositionManager,
    IUniswapV3Factory,
    IUniswapV3Pool,
    ISwapRouter02,
    IWETH9
} from "../src/interfaces/IUniswapV3.sol";

interface IQuoterV2 {
    struct QuoteExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint256 amountIn;
        uint24 fee;
        uint160 sqrtPriceLimitX96;
    }

    function quoteExactInputSingle(QuoteExactInputSingleParams memory params)
        external
        returns (
            uint256 amountOut,
            uint160 sqrtPriceX96After,
            uint32 initializedTicksCrossed,
            uint256 gasEstimate
        );
}

/// @notice Real Base Mainnet (8453) fork tests verifying live Uniswap V3 LP creation, NFT burn to 0xdead,
///         anti-griefing against real UniswapV3Pool, real TWAP-guarded ProtocolFeeConverter flush, and
///         native ETH -> PULSE in-app buy via QuoterV2 + SwapRouter02.
///         Automatically skips when BASE_RPC_URL is unset; runs against live Base Mainnet when provided.
contract BaseForkTest is Test {
    address internal constant BASE_WETH = 0x4200000000000000000000000000000000000006;
    address internal constant BASE_FACTORY = 0x33128a8fC17869897dcE68Ed026d694621f6FDfD;
    address internal constant BASE_NPM = 0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1;
    address internal constant BASE_ROUTER = 0x2626664c2603336E57B271c5C0b26F421741e481;
    address internal constant BASE_QUOTER_V2 = 0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a;

    function _maybeForkBase() internal returns (bool) {
        string memory rpcUrl = vm.envOr("BASE_RPC_URL", string(""));
        if (bytes(rpcUrl).length == 0) {
            return false;
        }
        vm.createSelectFork(rpcUrl);
        return true;
    }

    function testFork_BaseMainnet_FinalizeGenesisLP_BurnsRealUniswapV3NFT_AndFlushesWithRealTWAP()
        public
    {
        if (!_maybeForkBase()) return;

        address treasury = makeAddr("base_treasury");

        PulseToken token = new PulseToken(
            treasury,
            BASE_WETH,
            BASE_NPM,
            BASE_ROUTER,
            uint64(block.timestamp),
            18
        );
        ProtocolFeeConverter converter = token.feeConverter();

        // 20 Genesis participants * 0.1 ETH = 2.0 ETH target -> 100,000 PULSE matched with 2.0 ETH
        address[] memory users = new address[](20);
        bytes32[] memory secrets = new bytes32[](20);
        for (uint256 i = 0; i < 20; ++i) {
            users[i] = makeAddr(string.concat("base_u_", vm.toString(i)));
            secrets[i] = keccak256(abi.encodePacked("base_s_", i));
            bytes32 vh = token.computeVaultHash(secrets[i]);
            vm.deal(users[i], 1 ether);
            vm.prank(users[i]);
            token.joinGenesis{value: 0.1 ether}(vh, address(0));
        }

        // Finalize Genesis LP on real Base Mainnet Uniswap V3
        vm.warp(token.genesisEnd());
        token.finalizeGenesisLP();

        assertTrue(token.genesisFinalized());
        address pool = token.lpPool();
        assertTrue(pool != address(0));
        assertEq(INonfungiblePositionManager(BASE_NPM).ownerOf(token.burnedLpTokenId()), token.BURN_ADDRESS());
        assertGt(IUniswapV3Pool(pool).liquidity(), 0);
        assertEq(address(token).balance, 0);

        // Claim & exit 8 miners to accumulate converter PULSE balance (> 10 PULSE threshold)
        for (uint256 i = 0; i < 8; ++i) {
            vm.prank(users[i]);
            token.claimGenesis();
            vm.prank(users[i]);
            token.switchToTrader(secrets[i], new uint64[](0));
        }

        // Perform a tiny Trader buy on real Base Uniswap V3 to write an observation & advance 35 min for TWAP
        address trader = makeAddr("base_trader");
        vm.deal(trader, 1 ether);
        vm.startPrank(trader);
        IWETH9(BASE_WETH).deposit{value: 0.001 ether}();
        IWETH9(BASE_WETH).approve(BASE_ROUTER, 0.001 ether);
        ISwapRouter02(BASE_ROUTER).exactInputSingle(
            ISwapRouter02.ExactInputSingleParams({
                tokenIn: BASE_WETH,
                tokenOut: address(token),
                fee: token.lpFee(),
                recipient: trader,
                amountIn: 0.001 ether,
                amountOutMinimum: 1,
                sqrtPriceLimitX96: 0
            })
        );
        vm.stopPrank();

        skip(35 minutes);
        vm.roll(vm.getBlockNumber() + 1050);

        // Flush ProtocolFeeConverter against real Base Uniswap V3 30-min TWAP!
        uint256 treasuryEthBefore = treasury.balance;
        uint256 maxChunk = (token.balanceOf(pool) * 25) / 10_000;
        (uint256 swapped, uint256 ethOut) = converter.flushProtocolFeeToEth();

        assertGt(swapped, 0);
        assertLe(swapped, maxChunk);
        assertGt(ethOut, 0);
        assertEq(treasury.balance, treasuryEthBefore + ethOut);
    }

    function testFork_BaseMainnet_DefeatsPreInitializedRealPoolGriefing() public {
        if (!_maybeForkBase()) return;

        PulseToken token = new PulseToken(
            makeAddr("t2"),
            BASE_WETH,
            BASE_NPM,
            BASE_ROUTER,
            uint64(block.timestamp),
            18
        );

        for (uint256 i = 0; i < 20; ++i) {
            address u = makeAddr(string.concat("grief_u_", vm.toString(i)));
            vm.deal(u, 1 ether);
            vm.prank(u);
            token.joinGenesis{value: 0.1 ether}(keccak256(abi.encodePacked("gs_", i)), address(0));
        }

        // Attacker pre-creates & initializes the real Uniswap V3 3000-fee pool at 1:1 before Hour 24!
        (address t0, address t1) =
            address(token) < BASE_WETH ? (address(token), BASE_WETH) : (BASE_WETH, address(token));
        address griefedPool = INonfungiblePositionManager(BASE_NPM).createAndInitializePoolIfNecessary(
            t0, t1, 3000, uint160(1 << 96)
        );
        assertEq(IUniswapV3Pool(griefedPool).liquidity(), 0);

        // finalizeGenesisLP() resets the 0-liquidity pool cleanly to the fair Genesis price and succeeds!
        vm.warp(token.genesisEnd());
        token.finalizeGenesisLP();

        assertTrue(token.genesisFinalized());
        assertEq(INonfungiblePositionManager(BASE_NPM).ownerOf(token.burnedLpTokenId()), token.BURN_ADDRESS());
        assertGt(IUniswapV3Pool(token.lpPool()).liquidity(), 0);
    }

    function testFork_BaseMainnet_DefeatsSingleSidedWethGriefingAcrossFeeTiers() public {
        if (!_maybeForkBase()) return;

        PulseToken token = new PulseToken(
            makeAddr("t3"),
            BASE_WETH,
            BASE_NPM,
            BASE_ROUTER,
            uint64(block.timestamp),
            18
        );

        for (uint256 i = 0; i < 20; ++i) {
            address u = makeAddr(string.concat("ss_u_", vm.toString(i)));
            vm.deal(u, 1 ether);
            vm.prank(u);
            token.joinGenesis{value: 0.1 ether}(keccak256(abi.encodePacked("ss_s_", i)), address(0));
        }

        // Attacker has 0 PULSE and only dust WETH: pre-initializes fee tier 3000 at a far skewed price
        // AND mints a single-sided WETH position strictly between currentTick and targetTick!
        bool pulseIsToken0 = address(token) < BASE_WETH;
        (address t0, address t1) = pulseIsToken0
            ? (address(token), BASE_WETH)
            : (BASE_WETH, address(token));
        address attacker = makeAddr("weth_griefer");
        vm.deal(attacker, 1 ether);
        vm.startPrank(attacker);
        IWETH9(BASE_WETH).deposit{value: 0.01 ether}();
        IWETH9(BASE_WETH).approve(BASE_NPM, 0.01 ether);

        // Initialize at 1:1 (tick 0). Target price for 5000 PULSE / 0.015 WETH is ~tick -127160 (if PULSE=t0) or +127160 (if WETH=t0).
        // Place single-sided WETH strictly between tick 0 and targetTick!
        uint160 initSqrt = uint160(1 << 96); // tick 0
        INonfungiblePositionManager(BASE_NPM).createAndInitializePoolIfNecessary(t0, t1, 3000, initSqrt);

        INonfungiblePositionManager(BASE_NPM).mint(
            INonfungiblePositionManager.MintParams({
                token0: t0,
                token1: t1,
                fee: 3000,
                tickLower: pulseIsToken0 ? int24(-60000) : int24(59940),
                tickUpper: pulseIsToken0 ? int24(-59940) : int24(60000),
                amount0Desired: pulseIsToken0 ? 0 : 1000, // 1000 wei single-sided WETH, 0 PULSE
                amount1Desired: pulseIsToken0 ? 1000 : 0,
                amount0Min: 0,
                amount1Min: 0,
                recipient: attacker,
                deadline: block.timestamp + 1 hours
            })
        );
        vm.stopPrank();

        // finalizeGenesisLP() defeats the single-sided WETH griefing tick and burns the real LP NFT to 0xdead!
        vm.warp(token.genesisEnd());
        token.finalizeGenesisLP();

        assertTrue(token.genesisFinalized());
        assertEq(INonfungiblePositionManager(BASE_NPM).ownerOf(token.burnedLpTokenId()), token.BURN_ADDRESS());
        assertGt(IUniswapV3Pool(token.lpPool()).liquidity(), 0);
        assertEq(address(token).balance, 0);
        assertLe(
            token.totalSupply() + token.totalBurned() + token.remainingReserve() + token.genesisUnclaimedAllocated(),
            token.MAX_SUPPLY()
        );
    }

    function testFork_BaseMainnet_TWAPSurvives25ActiveSwapsAfterCardinalityGrowth() public {
        if (!_maybeForkBase()) return;

        address treasury = makeAddr("t4");
        PulseToken token = new PulseToken(
            treasury,
            BASE_WETH,
            BASE_NPM,
            BASE_ROUTER,
            uint64(block.timestamp),
            18
        );
        ProtocolFeeConverter converter = token.feeConverter();

        address[] memory users = new address[](20);
        bytes32[] memory secrets = new bytes32[](20);
        for (uint256 i = 0; i < 20; ++i) {
            users[i] = makeAddr(string.concat("twap_u_", vm.toString(i)));
            secrets[i] = keccak256(abi.encodePacked("twap_s_", i));
            bytes32 vh = token.computeVaultHash(secrets[i]);
            vm.deal(users[i], 1 ether);
            vm.prank(users[i]);
            token.joinGenesis{value: 0.1 ether}(vh, address(0));
        }

        vm.warp(token.genesisEnd());
        token.finalizeGenesisLP();

        // Verify initial cardinality is 180 and step-grow cleanly to 901 (full 30m @ 2s Base blocks)
        address pool = token.lpPool();
        (,,,, uint16 initNext,,) = IUniswapV3Pool(pool).slot0();
        assertEq(initNext, 180);
        for (uint256 s = 0; s < 5; ++s) {
            converter.growOracleCardinality();
        }
        (,,,, uint16 grownNext,,) = IUniswapV3Pool(pool).slot0();
        assertEq(grownNext, 901);

        // Accumulate converter fee balance
        for (uint256 i = 0; i < 8; ++i) {
            vm.prank(users[i]);
            token.claimGenesis();
            vm.prank(users[i]);
            token.switchToTrader(secrets[i], new uint64[](0));
        }

        // Advance 35 minutes and execute 25 consecutive 2-second-spaced swaps (which would wrap a 20-slot oracle!)
        address trader = makeAddr("active_trader");
        vm.deal(trader, 1 ether);
        vm.startPrank(trader);
        IWETH9(BASE_WETH).deposit{value: 0.05 ether}();
        IWETH9(BASE_WETH).approve(BASE_ROUTER, 0.05 ether);

        // Write initial observation then warp 35 minutes
        ISwapRouter02(BASE_ROUTER).exactInputSingle(
            ISwapRouter02.ExactInputSingleParams({
                tokenIn: BASE_WETH,
                tokenOut: address(token),
                fee: token.lpFee(),
                recipient: trader,
                amountIn: 1e13,
                amountOutMinimum: 1,
                sqrtPriceLimitX96: 0
            })
        );
        skip(35 minutes);

        for (uint256 k = 0; k < 25; ++k) {
            skip(2);
            vm.roll(vm.getBlockNumber() + 1);
            ISwapRouter02(BASE_ROUTER).exactInputSingle(
                ISwapRouter02.ExactInputSingleParams({
                    tokenIn: BASE_WETH,
                    tokenOut: address(token),
                    fee: token.lpFee(),
                    recipient: trader,
                    amountIn: 1e12,
                    amountOutMinimum: 1,
                    sqrtPriceLimitX96: 0
                })
            );
        }
        vm.stopPrank();

        // Flush succeeds cleanly against real Base 30-min TWAP despite 25 rapid swaps!
        uint256 treasuryBefore = treasury.balance;
        (uint256 swapped, uint256 ethOut) = converter.flushProtocolFeeToEth();
        assertGt(swapped, 0);
        assertGt(ethOut, 0);
        assertEq(treasury.balance, treasuryBefore + ethOut);
    }

    function testFork_BaseMainnet_Rejects0Point7PercentSkewedRealPoolInsteadOfSlippageRevert()
        public
    {
        if (!_maybeForkBase()) return;

        PulseToken token = new PulseToken(
            makeAddr("t5"),
            BASE_WETH,
            BASE_NPM,
            BASE_ROUTER,
            uint64(block.timestamp),
            18
        );

        for (uint256 i = 0; i < 20; ++i) {
            address u = makeAddr(string.concat("sk_u_", vm.toString(i)));
            vm.deal(u, 1 ether);
            bytes32 vh = token.computeVaultHash(keccak256(abi.encodePacked("sk_s_", i)));
            vm.prank(u);
            token.joinGenesis{value: 0.1 ether}(vh, address(0));
        }

        // Compute exact targetSqrtPriceX96 for 100,000 PULSE / 2.0 WETH
        bool pulseIsT0 = address(token) < BASE_WETH;
        (address t0, address t1) =
            pulseIsT0 ? (address(token), BASE_WETH) : (BASE_WETH, address(token));
        uint256 a0 = pulseIsT0 ? 100_000e18 : 2 ether;
        uint256 a1 = pulseIsT0 ? 2 ether : 100_000e18;
        uint160 targetSqrt = _forkSqrtPriceX96(a0, a1);

        // Skew pool 3000 by 0.7% in the WETH-wall direction (+0.7% if PULSE=t0, -0.7% if WETH=t0)
        // so +1.4% price skew would break a 99% slippage check if accepted!
        uint160 skewedSqrt = pulseIsT0
            ? uint160((uint256(targetSqrt) * 1007) / 1000)
            : uint160((uint256(targetSqrt) * 993) / 1000);

        address attacker = makeAddr("skew_attacker");
        vm.deal(attacker, 16 ether);
        vm.startPrank(attacker);
        IWETH9(BASE_WETH).deposit{value: 15 ether}();
        IWETH9(BASE_WETH).approve(BASE_NPM, 15 ether);

        address griefPool =
            INonfungiblePositionManager(BASE_NPM).createAndInitializePoolIfNecessary(t0, t1, 3000, skewedSqrt);
        (, int24 skewedTick,,,,,) = IUniswapV3Pool(griefPool).slot0();
        // Floor to tickSpacing 60 and place a 15 WETH unmovable wall so even 20% sweep cannot reach within 0.4% sqrt
        int24 baseTick = skewedTick >= 0 ? (skewedTick / 60) * 60 : ((skewedTick - 59) / 60) * 60;
        int24 tl = pulseIsT0 ? baseTick - 60 : baseTick + 60;
        int24 tu = pulseIsT0 ? baseTick : baseTick + 120;

        INonfungiblePositionManager(BASE_NPM).mint(
            INonfungiblePositionManager.MintParams({
                token0: t0,
                token1: t1,
                fee: 3000,
                tickLower: tl,
                tickUpper: tu,
                amount0Desired: pulseIsT0 ? 0 : 15 ether,
                amount1Desired: pulseIsT0 ? 15 ether : 0,
                amount0Min: 0,
                amount1Min: 0,
                recipient: attacker,
                deadline: block.timestamp + 1 hours
            })
        );
        vm.stopPrank();

        // finalizeGenesisLP() MUST NOT accept the 0.7%-skewed 3000 pool and revert "Price slippage check";
        // it must cleanly reject tier 3000 (0.7% > 0.4%) and burn real LP NFT on tier 10000!
        vm.warp(token.genesisEnd());
        token.finalizeGenesisLP();

        assertTrue(token.genesisFinalized());
        assertEq(token.lpFee(), 10000);
        assertTrue(token.lpPool() != griefPool);
        assertEq(INonfungiblePositionManager(BASE_NPM).ownerOf(token.burnedLpTokenId()), token.BURN_ADDRESS());
        assertEq(address(token).balance, 0);
    }

    function testFork_BaseMainnet_QuoterV2AndSwapRouter02_BuyPulseWithNativeEth() public {
        if (!_maybeForkBase()) return;

        PulseToken token = new PulseToken(
            makeAddr("t6"),
            BASE_WETH,
            BASE_NPM,
            BASE_ROUTER,
            uint64(block.timestamp),
            18
        );

        for (uint256 i = 0; i < 20; ++i) {
            address u = makeAddr(string.concat("buy_u_", vm.toString(i)));
            vm.deal(u, 1 ether);
            bytes32 vh = token.computeVaultHash(keccak256(abi.encodePacked("buy_s_", i)));
            vm.prank(u);
            token.joinGenesis{value: 0.1 ether}(vh, address(0));
        }

        vm.warp(token.genesisEnd());
        token.finalizeGenesisLP();
        uint24 fee = token.lpFee();

        uint256 ethIn = 0.002 ether;
        (uint256 quotedPulse,,,) = IQuoterV2(BASE_QUOTER_V2).quoteExactInputSingle(
            IQuoterV2.QuoteExactInputSingleParams({
                tokenIn: BASE_WETH,
                tokenOut: address(token),
                amountIn: ethIn,
                fee: fee,
                sqrtPriceLimitX96: 0
            })
        );
        assertGt(quotedPulse, 0);

        // Single-tx native ETH -> PULSE buy via SwapRouter02 (zero WETH.deposit(), zero approve())
        address buyer = makeAddr("native_eth_buyer");
        vm.deal(buyer, 1 ether);
        uint256 minOut = (quotedPulse * 9800) / 10_000;
        vm.prank(buyer);
        uint256 amountOut = ISwapRouter02(BASE_ROUTER).exactInputSingle{value: ethIn}(
            ISwapRouter02.ExactInputSingleParams({
                tokenIn: BASE_WETH,
                tokenOut: address(token),
                fee: fee,
                recipient: buyer,
                amountIn: ethIn,
                amountOutMinimum: minOut,
                sqrtPriceLimitX96: 0
            })
        );

        assertEq(amountOut, quotedPulse);
        assertEq(token.balanceOf(buyer), quotedPulse);
        assertFalse(token.isMiner(buyer));
    }

    function testFork_BaseMainnet_Defeats0Point2PercentWethWallGriefingAcrossAll4FeeTiers() public {
        if (!_maybeForkBase()) return;

        PulseToken token = new PulseToken(
            makeAddr("t7"),
            BASE_WETH,
            BASE_NPM,
            BASE_ROUTER,
            uint64(block.timestamp),
            18
        );

        for (uint256 i = 0; i < 20; ++i) {
            address u = makeAddr(string.concat("all4_u_", vm.toString(i)));
            vm.deal(u, 1 ether);
            bytes32 vh = token.computeVaultHash(keccak256(abi.encodePacked("all4_s_", i)));
            vm.prank(u);
            token.joinGenesis{value: 0.1 ether}(vh, address(0));
        }

        // 100,000 PULSE / 2.0 WETH; place 0.002 * genesisEth (0.004 ETH) single-sided
        // WETH wall at +3.0% sqrt on EVERY fee tier (strictly between skewedTick & targetTick on all 4 tiers!)
        _griefAllFourRealTiers(token, 100_000e18, 2 ether, 0.004 ether, 300);

        vm.warp(token.genesisEnd());
        token.finalizeGenesisLP();

        assertTrue(token.genesisFinalized());
        assertEq(token.lpFee(), 3000);
        assertEq(INonfungiblePositionManager(BASE_NPM).ownerOf(token.burnedLpTokenId()), token.BURN_ADDRESS());
        assertGt(IUniswapV3Pool(token.lpPool()).liquidity(), 0);
        assertEq(address(token).balance, 0);
        assertLe(
            token.totalSupply() + token.totalBurned() + token.remainingReserve() + token.genesisUnclaimedAllocated(),
            token.MAX_SUPPLY()
        );
    }

    function testFork_BaseMainnet_DefeatsMassiveWethWallsAcrossAll4TiersViaDualSingleSidedBurn()
        public
    {
        if (!_maybeForkBase()) return;

        PulseToken token = new PulseToken(
            makeAddr("t8"),
            BASE_WETH,
            BASE_NPM,
            BASE_ROUTER,
            uint64(block.timestamp),
            18
        );

        address[] memory users = new address[](20);
        bytes32[] memory secrets = new bytes32[](20);
        for (uint256 i = 0; i < 20; ++i) {
            users[i] = makeAddr(string.concat("mass4_u_", vm.toString(i)));
            secrets[i] = keccak256(abi.encodePacked("mass4_s_", i));
            bytes32 vh = token.computeVaultHash(secrets[i]);
            vm.deal(users[i], 1 ether);
            vm.prank(users[i]);
            token.joinGenesis{value: 0.1 ether}(vh, address(0));
        }

        // 100,000 PULSE / 2.0 WETH; attacker places MASSIVE 1.0 ETH WETH walls (> 20% sweep budget!)
        // strictly between skewedTick (+3.0% sqrt = ~600 ticks) and targetTick on ALL 4 fee tiers!
        _griefAllFourRealTiers(token, 100_000e18, 2 ether, 1 ether, 300);

        vm.warp(token.genesisEnd());
        token.finalizeGenesisLP();

        assertTrue(token.genesisFinalized());
        assertEq(token.lpFee(), 3000);
        address pool = token.lpPool();
        uint256 wethNft = token.burnedLpTokenId();
        assertEq(INonfungiblePositionManager(BASE_NPM).ownerOf(wethNft), token.BURN_ADDRESS());
        assertEq(INonfungiblePositionManager(BASE_NPM).ownerOf(wethNft + 1), token.BURN_ADDRESS());
        assertGe(token.balanceOf(pool), (100_000e18 * 98) / 100);
        assertGe(IWETH9(BASE_WETH).balanceOf(pool), 1 ether + (2 ether * 98) / 100);
        assertEq(address(token).balance, 0);
        assertLe(
            token.totalSupply() + token.totalBurned() + token.remainingReserve() + token.genesisUnclaimedAllocated(),
            token.MAX_SUPPLY()
        );
    }

    function _griefAllFourRealTiers(
        PulseToken token,
        uint256 lpPulse,
        uint256 genesisEth,
        uint256 wallWethPerTier,
        uint256 sqrtSkewBps
    ) internal {
        bool pulseIsT0 = address(token) < BASE_WETH;
        (address t0, address t1) =
            pulseIsT0 ? (address(token), BASE_WETH) : (BASE_WETH, address(token));
        uint160 targetSqrt = _forkSqrtPriceX96(
            pulseIsT0 ? lpPulse : genesisEth,
            pulseIsT0 ? genesisEth : lpPulse
        );
        uint160 skewedSqrt = pulseIsT0
            ? uint160((uint256(targetSqrt) * (10_000 + sqrtSkewBps)) / 10_000)
            : uint160((uint256(targetSqrt) * (10_000 - sqrtSkewBps)) / 10_000);

        address attacker = makeAddr("all4_attacker");
        vm.deal(attacker, wallWethPerTier * 4 + 1 ether);
        vm.startPrank(attacker);
        IWETH9(BASE_WETH).deposit{value: wallWethPerTier * 4}();
        IWETH9(BASE_WETH).approve(BASE_NPM, wallWethPerTier * 4);

        uint24[4] memory fees = [uint24(3000), uint24(10000), uint24(500), uint24(100)];
        int24[4] memory spacings = [int24(60), int24(200), int24(10), int24(1)];
        for (uint256 i = 0; i < 4; ++i) {
            address p = INonfungiblePositionManager(BASE_NPM).createAndInitializePoolIfNecessary(
                t0, t1, fees[i], skewedSqrt
            );
            (, int24 st,,,,,) = IUniswapV3Pool(p).slot0();
            int24 sp = spacings[i];
            int24 rem = st % sp;
            int24 baseTick = rem < 0 ? st - rem - sp : st - rem;
            int24 tl = pulseIsT0 ? baseTick - (2 * sp) : baseTick + sp;
            int24 tu = pulseIsT0 ? baseTick - sp : baseTick + (2 * sp);
            INonfungiblePositionManager(BASE_NPM).mint(
                INonfungiblePositionManager.MintParams({
                    token0: t0,
                    token1: t1,
                    fee: fees[i],
                    tickLower: tl,
                    tickUpper: tu,
                    amount0Desired: pulseIsT0 ? 0 : wallWethPerTier,
                    amount1Desired: pulseIsT0 ? wallWethPerTier : 0,
                    amount0Min: 0,
                    amount1Min: 0,
                    recipient: attacker,
                    deadline: block.timestamp + 1 hours
                })
            );
        }
        vm.stopPrank();
    }

    function _forkSqrtPriceX96(uint256 amount0, uint256 amount1) internal pure returns (uint160) {
        if (amount1 / amount0 < (uint256(1) << 64)) {
            uint256 r = Math.mulDiv(amount1, uint256(1) << 192, amount0);
            return uint160(Math.sqrt(r));
        }
        uint256 r2 = Math.mulDiv(amount1, uint256(1) << 128, amount0);
        return uint160(Math.sqrt(r2) << 32);
    }
}
