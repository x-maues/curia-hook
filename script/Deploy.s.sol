// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {IERC20} from "forge-std/interfaces/IERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {HookMiner} from "@uniswap/v4-periphery/src/utils/HookMiner.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {Actions} from "@uniswap/v4-periphery/src/libraries/Actions.sol";
import {LiquidityAmounts} from "@uniswap/v4-periphery/src/libraries/LiquidityAmounts.sol";
import {IAllowanceTransfer} from "permit2/src/interfaces/IAllowanceTransfer.sol";
import {CuriaHook} from "../src/CuriaHook.sol";
import {IFeePolicy} from "../src/interfaces/IFeePolicy.sol";
import {StaticFeePolicy} from "../src/policies/StaticFeePolicy.sol";
import {MomentumPolicy} from "../src/policies/MomentumPolicy.sol";
import {OracleGapPolicy} from "../src/policies/OracleGapPolicy.sol";
import {IPriceFeed} from "../src/interfaces/IPriceFeed.sol";
import {PolicyLens} from "../src/periphery/PolicyLens.sol";

interface IAggregator {
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);
    function decimals() external view returns (uint8);
}

/// @notice Deploys Curia on Unichain Sepolia against the real PoolManager and PositionManager, and opens a WETH/USDC
///         pool at the live Chainlink ETH/USD price, curated by the deployer and priced by a flat 0.30% to start.
///         The pool has a mandate: the curator starts on probation and earns the creator's full rails on a record
///         valued at the same Chainlink feed. Timelocks and epochs are short so a demo can show them in one sitting.
contract Deploy is Script {
    address constant CREATE2_DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    address constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    int24 constant SPACING = 60;

    struct Env {
        IPoolManager manager;
        IPositionManager posm;
        address weth;
        address usdc;
        IAggregator feed;
        uint256 liquidityWeth;
    }

    struct Deployed {
        CuriaHook curia;
        StaticFeePolicy static30;
        MomentumPolicy momentum;
        OracleGapPolicy gap;
        PolicyLens lens;
        PoolKey key;
        uint256 positionId;
    }

    function run() external {
        Env memory e = Env({
            manager: IPoolManager(vm.envOr("POOL_MANAGER", 0x00B036B58a818B1BC34d502D3fE730Db729e62AC)),
            posm: IPositionManager(vm.envOr("POSITION_MANAGER", 0xf969Aee60879C54bAAed9F3eD26147Db216Fd664)),
            weth: vm.envOr("WETH", 0x4200000000000000000000000000000000000006),
            usdc: vm.envOr("USDC", 0xCFBF78D8C69f12ba38a7Bf5bd23f54FAf9c69765),
            feed: IAggregator(vm.envOr("ETH_USD_FEED", 0xd9c93081210dFc33326B2af4C2c11848095E6a9a)),
            liquidityWeth: vm.envOr("LIQUIDITY_WETH", uint256(0.02 ether))
        });
        require(e.weth < e.usdc, "WETH must sort first");

        Deployed memory d;
        vm.startBroadcast();
        d.curia = _deployHook(e.manager);
        d.static30 = new StaticFeePolicy(3000);
        // Base 0.30%; continuing a move costs 0.25 bp per tick of momentum up to +0.75%, reversing it earns up to -0.05%.
        d.momentum = new MomentumPolicy(MomentumPolicy.Params(3000, 25, 7500, -5, 500, 5, 120));
        // Base 0.30%; swaps that close a gap of more than 40 bp to Chainlink pay half of it, capped at +0.70%
        // (research/FINDINGS.md #18). On probation the pool's own range clips this to 0.40%.
        d.gap = new OracleGapPolicy(
            OracleGapPolicy.Params(IPriceFeed(address(e.feed)), -20, _maxAge(), 3000, 40, 5_000, 7_000)
        );
        d.lens = new PolicyLens();

        d.key = PoolKey(
            Currency.wrap(e.weth),
            Currency.wrap(e.usdc),
            LPFeeLibrary.DYNAMIC_FEE_FLAG,
            SPACING,
            IHooks(address(d.curia))
        );
        uint160 sqrtPriceX96 = _livePrice(e);
        CuriaHook.Rails memory rails = CuriaHook.Rails({
            minFee: 100,
            maxFee: 10_000,
            fallbackFee: 3000,
            delay: uint32(vm.envOr("DELAY", uint256(10 minutes))),
            window: uint32(vm.envOr("WINDOW", uint256(5 minutes)))
        });
        d.curia.createPoolWithMandate(d.key, sqrtPriceX96, rails, _mandate(e, rails), msg.sender, d.static30);
        d.positionId = _provide(e, d.key, sqrtPriceX96, msg.sender);
        vm.stopBroadcast();

        console2.log("CuriaHook   ", address(d.curia));
        console2.log("pool id");
        console2.logBytes32(PoolId.unwrap(d.key.toId()));
        _write(e, d, msg.sender);
    }

    /// @dev Probation 0.20%..0.40%, established 0.10%..0.70%, then the rails (0.01%..1%). Notice shrinks as the
    ///      curator climbs. An epoch is on target when LPs did not lose money over it at the Chainlink price.
    function _mandate(Env memory e, CuriaHook.Rails memory rails) internal view returns (CuriaHook.Mandate memory) {
        return CuriaHook.Mandate({
            feed: IPriceFeed(address(e.feed)),
            shift: -20, // USDC 6 - WETH 18 - feed 8
            maxAge: _maxAge(),
            epoch: uint32(vm.envOr("EPOCH", uint256(30 minutes))),
            promoteAfter: uint16(vm.envOr("PROMOTE_AFTER", uint256(2))),
            targetPpm: int32(vm.envOr("TARGET_PPM", int256(0))),
            minVolume: uint128(vm.envOr("MIN_VOLUME", uint256(20e6))), // $20: testnet flow is small
            probation: CuriaHook.Tier(2000, 4000, rails.delay * 3),
            established: CuriaHook.Tier(1000, 7000, rails.delay * 2),
            seatAfter: uint16(vm.envOr("SEAT_AFTER", uint256(2))) // strikes on probation before the seat opens; 0 = never
        });
    }

    /// @dev How old a Chainlink answer may be. Mainnet ETH/USD refreshes at least hourly, so 1 hour. The Unichain Sepolia
    ///      feed updates only on deviation: over 201 hours it went quiet for more than an hour 59 times, up to 10.2 hours.
    ///      Deploy there with FEED_MAX_AGE=43200 (12 hours), or the ladder freezes whenever the market is calm.
    function _maxAge() internal view returns (uint32) {
        return uint32(vm.envOr("FEED_MAX_AGE", uint256(1 hours)));
    }

    function _deployHook(IPoolManager manager) internal returns (CuriaHook) {
        uint160 flags = uint160(Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG);
        bytes memory args = abi.encode(manager);
        (address expected, bytes32 salt) = HookMiner.find(CREATE2_DEPLOYER, flags, type(CuriaHook).creationCode, args);
        (bool ok,) = CREATE2_DEPLOYER.call(abi.encodePacked(salt, type(CuriaHook).creationCode, args));
        require(ok && expected.code.length > 0, "hook deployment failed");
        return CuriaHook(expected);
    }

    /// @dev USD per ETH from the feed, as raw USDC per raw WETH. Scaled into Q192 before dividing out the decimals.
    function _livePrice(Env memory e) internal view returns (uint160) {
        (, int256 answer,, uint256 updatedAt,) = e.feed.latestRoundData();
        require(answer > 0 && block.timestamp - updatedAt < 1 days, "feed stale");
        uint256 scale = 10 ** (18 - 6 + e.feed.decimals());
        return uint160(Math.sqrt(Math.mulDiv(uint256(answer), 1 << 192, scale)));
    }

    /// @dev One position, +-30% around the price.
    function _provide(Env memory e, PoolKey memory key, uint160 sqrtPriceX96, address owner)
        internal
        returns (uint256 tokenId)
    {
        IERC20(e.weth).approve(PERMIT2, type(uint256).max);
        IERC20(e.usdc).approve(PERMIT2, type(uint256).max);
        IAllowanceTransfer(PERMIT2).approve(e.weth, address(e.posm), type(uint160).max, type(uint48).max);
        IAllowanceTransfer(PERMIT2).approve(e.usdc, address(e.posm), type(uint160).max, type(uint48).max);

        int24 tick = TickMath.getTickAtSqrtPrice(sqrtPriceX96);
        int24 lower = ((tick - 2700) / SPACING) * SPACING;
        int24 upper = ((tick + 2700) / SPACING) * SPACING;
        uint128 liquidity = LiquidityAmounts.getLiquidityForAmounts(
            sqrtPriceX96,
            TickMath.getSqrtPriceAtTick(lower),
            TickMath.getSqrtPriceAtTick(upper),
            e.liquidityWeth,
            IERC20(e.usdc).balanceOf(owner)
        );
        tokenId = e.posm.nextTokenId();
        bytes memory actions = abi.encodePacked(uint8(Actions.MINT_POSITION), uint8(Actions.SETTLE_PAIR));
        bytes[] memory params = new bytes[](2);
        params[0] =
            abi.encode(key, lower, upper, uint256(liquidity), type(uint128).max, type(uint128).max, owner, bytes(""));
        params[1] = abi.encode(key.currency0, key.currency1);
        e.posm.modifyLiquidities(abi.encode(actions, params), block.timestamp + 600);
    }

    function _write(Env memory e, Deployed memory d, address curator) internal {
        string memory json = "deployment";
        vm.serializeAddress(json, "hook", address(d.curia));
        vm.serializeAddress(json, "staticPolicy", address(d.static30));
        vm.serializeAddress(json, "momentumPolicy", address(d.momentum));
        vm.serializeAddress(json, "gapPolicy", address(d.gap));
        vm.serializeAddress(json, "feed", address(e.feed));
        vm.serializeAddress(json, "lens", address(d.lens));
        vm.serializeBytes32(json, "poolId", PoolId.unwrap(d.key.toId()));
        vm.serializeAddress(json, "poolManager", address(e.manager));
        vm.serializeAddress(json, "positionManager", address(e.posm));
        vm.serializeAddress(json, "swapRouter", vm.envOr("SWAP_ROUTER", 0x99a0894C3037105079432DF75d9803AbB60B6B5e));
        vm.serializeAddress(json, "weth", e.weth);
        vm.serializeAddress(json, "usdc", e.usdc);
        vm.serializeAddress(json, "curator", curator);
        vm.serializeUint(json, "fee", d.key.fee);
        vm.serializeInt(json, "tickSpacing", SPACING);
        vm.serializeUint(json, "positionId", d.positionId);
        string memory out = vm.serializeUint(json, "deployBlock", block.number);
        vm.writeJson(out, string.concat("deployments/", vm.toString(block.chainid), ".json"));
    }
}
