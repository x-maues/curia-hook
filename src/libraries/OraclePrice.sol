// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {IPriceFeed} from "../interfaces/IPriceFeed.sol";

/// @notice Reading a price feed safely, and comparing it with a pool's price. Shared by OracleGapPolicy and the hook's
///         scorecard, so "the market price" means the same thing in both.
///
/// A feed's answer prices one whole unit of currency0 in whole units of currency1 (ETH/USD for a WETH/USDC pool).
/// `shift` = decimals(currency1) - decimals(currency0) - decimals(feed) turns it into raw currency1 per raw currency0.
library OraclePrice {
    uint256 internal constant ONE = 1e27; // fixed point for ratios
    uint256 internal constant READ_GAS = 30_000;

    /// @notice The feed's price of one raw unit of currency0 in raw currency1, times 1e27. `ok` is false if the feed
    ///         reverted, ran out of gas, returned too little, answered zero or less, or is older than `maxAge`.
    function read(IPriceFeed feed, int8 shift, uint32 maxAge, uint256 nowTs)
        internal
        view
        returns (bool ok, uint256 priceE27)
    {
        bytes memory data = abi.encodeCall(IPriceFeed.latestRoundData, ());
        uint256 gasBudget = READ_GAS;
        int256 answer;
        uint256 updatedAt;
        assembly ("memory-safe") {
            let p := mload(0x40)
            ok := staticcall(gasBudget, feed, add(data, 0x20), mload(data), p, 0xa0)
            if lt(returndatasize(), 0xa0) { ok := 0 }
            answer := mload(add(p, 0x20))
            updatedAt := mload(add(p, 0x60))
        }
        if (!ok || answer <= 0 || updatedAt > nowTs || nowTs - updatedAt > maxAge) return (false, 0);
        int256 e = int256(shift) + 27;
        if (e < 0 || e > 60) return (false, 0);
        priceE27 = uint256(answer) * 10 ** uint256(e);
    }

    /// @notice The pool's price, raw currency1 per raw currency0, times 1e27.
    function poolPriceE27(uint160 sqrtPriceX96) internal pure returns (uint256) {
        return FullMath.mulDiv(FullMath.mulDiv(uint256(sqrtPriceX96), uint256(sqrtPriceX96), 1 << 96), ONE, 1 << 96);
    }

    /// @notice How far the market is from the pool, in basis points of the pool's price, and on which side.
    function gapBps(uint256 marketE27, uint160 sqrtPriceX96) internal pure returns (uint256 gap, bool marketAbove) {
        uint256 pool = poolPriceE27(sqrtPriceX96);
        if (pool == 0) return (0, false);
        marketAbove = marketE27 > pool;
        uint256 diff = marketAbove ? marketE27 - pool : pool - marketE27;
        gap = FullMath.mulDiv(diff, 10_000, pool);
    }

    /// @notice `amount0` of currency0 in currency1 at the market price, signed.
    function value0(int256 amount0, uint256 marketE27) internal pure returns (int256) {
        uint256 abs = amount0 < 0 ? uint256(-amount0) : uint256(amount0);
        uint256 v = FullMath.mulDiv(abs, marketE27, ONE);
        return amount0 < 0 ? -int256(v) : int256(v);
    }
}
