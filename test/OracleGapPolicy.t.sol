// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {SwapContext, IFeePolicy} from "../src/interfaces/IFeePolicy.sol";
import {IPriceFeed} from "../src/interfaces/IPriceFeed.sol";
import {OracleGapPolicy} from "../src/policies/OracleGapPolicy.sol";
import {PolicyCall} from "../src/libraries/PolicyCall.sol";
import {MockFeed, RevertingFeed, GasBurnerFeed, ShortFeed} from "./mocks/Feeds.sol";
import {CuriaFixture} from "./utils/CuriaFixture.sol";

/// @dev WETH(18)/USDC(6) priced by an 8-decimal ETH/USD feed: shift = 6 - 18 - 8.
abstract contract OracleSetup {
    int8 internal constant SHIFT = -20;
    // $4,000 exactly, as the fixture's pool.
    uint160 internal constant SQRT_4000 = 5010828967500958623728276;

    function _policy(IPriceFeed feed, uint24 base, uint24 dead, uint16 share, uint24 cap)
        internal
        returns (OracleGapPolicy)
    {
        return new OracleGapPolicy(OracleGapPolicy.Params(feed, SHIFT, 1 hours, base, dead, share, cap));
    }

    function _ctx(bool zeroForOne) internal view returns (SwapContext memory c) {
        c.sqrtPriceX96 = SQRT_4000;
        c.zeroForOne = zeroForOne;
        c.timestamp = uint40(block.timestamp);
    }
}

contract OracleGapPolicyTest is Test, OracleSetup {
    MockFeed internal feed;
    OracleGapPolicy internal p;

    function setUp() public {
        vm.warp(1_800_000_000);
        feed = new MockFeed();
        p = _policy(feed, 500, 40, 5_000, 10_000); // 0.05% base; half of any gap past 40 bp; premium capped at 1%
    }

    function _market(uint256 dollarsE2) internal {
        feed.set(int256(dollarsE2 * 1e6), block.timestamp); // 8 decimals: $4,000.00 = 400_000 * 1e6
    }

    function _fee(bool zeroForOne) internal view returns (uint24 fee) {
        (fee,) = p.getFee(_ctx(zeroForOne), 0);
    }

    function test_GapIsMeasuredAgainstThePoolPrice() public {
        _market(402_000); // market 0.5% above the pool
        // 50 bp gap, market above: a buy closes it and pays half of 50 bp = 25 bp = 2,500 pips on top of the base.
        assertEq(_fee(false), 500 + 2_500, "buy closes the gap");
        assertEq(_fee(true), 500, "sell widens it: base");
    }

    function test_MarketBelow_SellsClose() public {
        _market(397_900); // 0.525% below: 52 whole bp (gaps are floored), half of it charged
        assertEq(_fee(true), 500 + 2_600);
        assertEq(_fee(false), 500);
    }

    function test_InsideTheDeadZone_IsBase() public {
        _market(401_500); // 37.5 bp
        assertEq(_fee(false), 500);
        assertEq(_fee(true), 500);
    }

    function test_AtThePoolPrice_IsBase() public {
        _market(400_000);
        assertEq(_fee(false), 500);
        assertEq(_fee(true), 500);
    }

    function test_Premium_IsCapped() public {
        _market(800_000); // market double the pool
        assertEq(_fee(false), 500 + 10_000);
    }

    function test_StaleFeed_ChargesBase() public {
        feed.set(402_000e6, block.timestamp - 1 hours - 1);
        assertEq(_fee(false), 500);
    }

    function test_FeedFromTheFuture_ChargesBase() public {
        feed.set(402_000e6, block.timestamp + 1);
        assertEq(_fee(false), 500);
    }

    function test_NonPositiveAnswer_ChargesBase() public {
        feed.set(0, block.timestamp);
        assertEq(_fee(false), 500);
        feed.set(-1, block.timestamp);
        assertEq(_fee(false), 500);
    }

    function test_RevertingFeed_ChargesBase() public {
        p = _policy(new RevertingFeed(), 500, 40, 5_000, 10_000);
        assertEq(_fee(false), 500);
    }

    function test_ShortAnswer_ChargesBase() public {
        p = _policy(IPriceFeed(address(new ShortFeed())), 500, 40, 5_000, 10_000);
        assertEq(_fee(false), 500);
    }

    /// @dev The feed read is capped, so a feed that burns gas cannot push the policy past the hook's 50k budget:
    ///      the policy still answers, and the hook would not fall back.
    function test_GasBurningFeed_StillAnswersInsideTheHooksBudget() public {
        p = _policy(new GasBurnerFeed(), 500, 40, 5_000, 10_000);
        (bool ok, uint256 fee,) = PolicyCall.call(IFeePolicy(address(p)), _ctx(false), 0);
        assertTrue(ok, "answered within 50k gas");
        assertEq(fee, 500);
    }

    function test_FitsTheHooksGasBudget_WithALiveFeed() public {
        _market(402_000);
        (bool ok, uint256 fee,) = PolicyCall.call(IFeePolicy(address(p)), _ctx(false), 0);
        assertTrue(ok);
        assertEq(fee, 3_000);
    }

    function test_ChargingTheWholeGap_IsRejected() public {
        vm.expectRevert(bytes("share"));
        _policy(feed, 500, 40, 10_000, 10_000);
    }

    function testFuzz_WideningTheGap_IsAlwaysBase(uint256 dollarsE2, bool zeroForOne) public {
        dollarsE2 = bound(dollarsE2, 1, 10_000_000);
        _market(dollarsE2);
        bool marketAbove = dollarsE2 > 400_000;
        bool closes = zeroForOne ? !marketAbove : marketAbove;
        if (!closes) assertEq(_fee(zeroForOne), 500);
        else assertGe(_fee(zeroForOne), 500);
    }

    function testFuzz_PremiumNeverExceedsTheShareOfTheGap(uint256 dollarsE2) public {
        dollarsE2 = bound(dollarsE2, 400_001, 10_000_000);
        _market(dollarsE2);
        uint256 gapBps = (dollarsE2 - 400_000) * 10_000 / 400_000;
        assertLe(_fee(false) - 500, gapBps * 100 / 2 + 1, "at most half the gap");
    }
}

