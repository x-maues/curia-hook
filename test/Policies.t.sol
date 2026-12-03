// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {SwapContext} from "../src/interfaces/IFeePolicy.sol";
import {MomentumPolicy} from "../src/policies/MomentumPolicy.sol";
import {PegPolicy} from "../src/policies/PegPolicy.sol";
import {StaticFeePolicy} from "../src/policies/StaticFeePolicy.sol";

contract MomentumPolicyTest is Test {
    MomentumPolicy internal p;

    function setUp() public {
        p = new MomentumPolicy(
            MomentumPolicy.Params({
                baseFee: 500,
                perTick: 30,
                maxPremium: 3000,
                reversePerTick: -10,
                maxReverse: 200,
                threshold: 5,
                halfLife: 60
            })
        );
    }

    function _ctx(int24 tick, bool zeroForOne, uint40 ts) internal pure returns (SwapContext memory c) {
        c.tick = tick;
        c.zeroForOne = zeroForOne;
        c.timestamp = ts;
    }

    function test_FirstSwap_SeesNoMomentum() public view {
        (uint24 fee, bytes32 state) = p.getFee(_ctx(-193_380, true, 1000), 0);
        assertEq(fee, 500);
        (int24 anchor, uint40 at) = p.unpack(state);
        assertEq(anchor, -193_380);
        assertEq(at, 1000);
    }

    function test_ContinuingTheMove_PaysThePremium_ReversingItGetsTheDiscount() public view {
        bytes32 state = p.pack(-193_380, 1000);
        // 50 ticks down within the same second: the anchor has not moved.
        (uint24 sell,) = p.getFee(_ctx(-193_430, true, 1000), state);
        (uint24 buy,) = p.getFee(_ctx(-193_430, false, 1000), state);
        assertEq(sell, 500 + 50 * 30, "continuing: +0.15%");
        assertEq(buy, 500 - 200, "reversing: discount, capped");
    }

    function test_Premium_IsCapped() public view {
        (uint24 fee,) = p.getFee(_ctx(-194_380, true, 1000), p.pack(-193_380, 1000));
        assertEq(fee, 3500);
    }

    function test_BelowThreshold_IsBaseFee() public view {
        (uint24 fee,) = p.getFee(_ctx(-193_384, true, 1000), p.pack(-193_380, 1000));
        assertEq(fee, 500);
    }

    function test_Anchor_HalvesEveryHalfLife_AndIsGoneAfter64() public view {
        assertEq(p.decayedAnchor(1000, 0, 0, 60, 60), 500);
        assertEq(p.decayedAnchor(1000, 0, 0, 60, 120), 250);
        assertEq(p.decayedAnchor(1000, 0, 0, 60, 90), 375, "linear inside a half-life");
        assertEq(p.decayedAnchor(1000, 0, 0, 60, 60 * 64), 0);
        assertEq(p.decayedAnchor(-1000, 0, 7, 60, 0), -1000, "no time, no decay");
    }

    function testFuzz_Anchor_StaysBetweenAnchorAndTick(int24 anchor, int24 tick, uint32 h, uint32 dt) public view {
        anchor = int24(bound(anchor, -887_272, 887_272));
        tick = int24(bound(tick, -887_272, 887_272));
        h = uint32(bound(h, 1, 1 days));
        int24 a = p.decayedAnchor(anchor, 1, tick, h, 1 + uint40(dt));
        (int24 lo, int24 hi) = anchor < tick ? (anchor, tick) : (tick, anchor);
        assertTrue(a >= lo && a <= hi);
    }

    function testFuzz_Anchor_NeverMovesAwayOverTime(int24 anchor, int24 tick, uint32 dt1, uint32 dt2) public view {
        anchor = int24(bound(anchor, -887_272, 887_272));
        tick = int24(bound(tick, -887_272, 887_272));
        uint40 t1 = uint40(bound(dt1, 0, 30 days));
        uint40 t2 = t1 + uint40(bound(dt2, 0, 30 days));
        int24 a1 = p.decayedAnchor(anchor, 0, tick, 60, t1);
        int24 a2 = p.decayedAnchor(anchor, 0, tick, 60, t2);
        assertLe(_abs(int256(a2) - tick), _abs(int256(a1) - tick));
    }

    /// @dev Splitting an informed order inside one second does not lower what it pays in total: later pieces see the
    ///      move the earlier ones made.
    function test_SplittingAMove_DoesNotLowerItsFee() public view {
        bytes32 state = p.pack(-193_380, 1000);
        (uint24 whole,) = p.getFee(_ctx(-193_380, true, 1000), state); // one swap, priced before its own move
        uint256 split;
        bytes32 s = state;
        for (int24 i; i < 4; ++i) {
            uint24 f;
            (f, s) = p.getFee(_ctx(-193_380 - 25 * i, true, 1000), s);
            split += f;
        }
        assertGe(split, 4 * uint256(whole));
    }

    function test_PackUnpack_RoundTrips(int24 anchor, uint40 at) public view {
        (int24 a, uint40 t) = p.unpack(p.pack(anchor, at));
        assertEq(a, anchor);
        assertEq(t, at);
    }

    function _abs(int256 x) internal pure returns (uint256) {
        return x >= 0 ? uint256(x) : uint256(-x);
    }
}

