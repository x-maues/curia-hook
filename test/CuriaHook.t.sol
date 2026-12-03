// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Vm} from "forge-std/Vm.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {CuriaHook} from "../src/CuriaHook.sol";
import {IFeePolicy} from "../src/interfaces/IFeePolicy.sol";
import {StaticFeePolicy} from "../src/policies/StaticFeePolicy.sol";
import {MomentumPolicy} from "../src/policies/MomentumPolicy.sol";
import {CuriaFixture} from "./utils/CuriaFixture.sol";
import "./mocks/Policies.sol";

contract CuriaHookTest is CuriaFixture {
    using StateLibrary for IPoolManager;

    // ------------------------------------------------------------------------------------------------------------
    // Creation
    // ------------------------------------------------------------------------------------------------------------

    function test_CreatePool_FixesRailsAndOpensTheFirstEra() public view {
        (IFeePolicy policy, uint24 floor, uint24 minFee, uint24 maxFee) = curia.pricing(id);
        assertEq(address(policy), address(static30));
        assertEq(floor, 100, "floor starts at the minimum");
        assertEq((minFee), 100);
        assertEq(maxFee, 10_000);
        (address cur, uint24 fallbackFee, uint32 delay, uint32 window) = curia.governance(id);
        assertEq(cur, curator);
        assertEq(fallbackFee, 3000);
        assertEq(delay, 1 days);
        assertEq(window, 5 minutes);
        assertEq(curia.eraCount(id), 1);
        (,,, uint24 storedFee) = manager.getSlot0(id);
        assertEq(storedFee, 3000, "stored fee shows the fallback to quoters");
    }

    function test_DirectInitialize_IsRejected() public {
        PoolKey memory k = _key(60);
        vm.expectRevert();
        manager.initialize(k, SQRT_PRICE_4000);
    }

    function test_CreatePool_RejectsAStaticFeeKey() public {
        PoolKey memory k = _key(60);
        k.fee = 3000;
        vm.expectRevert(CuriaHook.NotDynamicFee.selector);
        curia.createPool(k, SQRT_PRICE_4000, _rails(), curator, static30);
    }

    function test_CreatePool_RejectsAnotherHooksKey() public {
        PoolKey memory k = _key(60);
        k.hooks = IHooks(address(0));
        vm.expectRevert(CuriaHook.WrongHook.selector);
        curia.createPool(k, SQRT_PRICE_4000, _rails(), curator, static30);
    }

    function test_CreatePool_RejectsBadRails() public {
        CuriaHook.Rails[6] memory bad;
        for (uint256 i; i < 6; ++i) {
            bad[i] = _rails();
        }
        bad[0].fallbackFee = 50; // below min
        bad[1].fallbackFee = 20_000; // above max
        bad[2].maxFee = 200_000; // above the 10% ceiling
        bad[3].delay = 1 minutes; // too short to react to
        bad[4].window = 10 seconds;
        bad[5].window = 2 days;
        for (uint256 i; i < 6; ++i) {
            vm.expectRevert(CuriaHook.InvalidRails.selector);
            curia.createPool(_key(int24(int256(20 + i))), SQRT_PRICE_4000, bad[i], curator, static30);
        }
    }

    function test_CreatePool_RejectsAPolicyWithNoCode() public {
        vm.expectRevert(CuriaHook.InvalidPolicy.selector);
        curia.createPool(_key(60), SQRT_PRICE_4000, _rails(), curator, IFeePolicy(makeAddr("eoa")));
    }

    /// @dev The safety claim, checked against the address itself: no flag that could move a token or touch liquidity.
    function test_Permissions_CannotTouchFunds() public view {
        Hooks.Permissions memory p = curia.getHookPermissions();
        assertTrue(p.beforeInitialize && p.beforeSwap && p.afterSwap);
        assertFalse(p.beforeSwapReturnDelta || p.afterSwapReturnDelta);
        assertFalse(p.afterAddLiquidityReturnDelta || p.afterRemoveLiquidityReturnDelta);
        assertFalse(p.beforeAddLiquidity || p.afterAddLiquidity || p.beforeRemoveLiquidity || p.afterRemoveLiquidity);
        assertFalse(p.beforeDonate || p.afterDonate || p.afterInitialize);
        assertEq(uint160(address(curia)) & Hooks.ALL_HOOK_MASK, FLAGS, "address bits are exactly these permissions");
    }

    // ------------------------------------------------------------------------------------------------------------
    // Pricing
    // ------------------------------------------------------------------------------------------------------------

    function test_Swap_ChargesThePolicyFee() public {
        (uint24 fee,,) = _swap(true, 1 ether);
        assertEq(fee, 3000);
        (fee,,) = _swap(false, 4_000e6);
        assertEq(fee, 3000);
    }

    function test_Fee_IsHeldBetweenTheFloorAndTheCap() public {
        SettablePolicy p = new SettablePolicy(50_000);
        _proposeAndActivate(p, 500);
        (uint24 fee,,) = _swap(true, 1 ether);
        assertEq(fee, 10_000, "capped at maxFee");
        p.set(0);
        (fee,,) = _swap(true, 1 ether);
        assertEq(fee, 500, "raised to the floor");
        p.set(1234);
        (fee,,) = _swap(true, 1 ether);
        assertEq(fee, 1234);
    }

    function test_Quote_MatchesWhatTheSwapPays() public {
        _proposeAndActivate(_momentum(), 100);
        _swapToTick(_tick(-120));
        uint24 quoted = curia.quote(pk, true, -1 ether);
        (uint24 fee,,) = _swap(true, 1 ether);
        assertEq(fee, quoted);
        assertGt(fee, 500, "a sell into a falling market pays the momentum premium");
    }

    function test_PolicyState_IsHeldByTheHookBetweenSwaps() public {
        SettablePolicy p = new SettablePolicy(1000);
        _proposeAndActivate(p, 100);
        for (uint256 i; i < 3; ++i) {
            _swap(i % 2 == 0, 0.1 ether);
        }
        assertEq(uint256(curia.policyState(id)), 3, "the policy saw its own count back every swap");
    }

    function test_NewPolicy_StartsWithACleanState_SamePolicyKeepsIt() public {
        SettablePolicy p = new SettablePolicy(1000);
        _proposeAndActivate(p, 100);
        _swap(true, 0.1 ether);
        _proposeAndActivate(p, 200); // floor-only change
        assertEq(uint256(curia.policyState(id)), 1, "kept");
        _proposeAndActivate(new SettablePolicy(1000), 200);
        assertEq(uint256(curia.policyState(id)), 0, "cleared");
    }

    // ------------------------------------------------------------------------------------------------------------
    // A broken or hostile policy cannot stop the pool, only fall back to the creator's fee
    // ------------------------------------------------------------------------------------------------------------

    function test_RevertingPolicy_ChargesTheFallback() public {
        _assertFallsBack(new RevertingPolicy());
    }

    function test_GasBurningPolicy_ChargesTheFallback() public {
        _assertFallsBack(new GasBurnerPolicy());
    }

    function test_ShortReturn_ChargesTheFallback() public {
        _assertFallsBack(IFeePolicy(address(new ShortReturnPolicy())));
    }

    function test_FeeThatIsNotAUint24_ChargesTheFallback() public {
        _assertFallsBack(new SettablePolicy(1 << 24));
    }

    function test_PolicyThatTriesToWrite_ChargesTheFallback() public {
        WriterPolicy w = new WriterPolicy();
        _assertFallsBack(IFeePolicy(address(w)));
        assertEq(w.writes(), 0);
    }

    function test_PolicyCannotReenterTheHook() public {
        ReentrantPolicy r = new ReentrantPolicy(address(curia), pk);
        _proposeAndActivate(r, 100);
        (uint24 fee,,) = _swap(true, 1 ether);
        assertEq(fee, 9000, "the nested call failed, so the policy priced it as such");
    }

    /// @dev A megabyte of return data costs nothing: only two words are copied.
    function test_ReturnBomb_IsIgnored() public {
        _proposeAndActivate(IFeePolicy(address(new ReturnBombPolicy())), 100);
        uint256 before = gasleft();
        (uint24 fee,,) = _swap(true, 1 ether);
        uint256 used = before - gasleft();
        assertTrue(fee == 500 || fee == 3000, "either reading is safe");
        assertLt(used, 400_000);
    }

    function test_LPs_CanAlwaysLeave_EvenWithABrokenPolicy() public {
        uint256 tokenId = lpm.nextTokenId();
        mint(_cfg(-600, 600), 1e15, address(this), "");
        _proposeAndActivate(new GasBurnerPolicy(), 100);
        _swap(true, 1 ether);
        decreaseLiquidity(tokenId, _cfg(-600, 600), 5e14, "");
        burn(tokenId, _cfg(-600, 600), "");
        assertEq(
            manager.getPositionLiquidity(
                id, keccak256(abi.encodePacked(address(lpm), _tick(-600), _tick(600), bytes32(tokenId)))
            ),
            0
        );
    }

    /// @dev The griefing a gas cap invites: send a swap with just too little gas for the policy, so it fails and the
    ///      swap pays the (cheaper) fallback. Across every gas limit, a swap either reverts or pays the policy's fee.
    function test_StarvingGas_NeverBuysTheFallbackFee() public {
        _proposeAndActivate(new GasHungryPolicy(9000, 40_000), 100);
        uint256 succeeded;
        for (uint256 g = 120_000; g < 400_000; g += 2_500) {
            try this.swapWithGas{gas: g}() returns (uint24 fee) {
                assertEq(fee, 9000, "never the fallback");
                ++succeeded;
            } catch {}
        }
        assertGt(succeeded, 0, "and the swap does go through with enough gas");
    }

    function swapWithGas() external returns (uint24 fee) {
        (fee,,) = _swap(true, 0.01 ether);
    }

    // ------------------------------------------------------------------------------------------------------------
    // Curation
    // ------------------------------------------------------------------------------------------------------------

    function test_Propose_OnlyTheCurator() public {
        vm.expectRevert(CuriaHook.NotCurator.selector);
        curia.propose(pk, static30, 100);
    }

    function test_Propose_FloorMustBeInsideTheRails() public {
        vm.startPrank(curator);
        vm.expectRevert(CuriaHook.InvalidFloor.selector);
        curia.propose(pk, static30, 99);
        vm.expectRevert(CuriaHook.InvalidFloor.selector);
        curia.propose(pk, static30, 10_001);
        vm.stopPrank();
    }

    function test_Activate_WaitsForTheTimelock_ThenAnyoneCanRunIt() public {
        StaticFeePolicy cheap = new StaticFeePolicy(500);
        _propose(cheap, 100);
        vm.expectRevert(abi.encodeWithSelector(CuriaHook.TooEarly.selector, uint40(block.timestamp + 1 days)));
        curia.activate(pk);
        (uint24 fee,,) = _swap(true, 1 ether);
        assertEq(fee, 3000, "the old policy prices everything until then");

        skip(1 days);
        vm.prank(makeAddr("anyone"));
        curia.activate(pk);
        (fee,,) = _swap(true, 1 ether);
        assertEq(fee, 500);
        assertEq(curia.eraCount(id), 2);
        vm.expectRevert(CuriaHook.NothingQueued.selector);
        curia.activate(pk);
    }

    function test_Reproposing_RestartsTheClock() public {
        _propose(new StaticFeePolicy(500), 100);
        skip(23 hours);
        _propose(new StaticFeePolicy(400), 100);
        skip(2 hours);
        vm.expectRevert();
        curia.activate(pk);
    }

    function test_Cancel() public {
        _propose(new StaticFeePolicy(500), 100);
        vm.prank(curator);
        curia.cancel(pk);
        skip(1 days);
        vm.expectRevert(CuriaHook.NothingQueued.selector);
        curia.activate(pk);
    }

    function test_RaiseFloor_IsImmediate() public {
        vm.prank(curator);
        curia.raiseFloor(pk, 8000);
        _proposeAndActivate(static30, 8000);
        (uint24 fee,,) = _swap(true, 1 ether);
        assertEq(fee, 8000, "0.30% policy, held up to the raised floor");
    }

    function test_RaiseFloor_ProtectsAtOnce() public {
        vm.prank(curator);
        curia.raiseFloor(pk, 8000);
        (uint24 fee,,) = _swap(true, 1 ether);
        assertEq(fee, 8000);
    }

    /// @dev The fallback is not an escape from the floor: a failing policy under a raised floor pays the floor.
    function test_FailingPolicy_UnderARaisedFloor_PaysTheFloor() public {
        RevertingPolicy bad = new RevertingPolicy();
        _proposeAndActivate(bad, 100);
        vm.prank(curator);
        curia.raiseFloor(pk, 6000);
        vm.expectEmit(true, false, false, true, address(curia));
        emit CuriaHook.PolicyFailed(id, bad);
        (uint24 fee,,) = _swap(true, 1 ether);
        assertEq(fee, 6000, "fallback 3000 is held to the floor");
    }

    function test_RaiseFloor_CannotLowerOrExceedTheCap() public {
        vm.startPrank(curator);
        curia.raiseFloor(pk, 2000);
        vm.expectRevert(CuriaHook.InvalidFloor.selector);
        curia.raiseFloor(pk, 1000);
        vm.expectRevert(CuriaHook.InvalidFloor.selector);
        curia.raiseFloor(pk, 10_001);
        vm.stopPrank();
        vm.expectRevert(CuriaHook.NotCurator.selector);
        curia.raiseFloor(pk, 5000);
    }

    /// @dev An emergency must not be undone by something queued before it.
    function test_RaiseFloor_CancelsAQueuedLoosening() public {
        _propose(new StaticFeePolicy(100), 100);
        vm.prank(curator);
        curia.raiseFloor(pk, 5000);
        skip(1 days);
        vm.expectRevert(CuriaHook.NothingQueued.selector);
        curia.activate(pk);
        (uint24 fee,,) = _swap(true, 1 ether);
        assertEq(fee, 5000);
    }

    function test_LoweringTheFloor_WaitsForTheTimelock() public {
        vm.prank(curator);
        curia.raiseFloor(pk, 5000);
        _propose(static30, 100);
        (uint24 fee,,) = _swap(true, 1 ether);
        assertEq(fee, 5000);
        skip(1 days);
        curia.activate(pk);
        (fee,,) = _swap(true, 1 ether);
        assertEq(fee, 3000);
    }

    function test_CuratorHandoff_IsTimelocked() public {
        address next = makeAddr("next");
        vm.prank(curator);
        curia.proposeCurator(pk, next);
        vm.expectRevert();
        curia.activateCurator(pk);
        skip(1 days);
        curia.activateCurator(pk);
        (address cur,,,) = curia.governance(id);
        assertEq(cur, next);
        vm.expectRevert(CuriaHook.NotCurator.selector);
        vm.prank(curator);
        curia.propose(pk, static30, 100);
    }

    function test_HandingCurationToNobody_FreezesThePool() public {
        vm.prank(curator);
        curia.proposeCurator(pk, address(0));
        skip(1 days);
        curia.activateCurator(pk);
        vm.prank(address(0));
        vm.expectRevert(CuriaHook.NotCurator.selector);
        curia.propose(pk, static30, 100);
        vm.expectRevert(CuriaHook.NotCurator.selector);
        curia.raiseFloor(pk, 5000);
    }

    function test_Curation_OnAnUnknownPool() public {
        PoolKey memory k = _key(60);
        vm.expectRevert(CuriaHook.UnknownPool.selector);
        curia.propose(k, static30, 100);
        vm.expectRevert(CuriaHook.UnknownPool.selector);
        curia.quote(k, true, -1);
    }

    // ------------------------------------------------------------------------------------------------------------
    // Fuzz
    // ------------------------------------------------------------------------------------------------------------

    function testFuzz_ChargedFee_IsAlwaysTheClampedPolicyFee(uint256 policyFee, uint24 floor, bool zeroForOne) public {
        policyFee = bound(policyFee, 0, type(uint24).max);
        floor = uint24(bound(floor, 100, 10_000));
        SettablePolicy p = new SettablePolicy(policyFee);
        _proposeAndActivate(p, floor);
        (uint24 fee,,) = _swap(zeroForOne, zeroForOne ? 0.5 ether : 2_000e6);
        uint256 expected = policyFee < floor ? floor : policyFee > 10_000 ? 10_000 : policyFee;
        assertEq(fee, expected);
    }

    // ------------------------------------------------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------------------------------------------------

    function _momentum() internal returns (MomentumPolicy) {
        return new MomentumPolicy(
            MomentumPolicy.Params({
                baseFee: 500,
                perTick: 30,
                maxPremium: 3000,
                reversePerTick: 0,
                maxReverse: 0,
                threshold: 5,
                halfLife: 60
            })
        );
    }

    function _assertFallsBack(IFeePolicy policy) internal {
        _proposeAndActivate(policy, 100);
        vm.expectEmit(true, false, false, true, address(curia));
        emit CuriaHook.PolicyFailed(id, policy);
        (uint24 fee,,) = _swap(true, 1 ether);
        assertEq(fee, 3000, "fallback fee");
    }
}
