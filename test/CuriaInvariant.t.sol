// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {console2} from "forge-std/console2.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {SwapParams, ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {PoolModifyLiquidityTest} from "@uniswap/v4-core/src/test/PoolModifyLiquidityTest.sol";
import {CuriaHook} from "../src/CuriaHook.sol";
import {IFeePolicy} from "../src/interfaces/IFeePolicy.sol";
import {StaticFeePolicy} from "../src/policies/StaticFeePolicy.sol";
import {MomentumPolicy} from "../src/policies/MomentumPolicy.sol";
import {PegPolicy} from "../src/policies/PegPolicy.sol";
import {CuriaFixture} from "./utils/CuriaFixture.sol";
import {SettablePolicy, RevertingPolicy, GasBurnerPolicy, ReturnBombPolicy} from "./mocks/Policies.sol";

/// @notice Drives one curated pool with a curator who keeps changing policy (well-behaved and hostile ones), swappers,
///         an arbitrageur, LPs coming and going, and time passing.
contract Handler is Test {
    using StateLibrary for IPoolManager;

    bytes32 constant SWAP_EVENT = keccak256("Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)");

    CuriaHook immutable curia;
    IPoolManager immutable manager;
    PoolSwapTest immutable router;
    PoolModifyLiquidityTest immutable lpRouter;
    PoolKey key;
    PoolId id;
    address immutable curator;
    int24 immutable startTick;
    IFeePolicy[] policies;
    SettablePolicy settable;

    // ghosts
    uint256 public swaps;
    uint256 public feeViolations;
    uint256 public earlyActivations;
    uint256 public lpExitFailures;
    uint256 public activations;
    uint256 public floorRaises;
    uint256 public lpExits;
    mapping(uint256 => uint256) public volumeByEra;
    mapping(uint256 => uint256) public swapsByEra;
    uint256[] openSalts;
    uint256 nextSalt = 1;

    constructor(
        CuriaHook curia_,
        IPoolManager manager_,
        PoolSwapTest router_,
        PoolModifyLiquidityTest lpRouter_,
        PoolKey memory key_,
        address curator_
    ) {
        curia = curia_;
        manager = manager_;
        router = router_;
        lpRouter = lpRouter_;
        key = key_;
        id = key_.toId();
        curator = curator_;
        (, startTick,,) = manager_.getSlot0(id);
        settable = new SettablePolicy(2000);
        policies.push(new StaticFeePolicy(3000));
        policies.push(new StaticFeePolicy(100));
        policies.push(new MomentumPolicy(MomentumPolicy.Params(500, 30, 3000, -5, 200, 5, 60)));
        policies.push(new PegPolicy(startTick, 300, 20, 5000, 10));
        policies.push(settable);
        policies.push(new RevertingPolicy());
        policies.push(new GasBurnerPolicy());
        policies.push(IFeePolicy(address(new ReturnBombPolicy())));
        address[2] memory tokens = [address(0x10000), address(0x20000)];
        for (uint256 i; i < 2; ++i) {
            MockERC20(tokens[i]).approve(address(router_), type(uint256).max);
            MockERC20(tokens[i]).approve(address(lpRouter_), type(uint256).max);
        }
    }

    function swap(bool zeroForOne, uint256 amount) external {
        amount = zeroForOne ? bound(amount, 1e12, 20 ether) : bound(amount, 1e4, 80_000e6);
        _swap(zeroForOne, -int256(amount), zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1);
    }

    /// @dev Keeps the price near where the liquidity is, the way arbitrage keeps a real pool near the market.
    function arbitrage() external {
        // Compare prices, not ticks: a price sitting exactly on a boundary reports the tick below it.
        (uint160 price,,,) = manager.getSlot0(id);
        uint160 target = TickMath.getSqrtPriceAtTick(startTick);
        if (price == target) return;
        bool zeroForOne = price > target;
        _swap(zeroForOne, zeroForOne ? -int256(1_000 ether) : -int256(5_000_000e6), target);
    }

    function _swap(bool zeroForOne, int256 amount, uint160 limit) internal {
        (, uint24 floor,, uint24 maxFee) = curia.pricing(id);
        uint256 era = curia.eraCount(id) - 1;
        vm.recordLogs();
        router.swap(key, SwapParams(zeroForOne, amount, limit), PoolSwapTest.TestSettings(false, false), "");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] != SWAP_EVENT) continue;
            (, int128 d1,,,, uint24 fee) = abi.decode(logs[i].data, (int128, int128, uint160, uint128, int24, uint24));
            if (fee < floor || fee > maxFee) ++feeViolations;
            volumeByEra[era] += d1 < 0 ? uint256(uint128(-d1)) : uint256(uint128(d1));
            ++swapsByEra[era];
            ++swaps;
        }
    }

    function propose(uint256 which, uint24 floor, uint256 settableFee) external {
        IFeePolicy p = policies[which % policies.length];
        settable.set(bound(settableFee, 0, 1 << 30));
        floor = uint24(bound(floor, 100, 10_000));
        vm.prank(curator);
        curia.propose(key, p, floor);
    }

    function activate() external {
        (,, uint40 eta) = curia.proposal(id);
        if (eta == 0) return;
        if (block.timestamp < eta) {
            vm.expectRevert(abi.encodeWithSelector(CuriaHook.TooEarly.selector, eta));
            curia.activate(key);
            return;
        }
        curia.activate(key);
        if (block.timestamp < eta) ++earlyActivations;
        ++activations;
    }

    function raiseFloor(uint24 floor) external {
        (, uint24 current,, uint24 maxFee) = curia.pricing(id);
        if (current >= maxFee) return;
        floor = uint24(bound(floor, current + 1, maxFee));
        vm.prank(curator);
        curia.raiseFloor(key, floor);
        ++floorRaises;
    }

    function cancel() external {
        (,, uint40 eta) = curia.proposal(id);
        if (eta == 0) return;
        vm.prank(curator);
        curia.cancel(key);
    }

    function warp(uint256 dt) external {
        skip(bound(dt, 1, 6 hours));
    }

    function addLiquidity(int24 lowerOffset, uint24 width, uint256 liquidity) external {
        int24 lower = ((startTick + int24(bound(lowerOffset, -2400, 2400))) / 60) * 60;
        int24 upper = lower + 60 + int24(uint24(bound(width, 0, 40))) * 60;
        liquidity = bound(liquidity, 1e12, 1e15);
        uint256 salt = nextSalt++;
        lpRouter.modifyLiquidity(key, ModifyLiquidityParams(lower, upper, int256(liquidity), bytes32(salt)), "");
        openSalts.push(salt);
        _ranges[salt] = Range(lower, upper, liquidity);
    }

    /// @dev Whatever the curator has done, an LP gets out.
    function removeLiquidity(uint256 which) external {
        if (openSalts.length == 0) return;
        uint256 i = which % openSalts.length;
        uint256 salt = openSalts[i];
        Range memory r = _ranges[salt];
        try lpRouter.modifyLiquidity(
            key, ModifyLiquidityParams(r.lower, r.upper, -int256(r.liquidity), bytes32(salt)), ""
        ) {
            ++lpExits;
        } catch {
            ++lpExitFailures;
        }
        openSalts[i] = openSalts[openSalts.length - 1];
        openSalts.pop();
    }

    struct Range {
        int24 lower;
        int24 upper;
        uint256 liquidity;
    }

    mapping(uint256 => Range) _ranges;
}

