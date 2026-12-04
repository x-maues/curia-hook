// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {CuriaHook} from "../src/CuriaHook.sol";
import {IFeePolicy, SwapContext} from "../src/interfaces/IFeePolicy.sol";
import {MomentumPolicy} from "../src/policies/MomentumPolicy.sol";
import {StaticFeePolicy} from "../src/policies/StaticFeePolicy.sol";
import {PolicyLens} from "../src/periphery/PolicyLens.sol";
import {CuriaFixture} from "./utils/CuriaFixture.sol";

contract ScorecardTest is CuriaFixture {
    using StateLibrary for IPoolManager;

    uint256 constant WINDOW = 5 minutes;

    function test_Markout_IsTheBucketsFlowsAtTheLaterPrice() public {
        (, int128 a0, int128 a1) = _swap(true, 2 ether); // opens the first bucket
        skip(WINDOW);
        _swap(false, 100e6); // closes it: now maturing
        skip(WINDOW);
        (uint160 laterPrice,,,) = manager.getSlot0(id);

        vm.expectEmit(true, true, false, false, address(curia));
        emit CuriaHook.Marked(id, 0, 0, 0, false);
        _swap(true, 0.01 ether); // marks it, at the price before this swap

        // LPs received the negation of the swapper's deltas.
        int256 lp0 = -int256(a0);
        int256 lp1 = -int256(a1);
        int256 expected = lp1 + _value0(lp0, laterPrice);
        CuriaHook.Era[] memory e = curia.eras(id);
        assertEq(e[0].markout, expected);
    }

    function test_Volume_IsAttributedToTheEraItTradedIn() public {
        uint256 v0;
        for (uint256 i; i < 3; ++i) {
            (,, int128 d1) = _swap(i % 2 == 0, i % 2 == 0 ? 1 ether : 3_000e6);
            v0 += _abs(d1);
            skip(2 minutes);
        }
        _proposeAndActivate(new StaticFeePolicy(500), 100);
        uint256 v1;
        for (uint256 i; i < 4; ++i) {
            (,, int128 d1) = _swap(i % 2 == 1, i % 2 == 1 ? 1 ether : 3_000e6);
            v1 += _abs(d1);
            skip(WINDOW);
        }
        CuriaHook.Era[] memory e = curia.eras(id);
        assertEq(e.length, 2);
        assertEq(e[0].volume, v0);
        assertEq(e[0].swaps, 3);
        assertEq(e[1].volume, v1);
        assertEq(e[1].swaps, 4);
    }

    /// @dev The old era's last bucket is marked after the switch, and still lands on the old era's record.
    function test_AnEraKeepsItsLastBucketAfterTheSwitch() public {
        _swap(true, 5 ether);
        skip(WINDOW);
        _swap(true, 5 ether);
        _propose(new StaticFeePolicy(500), 100);
        skip(1 days);
        curia.activate(pk);
        int256 before0 = curia.eras(id)[0].markout;
        for (uint256 i; i < 3; ++i) {
            skip(WINDOW);
            _swap(false, 1_000e6);
        }
        assertTrue(curia.eras(id)[0].markout != before0, "era 0 was marked again after era 1 began");
    }

    /// @dev What the number means. An arbitrageur walking the price up behind an outside market leaves LPs with a
    ///      negative markout; two-way noise around a stable price leaves them the fees.
    function test_InformedFlow_ScoresNegative_NoiseScoresPositive() public {
        // Era 0: the outside price rises 1% per window and an arbitrageur follows it each time.
        for (uint256 i = 1; i <= 6; ++i) {
            _swapToTick(_tick(int24(int256(i * 100))));
            skip(WINDOW);
        }
        _proposeAndActivate(static30, 100); // same policy, fresh era
        // Era 1: balanced two-way flow at the new level.
        for (uint256 i; i < 12; ++i) {
            _swap(i % 2 == 0, i % 2 == 0 ? 1 ether : 4_200e6);
            skip(WINDOW);
        }
        CuriaHook.Era[] memory e = curia.eras(id);
        assertLt(e[0].markout, 0, "arbitrage: LPs lost");
        assertGt(e[1].markout, 0, "noise: LPs earned");
    }

    /// @dev The backtest LPs see during a timelock is not a model of the policy: it is the policy, through the hook's own
    ///      call path. Replaying the swaps it priced gives exactly the fees it charged.
    function test_Lens_ReplaysExactlyWhatTheHookCharged() public {
        MomentumPolicy m = new MomentumPolicy(
            MomentumPolicy.Params({
                baseFee: 500,
                perTick: 30,
                maxPremium: 3000,
                reversePerTick: -5,
                maxReverse: 200,
                threshold: 3,
                halfLife: 30
            })
        );
        _proposeAndActivate(m, 200);
        PolicyLens lens = new PolicyLens();

        uint256 n = 16;
        SwapContext[] memory ctxs = new SwapContext[](n);
        uint24[] memory charged = new uint24[](n);
        for (uint256 i; i < n; ++i) {
            bool zeroForOne = (i / 3) % 2 == 0;
            uint256 amount = zeroForOne ? 0.7 ether : 2_500e6;
            (uint160 sqrtP, int24 tick,,) = manager.getSlot0(id);
            ctxs[i] = SwapContext(
                tick, sqrtP, manager.getLiquidity(id), zeroForOne, -int256(amount), uint40(block.timestamp)
            );
            (charged[i],,) = _swap(zeroForOne, amount);
            skip(i % 4 == 0 ? 0 : 7);
        }
        (uint24[] memory replayed, bytes32 end) = lens.replay(m, ctxs, 0, 3000, 200, 10_000);
        for (uint256 i; i < n; ++i) {
            assertEq(replayed[i], charged[i]);
        }
        assertEq(end, curia.policyState(id));
    }

    function _value0(int256 amount0, uint160 sqrtPriceX96) internal pure returns (int256) {
        uint256 a = amount0 < 0 ? uint256(-amount0) : uint256(amount0);
        uint256 v = FullMath.mulDiv(FullMath.mulDiv(a, sqrtPriceX96, 1 << 96), sqrtPriceX96, 1 << 96);
        return amount0 < 0 ? -int256(v) : int256(v);
    }

    function _abs(int128 x) internal pure returns (uint256) {
        return x < 0 ? uint256(uint128(-x)) : uint256(uint128(x));
    }
}
