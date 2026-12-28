// SPDX-License-Identifier: MIT
pragma solidity ^0.8.34;

import {Script, console2} from "forge-std/Script.sol";
import {PulseToken} from "../src/PulseToken.sol";
import {
    MockNonfungiblePositionManager,
    MockSwapRouter02,
    MockUniswapV3Factory,
    MockWETH9
} from "../test/mocks/MockUniswapV3.sol";

/// @notice Local Anvil deployment script with full Mock Uniswap V3 + WETH9 for end-to-end testing.
contract DeployLocalAnvil is Script {
    function run() external {
        // Default Anvil account #0 (deployer), #1 (treasury)
        uint256 deployerKey = vm.envOr(
            "ANVIL_PRIVATE_KEY",
            uint256(0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80)
        );
        address treasury = vm.envOr("PULSE_TREASURY", address(0x70997970C51812dc3A010C7d01b50e0d17dc79C8));

        vm.startBroadcast(deployerKey);

        MockWETH9 weth = new MockWETH9();
        MockUniswapV3Factory factory = new MockUniswapV3Factory();
        MockNonfungiblePositionManager npm = new MockNonfungiblePositionManager(address(factory));
        MockSwapRouter02 router = new MockSwapRouter02(address(factory));

        // Start genesis right after broadcast using real wall clock so Anvil's next block never races
        uint64 genesisStart = uint64(vm.unixTime() / 1000 + 5);
        PulseToken token = new PulseToken(
            treasury,
            address(weth),
            address(npm),
            address(router),
            genesisStart,
            14 // Fast PoW on local Anvil (~16k hashes)
        );

        vm.stopBroadcast();

        console2.log("LOCAL_WETH=", address(weth));
        console2.log("LOCAL_FACTORY=", address(factory));
        console2.log("LOCAL_NPM=", address(npm));
        console2.log("LOCAL_ROUTER=", address(router));
        console2.log("LOCAL_PULSE_TOKEN=", address(token));
        console2.log("LOCAL_FEE_CONVERTER=", address(token.feeConverter()));
        console2.log("LOCAL_TREASURY=", treasury);
    }
}
