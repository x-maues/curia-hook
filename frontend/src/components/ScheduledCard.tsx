import { curiaAbi } from "../lib/abis";
import { ADDR, policyName } from "../lib/config";
import { pips } from "../lib/math";
import { useNow, type usePool } from "../lib/hooks";
import { useTx } from "../lib/tx";
import { clock } from "./AuthorityPanel";

/** The curator's pending change, if any: what it is, when it applies, and a button anyone can press once it's due. */
export default function ScheduledCard({ pool }: { pool: ReturnType<typeof usePool> }) {
  const now = useNow();
  const tx = useTx();
  const p = pool.proposal;
  if (!p) {
    return (
      <section className="card scheduled none">
        <span className="hint">Scheduled change</span>
        <span>None. The curator hasn't announced anything.</span>
      </section>
    );
  }
  const due = now >= p.eta;
  const apply = () =>
    tx
      .run([{ label: "Apply change", send: () => tx.writeContractAsync({ address: ADDR.hook, abi: curiaAbi, functionName: "activate", args: [pool.key] }) }])
      .then(() => pool.refetch());
  return (
    <section className="card scheduled">
      <div className="spread">
        <div>
          <span className="hint">Scheduled change</span>
          <div className="scheduled-what">
            Switch to <strong>{policyName(p.policy)}</strong>, minimum fee {pips(p.floor)}
          </div>
        </div>
        {due ? (
          <button className="btn" disabled={tx.busy} onClick={apply} title="Anyone can apply a change once its notice is over">
            Apply now
          </button>
        ) : (
          <span className="pill warn num">in {clock(p.eta - now)}</span>
        )}
      </div>
      {tx.status && <div className="status good">{tx.status}</div>}
      {tx.error && <div className="status err">{tx.error}</div>}
    </section>
  );
}
