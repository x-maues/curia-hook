import { Link } from "react-router-dom";
import { useReadContracts } from "wagmi";
import { parseAbi } from "viem";
import GapPlayground from "../components/GapPlayground";
import { DEPLOYED_GAP, gapBps, type GapParams } from "../lib/gap";
import { ADDR, DOCS, GITHUB } from "../lib/config";
import { addrUrl, short } from "../lib/format";
import { pips } from "../lib/math";
import { usePool } from "../lib/hooks";
import { DEMO_PATH } from "../lib/pool";
import { DEPLOYED_MOMENTUM, type MomentumParams } from "../lib/momentum";

const momentumAbi = parseAbi([
  "function params() view returns ((uint24 baseFee, uint24 perTick, uint24 maxPremium, int24 reversePerTick, uint24 maxReverse, uint24 threshold, uint32 halfLife))",
]);
const staticAbi = parseAbi(["function fee() view returns (uint24)"]);
const gapAbi = parseAbi([
  "function baseFee() view returns (uint24)",
  "function deadBps() view returns (uint24)",
  "function shareBps() view returns (uint16)",
  "function maxPremium() view returns (uint24)",
  "function maxAge() view returns (uint32)",
]);

const INTERFACE = `interface IFeePolicy {
    function getFee(SwapContext calldata ctx, bytes32 state)
        external view returns (uint24 fee, bytes32 newState);
}

struct SwapContext {
    int24   tick;           // before the swap
    uint160 sqrtPriceX96;   // before the swap
    uint128 liquidity;
    bool    zeroForOne;
    int256  amountSpecified;
    uint40  timestamp;
}`;

const RULES = [
  ["Read-only", "A rule can't change anything or move tokens. It can only answer."],
  ["Fixed budget", "50,000 gas per swap, so no rule can make swaps expensive."],
  ["Fails safe", "If a rule crashes or answers nonsense, the swap pays the fallback fee and goes through."],
  ["Kept in bounds", "Whatever it answers is held to the curator's current limits."],
];

