// SPDX-License-Identifier: MIT
pragma solidity ^0.8.34;

import {Test} from "forge-std/Test.sol";
import {DeployPulse256} from "../script/DeployPulse256.s.sol";
import {PulseToken} from "../src/PulseToken.sol";

contract DeployPulse256Test is Test {
    DeployPulse256 internal deployerScript;

    function setUp() public {
        vm.warp(1_796_083_200);
        deployerScript = new DeployPulse256();
    }

    function test_Deploy_RevertsWhenTreasuryOmitted() public {
        vm.expectRevert(
            bytes(
                "PULSE_TREASURY required: pass a dedicated treasury address different from the deployer wallet (--sig 'deploy(address)' <TREASURY> or PULSE_TREASURY=0x...)"
            )
        );
        deployerScript.run();
    }

    function test_Deploy_RevertsWhenTreasuryIsZero() public {
        vm.expectRevert(
            bytes(
                "PULSE_TREASURY required: pass a dedicated treasury address different from the deployer wallet (--sig 'deploy(address)' <TREASURY> or PULSE_TREASURY=0x...)"
            )
        );
        deployerScript.deploy(address(0));
    }

    function test_Deploy_RevertsWhenTreasuryMatchesMsgSender() public {
        vm.expectRevert(
            bytes(
                "Treasury and deployer wallets must be different for safety (use a separate treasury wallet)"
            )
        );
        deployerScript.deploy(address(this));
    }

    function test_Deploy_RevertsWhenTreasuryMatchesUnlockedSignerWallet() public {
        address unlockedSigner = vm.rememberKey(0xA11CE);
        vm.expectRevert(
            bytes(
                "Treasury and deployer wallets must be different for safety (use a separate treasury wallet)"
            )
        );
        deployerScript.deploy(unlockedSigner);
    }

    function test_Deploy_SucceedsWithDistinctTreasuryAndWiresAllThreeContracts() public {
        address treasury = makeAddr("clean_treasury");
        PulseToken token = deployerScript.deploy(treasury);

        assertEq(token.treasury(), treasury);
        assertTrue(address(token.lpBootstrapper()) != address(0));
        assertTrue(address(token.feeConverter()) != address(0));
        assertEq(token.feeConverter().treasury(), treasury);
        assertEq(address(token.feeConverter().pulse()), address(token));
        assertEq(token.lpBootstrapper().pulseToken(), address(token));
        assertEq(token.lpBootstrapper().burnAddress(), token.BURN_ADDRESS());
        assertEq(token.genesisStart(), uint64(block.timestamp + 48 hours));
        assertEq(token.genesisMaxEnd(), uint64(block.timestamp + 48 hours + 7 days));
    }
}
