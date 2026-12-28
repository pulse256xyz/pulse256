// SPDX-License-Identifier: MIT
pragma solidity ^0.8.34;

import {Script, console2} from "forge-std/Script.sol";
import {PulseToken} from "../src/PulseToken.sol";

/// @notice Production deployment script for Base Mainnet (8453) and Base Sepolia (84532).
/// @dev Pass the deployer signer via Foundry `--account <keystore>` or `--interactive` (never store
///      private keys in `.env` or docs), and pass a distinct treasury address via
///      `--sig "deploy(address)" <TREASURY_ADDRESS>` (or `PULSE_TREASURY`).
contract DeployPulse256 is Script {
    // Official Base Mainnet (8453) Uniswap V3 & WETH9 addresses
    address internal constant BASE_WETH = 0x4200000000000000000000000000000000000006;
    address internal constant BASE_NPM = 0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1;
    address internal constant BASE_ROUTER = 0x2626664c2603336E57B271c5C0b26F421741e481;

    /// @notice Recommended CLI entrypoint: pass treasury directly via `--sig "deploy(address)" <TREASURY>`.
    function deploy(address treasury) external returns (PulseToken token) {
        return _deploy(treasury);
    }

    /// @notice Default `forge script` entrypoint reading `PULSE_TREASURY`; fails fast if omitted.
    function run() external returns (PulseToken token) {
        address treasury = vm.envOr("PULSE_TREASURY", address(0));
        return _deploy(treasury);
    }

    function _deploy(address treasury) internal returns (PulseToken token) {
        require(
            treasury != address(0),
            "PULSE_TREASURY required: pass a dedicated treasury address different from the deployer wallet (--sig 'deploy(address)' <TREASURY> or PULSE_TREASURY=0x...)"
        );
        require(
            treasury != msg.sender,
            "Treasury and deployer wallets must be different for safety (use a separate treasury wallet)"
        );
        address[] memory wallets = vm.getWallets();
        for (uint256 i = 0; i < wallets.length; ++i) {
            require(
                treasury != wallets[i],
                "Treasury and deployer wallets must be different for safety (use a separate treasury wallet)"
            );
        }

        uint64 genesisStart = uint64(vm.envOr("PULSE_GENESIS_START", block.timestamp + 48 hours));
        uint8 powBits = uint8(vm.envOr("PULSE_POW_BITS", uint256(18)));

        address weth = vm.envOr("WETH_ADDRESS", BASE_WETH);
        address npm = vm.envOr("UNISWAP_NPM_ADDRESS", BASE_NPM);
        address router = vm.envOr("UNISWAP_ROUTER_ADDRESS", BASE_ROUTER);

        vm.startBroadcast();
        token = new PulseToken(treasury, weth, npm, router, genesisStart, powBits);
        vm.stopBroadcast();

        console2.log("PulseToken deployed at:", address(token));
        console2.log("GenesisLPBootstrapper deployed at:", address(token.lpBootstrapper()));
        console2.log("ProtocolFeeConverter deployed at:", address(token.feeConverter()));
        console2.log("Treasury (immutable TRADER MODE):", treasury);
        console2.log("WETH:", weth);
        console2.log("Uniswap V3 NPM:", npm);
        console2.log("Uniswap V3 Router:", router);
        console2.log("Genesis start:", genesisStart);
        console2.log("Genesis max end (7d):", token.genesisMaxEnd());
        console2.log("Genesis target ETH:", token.GENESIS_TARGET_ETH());
        console2.log("PoW leading zero bits:", powBits);
    }
}