export default function Policies() {
  const pool = usePool();
  const { data } = useReadContracts({
    contracts: [
      { address: ADDR.momentumPolicy, abi: momentumAbi, functionName: "params" },
      { address: ADDR.staticPolicy, abi: staticAbi, functionName: "fee" },
      { address: ADDR.gapPolicy, abi: gapAbi, functionName: "baseFee" },
      { address: ADDR.gapPolicy, abi: gapAbi, functionName: "deadBps" },
      { address: ADDR.gapPolicy, abi: gapAbi, functionName: "shareBps" },
      { address: ADDR.gapPolicy, abi: gapAbi, functionName: "maxPremium" },
      { address: ADDR.gapPolicy, abi: gapAbi, functionName: "maxAge" },
    ],
  });
  const gv = [2, 3, 4, 5, 6].map((i) => data?.[i]?.result as number | undefined);
  const gap: GapParams = gv.every((v) => v !== undefined)
    ? { baseFee: Number(gv[0]), deadBps: Number(gv[1]), shareBps: Number(gv[2]), maxPremium: Number(gv[3]), maxAge: Number(gv[4]) }
    : DEPLOYED_GAP;
  const liveGap = pool.market && pool.price ? gapBps(pool.market.price, pool.price) : undefined;
  const raw = data?.[0]?.result as MomentumParams | undefined;
  const params: MomentumParams = raw ? Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Number(v)])) as MomentumParams : DEPLOYED_MOMENTUM;
  const staticFee = data?.[1]?.result as number | undefined;
  const active = pool.policy?.toLowerCase();

  const status = (addr: string) =>
    active === addr.toLowerCase() ? <span className="pill ok"><span className="dot" />Active on this pool</span> : <span className="pill neutral">Deployed</span>;

  return (
    <main className="page">
      <section className="page-head">
        <span className="eyebrow">Fee rules</span>
        <h1>
          The curator picks the rule. <em>The rule prices every swap.</em>
        </h1>
        <p>A fee rule is a small contract that answers one question on every swap: what fee? Anyone can write one. Only the curator can switch to it, with notice.</p>
      </section>

      <section className="card live-policy">
        <div className="spread" style={{ alignItems: "flex-start", flexWrap: "wrap" }}>
          <div>
            <span className="label hint">The rule our research backs</span>
            <h2 style={{ fontSize: 26, marginTop: 4 }}>Oracle gap</h2>
          </div>
          <div className="stats" style={{ minWidth: 380, flex: 1, maxWidth: 560 }}>
            <div className="stat">
              <span className="label">Chainlink ETH/USD</span>
              <span className="value">{pool.market ? `$${pool.market.price.toFixed(2)}` : "—"}</span>
            </div>
            <div className="stat">
              <span className="label">Pool price</span>
              <span className="value">{pool.price ? `$${pool.price.toFixed(2)}` : "—"}</span>
            </div>
            <div className="stat">
              <span className="label">Gap now</span>
              <span className="value">{liveGap === undefined ? "—" : `${liveGap > 0 ? "+" : ""}${(liveGap / 100).toFixed(2)}%`}</span>
            </div>
          </div>
        </div>
        <p className="sub">
          When the pool's price lags the market, the trade that closes the gap pays half of it on top. Everyone else pays the normal fee. In our
          backtest it beat a flat fee by $245k a year, even with a cheaper pool next door.
        </p>
        <div className="section-title">Try it</div>
        <GapPlayground params={gap} floor={pool.floor ?? 100} max={pool.maxFee ?? 10_000} railsMax={pool.rails?.maxFee} live={liveGap} />
      </section>

      <div className="section-title" style={{ marginTop: 40 }}>
        All rules on this pool
      </div>
      <div className="grid grid-2 policy-grid">
        <article className="card policy-card featured">
          <div className="spread">
            <span className="tick">Market-aware</span>
            {status(ADDR.gapPolicy)}
          </div>
          <h3>Oracle gap</h3>
          <p>
            Reads Chainlink on every swap. Past a dead zone, a swap that closes the gap between the pool and the market pays a share of it; a swap
            that widens it, or trades with no gap, pays the base fee. If the feed is stale or fails, every swap pays the base fee. Stateless.
          </p>
          <dl className="kv">
            <dt>Base fee</dt>
            <dd>{pips(gap.baseFee)}</dd>
            <dt>Dead zone</dt>
            <dd>{(gap.deadBps / 100).toFixed(2)}%</dd>
            <dt>Share of the gap</dt>
            <dd>{gap.shareBps / 100}%</dd>
            <dt>Premium cap</dt>
            <dd>+{pips(gap.maxPremium)}</dd>
            <dt>Feed max age</dt>
            <dd>{Math.round(gap.maxAge / 60)} min</dd>
            <dt>Contract</dt>
            <dd>
              <a href={addrUrl(ADDR.gapPolicy)} target="_blank" rel="noreferrer">
                {short(ADDR.gapPolicy)}
              </a>
            </dd>
          </dl>
          <p className="hint">
            In the research: +$245k a year on ETH/USDC against a flat 0.05%, 40% of the LPs' loss, with a cheaper pool next door.{" "}
            <a href={DOCS.research} target="_blank" rel="noreferrer">
              Finding #18
            </a>
          </p>
        </article>
        <article className="card policy-card">
          <div className="spread">
            <span className="tick">Baseline</span>
            {status(ADDR.staticPolicy)}
          </div>
          <h3>Static</h3>
          <p>One fee on every swap, what a vanilla Uniswap pool charges. The baseline every other policy is measured against.</p>
          <dl className="kv">
            <dt>Fee</dt>
            <dd>{pips(staticFee ?? 3000)}</dd>
            <dt>State</dt>
            <dd>none</dd>
            <dt>Contract</dt>
            <dd>
              <a href={addrUrl(ADDR.staticPolicy)} target="_blank" rel="noreferrer">
                {short(ADDR.staticPolicy)}
              </a>
            </dd>
          </dl>
          <p className="hint">Best for contested pairs, where a cheaper pool next door takes any flow charged more.</p>
        </article>

        <article className="card policy-card">
          <div className="spread">
            <span className="tick">Directional</span>
            {status(ADDR.momentumPolicy)}
          </div>
          <h3>Momentum</h3>
          <p>
            Charges swaps that continue the recent price move more, and swaps that reverse it less. The move is measured against an anchor that
            trails the price with a half-life in seconds, so splitting an order does not lower what it pays.
          </p>
          <dl className="kv">
            <dt>Base fee</dt>
            <dd>{pips(params.baseFee)}</dd>
            <dt>Premium per tick</dt>
            <dd>{params.perTick} pips</dd>
            <dt>Premium cap</dt>
            <dd>+{pips(params.maxPremium)}</dd>
            <dt>Discount cap</dt>
            <dd>−{pips(params.maxReverse)}</dd>
            <dt>Dead zone</dt>
            <dd>{params.threshold} ticks</dd>
            <dt>Half-life</dt>
            <dd>{params.halfLife} s</dd>
            <dt>Contract</dt>
            <dd>
              <a href={addrUrl(ADDR.momentumPolicy)} target="_blank" rel="noreferrer">
                {short(ADDR.momentumPolicy)}
              </a>
            </dd>
          </dl>
          <p className="hint">
            Best where the pool is the venue. Priced from the state before each swap, so the first swap of a move pays the base fee.
          </p>
        </article>

        <article className="card policy-card">
          <div className="spread">
            <span className="tick">Pegged pairs</span>
            <span className="pill neutral">In the repo</span>
          </div>
          <h3>Peg</h3>
          <p>
            For stablecoin and liquid-staking pairs. Past a dead zone around the peg, swaps that push the price further away pay a surcharge that
            grows with the distance. Swaps back toward the peg pay the base fee. Stateless.
          </p>
          <dl className="kv">
            <dt>Parameters</dt>
            <dd>peg tick, base fee, slope, cap</dd>
            <dt>State</dt>
            <dd>none</dd>
            <dt>Source</dt>
            <dd>
              <a href={`${GITHUB}/blob/main/src/policies/PegPolicy.sol`} target="_blank" rel="noreferrer">
                PegPolicy.sol
              </a>
            </dd>
          </dl>
          <p className="hint">Not deployed on this pool, which is not a pegged pair.</p>
        </article>
      </div>

      <section className="block" style={{ paddingTop: 72 }}>
        <div className="block-head">
          <h2>
            Write <em>your own.</em>
          </h2>
          <p>
            For developers: one function, no permission needed. Deploy it and any curator can switch to it.
          </p>
        </div>
        <div className="grid grid-2">
          <div className="card">
            <span className="tick">The interface</span>
            <pre className="code" style={{ marginTop: 12 }}>
              {INTERFACE}
            </pre>
            <a href={DOCS.policyInterface} target="_blank" rel="noreferrer">
              IFeePolicy.sol
            </a>
          </div>
          <div className="card">
            <span className="tick">What the hook guarantees</span>
            <ul className="rules">
              {RULES.map(([t, d]) => (
                <li key={t}>
                  <strong>{t}</strong>
                  <span>{d}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
        <ol className="steps">
          <li>
            <strong>Write</strong>
            <span>Implement getFee. Keep it under 50,000 gas.</span>
          </li>
          <li>
            <strong>Test</strong>
            <span>Run it against the hostile-policy suite in test/CuriaHook.t.sol.</span>
          </li>
          <li>
            <strong>Deploy</strong>
            <span>One contract, no registration.</span>
          </li>
          <li>
            <strong>Schedule</strong>
            <span>
              The curator proposes it on the pool's <Link to={`${DEMO_PATH}/curate`}>Curate</Link> tab. LPs get the notice period and a replay.
            </span>
          </li>
        </ol>
      </section>
    </main>
  );
}
