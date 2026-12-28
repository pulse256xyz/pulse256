// SPDX-License-Identifier: MIT
pragma solidity ^0.8.34;

import {Test, Vm} from "forge-std/Test.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {PulseToken} from "../src/PulseToken.sol";
import {GenesisLPBootstrapper} from "../src/GenesisLPBootstrapper.sol";
import {ProtocolFeeConverter} from "../src/ProtocolFeeConverter.sol";
import {
    MockNonfungiblePositionManager,
    MockSwapRouter02,
    MockUniswapV3Factory,
    MockUniswapV3Pool,
    MockWETH9
} from "./mocks/MockUniswapV3.sol";

contract PulseTokenTest is Test {
    PulseToken public token;
    ProtocolFeeConverter public converter;
    MockWETH9 public weth;
    MockUniswapV3Factory public factory;
    MockNonfungiblePositionManager public npm;
    MockSwapRouter02 public router;

    address public treasury = makeAddr("treasury");

    uint64 public genesisStart;

    function setUp() public {
        // Start cleanly at an exact UTC day boundary in 2026
        vm.warp(1_796_083_200); // 2026-12-01 00:00:00 UTC

        weth = new MockWETH9();
        factory = new MockUniswapV3Factory();
        npm = new MockNonfungiblePositionManager(address(factory));
        router = new MockSwapRouter02(address(factory));

        genesisStart = uint64(vm.getBlockTimestamp() + 1 hours);
        token = new PulseToken(
            treasury,
            address(weth),
            address(npm),
            address(router),
            genesisStart,
            8
        );
        converter = token.feeConverter();
    }

    // -------------------------------------------------------------------------
    // Helpers
    // -------------------------------------------------------------------------

    function _joinGenesisUsers(uint256 count) internal returns (address[] memory users, bytes32[] memory secrets) {
        uint256 dep = count > 100 ? 0.01 ether : 0.1 ether;
        return _joinGenesisUsersWithDeposit(count, dep);
    }

    function _joinGenesisUsersWithDeposit(uint256 count, uint256 depositEach)
        internal
        returns (address[] memory users, bytes32[] memory secrets)
    {
        users = new address[](count);
        secrets = new bytes32[](count);
        vm.warp(genesisStart);
        for (uint256 i = 0; i < count; ++i) {
            users[i] = makeAddr(string.concat("genesis_", vm.toString(i)));
            secrets[i] = keccak256(abi.encodePacked("secret_", i));
            bytes32 vh = token.computeVaultHash(secrets[i]);
            vm.deal(users[i], 1 ether);
            vm.prank(users[i]);
            token.joinGenesis{value: depositEach}(vh, address(0));
        }
    }

    function _completeGenesis(uint256 count)
        internal
        returns (address[] memory users, bytes32[] memory secrets)
    {
        (users, secrets) = _joinGenesisUsers(count);
        vm.warp(token.genesisEnd());
        token.finalizeGenesisLP();
        for (uint256 i = 0; i < count; ++i) {
            vm.prank(users[i]);
            token.claimGenesis();
        }
    }

    function _pulse(address miner) internal {
        uint64 ep = token.currentEpoch();
        uint256 nonce = _minePoWNonce(miner, ep);
        vm.prank(miner);
        token.pulse(nonce);
    }

    function _minePoWNonce(address miner, uint64 ep) internal view returns (uint256 nonce) {
        uint256 target = token.powTarget();
        while (uint256(token.computePoWHash(miner, ep, nonce)) > target) {
            unchecked {
                ++nonce;
            }
        }
    }

    // -------------------------------------------------------------------------
    // 1. Genesis Pulse v2: Target-Triggered 24h Overflow, 7d Expiry, Burned LP, Refunds
    // -------------------------------------------------------------------------

    function test_Genesis_20WalletsAtMaxDeposit_Hits2EthTargetAndBurnsLP() public {
        (address[] memory users,) = _joinGenesisUsers(20); // 20 * 0.1 ETH = 2.0 ETH
        uint256 expectedEth = 2 ether;
        assertEq(address(token).balance, expectedEth);
        assertEq(token.totalGenesisParticipants(), 20);
        assertEq(token.totalGenesisEth(), expectedEth);
        assertEq(token.genesisFillBps(), 10_000);
        assertEq(token.genesisTargetHitAt(), genesisStart);
        assertEq(token.genesisEnd(), genesisStart + 1 days);

        vm.warp(token.genesisEnd());
        vm.recordLogs();
        token.finalizeGenesisLP();
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertTrue(token.genesisFinalized());
        assertFalse(token.genesisFailed());
        assertEq(token.genesisUnclaimedAllocated(), 100_000e18);
        assertEq(token.genesisUnclaimedCount(), 20);
        assertEq(token.previewGenesisAllocation(users[0]), 5_000e18);
        assertEq(token.remainingReserve(), 20_800_000e18);

        // 100% of Genesis ETH paired into LP, 0 ETH left in contract, 0 dev take
        assertEq(address(token).balance, 0);
        assertEq(treasury.balance, 0);
        assertEq(token.balanceOf(treasury), 0);

        // LP NFT permanently burned to 0xdead and emitted by GenesisLPBootstrapper
        assertEq(npm.ownerOf(token.burnedLpTokenId()), token.BURN_ADDRESS());
        assertEq(converter.pool(), token.lpPool());
        assertEq(token.balanceOf(token.lpPool()), 100_000e18);
        assertEq(weth.balanceOf(token.lpPool()), expectedEth);
        {
            bytes32 burnSig = GenesisLPBootstrapper.GenesisLpPositionBurned.selector;
            uint256 burnEvents = 0;
            for (uint256 i = 0; i < logs.length; ++i) {
                if (logs[i].emitter == address(token.lpBootstrapper()) && logs[i].topics[0] == burnSig) {
                    burnEvents += 1;
                    assertEq(address(uint160(uint256(logs[i].topics[1]))), token.lpPool());
                    assertEq(uint256(logs[i].topics[2]), token.burnedLpTokenId());
                    assertEq(address(uint160(uint256(logs[i].topics[3]))), token.BURN_ADDRESS());
                    (uint24 fee, int24 tl, int24 tu, uint256 pUsed, uint256 wUsed) =
                        abi.decode(logs[i].data, (uint24, int24, int24, uint256, uint256));
                    assertEq(fee, token.lpFee());
                    assertEq(tl, -887220);
                    assertEq(tu, 887220);
                    assertEq(pUsed, 100_000e18);
                    assertEq(wUsed, expectedEth);
                }
            }
            assertEq(burnEvents, 1);
        }

        // Claiming mints directly into Miner Mode at 0% fee
        vm.prank(users[0]);
        token.claimGenesis();
        assertTrue(token.isMiner(users[0]));
        assertEq(token.balanceOf(users[0]), 5_000e18);
        assertEq(token.totalMinerSupply(), 5_000e18);
        assertEq(token.totalBurned(), 0);
    }

    function test_Genesis_500Participants_ProRataOversubscription() public {
        (address[] memory users,) = _joinGenesisUsers(500); // 500 * 0.01 ETH = 5.0 ETH (250% fill)
        assertEq(token.genesisFillBps(), 25_000);
        vm.warp(token.genesisEnd());
        token.finalizeGenesisLP();

        assertEq(token.previewGenesisAllocation(users[0]), 200e18); // 100,000 / 500
        assertEq(token.genesisUnclaimedAllocated(), 100_000e18);
        assertEq(token.remainingReserve(), 20_800_000e18);
        assertEq(token.balanceOf(token.lpPool()), 100_000e18);
        assertEq(weth.balanceOf(token.lpPool()), 5 ether);
    }

    function test_Genesis_FailsUnder2EthAtDay7_AndRefunds100PercentETH() public {
        (address[] memory users,) = _joinGenesisUsersWithDeposit(19, 0.1 ether); // 1.9 ETH < 2.0 ETH
        assertEq(token.genesisTargetHitAt(), 0);
        assertEq(token.genesisEnd(), genesisStart + 7 days);

        // Early withdrawal before Day 7 MUST revert
        vm.warp(genesisStart + 6 days + 23 hours);
        vm.prank(users[0]);
        vm.expectRevert(PulseToken.GenesisNotFailed.selector);
        token.refundGenesis();

        // At Day 7:00:00, deposits close and ANY user can call refundGenesis() directly without finalizeGenesisLP()
        vm.warp(token.genesisEnd());
        address late = makeAddr("late_depositor");
        vm.deal(late, 1 ether);
        vm.prank(late);
        vm.expectRevert(PulseToken.GenesisNotOpen.selector);
        token.joinGenesis{value: 0.1 ether}(keccak256("late"), address(0));

        uint256 balBefore = users[0].balance;
        vm.prank(users[0]);
        token.refundGenesis();
        assertTrue(token.genesisFailed());
        assertFalse(token.genesisFinalized());
        assertEq(users[0].balance, balBefore + 0.1 ether);

        // Double refund reverts
        vm.prank(users[0]);
        vm.expectRevert(PulseToken.AlreadyRefundedGenesis.selector);
        token.refundGenesis();

        // finalizeGenesisLP reverts once failed
        vm.expectRevert(PulseToken.GenesisAlreadyResolved.selector);
        token.finalizeGenesisLP();

        // Remaining 18 participants refund 100% cleanly -> 0 ETH left in contract
        for (uint256 i = 1; i < 19; ++i) {
            uint256 b = users[i].balance;
            vm.prank(users[i]);
            token.refundGenesis();
            assertEq(users[i].balance, b + 0.1 ether);
        }
        assertEq(address(token).balance, 0);
    }

    function test_Genesis_PreClaimTraderBalanceCharged5Percent_GenesisAllocationZeroFee() public {
        (address[] memory users, bytes32[] memory secrets) = _joinGenesisUsers(20);
        vm.warp(token.genesisEnd());
        token.finalizeGenesisLP();

        // User 0 claims & exits to Trader Mode so they have liquid Trader PULSE to send to User 1
        vm.prank(users[0]);
        token.claimGenesis();
        vm.prank(users[0]);
        token.switchToTrader(secrets[0], new uint64[](0));

        // User 0 sends 200 PULSE to User 1 (who hasn't claimed Genesis yet)
        vm.prank(users[0]);
        assertTrue(token.transfer(users[1], 200e18));
        assertEq(token.balanceOf(users[1]), 200e18);

        // Now User 1 calls claimGenesis(): 200 pre-existing PULSE pays 5% (10 PULSE fee -> 190 net),
        // while 5,000 PULSE Genesis allocation arrives at 0% fee -> total 5,190 PULSE!
        vm.prank(users[1]);
        token.claimGenesis();
        assertTrue(token.isMiner(users[1]));
        assertEq(token.balanceOf(users[1]), 5_190e18);
    }

    function test_Genesis_DefeatsPreInitializedZeroLiquidityPoolGriefing() public {
        _joinGenesisUsers(20);

        // Attacker pre-creates & initializes the 3000-bps pool at a maliciously skewed price before Hour 24
        address pool = factory.createPool(address(token), address(weth), 3000);
        MockUniswapV3Pool(pool).initialize(uint160(1 << 96)); // 1:1 price (way off!)

        vm.warp(token.genesisEnd());
        token.finalizeGenesisLP();

        assertTrue(token.genesisFinalized());
        assertEq(token.lpPool(), pool);
        assertEq(npm.ownerOf(token.burnedLpTokenId()), token.BURN_ADDRESS());
    }

    // -------------------------------------------------------------------------
    // 2. Transfer Tax, Miner Mode Lock, Incoming 5% Fee, Treasury Block
    // -------------------------------------------------------------------------

    function test_TraderToTrader_ZeroTax_And_MinerOutgoing_StrictlyLocked() public {
        (address[] memory users, bytes32[] memory secrets) = _completeGenesis(20);
        address alice = users[0];
        address bob = users[1];
        address charlie = makeAddr("charlie");

        // Miner outgoing transfer() and transferFrom() both revert MinerModeLocked
        vm.prank(alice);
        vm.expectRevert(PulseToken.MinerModeLocked.selector);
        token.transfer(charlie, 1e18);

        vm.prank(alice);
        token.approve(charlie, 100e18);
        vm.prank(charlie);
        vm.expectRevert(PulseToken.MinerModeLocked.selector);
        token.transferFrom(alice, charlie, 1e18);

        // Alice exits to Trader Mode -> Trader-to-Trader transfer has 0% tax
        vm.prank(alice);
        token.switchToTrader(secrets[0], new uint64[](0));
        uint256 aliceBal = token.balanceOf(alice);
        assertGt(aliceBal, 0);

        vm.prank(alice);
        assertTrue(token.transfer(charlie, 100e18));
        assertEq(token.balanceOf(charlie), 100e18); // Exact 0% tax!

        // Direct incoming transfer from Trader Charlie to Miner Bob auto-applies 5% fee
        uint256 bobBefore = token.balanceOf(bob);
        uint256 burnBefore = token.totalBurned();
        uint256 treasuryBefore = token.balanceOf(treasury);
        uint256 convBefore = token.balanceOf(address(converter));

        vm.prank(charlie);
        assertTrue(token.transfer(bob, 100e18));

        // 5% fee = 5 PULSE -> 40% (2) burned, 40% (2) next-epoch miners, 10% (0.5) treasury, 10% (0.5) converter
        assertEq(token.balanceOf(bob), bobBefore + 95e18);
        assertEq(token.totalBurned(), burnBefore + 2e18);
        assertEq(token.balanceOf(treasury), treasuryBefore + 0.5e18);
        assertEq(token.balanceOf(address(converter)), convBefore + 0.5e18);

        // Extra 95 PULSE top-up does NOT count on today's pulse (counts starting tomorrow!)
        _pulse(bob);
        uint64 ep1 = token.currentEpoch();
        assertEq(token.userEpochWeight(token.minerIdOf(bob), ep1), bobBefore); // Only pre-topup 500 PULSE!

        // Next UTC day: top-up IS counted! (streak = 2 -> 1.05x)
        skip(1 days);
        _pulse(bob);
        uint64 ep2 = token.currentEpoch();
        assertEq(token.userEpochWeight(token.minerIdOf(bob), ep2), ((bobBefore + 95e18) * 10_500) / 10_000);
    }

    function test_TreasuryAndConverter_BlockedFromMinerModeAndGenesis() public {
        vm.warp(genesisStart);
        vm.deal(treasury, 1 ether);
        vm.prank(treasury);
        vm.expectRevert(PulseToken.ForbiddenMinerAddress.selector);
        token.joinGenesis{value: 0.01 ether}(keccak256("t"), address(0));

        (address[] memory users, bytes32[] memory secrets) = _completeGenesis(20);
        // Generate fees so treasury holds > MIN_MINER_HOLD
        for (uint256 i = 0; i < 5; ++i) {
            vm.prank(users[i]);
            token.switchToTrader(secrets[i], new uint64[](0));
        }
        vm.prank(users[0]);
        assertTrue(token.transfer(treasury, 200e18));
        assertGe(token.balanceOf(treasury), token.minMinerHold());

        vm.prank(treasury);
        vm.expectRevert(PulseToken.ForbiddenMinerAddress.selector);
        token.switchToMiner(keccak256("treasury_secret"), address(0));

        vm.prank(address(converter));
        vm.expectRevert(PulseToken.ForbiddenMinerAddress.selector);
        token.switchToMiner(keccak256("conv_secret"), address(0));
    }

    function test_SwitchToMiner_EnforcesMinMinerHold() public {
        (address[] memory users, bytes32[] memory secrets) = _completeGenesis(20);
        vm.prank(users[0]);
        token.switchToTrader(secrets[0], new uint64[](0));

        address smallTrader = makeAddr("smallTrader");
        vm.prank(users[0]);
        assertTrue(token.transfer(smallTrader, 99e18));

        vm.prank(smallTrader);
        vm.expectRevert(abi.encodeWithSelector(PulseToken.BelowMinMinerHold.selector, 99e18, 100e18));
        token.switchToMiner(keccak256("s"), address(0));

        // Send 1 more PULSE -> meets 100 PULSE minimum -> succeeds with 5% fee
        vm.prank(users[0]);
        assertTrue(token.transfer(smallTrader, 1e18));
        vm.prank(smallTrader);
        token.switchToMiner(keccak256("s"), address(0));
        assertTrue(token.isMiner(smallTrader));
        assertEq(token.balanceOf(smallTrader), 95e18);
    }

    // -------------------------------------------------------------------------
    // 3. Human Pulse: Pure Permissionless On-Chain Keccak-256 PoW & Streak
    // -------------------------------------------------------------------------

    function test_Pulse_ValidatesKeccakPoWRejectsBadNonceAndBlocksDoublePulse() public {
        (address[] memory users,) = _completeGenesis(20);
        address alice = users[0];
        uint64 ep = token.currentEpoch();

        // Find a guaranteed invalid nonce (> powTarget) and assert InvalidPoW revert
        uint256 badNonce = 0;
        while (uint256(token.computePoWHash(alice, ep, badNonce)) <= token.powTarget()) {
            ++badNonce;
        }
        vm.prank(alice);
        vm.expectRevert(PulseToken.InvalidPoW.selector);
        token.pulse(badNonce);

        // Nonce mined for a different address (bob) MUST NOT work for alice
        uint256 bobNonce = _minePoWNonce(users[1], ep);
        if (uint256(token.computePoWHash(alice, ep, bobNonce)) > token.powTarget()) {
            vm.prank(alice);
            vm.expectRevert(PulseToken.InvalidPoW.selector);
            token.pulse(bobNonce);
        }

        // Valid nonce succeeds & blocks second pulse on same UTC day
        uint256 validNonce = _minePoWNonce(alice, ep);
        vm.prank(alice);
        token.pulse(validNonce);
        assertGt(token.userEpochWeight(token.minerIdOf(alice), ep), 0);

        vm.prank(alice);
        vm.expectRevert(PulseToken.AlreadyPulsedToday.selector);
        token.pulse(validNonce);
    }

    function test_Streak_21DaysTo2x_47h59mWindow_AndMissedDayResetsWithoutSlash() public {
        (address[] memory users,) = _completeGenesis(20);
        address alice = users[0];
        uint64 mId = token.minerIdOf(alice);

        // Day 1 at 00:01 UTC -> Day 2 at 23:59 UTC (~47h58m gap) still continues streak!
        uint256 dayStart = (vm.getBlockTimestamp() / 1 days) * 1 days;
        vm.warp(dayStart + 1 minutes);
        _pulse(alice);
        (, , , uint16 s1, ,) = token.miners(mId);
        assertEq(s1, 1);

        vm.warp(dayStart + 1 days + 23 hours + 59 minutes);
        _pulse(alice);
        (, , , uint16 s2, ,) = token.miners(mId);
        assertEq(s2, 2);
        assertEq(token.userEpochWeight(mId, token.currentEpoch()), (5_000e18 * 10_500) / 10_000);

        // Continue consecutive days through Day 22 (caps at 21 -> 2.00x)
        for (uint256 d = 3; d <= 22; ++d) {
            vm.warp(dayStart + (d - 1) * 1 days + 12 hours);
            _pulse(alice);
        }
        (, , , uint16 sMax, ,) = token.miners(mId);
        assertEq(sMax, 21);
        assertEq(token.userEpochWeight(mId, token.currentEpoch()), 5_000e18 * 2); // Exact 2.00x!

        // Miss 1 full UTC day (jump +2 days): NO slash, still Miner, streak resets cleanly to 1
        uint256 balBeforeMiss = token.balanceOf(alice);
        skip(2 days);
        _pulse(alice);
        assertTrue(token.isMiner(alice));
        assertEq(token.balanceOf(alice), balBeforeMiss); // Zero slash!
        (, , , uint16 sReset, ,) = token.miners(mId);
        assertEq(sReset, 1);
    }

    // -------------------------------------------------------------------------
    // 4. Zero-Active Guard, Anti-JIT Fee Yield, Mid-Epoch Pulse-and-Dump Cancel
    // -------------------------------------------------------------------------

    function test_ZeroActiveGuard_PreservesReserveAndCarriesForwardFees() public {
        (address[] memory users, bytes32[] memory secrets) = _completeGenesis(20);
        uint256 reserveBefore = token.remainingReserve();

        // Day 1: User 0 exits to Trader Mode, generating switch fees for next active epoch
        vm.prank(users[0]);
        token.switchToTrader(secrets[0], new uint64[](0));
        uint256 feePoolDay1 = token.currentEpochFeeAccrual();
        assertGt(feePoolDay1, 0);

        // Day 2: User 1 pulses, then immediately exits (activeCount goes 1 -> 0!)
        skip(1 days);
        uint64 ep2 = token.currentEpoch();
        _pulse(users[1]);
        assertEq(token.userEpochWeight(token.minerIdOf(users[1]), ep2), 5_000e18);

        vm.prank(users[1]);
        token.switchToTrader(secrets[1], new uint64[](0));
        // Weight cancelled!
        (, uint64 active2, , uint256 weight2, , , , , ,) = token.epochs(ep2);
        assertEq(active2, 0);
        assertEq(weight2, 0);
        uint256 feePoolDay2 = token.currentEpochFeeAccrual();
        assertGt(feePoolDay2, 0);

        // Skip 5 dormant days (Days 3..7 nobody pulses) -> Day 8 User 2 pulses!
        skip(6 days);
        uint64 ep8 = token.currentEpoch();
        _pulse(users[2]);

        // Epoch 2 finalized with 0 emission (Zero-Active Guard!), remainingReserve untouched!
        (bool fin2, , , , uint256 emit2, uint256 fee2, , , ,) = token.epochs(ep2);
        assertTrue(fin2);
        assertEq(emit2, 0);
        assertEq(fee2, 0);
        assertEq(token.remainingReserve(), reserveBefore);

        // Day 9: Finalize Day 8 -> User 2 receives BOTH Day 1 AND Day 2 carried-over fees (zero stranded!)
        skip(1 days);
        token.finalizeEpoch();
        (, , , , uint256 emit8, uint256 fee8, , , ,) = token.epochs(ep8);
        assertGt(emit8, 0);
        assertEq(fee8, feePoolDay1 + feePoolDay2);

        // User 2 compounds at 0% fee and receives emission + all carried-over fees!
        uint64[] memory claimEps = new uint64[](1);
        claimEps[0] = ep8;
        uint256 balBefore = token.balanceOf(users[2]);
        vm.prank(users[2]);
        (uint256 emOut, uint256 feeOut) = token.compoundRewards(claimEps);
        assertEq(emOut, emit8);
        assertEq(feeOut, feePoolDay1 + feePoolDay2);
        assertEq(token.balanceOf(users[2]), balBefore + emOut + feeOut);
    }

    function test_AntiJIT_SameEpochFeesNeverPayIntoSameEpoch() public {
        (address[] memory users, bytes32[] memory secrets) = _completeGenesis(20);
        uint64 ep1 = token.currentEpoch();

        // Day 1: User 0 pulses, User 1 exits DURING Day 1 (generates switch fees in Day 1)
        _pulse(users[0]);
        vm.prank(users[1]);
        token.switchToTrader(secrets[1], new uint64[](0));
        uint256 day1Fees = token.currentEpochFeeAccrual();
        assertGt(day1Fees, 0);

        // Day 2: User 0 pulses in Day 2 (this finalizes Day 1!)
        skip(1 days);
        uint64 ep2 = token.currentEpoch();
        _pulse(users[0]);

        // Day 1 MUST have 0 feeReward (strict Anti-JIT!)
        (, , , , , uint256 ep1Fees, , , ,) = token.epochs(ep1);
        assertEq(ep1Fees, 0);

        // Day 3: Finalize Day 2 -> Day 2 gets ALL of Day 1's switch fees!
        skip(1 days);
        token.finalizeEpoch();
        (, , , , , uint256 ep2Fees, , , ,) = token.epochs(ep2);
        assertEq(ep2Fees, day1Fees);
    }

    function test_SwitchToTrader_AutoClaimsClosedEpochsBeforeExitFee_AndCancelsOpenEpoch() public {
        (address[] memory users, bytes32[] memory secrets) = _completeGenesis(20);
        address alice = users[0];
        address bob = users[1];

        uint64 ep1 = token.currentEpoch();
        _pulse(alice);
        _pulse(bob);

        // Day 2: Alice pulses in Day 2, then immediately exits with unclaimed [ep1]
        skip(1 days);
        uint64 ep2 = token.currentEpoch();
        _pulse(alice);
        _pulse(bob);

        (uint256 expectedEm, uint256 expectedFee) = token.previewEpochReward(token.minerIdOf(alice), ep1);
        assertGt(expectedEm, 0);
        assertEq(expectedFee, 0);

        uint64[] memory unclaimed = new uint64[](1);
        unclaimed[0] = ep1;
        uint256 grossBeforeExit = token.balanceOf(alice) + expectedEm;
        uint256 expectedExitBps = token.previewExitFeeBps(grossBeforeExit);

        vm.prank(alice);
        token.switchToTrader(secrets[0], unclaimed);

        assertFalse(token.isMiner(alice));
        assertEq(token.minerIdOf(alice), 0);

        // Open Day 2 weight for Alice was cancelled -> only Bob remains active in Day 2!
        (, uint64 active2, , uint256 totalWeight2, , , , , ,) = token.epochs(ep2);
        assertEq(active2, 1);
        assertEq(totalWeight2, token.userEpochWeight(token.minerIdOf(bob), ep2));

        // Alice paid dynamic exit fee on FULL (500 + ep1 reward)
        uint256 expectedFeeAmt = (grossBeforeExit * expectedExitBps + 9999) / 10_000;
        assertEq(token.balanceOf(alice), grossBeforeExit - expectedFeeAmt);
    }

    // -------------------------------------------------------------------------
    // 5. Dynamic Bank-Run Exit Surge (8% -> 20% Cap -> Cools Back to 8%)
    // -------------------------------------------------------------------------

    function test_DynamicExitFee_SurgesFrom8To20PercentAndCoolsOver24h() public {
        (address[] memory users, bytes32[] memory secrets) = _completeGenesis(100);
        // 100 miners * 1,000 PULSE = 100,000 PULSE totalMinerSupply

        // Single miner exit = 1% of miner supply (<= 3% threshold) -> exact 8% base fee
        assertEq(token.previewExitFeeBps(1_000e18), 800);

        // 10% exit = 10,000 PULSE -> 7% above 3% threshold -> 8% + 7% = 15% (1500 bps)
        assertEq(token.previewExitFeeBps(10_000e18), 1500);

        // 20% exit = 20,000 PULSE -> capped strictly at 20% (2000 bps)
        assertEq(token.previewExitFeeBps(20_000e18), 2000);

        // Execute 15 consecutive exits (15% of Miner supply!) -> triggers real surge up toward 20%
        for (uint256 i = 0; i < 15; ++i) {
            vm.prank(users[i]);
            token.switchToTrader(secrets[i], new uint64[](0));
        }
        assertEq(token.currentExitFeeBps(), 2000);

        // 12 hours later: rolling 24h exits decay by 50% -> surge cools down!
        skip(12 hours);
        uint256 halfCooled = token.currentExitFeeBps();
        assertGt(halfCooled, 800);
        assertLt(halfCooled, 2000);

        // 24 hours after last exit: fully cooled back to 8% base!
        skip(12 hours);
        assertEq(token.currentExitFeeBps(), 800);
    }

    // -------------------------------------------------------------------------
    // 6. Whale-Split & Sybil Resistance Math (Mandatory Spec Invariant)
    // -------------------------------------------------------------------------

    function test_WhaleSplitAndSybilResistance_ZeroHashPowerGainAndNegativeShortTermBonusROI() public {
        (address[] memory users, bytes32[] memory secrets) = _completeGenesis(20);
        // Exit 10 genesis miners and pool their PULSE into whaleTrader (5,000 PULSE -> ~4,500 net)
        address whaleSingle = makeAddr("whaleSingle");
        address[5] memory sybils;
        for (uint256 i = 0; i < 5; ++i) {
            sybils[i] = makeAddr(string.concat("sybil_", vm.toString(i)));
        }

        for (uint256 i = 0; i < 10; ++i) {
            vm.prank(users[i]);
            token.switchToTrader(secrets[i], new uint64[](0));
            uint256 bal = token.balanceOf(users[i]);
            vm.prank(users[i]);
            assertTrue(token.transfer(whaleSingle, bal));
        }

        // Split 1,000 PULSE equally: 1,000 PULSE into whaleSingle vs 200 PULSE each across 5 sybil wallets
        for (uint256 i = 0; i < 5; ++i) {
            vm.prank(whaleSingle);
            assertTrue(token.transfer(sybils[i], 200e18));
        }
        // Keep exact 1,000 PULSE on whaleSingle (move remainder away)
        address sink = makeAddr("sink");
        uint256 excess = token.balanceOf(whaleSingle) - 1000e18;
        vm.prank(whaleSingle);
        assertTrue(token.transfer(sink, excess));

        // Both whaleSingle (1,000) and 5 sybils (5 * 200 = 1,000) enter Miner Mode (5% entry fee each)
        vm.prank(whaleSingle);
        token.switchToMiner(keccak256("whale_s"), address(0));
        for (uint256 i = 0; i < 5; ++i) {
            vm.prank(sybils[i]);
            token.switchToMiner(keccak256(abi.encodePacked("sybil_s_", i)), address(0));
        }

        // Wait 1 day so everyone pulses cleanly on Day 2
        skip(1 days);
        uint64 ep = token.currentEpoch();
        _pulse(whaleSingle);
        for (uint256 i = 0; i < 5; ++i) {
            _pulse(sybils[i]);
        }

        // Finalize epoch on Day 3
        skip(1 days);
        token.finalizeEpoch();

        (, , , uint256 totalW, , , uint256 perHumanBonus, uint256 hashPool, ,) = token.epochs(ep);
        uint256 whaleHashReward = (hashPool * token.userEpochWeight(token.minerIdOf(whaleSingle), ep)) / totalW;
        uint256 sybilHashSum = 0;
        for (uint256 i = 0; i < 5; ++i) {
            sybilHashSum += (hashPool * token.userEpochWeight(token.minerIdOf(sybils[i]), ep)) / totalW;
        }
        // 95%+ Hash-Power pool: splitting yields <= identical reward (0% whale-split advantage!)
        assertLe(sybilHashSum, whaleHashReward);

        // 5% Equal Human Bonus: strictly capped <= 0.5% of MIN_MINER_HOLD per day!
        uint256 minHold = token.minMinerHold();
        uint256 maxBonusPerDay = (minHold * 50) / 10_000; // 0.5%
        assertLe(perHumanBonus, maxBonusPerDay);

        // Round-trip fee on MIN_MINER_HOLD = 5% entry + 8% exit on 95% = 12.6% of MIN_MINER_HOLD.
        // Even 25 consecutive daily Human Bonuses (< 26 days) CANNOT break even on round-trip switch fees!
        uint256 roundTripFeeOnMinHold = (minHold * 500) / 10_000 + (((minHold * 9500) / 10_000) * 800) / 10_000;
        assertLt(perHumanBonus * 25, roundTripFeeOnMinHold);
    }

    // -------------------------------------------------------------------------
    // 7. 2-Step Commit-Reveal Quantum Rescue (Anti-Front-Run + O(1) minerId Migration)
    // -------------------------------------------------------------------------

    function test_QuantumRescue_2StepCommitReveal_MigratesBalanceStreakAndUnclaimedRewards() public {
        (address[] memory users, bytes32[] memory secrets) = _completeGenesis(20);
        address oldAddr = users[0];
        bytes32 oldSecret = secrets[0];
        uint64 mId = token.minerIdOf(oldAddr);

        // Pulse 3 consecutive days (building Streak = 3) WITHOUT claiming any rewards
        uint64 ep1 = token.currentEpoch();
        _pulse(oldAddr);
        skip(1 days);
        uint64 ep2 = token.currentEpoch();
        _pulse(oldAddr);
        skip(1 days);
        uint64 ep3 = token.currentEpoch();
        _pulse(oldAddr);

        // Now suppose oldAddr's ECDSA private key is stolen! Hacker CANNOT transfer out:
        vm.prank(oldAddr);
        vm.expectRevert(PulseToken.MinerModeLocked.selector);
        token.transfer(makeAddr("hacker"), 1e18);

        // Alice opens a brand-new clean empty wallet newAddr
        address newAddr = makeAddr("alice_quantum_safe");
        bytes32 newSecret = keccak256("brand_new_pq_secret");
        bytes32 newVaultHash = token.computeVaultHash(newSecret);

        // Front-runner sees nothing in Step 1 blinded commit
        bytes32 commitHash = token.computeRescueCommit(oldAddr, newAddr, oldSecret);
        vm.prank(newAddr);
        token.commitRescue(commitHash);

        // Executing before 2 blocks elapse reverts!
        vm.roll(vm.getBlockNumber() + 1);
        vm.prank(newAddr);
        vm.expectRevert(PulseToken.RescueDelayNotMet.selector);
        token.executeRescue(oldAddr, oldSecret, newVaultHash);

        // Reusing old secret as newVaultHash reverts!
        vm.roll(vm.getBlockNumber() + 1);
        bytes32 reusedHash = token.computeVaultHash(oldSecret);
        vm.prank(newAddr);
        vm.expectRevert(PulseToken.SecretReused.selector);
        token.executeRescue(oldAddr, oldSecret, reusedHash);

        // Attacker trying to hijack with their own wallet (no matching commit) reverts!
        address frontRunner = makeAddr("frontRunner");
        vm.prank(frontRunner);
        vm.expectRevert(PulseToken.RescueCommitMissing.selector);
        token.executeRescue(oldAddr, oldSecret, newVaultHash);

        // Valid executeRescue >= 2 blocks later migrates 100% balance + minerId + Streak + unclaimed rewards!
        uint256 minerSupplyBefore = token.totalMinerSupply();
        uint64 minerCountBefore = token.totalMinerCount();
        vm.prank(newAddr);
        token.executeRescue(oldAddr, oldSecret, newVaultHash);

        // Strict assertions: oldAddr zeroed & no longer Miner; newAddr strictly STILL Miner!
        assertFalse(token.isMiner(oldAddr));
        assertEq(token.balanceOf(oldAddr), 0);
        assertEq(token.minerIdOf(oldAddr), 0);

        assertTrue(token.isMiner(newAddr));
        assertEq(token.balanceOf(newAddr), 5_000e18);
        assertEq(token.minerIdOf(newAddr), mId);
        assertEq(token.totalMinerSupply(), minerSupplyBefore);
        assertEq(token.totalMinerCount(), minerCountBefore);

        // Still hash-locked in Miner Mode (zero exit-fee bypass!)
        vm.prank(newAddr);
        vm.expectRevert(PulseToken.MinerModeLocked.selector);
        token.transfer(makeAddr("anyone"), 1e18);

        // Next day: newAddr continues Streak seamlessly (3 -> 4!) AND claims pre-rescue epochs [ep1, ep2, ep3]!
        skip(1 days);
        _pulse(newAddr);
        (, , , uint16 streakAfterRescue, ,) = token.miners(mId);
        assertEq(streakAfterRescue, 4);

        uint64[] memory pastEpochs = new uint64[](3);
        pastEpochs[0] = ep1;
        pastEpochs[1] = ep2;
        pastEpochs[2] = ep3;
        vm.prank(newAddr);
        (uint256 emClaimed,) = token.compoundRewards(pastEpochs);
        assertGt(emClaimed, 100_000e18); // All 3 full-day emissions preserved seamlessly via minerId!

        // And newAddr can only exit with newSecret (oldSecret no longer works!)
        vm.prank(newAddr);
        vm.expectRevert(PulseToken.InvalidSecret.selector);
        token.switchToTrader(oldSecret, new uint64[](0));

        vm.prank(newAddr);
        token.switchToTrader(newSecret, new uint64[](0));
        assertFalse(token.isMiner(newAddr));
    }

    function test_QuantumRescue_RejectsMinerOrForbiddenTarget_AndDefeats1WeiDustingAndPreBalanceFeeBypass()
        public
    {
        (address[] memory users, bytes32[] memory secrets) = _completeGenesis(20);
        // Existing Miner or forbidden treasury address MUST still be rejected as rescue target
        bytes32 badMinerCommit = token.computeRescueCommit(users[0], users[1], secrets[0]);
        vm.prank(users[1]);
        vm.expectRevert(PulseToken.RescueTargetNotClean.selector);
        token.commitRescue(badMinerCommit);

        bytes32 badTreasuryCommit = token.computeRescueCommit(users[0], treasury, secrets[0]);
        vm.prank(treasury);
        vm.expectRevert(PulseToken.RescueTargetNotClean.selector);
        token.commitRescue(badTreasuryCommit);

        // Give attacker liquid Trader PULSE by exiting users[2]
        vm.prank(users[2]);
        token.switchToTrader(secrets[2], new uint64[](0));
        address attacker = users[2];

        // Case A: 1-wei dusting DoS between commitRescue (block B) and executeRescue (block B+2) MUST NOT block rescue!
        address dustedTarget = makeAddr("dustedTarget");
        bytes32 newSecret1 = keccak256("dust_proof_secret_1");
        bytes32 commit1 = token.computeRescueCommit(users[0], dustedTarget, secrets[0]);
        vm.prank(dustedTarget);
        token.commitRescue(commit1);

        // Attacker observes RescueCommitted and dusts dustedTarget with 1 wei in block B+1
        vm.roll(vm.getBlockNumber() + 1);
        vm.prank(attacker);
        assertTrue(token.transfer(dustedTarget, 1));
        assertEq(token.balanceOf(dustedTarget), 1);

        // At block B+2, executeRescue succeeds cleanly: 1 wei dust consumed as entry fee, 500e18 migrated intact
        vm.roll(vm.getBlockNumber() + 1);
        uint256 minerSupplyBeforeA = token.totalMinerSupply();
        bytes32 newVaultHash1 = token.computeVaultHash(newSecret1);
        vm.prank(dustedTarget);
        token.executeRescue(users[0], secrets[0], newVaultHash1);
        assertTrue(token.isMiner(dustedTarget));
        assertFalse(token.isMiner(users[0]));
        assertEq(token.balanceOf(users[0]), 0);
        assertEq(token.balanceOf(dustedTarget), 5_000e18);
        assertEq(token.totalMinerSupply(), minerSupplyBeforeA);

        // Case B: Rescuing into a Trader wallet holding 200 PULSE MUST charge exact 5% entry fee (10 PULSE)
        // and defer the 190 PULSE net top-up to next UTC day (zero fee bypass, zero same-day weight inflation)
        address preFundedTarget = makeAddr("preFundedTarget");
        vm.prank(attacker);
        assertTrue(token.transfer(preFundedTarget, 200e18));

        bytes32 newSecret2 = keccak256("dust_proof_secret_2");
        bytes32 commit2 = token.computeRescueCommit(users[1], preFundedTarget, secrets[1]);
        vm.prank(preFundedTarget);
        token.commitRescue(commit2);
        vm.roll(vm.getBlockNumber() + 2);

        uint256 minerSupplyBeforeB = token.totalMinerSupply();
        uint64 mId1 = token.minerIdOf(users[1]);
        bytes32 newVaultHash2 = token.computeVaultHash(newSecret2);
        vm.prank(preFundedTarget);
        token.executeRescue(users[1], secrets[1], newVaultHash2);

        assertTrue(token.isMiner(preFundedTarget));
        assertEq(token.balanceOf(preFundedTarget), 5_000e18 + 190e18);
        assertEq(token.totalMinerSupply(), minerSupplyBeforeB + 190e18);
        // Pulse today uses strictly the rescued 5,000e18 (190e18 pre-balance deferred until next UTC day)
        _pulse(preFundedTarget);
        assertEq(token.userEpochWeight(mId1, token.currentEpoch()), 5_000e18);
        // Next UTC day includes full 5,190e18 * 1.05x streak
        skip(1 days);
        _pulse(preFundedTarget);
        assertEq(token.userEpochWeight(mId1, token.currentEpoch()), (5_190e18 * 10500) / 10_000);

        // Case C: Expired rescue commit (> RESCUE_EXPIRY_BLOCKS = 1800) cleanly reverts RescueCommitExpired
        address expiredTarget = makeAddr("expiredTarget");
        bytes32 commit3 = token.computeRescueCommit(users[3], expiredTarget, secrets[3]);
        vm.prank(expiredTarget);
        token.commitRescue(commit3);
        vm.roll(vm.getBlockNumber() + token.RESCUE_EXPIRY_BLOCKS() + 1);
        bytes32 newVaultHash3 = token.computeVaultHash(keccak256("fresh_s3"));
        vm.prank(expiredTarget);
        vm.expectRevert(PulseToken.RescueCommitExpired.selector);
        token.executeRescue(users[3], secrets[3], newVaultHash3);
    }

    // -------------------------------------------------------------------------
    // 8. Emission Schedule 365-Day Half-Life Verification
    // -------------------------------------------------------------------------

    function test_EmissionSchedule_365DayHalfLife_AndBoundedBy21M() public {
        (address[] memory users,) = _completeGenesis(500); // Full 200k Genesis -> 20.8M reserve
        address alice = users[0];

        // Simulate 365 consecutive active days
        for (uint256 d = 0; d < 365; ++d) {
            _pulse(alice);
            skip(1 days);
        }
        token.finalizeEpoch();

        // After 365 active days: remainingReserve should be ~50% of 20.8M (~10.39M), emitted ~10.41M (+ 200k genesis = ~10.61M ≈ 50.5% of 21M)
        uint256 reserveYear1 = token.remainingReserve();
        uint256 totalEmittedYear1 = 21_000_000e18 - reserveYear1;
        assertGt(totalEmittedYear1, 10_550_000e18);
        assertLt(totalEmittedYear1, 10_670_000e18);
        assertLe(token.totalSupply() + token.totalBurned(), token.MAX_SUPPLY());
    }

    // -------------------------------------------------------------------------
    // 9. Audit Regression Tests (Pool Griefing, Escape Refund, Midnight Telemetry)
    // -------------------------------------------------------------------------

    function test_Genesis_DefeatsSingleSidedWethGriefingAndFallbackTiers() public {
        vm.warp(token.genesisStart());
        for (uint256 i = 0; i < 20; ++i) {
            address u = makeAddr(string.concat("rg_u_", vm.toString(i)));
            vm.deal(u, 1 ether);
            vm.prank(u);
            token.joinGenesis{value: 0.1 ether}(keccak256(abi.encodePacked("rg_s_", i)), address(0));
        }

        (address t0, address t1) =
            address(token) < address(weth) ? (address(token), address(weth)) : (address(weth), address(token));
        bool pulseIsT0 = address(token) < address(weth);
        // Skew price in the direction that forces PulseToken to sell PULSE toward target
        uint160 skewed = pulseIsT0 ? uint160(uint256(1) << 110) : uint160(uint256(1) << 64);

        // Tier 3000: massive unmovable WETH wall (stalls halfway, must NOT revert entire tx & must spend 0 PULSE!)
        address pool3000 = npm.createAndInitializePoolIfNecessary(t0, t1, 3000, skewed);
        MockUniswapV3Pool(pool3000).setGriefing(1e15, true);

        // Tier 10000: 1-wei / small dust single-sided WETH tick (within 0.1% sweep budget -> swept cleanly!)
        address pool10000 = npm.createAndInitializePoolIfNecessary(t0, t1, 10000, skewed);
        MockUniswapV3Pool(pool10000).setGriefing(1e15, false);

        vm.warp(token.genesisEnd());
        token.finalizeGenesisLP();

        assertTrue(token.genesisFinalized());
        assertEq(token.lpPool(), pool10000);
        assertEq(token.lpFee(), 10000);
        assertEq(token.balanceOf(pool3000), 0); // Zero PULSE wasted on stalled pool3000
        assertEq(npm.ownerOf(token.burnedLpTokenId()), token.BURN_ADDRESS());
        assertEq(address(token).balance, 0);
        assertLe(
            token.totalSupply() + token.totalBurned() + token.remainingReserve() + token.genesisUnclaimedAllocated(),
            token.MAX_SUPPLY()
        );
    }

    function test_Genesis_AllFourTiersBlockedFallsBackToDualBurnedSingleSidedLP() public {
        vm.warp(token.genesisStart());
        for (uint256 i = 0; i < 20; ++i) {
            address u = makeAddr(string.concat("dual_u_", vm.toString(i)));
            vm.deal(u, 1 ether);
            vm.prank(u);
            token.joinGenesis{value: 0.1 ether}(keccak256(abi.encodePacked("dual_s_", i)), address(0));
        }

        // Adversarially block ALL 4 Uniswap V3 fee tiers with unmovable walls
        (address t0, address t1) =
            address(token) < address(weth) ? (address(token), address(weth)) : (address(weth), address(token));
        uint24[4] memory tiers = [uint24(3000), uint24(10000), uint24(500), uint24(100)];
        for (uint256 i = 0; i < 4; ++i) {
            address p = npm.createAndInitializePoolIfNecessary(t0, t1, tiers[i], uint160(1 << 96));
            MockUniswapV3Pool(p).setGriefing(1e18, true);
        }

        vm.warp(token.genesisEnd());
        vm.recordLogs();
        token.finalizeGenesisLP();
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertTrue(token.genesisFinalized());
        assertEq(token.lpFee(), 3000);
        // Both dual single-sided LP NFTs (WETH + PULSE) are permanently burned to 0xdead & emitted
        uint256 wethNft = token.burnedLpTokenId();
        assertEq(npm.ownerOf(wethNft), token.BURN_ADDRESS());
        assertEq(npm.ownerOf(wethNft + 1), token.BURN_ADDRESS());
        {
            bytes32 burnSig = GenesisLPBootstrapper.GenesisLpPositionBurned.selector;
            uint256 burnEvents = 0;
            uint256 totalP = 0;
            uint256 totalW = 0;
            for (uint256 i = 0; i < logs.length; ++i) {
                if (logs[i].emitter == address(token.lpBootstrapper()) && logs[i].topics[0] == burnSig) {
                    uint256 emittedId = uint256(logs[i].topics[2]);
                    assertEq(emittedId, burnEvents == 0 ? wethNft : wethNft + 1);
                    assertEq(address(uint160(uint256(logs[i].topics[3]))), token.BURN_ADDRESS());
                    (uint24 fee,,, uint256 pUsed, uint256 wUsed) =
                        abi.decode(logs[i].data, (uint24, int24, int24, uint256, uint256));
                    assertEq(fee, 3000);
                    totalP += pUsed;
                    totalW += wUsed;
                    burnEvents += 1;
                }
            }
            assertEq(burnEvents, 2);
            assertEq(totalP, 100_000e18);
            assertEq(totalW, 2 ether);
        }
        assertEq(address(token).balance, 0);
        assertEq(token.balanceOf(token.lpPool()), 100_000e18);
        assertEq(weth.balanceOf(token.lpPool()), 2 ether);
        assertLe(
            token.totalSupply() + token.totalBurned() + token.remainingReserve() + token.genesisUnclaimedAllocated(),
            token.MAX_SUPPLY()
        );
    }

    function test_Genesis_PostDeadlineRefundEscapePreventsPermanentEthLockout() public {
        vm.warp(token.genesisStart());
        address[] memory users = new address[](20);
        for (uint256 i = 0; i < 20; ++i) {
            users[i] = makeAddr(string.concat("esc_u_", vm.toString(i)));
            vm.deal(users[i], 1 ether);
            vm.prank(users[i]);
            token.joinGenesis{value: 0.1 ether}(keccak256(abi.encodePacked("esc_s_", i)), address(0));
        }

        // Simulate external positionManager outage keeping Genesis unfinalized past genesisEnd
        vm.mockCallRevert(
            address(npm),
            abi.encodeWithSelector(npm.createAndInitializePoolIfNecessary.selector),
            "NPM_OUTAGE"
        );
        vm.warp(token.genesisEnd());
        vm.expectRevert(bytes("NPM_OUTAGE"));
        token.finalizeGenesisLP();
        vm.clearMockedCalls();

        // Still locked prior to 7-day escape deadline
        vm.warp(token.genesisEnd() + 6 days);
        vm.prank(users[0]);
        vm.expectRevert(PulseToken.GenesisNotFailed.selector);
        token.refundGenesis();

        // At genesisEnd + 7 days, non-custodial 100% ETH refund unlocks cleanly
        vm.warp(token.genesisEnd() + 7 days);
        uint256 balBefore = users[0].balance;
        vm.prank(users[0]);
        token.refundGenesis();
        assertEq(users[0].balance, balBefore + 0.1 ether);
        assertTrue(token.genesisFailed());

        // Subsequent finalizeGenesisLP is permanently blocked so remaining users can safely refund
        vm.expectRevert(PulseToken.GenesisAlreadyResolved.selector);
        token.finalizeGenesisLP();
        for (uint256 i = 1; i < 20; ++i) {
            uint256 b = users[i].balance;
            vm.prank(users[i]);
            token.refundGenesis();
            assertEq(users[i].balance, b + 0.1 ether);
        }
        assertEq(address(token).balance, 0);
    }

    function test_GlobalTelemetry_PreservesAccruedAndZeroActiveCarryoverFeesAcrossMidnight() public {
        (address[] memory users, bytes32[] memory secrets) = _completeGenesis(20);

        // Day E: users[0] exits -> accrues switch fees into currentEpochFeeAccrual
        vm.prank(users[0]);
        token.switchToTrader(secrets[0], new uint64[](0));
        uint256 dayEAccrual = token.currentEpochFeeAccrual();
        assertGt(dayEAccrual, 0);

        // Warp past UTC midnight (Day E+1) BEFORE any state-changing tx runs _rollFeePool
        skip(1 days);
        PulseToken.GlobalTelemetry memory telAfterMidnight = token.getGlobalTelemetry();
        assertEq(telAfterMidnight.pendingNextEpochFeePool, dayEAccrual);

        // Day E+1: users[1] pulses (rolls dayEAccrual into carryoverFeePool), then exits on Day E+1
        // so Day E+1 drops back to activeCount == 0 (Zero-Active) AND accrues fresh exit fees!
        _pulse(users[1]);
        assertEq(token.carryoverFeePool(), dayEAccrual);
        vm.prank(users[1]);
        token.switchToTrader(secrets[1], new uint64[](0));
        uint256 dayE1Accrual = token.currentEpochFeeAccrual();
        assertGt(dayE1Accrual, 0);

        // Warp past UTC midnight to Day E+2 BEFORE any tx -> BOTH carryoverFeePool and currentEpochFeeAccrual
        // will roll forward (since Day E+1 had 0 active miners at close)
        skip(1 days);
        PulseToken.GlobalTelemetry memory telZeroActive = token.getGlobalTelemetry();
        assertEq(telZeroActive.pendingNextEpochFeePool, dayEAccrual + dayE1Accrual);
    }

    function test_Genesis_Rejects0Point7PercentSkewedPoolAndFallsThroughToNextTier() public {
        vm.warp(token.genesisStart());
        for (uint256 i = 0; i < 20; ++i) {
            address u = makeAddr(string.concat("skew_u_", vm.toString(i)));
            vm.deal(u, 1 ether);
            vm.prank(u);
            token.joinGenesis{value: 0.1 ether}(keccak256(abi.encodePacked("skew_s_", i)), address(0));
        }

        // Exact targetSqrtPriceX96 for 100,000 PULSE, 2.0 WETH
        bool pulseIsT0 = address(token) < address(weth);
        (address t0, address t1) =
            pulseIsT0 ? (address(token), address(weth)) : (address(weth), address(token));
        uint256 a0 = pulseIsT0 ? 100_000e18 : 2 ether;
        uint256 a1 = pulseIsT0 ? 2 ether : 100_000e18;
        uint160 targetSqrt = _expectedSqrtPriceX96(a0, a1);

        // Pre-initialize pool 3000 at +0.7% sqrt (+1.405% price) with an unmovable wall:
        // previously accepted by 1% sqrt check and reverted positionManager.mint() with 99% slippage!
        uint160 skewed07 = uint160((uint256(targetSqrt) * 1007) / 1000);
        address pool3000 = npm.createAndInitializePoolIfNecessary(t0, t1, 3000, skewed07);
        MockUniswapV3Pool(pool3000).setGriefing(1e18, true);

        vm.warp(token.genesisEnd());
        token.finalizeGenesisLP();

        assertTrue(token.genesisFinalized());
        assertEq(token.lpFee(), 10000);
        assertTrue(token.lpPool() != pool3000);
        assertEq(npm.ownerOf(token.burnedLpTokenId()), token.BURN_ADDRESS());
    }

    // -------------------------------------------------------------------------
    // 10. Genesis Pulse v2 State Machine & 1-Tier Social Invite Regression Suites
    // -------------------------------------------------------------------------

    function test_GenesisV2_DepositBoundsAndSingleTicketPerWallet() public {
        vm.warp(genesisStart);
        address alice = makeAddr("bounds_alice");
        address bob = makeAddr("bounds_bob");
        vm.deal(alice, 2 ether);
        vm.deal(bob, 2 ether);

        // Below 0.01 ETH rejected
        vm.prank(alice);
        vm.expectRevert(PulseToken.InvalidGenesisDeposit.selector);
        token.joinGenesis{value: 0.01 ether - 1}(keccak256("a1"), address(0));

        // Above 0.10 ETH rejected
        vm.prank(alice);
        vm.expectRevert(PulseToken.InvalidGenesisDeposit.selector);
        token.joinGenesis{value: 0.1 ether + 1}(keccak256("a2"), address(0));

        // Exact min 0.01 ETH succeeds
        vm.prank(alice);
        token.joinGenesis{value: 0.01 ether}(keccak256("a_ok"), address(0));
        assertEq(token.genesisFillBps(), 50); // 0.01 / 2.00 = 0.5% = 50 bps

        // 2nd deposit from same wallet rejected
        vm.prank(alice);
        vm.expectRevert(PulseToken.AlreadyJoinedGenesis.selector);
        token.joinGenesis{value: 0.01 ether}(keccak256("a_dup"), address(0));

        // Exact max 0.10 ETH succeeds
        vm.prank(bob);
        token.joinGenesis{value: 0.1 ether}(keccak256("b_ok"), address(0));
        assertEq(token.genesisFillBps(), 550); // 0.11 / 2.00 = 5.5% = 550 bps
    }

    function test_GenesisV2_FastHypeHour6Locks24h_500PctOverflowProRataAndDustRoll() public {
        // Hour 6: 20 wallets deposit 0.1 ETH -> hits 2.0 ETH target within first 24h
        vm.warp(genesisStart + 6 hours);
        address[] memory allUsers = new address[](103);
        uint256[] memory deposits = new uint256[](103);
        uint256 idx = 0;

        for (uint256 i = 0; i < 20; ++i) {
            address u = makeAddr(string.concat("fh_", vm.toString(idx)));
            vm.deal(u, 1 ether);
            vm.prank(u);
            token.joinGenesis{value: 0.1 ether}(keccak256(abi.encodePacked("fh_s_", idx)), address(0));
            allUsers[idx] = u;
            deposits[idx] = 0.1 ether;
            ++idx;
        }
        assertEq(token.genesisTargetHitAt(), genesisStart + 6 hours);
        assertEq(token.genesisEnd(), genesisStart + 24 hours); // Locks cleanly to 24h!

        // Hour 23: overflow wave of mixed 0.10 / 0.05 / 0.01 ETH deposits pushes total to 10.03 ETH (>500% fill)
        // Denominator 10.03 ETH guarantees non-zero integer-division wei dust across claims!
        vm.warp(genesisStart + 23 hours);
        for (uint256 i = 0; i < 78; ++i) {
            address u = makeAddr(string.concat("fh_", vm.toString(idx)));
            vm.deal(u, 1 ether);
            vm.prank(u);
            token.joinGenesis{value: 0.1 ether}(keccak256(abi.encodePacked("fh_s_", idx)), address(0));
            allUsers[idx] = u;
            deposits[idx] = 0.1 ether;
            ++idx;
        }
        for (uint256 i = 0; i < 4; ++i) {
            address u = makeAddr(string.concat("fh_", vm.toString(idx)));
            vm.deal(u, 1 ether);
            vm.prank(u);
            token.joinGenesis{value: 0.05 ether}(keccak256(abi.encodePacked("fh_s_", idx)), address(0));
            allUsers[idx] = u;
            deposits[idx] = 0.05 ether;
            ++idx;
        }
        {
            address small = makeAddr("fh_small_003");
            vm.deal(small, 1 ether);
            vm.prank(small);
            token.joinGenesis{value: 0.03 ether}(keccak256("fh_s_small"), address(0));
            allUsers[idx] = small;
            deposits[idx] = 0.03 ether;
            ++idx;
        }
        assertEq(idx, 103);
        assertEq(token.totalGenesisEth(), 10.03 ether);
        assertEq(token.genesisFillBps(), 50_150); // 501.5% oversubscribed

        // At Hour 24: deposits close and finalizeGenesisLP settles cleanly
        vm.warp(genesisStart + 24 hours);
        address tooLate = makeAddr("fh_late");
        vm.deal(tooLate, 1 ether);
        vm.prank(tooLate);
        vm.expectRevert(PulseToken.GenesisNotOpen.selector);
        token.joinGenesis{value: 0.01 ether}(keccak256("late"), address(0));

        token.finalizeGenesisLP();
        assertTrue(token.genesisFinalized());
        assertEq(weth.balanceOf(token.lpPool()), 10.03 ether);
        assertEq(token.balanceOf(token.lpPool()), 100_000e18);

        uint256 reserveBeforeClaims = token.remainingReserve();
        uint256 totalMintedToUsers = 0;
        for (uint256 i = 0; i < 103; ++i) {
            uint256 expectedAlloc = Math.mulDiv(100_000e18, deposits[i], 10.03 ether);
            assertEq(token.previewGenesisAllocation(allUsers[i]), expectedAlloc);
            vm.prank(allUsers[i]);
            token.claimGenesis();
            assertEq(token.balanceOf(allUsers[i]), expectedAlloc);
            totalMintedToUsers += expectedAlloc;
        }

        // Integer-division dust (> 0 wei) rolled back into remainingReserve on final claim -> exact 21M cap!
        uint256 expectedDust = 100_000e18 - totalMintedToUsers;
        assertGt(expectedDust, 0);
        assertEq(token.genesisUnclaimedCount(), 0);
        assertEq(token.genesisUnclaimedAllocated(), 0);
        assertEq(token.remainingReserve(), reserveBeforeClaims + expectedDust);
        assertEq(token.totalSupply() + token.totalBurned() + token.remainingReserve(), token.MAX_SUPPLY());
    }

    function test_GenesisV2_SlowStart_Day3AndDay6h22Trigger24hExtension() public {
        // Subcase A: target hits at Day 3 Hour 12 -> genesisEnd snaps to Day 4 Hour 12
        vm.warp(genesisStart + 3 days + 12 hours);
        for (uint256 i = 0; i < 20; ++i) {
            address u = makeAddr(string.concat("slow3_", vm.toString(i)));
            vm.deal(u, 1 ether);
            vm.prank(u);
            token.joinGenesis{value: 0.1 ether}(keccak256(abi.encodePacked("slow3_s_", i)), address(0));
        }
        uint64 expectedEndA = genesisStart + 4 days + 12 hours;
        assertEq(token.genesisTargetHitAt(), genesisStart + 3 days + 12 hours);
        assertEq(token.genesisEnd(), expectedEndA);

        // Deposits remain open during overflow sprint (Day 4 Hour 11) and close at Day 4 Hour 12
        vm.warp(expectedEndA - 1 hours);
        address extraA = makeAddr("slow3_extra");
        vm.deal(extraA, 1 ether);
        vm.prank(extraA);
        token.joinGenesis{value: 0.05 ether}(keccak256("slow3_extra"), address(0));

        vm.warp(expectedEndA);
        token.finalizeGenesisLP();
        assertTrue(token.genesisFinalized());

        // Subcase B (fresh deployment): target hits at Day 6 Hour 22 -> genesisEnd extends past Day 7 to Day 7 Hour 22
        uint64 startB = uint64(vm.getBlockTimestamp() + 1 hours);
        PulseToken tokenB = new PulseToken(treasury, address(weth), address(npm), address(router), startB, 8);
        vm.warp(startB + 6 days + 22 hours);
        for (uint256 i = 0; i < 20; ++i) {
            address u = makeAddr(string.concat("slow6_", vm.toString(i)));
            vm.deal(u, 1 ether);
            vm.prank(u);
            tokenB.joinGenesis{value: 0.1 ether}(keccak256(abi.encodePacked("slow6_s_", i)), address(0));
        }
        uint64 expectedEndB = startB + 7 days + 22 hours;
        assertEq(tokenB.genesisEnd(), expectedEndB);

        // Deposit at Day 7 Hour 21 succeeds; settlement at Day 7 Hour 22 succeeds
        vm.warp(expectedEndB - 1 hours);
        address extraB = makeAddr("slow6_extra");
        vm.deal(extraB, 1 ether);
        vm.prank(extraB);
        tokenB.joinGenesis{value: 0.01 ether}(keccak256("slow6_extra"), address(0));

        vm.warp(expectedEndB);
        tokenB.finalizeGenesisLP();
        assertTrue(tokenB.genesisFinalized());
    }

    function test_Referral_GenesisStartingStreakBoost_BothClaimPathsCapAndReset() public {
        vm.warp(genesisStart);
        address ref0 = makeAddr("ref_0_invites");
        address ref1 = makeAddr("ref_1_invite");
        address ref3 = makeAddr("ref_3_invites");
        address ref5PreSwitch = makeAddr("ref_5_preswitch");
        address ref7Cap = makeAddr("ref_7_cap");

        // Invitee joins BEFORE ref1 joins -> still counts once ref1 joins Genesis!
        address earlyFriend = makeAddr("early_friend");
        vm.deal(earlyFriend, 1 ether);
        vm.prank(earlyFriend);
        token.joinGenesis{value: 0.01 ether}(keccak256("ef"), ref1);

        // Self-referral & forbidden-address referrals must be silently ignored (not bound)
        address selfRef = makeAddr("self_ref");
        vm.deal(selfRef, 1 ether);
        vm.prank(selfRef);
        token.joinGenesis{value: 0.1 ether}(keccak256("sr"), selfRef);
        assertEq(token.referrerOf(selfRef), address(0));

        address forbidRef = makeAddr("forbid_ref");
        vm.deal(forbidRef, 1 ether);
        vm.prank(forbidRef);
        token.joinGenesis{value: 0.1 ether}(keccak256("fr"), treasury);
        assertEq(token.referrerOf(forbidRef), address(0));

        address[5] memory refs = [ref0, ref1, ref3, ref5PreSwitch, ref7Cap];
        bytes32[5] memory refSecrets;
        for (uint256 i = 0; i < 5; ++i) {
            refSecrets[i] = keccak256(abi.encodePacked("ref_sec_", i));
            bytes32 vh = token.computeVaultHash(refSecrets[i]);
            vm.deal(refs[i], 1 ether);
            vm.prank(refs[i]);
            token.joinGenesis{value: 0.1 ether}(vh, address(0));
        }

        // 3 invitees for ref3, 5 for ref5PreSwitch, 7 for ref7Cap (all mixed 0.01..0.10 ETH)
        for (uint256 i = 0; i < 3; ++i) {
            address f = makeAddr(string.concat("f3_", vm.toString(i)));
            vm.deal(f, 1 ether);
            vm.prank(f);
            token.joinGenesis{value: 0.05 ether}(keccak256(abi.encodePacked("f3s_", i)), ref3);
        }
        for (uint256 i = 0; i < 5; ++i) {
            address f = makeAddr(string.concat("f5_", vm.toString(i)));
            vm.deal(f, 1 ether);
            vm.prank(f);
            token.joinGenesis{value: 0.1 ether}(keccak256(abi.encodePacked("f5s_", i)), ref5PreSwitch);
        }
        for (uint256 i = 0; i < 7; ++i) {
            address f = makeAddr(string.concat("f7_", vm.toString(i)));
            vm.deal(f, 1 ether);
            vm.prank(f);
            token.joinGenesis{value: 0.1 ether}(keccak256(abi.encodePacked("f7s_", i)), ref7Cap);
        }
        // Total ETH = 0.01 + 0.1 + 0.1 + 0.5 + 0.15 + 0.5 + 0.7 = 2.06 ETH >= 2.0 ETH!
        assertGe(token.totalGenesisEth(), 2 ether);

        vm.warp(token.genesisEnd());
        token.finalizeGenesisLP();

        // Give ref5PreSwitch liquid PULSE so they can call switchToMiner() BEFORE claimGenesis()!
        vm.prank(ref0);
        token.claimGenesis();
        vm.prank(ref0);
        token.switchToTrader(refSecrets[0], new uint64[](0));
        vm.prank(ref0);
        assertTrue(token.transfer(ref5PreSwitch, 200e18));

        // ref5PreSwitch switches to Miner BEFORE claiming Genesis (must still get +10 bonusStreak on claimGenesis!)
        bytes32 ref5SwVh = token.computeVaultHash(keccak256("ref5_sw"));
        vm.prank(ref5PreSwitch);
        token.switchToMiner(ref5SwVh, ref0); // also binds ref0 permanently
        assertEq(token.referrerOf(ref5PreSwitch), ref0);

        // Claim Genesis for ref1, ref3, ref5PreSwitch, ref7Cap
        vm.prank(ref1);
        token.claimGenesis();
        vm.prank(ref3);
        token.claimGenesis();
        vm.prank(ref5PreSwitch);
        token.claimGenesis();
        vm.prank(ref7Cap);
        token.claimGenesis();

        // Check pre-pulse stored bonus streaks: 2, 6, 10, 10 (capped at 10 even with 7 invites)
        (,,, uint16 pre1,,) = token.miners(token.minerIdOf(ref1));
        (,,, uint16 pre3,,) = token.miners(token.minerIdOf(ref3));
        (,,, uint16 pre5,,) = token.miners(token.minerIdOf(ref5PreSwitch));
        (,,, uint16 pre7,,) = token.miners(token.minerIdOf(ref7Cap));
        assertEq(pre1, 2);
        assertEq(pre3, 6);
        assertEq(pre5, 10);
        assertEq(pre7, 10);

        // First pulse applies bonusStreak + 1 -> Day 3 (1.10x), Day 7 (1.30x), Day 11 (1.50x), Day 11 (1.50x)
        _pulse(ref1);
        _pulse(ref3);
        _pulse(ref5PreSwitch);
        _pulse(ref7Cap);
        uint64 ep1 = token.currentEpoch();

        (,,, uint16 st1,,) = token.miners(token.minerIdOf(ref1));
        (,,, uint16 st3,,) = token.miners(token.minerIdOf(ref3));
        (,,, uint16 st5,,) = token.miners(token.minerIdOf(ref5PreSwitch));
        (,,, uint16 st7,,) = token.miners(token.minerIdOf(ref7Cap));
        assertEq(st1, 3);
        assertEq(st3, 7);
        assertEq(st5, 11);
        assertEq(st7, 11);
        assertEq(token.userEpochWeight(token.minerIdOf(ref7Cap), ep1), (token.balanceOf(ref7Cap) * 15_000) / 10_000);

        // 10 more consecutive days bring ref7Cap from Day 11 -> Day 21 (2.00x max)
        for (uint256 d = 0; d < 10; ++d) {
            skip(1 days);
            _pulse(ref7Cap);
        }
        (,,, uint16 stMax,,) = token.miners(token.minerIdOf(ref7Cap));
        assertEq(stMax, 21);

        // Missing 1 full UTC day resets cleanly to Day 1 (1.00x) with zero balance slash
        uint256 balBeforeMiss = token.balanceOf(ref7Cap);
        skip(2 days);
        _pulse(ref7Cap);
        (,,, uint16 stAfterMiss,,) = token.miners(token.minerIdOf(ref7Cap));
        assertEq(stAfterMiss, 1);
        assertEq(token.balanceOf(ref7Cap), balBeforeMiss);
    }

    function test_Referral_PostGenesisFeeShare_All4EntryPaths_SelfRefLoss_AndRescueContinuity() public {
        (address[] memory users, bytes32[] memory secrets) = _joinGenesisUsers(20);
        // Add a referred Genesis participant (users20 referred by users[0]) BEFORE finalize so we can test Path 3 (claimGenesis preBalance)
        address genReferee = makeAddr("gen_referee");
        bytes32 genRefSec = keccak256("gen_ref_sec");
        bytes32 genRefVh = token.computeVaultHash(genRefSec);
        vm.deal(genReferee, 1 ether);
        vm.prank(genReferee);
        token.joinGenesis{value: 0.1 ether}(genRefVh, users[0]);

        vm.warp(token.genesisEnd());
        token.finalizeGenesisLP();

        // Claim users[0] (stays Miner as referrer), users[1] (exits to Trader as referrer), users[2..4] (fund test traders)
        for (uint256 i = 0; i < 5; ++i) {
            vm.prank(users[i]);
            token.claimGenesis();
        }
        for (uint256 i = 1; i < 5; ++i) {
            vm.prank(users[i]);
            token.switchToTrader(secrets[i], new uint64[](0));
        }

        address minerRef = users[0]; // Active Miner referrer -> auto-compounded payout!
        address traderRef = users[1]; // Active Trader referrer -> liquid payout!
        address funder = users[2];

        // --- PATH 1: switchToMiner (referred by Miner minerRef) ---
        address bob = makeAddr("bob_referee");
        bytes32 bobSec = keccak256("bob_sec");
        vm.prank(funder);
        assertTrue(token.transfer(bob, 1_000e18));

        uint256 minerRefBalBefore = token.balanceOf(minerRef);
        uint256 minerSupplyBefore = token.totalMinerSupply();
        uint256 burnBefore = token.totalBurned();
        uint256 treasuryBefore = token.balanceOf(treasury);
        uint256 convBefore = token.balanceOf(address(converter));
        uint256 accrualBefore = token.currentEpochFeeAccrual();

        bytes32 bobVh = token.computeVaultHash(bobSec);
        vm.prank(bob);
        token.switchToMiner(bobVh, minerRef);

        // Exact 4.5% fee = 45 PULSE (saved 5 PULSE vs 5%!)
        // Split: 40% burn (18) / 40% miners (18) / 10% referrer (4.5) / 5% treasury (2.25) / 5% converter (2.25)
        assertEq(token.balanceOf(bob), 955e18);
        assertEq(token.totalBurned(), burnBefore + 18e18);
        assertEq(token.currentEpochFeeAccrual(), accrualBefore + 18e18);
        assertEq(token.balanceOf(minerRef), minerRefBalBefore + 4.5e18);
        assertEq(token.balanceOf(treasury), treasuryBefore + 2.25e18);
        assertEq(token.balanceOf(address(converter)), convBefore + 2.25e18);
        assertEq(token.totalMinerSupply(), minerSupplyBefore + 955e18 + 4.5e18);

        // Referrer auto-compounded 4.5 PULSE MUST be deferred to next UTC day (anti-JIT!)
        // minerRef has 1 Genesis invite -> first pulse uses Day 3 (1.10x) strictly on pre-reward balance!
        _pulse(minerRef);
        assertEq(
            token.userEpochWeight(token.minerIdOf(minerRef), token.currentEpoch()),
            (minerRefBalBefore * 11_000) / 10_000
        );

        // Verify getReferralStats for bob and minerRef
        (address bRef, uint16 bGen, uint32 bTot, uint256 bEarn, uint256 bSaved) = token.getReferralStats(bob);
        assertEq(bRef, minerRef);
        assertEq(bGen, 0);
        assertEq(bTot, 0);
        assertEq(bEarn, 0);
        assertEq(bSaved, 5e18);
        (, uint16 mGen, uint32 mTot, uint256 mEarn,) = token.getReferralStats(minerRef);
        assertEq(mGen, 1); // genReferee
        assertEq(mTot, 2); // genReferee + bob
        assertEq(mEarn, 4.5e18);

        // --- PATH 2: Trader -> Miner top-up (_update) where sender has traderRef and recipient bob has minerRef ---
        address senderX = makeAddr("sender_x");
        vm.prank(funder);
        assertTrue(token.transfer(senderX, 500e18));
        // Bind senderX to traderRef by entering then exiting? No, just transfer directly from bob's friend:
        // Use a referred trader carol (referred by traderRef) topping up bob (referred by minerRef)
        address carol = makeAddr("carol_trader");
        bytes32 carolSec = keccak256("carol_sec");
        vm.prank(funder);
        assertTrue(token.transfer(carol, 1_000e18));
        bytes32 carolVh = token.computeVaultHash(carolSec);
        vm.prank(carol);
        token.switchToMiner(carolVh, traderRef);
        // Trader referrer receives liquid PULSE (4.5 PULSE) directly without increasing totalMinerSupply!
        uint256 traderRefEarned1 = 4.5e18;
        (, , , uint256 trEarn1,) = token.getReferralStats(traderRef);
        assertEq(trEarn1, traderRefEarned1);
        assertFalse(token.isMiner(traderRef));

        vm.prank(carol);
        token.switchToTrader(carolSec, new uint64[](0)); // Full 8% exit fee (NO exit discount!), traderRef earns 10%
        (, , , uint256 trEarnAfterExit,) = token.getReferralStats(traderRef);
        assertGt(trEarnAfterExit, traderRefEarned1);

        // Carol (referred by traderRef) sends 200 PULSE into Miner bob (referred by minerRef):
        // MUST apply bob's 4.5% fee (9 PULSE) and credit minerRef (0.9 PULSE), NOT traderRef!
        uint256 minerRefBeforeTopup = token.balanceOf(minerRef);
        uint256 traderRefBeforeTopup = token.balanceOf(traderRef);
        vm.prank(carol);
        assertTrue(token.transfer(bob, 200e18));
        assertEq(token.balanceOf(minerRef), minerRefBeforeTopup + 0.9e18);
        assertEq(token.balanceOf(traderRef), traderRefBeforeTopup);

        // --- PATH 3: claimGenesis with pre-existing Trader balance (genReferee referred by minerRef) ---
        vm.prank(funder);
        assertTrue(token.transfer(genReferee, 200e18));
        uint256 minerRefBeforeClaim = token.balanceOf(minerRef);
        vm.prank(genReferee);
        token.claimGenesis();
        // 200 preBalance pays 4.5% (9 PULSE -> 0.9 to minerRef, 191 netPre + Genesis allocation)
        assertEq(token.balanceOf(minerRef), minerRefBeforeClaim + 0.9e18);
        assertEq(token.balanceOf(genReferee), token.previewGenesisAllocation(genReferee) + 191e18);

        // --- PATH 4: executeRescue inherits referrer BEFORE charging preBalance 4.5% fee ---
        address bobNew = makeAddr("bob_new");
        vm.prank(funder);
        assertTrue(token.transfer(bobNew, 200e18));
        bytes32 bobNewSec = keccak256("bob_new_sec");
        bytes32 commitBob = token.computeRescueCommit(bob, bobNew, bobSec);
        vm.prank(bobNew);
        token.commitRescue(commitBob);
        vm.roll(vm.getBlockNumber() + 2);

        bytes32 bobNewVh = token.computeVaultHash(bobNewSec);
        uint256 minerRefBeforeRescue = token.balanceOf(minerRef);
        vm.prank(bobNew);
        token.executeRescue(bob, bobSec, bobNewVh);
        assertEq(token.referrerOf(bobNew), minerRef);
        assertEq(token.balanceOf(minerRef), minerRefBeforeRescue + 0.9e18);

        // --- SELF-REFERRAL STRICT NET LOSS PROOF (Wallet A refers Wallet B, both attacker-owned) ---
        address sybilA = makeAddr("sybil_a");
        address sybilB = makeAddr("sybil_b");
        bytes32 sybilBSec = keccak256("sybil_b_sec");
        bytes32 sybilBVh = token.computeVaultHash(sybilBSec);
        vm.prank(users[3]);
        assertTrue(token.transfer(sybilB, 1_000e18));
        uint256 combinedBefore = token.balanceOf(sybilA) + token.balanceOf(sybilB);
        vm.prank(sybilB);
        token.switchToMiner(sybilBVh, sybilA);
        // Paid 45 PULSE fee, rebated 4.5 PULSE -> net loss 40.5 PULSE (4.05%)
        assertEq(token.balanceOf(sybilA) + token.balanceOf(sybilB), combinedBefore - 40.5e18);
        vm.prank(sybilB);
        token.switchToTrader(sybilBSec, new uint64[](0));
        // Still strict heavy net loss after exit (~7.2% exit loss on top of 4.05% entry loss)
        assertLt(token.balanceOf(sybilA) + token.balanceOf(sybilB), 900e18);

        // --- RESCUE FORWARDING + A->B->A CYCLE BREAK + SELF-PAYOUT GUARD ---
        // 1. minerRef rescues to minerRef2 -> future bobNew exit fee forwards to minerRef2 (0 to minerRef!)
        address minerRef2 = makeAddr("miner_ref_2");
        bytes32 mr2Sec = keccak256("mr2_sec");
        bytes32 mr2Commit = token.computeRescueCommit(minerRef, minerRef2, secrets[0]);
        bytes32 mr2Vh = token.computeVaultHash(mr2Sec);
        vm.prank(minerRef2);
        token.commitRescue(mr2Commit);
        vm.roll(vm.getBlockNumber() + 2);
        vm.prank(minerRef2);
        token.executeRescue(minerRef, secrets[0], mr2Vh);

        // 2. minerRef2 rescues BACK to minerRef (A -> B -> A cycle): rescuedTo[minerRef] cleared cleanly!
        bytes32 mrBackSec = keccak256("mr_back_sec");
        bytes32 mrBackCommit = token.computeRescueCommit(minerRef2, minerRef, mr2Sec);
        bytes32 mrBackVh = token.computeVaultHash(mrBackSec);
        vm.prank(minerRef);
        token.commitRescue(mrBackCommit);
        vm.roll(vm.getBlockNumber() + 2);
        vm.prank(minerRef);
        token.executeRescue(minerRef2, mr2Sec, mrBackVh);

        // Now bobNew exits -> resolves cleanly to minerRef without looping, paying minerRef!
        uint256 mrBeforeBobExit = token.balanceOf(minerRef);
        vm.prank(bobNew);
        token.switchToTrader(bobNewSec, new uint64[](0));
        assertGt(token.balanceOf(minerRef), mrBeforeBobExit);

        // 3. Self-payout guard: minerRef rescues INTO their own referee bobNew (now a Trader) ->
        //    resolved referrer == bobNew == beneficiary -> falls back to Treasury, ZERO self-payout!
        bytes32 mrIntoBobSec = keccak256("mr_into_bob_sec");
        bytes32 mrIntoBobCommit = token.computeRescueCommit(minerRef, bobNew, mrBackSec);
        bytes32 mrIntoBobVh = token.computeVaultHash(mrIntoBobSec);
        vm.prank(bobNew);
        token.commitRescue(mrIntoBobCommit);
        vm.roll(vm.getBlockNumber() + 2);
        uint256 treasuryBeforeSelfGuard = token.balanceOf(treasury);
        (, , , uint256 bobNewEarnBefore,) = token.getReferralStats(bobNew);
        vm.prank(bobNew);
        token.executeRescue(minerRef, mrBackSec, mrIntoBobVh);
        (, , , uint256 bobNewEarnAfter,) = token.getReferralStats(bobNew);
        assertEq(bobNewEarnAfter, bobNewEarnBefore); // Zero self-payout!
        assertGt(token.balanceOf(treasury), treasuryBeforeSelfGuard); // Fell back to full 10% Treasury!
    }

    function _expectedSqrtPriceX96(uint256 amount0, uint256 amount1) internal pure returns (uint160) {
        if (amount1 / amount0 < (uint256(1) << 64)) {
            uint256 ratioX192 = Math.mulDiv(amount1, uint256(1) << 192, amount0);
            return uint160(Math.sqrt(ratioX192));
        }
        uint256 ratioX128 = Math.mulDiv(amount1, uint256(1) << 128, amount0);
        return uint160(Math.sqrt(ratioX128) << 32);
    }
}
