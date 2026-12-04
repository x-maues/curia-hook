// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test, Vm} from "forge-std/Test.sol";
import {console2} from "forge-std/console2.sol";
import {IERC20} from "forge-std/interfaces/IERC20.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {CuriaHook} from "../src/CuriaHook.sol";
import {IFeePolicy} from "../src/interfaces/IFeePolicy.sol";
import {GasBurnerPolicy, GasHungryPolicy, RevertingPolicy} from "./mocks/Policies.sol";

/// @notice The adversaries, run against the deployed hook and pool on a fork of Unichain Sepolia.
///         Skipped unless UNICHAIN_SEPOLIA_RPC is set, so `forge test` stays offline.
///
///   UNICHAIN_SEPOLIA_RPC=https://sepolia.unichain.org forge test --match-contract LiveAttacks -vv
contract LiveAttacks is Test {
    bytes32 constant SWAP_EVENT = keccak256("Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)");

    CuriaHook curia;
    PoolSwapTest router;
    PoolKey key;
    address curator;
    uint24 fallbackFee;

    function setUp() public {
        string memory rpc = vm.envOr("UNICHAIN_SEPOLIA_RPC", string(""));
        if (bytes(rpc).length == 0) {
            vm.skip(true);
            return;
        }
        vm.createSelectFork(rpc);
        string memory json = vm.readFile("deployments/1301.json");
        curia = CuriaHook(vm.parseJsonAddress(json, ".hook"));
        router = PoolSwapTest(vm.parseJsonAddress(json, ".swapRouter"));
        address weth = vm.parseJsonAddress(json, ".weth");
        address usdc = vm.parseJsonAddress(json, ".usdc");
        key = PoolKey(
            Currency.wrap(weth),
            Currency.wrap(usdc),
            uint24(vm.parseJsonUint(json, ".fee")),
            int24(vm.parseJsonInt(json, ".tickSpacing")),
            IHooks(address(curia))
        );
        (curator, fallbackFee,,) = curia.governance(key.toId());
        deal(weth, address(this), 1 ether);
        deal(usdc, address(this), 10_000e6);
        IERC20(weth).approve(address(router), type(uint256).max);
        IERC20(usdc).approve(address(router), type(uint256).max);
    }

    /// The address is the permission list. None of the four return-delta flags is set, so nothing can make this hook
    /// take or move a token: not the curator, not a policy, not an upgrade (there is none).
    function test_Live_DeployedHookCannotTouchFunds() public view {
        uint160 bits = uint160(address(curia)) & Hooks.ALL_HOOK_MASK;
        assertEq(bits, Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG);
        console2.log("hook permissions: beforeInitialize, beforeSwap, afterSwap; no return deltas");
    }

    function test_Live_StrangerCannotCurate() public {
        IFeePolicy bad = new RevertingPolicy();
        vm.startPrank(makeAddr("stranger"));
        vm.expectRevert(CuriaHook.NotCurator.selector);
        curia.propose(key, bad, 100);
        vm.expectRevert(CuriaHook.NotCurator.selector);
        curia.raiseFloor(key, 9000);
        vm.stopPrank();
        console2.log("stranger: propose and raiseFloor both revert NotCurator");
    }

    function test_Live_CuratorCannotSkipTheNotice() public {
        IFeePolicy bad = new RevertingPolicy();
        (, uint24 floor,,) = curia.pricing(key.toId());
        vm.prank(curator);
        curia.propose(key, bad, floor);
        (,, uint40 eta) = curia.proposal(key.toId());
        vm.expectRevert(abi.encodeWithSelector(CuriaHook.TooEarly.selector, eta));
        curia.activate(key);
        console2.log("curator: a change cannot apply before its notice period");
    }

    function test_Live_CuratorCannotLeaveTheRails() public {
        (,, uint24 minFee, uint24 maxFee) = curia.pricing(key.toId());
        IFeePolicy bad = new RevertingPolicy();
        vm.startPrank(curator);
        vm.expectRevert(CuriaHook.InvalidFloor.selector);
        curia.raiseFloor(key, maxFee + 1);
        vm.expectRevert(CuriaHook.InvalidFloor.selector);
        curia.propose(key, bad, minFee == 0 ? maxFee + 1 : minFee - 1);
        vm.stopPrank();
        console2.log("curator: fee floor outside their current range reverts InvalidFloor", minFee, maxFee);
    }

    /// A policy that burns all its gas does not stop the pool. The swap completes at the creator's fallback fee.
    function test_Live_HostilePolicyCannotStopThePool() public {
        IFeePolicy bad = new GasBurnerPolicy();
        _install(bad);
        vm.expectEmit(true, false, false, true, address(curia));
        emit CuriaHook.PolicyFailed(key.toId(), bad);
        uint24 fee = _swap();
        assertEq(fee, fallbackFee);
        console2.log("gas-burning policy: swap completed at the fallback fee", fee);
    }

    /// A failing policy is not a way under the floor.
    function test_Live_FailingPolicyCannotDuckTheFloor() public {
        _install(new RevertingPolicy());
        (,,, uint24 maxFee) = curia.pricing(key.toId());
        vm.prank(curator);
        curia.raiseFloor(key, maxFee); // the top of the curator's current range, above the fallback
        uint24 fee = _swap();
        assertEq(fee, maxFee);
        console2.log("reverting policy under a raised floor: charged the floor", fee);
    }

    /// A swapper who sends just too little gas for the policy does not get the fallback fee. The hook reverts instead.
    function test_Live_GasStarvedSwapCannotBuyTheFallback() public {
        (,,, uint24 maxFee) = curia.pricing(key.toId());
        assertTrue(maxFee != fallbackFee);
        _install(new GasHungryPolicy(maxFee, 40_000));
        uint256 ok;
        uint256 rejected;
        for (uint256 g = 120_000; g < 400_000; g += 2_500) {
            try this.swapWithGas{gas: g}() returns (uint24 fee) {
                assertEq(fee, maxFee, "never the fallback");
                ++ok;
            } catch {
                ++rejected;
            }
        }
        assertGt(ok, 0);
        console2.log("gas limits rejected:", rejected);
        console2.log("gas limits that paid the policy fee:", ok, maxFee);
        console2.log("gas limits that paid the fallback: 0");
    }

    /// Earned authority on the live pool: the deployer is on probation, inside the creator's rails, and the scorecard
    /// marks at the real Chainlink feed.
    function test_Live_CuratorStartsOnProbation_MarkedAtChainlink() public {
        PoolId id = key.toId();
        (,, uint24 minFee, uint24 maxFee) = curia.pricing(id);
        CuriaHook.Mandate memory m = curia.mandate(id);
        (uint24 railMin, uint24 railMax,) = curia.top(id);
        (uint8 tier,,,,,,) = curia.standing(id);
        assertEq(tier, 0, "on probation");
        assertEq(minFee, m.probation.minFee);
        assertEq(maxFee, m.probation.maxFee);
        assertTrue(railMin <= minFee && maxFee <= railMax, "inside the rails");

        (,,, uint32 window) = curia.governance(id);
        _swap();
        vm.warp(block.timestamp + window);
        _swap();
        vm.warp(block.timestamp + window);
        // The marking swap may also close an epoch (which resets the standing), so read its Marked event.
        vm.recordLogs();
        _swapRaw();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool marked;
        bool atMarket;
        for (uint256 i; i < logs.length; ++i) {
            if (
                logs[i].emitter == address(curia)
                    && logs[i].topics[0] == keccak256("Marked(bytes32,uint256,int256,uint256,bool)")
            ) {
                (,, atMarket) = abi.decode(logs[i].data, (int256, uint256, bool));
                marked = true;
            }
        }
        assertTrue(marked && atMarket, "a bucket was marked, at the Chainlink price");
        console2.log("probation range (pips):", minFee, maxFee);
        console2.log("creator's rails (pips):", railMin, railMax);
        console2.log("bucket marked at the live Chainlink ETH/USD price");
    }

    function swapWithGas() external returns (uint24) {
        return _swap();
    }

    function _install(IFeePolicy policy) internal {
        (, uint24 floor,,) = curia.pricing(key.toId());
        vm.prank(curator);
        curia.propose(key, policy, floor);
        (,, uint40 eta) = curia.proposal(key.toId());
        vm.warp(eta);
        curia.activate(key); // anyone can
    }

    function _swapRaw() internal {
        router.swap(
            key,
            SwapParams(true, -int256(0.0006 ether), TickMath.MIN_SQRT_PRICE + 1),
            PoolSwapTest.TestSettings(false, false),
            ""
        );
    }

    function _swap() internal returns (uint24 fee) {
        vm.recordLogs();
        router.swap(
            key,
            SwapParams(true, -int256(0.0006 ether), TickMath.MIN_SQRT_PRICE + 1),
            PoolSwapTest.TestSettings(false, false),
            ""
        );
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == SWAP_EVENT) {
                (,,,,, fee) = abi.decode(logs[i].data, (int128, int128, uint160, uint128, int24, uint24));
            }
        }
    }
}
