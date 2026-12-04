import { Link } from "react-router-dom";
import LadderReplay from "../components/LadderReplay";
import { DOCS } from "../lib/config";
import { DEMO_PATH } from "../lib/pool";

/** The evidence, kept off the product page: what we measured, what we tested, and how we attacked it. */
export default function Research() {
  return (
    <main className="page">
      <section className="page-head">
        <span className="eyebrow">Research</span>
        <h1>
          Measured first. <em>Built second.</em>
        </h1>
        <p>Before writing the contracts, we tested 20 ideas on a year of real Uniswap v4 ETH/USDC trades. Most failed. These are the ones that held.</p>
      </section>

      <div className="grid grid-3">
        <div className="card stat-card">
          <div className="big bad">−$68.89</div>
          <p>Lost by LPs per $10k traded, on swaps that close a gap between the pool and the market price.</p>
        </div>
        <div className="card stat-card">
          <div className="big accent">+$245k</div>
          <p>A year better for LPs than a flat fee, by charging those swaps half the gap. 40% of their loss.</p>
        </div>
        <div className="card stat-card">
          <div className="big">89%</div>
          <p>Of the year spent on probation by a curator who overcharges, under the same rules the pool enforces.</p>
        </div>
      </div>
      <p className="footnote">
        Backtest on 633,141 swaps ($1.39B). Settings chosen on one half of the year, scored on the other, with a cheaper pool next door taking any
        trade we priced out. A simulation, not realised revenue.
      </p>

      <section className="block">
        <div className="block-head">
          <h2>
            A year <em>on the ladder.</em>
          </h2>
          <p>Four curators, the same rules, a year of real trades. Hover to read any day.</p>
        </div>
        <div className="card">
          <LadderReplay />
        </div>
      </section>

      <section className="block">
        <div className="block-head">
          <h2>
            We tried <em>to break it.</em>
          </h2>
          <p>Every attack is a test, and runs against the live contracts too.</p>
        </div>
        <div className="threats">
          <div className="card threat">
            <div className="who">Curator</div>
            <h3>Hikes fees to trap LPs</h3>
            <div className="result">Capped by the limits, and announced in advance</div>
          </div>
          <div className="card threat">
            <div className="who">Fee rule</div>
            <h3>Crashes or returns garbage</h3>
            <div className="result">The swap still goes through, at a safe fallback fee</div>
          </div>
          <div className="card threat">
            <div className="who">Trader</div>
            <h3>Starves it of gas to get a cheaper fee</h3>
            <div className="result">The swap is rejected</div>
          </div>
          <div className="card threat">
            <div className="who">Curator</div>
            <h3>Drives traders away to dodge being judged</h3>
            <div className="result">A period with no trading counts as a loss</div>
          </div>
          <div className="card threat">
            <div className="who">Curator</div>
            <h3>Keeps failing and holds on to the seat</h3>
            <div className="result">After repeated losses on probation, anyone can take over</div>
          </div>
          <div className="card threat">
            <div className="who">Curator</div>
            <h3>Schedules a change, then gets demoted</h3>
            <div className="result">The change is cancelled</div>
          </div>
          <div className="card threat">
            <div className="who">Anyone</div>
            <h3>Moves the pool's price to fake a good record</h3>
            <div className="result">Results are measured at Chainlink's price, not the pool's</div>
          </div>
        </div>
      </section>

      <section className="block">
        <div className="block-head">
          <h2>
            What we <em>won't claim.</em>
          </h2>
          <p>The limits matter as much as the results.</p>
        </div>
        <div className="grid grid-3">
          <div className="card">
            <h3>Not a skill score</h3>
            <p>The ladder stops curators who keep losing LPs money. It can't tell a good curator from an average one.</p>
          </div>
          <div className="card">
            <h3>Not revenue</h3>
            <p>$245k is a backtest on one pair and one year, with simplified trader behaviour.</p>
          </div>
          <div className="card">
            <h3>Not audited</h3>
            <p>96 tests and live attack runs, on a test network. No external audit yet.</p>
          </div>
        </div>
        <p className="footnote">
          <a href={DOCS.research} target="_blank" rel="noreferrer">
            All 20 findings, with scripts and data
          </a>{" "}
          · <Link to={DEMO_PATH}>See the live pool</Link>
        </p>
      </section>
    </main>
  );
}