/// @notice The contract and research/oracle_gap.py (which priced the #18 backtest) agree on every vector.
contract OracleGapParityTest is Test {
    function test_MatchesThePythonMirror() public {
        string memory json = vm.readFile("test/fixtures/oracle_vectors.json");
        MockFeed feed = new MockFeed();
        uint256 checked;
        for (uint256 c; c < 4; ++c) {
            string memory base = string.concat(".cases[", vm.toString(c), "]");
            uint256[] memory prm = vm.parseJsonUintArray(json, string.concat(base, ".params"));
            OracleGapPolicy p = new OracleGapPolicy(
                OracleGapPolicy.Params(
                    feed, -20, 1 hours, uint24(prm[0]), uint24(prm[1]), uint16(prm[2]), uint24(prm[3])
                )
            );
            uint256[] memory gaps = vm.parseJsonUintArray(json, string.concat(base, ".gaps"));
            bool[] memory above = vm.parseJsonBoolArray(json, string.concat(base, ".marketAbove"));
            bool[] memory zfo = vm.parseJsonBoolArray(json, string.concat(base, ".zeroForOne"));
            uint256[] memory fees = vm.parseJsonUintArray(json, string.concat(base, ".fees"));
            for (uint256 i; i < fees.length; ++i) {
                assertEq(p.feeFor(gaps[i], above[i], zfo[i]), fees[i]);
                ++checked;
            }
        }
        assertEq(checked, 1000);
    }
}

/// @notice The policy on a live Curia pool: the hook calls it, holds it to the rails, and a closing swap pays more.
contract OracleGapOnCuriaTest is CuriaFixture, OracleSetup {
    MockFeed internal feed;
    OracleGapPolicy internal gapPolicy;

    function setUp() public override {
        super.setUp();
        feed = new MockFeed();
        gapPolicy = _policy(feed, 3000, 40, 5_000, 7_000);
        feed.set(4_000e8, block.timestamp);
        _proposeAndActivate(gapPolicy, 100);
        feed.set(4_000e8, block.timestamp);
    }

    function test_ClosingSwapPaysTheShare_OrdinarySwapPaysBase() public {
        feed.set(4_040e8, block.timestamp); // market 1% above
        (uint24 buyFee,,) = _swap(false, 1_000e6);
        assertEq(buyFee, 3000 + 5_000, "half of a 100 bp gap");
        feed.set(4_000e8, block.timestamp);
        (uint24 sellFee,,) = _swap(true, 0.01 ether);
        assertEq(sellFee, 3000, "pool near the market: base");
    }

    function test_PremiumIsHeldToThePoolsCap() public {
        feed.set(8_000e8, block.timestamp); // a 100% gap: the policy caps at +0.70%, the pool's rail at 1%
        (uint24 fee,,) = _swap(false, 1_000e6);
        assertEq(fee, 3000 + 7_000);
    }

    function test_DeadFeed_ThePoolKeepsTrading() public {
        vm.warp(block.timestamp + 2 hours); // the feed goes stale
        (uint24 fee,,) = _swap(false, 1_000e6);
        assertEq(fee, 3000);
    }
}
