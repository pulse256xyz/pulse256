// SPDX-License-Identifier: MIT
pragma solidity ^0.8.34;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {
    INonfungiblePositionManager,
    IUniswapV3Factory,
    IUniswapV3Pool,
    ISwapRouter02,
    IWETH9
} from "../../src/interfaces/IUniswapV3.sol";

contract MockWETH9 is ERC20, IWETH9 {
    constructor() ERC20("Wrapped Ether", "WETH") {}

    receive() external payable {
        deposit();
    }

    function deposit() public payable override {
        _mint(msg.sender, msg.value);
    }

    function withdraw(uint256 wad) external override {
        _burn(msg.sender, wad);
        (bool ok,) = msg.sender.call{value: wad}("");
        require(ok, "WETH_SEND_FAIL");
    }

    function approve(address guy, uint256 wad) public override(ERC20, IWETH9) returns (bool) {
        return super.approve(guy, wad);
    }

    function transfer(address dst, uint256 wad) public override(ERC20, IWETH9) returns (bool) {
        return super.transfer(dst, wad);
    }

    function balanceOf(address owner) public view override(ERC20, IWETH9) returns (uint256) {
        return super.balanceOf(owner);
    }
}

interface IUniswapV3SwapCallback {
    function uniswapV3SwapCallback(int256 amount0Delta, int256 amount1Delta, bytes calldata data)
        external;
}

contract MockUniswapV3Pool is IUniswapV3Pool {
    address public immutable override token0;
    address public immutable override token1;
    uint24 public immutable override fee;

    uint160 public sqrtPriceX96;
    int24 public currentTick;
    int24 public twapTickOverride;
    bool public useTwapOverride;
    uint16 public obsCardinality = 1;
    uint16 public obsCardinalityNext = 1;
    uint128 public override liquidity;

    int56 public tickCumulative;
    uint32 public lastObsTimestamp;
    uint32 public initializedTimestamp;
    uint256 public griefPulseCost;
    bool public griefStallPrice;

    constructor(address token0_, address token1_, uint24 fee_) {
        token0 = token0_;
        token1 = token1_;
        fee = fee_;
    }

    function setGriefing(uint256 pulseCost_, bool stallPrice_) external {
        griefPulseCost = pulseCost_;
        griefStallPrice = stallPrice_;
    }

    function initialize(uint160 sqrtPriceX96_) external {
        require(sqrtPriceX96 == 0, "ALREADY_INIT");
        sqrtPriceX96 = sqrtPriceX96_;
        currentTick = _approxTickFromSqrtPrice(sqrtPriceX96_);
        lastObsTimestamp = uint32(block.timestamp);
        initializedTimestamp = uint32(block.timestamp);
    }

    function setLiquidity(uint128 liq) external {
        liquidity = liq;
    }

    function release(address token, address to, uint256 amount) external {
        require(IERC20(token).transfer(to, amount), "POOL_RELEASE_FAIL");
    }

    function setSpotAndTwapTicks(int24 spotTick_, int24 twapTick_) external {
        currentTick = spotTick_;
        twapTickOverride = twapTick_;
        useTwapOverride = true;
    }

    function slot0()
        external
        view
        override
        returns (
            uint160,
            int24,
            uint16,
            uint16,
            uint16,
            uint8,
            bool
        )
    {
        return (sqrtPriceX96, currentTick, 0, obsCardinality, obsCardinalityNext, 0, true);
    }

    function increaseObservationCardinalityNext(uint16 observationCardinalityNext) external override {
        if (observationCardinalityNext > obsCardinalityNext) {
            obsCardinalityNext = observationCardinalityNext;
            obsCardinality = observationCardinalityNext;
        }
    }

    function observe(uint32[] calldata secondsAgos)
        external
        view
        override
        returns (int56[] memory tickCumulatives, uint160[] memory secondsPerLiquidityCumulativeX128s)
    {
        tickCumulatives = new int56[](secondsAgos.length);
        secondsPerLiquidityCumulativeX128s = new uint160[](secondsAgos.length);

        int24 effTick = useTwapOverride ? twapTickOverride : currentTick;
        uint32 nowTs = uint32(block.timestamp);

        for (uint256 i = 0; i < secondsAgos.length; ++i) {
            require(nowTs >= initializedTimestamp + secondsAgos[i], "OLD");
            uint32 targetTs = nowTs - secondsAgos[i];
            tickCumulatives[i] = int56(effTick) * int56(uint56(targetTs));
        }
    }

    function swap(
        address,
        bool zeroForOne,
        int256 amountSpecified,
        uint160 sqrtPriceLimitX96,
        bytes calldata data
    ) external override returns (int256 amount0, int256 amount1) {
        require(amountSpecified != 0, "AS");
        if (liquidity == 0) {
            if (zeroForOne) {
                require(sqrtPriceLimitX96 < sqrtPriceX96, "SPL");
            } else {
                require(sqrtPriceLimitX96 > sqrtPriceX96, "SPL");
            }
            if (griefStallPrice) {
                // Simulate massive WETH wall preventing price from reaching target
                uint160 midSqrt = uint160((uint256(sqrtPriceX96) + uint256(sqrtPriceLimitX96)) / 2);
                sqrtPriceX96 = midSqrt;
                currentTick = _approxTickFromSqrtPrice(midSqrt);
            } else {
                sqrtPriceX96 = sqrtPriceLimitX96;
                currentTick = _approxTickFromSqrtPrice(sqrtPriceLimitX96);
            }
            int256 d0 = 0;
            int256 d1 = 0;
            if (griefPulseCost > 0) {
                if (zeroForOne) d0 = int256(griefPulseCost);
                else d1 = int256(griefPulseCost);
            }
            uint256 balBefore = griefPulseCost > 0
                ? IERC20(zeroForOne ? token0 : token1).balanceOf(address(this))
                : 0;
            IUniswapV3SwapCallback(msg.sender).uniswapV3SwapCallback(d0, d1, data);
            if (griefPulseCost > 0) {
                uint256 balAfter = IERC20(zeroForOne ? token0 : token1).balanceOf(address(this));
                require(balAfter >= balBefore + griefPulseCost, "IIA");
            }
            return (d0, d1);
        }
        revert("MOCK_LIQUID_SWAP_VIA_ROUTER");
    }

    function _approxTickFromSqrtPrice(uint160 sp) internal pure returns (int24) {
        // Binary search over [-887272, 887272] using exact TickMath for crisp test fidelity
        int24 lo = -887272;
        int24 hi = 887272;
        while (lo < hi) {
            int24 mid = lo + ((hi - lo + 1) / 2);
            if (_sqrtAtTick(mid) <= sp) {
                lo = mid;
            } else {
                hi = mid - 1;
            }
        }
        return lo;
    }

    function _sqrtAtTick(int24 tick) internal pure returns (uint160) {
        unchecked {
            uint256 absTick = tick < 0 ? uint256(-int256(tick)) : uint256(int256(tick));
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
            return uint160((ratio >> 32) + (ratio % (1 << 32) == 0 ? 0 : 1));
        }
    }
}

