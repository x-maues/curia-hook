import { useEffect, useMemo } from "react";
import { Link } from "react-router-dom";
import FeeGate from "../components/FeeGate";
import MomentumPlayground from "../components/MomentumPlayground";
import { ADDR, DOCS, policyName } from "../lib/config";
import { fmtUsd } from "../lib/format";
import { pips, usdc } from "../lib/math";
import { swapContexts, useHistory, useNow, usePool } from "../lib/hooks";
import { DEPLOYED_MOMENTUM, liveMomentum } from "../lib/momentum";

/** Fade sections in as they scroll into view. */
function useReveal() {
  useEffect(() => {
    const els = document.querySelectorAll(".reveal");
    const io = new IntersectionObserver(
      (entries) => entries.forEach((e) => e.isIntersecting && (e.target.classList.add("in"), io.unobserve(e.target))),
      { threshold: 0.12 },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);
}

const POLICY_SNIPPET = `function getFee(
    SwapContext calldata ctx, // tick, price, liquidity,
                              // direction, amount, time
    bytes32 state             // yours, kept by the hook
) external view
  returns (uint24 fee, bytes32 newState);`;

export default function Landing() {
  const pool = usePool();
  const now = useNow();
  const { events } = useHistory();
  useReveal();
  const era = pool.eras?.[pool.eras.length - 1];
  const swaps = useMemo(() => swapContexts(events), [events]);
  const recent = swaps.slice(-14).reverse();
  const live =
    pool.policy?.toLowerCase() === ADDR.momentumPolicy.toLowerCase()
      ? liveMomentum(pool.policyState, pool.tick, now, DEPLOYED_MOMENTUM.halfLife)
      : undefined;
  return (
    <main className="page">
      <section className="hero">
        <div className="hero-copy">
          <span className="eyebrow">Uniswap v4 hook</span>
          <h1 className="echo" data-echo={"Curate the fee.\nNot the funds."}>
            <span>Curate the fee.</span>
            <span className="follow">Not the funds.</span>
          </h1>
          <p>
            Most of managing liquidity needs custody. Pricing does not. Curia lets the owners of a pool's liquidity set how its swaps are priced:
            protocols, DAOs and token issuers. Changes are announced in
            advance and held to limits fixed at creation. The hook that applies them <strong>cannot move a token</strong>, and every policy's results
            are recorded on-chain.
          </p>
          <div className="row">
            <Link to="/app" className="btn primary">
              Open app
            </Link>
            <a className="btn" href={DOCS.readme} target="_blank" rel="noreferrer">
              Read the docs
            </a>
          </div>
        </div>
        <div className="hero-stage">
          <div className="stage-frame">
            <FeeGate />
          </div>
        </div>
      </section>

      <section className="live-strip">
        <div className="live-cells">
          <div>
            <span className="label">
              <span className="live-dot" />
              Live · WETH / USDC
            </span>
            <span className="value">{fmtUsd(pool.price)}</span>
          </div>
          <div>
            <span className="label">Active policy</span>
            <span className="value">{policyName(pool.policy)}</span>
          </div>
          <div>
            <span className="label">Fee now · buy / sell</span>
            <span className="value">
              {pips(pool.buyFee)} / {pips(pool.sellFee)}
            </span>
          </div>
          <div>
            <span className="label">LP markout · current period</span>
            <span className={`value ${era && era.markout < 0n ? "neg" : "pos"}`}>{era ? fmtUsd(usdc(era.markout), 4) : "—"}</span>
          </div>
          <div>
            <span className="label">Swaps recorded</span>
            <span className="value">{swaps.length}</span>
          </div>
        </div>
        {recent.length > 0 && (
          <div className="ticker" aria-label="Recent swaps">
            <div className="ticker-track">
              {[...recent, ...recent].map((s, i) => (
                <span key={i} className={`tick-item ${s.zeroForOne ? "sell" : "buy"}`}>
                  {s.zeroForOne ? "SELL" : "BUY"} <b>{pips(s.fee)}</b>
                </span>
              ))}
            </div>
          </div>
        )}
      </section>

      <section className="guarantees reveal">
        <div>
          <strong>No custody</strong>
          <span>The hook has no permission to take or move tokens. That is fixed in its address, not promised in a policy.</span>
        </div>
        <div>
          <strong>Advance notice</strong>
          <span>Policy changes wait out a notice period set at creation, up to 30 days. Only raising the fee floor is immediate.</span>
        </div>
        <div>
          <strong>A public record</strong>
          <span>Each policy's LP markout, volume and swap count are written by the hook on every swap.</span>
        </div>
      </section>

      <section className="block reveal">
        <div className="block-head">
          <h2>
            One fee, <em>three kinds of flow.</em>
          </h2>
          <p>
            A year of Uniswap v4 ETH/USDC on Ethereum, every swap valued an hour later from the LPs' side. Most trades are profitable to provide
            liquidity against. One kind is not, and a flat fee charges it the same as the rest.
          </p>
        </div>
        <div className="grid grid-3">
          <div className="card stat-card">
            <div className="big bad">−9.28</div>
            <p>USD per $10k to LPs on swaps that continue the last price move.</p>
          </div>
          <div className="card stat-card">
            <div className="big accent">+0.59</div>
            <p>USD per $10k to LPs on small trades.</p>
          </div>
          <div className="card stat-card">
            <div className="big accent">+1.27</div>
            <p>USD per $10k to LPs on trades that reverse the move.</p>
          </div>
        </div>
        <p className="footnote">
          633,142 swaps, Uniswap v4 ETH/USDC 0.05%.{" "}
          <a href={DOCS.research} target="_blank" rel="noreferrer">
            Methodology and data
          </a>
          .
        </p>
      </section>

      <section className="block reveal">
        <div className="block-head">
          <h2>
            How it <em>works.</em>
          </h2>
          <p>Three roles. Each can do less than the one before it, and none can touch liquidity.</p>
        </div>
        <div className="timeline">
          <div className="card">
            <span className="tick">01 · Create</span>
            <h3>Fix the limits</h3>
            <p>
              The pool's creator sets the fee range, a fallback fee, the notice period and the measurement window. They are permanent. A pool cannot
              use the hook without them.
            </p>
          </div>
          <div className="card">
            <span className="tick">02 · Curate</span>
            <h3>Choose the policy</h3>
            <p>
              The curator schedules any policy contract and a fee floor. After the notice period, anyone can execute the change. Curation can be
              handed over, or renounced to freeze the pool.
            </p>
          </div>
          <div className="card">
            <span className="tick">03 · Measure</span>
            <h3>Price and record</h3>
            <p>
              On every swap the hook calls the policy with a fixed gas budget, holds its answer to the limits, and records the LPs' result against
              the policy that set the price.
            </p>
          </div>
        </div>
      </section>

      <section className="block reveal">
        <div className="block-head">
          <h2>
            Move the price. <em>Watch the fee.</em>
          </h2>
          <p>
            The policy live on this pool, run in your browser with the same formula as the contract. Drag the price away from where it has been
            and see what each direction pays. The marker shows where the pool is right now.
          </p>
        </div>
        <div className="card">
          <MomentumPlayground live={live} floor={pool.floor ?? 100} max={pool.maxFee ?? 10_000} />
        </div>
        <p className="footnote">
          <Link to="/policies">All policies, and how to write one</Link>
        </p>
      </section>

      <section className="block reveal">
        <div className="block-head">
          <h2>
            Built for pools <em>that are the market.</em>
          </h2>
          <p>
            Where a cheaper pool for the same pair sits next door, ordinary flow routes there and a flat fee is right. Where the pool is the venue,
            fee premiums recovered LP losses in our backtests. Those pools usually belong to the people who would curate them, and Curia gives
            them a managed fee without writing a hook or asking their LPs to trust an admin key.
          </p>
        </div>
        <div className="grid audiences">
          <div className="card">
            <span className="tick">Protocols and DAOs</span>
            <h3>Protect protocol-owned liquidity</h3>
            <p>Price your own pool without writing, auditing and maintaining a hook. Your liquidity, your policy, your record.</p>
          </div>
          <div className="card">
            <span className="tick">Token issuers</span>
            <h3>Run your token's main pool</h3>
            <p>Charge the flow that costs your LPs, keep ordinary trades cheap, and show holders the results on-chain.</p>
          </div>
          <div className="card">
            <span className="tick">Liquidity providers</span>
            <h3>Know what you are joining</h3>
            <p>
              See the limits, the curator and every scheduled change before it applies, with a replay of what it would have charged. Withdrawals
              never depend on the policy.
            </p>
          </div>
          <div className="card">
            <span className="tick">Policy developers</span>
            <h3>One function</h3>
            <pre className="code">{POLICY_SNIPPET}</pre>
            <p>
              Called with a 50k gas budget. Any revert or bad answer means the fallback fee.{" "}
              <a href={DOCS.policyInterface} target="_blank" rel="noreferrer">
                Interface
              </a>
            </p>
          </div>
        </div>
        <p className="footnote">
          Backtests on the same year of ETH/USDC, with and without a competing pool.{" "}
          <a href={DOCS.research} target="_blank" rel="noreferrer">
            Findings 6, 10, 16 and 17
          </a>
          .
        </p>
      </section>

      <section className="block reveal">
        <div className="block-head">
          <h2>
            Security <em>by construction.</em>
          </h2>
          <p>What a hostile curator, policy or trader can do, each covered by tests and a stateful invariant suite.</p>
        </div>
        <div className="threats">
          <div className="card threat">
            <div className="who">Curator</div>
            <h3>Raises fees to tax exits</h3>
            <div className="result">Held to the fee limits, and visible for the whole notice period</div>
          </div>
          <div className="card threat">
            <div className="who">Policy</div>
            <h3>Reverts, burns gas or returns garbage</h3>
            <div className="result">The swap pays the fallback fee and completes. Liquidity changes never call the policy</div>
          </div>
          <div className="card threat">
            <div className="who">Trader</div>
            <h3>Sends too little gas to force the fallback</h3>
            <div className="result">The hook rejects the swap instead</div>
          </div>
        </div>
        <p className="footnote">
          Hook permissions: beforeInitialize, beforeSwap, afterSwap. Every attack above is also run against the live deployment on a fork. Unaudited;
          deployed on testnet only.
        </p>
      </section>

      <section className="cta reveal">
        <h2>See it on a live pool.</h2>
        <Link to="/app" className="btn primary">
          Open app
        </Link>
        <p className="footnote">WETH / USDC on Unichain Sepolia.</p>
      </section>
    </main>
  );
}
