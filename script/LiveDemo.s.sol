// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {IERC20} from "forge-std/interfaces/IERC20.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {CuriaHook} from "../src/CuriaHook.sol";
import {IFeePolicy} from "../src/interfaces/IFeePolicy.sol";

/// @notice Drives the deployed pool, one step per run, so each step lands on-chain where the frontend can see it.
///
///   STEP=trade     a few swaps both ways (TRADES, default 6; SELL_WETH and BUY_USDC set the size, about $4 each, so
///                  six trades clear the $20 an epoch needs to count toward earned authority)
///   STEP=trend     a run of same-direction buys, the flow a momentum policy charges more
///   STEP=push      buy until the pool is PUSH_BPS (default 1000) above Chainlink: a trader overpaying, which LPs gain from
///   STEP=arb       swap the pool back to the Chainlink price, the job arbitrageurs do on a real market. Run after `push`
///                  in a later epoch, and that epoch records the LP loss an arbitrageur causes: the live demotion
///   STEP=propose   the curator queues POLICY (gap | momentum | static, default gap) at their current floor; it can be
///                  activated after the notice their tier gives them
///   STEP=activate  anyone executes it once due
interface IAggregator {
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);
    function decimals() external view returns (uint8);
}

contract LiveDemo is Script {
    using StateLibrary for IPoolManager;

    function run() external {
        string memory json = _json();
        CuriaHook curia = CuriaHook(vm.parseJsonAddress(json, ".hook"));
        PoolSwapTest router = PoolSwapTest(vm.parseJsonAddress(json, ".swapRouter"));
        address weth = vm.parseJsonAddress(json, ".weth");
        address usdc = vm.parseJsonAddress(json, ".usdc");
        PoolKey memory key = PoolKey(
            Currency.wrap(weth),
            Currency.wrap(usdc),
            uint24(vm.parseJsonUint(json, ".fee")),
            int24(vm.parseJsonInt(json, ".tickSpacing")),
            IHooks(address(curia))
        );
        string memory step = vm.envString("STEP");
        bytes32 s = keccak256(bytes(step));

        vm.startBroadcast();
        if (s == keccak256("trade") || s == keccak256("trend")) {
            _approve(weth, address(router));
            _approve(usdc, address(router));
            uint256 n = vm.envOr("TRADES", uint256(6));
            bool trend = s == keccak256("trend");
            for (uint256 i; i < n; ++i) {
                bool sell = !trend && i % 2 == 1;
                console2.log(sell ? "sell WETH, fee quoted" : "buy WETH, fee quoted", curia.quote(key, sell, 0));
                uint256 sellWeth = vm.envOr("SELL_WETH", uint256(0.0025 ether));
                uint256 buyUsdc = vm.envOr("BUY_USDC", uint256(4e6));
                _swap(router, key, sell, sell ? sellWeth : buyUsdc * (trend ? 2 : 1));
            }
        } else if (s == keccak256("push")) {
            _approve(weth, address(router));
            _approve(usdc, address(router));
            _pushFromFeed(router, key, vm.envOr("PUSH_BPS", uint256(1000)));
        } else if (s == keccak256("arb")) {
            _approve(weth, address(router));
            _approve(usdc, address(router));
            _arbToFeed(router, key);
        } else if (s == keccak256("propose")) {
            string memory which = vm.envOr("POLICY", string("gap"));
            string memory field = keccak256(bytes(which)) == keccak256("momentum")
                ? ".momentumPolicy"
                : keccak256(bytes(which)) == keccak256("static") ? ".staticPolicy" : ".gapPolicy";
            (, uint24 floor,,) = curia.pricing(key.toId());
            curia.propose(key, IFeePolicy(vm.parseJsonAddress(json, field)), floor);
        } else if (s == keccak256("activate")) {
            curia.activate(key);
        } else {
            revert("STEP: trade | trend | push | arb | propose | activate");
        }
        vm.stopBroadcast();
    }

    /// @dev Buy until the pool sits PUSH_BPS above the feed: a trader overpaying, which LPs gain from. The next `arb`
    ///      takes it back to the feed, and in that epoch the arbitrageur gains what LPs lose.
    function _pushFromFeed(PoolSwapTest router, PoolKey memory key, uint256 bps) internal {
        IAggregator feed = IAggregator(vm.envOr("ETH_USD_FEED", 0xd9c93081210dFc33326B2af4C2c11848095E6a9a));
        (, int256 answer,,,) = feed.latestRoundData();
        uint256 up = Math.mulDiv(uint256(answer), 10_000 + bps, 10_000);
        uint160 target = uint160(Math.sqrt(Math.mulDiv(up, 1 << 192, 10 ** (12 + feed.decimals()))));
        console2.log("pushing the pool above the feed, bps:", bps);
        router.swap(key, SwapParams(false, -int256(10_000e6), target), PoolSwapTest.TestSettings(false, false), "");
    }

    function _arbToFeed(PoolSwapTest router, PoolKey memory key) internal {
        IAggregator feed = IAggregator(vm.envOr("ETH_USD_FEED", 0xd9c93081210dFc33326B2af4C2c11848095E6a9a));
        (, int256 answer,,,) = feed.latestRoundData();
        uint160 target = uint160(Math.sqrt(Math.mulDiv(uint256(answer), 1 << 192, 10 ** (12 + feed.decimals()))));
        (uint160 price,,,) = IPoolManager(vm.parseJsonAddress(_json(), ".poolManager")).getSlot0(key.toId());
        if (price == target) return;
        bool zeroForOne = price > target;
        console2.log(zeroForOne ? "pool above feed: selling WETH" : "pool below feed: buying WETH");
        router.swap(
            key,
            SwapParams(zeroForOne, zeroForOne ? -int256(1 ether) : -int256(10_000e6), target),
            PoolSwapTest.TestSettings(false, false),
            ""
        );
    }

    function _json() internal view returns (string memory) {
        return vm.readFile(string.concat("deployments/", vm.toString(block.chainid), ".json"));
    }

    function _approve(address token, address spender) internal {
        if (IERC20(token).allowance(msg.sender, spender) < type(uint128).max) {
            IERC20(token).approve(spender, type(uint256).max);
        }
    }

    function _swap(PoolSwapTest router, PoolKey memory key, bool zeroForOne, uint256 amountIn) internal {
        router.swap(
            key,
            SwapParams(
                zeroForOne, -int256(amountIn), zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            ),
            PoolSwapTest.TestSettings(false, false),
            ""
        );
    }
}
