import { useMemo } from "react";
import { Link, Navigate, NavLink, useLocation, useParams, useSearchParams } from "react-router-dom";
import { isAddress, type Address } from "viem";
import { DEMO_PATH, DEMO_POOL, PoolContext, poolPath, refFor, refFromSlug, slugFor, type View } from "../lib/pool";
import AddLiquidity from "../components/AddLiquidity";
import PoolHeader from "../components/PoolHeader";
import ProposalCard from "../components/ProposalCard";
import Scorecard from "../components/Scorecard";
import TradePanel from "../components/TradePanel";
import CuratorPanel from "../components/CuratorPanel";
import ActivityFeed from "../components/ActivityFeed";
import FeeChart from "../components/FeeChart";
import AuthorityPanel from "../components/AuthorityPanel";
import RulesCard from "../components/RulesCard";
import ScheduledCard from "../components/ScheduledCard";
import PeriodHistory from "../components/PeriodHistory";
import { useHistory, usePool } from "../lib/hooks";

const VIEWS: { key: View; label: string }[] = [
  { key: "overview", label: "Overview" },
  { key: "curate", label: "Curate" },
  { key: "trade", label: "Trade" },
];

function NoPool({ title, text }: { title: string; text: string }) {
  return (
    <main className="page notfound">
      <h1>{title}</h1>
      <p className="sub">{text}</p>
      <div className="row" style={{ justifyContent: "center" }}>
        <Link to="/pools" className="btn primary">
          All pools
        </Link>
        <Link to={DEMO_PATH} className="btn">
          Open the demo pool
        </Link>
      </div>
    </main>
  );
}

/** Old links (`/app?pool=…&t0=…&t1=…&view=…`) still work: they forward to the pool's own address. */
export function LegacyAppRedirect() {
  const [params] = useSearchParams();
  const spacing = Number(params.get("pool") ?? DEMO_POOL.spacing);
  const t0 = params.get("t0") ?? "";
  const t1 = params.get("t1") ?? "";
  const s = Number.isInteger(spacing) && spacing > 0 ? spacing : DEMO_POOL.spacing;
  const ref = isAddress(t0) && isAddress(t1) && t0.toLowerCase() !== t1.toLowerCase() ? refFor(s, t0 as Address, t1 as Address) : refFor(s);
  const v = params.get("view");
  const view: View = v === "curate" || v === "trade" ? v : "overview";
  return <Navigate to={poolPath(ref, view)} replace />;
}

/** A pool's page: `/pools/:slug` and its tabs `/pools/:slug/curate`, `/pools/:slug/trade`. */
export default function AppPage() {
  const { slug, view } = useParams();
  const { search } = useLocation();
  const ref = useMemo(() => refFromSlug(slug), [slug]);
  if (!ref) return <NoPool title="That isn't a pool address." text="Pool links look like /pools/weth-usdc-60. Pick one from the list." />;
  // One canonical address per pool and tab: forward anything else to it.
  const okView = view === undefined || view === "curate" || view === "trade";
  if (slug !== slugFor(ref) || !okView) return <Navigate to={`${poolPath(ref, okView ? ((view as View | undefined) ?? "overview") : "overview")}${search}`} replace />;
  return (
    <PoolContext.Provider value={ref}>
      <PoolView view={(view as View | undefined) ?? "overview"} />
    </PoolContext.Provider>
  );
}

function PoolView({ view }: { view: View }) {
  const pool = usePool();
  const { events, live } = useHistory();
  const [params] = useSearchParams();
  const exists = pool.delay !== undefined && pool.delay > 0;
  const loaded = pool.delay !== undefined;

  if (loaded && !exists) return <NoPool title="No Curia pool here." text="Nothing has been created at this pool address yet." />;

  return (
    <main className="page">
      {params.get("new") === "1" && (
        <div className="status good" style={{ marginTop: 0, marginBottom: 16 }}>
          Your pool is live. Add liquidity below so people can trade it, then share this page's link.
        </div>
      )}
      <PoolHeader pool={pool} />
      <nav className="view-tabs" aria-label="Views">
        {VIEWS.map((v) => (
          <NavLink key={v.key} to={poolPath(pool.ref, v.key)} className={() => (view === v.key ? "on" : "")} replace>
            {v.label}
          </NavLink>
        ))}
      </nav>

      {view === "overview" && (
        <>
          <div className="app-layout">
            <div className="grid">
              <AuthorityPanel pool={pool} events={events} />
              <ScheduledCard pool={pool} />
            </div>
            <aside className="grid aside">
              <RulesCard pool={pool} />
              <ActivityFeed events={events} live={live} limit={6} />
            </aside>
          </div>
          <details className="more">
            <summary>Charts and history</summary>
            <div className="grid" style={{ marginTop: 16 }}>
              <FeeChart events={events} eras={pool.eras} maxFee={pool.maxFee} floor={pool.floor} />
              <ProposalCard pool={pool} events={events} compareOnly />
              <PeriodHistory events={events} />
              <Scorecard eras={pool.eras} atMarket={!!pool.mandate} />
            </div>
          </details>
        </>
      )}

      {view === "curate" && (
        <div className="app-layout">
          <div className="grid">
            <AuthorityPanel pool={pool} events={events} />
            <ScheduledCard pool={pool} />
            <ProposalCard pool={pool} events={events} compareOnly />
          </div>
          <aside className="grid aside">
            <CuratorPanel pool={pool} />
          </aside>
        </div>
      )}

      {view === "trade" && (
        <div className="app-layout">
          <div className="grid">
            <FeeChart events={events} eras={pool.eras} maxFee={pool.maxFee} floor={pool.floor} />
            <ActivityFeed events={events} live={live} limit={10} />
          </div>
          <aside className="grid aside">
            {pool.ref.custom ? (
              <section className="card">
                <h2>Trade and add liquidity</h2>
                <p className="sub" style={{ marginBottom: 0 }}>
                  For custom pairs, use Uniswap: this pool is a normal Uniswap v4 pool with the Curia hook. Trading and adding liquidity from this
                  site are available for WETH / USDC for now.
                </p>
              </section>
            ) : (
              <>
                <TradePanel pool={pool} />
                <AddLiquidity pool={pool} />
              </>
            )}
            <p className="hint" style={{ margin: 0 }}>
              On a real pool, traders swap through Uniswap. This panel is here so you can try it on the test network.
            </p>
          </aside>
        </div>
      )}
    </main>
  );
}
