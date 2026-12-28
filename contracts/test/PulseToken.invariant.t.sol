// SPDX-License-Identifier: MIT
pragma solidity ^0.8.34;

import {Test} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {PulseToken} from "../src/PulseToken.sol";
import {
    MockNonfungiblePositionManager,
    MockSwapRouter02,
    MockUniswapV3Factory,
    MockWETH9
} from "./mocks/MockUniswapV3.sol";

contract PulseTokenHandler is Test {
    PulseToken public immutable token;
    address[] public actors;
    mapping(address => bytes32) public activeSecret;
    mapping(address => uint64[]) public pulsedEpochs;

    constructor(PulseToken token_, address[] memory actors_) {
        token = token_;
        actors = actors_;
        for (uint256 i = 0; i < actors_.length; ++i) {
            activeSecret[actors_[i]] = keccak256(abi.encodePacked("inv_secret_", i));
        }
    }

    function actorCount() external view returns (uint256) {
        return actors.length;
    }

    function getActor(uint256 idx) external view returns (address) {
        return actors[idx];
    }

    function warpDays(uint8 daysDelta) external {
        uint256 d = bound(daysDelta, 1, 7);
        skip(d * 1 days);
    }

    function pulse(uint256 actorIdx) external {
        address a = actors[actorIdx % actors.length];
        if (!token.isMiner(a)) return;
        uint64 ep = token.currentEpoch();
        uint64 mId = token.minerIdOf(a);
        if (token.userEpochWeight(mId, ep) != 0) return;

        // Check eligible balance > 0
        (, , , , uint64 pEp, uint256 pDelta) = token.miners(mId);
        uint256 bal = token.balanceOf(a);
        if (pEp == ep && bal <= pDelta) return;

        uint256 nonce = _minePoWNonce(a, ep);
        vm.prank(a);
        token.pulse(nonce);
        pulsedEpochs[a].push(ep);
    }

    function compound(uint256 actorIdx) external {
        address a = actors[actorIdx % actors.length];
        if (!token.isMiner(a)) return;
        uint64[] memory eps = _closedEpochsFor(a);
        if (eps.length == 0) return;

        vm.prank(a);
        try token.compoundRewards(eps) {} catch {}
    }

    function exitToTrader(uint256 actorIdx) external {
        address a = actors[actorIdx % actors.length];
        if (!token.isMiner(a)) return;
        uint64[] memory eps = _closedEpochsFor(a);
        bytes32 sec = activeSecret[a];

        vm.prank(a);
        token.switchToTrader(sec, eps);
        delete pulsedEpochs[a];
    }

    function enterMiner(uint256 actorIdx, uint256 secretSalt) external {
        address a = actors[actorIdx % actors.length];
        if (token.isMiner(a)) return;
        if (token.balanceOf(a) < token.minMinerHold()) return;

        bytes32 sec = keccak256(abi.encodePacked("reenter", a, secretSalt, vm.getBlockTimestamp()));
        bytes32 vh = token.computeVaultHash(sec);
        activeSecret[a] = sec;
        vm.prank(a);
        token.switchToMiner(vh, actors[(actorIdx + 1) % actors.length]);
    }

    function transferBetweenActors(uint256 fromIdx, uint256 toIdx, uint256 amountSeed) external {
        address from = actors[fromIdx % actors.length];
        address to = actors[toIdx % actors.length];
        if (from == to || token.isMiner(from)) return;
        uint256 bal = token.balanceOf(from);
        if (bal == 0) return;
        uint256 amt = bound(amountSeed, 1, bal);

        vm.prank(from);
        assertTrue(token.transfer(to, amt));
    }

    function rescueMiner(uint256 oldIdx, uint256 salt) external {
        address oldAddr = actors[oldIdx % actors.length];
        if (!token.isMiner(oldAddr)) return;

        // Alternate between fresh empty target and an existing non-Miner Trader actor (potentially non-zero balance)
        address target = address(0);
        bool isNewActor = true;
        if (salt % 2 == 1) {
            address candidate = actors[salt % actors.length];
            if (candidate != oldAddr && !token.isMiner(candidate)) {
                target = candidate;
                isNewActor = false;
            }
        }
        if (target == address(0)) {
            target = makeAddr(string.concat("rescued_", vm.toString(actors.length), "_", vm.toString(salt)));
        }

        bytes32 oldSec = activeSecret[oldAddr];
        bytes32 newSec = keccak256(abi.encodePacked("new_sec", target, salt, vm.getBlockNumber()));
        bytes32 commitHash = token.computeRescueCommit(oldAddr, target, oldSec);
        bytes32 newVh = token.computeVaultHash(newSec);

        vm.prank(target);
        token.commitRescue(commitHash);
        vm.roll(vm.getBlockNumber() + 2);
        vm.prank(target);
        token.executeRescue(oldAddr, oldSec, newVh);

        if (isNewActor) {
            actors.push(target);
        }
        activeSecret[target] = newSec;
        // Move tracked epochs list to target
        delete pulsedEpochs[target];
        uint64[] storage oldEps = pulsedEpochs[oldAddr];
        for (uint256 i = 0; i < oldEps.length; ++i) {
            pulsedEpochs[target].push(oldEps[i]);
        }
        delete pulsedEpochs[oldAddr];
    }

    function _closedEpochsFor(address a) internal view returns (uint64[] memory out) {
        uint64 nowEp = token.currentEpoch();
        uint64[] storage all = pulsedEpochs[a];
        uint256 cnt = 0;
        for (uint256 i = 0; i < all.length; ++i) {
            if (all[i] < nowEp) ++cnt;
        }
        out = new uint64[](cnt);
        uint256 k = 0;
        for (uint256 i = 0; i < all.length; ++i) {
            if (all[i] < nowEp) out[k++] = all[i];
        }
    }

    function _minePoWNonce(address miner, uint64 ep) internal view returns (uint256 nonce) {
        uint256 target = token.powTarget();
        while (uint256(token.computePoWHash(miner, ep, nonce)) > target) {
            unchecked {
                ++nonce;
            }
        }
    }
}

