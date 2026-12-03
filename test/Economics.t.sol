// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console2} from "forge-std/console2.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {SwapParams, ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {CuriaHook} from "../src/CuriaHook.sol";
import {MomentumPolicy} from "../src/policies/MomentumPolicy.sol";
import {StaticFeePolicy} from "../src/policies/StaticFeePolicy.sol";
import {CuriaFixture} from "./utils/CuriaFixture.sol";

/// @notice Two curated pools, identical except for policy, see the same order flow: an arbitrageur following an outside
///         price that trends for a while, and ordinary two-way trades in between. The scorecard should tell a curator
///         which policy served LPs better, and the ordinary trades should not be what pays for it.
contract EconomicsTest is CuriaFixture {
    using StateLibrary for IPoolManager;

    PoolKey internal staticKey;
    PoolKey internal momentumKey;

    function setUp() public override {
        super.setUp();
        staticKey = _key(20);
        momentumKey = _key(30);
        curia.createPool(staticKey, SQRT_PRICE_4000, _rails(), curator, new StaticFeePolicy(500));
        MomentumPolicy m = new MomentumPolicy(
            MomentumPolicy.Params({
                baseFee: 500,
                perTick: 30,
                maxPremium: 5000,
                reversePerTick: 0,
                maxReverse: 0,
                threshold: 5,
                halfLife: 60
            })
        );
        curia.createPool(momentumKey, SQRT_PRICE_4000, _rails(), curator, m);
        _fund(staticKey);
        _fund(momentumKey);
    }

    function test_Momentum_ScoresBetterUnderInformedFlow_AndOrdinaryTradesPayTheBase() public {
        (int256 staticScore, uint256 staticSmallFees) = _run(staticKey);
        (int256 momentumScore, uint256 momentumSmallFees) = _run(momentumKey);
        console2.log("LP markout, static 0.05%  (USDC raw):", staticScore);
        console2.log("LP markout, momentum      (USDC raw):", momentumScore);
        assertGt(momentumScore, staticScore, "the policy that charges continuing flow serves LPs better");
        assertEq(momentumSmallFees, staticSmallFees, "and the quiet two-way trades paid exactly the same");
    }

    /// @dev Price trends up 0.3% per step for 8 steps; each step the arbitrageur moves it there in four quick pieces,
    ///      then two small opposite trades happen a minute later, after the anchor has largely caught up.
    function _run(PoolKey memory k) internal returns (int256 markout, uint256 smallFees) {
        PoolId pid = k.toId();
        (, int24 t0,,) = manager.getSlot0(pid);
        for (uint256 step = 1; step <= 8; ++step) {
            int24 target = t0 + int24(int256(step * 30));
            for (int24 piece = 1; piece <= 4; ++piece) {
                _toTick(k, target - 30 + piece * 30 / 4);
            }
            skip(5 minutes);
            smallFees += _small(k, true) + _small(k, false);
            skip(5 minutes);
        }
        for (uint256 i; i < 3; ++i) {
            skip(5 minutes);
            _small(k, i % 2 == 0);
        }
        CuriaHook.Era[] memory e = curia.eras(pid);
        markout = e[0].markout;
    }

    function _small(PoolKey memory k, bool zeroForOne) internal returns (uint256 fee) {
        vm.recordLogs();
        swapRouter.swap(
            k,
            SwapParams(
                zeroForOne,
                zeroForOne ? -0.05 ether : -200e6,
                zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            ),
            PoolSwapTest.TestSettings(false, false),
            ""
        );
        (uint24 f,,) = _lastSwap(vm.getRecordedLogs());
        fee = f;
    }

    function _toTick(PoolKey memory k, int24 target) internal {
        (, int24 current,,) = manager.getSlot0(k.toId());
        if (current == target) return;
        bool zeroForOne = target < current;
        swapRouter.swap(
            k,
            SwapParams(
                zeroForOne,
                zeroForOne ? -int256(1_000 ether) : -int256(10_000_000e6),
                TickMath.getSqrtPriceAtTick(target)
            ),
            PoolSwapTest.TestSettings(false, false),
            ""
        );
    }

    function _fund(PoolKey memory k) internal {
        (, int24 tick,,) = manager.getSlot0(k.toId());
        int24 s = k.tickSpacing;
        modifyLiquidityRouter.modifyLiquidity(
            k, ModifyLiquidityParams(((tick - 3000) / s) * s, ((tick + 3000) / s) * s, 6e16, 0), ""
        );
    }

    /// @dev What Curia adds to a swap, against a hookless pool with the same liquidity.
    function test_GasOverhead() public {
        PoolKey memory plain = PoolKey(currency0, currency1, 3000, 10, IHooks(address(0)));
        manager.initialize(plain, SQRT_PRICE_4000);
        _fund(plain);
        _proposeAndActivate(new MomentumPolicy(MomentumPolicy.Params(500, 30, 3000, 0, 0, 5, 60)), 100);
        // warm both pools, then measure a steady-state swap in each
        _swapGas(plain, true);
        _swapGas(pk, true);
        skip(10);
        uint256 vanilla = _swapGas(plain, false);
        uint256 curated = _swapGas(pk, false);
        console2.log("swap gas, hookless pool:", vanilla);
        console2.log("swap gas, Curia + MomentumPolicy:", curated);
        console2.log("overhead:", curated - vanilla);
        assertLt(curated - vanilla, 60_000);
    }

    function _swapGas(PoolKey memory k, bool zeroForOne) internal returns (uint256 used) {
        uint256 g = gasleft();
        swapRouter.swap(
            k,
            SwapParams(
                zeroForOne,
                zeroForOne ? -0.1 ether : -400e6,
                zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            ),
            PoolSwapTest.TestSettings(false, false),
            ""
        );
        used = g - gasleft();
    }
}