contract CuriaInvariantTest is CuriaFixture {
    using StateLibrary for IPoolManager;

    Handler internal handler;

    function setUp() public override {
        super.setUp();
        CuriaHook.Rails memory r = _rails();
        r.delay = 10 minutes; // short enough that the campaign activates things
        pk = _key(60);
        id = curia.createPool(pk, SQRT_PRICE_4000, r, curator, static30);
        (, startTick,,) = manager.getSlot0(id);
        modifyLiquidityRouter.modifyLiquidity(
            pk, ModifyLiquidityParams(((startTick - 3000) / 60) * 60, ((startTick + 3000) / 60) * 60, 6e16, 0), ""
        );
        handler = new Handler(curia, manager, swapRouter, modifyLiquidityRouter, pk, curator);
        MockERC20(WETH).mint(address(handler), 1_000_000 ether);
        MockERC20(USDC).mint(address(handler), 10_000_000_000e6);
        targetContract(address(handler));
    }

    function invariant_EverySwapPaysAFeeInsideTheRails() public view {
        assertEq(handler.feeViolations(), 0);
    }

    function invariant_NothingActivatesBeforeItsTimelock() public view {
        assertEq(handler.earlyActivations(), 0);
    }

    function invariant_LPsAreNeverBlocked() public view {
        assertEq(handler.lpExitFailures(), 0);
    }

    function invariant_FloorStaysInsideTheRails() public view {
        (, uint24 floor, uint24 minFee, uint24 maxFee) = curia.pricing(id);
        assertGe(floor, minFee);
        assertLe(floor, maxFee);
    }

    /// @dev The scorecard's books match an independent count, era by era.
    function invariant_ScorecardVolumeMatchesTheSwaps() public view {
        CuriaHook.Era[] memory e = curia.eras(id);
        uint256 total;
        for (uint256 i; i < e.length; ++i) {
            assertEq(e[i].volume, handler.volumeByEra(i));
            assertEq(e[i].swaps, handler.swapsByEra(i));
            total += e[i].swaps;
        }
        assertEq(total, handler.swaps());
    }

    function afterInvariant() external view {
        console2.log("swaps", handler.swaps());
        console2.log("activations", handler.activations());
        console2.log("floor raises", handler.floorRaises());
        console2.log("LP exits", handler.lpExits());
    }
}
