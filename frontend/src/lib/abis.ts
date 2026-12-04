import { parseAbi, type Abi } from "viem";
import curiaJson from "./curiaAbi.json";
import lensJson from "./lensAbi.json";

/** Exported from the compiled contracts (`out/`), so they cannot drift from the code. */
export const curiaAbi = curiaJson as Abi;
export const lensAbi = lensJson as Abi;

export const erc20Abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
]);

export const erc20MetaAbi = parseAbi(["function symbol() view returns (string)", "function decimals() view returns (uint8)"]);

export const wethAbi = parseAbi(["function deposit() payable"]);
export const mintableAbi = parseAbi(["function mint(address to, uint256 amount)"]);

export const stateViewAbi = parseAbi([
  "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
  "function getLiquidity(bytes32 poolId) view returns (uint128)",
]);

export const poolManagerEventsAbi = parseAbi([
  "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)",
  "event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)",
]);

export const swapRouterAbi = parseAbi([
  "struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }",
  "struct SwapParams { bool zeroForOne; int256 amountSpecified; uint160 sqrtPriceLimitX96; }",
  "struct TestSettings { bool takeClaims; bool settleUsingBurn; }",
  "function swap(PoolKey key, SwapParams params, TestSettings testSettings, bytes hookData) payable returns (int256)",
]);

export const quoterAbi = parseAbi([
  "struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }",
  "struct QuoteExactSingleParams { PoolKey poolKey; bool zeroForOne; uint128 exactAmount; bytes hookData; }",
  "function quoteExactInputSingle(QuoteExactSingleParams params) returns (uint256 amountOut, uint256 gasEstimate)",
]);

export const feedAbi = parseAbi([
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
]);

export const permit2Abi = parseAbi([
  "function allowance(address owner, address token, address spender) view returns (uint160 amount, uint48 expiration, uint48 nonce)",
  "function approve(address token, address spender, uint160 amount, uint48 expiration)",
]);

export const positionManagerAbi = parseAbi(["function modifyLiquidities(bytes unlockData, uint256 deadline) payable"]);

export const curiaCreateAbi = parseAbi([
  "struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }",
  "struct Rails { uint24 minFee; uint24 maxFee; uint24 fallbackFee; uint32 delay; uint32 window; }",
  "struct Tier { uint24 minFee; uint24 maxFee; uint32 delay; }",
  "struct Mandate { address feed; int8 shift; uint32 maxAge; uint32 epoch; uint16 promoteAfter; int32 targetPpm; uint128 minVolume; Tier probation; Tier established; uint16 seatAfter; }",
  "function createPoolWithMandate(PoolKey key, uint160 sqrtPriceX96, Rails rails, Mandate mandate, address curator, address policy) returns (bytes32)",
  "function createPool(PoolKey key, uint160 sqrtPriceX96, Rails rails, address curator, address policy) returns (bytes32)",
  "event PoolCreated(bytes32 indexed id, address indexed curator, address policy, Rails rails)",
]);
