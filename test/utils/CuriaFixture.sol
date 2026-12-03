// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Vm} from "forge-std/Vm.sol";
import {PosmTestSetup} from "@uniswap/v4-periphery/test/shared/PosmTestSetup.sol";
import {PositionConfig} from "@uniswap/v4-periphery/test/shared/PositionConfig.sol";
import {Deploy} from "@uniswap/v4-periphery/test/shared/Deploy.sol";
import {IAllowanceTransfer} from "permit2/src/interfaces/IAllowanceTransfer.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {SwapParams, ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {CuriaHook} from "../../src/CuriaHook.sol";
import {IFeePolicy} from "../../src/interfaces/IFeePolicy.sol";
import {StaticFeePolicy} from "../../src/policies/StaticFeePolicy.sol";

/// @notice WETH(18) / USDC(6) at $4,000 on the real PoolManager and PositionManager. Two 18-decimal mocks would let a
///         whole class of unit bug pass, so the fixture deliberately does not use them. Liquidity ranges are relative to
///         the live tick (about -193,380), never absolute.
abstract contract CuriaFixture is PosmTestSetup {
    using StateLibrary for IPoolManager;

    string internal constant MOCK_ERC20 =
        "lib/uniswap-hooks/lib/v4-core/lib/solmate/src/test/utils/mocks/MockERC20.sol:MockERC20";
    address internal constant WETH = address(0x10000); // fixed so WETH sorts first: price is USDC per WETH
    address internal constant USDC = address(0x20000);
    bytes32 internal constant SWAP_EVENT =
        keccak256("Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)");
    uint160 internal constant FLAGS =
        uint160(Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG);
    int24 internal constant SPACING = 10;

    // $4,000: 4000 * 1e6 / 1e18 USDC raw per WETH raw, as sqrt(price) * 2^96.
    uint160 internal constant SQRT_PRICE_4000 = 5010828967500958623728276;

    CuriaHook internal curia;
    StaticFeePolicy internal static30; // 0.30%, the vanilla baseline
    PoolKey internal pk;
    PoolId internal id;
    int24 internal startTick;
    address internal curator = makeAddr("curator");

    function setUp() public virtual {
        deployFreshManagerAndRouters();
        deployCodeTo(MOCK_ERC20, abi.encode("Wrapped Ether", "WETH", uint8(18)), WETH);
        deployCodeTo(MOCK_ERC20, abi.encode("USD Coin", "USDC", uint8(6)), USDC);
        currency0 = Currency.wrap(WETH);
        currency1 = Currency.wrap(USDC);
        MockERC20(WETH).mint(address(this), 1_000_000 ether);
        MockERC20(USDC).mint(address(this), 10_000_000_000e6);
        MockERC20(WETH).approve(address(swapRouter), type(uint256).max);
        MockERC20(USDC).approve(address(swapRouter), type(uint256).max);
        MockERC20(WETH).approve(address(modifyLiquidityRouter), type(uint256).max);
        MockERC20(USDC).approve(address(modifyLiquidityRouter), type(uint256).max);

        permit2 = IAllowanceTransfer(deployPermit2());
        lpm = Deploy.positionManager(
            address(manager), address(permit2), 100_000, address(0), address(deployWETH()), hex"03"
        );
        approvePosm();
        _deadline = type(uint256).max;

        address at = address(FLAGS | (uint160(0xc021a) << 140));
        deployCodeTo("CuriaHook.sol:CuriaHook", abi.encode(manager), at);
        curia = CuriaHook(at);
        static30 = new StaticFeePolicy(3000);

        pk = _key(SPACING);
        id = curia.createPool(pk, SQRT_PRICE_4000, _rails(), curator, static30);
        (, startTick,,) = manager.getSlot0(id);
        _addLiquidity(-3000, 3000, 6e16); // about $2M, +-30%
    }

    function _key(int24 spacing) internal view returns (PoolKey memory) {
        return PoolKey(currency0, currency1, LPFeeLibrary.DYNAMIC_FEE_FLAG, spacing, IHooks(address(curia)));
    }

    /// @dev Fees 0.01%..1%, fallback 0.30%, one-day timelock, five-minute scorecard window.
    function _rails() internal pure returns (CuriaHook.Rails memory) {
        return CuriaHook.Rails({minFee: 100, maxFee: 10_000, fallbackFee: 3000, delay: 1 days, window: 5 minutes});
    }

    function _tick(int24 offset) internal view returns (int24) {
        return ((startTick + offset) / SPACING) * SPACING;
    }

    function _addLiquidity(int24 lowerOffset, int24 upperOffset, int256 liquidity) internal {
        modifyLiquidityRouter.modifyLiquidity(
            pk, ModifyLiquidityParams(_tick(lowerOffset), _tick(upperOffset), liquidity, 0), ""
        );
    }

    function _cfg(int24 lowerOffset, int24 upperOffset) internal view returns (PositionConfig memory) {
        return PositionConfig({poolKey: pk, tickLower: _tick(lowerOffset), tickUpper: _tick(upperOffset)});
    }

    /// @dev Exact-input swap; returns the fee the PoolManager actually charged and the swapper's deltas.
    function _swap(bool zeroForOne, uint256 amountIn) internal returns (uint24 fee, int128 d0, int128 d1) {
        vm.recordLogs();
        swapRouter.swap(
            pk,
            SwapParams({
                zeroForOne: zeroForOne,
                amountSpecified: -int256(amountIn),
                sqrtPriceLimitX96: zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            }),
            PoolSwapTest.TestSettings({takeClaims: false, settleUsingBurn: false}),
            ""
        );
        (fee, d0, d1) = _lastSwap(vm.getRecordedLogs());
    }

    function _lastSwap(Vm.Log[] memory logs) internal pure returns (uint24 fee, int128 d0, int128 d1) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == SWAP_EVENT) {
                (d0, d1,,,, fee) = abi.decode(logs[i].data, (int128, int128, uint160, uint128, int24, uint24));
            }
        }
    }

    /// @dev Swap until the pool reaches `target`.
    function _swapToTick(int24 target) internal returns (int128 d0, int128 d1) {
        (, int24 current,,) = manager.getSlot0(id);
        bool zeroForOne = target < current;
        vm.recordLogs();
        swapRouter.swap(
            pk,
            SwapParams({
                zeroForOne: zeroForOne,
                amountSpecified: zeroForOne ? -int256(100_000 ether) : -int256(1_000_000_000e6),
                sqrtPriceLimitX96: TickMath.getSqrtPriceAtTick(target)
            }),
            PoolSwapTest.TestSettings({takeClaims: false, settleUsingBurn: false}),
            ""
        );
        (, d0, d1) = _lastSwap(vm.getRecordedLogs());
    }

    function _propose(IFeePolicy policy, uint24 floor) internal {
        vm.prank(curator);
        curia.propose(pk, policy, floor);
    }

    function _proposeAndActivate(IFeePolicy policy, uint24 floor) internal {
        _propose(policy, floor);
        skip(1 days);
        curia.activate(pk);
    }

    function _currentTick() internal view returns (int24 tick) {
        (, tick,,) = manager.getSlot0(id);
    }
}
