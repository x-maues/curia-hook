import { Link } from "react-router-dom";
import { useReadContracts } from "wagmi";
import { parseAbi } from "viem";
import MomentumPlayground from "../components/MomentumPlayground";
import { ADDR, DOCS, GITHUB, policyName } from "../lib/config";
import { addrUrl, short } from "../lib/format";
import { pips } from "../lib/math";
import { usePool, useNow } from "../lib/hooks";
import { DEPLOYED_MOMENTUM, liveMomentum, type MomentumParams } from "../lib/momentum";

const momentumAbi = parseAbi([
  "function params() view returns ((uint24 baseFee, uint24 perTick, uint24 maxPremium, int24 reversePerTick, uint24 maxReverse, uint24 threshold, uint32 halfLife))",
]);
const staticAbi = parseAbi(["function fee() view returns (uint24)"]);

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
  ["Called by staticcall", "A policy cannot write storage, move tokens or call back into the hook."],
  ["50,000 gas", "Enough for real logic, small enough that no policy can make swaps expensive."],
  ["64 bytes back", "Only the fee and the new state are copied. A return bomb costs nothing."],
  ["Any failure means the fallback", "A revert, out-of-gas, short return or an answer that does not fit a uint24 charges the creator's fallback fee, and the swap completes."],
  ["Held to the limits", "Whatever it answers is clamped to the pool's floor and cap."],
  ["One state word", "The hook stores 32 bytes per pool for the policy. A new policy starts from zero."],
];

export default function Policies() {
  const pool = usePool();
  const now = useNow();
  const { data } = useReadContracts({
    contracts: [
      { address: ADDR.momentumPolicy, abi: momentumAbi, functionName: "params" },
      { address: ADDR.staticPolicy, abi: staticAbi, functionName: "fee" },
    ],
  });
  const raw = data?.[0]?.result as MomentumParams | undefined;
  const params: MomentumParams = raw ? Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Number(v)])) as MomentumParams : DEPLOYED_MOMENTUM;
  const staticFee = data?.[1]?.result as number | undefined;
  const active = pool.policy?.toLowerCase();
  const momentumActive = active === ADDR.momentumPolicy.toLowerCase();
  const live = momentumActive ? liveMomentum(pool.policyState, pool.tick, now, params.halfLife) : undefined;

  const status = (addr: string) =>
    active === addr.toLowerCase() ? <span className="pill ok"><span className="dot" />Active on this pool</span> : <span className="pill neutral">Deployed</span>;

  return (
    <main className="page">
      <section className="page-head">
        <span className="eyebrow">Policies</span>
        <h1>
          One function. <em>Any pricing logic.</em>
        </h1>
        <p>
          A policy is a contract that answers one question on every swap: what fee? The hook calls it with a fixed gas budget, holds the answer to
          the pool's limits, and records the result. Anyone can write one; only the pool's curator can schedule it, and only with notice.
        </p>
      </section>

      <section className="card live-policy">
        <div className="spread" style={{ alignItems: "flex-start", flexWrap: "wrap" }}>
          <div>
            <span className="label hint">Active on WETH / USDC</span>
            <h2 style={{ fontSize: 26, marginTop: 4 }}>{policyName(pool.policy)}</h2>
          </div>
          <div className="stats" style={{ minWidth: 380, flex: 1, maxWidth: 560 }}>
            <div className="stat">
              <span className="label">Buy pays now</span>
              <span className="value">{pips(pool.buyFee)}</span>
            </div>
            <div className="stat">
              <span className="label">Sell pays now</span>
              <span className="value">{pips(pool.sellFee)}</span>
            </div>
            <div className="stat">
              <span className="label">Price vs anchor</span>
              <span className="value">{live === undefined ? "—" : `${live > 0 ? "+" : ""}${live} ticks`}</span>
            </div>
          </div>
        </div>
        <div className="section-title">Momentum, interactive</div>
        <MomentumPlayground params={params} floor={pool.floor ?? 100} max={pool.maxFee ?? 10_000} live={live} />
      </section>

      <div className="section-title" style={{ marginTop: 40 }}>
        Library
      </div>
      <div className="grid grid-3 policy-grid">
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

        <article className="card policy-card featured">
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
            A policy needs no permission from Curia and no change to the hook. Deploy it, and any curator can schedule it. While the change waits
            out its notice, LPs see what it would have charged on the pool's real swaps.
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
              The curator proposes it in the <Link to="/app">app</Link>. LPs get the notice period and a replay.
            </span>
          </li>
        </ol>
      </section>
    </main>
  );
}