contract MockUniswapV3Factory is IUniswapV3Factory {
    mapping(address => mapping(address => mapping(uint24 => address))) public override getPool;

    function createPool(address tokenA, address tokenB, uint24 fee) external returns (address pool) {
        (address token0, address token1) = tokenA < tokenB ? (tokenA, tokenB) : (tokenB, tokenA);
        require(getPool[token0][token1][fee] == address(0), "POOL_EXISTS");
        pool = address(new MockUniswapV3Pool(token0, token1, fee));
        getPool[token0][token1][fee] = pool;
        getPool[token1][token0][fee] = pool;
    }
}

contract MockNonfungiblePositionManager is INonfungiblePositionManager {
    MockUniswapV3Factory public immutable mockFactory;
    uint256 public nextTokenId = 1;
    mapping(uint256 => address) public override ownerOf;

    constructor(address factory_) {
        mockFactory = MockUniswapV3Factory(factory_);
    }

    function factory() external view override returns (address) {
        return address(mockFactory);
    }

    function createAndInitializePoolIfNecessary(
        address token0,
        address token1,
        uint24 fee,
        uint160 sqrtPriceX96
    ) external payable override returns (address pool) {
        pool = mockFactory.getPool(token0, token1, fee);
        if (pool == address(0)) {
            pool = mockFactory.createPool(token0, token1, fee);
        }
        (uint160 cur,,,,,,) = IUniswapV3Pool(pool).slot0();
        if (cur == 0) {
            MockUniswapV3Pool(pool).initialize(sqrtPriceX96);
        }
    }

    function mint(MintParams calldata params)
        external
        payable
        override
        returns (uint256 tokenId, uint128 liquidity, uint256 amount0, uint256 amount1)
    {
        require(block.timestamp <= params.deadline, "DEADLINE");
        address pool = mockFactory.getPool(params.token0, params.token1, params.fee);
        require(pool != address(0), "NO_POOL");

        amount0 = params.amount0Desired;
        amount1 = params.amount1Desired;
        require(amount0 >= params.amount0Min && amount1 >= params.amount1Min, "SLIPPAGE");

        require(IERC20(params.token0).transferFrom(msg.sender, pool, amount0), "T0");
        require(IERC20(params.token1).transferFrom(msg.sender, pool, amount1), "T1");

        liquidity = uint128(Math.sqrt(amount0 * amount1));
        MockUniswapV3Pool(pool).setLiquidity(MockUniswapV3Pool(pool).liquidity() + liquidity);

        tokenId = nextTokenId++;
        ownerOf[tokenId] = params.recipient;
    }

    function transferFrom(address from, address to, uint256 tokenId) external override {
        require(ownerOf[tokenId] == from && (msg.sender == from), "NOT_OWNER");
        require(to != address(0), "ZERO_TO");
        ownerOf[tokenId] = to;
    }
}

