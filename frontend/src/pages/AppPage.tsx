import PoolHeader from "../components/PoolHeader";
import ProposalCard from "../components/ProposalCard";
import Scorecard from "../components/Scorecard";
import TradePanel from "../components/TradePanel";
import CuratorPanel from "../components/CuratorPanel";
import ActivityFeed from "../components/ActivityFeed";
import FeeChart from "../components/FeeChart";
import { useHistory, usePool } from "../lib/hooks";

export default function AppPage() {
  const pool = usePool();
  const { events, live } = useHistory();
  return (
    <main className="page">
      <PoolHeader pool={pool} />
      <div className="app-layout">
        <div className="grid">
          <FeeChart events={events} eras={pool.eras} maxFee={pool.maxFee} floor={pool.floor} />
          <ProposalCard pool={pool} events={events} />
          <Scorecard eras={pool.eras} window={pool.window} />
          <ActivityFeed events={events} live={live} />
        </div>
        <aside className="grid aside">
          <div className="slot-trade">
            <TradePanel pool={pool} />
          </div>
          <div className="slot-curator">
            <CuratorPanel pool={pool} />
          </div>
        </aside>
      </div>
    </main>
  );
}