/// @notice The contract and research/policy.py (which priced the backtests) agree swap for swap.
contract MomentumParityTest is Test {
    function test_MatchesThePythonMirror() public {
        string memory json = vm.readFile("test/fixtures/momentum_vectors.json");
        uint256 checked;
        for (uint256 c; c < 24; ++c) {
            string memory base = string.concat(".cases[", vm.toString(c), "]");
            int256[] memory prm = vm.parseJsonIntArray(json, string.concat(base, ".params"));
            MomentumPolicy p = new MomentumPolicy(
                MomentumPolicy.Params({
                    baseFee: uint24(uint256(prm[0])),
                    perTick: uint24(uint256(prm[1])),
                    maxPremium: uint24(uint256(prm[2])),
                    reversePerTick: int24(prm[3]),
                    maxReverse: uint24(uint256(prm[4])),
                    threshold: uint24(uint256(prm[5])),
                    halfLife: uint32(uint256(prm[6]))
                })
            );
            int256[] memory ticks = vm.parseJsonIntArray(json, string.concat(base, ".ticks"));
            bool[] memory dirs = vm.parseJsonBoolArray(json, string.concat(base, ".zeroForOne"));
            uint256[] memory times = vm.parseJsonUintArray(json, string.concat(base, ".timestamps"));
            uint256[] memory fees = vm.parseJsonUintArray(json, string.concat(base, ".fees"));
            bytes32 state;
            for (uint256 i; i < fees.length; ++i) {
                SwapContext memory ctx;
                ctx.tick = int24(ticks[i]);
                ctx.zeroForOne = dirs[i];
                ctx.timestamp = uint40(times[i]);
                uint24 fee;
                (fee, state) = p.getFee(ctx, state);
                assertEq(fee, fees[i]);
                ++checked;
            }
        }
        assertEq(checked, 960);
    }
}

contract PegPolicyTest is Test {
    PegPolicy internal p;

    function setUp() public {
        // Peg at tick 0, 0.01% base, +0.005% per tick past a 5-tick deadband, surcharge capped at 0.50%.
        p = new PegPolicy(0, 100, 50, 5000, 5);
    }

    function _fee(int24 tick, bool zeroForOne) internal view returns (uint24 fee) {
        SwapContext memory c;
        c.tick = tick;
        c.zeroForOne = zeroForOne;
        (fee,) = p.getFee(c, 0);
    }

    function test_InsideTheDeadband_IsBase() public view {
        assertEq(_fee(3, false), 100);
        assertEq(_fee(-5, true), 100);
    }

    function test_PushingAway_PaysMore_PullingBack_PaysBase() public view {
        assertEq(_fee(-25, true), 100 + 20 * 50, "selling into a discount widens it");
        assertEq(_fee(-25, false), 100, "buying it back is the arbitrage that restores the peg");
        assertEq(_fee(25, false), 100 + 20 * 50);
        assertEq(_fee(25, true), 100);
    }

    function test_Surcharge_IsCapped() public view {
        assertEq(_fee(-10_000, true), 5100);
    }

    function testFuzz_TowardThePeg_IsAlwaysBase(int24 tick) public view {
        tick = int24(bound(tick, -887_272, 887_272));
        if (tick < 0) assertEq(_fee(tick, false), 100);
        if (tick > 0) assertEq(_fee(tick, true), 100);
    }
}

contract StaticFeePolicyTest is Test {
    function test_ChargesItsFee_AndPassesStateThrough() public {
        StaticFeePolicy p = new StaticFeePolicy(3000);
        SwapContext memory c;
        (uint24 fee, bytes32 s) = p.getFee(c, bytes32(uint256(7)));
        assertEq(fee, 3000);
        assertEq(uint256(s), 7);
    }
}