contract MockSwapRouter02 is ISwapRouter02 {
    MockUniswapV3Factory public immutable mockFactory;
    uint256 public forcedSlippageBps;

    constructor(address factory_) {
        mockFactory = MockUniswapV3Factory(factory_);
    }

    function setForcedSlippageBps(uint256 bps) external {
        forcedSlippageBps = bps;
    }

    struct QuoteExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint256 amountIn;
        uint24 fee;
        uint160 sqrtPriceLimitX96;
    }

    function quoteExactInputSingle(QuoteExactInputSingleParams calldata params)
        external
        view
        returns (
            uint256 amountOut,
            uint160 sqrtPriceX96After,
            uint32 initializedTicksCrossed,
            uint256 gasEstimate
        )
    {
        address pool = mockFactory.getPool(params.tokenIn, params.tokenOut, params.fee);
        require(pool != address(0), "NO_POOL");
        uint256 reserveIn = IERC20(params.tokenIn).balanceOf(pool);
        uint256 reserveOut = IERC20(params.tokenOut).balanceOf(pool);
        require(reserveIn > 0 && reserveOut > 0, "EMPTY_POOL");
        uint256 amountInWithFee = (params.amountIn * (1_000_000 - params.fee)) / 1_000_000;
        amountOut = (reserveOut * amountInWithFee) / (reserveIn + amountInWithFee);
        if (forcedSlippageBps > 0) {
            amountOut = (amountOut * (10_000 - forcedSlippageBps)) / 10_000;
        }
        (sqrtPriceX96After,,,,,,) = IUniswapV3Pool(pool).slot0();
        initializedTicksCrossed = 0;
        gasEstimate = 110_000;
    }

    function exactInputSingle(ExactInputSingleParams calldata params)
        external
        payable
        override
        returns (uint256 amountOut)
    {
        address pool = mockFactory.getPool(params.tokenIn, params.tokenOut, params.fee);
        require(pool != address(0), "NO_POOL");

        uint256 reserveIn = IERC20(params.tokenIn).balanceOf(pool);
        uint256 reserveOut = IERC20(params.tokenOut).balanceOf(pool);
        require(reserveIn > 0 && reserveOut > 0, "EMPTY_POOL");

        if (msg.value > 0) {
            require(msg.value == params.amountIn, "ETH_VALUE_MISMATCH");
            IWETH9(params.tokenIn).deposit{value: msg.value}();
            require(IWETH9(params.tokenIn).transfer(pool, params.amountIn), "WETH_IN_FAIL");
        } else {
            require(IERC20(params.tokenIn).transferFrom(msg.sender, pool, params.amountIn), "IN_FAIL");
        }

        // Constant-product execution with fee + optional simulated sandwich slippage
        uint256 amountInWithFee = (params.amountIn * (1_000_000 - params.fee)) / 1_000_000;
        amountOut = (reserveOut * amountInWithFee) / (reserveIn + amountInWithFee);
        if (forcedSlippageBps > 0) {
            amountOut = (amountOut * (10_000 - forcedSlippageBps)) / 10_000;
        }
        require(amountOut >= params.amountOutMinimum, "TOO_LITTLE_RECEIVED");

        // Move tokenOut from pool via cheat or router liquidity: for mock tests, transfer from router/pool helper
        // Because pool is our own mock contract, give pool a helper transferOut for router swaps
        _pullFromPool(pool, params.tokenOut, params.recipient, amountOut);
    }

    function _pullFromPool(address pool, address token, address to, uint256 amount) internal {
        MockPoolVault(pool).release(token, to, amount);
    }
}

interface MockPoolVault {
    function release(address token, address to, uint256 amount) external;
}
