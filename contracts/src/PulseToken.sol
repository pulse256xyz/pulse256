// SPDX-License-Identifier: MIT
pragma solidity ^0.8.34;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {INonfungiblePositionManager, IWETH9} from "./interfaces/IUniswapV3.sol";
import {GenesisLPBootstrapper} from "./GenesisLPBootstrapper.sol";
import {ProtocolFeeConverter} from "./ProtocolFeeConverter.sol";

/// @title PulseToken ($PULSE) — Post-AI / Post-Quantum Hash-Locked Commitment Protocol
/// @notice Unified zero-transfer-tax (Trader-to-Trader) ERC-20 with built-in Miner Mode sealed
///         behind an off-chain Keccak-256 secret, 2-step Commit-Reveal Quantum Rescue (O(1) minerId
///         migration), target-triggered 24h overflow / 7d max fair Genesis Pulse with 100% ETH
///         permanently burned LP, permissionless on-chain 2s Keccak-256 PoW daily Human Pulse
///         (zero admin / zero governance / zero server), finalized UTC-day emissions (0.1899%/day,
///         365-day half-life, 21M hard cap), 1-tier on-chain referrals, and dynamic exit fees.
contract PulseToken is ERC20, ReentrancyGuardTransient {
    // -------------------------------------------------------------------------
    // Protocol Constants
    // -------------------------------------------------------------------------

    uint256 public constant MAX_SUPPLY = 21_000_000e18;
    uint256 public constant GENESIS_MINER_POOL = 100_000e18;
    uint256 public constant GENESIS_LP_POOL = 100_000e18;
    uint256 public constant GENESIS_TARGET_ETH = 2 ether;
    uint256 public constant MIN_GENESIS_DEPOSIT = 0.01 ether;
    uint256 public constant MAX_GENESIS_DEPOSIT = 0.1 ether;
    uint64 public constant GENESIS_MIN_DURATION = 1 days;
    uint64 public constant GENESIS_OVERFLOW_EXTENSION = 1 days;
    uint64 public constant GENESIS_MAX_DURATION = 7 days;
    uint64 private constant GENESIS_REFUND_ESCAPE_DELAY = 7 days;

    uint256 private constant INITIAL_MINING_RESERVE = MAX_SUPPLY - GENESIS_MINER_POOL - GENESIS_LP_POOL; // 20,800,000 PULSE
    uint256 private constant DAILY_EMISSION_NUM = 1899; // 0.1899%/day -> 365-day half-life
    uint256 private constant DAILY_EMISSION_DEN = 1_000_000;

    uint256 private constant MIN_MINER_HOLD_FLOOR = 100e18;
    uint256 private constant MIN_MINER_HOLD_SUPPLY_DIVISOR = 100_000;

    uint256 private constant BPS_DENOMINATOR = 10_000;
    uint256 public constant ENTRY_FEE_BPS = 500; // 5%
    uint256 public constant REFERRED_ENTRY_FEE_BPS = 450; // 4.5% (10% discount when referred)
    uint256 public constant EXIT_FEE_BASE_BPS = 800; // 8%
    uint256 public constant EXIT_FEE_MAX_BPS = 2000; // 20%
    uint256 private constant EXIT_SURGE_THRESHOLD_BPS = 300; // >3% of Miner supply in 24h triggers surge

    uint256 private constant FEE_BURN_BPS = 4000; // 40% permanently burned
    uint256 private constant FEE_MINER_YIELD_BPS = 4000; // 40% next-epoch Active Miners
    uint256 private constant FEE_REFERRER_BPS = 1000; // 10% active 1-tier referrer (carved from Protocol's 20%)
    uint256 private constant FEE_REFERRED_TREASURY_BPS = 500; // 5% Treasury PULSE when referred (+5% FeeConverter)
    uint256 private constant FEE_TREASURY_PULSE_BPS = 1000; // 10% Protocol Treasury (PULSE) when unreferred

    uint16 public constant GENESIS_STREAK_BONUS_PER_INVITE = 2; // +2 starting Streak days per Genesis invitee
    uint16 public constant GENESIS_MAX_BONUS_STREAK = 10; // Cap +10 days -> Day 11 (1.50x) on first pulse
    uint256 private constant MAX_REFERRER_HOPS = 4;

    uint256 private constant HUMAN_BONUS_POOL_BPS = 500; // 5% of daily emission
    uint256 private constant HUMAN_BONUS_MIN_HOLD_CAP_BPS = 50; // <= 0.5% of MIN_MINER_HOLD / day

    uint16 private constant MAX_STREAK_DAYS = 21; // 1.00x (Day 1) -> 2.00x (Day 21, +0.05x/day)
    uint256 private constant STREAK_STEP_BPS = 500; // +0.05x per consecutive day

    uint64 public constant RESCUE_MIN_DELAY_BLOCKS = 2;
    uint64 public constant RESCUE_EXPIRY_BLOCKS = 1800; // ~1 hour on Base (2s blocks)

    address public constant BURN_ADDRESS = 0x000000000000000000000000000000000000dEaD;

    // -------------------------------------------------------------------------
    // Immutable Deployment Config (Zero Admin / Zero Governance)
    // -------------------------------------------------------------------------

    address public immutable treasury;
    ProtocolFeeConverter public immutable feeConverter;
    GenesisLPBootstrapper public immutable lpBootstrapper;
    IWETH9 public immutable weth;
    INonfungiblePositionManager public immutable positionManager;
    uint64 public immutable genesisStart;
    uint64 public immutable genesisMaxEnd;
    uint256 public immutable powTarget;

    // -------------------------------------------------------------------------
    // Genesis Pulse State (Epoch 0 — Target-Triggered 24h Overflow + 7d Expiry)
    // -------------------------------------------------------------------------

    struct GenesisEntry {
        bytes32 vaultHash;
        uint96 ethDeposited; // > 0 indicates participation (packs with claimed + refunded into 2 slots)
        bool claimed;
        bool refunded;
    }

    uint64 public genesisEnd;
    uint64 public genesisTargetHitAt;
    uint256 public totalGenesisParticipants;
    uint256 public totalGenesisEth;
    uint256 public genesisUnclaimedAllocated;
    uint256 public genesisUnclaimedCount;
    bool public genesisFinalized;
    bool public genesisFailed;
    uint64 public miningStartEpoch;
    address public lpPool;
    uint24 public lpFee;
    uint256 public burnedLpTokenId;

    mapping(address => GenesisEntry) public genesisEntries;

    // -------------------------------------------------------------------------
    // 1-Tier On-Chain Invite / Referral State (Zero Backend, Zero MLM)
    // -------------------------------------------------------------------------

    struct ReferralData {
        address referrer; // Slot 0 (160 bits)
        uint16 genesisInvites; // Slot 0 (16 bits)
        uint32 totalInvites; // Slot 0 (32 bits)
        address rescuedTo; // Slot 1
        uint256 earnedPulse; // Slot 2
        uint256 savedFeePulse; // Slot 3
    }

    mapping(address => ReferralData) private _referrals;

    // -------------------------------------------------------------------------
    // Miner State (Keyed by O(1)-Migratable uint64 minerId)
    // -------------------------------------------------------------------------

    struct MinerData {
        address owner;
        bytes32 vaultHash;
        uint64 lastPulseEpoch;
        uint16 streak;
        uint64 pendingBalanceEpoch;
        uint256 pendingBalanceDelta;
    }

    struct RescueCommit {
        bytes32 commitHash;
        uint64 commitBlock;
    }

    uint64 public nextMinerId;
    uint64 public totalMinerCount;
    uint256 public totalMinerSupply;

    mapping(address => bool) public isMiner;
    mapping(address => uint64) public minerIdOf;
    mapping(uint64 => MinerData) public miners;
    mapping(address => RescueCommit) public rescueCommits;

    // -------------------------------------------------------------------------
    // Finalized Per-Epoch Accounting & Anti-JIT Fee Yield
    // -------------------------------------------------------------------------

    struct EpochData {
        bool finalized;
        uint64 activeCount;
        uint64 streakSum;
        uint256 totalWeight;
        uint256 emission;
        uint256 feeReward;
        uint256 perHumanBonus;
        uint256 hashPowerEmission;
        uint256 burned;
        int256 netMinerInflow;
    }

    uint256 public remainingReserve;
    uint256 public totalBurned;
    uint64 public lastActiveEpoch;
    uint64 public lastFinalizedEpoch;

    // Rolling fee buckets: fees collected in Epoch E never leak into Epoch E (Anti-JIT),
    // and never get stranded if Epoch E+1 has 0 active miners.
    uint256 public carryoverFeePool;
    uint256 public currentEpochFeeAccrual;
    uint64 public currentFeeAccrualEpoch;

    mapping(uint64 => EpochData) public epochs;

    mapping(uint64 => mapping(uint64 => uint256)) public userEpochWeight; // minerId => epoch => weight

    // -------------------------------------------------------------------------
    // Dynamic Exit Fee (Rolling 24h Bank-Run Surge)
    // -------------------------------------------------------------------------

    uint256 public exitVolumeWindow;
    uint64 public lastExitTimestamp;

    // -------------------------------------------------------------------------
    // Telemetry View Struct
    // -------------------------------------------------------------------------

    struct GlobalTelemetry {
        uint256 circulatingSupply;
        uint256 totalBurned;
        uint256 effectiveCap;
        uint256 remainingReserve;
        uint256 totalMinerSupply;
        uint64 totalMinerCount;
        uint64 currentEpoch;
        uint64 activeMinersToday;
        uint64 dormantMinersToday;
        uint256 averageStreakBps;
        uint256 currentExitFeeBps;
        uint256 minMinerHold;
        uint256 lastFinalizedEmission;
        uint256 lastFinalizedFeeReward;
        uint256 burnedToday;
        int256 netMinerInflowToday;
        uint256 pendingNextEpochFeePool;
    }

    // -------------------------------------------------------------------------
    // Custom Errors
    // -------------------------------------------------------------------------

    error ZeroAddress();
    error InvalidGenesisWindow();
    error InvalidPowTarget();
    error GenesisNotOpen();
    error GenesisStillOpen();
    error GenesisAlreadyResolved();
    error GenesisNotFinalized();
    error GenesisNotFailed();
    error InvalidGenesisDeposit();
    error AlreadyJoinedGenesis();
    error NotGenesisParticipant();
    error AlreadyClaimedGenesis();
    error AlreadyRefundedGenesis();
    error InvalidVaultHash();
    error ForbiddenMinerAddress();
    error AlreadyMiner();
    error NotMiner();
    error MinerModeLocked();
    error BelowMinMinerHold(uint256 balance, uint256 required);
    error AlreadyPulsedToday();
    error ZeroEligibleBalance();
    error InvalidPoW();
    error InvalidSecret();
    error SecretReused();
    error EpochNotClosed(uint64 epoch);
    error NothingToClaim();
    error RescueTargetNotClean();
    error InvalidRescueTarget();
    error RescueCommitMissing();
    error RescueDelayNotMet();
    error RescueCommitExpired();
    error RescueCommitMismatch();
    error OnlyWeth();
    error EthTransferFailed();

    // -------------------------------------------------------------------------
    // Events
    // -------------------------------------------------------------------------

    event GenesisJoined(
        address indexed participant,
        bytes32 vaultHash,
        uint256 ethDeposited,
        address indexed referrer,
        uint256 totalParticipants,
        uint256 totalEth
    );
    event GenesisTargetReached(uint256 totalEth, uint64 targetHitAt, uint64 genesisEnd);
    event GenesisFinalized(
        uint256 totalParticipants,
        uint256 totalEth,
        uint256 lpPulseUsed,
        uint256 genesisEthPaired,
        address indexed lpPool,
        uint24 lpFee,
        uint256 burnedLpTokenId
    );
    event GenesisFailed(uint256 totalParticipants, uint256 totalEth);
    event GenesisRefunded(address indexed participant, uint256 ethAmount);
    event ReferralBound(address indexed user, address indexed referrer);
    event ReferralRewardPaid(
        address indexed referrer,
        address indexed beneficiary,
        uint256 amount,
        bool indexed isExit,
        uint64 epoch
    );
    event GenesisClaimed(
        address indexed participant,
        uint64 indexed minerId,
        uint256 mintedAmount,
        uint256 preExistingFee
    );
    event SwitchedToMiner(
        address indexed account,
        uint64 indexed minerId,
        uint256 grossAmount,
        uint256 feeAmount,
        uint256 netMinerAmount,
        bytes32 vaultHash
    );
    event SwitchedToTrader(
        address indexed account,
        uint64 indexed minerId,
        uint256 claimedRewards,
        uint256 grossExitBalance,
        uint256 exitFeeBps,
        uint256 feeAmount,
        uint256 netTraderAmount
    );
    event MinerTopUp(
        address indexed from,
        address indexed miner,
        uint256 grossAmount,
        uint256 feeAmount,
        uint256 netAmount
    );
    event Pulsed(
        address indexed miner,
        uint64 indexed minerId,
        uint64 indexed epoch,
        uint256 weight,
        uint16 streak
    );
    event RewardsCompounded(
        address indexed miner,
        uint64 indexed minerId,
        uint256 emissionReward,
        uint256 feeReward
    );
    event EpochFinalized(
        uint64 indexed epoch,
        uint256 emission,
        uint256 feeReward,
        uint64 activeCount,
        uint256 totalWeight,
        uint256 perHumanBonus
    );
    event SwitchFeeCollected(
        address indexed actor,
        bool indexed isExit,
        uint256 totalFee,
        uint256 burned,
        uint256 minerYield,
        address indexed referrer,
        uint256 referrerShare,
        uint256 treasuryPulse,
        uint256 converterPulse,
        uint64 epoch
    );
    event RescueCommitted(address indexed newAddr, bytes32 commitHash, uint64 commitBlock);
    event QuantumRescueExecuted(
        address indexed oldAddr,
        address indexed newAddr,
        uint64 indexed minerId,
        uint256 migratedBalance,
        bytes32 newVaultHash
    );

    // -------------------------------------------------------------------------
    // Constructor
    // -------------------------------------------------------------------------

    /// @param treasury_ Protocol treasury address (permanently TRADER MODE, receives 10% PULSE + converted ETH).
    /// @param weth_ Canonical WETH9 address on Base (0x4200...0006).
    /// @param positionManager_ Uniswap V3 NonfungiblePositionManager address.
    /// @param swapRouter_ Uniswap V3 SwapRouter02 address (wired into immutable ProtocolFeeConverter).
    /// @param genesisStart_ Unix timestamp when the 24h Genesis Pulse opens.
    /// @param powLeadingZeros_ Leading zero bits for permissionless on-chain Keccak-256 PoW (8..24; mainnet 18).
    constructor(
        address treasury_,
        address weth_,
        address positionManager_,
        address swapRouter_,
        uint64 genesisStart_,
        uint8 powLeadingZeros_
    ) ERC20("Pulse256", "PULSE") {
        if (
            treasury_ == address(0) || weth_ == address(0) || positionManager_ == address(0)
                || swapRouter_ == address(0)
        ) revert ZeroAddress();
        if (genesisStart_ < block.timestamp) revert InvalidGenesisWindow();
        if (powLeadingZeros_ < 8 || powLeadingZeros_ > 24) revert InvalidPowTarget();

        treasury = treasury_;
        weth = IWETH9(weth_);
        positionManager = INonfungiblePositionManager(positionManager_);
        genesisStart = genesisStart_;
        genesisMaxEnd = genesisStart_ + GENESIS_MAX_DURATION;
        genesisEnd = genesisStart_ + GENESIS_MAX_DURATION;
        powTarget = type(uint256).max >> powLeadingZeros_;

        feeConverter = new ProtocolFeeConverter(address(this), treasury_, weth_, swapRouter_);
        lpBootstrapper = new GenesisLPBootstrapper(
            address(this), weth_, positionManager_, address(feeConverter), BURN_ADDRESS
        );
        remainingReserve = INITIAL_MINING_RESERVE;
        currentFeeAccrualEpoch = uint64(block.timestamp / 1 days);
    }

    receive() external payable {
        if (msg.sender != address(weth)) revert OnlyWeth();
    }

    // -------------------------------------------------------------------------
    // Core View Helpers
    // -------------------------------------------------------------------------

    function currentEpoch() public view returns (uint64) {
        return uint64(block.timestamp / 1 days);
    }

    function minMinerHold() public view returns (uint256) {
        uint256 dynamicFloor = totalSupply() / MIN_MINER_HOLD_SUPPLY_DIVISOR;
        return dynamicFloor > MIN_MINER_HOLD_FLOOR ? dynamicFloor : MIN_MINER_HOLD_FLOOR;
    }

    function effectiveCap() public view returns (uint256) {
        return MAX_SUPPLY - totalBurned;
    }

    function currentRolling24hExits() public view returns (uint256) {
        if (exitVolumeWindow == 0) return 0;
        uint256 elapsed = block.timestamp - lastExitTimestamp;
        if (elapsed >= 1 days) return 0;
        return (exitVolumeWindow * (1 days - elapsed)) / 1 days;
    }

    /// @notice Calculates the exact dynamic exit fee in bps for a given exit amount (800..2000 bps).
    function previewExitFeeBps(uint256 exitAmount) public view returns (uint256) {
        uint256 minerSupply = totalMinerSupply;
        if (minerSupply == 0) return EXIT_FEE_BASE_BPS;
        uint256 rolling = currentRolling24hExits() + exitAmount;
        uint256 ratioBps = (rolling * BPS_DENOMINATOR) / minerSupply;
        if (ratioBps <= EXIT_SURGE_THRESHOLD_BPS) return EXIT_FEE_BASE_BPS;
        uint256 feeBps = EXIT_FEE_BASE_BPS + (ratioBps - EXIT_SURGE_THRESHOLD_BPS);
        return feeBps > EXIT_FEE_MAX_BPS ? EXIT_FEE_MAX_BPS : feeBps;
    }

    function currentExitFeeBps() external view returns (uint256) {
        return previewExitFeeBps(0);
    }

    function referrerOf(address user) external view returns (address) {
        return _referrals[user].referrer;
    }

    function entryFeeBpsFor(address beneficiary) public view returns (uint256) {
        return _referrals[beneficiary].referrer != address(0) ? REFERRED_ENTRY_FEE_BPS : ENTRY_FEE_BPS;
    }

    function genesisFillBps() external view returns (uint256) {
        return (totalGenesisEth * BPS_DENOMINATOR) / GENESIS_TARGET_ETH;
    }

    function previewGenesisAllocation(address user) public view returns (uint256) {
        uint256 dep = uint256(genesisEntries[user].ethDeposited);
        if (dep == 0 || totalGenesisEth == 0) return 0;
        return Math.mulDiv(GENESIS_MINER_POOL, dep, totalGenesisEth);
    }

    function getReferralStats(address user)
        external
        view
        returns (
            address referrer,
            uint16 genesisInvites,
            uint32 totalInvites,
            uint256 earnedPulse,
            uint256 savedFeePulse
        )
    {
        ReferralData storage rd = _referrals[user];
        return (rd.referrer, rd.genesisInvites, rd.totalInvites, rd.earnedPulse, rd.savedFeePulse);
    }

    /// @notice Computes the claimable emission and fee-yield rewards for a minerId across a finalized closed epoch.
    function previewEpochReward(uint64 mId, uint64 epoch)
        public
        view
        returns (uint256 emissionReward, uint256 feeReward)
    {
        uint256 weight = userEpochWeight[mId][epoch];
        if (weight == 0) return (0, 0);
        uint64 nowEpoch = currentEpoch();
        if (epoch >= nowEpoch) return (0, 0);

        EpochData storage ed = epochs[epoch];
        uint256 totalWeight = ed.totalWeight;
        if (totalWeight == 0) return (0, 0);

        if (ed.finalized) {
            emissionReward = ed.perHumanBonus
                + Math.mulDiv(ed.hashPowerEmission, weight, totalWeight);
            feeReward = Math.mulDiv(ed.feeReward, weight, totalWeight);
        } else if (epoch == lastActiveEpoch) {
            (, uint256 perHuman, uint256 hashPool) = _computeEpochSplit(ed.activeCount);
            emissionReward = perHuman + Math.mulDiv(hashPool, weight, totalWeight);
            feeReward = Math.mulDiv(carryoverFeePool, weight, totalWeight);
        }
    }

    function computeVaultHash(bytes32 secretS) external pure returns (bytes32) {
        return keccak256(abi.encodePacked(secretS));
    }

    function computeRescueCommit(address oldAddr, address newAddr, bytes32 secretS)
        external
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(oldAddr, newAddr, secretS));
    }

    function computePoWHash(address miner, uint64 epoch, uint256 nonce) public view returns (bytes32) {
        return keccak256(abi.encodePacked(block.chainid, address(this), miner, epoch, nonce));
    }

    function getGlobalTelemetry() external view returns (GlobalTelemetry memory t) {
        uint64 nowEpoch = currentEpoch();
        EpochData storage today = epochs[nowEpoch];
        uint64 activeToday = today.activeCount;
        uint64 dormantToday = totalMinerCount > activeToday ? totalMinerCount - activeToday : 0;
        uint256 avgStreakBps = 0;
        if (activeToday > 0) {
            avgStreakBps =
                BPS_DENOMINATOR + ((uint256(today.streakSum) - activeToday) * STREAK_STEP_BPS) / activeToday;
        }

        uint256 pendingNextFees = currentEpochFeeAccrual;
        bool prevConsumesCarryover = lastActiveEpoch != 0 && lastActiveEpoch < nowEpoch
            && !epochs[lastActiveEpoch].finalized && epochs[lastActiveEpoch].activeCount > 0
            && epochs[lastActiveEpoch].totalWeight > 0;
        if (!prevConsumesCarryover) {
            pendingNextFees += carryoverFeePool;
        }

        uint64 refEpoch = lastFinalizedEpoch;
        t = GlobalTelemetry({
            circulatingSupply: totalSupply(),
            totalBurned: totalBurned,
            effectiveCap: effectiveCap(),
            remainingReserve: remainingReserve,
            totalMinerSupply: totalMinerSupply,
            totalMinerCount: totalMinerCount,
            currentEpoch: nowEpoch,
            activeMinersToday: activeToday,
            dormantMinersToday: dormantToday,
            averageStreakBps: avgStreakBps,
            currentExitFeeBps: previewExitFeeBps(0),
            minMinerHold: minMinerHold(),
            lastFinalizedEmission: refEpoch != 0
                ? epochs[refEpoch].emission
                : (remainingReserve * DAILY_EMISSION_NUM) / DAILY_EMISSION_DEN,
            lastFinalizedFeeReward: refEpoch != 0 ? epochs[refEpoch].feeReward : 0,
            burnedToday: today.burned,
            netMinerInflowToday: today.netMinerInflow,
            pendingNextEpochFeePool: pendingNextFees
        });
    }

    // -------------------------------------------------------------------------
    // Genesis Pulse (Epoch 0 — Target-Triggered 24h Overflow, 7d Max Expiry)
    // -------------------------------------------------------------------------

    /// @notice Join Genesis Pulse with a single 0.01..0.10 ETH deposit, committed vaultHash, and optional 1-tier referrer.
    function joinGenesis(bytes32 vaultHash, address referrer) external payable nonReentrant {
        if (block.timestamp < genesisStart || block.timestamp >= genesisEnd) {
            revert GenesisNotOpen();
        }
        if (msg.value < MIN_GENESIS_DEPOSIT || msg.value > MAX_GENESIS_DEPOSIT) {
            revert InvalidGenesisDeposit();
        }
        if (vaultHash == bytes32(0)) revert InvalidVaultHash();
        if (_isForbiddenMiner(msg.sender)) revert ForbiddenMinerAddress();

        GenesisEntry storage entry = genesisEntries[msg.sender];
        if (entry.ethDeposited > 0) revert AlreadyJoinedGenesis();

        entry.vaultHash = vaultHash;
        entry.ethDeposited = uint96(msg.value);
        totalGenesisParticipants += 1;
        totalGenesisEth += msg.value;

        address boundRef = _bindReferrerIfEligible(msg.sender, referrer);
        if (boundRef != address(0)) {
            _referrals[boundRef].genesisInvites += 1;
        }

        if (genesisTargetHitAt == 0 && totalGenesisEth >= GENESIS_TARGET_ETH) {
            genesisTargetHitAt = uint64(block.timestamp);
            uint64 minEnd = genesisStart + GENESIS_MIN_DURATION;
            genesisEnd = block.timestamp < minEnd
                ? minEnd
                : uint64(block.timestamp) + GENESIS_OVERFLOW_EXTENSION;
            emit GenesisTargetReached(totalGenesisEth, genesisTargetHitAt, genesisEnd);
        }

        emit GenesisJoined(
            msg.sender, vaultHash, msg.value, boundRef, totalGenesisParticipants, totalGenesisEth
        );
    }

    /// @notice Finalizes Genesis after genesisEnd: pairs 100% of raised ETH with 100,000 LP PULSE into
    ///         a permanently burned Uniswap V3 LP NFT (sent to 0xdead), or marks failure if < 2 ETH raised.
    function finalizeGenesisLP() external nonReentrant {
        if (block.timestamp < genesisEnd) revert GenesisStillOpen();
        if (genesisFinalized || genesisFailed) revert GenesisAlreadyResolved();

        uint256 genesisEth = totalGenesisEth;
        if (genesisEth < GENESIS_TARGET_ETH) {
            genesisFailed = true;
            emit GenesisFailed(totalGenesisParticipants, genesisEth);
            return;
        }

        // Effects before external calls
        genesisFinalized = true;
        genesisUnclaimedAllocated = GENESIS_MINER_POOL;
        genesisUnclaimedCount = totalGenesisParticipants;
        miningStartEpoch = currentEpoch();
        currentFeeAccrualEpoch = miningStartEpoch;

        // Wrap 100% of Genesis ETH into WETH and mint matched 100,000 LP PULSE directly to lpBootstrapper
        weth.deposit{value: genesisEth}();
        if (!weth.transfer(address(lpBootstrapper), genesisEth)) revert EthTransferFailed();
        super._update(address(0), address(lpBootstrapper), GENESIS_LP_POOL);

        (address poolAddr, uint24 chosenFee, uint256 tokenId, uint256 pulseUsed, uint256 wethUsed) =
            lpBootstrapper.createAndBurnGenesisLP(GENESIS_LP_POOL, genesisEth);

        lpPool = poolAddr;
        lpFee = chosenFee;
        burnedLpTokenId = tokenId;

        // Wire ProtocolFeeConverter once with the canonical pool
        feeConverter.setPool(poolAddr, chosenFee);

        // Return any unused LP PULSE (tick rounding returned by lpBootstrapper) back into remainingReserve
        uint256 leftoverPulse = balanceOf(address(this));
        if (leftoverPulse > 0) {
            super._update(address(this), address(0), leftoverPulse);
            remainingReserve += leftoverPulse;
        }

        emit GenesisFinalized(
            totalGenesisParticipants, genesisEth, pulseUsed, wethUsed, poolAddr, chosenFee, tokenId
        );
    }

    /// @notice Claims 100% ETH refund if Genesis expired below the 2 ETH target (instant at Day 7),
    ///         or if LP finalization remains unresolvable past the 7-day non-custodial escape deadline.
    function refundGenesis() external nonReentrant {
        if (!genesisFailed) {
            bool missedTargetAtExpiry =
                block.timestamp >= genesisEnd && totalGenesisEth < GENESIS_TARGET_ETH;
            bool unfinalizedEscape =
                !genesisFinalized && block.timestamp >= genesisEnd + GENESIS_REFUND_ESCAPE_DELAY;
            if (!missedTargetAtExpiry && !unfinalizedEscape) {
                revert GenesisNotFailed();
            }
            genesisFailed = true;
            emit GenesisFailed(totalGenesisParticipants, totalGenesisEth);
        }
        GenesisEntry storage entry = genesisEntries[msg.sender];
        uint256 refundAmount = uint256(entry.ethDeposited);
        if (refundAmount == 0) revert NotGenesisParticipant();
        if (entry.refunded) revert AlreadyRefundedGenesis();

        entry.refunded = true;
        (bool ok,) = msg.sender.call{value: refundAmount}("");
        if (!ok) revert EthTransferFailed();

        emit GenesisRefunded(msg.sender, refundAmount);
    }

    /// @notice Claims pro-rata Genesis allocation directly into Miner Mode at 0% fee using committed vaultHash,
    ///         applying any earned Genesis referral starting Streak boost (+2d/invite, max +10d -> 1.50x).
    ///         Any pre-existing Trader PULSE pays the unified entry fee (4.5% if referred, 5% otherwise).
    function claimGenesis() external nonReentrant {
        if (!genesisFinalized) revert GenesisNotFinalized();
        GenesisEntry storage entry = genesisEntries[msg.sender];
        uint256 deposited = uint256(entry.ethDeposited);
        if (deposited == 0) revert NotGenesisParticipant();
        if (entry.claimed) revert AlreadyClaimedGenesis();

        uint64 nowEpoch = currentEpoch();
        _finalizePendingEpochIfNeeded(nowEpoch);
        _rollFeePool(nowEpoch);

        uint256 allocation = Math.mulDiv(GENESIS_MINER_POOL, deposited, totalGenesisEth);
        entry.claimed = true;
        genesisUnclaimedAllocated -= allocation;
        genesisUnclaimedCount -= 1;

        // Roll tiny pro-rata integer-division dust (<= N wei) into remainingReserve once all Genesis claims complete
        if (genesisUnclaimedCount == 0 && genesisUnclaimedAllocated > 0) {
            remainingReserve += genesisUnclaimedAllocated;
            genesisUnclaimedAllocated = 0;
        }

        uint16 bonusStreak = _genesisBonusStreak(msg.sender);
        uint256 preFee = 0;
        uint64 mId;

        if (isMiner[msg.sender]) {
            mId = minerIdOf[msg.sender];
            MinerData storage m = miners[mId];
            if (m.lastPulseEpoch == 0 && m.streak == 0 && bonusStreak > 0) {
                m.streak = bonusStreak;
            }
            super._update(address(0), msg.sender, allocation);
            totalMinerSupply += allocation;
            _recordPendingBalanceDelta(mId, nowEpoch, allocation);
            epochs[nowEpoch].netMinerInflow += int256(allocation);
        } else {
            uint256 preBalance = balanceOf(msg.sender);
            uint256 netPre = preBalance;
            if (preBalance > 0) {
                (preFee, netPre) = _computeEntryFee(msg.sender, preBalance);
                _collectSwitchFee(msg.sender, msg.sender, preFee, false, nowEpoch);
            }

            mId = ++nextMinerId;
            isMiner[msg.sender] = true;
            minerIdOf[msg.sender] = mId;
            miners[mId] = MinerData({
                owner: msg.sender,
                vaultHash: entry.vaultHash,
                lastPulseEpoch: 0,
                streak: bonusStreak,
                pendingBalanceEpoch: 0,
                pendingBalanceDelta: 0
            });
            totalMinerCount += 1;

            super._update(address(0), msg.sender, allocation);
            uint256 totalAdded = netPre + allocation;
            totalMinerSupply += totalAdded;
            epochs[nowEpoch].netMinerInflow += int256(totalAdded);
        }

        emit GenesisClaimed(msg.sender, mId, allocation, preFee);
    }

    // -------------------------------------------------------------------------
    // Mode Switching (1-Click Trader <-> Miner + Auto-Compound)
    // -------------------------------------------------------------------------

    /// @notice 1-click transition from Trader Mode to Miner Mode (5% base / 4.5% referred entry fee,
    ///         commits Keccak-256 vaultHash and binds optional 1-tier referrer on first entry).
    function switchToMiner(bytes32 vaultHash, address referrer) external nonReentrant {
        if (!genesisFinalized) revert GenesisNotFinalized();
        if (isMiner[msg.sender]) revert AlreadyMiner();
        if (_isForbiddenMiner(msg.sender)) revert ForbiddenMinerAddress();
        if (vaultHash == bytes32(0)) revert InvalidVaultHash();

        uint256 bal = balanceOf(msg.sender);
        uint256 required = minMinerHold();
        if (bal < required) revert BelowMinMinerHold(bal, required);

        uint64 nowEpoch = currentEpoch();
        _finalizePendingEpochIfNeeded(nowEpoch);
        _rollFeePool(nowEpoch);

        _bindReferrerIfEligible(msg.sender, referrer);
        (uint256 fee, uint256 net) = _computeEntryFee(msg.sender, bal);
        _collectSwitchFee(msg.sender, msg.sender, fee, false, nowEpoch);

        uint64 mId = ++nextMinerId;
        isMiner[msg.sender] = true;
        minerIdOf[msg.sender] = mId;
        miners[mId] = MinerData({
            owner: msg.sender,
            vaultHash: vaultHash,
            lastPulseEpoch: 0,
            streak: 0,
            pendingBalanceEpoch: 0,
            pendingBalanceDelta: 0
        });
        totalMinerCount += 1;
        totalMinerSupply += net;
        epochs[nowEpoch].netMinerInflow += int256(net);

        emit SwitchedToMiner(msg.sender, mId, bal, fee, net, vaultHash);
    }

    /// @notice Folds earned emissions & fee yield from closed epochs directly into Miner Hash-Power at 0% fee.
    ///         Compounded PULSE counts toward Hash-Power starting on the next UTC day's Pulse.
    function compoundRewards(uint64[] calldata claimEpochs)
        external
        nonReentrant
        returns (uint256 emissionTotal, uint256 feeTotal)
    {
        if (!genesisFinalized) revert GenesisNotFinalized();
        if (!isMiner[msg.sender]) revert NotMiner();

        uint64 nowEpoch = currentEpoch();
        _finalizePendingEpochIfNeeded(nowEpoch);
        _rollFeePool(nowEpoch);

        uint64 mId = minerIdOf[msg.sender];
        (emissionTotal, feeTotal) = _claimClosedEpochs(mId, nowEpoch, claimEpochs);
        uint256 combined = emissionTotal + feeTotal;
        if (combined == 0) revert NothingToClaim();

        if (emissionTotal > 0) {
            super._update(address(0), msg.sender, emissionTotal);
        }
        if (feeTotal > 0) {
            super._update(address(this), msg.sender, feeTotal);
        }

        totalMinerSupply += combined;
        _recordPendingBalanceDelta(mId, nowEpoch, combined);
        epochs[nowEpoch].netMinerInflow += int256(combined);

        emit RewardsCompounded(msg.sender, mId, emissionTotal, feeTotal);
    }

    /// @notice Exits 100% of Miner balance back to Trader Mode by revealing Secret S.
    ///         Auto-claims all passed closed epochs BEFORE deducting the 8%-20% dynamic exit fee,
    ///         and cancels any weight registered in the still-open currentEpoch.
    function switchToTrader(bytes32 secretS, uint64[] calldata unclaimedEpochs) external nonReentrant {
        if (!isMiner[msg.sender]) revert NotMiner();

        uint64 mId = minerIdOf[msg.sender];
        if (keccak256(abi.encodePacked(secretS)) != miners[mId].vaultHash) {
            revert InvalidSecret();
        }

        uint64 nowEpoch = currentEpoch();
        _finalizePendingEpochIfNeeded(nowEpoch);
        _rollFeePool(nowEpoch);

        // 1. Auto-claim closed past epochs BEFORE computing exit fee
        (uint256 emissionClaimed, uint256 feeClaimed) = _claimClosedEpochs(mId, nowEpoch, unclaimedEpochs);
        uint256 totalClaimed = emissionClaimed + feeClaimed;
        if (emissionClaimed > 0) {
            super._update(address(0), msg.sender, emissionClaimed);
        }
        if (feeClaimed > 0) {
            super._update(address(this), msg.sender, feeClaimed);
        }
        if (totalClaimed > 0) {
            totalMinerSupply += totalClaimed;
        }

        // 2. Cancel any weight registered in the still-open currentEpoch (anti pulse-and-dump)
        uint256 openWeight = userEpochWeight[mId][nowEpoch];
        if (openWeight > 0) {
            delete userEpochWeight[mId][nowEpoch];
            EpochData storage today = epochs[nowEpoch];
            today.totalWeight -= openWeight;
            today.activeCount -= 1;
            today.streakSum -= miners[mId].streak;
        }

        // 3. Compute dynamic exit fee on 100% of Miner balance (including claimed rewards)
        uint256 exitBal = balanceOf(msg.sender);
        uint256 exitFeeBps = previewExitFeeBps(exitBal);
        uint256 fee = Math.ceilDiv(exitBal * exitFeeBps, BPS_DENOMINATOR);
        uint256 net = exitBal - fee;

        // Update rolling 24h exit surge tracker
        exitVolumeWindow = currentRolling24hExits() + exitBal;
        lastExitTimestamp = uint64(block.timestamp);

        // 4. Transition back to Trader Mode & clear minerId link (prevents post-exit tax-free claiming)
        isMiner[msg.sender] = false;
        minerIdOf[msg.sender] = 0;
        miners[mId].owner = address(0);
        miners[mId].vaultHash = bytes32(0);
        miners[mId].pendingBalanceDelta = 0;
        totalMinerCount -= 1;
        totalMinerSupply -= exitBal;
        epochs[nowEpoch].netMinerInflow -= int256(exitBal - totalClaimed);

        // 5. Collect & split exit fee (40% burn / 40% next-epoch Active Miners / 10% Referrer or Protocol / 10% Protocol)
        _collectSwitchFee(msg.sender, msg.sender, fee, true, nowEpoch);

        emit SwitchedToTrader(msg.sender, mId, totalClaimed, exitBal, exitFeeBps, fee, net);
    }

    // -------------------------------------------------------------------------
    // Daily 2-Second Human Pulse (Pure On-Chain Keccak-256 PoW · Zero Server)
    // -------------------------------------------------------------------------

    /// @notice Permissionless daily Human Pulse verified purely via on-chain Keccak-256 PoW.
    function pulse(uint256 nonce) external nonReentrant {
        if (!genesisFinalized) revert GenesisNotFinalized();
        if (!isMiner[msg.sender]) revert NotMiner();

        uint64 nowEpoch = currentEpoch();
        bytes32 h = computePoWHash(msg.sender, nowEpoch, nonce);
        if (uint256(h) > powTarget) revert InvalidPoW();

        _executePulse(msg.sender, nowEpoch);
    }

    /// @notice Permissionless epoch finalizer so indexers/keepers can seal a closed UTC day immediately.
    function finalizeEpoch() external nonReentrant {
        uint64 nowEpoch = currentEpoch();
        _finalizePendingEpochIfNeeded(nowEpoch);
        _rollFeePool(nowEpoch);
    }

    // -------------------------------------------------------------------------
    // 2-Step Commit-Reveal Quantum Rescue (Anti-Front-Run + O(1) minerId Migration)
    // -------------------------------------------------------------------------

    /// @notice Step 1: From any non-Miner Trader wallet, commit keccak256(abi.encode(oldAddr, msg.sender, secretS)).
    ///         Allowing non-zero Trader balances defeats 1-wei dusting DoS; any pre-existing Trader PULSE pays the
    ///         standard 5% entry fee on executeRescue().
    function commitRescue(bytes32 commitHash) external nonReentrant {
        if (commitHash == bytes32(0)) revert RescueCommitMismatch();
        if (_isForbiddenMiner(msg.sender) || isMiner[msg.sender]) {
            revert RescueTargetNotClean();
        }

        rescueCommits[msg.sender] = RescueCommit({
            commitHash: commitHash,
            commitBlock: uint64(block.number)
        });

        emit RescueCommitted(msg.sender, commitHash, uint64(block.number));
    }

    /// @notice Step 2 (>= 2 blocks later): Reveal secretS & bind fresh newVaultHash to migrate 100% of
    ///         balance, unclaimed past-epoch rewards, and Streak in O(1) gas — strictly preserving Miner Mode.
    ///         Any pre-existing Trader balance on msg.sender (including attacker 1-wei dust) pays the standard
    ///         5% entry fee and is deferred to next UTC day's eligible Hash-Power (zero DoS, zero fee bypass).
    function executeRescue(address oldAddr, bytes32 secretS, bytes32 newVaultHash) external nonReentrant {
        if (oldAddr == address(0) || oldAddr == msg.sender) revert InvalidRescueTarget();
        if (!isMiner[oldAddr]) revert NotMiner();
        if (_isForbiddenMiner(msg.sender) || isMiner[msg.sender]) {
            revert RescueTargetNotClean();
        }
        if (newVaultHash == bytes32(0)) revert InvalidVaultHash();

        bytes32 oldHash = keccak256(abi.encodePacked(secretS));
        if (newVaultHash == oldHash) revert SecretReused();

        RescueCommit memory c = rescueCommits[msg.sender];
        if (c.commitHash == bytes32(0)) revert RescueCommitMissing();
        if (block.number < uint256(c.commitBlock) + RESCUE_MIN_DELAY_BLOCKS) {
            revert RescueDelayNotMet();
        }
        if (block.number > uint256(c.commitBlock) + RESCUE_EXPIRY_BLOCKS) {
            revert RescueCommitExpired();
        }
        if (keccak256(abi.encode(oldAddr, msg.sender, secretS)) != c.commitHash) {
            revert RescueCommitMismatch();
        }

        uint64 mId = minerIdOf[oldAddr];
        if (miners[mId].vaultHash != oldHash) revert InvalidSecret();

        delete rescueCommits[msg.sender];

        // Preserve referral continuity & break any A->B->A rescue cycle BEFORE charging preBalance fee
        if (_referrals[msg.sender].referrer == address(0)) {
            address inheritedRef = _referrals[oldAddr].referrer;
            if (inheritedRef != address(0) && inheritedRef != msg.sender) {
                _referrals[msg.sender].referrer = inheritedRef;
            }
        }
        _referrals[msg.sender].rescuedTo = address(0);
        _referrals[oldAddr].rescuedTo = msg.sender;

        uint256 preBalance = balanceOf(msg.sender);
        if (preBalance > 0) {
            uint64 nowEpoch = currentEpoch();
            _finalizePendingEpochIfNeeded(nowEpoch);
            _rollFeePool(nowEpoch);

            (uint256 preFee, uint256 netPre) = _computeEntryFee(msg.sender, preBalance);
            _collectSwitchFee(msg.sender, msg.sender, preFee, false, nowEpoch);
            if (netPre > 0) {
                totalMinerSupply += netPre;
                _recordPendingBalanceDelta(mId, nowEpoch, netPre);
                epochs[nowEpoch].netMinerInflow += int256(netPre);
            }
        }

        uint256 bal = balanceOf(oldAddr);
        isMiner[oldAddr] = false;
        minerIdOf[oldAddr] = 0;

        isMiner[msg.sender] = true;
        minerIdOf[msg.sender] = mId;
        miners[mId].owner = msg.sender;
        miners[mId].vaultHash = newVaultHash;

        // Direct internal balance migration (0% fee, totalMinerSupply unchanged, strictly preserves Miner Mode)
        if (bal > 0) {
            super._update(oldAddr, msg.sender, bal);
        }

        emit QuantumRescueExecuted(oldAddr, msg.sender, mId, bal, newVaultHash);
    }

    // -------------------------------------------------------------------------
    // ERC-20 Transfer Hook (0% Tax Trader-to-Trader, Locked Miner Out, 5% Miner In)
    // -------------------------------------------------------------------------

    function _update(address from, address to, uint256 value) internal override {
        // Miner outgoing transfers are strictly locked (covers both transfer() and transferFrom())
        if (from != address(0) && isMiner[from]) {
            revert MinerModeLocked();
        }

        // Incoming external transfer from Trader into an active Miner auto-applies entry fee (4.5% referred / 5% base)
        if (from != address(0) && to != address(0) && isMiner[to] && value > 0) {
            uint64 nowEpoch = currentEpoch();
            _finalizePendingEpochIfNeeded(nowEpoch);
            _rollFeePool(nowEpoch);

            (uint256 fee, uint256 net) = _computeEntryFee(to, value);
            _collectSwitchFee(from, to, fee, false, nowEpoch);
            if (net > 0) {
                super._update(from, to, net);
                totalMinerSupply += net;
                _recordPendingBalanceDelta(minerIdOf[to], nowEpoch, net);
                epochs[nowEpoch].netMinerInflow += int256(net);
            }

            emit MinerTopUp(from, to, value, fee, net);
            return;
        }

        // Standard 0%-tax ERC-20 transfer for Trader-to-Trader (DEX / CEX / wallets)
        super._update(from, to, value);
    }

    // -------------------------------------------------------------------------
    // Internal Accounting Helpers
    // -------------------------------------------------------------------------

    function _isForbiddenMiner(address account) internal view returns (bool) {
        return account == treasury || account == address(feeConverter)
            || account == address(lpBootstrapper) || account == address(this)
            || account == BURN_ADDRESS;
    }

    function _recordPendingBalanceDelta(uint64 mId, uint64 nowEpoch, uint256 addedAmount) internal {
        if (addedAmount == 0) return;
        MinerData storage m = miners[mId];
        if (m.pendingBalanceEpoch != nowEpoch) {
            m.pendingBalanceEpoch = nowEpoch;
            m.pendingBalanceDelta = addedAmount;
        } else {
            m.pendingBalanceDelta += addedAmount;
        }
    }

    function _executePulse(address minerAddr, uint64 nowEpoch) internal {
        _finalizePendingEpochIfNeeded(nowEpoch);
        _rollFeePool(nowEpoch);

        uint64 mId = minerIdOf[minerAddr];
        MinerData storage m = miners[mId];
        if (userEpochWeight[mId][nowEpoch] != 0) revert AlreadyPulsedToday();

        uint256 eligibleBal = balanceOf(minerAddr);
        if (m.pendingBalanceEpoch == nowEpoch) {
            uint256 pending = m.pendingBalanceDelta;
            eligibleBal = eligibleBal > pending ? eligibleBal - pending : 0;
        }
        if (eligibleBal == 0) revert ZeroEligibleBalance();

        uint16 newStreak;
        if (m.lastPulseEpoch == 0 && m.streak > 0) {
            // First pulse for a Genesis referrer applies earned starting Streak boost (up to Day 11 = 1.50x)
            uint16 boosted = m.streak + 1;
            newStreak = boosted < MAX_STREAK_DAYS ? boosted : MAX_STREAK_DAYS;
        } else if (m.lastPulseEpoch > 0 && nowEpoch == m.lastPulseEpoch + 1) {
            newStreak = m.streak < MAX_STREAK_DAYS ? m.streak + 1 : MAX_STREAK_DAYS;
        } else {
            newStreak = 1;
        }
        m.streak = newStreak;
        m.lastPulseEpoch = nowEpoch;

        uint256 streakBps = BPS_DENOMINATOR + uint256(newStreak - 1) * STREAK_STEP_BPS;
        uint256 weight = (eligibleBal * streakBps) / BPS_DENOMINATOR;
        if (weight == 0) revert ZeroEligibleBalance();

        userEpochWeight[mId][nowEpoch] = weight;
        EpochData storage today = epochs[nowEpoch];
        today.totalWeight += weight;
        today.activeCount += 1;
        today.streakSum += newStreak;
        lastActiveEpoch = nowEpoch;

        emit Pulsed(minerAddr, mId, nowEpoch, weight, newStreak);
    }

    /// @dev Finalizes the single previously-active epoch strictly BEFORE rolling fees for nowEpoch.
    ///      Zero loops (O(1) gas regardless of multi-year dormancy) and exact Zero-Active Guard.
    function _finalizePendingEpochIfNeeded(uint64 nowEpoch) internal {
        uint64 pending = lastActiveEpoch;
        if (pending == 0 || pending >= nowEpoch) return;

        EpochData storage ed = epochs[pending];
        if (ed.finalized) return;
        ed.finalized = true;

        uint64 active = ed.activeCount;
        uint256 totalWeight = ed.totalWeight;

        if (active == 0 || totalWeight == 0) {
            // Zero-Active Guard: 0 PULSE emitted, remainingReserve untouched, carryoverFeePool preserved
            emit EpochFinalized(pending, 0, 0, 0, 0, 0);
            return;
        }

        (uint256 emitAmt, uint256 perHuman, uint256 hashPool) = _computeEpochSplit(active);
        remainingReserve -= emitAmt;
        ed.emission = emitAmt;
        ed.perHumanBonus = perHuman;
        ed.hashPowerEmission = hashPool;
        lastFinalizedEpoch = pending;

        uint256 feePool = carryoverFeePool;
        carryoverFeePool = 0;
        ed.feeReward = feePool;

        emit EpochFinalized(pending, emitAmt, feePool, active, totalWeight, perHuman);
    }

    function _computeEpochSplit(uint64 active)
        internal
        view
        returns (uint256 emitAmt, uint256 perHuman, uint256 hashPool)
    {
        emitAmt = (remainingReserve * DAILY_EMISSION_NUM) / DAILY_EMISSION_DEN;
        uint256 perHumanCap = (minMinerHold() * HUMAN_BONUS_MIN_HOLD_CAP_BPS) / BPS_DENOMINATOR;
        uint256 maxBonusPool = (emitAmt * HUMAN_BONUS_POOL_BPS) / BPS_DENOMINATOR;
        uint256 capTotal = perHumanCap * active;
        uint256 bonusTotal = maxBonusPool < capTotal ? maxBonusPool : capTotal;
        perHuman = bonusTotal / active;
        hashPool = emitAmt - (perHuman * active);
    }

    /// @dev Moves fees collected during strictly earlier epochs into carryoverFeePool for the next active epoch.
    function _rollFeePool(uint64 nowEpoch) internal {
        if (nowEpoch > currentFeeAccrualEpoch) {
            uint256 accrued = currentEpochFeeAccrual;
            if (accrued > 0) {
                carryoverFeePool += accrued;
                currentEpochFeeAccrual = 0;
            }
            currentFeeAccrualEpoch = nowEpoch;
        }
    }

    function _genesisBonusStreak(address user) internal view returns (uint16) {
        uint256 raw = uint256(_referrals[user].genesisInvites) * GENESIS_STREAK_BONUS_PER_INVITE;
        return raw > GENESIS_MAX_BONUS_STREAK ? GENESIS_MAX_BONUS_STREAK : uint16(raw);
    }

    function _resolveActiveReferrer(address ref, address beneficiary) internal view returns (address) {
        address curr = ref;
        for (uint256 i = 0; i < MAX_REFERRER_HOPS; ++i) {
            if (curr == address(0)) return address(0);
            address next = _referrals[curr].rescuedTo;
            if (next == address(0)) break;
            curr = next;
        }
        if (curr == address(0) || curr == beneficiary || _isForbiddenMiner(curr)) {
            return address(0);
        }
        return curr;
    }

    function _bindReferrerIfEligible(address user, address referrer) internal returns (address) {
        address existing = _referrals[user].referrer;
        if (existing != address(0)) return existing;
        if (referrer == address(0) || referrer == user || _isForbiddenMiner(referrer)) {
            return address(0);
        }
        address active = _resolveActiveReferrer(referrer, user);
        if (active == address(0)) return address(0);

        _referrals[user].referrer = active;
        _referrals[active].totalInvites += 1;
        emit ReferralBound(user, active);
        return active;
    }

    function _computeEntryFee(address beneficiary, uint256 grossAmount)
        internal
        returns (uint256 fee, uint256 net)
    {
        uint256 feeBps = entryFeeBpsFor(beneficiary);
        fee = Math.ceilDiv(grossAmount * feeBps, BPS_DENOMINATOR);
        net = grossAmount - fee;
        if (feeBps < ENTRY_FEE_BPS) {
            uint256 standardFee = Math.ceilDiv(grossAmount * ENTRY_FEE_BPS, BPS_DENOMINATOR);
            if (standardFee > fee) {
                _referrals[beneficiary].savedFeePulse += (standardFee - fee);
            }
        }
    }

    /// @dev Splits any switch fee 40% burn / 40% next-epoch Active Miners / (10% Referrer + 5% Treasury + 5% Converter
    ///      when beneficiary has an active referrer, or 10% Treasury + 10% Converter when unreferred).
    function _collectSwitchFee(
        address tokenSource,
        address beneficiary,
        uint256 feeAmount,
        bool isExit,
        uint64 nowEpoch
    ) internal {
        if (feeAmount == 0) return;

        uint256 burnShare = (feeAmount * FEE_BURN_BPS) / BPS_DENOMINATOR;
        uint256 minerShare = (feeAmount * FEE_MINER_YIELD_BPS) / BPS_DENOMINATOR;

        address activeRef = _resolveActiveReferrer(_referrals[beneficiary].referrer, beneficiary);
        uint256 referrerShare = 0;
        uint256 treasuryShare;
        if (activeRef != address(0)) {
            referrerShare = (feeAmount * FEE_REFERRER_BPS) / BPS_DENOMINATOR;
            treasuryShare = (feeAmount * FEE_REFERRED_TREASURY_BPS) / BPS_DENOMINATOR;
        } else {
            treasuryShare = (feeAmount * FEE_TREASURY_PULSE_BPS) / BPS_DENOMINATOR;
        }
        uint256 converterShare = feeAmount - burnShare - minerShare - referrerShare - treasuryShare;

        if (burnShare > 0) {
            super._update(tokenSource, address(0), burnShare);
            totalBurned += burnShare;
            epochs[nowEpoch].burned += burnShare;
        }
        if (minerShare > 0) {
            super._update(tokenSource, address(this), minerShare);
            currentEpochFeeAccrual += minerShare;
        }
        if (referrerShare > 0) {
            super._update(tokenSource, activeRef, referrerShare);
            _referrals[activeRef].earnedPulse += referrerShare;
            if (isMiner[activeRef]) {
                totalMinerSupply += referrerShare;
                _recordPendingBalanceDelta(minerIdOf[activeRef], nowEpoch, referrerShare);
                epochs[nowEpoch].netMinerInflow += int256(referrerShare);
            }
            emit ReferralRewardPaid(activeRef, beneficiary, referrerShare, isExit, nowEpoch);
        }
        if (treasuryShare > 0) {
            super._update(tokenSource, treasury, treasuryShare);
        }
        if (converterShare > 0) {
            super._update(tokenSource, address(feeConverter), converterShare);
        }

        emit SwitchFeeCollected(
            beneficiary,
            isExit,
            feeAmount,
            burnShare,
            minerShare,
            activeRef,
            referrerShare,
            treasuryShare,
            converterShare,
            nowEpoch
        );
    }

    function _claimClosedEpochs(uint64 mId, uint64 nowEpoch, uint64[] calldata claimEpochs)
        internal
        returns (uint256 emissionTotal, uint256 feeTotal)
    {
        uint256 len = claimEpochs.length;
        for (uint256 i = 0; i < len; ++i) {
            uint64 e = claimEpochs[i];
            if (e >= nowEpoch) revert EpochNotClosed(e);

            uint256 weight = userEpochWeight[mId][e];
            if (weight == 0) continue;

            delete userEpochWeight[mId][e];

            EpochData storage ed = epochs[e];
            uint256 totalWeight = ed.totalWeight;
            if (totalWeight == 0) continue;

            emissionTotal += ed.perHumanBonus + Math.mulDiv(ed.hashPowerEmission, weight, totalWeight);
            feeTotal += Math.mulDiv(ed.feeReward, weight, totalWeight);
        }
    }
}
