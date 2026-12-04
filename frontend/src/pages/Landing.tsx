import { useEffect, useMemo } from "react";
import { Link } from "react-router-dom";
import FeeGate from "../components/FeeGate";
import GapPlayground from "../components/GapPlayground";
import { gapBps } from "../lib/gap";
import { DOCS, policyName } from "../lib/config";
import { fmtUsd } from "../lib/format";
import { pips, usdc } from "../lib/math";
import { swapContexts, useHistory, usePool } from "../lib/hooks";
import { DEMO_PATH } from "../lib/pool";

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

const STEP = ["Probation", "Established", "Creator's limits"];

export default function Landing() {
  const pool = usePool();
  const { events } = useHistory();
  useReveal();
  const era = pool.eras?.[pool.eras.length - 1];
  const swaps = useMemo(() => swapContexts(events), [events]);
  const recent = swaps.slice(-14).reverse();
  const liveGap = pool.market && pool.price ? gapBps(pool.market.price, pool.price) : undefined;
  const sameFee = pool.buyFee !== undefined && pool.buyFee === pool.sellFee;
  return (
    <main className="page">
      <section className="hero">
        <div className="hero-copy">
          <span className="eyebrow">Uniswap v4 hook</span>
          <h1 className="echo" data-echo={"Curate the fee.\nNot the funds."}>
            <span>Curate the fee.</span>
            <span className="follow">Not the funds.</span>
          </h1>
          <p>Hand your pool's pricing to a curator. They can never touch the liquidity, and they lose power if LPs lose money.</p>
          <div className="row">
            <Link to="/pools" className="btn primary">
              Open app
            </Link>
            <Link to="/research" className="btn">
              See the research
            </Link>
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
              Live pool · WETH / USDC
            </span>
            <span className="value">{fmtUsd(pool.price)}</span>
          </div>
          <div>
            <span className="label">Fee rule</span>
            <span className="value">{policyName(pool.policy)}</span>
          </div>
          <div>
            <span className="label">Fee now</span>
            <span className="value">{sameFee ? pips(pool.buyFee) : `${pips(pool.buyFee)} / ${pips(pool.sellFee)}`}</span>
          </div>
          <div>
            <span className="label">LPs earned</span>
            <span className={`value ${era && era.markout < 0n ? "neg" : "pos"}`}>{era ? fmtUsd(usdc(era.markout), 2) : "—"}</span>
          </div>
          <div>
            <span className="label">Curator's step</span>
            <span className="value">{pool.standing ? STEP[pool.standing.tier] : "—"}</span>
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

      <section className="block reveal">
        <div className="block-head">
          <h2>
            How it <em>works.</em>
          </h2>
          <p>Nobody in this chain can touch the liquidity.</p>
        </div>
        <div className="timeline">
          <div className="card">
            <span className="tick">01 · Creator</span>
            <h3>Sets the limits</h3>
            <p>The lowest and highest fee allowed. Fixed forever.</p>
          </div>
          <div className="card">
            <span className="tick">02 · Curator</span>
            <h3>Picks the pricing</h3>
            <p>Chooses the fee rule. Every change is announced first.</p>
          </div>
          <div className="card">
            <span className="tick">03 · Every swap</span>
            <h3>Priced automatically</h3>
            <p>The rule sets each fee, always inside the limits.</p>
          </div>
          <div className="card">
            <span className="tick">04 · Every few minutes</span>
            <h3>The curator is judged</h3>
            <p>LPs made money: more freedom. LPs lost: less. Keep losing, and anyone can take the seat.</p>
          </div>
        </div>
      </section>

      <section className="block reveal">
        <div className="block-head">
          <h2>
            Charge the arbitrage. <em>Not your users.</em>
          </h2>
          <p>When the pool lags the market, the trader closing the gap pays half of it on top: enough that arbitrage still fixes the price. Everyone else pays the normal fee. Drag to try it.</p>
        </div>
        <div className="card">
          <GapPlayground floor={pool.floor ?? 100} max={pool.maxFee ?? 10_000} railsMax={pool.rails?.maxFee} live={liveGap} />
        </div>
      </section>

      <section className="block reveal">
        <div className="block-head">
          <h2>
            Three approaches to <em>active liquidity.</em>
          </h2>
          <p>Different jobs. Curia makes pricing a delegated, accountable role.</p>
        </div>
        <div className="grid grid-3 approaches">
          <div className="card">
            <span className="tick">Dynamic-fee hook</span>
            <h3>Programmed pricing</h3>
            <p>Code decides how the fee changes. Whoever deployed it decides the code.</p>
          </div>
          <div className="card">
            <span className="tick">Managed LP position</span>
            <h3>A manager with your capital</h3>
            <p>Decides where liquidity sits. Needs custody or control of the position.</p>
          </div>
          <div className="card featured-approach">
            <span className="tick">Curia</span>
            <h3>Delegated pricing authority</h3>
            <p>A curator picks the fee rule. The hook enforces the limits. LP results move their authority, and a failing curator loses the seat.</p>
          </div>
        </div>
      </section>

      <section className="block reveal">
        <div className="block-head">
          <h2>
            Who it's <em>for.</em>
          </h2>
          <p>Vaults decide where liquidity sits. Curia decides what it charges. The two stack.</p>
        </div>
        <div className="grid personas">
          <div className="card persona">
            <span className="tick">Pool creators</span>
            <h3>Smart fees without writing a hook</h3>
            <p>Protocols, DAOs and token teams set the limits once and hand pricing to a curator.</p>
            <Link to="/pools/new" className="btn small">
              Launch a pool
            </Link>
          </div>
          <div className="card persona">
            <span className="tick">Curators</span>
            <h3>Run a pool's pricing</h3>
            <p>Price well and you earn a wider range. Price badly and you lose it.</p>
            <Link to={`${DEMO_PATH}/curate`} className="btn small">
              Open curator view
            </Link>
          </div>
          <div className="card persona">
            <span className="tick">Liquidity providers</span>
            <h3>Know the rules before you deposit</h3>
            <p>Who sets the fee, what they can charge, and every change before it happens.</p>
            <Link to={DEMO_PATH} className="btn small">
              See the rules
            </Link>
          </div>
          <div className="card persona">
            <span className="tick">Developers</span>
            <h3>Write a fee rule</h3>
            <p>One function, no permission needed. Any curator can switch to it.</p>
            <Link to="/fee-rules" className="btn small">
              Browse fee rules
            </Link>
          </div>
        </div>
      </section>

      <section className="block reveal">
        <div className="block-head">
          <h2>
            Safe <em>by design.</em>
          </h2>
          <p>Every attack we could think of is a test, run against the live contracts too.</p>
        </div>
        <div className="guarantees">
          <div>
            <strong>No custody</strong>
            <span>The contract can't move anyone's tokens.</span>
          </div>
          <div>
            <strong>No surprises</strong>
            <span>Every change is announced before it happens.</span>
          </div>
          <div>
            <strong>Fails safe</strong>
            <span>A broken fee rule never stops a swap.</span>
          </div>
          <div>
            <strong>Accountable</strong>
            <span>Lose LPs money and you lose power, then the seat. No vote needed.</span>
          </div>
        </div>
        <p className="footnote">
          <Link to="/research">How we tested it</Link> · <a href={DOCS.readme} target="_blank" rel="noreferrer">Docs</a> · Unaudited, on a test
          network.
        </p>
      </section>

      <section className="block reveal">
        <div className="research-teaser card">
          <div>
            <span className="tick">Research</span>
            <h3>Built on a year of real Uniswap trades</h3>
            <p>In a backtest on a year of real trades, this pricing would have won back 40% of what LPs lost to arbitrage, even with a cheaper pool next door.</p>
          </div>
          <Link to="/research" className="btn">
            Read the research
          </Link>
        </div>
      </section>

      <section className="cta reveal">
        <h2>See it on a live pool.</h2>
        <Link to="/pools" className="btn primary">
          Open app
        </Link>
      </section>
    </main>
  );
}
