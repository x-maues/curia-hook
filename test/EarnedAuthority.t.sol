// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Vm} from "forge-std/Vm.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {CuriaHook} from "../src/CuriaHook.sol";
import {IFeePolicy} from "../src/interfaces/IFeePolicy.sol";
import {IPriceFeed} from "../src/interfaces/IPriceFeed.sol";
import {StaticFeePolicy} from "../src/policies/StaticFeePolicy.sol";
import {CuriaFixture} from "./utils/CuriaFixture.sol";
import {HungryFeed} from "./mocks/Feeds.sol";

/// @notice Earned authority: a curator starts on probation and moves up or down the ladder on a market-valued record.
/// @dev The pool is WETH/USDC at $4,000 with an 8-decimal ETH/USD feed. The feed spends 20k gas per read, so the
///      gas-starvation test exercises a real read. "Quiet" epochs are small two-way trades at the market price, which
///      LPs profit from; "bad" epochs open with the market jumping 4% and an arbitrageur closing the gap, which LPs
///      lose to. Both are what the hook should score, not assumptions about it: the outcomes are read from the hook.
contract EarnedAuthorityTest is CuriaFixture {
    using StateLibrary for IPoolManager;

    bytes32 internal constant MARKED = keccak256("Marked(bytes32,uint256,int256,uint256,bool)");
    bytes32 internal constant SCORED = keccak256("EpochScored(bytes32,uint8,int256,uint256,uint8,uint16)");
    uint32 internal constant WINDOW = 1 minutes;
    uint32 internal constant EPOCH = 5 minutes;
    int8 internal constant SHIFT = -20; // 6 - 18 - 8

    HungryFeed internal feed;
    PoolId internal plainId;
    bool internal nextDown = true;

    function setUp() public override {
        super.setUp();
        vm.warp(1_796_000_000); // a realistic clock, so "two hours ago" exists
        plainId = id;
        feed = new HungryFeed(20_000);
        _market(SQRT_PRICE_4000);
        pk = _key(1); // spacing 1, so the fixture's tick helpers fit this pool too
        id = curia.createPoolWithMandate(pk, SQRT_PRICE_4000, _mrails(), _mandate(), curator, static30);
        (, startTick,,) = manager.getSlot0(id);
        _addLiquidity(-3000, 3000, 6e16);
    }

    // ------------------------------------------------------------------------------------------------------------
    // Fixture
    // ------------------------------------------------------------------------------------------------------------

    /// @dev The creator's rails: 0.01%..1%, one-hour notice. They are the top tier.
    function _mrails() internal pure returns (CuriaHook.Rails memory) {
        return CuriaHook.Rails({minFee: 100, maxFee: 10_000, fallbackFee: 3000, delay: 1 hours, window: WINDOW});
    }

    /// @dev Probation 0.20%..0.40% with a day's notice; established 0.10%..0.70% with six hours'. Two epochs on target
    ///      to move up; LPs must not lose money over the epoch (target 0); at least $1,000 of flow to count.
    function _mandate() internal view returns (CuriaHook.Mandate memory) {
        return CuriaHook.Mandate({
            feed: IPriceFeed(address(feed)),
            shift: SHIFT,
            maxAge: 1 hours,
            epoch: EPOCH,
            promoteAfter: 2,
            targetPpm: 0,
            minVolume: 1_000e6,
            probation: CuriaHook.Tier(2000, 4000, 1 days),
            established: CuriaHook.Tier(1000, 7000, 6 hours),
            seatAfter: 2
        });
    }

    function _tierDef(uint8 t) internal view returns (CuriaHook.Tier memory) {
        CuriaHook.Mandate memory m = _mandate();
        if (t == 0) return m.probation;
        if (t == 1) return m.established;
        CuriaHook.Rails memory r = _mrails();
        return CuriaHook.Tier(r.minFee, r.maxFee, r.delay);
    }

    /// @dev Move the market to `sqrtPriceX96`, in the feed's 8 decimals.
    function _market(uint160 sqrtPriceX96) internal {
        uint256 answer = FullMath.mulDiv(FullMath.mulDiv(sqrtPriceX96, sqrtPriceX96, 1 << 96), 1e20, 1 << 96);
        feed.set(int256(answer), block.timestamp);
    }

    function _refresh() internal {
        feed.set(feed.answer(), block.timestamp);
    }

    function _standing() internal view returns (uint8 tier, uint16 streak, uint40 epochStart) {
        (tier, streak, epochStart,,,,) = curia.standing(id);
    }

    function _tier() internal view returns (uint8 tier) {
        (tier,,) = _standing();
    }

    /// @dev Small two-way flow at the market price, one trade a window, until the hook scores the epoch.
    function _quietEpoch(bool fresh) internal returns (CuriaHook.Outcome) {
        (,, uint40 start) = _standing();
        for (uint256 i; i < 20; ++i) {
            if (fresh) _refresh();
            Vm.Log[] memory logs = i % 2 == 0 ? _swapLogs(true, 0.5 ether) : _swapLogs(false, 2_000e6);
            skip(WINDOW);
            (bool scored, CuriaHook.Outcome o) = _scoredIn(logs);
            if (scored) {
                (,, uint40 now_) = _standing();
                assertGt(now_, start, "the epoch rolled");
                return o;
            }
        }
        revert("epoch never scored");
    }

    /// @dev The market jumps 4% and an arbitrageur takes the pool there. Then quiet flow until the epoch is scored.
    function _badEpoch(bool fresh) internal returns (CuriaHook.Outcome) {
        int24 target = _currentTick() + (nextDown ? int24(-400) : int24(400));
        nextDown = !nextDown;
        if (fresh) _market(TickMath.getSqrtPriceAtTick(target));
        else feed.set(int256(_answerAt(TickMath.getSqrtPriceAtTick(target))), feed.updatedAt());
        _swapToTick(target);
        skip(WINDOW);
        return _quietEpoch(fresh);
    }

    function _answerAt(uint160 s) internal pure returns (uint256) {
        return FullMath.mulDiv(FullMath.mulDiv(s, s, 1 << 96), 1e20, 1 << 96);
    }

    /// @dev The fixture's exact-input swap, returning every log it produced.
    function _swapLogs(bool zeroForOne, uint256 amountIn) internal returns (Vm.Log[] memory) {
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
        return vm.getRecordedLogs();
    }

    function _scoredIn(Vm.Log[] memory logs) internal view returns (bool scored, CuriaHook.Outcome outcome) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(curia) && logs[i].topics[0] == SCORED) {
                scored = true;
                (outcome) = abi.decode(logs[i].data, (CuriaHook.Outcome));
            }
        }
    }

    function _assertMatchesTier(uint8 t) internal view {
        CuriaHook.Tier memory d = _tierDef(t);
        (, uint24 floor, uint24 minFee, uint24 maxFee) = curia.pricing(id);
        (,, uint32 delay,) = curia.governance(id);
        assertEq(_tier(), t, "tier");
        assertEq(minFee, d.minFee, "min fee is the tier's");
        assertEq(maxFee, d.maxFee, "max fee is the tier's");
        assertEq(delay, d.delay, "notice is the tier's");
        assertGe(floor, minFee, "floor inside the range");
        assertLe(floor, maxFee, "floor inside the range");
        CuriaHook.Rails memory r = _mrails();
        assertGe(minFee, r.minFee, "never outside the creator's rails");
        assertLe(maxFee, r.maxFee, "never outside the creator's rails");
        assertGe(delay, r.delay, "never a shorter notice than the rails");
    }

    // ------------------------------------------------------------------------------------------------------------
    // The ladder
    // ------------------------------------------------------------------------------------------------------------

    function test_Mandate_StartsOnProbation() public view {
        _assertMatchesTier(0);
        (, uint24 floor,,) = curia.pricing(id);
        assertEq(floor, 2000, "floor starts at the probation minimum");
        CuriaHook.Mandate memory m = curia.mandate(id);
        assertEq(address(m.feed), address(feed));
        (uint24 tmin, uint24 tmax, uint32 tdelay) = curia.top(id);
        assertEq(tmin, 100);
        assertEq(tmax, 10_000);
        assertEq(tdelay, 1 hours);
    }

    function test_PlainPool_HasNoLadder() public {
        (uint8 tier,,,,,,) = curia.standing(plainId);
        assertEq(tier, 2, "a pool without a mandate is on the creator's rails from the start");
        (,, uint24 minFee, uint24 maxFee) = curia.pricing(plainId);
        assertEq(minFee, 100);
        assertEq(maxFee, 10_000);
        skip(1 days);
        curia.settle(_key(SPACING)); // nothing to score: a no-op
        (tier,,,,,,) = curia.standing(plainId);
        assertEq(tier, 2);
    }

    function test_OnTargetEpochs_Promote_UpToTheRailsAndNoFurther() public {
        assertEq(uint8(_quietEpoch(true)), uint8(CuriaHook.Outcome.OnTarget));
        (, uint16 streak,) = _standing();
        assertEq(streak, 1);
        _assertMatchesTier(0); // one epoch is not enough

        assertEq(uint8(_quietEpoch(true)), uint8(CuriaHook.Outcome.OnTarget));
        _assertMatchesTier(1);
        (, streak,) = _standing();
        assertEq(streak, 0, "the streak restarts on each rung");

        _quietEpoch(true);
        _assertMatchesTier(1);
        _quietEpoch(true);
        _assertMatchesTier(2);

        _quietEpoch(true);
        _quietEpoch(true);
        _assertMatchesTier(2); // the rails are the top
    }

    function test_Timelock_FollowsTheTier() public {
        vm.prank(curator);
        curia.propose(pk, static30, 2000);
        (,, uint40 eta) = curia.proposal(id);
        assertEq(eta, block.timestamp + 1 days, "probation: a day's notice");

        _quietEpoch(true);
        _quietEpoch(true);
        _quietEpoch(true);
        _quietEpoch(true);
        vm.prank(curator);
        curia.propose(pk, static30, 100);
        (,, eta) = curia.proposal(id);
        assertEq(eta, block.timestamp + 1 hours, "on the rails: the creator's notice");
    }

    function test_MissedEpoch_Demotes_AndCancelsWhatWasQueued() public {
        _quietEpoch(true);
        _quietEpoch(true);
        _assertMatchesTier(1);

        StaticFeePolicy cheap = new StaticFeePolicy(1000);
        vm.prank(curator);
        curia.propose(pk, cheap, 1000); // allowed in tier 1, not in probation

        assertEq(uint8(_badEpoch(true)), uint8(CuriaHook.Outcome.Missed), "LPs lost to the arbitrageur");
        _assertMatchesTier(0);
        (,, uint40 eta) = curia.proposal(id);
        assertEq(eta, 0, "the queued change went with the authority");
        skip(1 days);
        vm.expectRevert(CuriaHook.NothingQueued.selector);
        curia.activate(pk);
    }

    function test_Demotion_PullsTheFloorIntoTheNarrowerRange() public {
        for (uint256 i; i < 4; ++i) {
            _quietEpoch(true);
        }
        _assertMatchesTier(2);
        vm.prank(curator);
        curia.raiseFloor(pk, 8000); // legal on the rails, above the established maximum

        _badEpoch(true);
        _assertMatchesTier(1);
        (, uint24 floor,,) = curia.pricing(id);
        assertEq(floor, 7000, "clamped to the established maximum");
        _refresh();
        (uint24 fee,,) = _swap(true, 0.01 ether);
        assertEq(fee, 7000, "and the swap pays it");
    }

    function test_MissedEpoch_OnProbation_StaysOnProbation() public {
        _quietEpoch(true); // streak 1
        assertEq(uint8(_badEpoch(true)), uint8(CuriaHook.Outcome.Missed));
        _assertMatchesTier(0);
        (, uint16 streak,) = _standing();
        assertEq(streak, 0, "a miss resets the streak");
        _quietEpoch(true);
        _assertMatchesTier(0); // needs two in a row again
    }

    // ------------------------------------------------------------------------------------------------------------
    // Epochs that count for nothing
    // ------------------------------------------------------------------------------------------------------------

    function test_EmptyEpoch_CountsForNothing() public {
        _quietEpoch(true); // streak 1
        skip(EPOCH);
        vm.recordLogs();
        curia.settle(pk); // anyone can close it
        (bool scored, CuriaHook.Outcome o) = _scoredIn(vm.getRecordedLogs());
        assertTrue(scored);
        assertEq(uint8(o), uint8(CuriaHook.Outcome.Unscored));
        (, uint16 streak,) = _standing();
        assertEq(streak, 1, "neither helps nor hurts");
        _quietEpoch(true);
        _assertMatchesTier(1);
    }

    function test_ThinEpoch_CountsForNothing() public {
        // From creation: dust trades only, under the $1,000 minimum.
        (,, uint40 start) = _standing();
        uint40 now_ = start;
        while (now_ == start) {
            _refresh();
            _swap(true, 0.00001 ether);
            skip(WINDOW);
            (,, now_) = _standing();
        }
        (, uint16 streak,) = _standing();
        assertEq(streak, 0);
        _assertMatchesTier(0);
    }

    /// @dev A stale feed leaves the epoch unscored, even one in which LPs lost: the hook will not score a record it
    ///      cannot value at the market. It marks at the pool's price meanwhile, so the era scorecard keeps counting.
    function test_StaleFeed_LeavesTheEpochUnscored() public {
        _quietEpoch(true);
        _quietEpoch(true);
        _assertMatchesTier(1);
        feed.set(feed.answer(), block.timestamp - 2 hours); // the feed stops updating; past maxAge from here on

        assertEq(uint8(_badEpoch(false)), uint8(CuriaHook.Outcome.Unscored));
        _assertMatchesTier(1);
    }

    /// @dev Above probation, an epoch without enough flow is a miss: authority has to be justified by flow.
    function test_IdleEpoch_AboveProbation_IsAMiss() public {
        _quietEpoch(true);
        _quietEpoch(true);
        _assertMatchesTier(1);
        skip(EPOCH);
        vm.recordLogs();
        curia.settle(pk);
        (bool scored, CuriaHook.Outcome o) = _scoredIn(vm.getRecordedLogs());
        assertTrue(scored);
        assertEq(uint8(o), uint8(CuriaHook.Outcome.Missed));
        _assertMatchesTier(0);
    }

    /// @dev The dodge this closes: a curator about to miss prices the flow away, so the epoch would be too thin to
    ///      score and they would keep their tier. Only dust trades at the top of their range: they are demoted anyway.
    function test_PricingFlowAway_DoesNotHoldATier() public {
        _quietEpoch(true);
        _quietEpoch(true);
        _assertMatchesTier(1);
        vm.prank(curator);
        curia.raiseFloor(pk, 7000); // the top of the established range: ordinary flow goes elsewhere
        // The first epoch still holds the last real trades, which are marked a couple of windows late and score it.
        // The second has only dust.
        CuriaHook.Outcome last;
        for (uint256 epochs; epochs < 2;) {
            _refresh();
            Vm.Log[] memory logs = _swapLogs(true, 0.00001 ether); // what is left: far under the $1,000 an epoch needs
            skip(WINDOW);
            (bool scored, CuriaHook.Outcome o) = _scoredIn(logs);
            if (scored) {
                last = o;
                ++epochs;
            }
        }
        assertEq(uint8(last), uint8(CuriaHook.Outcome.Missed), "the thin epoch is a miss");
        _assertMatchesTier(0);
        (, uint24 floor,,) = curia.pricing(id);
        assertEq(floor, 4000, "and the floor is pulled back into probation's range");
    }

    // ------------------------------------------------------------------------------------------------------------
    // The mark
    // ------------------------------------------------------------------------------------------------------------

    /// @dev Moving the pool just before its bucket is marked changes nothing: the mark is the market's price.
    function test_BucketsAreMarkedAtTheMarket_NotThePool() public {
        int24 target = _currentTick() - 400;
        _market(TickMath.getSqrtPriceAtTick(target));
        _swapToTick(target); // the arbitrage, in its own bucket
        skip(WINDOW);
        _refresh();
        _swap(true, 0.01 ether); // closes the arbitrage bucket
        (int128 lp0, int128 lp1,,,) = curia.maturingBucket(id);
        _swapToTick(target + 300); // push the pool well away from the market before the mark
        skip(WINDOW);
        _refresh();

        Vm.Log[] memory logs = _swapLogs(true, 0.01 ether); // marks the arbitrage bucket
        int256 v;
        bool atMarket;
        bool found;
        for (uint256 i; i < logs.length && !found; ++i) {
            if (logs[i].emitter == address(curia) && logs[i].topics[0] == MARKED) {
                (v,, atMarket) = abi.decode(logs[i].data, (int256, uint256, bool));
                found = true;
            }
        }
        assertTrue(found && atMarket, "marked at the market");
        assertGt(lp0, 0, "the LPs bought WETH from the arbitrageur");
        uint256 answer = uint256(feed.answer());
        int256 atMkt = int256(lp1) + int256(FullMath.mulDiv(uint256(uint128(lp0)), answer, 1e20));
        assertEq(v, atMkt, "valued at the feed");
        assertLt(v, 0, "the LPs lost to the arbitrage");

        (uint160 poolSqrt,,,) = manager.getSlot0(id);
        int256 atPool = int256(lp1)
            + int256(FullMath.mulDiv(FullMath.mulDiv(uint256(uint128(lp0)), poolSqrt, 1 << 96), poolSqrt, 1 << 96));
        assertGt(atPool, v, "a mark at the pushed pool price would have hidden part of the loss");
    }

    /// @dev Starving the oracle read would leave the epoch unscored, which a curator about to be demoted could use.
    ///      It cannot work: a read only fails for gas when the hook forwards less than its 30k budget, and then the
    ///      63/64 rule leaves the hook under 500 gas to finish with, which is never enough. The explicit guard in
    ///      `_mark` turns that case into a named error instead of relying on it. (Removing the guard leaves both tests
    ///      below passing, which is the point: the property does not depend on it.) Checked on both paths that mark
    ///      a bucket: a swap, and `activate`, which anyone may call.
    function test_StarvingTheOracleRead_NeverMarksOffMarket_Swap() public {
        _refresh();
        _swap(true, 0.01 ether);
        skip(WINDOW);
        _refresh();
        _swap(false, 40e6); // the first bucket is now maturing
        skip(WINDOW);
        _refresh();

        bool succeeded;
        uint256 failed;
        for (uint256 g = 100_000; g < 700_000 && !succeeded; g += 1_000) {
            try this.swapWithGas{gas: g}() returns (bool marked, bool atMarket) {
                assertTrue(marked, "this swap marks a bucket");
                assertTrue(atMarket, "never off-market");
                succeeded = true;
            } catch {
                ++failed;
            }
        }
        assertTrue(succeeded, "the swap goes through with enough gas");
        assertGt(failed, 0, "and the sweep did start below what it needs");
    }

    function test_StarvingTheOracleRead_NeverMarksOffMarket_Activate() public {
        _refresh();
        _swap(true, 0.5 ether); // enough flow for the epoch to count
        skip(WINDOW);
        _refresh();
        _swap(false, 40e6); // the first bucket is now maturing
        vm.prank(curator);
        curia.propose(pk, static30, 2000);
        skip(1 days);
        _refresh();

        bool succeeded;
        uint256 failed;
        for (uint256 g = 30_000; g < 700_000 && !succeeded; g += 500) {
            try this.activateWithGas{gas: g}() returns (bool scored, CuriaHook.Outcome o) {
                assertTrue(scored, "activation scores the finished epoch");
                assertTrue(o != CuriaHook.Outcome.Unscored, "with the bucket valued at the market");
                succeeded = true;
            } catch {
                ++failed;
            }
        }
        assertTrue(succeeded, "activation goes through with enough gas");
        assertGt(failed, 0, "and the sweep did start below what it needs");
    }

    function swapWithGas() external returns (bool marked, bool atMarket) {
        _swap(true, 0.01 ether);
        (,,, bool unscored,, uint128 volume,) = curia.standing(id);
        marked = volume != 0;
        atMarket = !unscored;
    }

    function activateWithGas() external returns (bool scored, CuriaHook.Outcome o) {
        vm.recordLogs();
        curia.activate(pk);
        (scored, o) = _scoredIn(vm.getRecordedLogs());
    }

    // ------------------------------------------------------------------------------------------------------------
    // Curator handoff
    // ------------------------------------------------------------------------------------------------------------

    function test_NewCurator_StartsOnProbation() public {
        _quietEpoch(true);
        _quietEpoch(true);
        _assertMatchesTier(1);
        address next = makeAddr("next");
        vm.prank(curator);
        curia.proposeCurator(pk, next);
        skip(6 hours);
        curia.activateCurator(pk);
        _assertMatchesTier(0);
        (, uint16 streak,) = _standing();
        assertEq(streak, 0);
        vm.prank(next);
        curia.propose(pk, static30, 2000);
        (,, uint40 eta) = curia.proposal(id);
        assertEq(eta, block.timestamp + 1 days, "and on probation's notice");
    }

    // ------------------------------------------------------------------------------------------------------------
    // Creation
    // ------------------------------------------------------------------------------------------------------------

    function test_CreatePoolWithMandate_RejectsALadderThatDoesNotNest() public {
        CuriaHook.Mandate[10] memory bad;
        for (uint256 i; i < 10; ++i) {
            bad[i] = _mandate();
        }
        bad[0].feed = IPriceFeed(makeAddr("no code"));
        bad[1].epoch = WINDOW - 1; // shorter than the scorecard window
        bad[2].promoteAfter = 0;
        bad[3].maxAge = 0;
        bad[4].probation.minFee = 3500; // the fallback (0.30%) must fit the narrowest range
        bad[5].probation.maxFee = 2500;
        bad[6].established.minFee = 2500; // established must contain probation
        bad[7].established.maxFee = 20_000; // and sit inside the rails
        bad[8].probation.delay = 1 hours; // probation's notice must be at least established's
        bad[9].established.delay = 30 minutes; // and established's at least the rails'
        for (uint256 i; i < 10; ++i) {
            vm.expectRevert(CuriaHook.InvalidMandate.selector);
            curia.createPoolWithMandate(
                _key(int24(int256(2 + i))), SQRT_PRICE_4000, _mrails(), bad[i], curator, static30
            );
        }
    }

    // ------------------------------------------------------------------------------------------------------------
    // The property: whatever happens, the curator's range is a tier's, inside the creator's rails, and a promotion
    // follows exactly `promoteAfter` on-target epochs in a row.
    // ------------------------------------------------------------------------------------------------------------

    /// forge-config: default.fuzz.runs = 24
    /// forge-config: ci.fuzz.runs = 128
    function testFuzz_TheLadderNeverLeavesTheRails(uint8 script) public {
        uint8 tier;
        uint16 streak;
        for (uint256 i; i < 7; ++i) {
            bool bad = (script >> i) & 1 == 1;
            // The curator pushes the floor to the top of whatever they hold, so every demotion has to clamp it.
            (, uint24 floor,, uint24 maxFee) = curia.pricing(id);
            if (floor < maxFee) {
                vm.prank(curator);
                curia.raiseFloor(pk, maxFee);
            }
            CuriaHook.Outcome o = bad ? _badEpoch(true) : _quietEpoch(true);
            assertEq(uint8(o), uint8(bad ? CuriaHook.Outcome.Missed : CuriaHook.Outcome.OnTarget), "scored as expected");
            if (bad) {
                streak = 0;
                if (tier > 0) --tier;
            } else if (++streak >= 2 && tier < 2) {
                ++tier;
                streak = 0;
            }
            _assertMatchesTier(tier);
            (, uint16 s,) = _standing();
            assertEq(s, streak, "streak");
        }
    }

    // ------------------------------------------------------------------------------------------------------------
    // The seat: a curator who keeps failing on probation can be replaced by anyone
    // ------------------------------------------------------------------------------------------------------------

    function _standing4() internal view returns (uint8 tier, uint16 streak, uint40 epochStart, uint16 strikes) {
        (tier, streak, epochStart,,,, strikes) = curia.standing(id);
    }

    function _strikes() internal view returns (uint16 k) {
        (,,,,,, k) = curia.standing(id);
    }

    function test_Seat_OpensAfterStrikesOnProbation_AndAnyoneCanClaimIt() public {
        assertFalse(curia.seatOpen(id), "closed at creation");
        assertEq(uint8(_badEpoch(true)), uint8(CuriaHook.Outcome.Missed));
        assertEq(_strikes(), 1);
        assertFalse(curia.seatOpen(id), "one strike is not enough");

        vm.prank(curator);
        curia.propose(pk, static30, 2000); // something scheduled, to be swept away
        // Stage the second losing epoch, then score it ourselves so its logs can be read.
        int24 target = _currentTick() + 400;
        _market(TickMath.getSqrtPriceAtTick(target));
        _swapToTick(target);
        skip(WINDOW);
        (,, uint40 start,) = _standing4();
        Vm.Log[] memory logs;
        while (true) {
            _refresh();
            logs = _swapLogs(false, 2_000e6);
            skip(WINDOW);
            (,, uint40 now_,) = _standing4();
            if (now_ != start) break;
        }
        bool opened;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(curia) && logs[i].topics[0] == CuriaHook.SeatOpened.selector) opened = true;
        }
        assertTrue(opened, "SeatOpened is emitted when the last strike lands");
        assertEq(_strikes(), 2);
        assertTrue(curia.seatOpen(id), "two strikes open the seat");

        address newcomer = makeAddr("newcomer");
        vm.expectEmit(true, true, true, false, address(curia));
        emit CuriaHook.SeatClaimed(id, curator, newcomer);
        vm.prank(newcomer);
        curia.claimSeat(pk);

        (address cur,,,) = curia.governance(id);
        assertEq(cur, newcomer, "the seat changed hands");
        (,, uint40 eta) = curia.proposal(id);
        assertEq(eta, 0, "the old curator's plan went with them");
        _assertMatchesTier(0);
        assertEq(_strikes(), 0, "a fresh start");
        assertFalse(curia.seatOpen(id));

        vm.prank(curator);
        vm.expectRevert(CuriaHook.NotCurator.selector);
        curia.propose(pk, static30, 2000);
        vm.prank(newcomer);
        curia.propose(pk, static30, 2000); // the newcomer curates, on probation's terms
    }

    function test_Seat_CannotBeClaimedWhileTheCuratorIsFine() public {
        vm.prank(makeAddr("opportunist"));
        vm.expectRevert(CuriaHook.SeatNotOpen.selector);
        curia.claimSeat(pk);
    }

    /// @dev Strikes are cleared only by climbing out of probation, so a lucky period between losses doesn't save the seat.
    function test_Seat_AGoodPeriodBetweenLossesDoesNotClearStrikes() public {
        _badEpoch(true);
        _quietEpoch(true);
        assertEq(_strikes(), 1, "a single good period keeps the strike");
        _badEpoch(true);
        assertTrue(curia.seatOpen(id));
    }

    function test_Seat_ClimbingOutOfProbationClearsStrikes() public {
        _badEpoch(true);
        assertEq(_strikes(), 1);
        _quietEpoch(true);
        _quietEpoch(true);
        _assertMatchesTier(1);
        assertEq(_strikes(), 0, "promotion wipes the slate");
        _badEpoch(true); // straight back to probation: one strike, not two
        _assertMatchesTier(0);
        assertEq(_strikes(), 1);
        assertFalse(curia.seatOpen(id));
    }

    function test_Seat_TheFailingCuratorCannotReclaimItWithTheSameWallet() public {
        _badEpoch(true);
        _badEpoch(true);
        assertTrue(curia.seatOpen(id));
        vm.prank(curator);
        vm.expectRevert(CuriaHook.SeatNotOpen.selector);
        curia.claimSeat(pk);
    }

    /// @dev A pool whose curator renounced stays frozen: losses never hand it to a stranger.
    function test_Seat_AFrozenPoolNeverOpens() public {
        vm.prank(curator);
        curia.proposeCurator(pk, address(0));
        skip(1 days);
        curia.activateCurator(pk);
        _badEpoch(true);
        _badEpoch(true);
        assertEq(_strikes(), 2);
        assertFalse(curia.seatOpen(id), "renounced means frozen");
        vm.prank(makeAddr("opportunist"));
        vm.expectRevert(CuriaHook.SeatNotOpen.selector);
        curia.claimSeat(pk);
    }

    function test_Seat_NeverOpensWhereTheCreatorChoseNever() public {
        CuriaHook.Mandate memory m = _mandate();
        m.seatAfter = 0;
        PoolKey memory k = _key(7);
        PoolId other = curia.createPoolWithMandate(k, SQRT_PRICE_4000, _mrails(), m, curator, static30);
        assertFalse(curia.seatOpen(other));
        vm.expectRevert(CuriaHook.SeatNotOpen.selector);
        curia.claimSeat(k);
        assertFalse(curia.seatOpen(plainId), "a pool without a mandate has no seat to lose");
    }
}
