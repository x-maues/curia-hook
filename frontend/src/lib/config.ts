import { unichainSepolia } from "viem/chains";
import type { Address, Hex } from "viem";
import deployment from "./deployment.json";

/** Everything here comes from the broadcast deployment (`deployments/1301.json`), never typed by hand. */
export const CHAIN = unichainSepolia;
export const EXPLORER = "https://sepolia.uniscan.xyz";

/** Tried in order; Unichain's default endpoint has answered "forking from an older block" intermittently. */
export const RPC_URLS = ["https://unichain-sepolia.drpc.org", "https://unichain-sepolia-rpc.publicnode.com", "https://sepolia.unichain.org"];

/** Serves eth_getLogs on Unichain Sepolia for recent blocks (max 50,000 per request). Older history is snapshotted. */
export const LOGS_RPC = "https://unichain-sepolia-rpc.publicnode.com";

export const ADDR = {
  hook: deployment.hook as Address,
  lens: deployment.lens as Address,
  staticPolicy: deployment.staticPolicy as Address,
  momentumPolicy: deployment.momentumPolicy as Address,
  gapPolicy: deployment.gapPolicy as Address,
  /** Chainlink ETH/USD on Unichain Sepolia: the market price the gap policy charges against and the record is valued at. */
  feed: deployment.feed as Address,
  poolManager: deployment.poolManager as Address,
  weth: deployment.weth as Address,
  usdc: deployment.usdc as Address,
  stateView: "0xc199f1072a74d4e905aba1a84d9a45e2546b6222" as Address,
  /** Uniswap's v4 Quoter: simulates a swap through the hook, so a quote includes the live policy fee. */
  quoter: "0x56dcd40a3f2d466f48e7f48bdbe5cc9b92ae4472" as Address,
  /** Uniswap v4-core PoolSwapTest: a plain router so the demo can trade without a production one. */
  swapRouter: deployment.swapRouter as Address,
  /** Uniswap v4's PositionManager and Permit2: how anyone adds liquidity to a v4 pool. */
  positionManager: deployment.positionManager as Address,
  permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3" as Address,
};

export const POOL_KEY = {
  currency0: ADDR.weth,
  currency1: ADDR.usdc,
  fee: deployment.fee,
  tickSpacing: deployment.tickSpacing,
  hooks: ADDR.hook,
} as const;

export const POOL_ID = deployment.poolId as Hex;
export const DEPLOY_BLOCK = BigInt(deployment.deployBlock);
export const DECIMALS = { weth: 18, usdc: 6 } as const;
export const GITHUB = "https://github.com/x-maues/curie-hook";
export const DOCS = {
  readme: `${GITHUB}#readme`,
  research: `${GITHUB}/blob/main/research/FINDINGS.md`,
  policyInterface: `${GITHUB}/blob/main/src/interfaces/IFeePolicy.sol`,
  hook: `${GITHUB}/blob/main/src/CuriaHook.sol`,
};

/** Policies this deployment ships. Any other address is a third-party policy and is shown as one. */
export const KNOWN_POLICIES: Record<string, { name: string; blurb: string }> = {
  [ADDR.staticPolicy.toLowerCase()]: { name: "Static 0.30%", blurb: "A flat 0.30% on every swap." },
  [ADDR.momentumPolicy.toLowerCase()]: {
    name: "Momentum",
    blurb: "0.30% base. Swaps that continue the recent price move pay up to 0.75% more; swaps that reverse it pay up to 0.05% less.",
  },
  [ADDR.gapPolicy.toLowerCase()]: {
    name: "Oracle gap",
    blurb: "0.30% base. A swap that closes a gap of more than 0.40% between this pool and Chainlink pays half the gap on top, up to 0.70% more.",
  },
};

export const policyName = (a: string | undefined) =>
  a ? (KNOWN_POLICIES[a.toLowerCase()]?.name ?? "Third-party policy") : "—";