contract PulseTokenInvariantTest is StdInvariant, Test {
    PulseToken public token;
    PulseTokenHandler public handler;

    address public treasury = makeAddr("inv_treasury");

    function setUp() public {
        vm.warp(1_796_083_200);
        MockWETH9 weth = new MockWETH9();
        MockUniswapV3Factory factory = new MockUniswapV3Factory();
        MockNonfungiblePositionManager npm = new MockNonfungiblePositionManager(address(factory));
        MockSwapRouter02 router = new MockSwapRouter02(address(factory));

        token = new PulseToken(
            treasury,
            address(weth),
            address(npm),
            address(router),
            uint64(block.timestamp),
            8
        );

        address[] memory actors = new address[](20);
        for (uint256 i = 0; i < 20; ++i) {
            actors[i] = makeAddr(string.concat("inv_actor_", vm.toString(i)));
            vm.deal(actors[i], 1 ether);
            bytes32 sec = keccak256(abi.encodePacked("inv_secret_", i));
            bytes32 vh = token.computeVaultHash(sec);
            address ref = i > 0 ? actors[i - 1] : address(0);
            vm.prank(actors[i]);
            token.joinGenesis{value: 0.1 ether}(vh, ref);
        }

        vm.warp(token.genesisEnd());
        token.finalizeGenesisLP();
        for (uint256 i = 0; i < 20; ++i) {
            vm.prank(actors[i]);
            token.claimGenesis();
        }

        handler = new PulseTokenHandler(token, actors);
        targetContract(address(handler));
    }

    /// @notice Hard cap invariant: totalSupply() + totalBurned <= 21,000,000 PULSE ALWAYS.
    function invariant_SupplyPlusBurnedNeverExceeds21M() public view {
        assertLe(token.totalSupply() + token.totalBurned(), token.MAX_SUPPLY());
        assertLe(token.totalSupply() + token.totalBurned() + token.remainingReserve(), token.MAX_SUPPLY());
    }

    /// @notice Miner supply & count accounting match actual active miners down to the exact wei.
    function invariant_TotalMinerSupplyAndCountExact() public view {
        uint256 sumMinerBalances = 0;
        uint64 activeMinerCount = 0;
        uint256 len = handler.actorCount();
        for (uint256 i = 0; i < len; ++i) {
            address a = handler.getActor(i);
            if (token.isMiner(a)) {
                sumMinerBalances += token.balanceOf(a);
                activeMinerCount += 1;
            }
        }
        assertEq(token.totalMinerSupply(), sumMinerBalances);
        assertEq(token.totalMinerCount(), activeMinerCount);
    }

    /// @notice Treasury, ProtocolFeeConverter & GenesisLPBootstrapper can NEVER enter Miner Mode.
    function invariant_TreasuryAndConverterNeverMiners() public view {
        assertFalse(token.isMiner(treasury));
        assertFalse(token.isMiner(address(token.feeConverter())));
        assertFalse(token.isMiner(address(token.lpBootstrapper())));
    }

    /// @notice Contract PULSE balance always covers all accrued & carryover switch-fee pools.
    function invariant_ContractCoversPendingFeePools() public view {
        assertGe(
            token.balanceOf(address(token)),
            token.carryoverFeePool() + token.currentEpochFeeAccrual()
        );
    }
}
