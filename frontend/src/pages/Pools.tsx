import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { usePublicClient, useReadContracts } from "wagmi";
import { curiaAbi, stateViewAbi } from "../lib/abis";
import { ADDR, policyName } from "../lib/config";
import { short } from "../lib/format";
import { pips } from "../lib/math";
import { DEMO_POOL, myPools, poolPath, refFor } from "../lib/pool";

const STEP = ["Probation", "Established", "Creator's limits"];

/**
 * Every Curia pool, found by asking the chain directly (no event history, which public endpoints prune): a pool exists
 * if its price is set, and is Curia's if the hook has governance for it.
 */
function usePoolSpacings() {
  const client = usePublicClient();
  const [spacings, setSpacings] = useState<number[] | undefined>();
  useEffect(() => {
    if (!client) return;
    (async () => {
      const candidates = [DEMO_POOL.spacing, ...Array.from({ length: 60 }, (_, i) => i + 2).filter((s) => s !== DEMO_POOL.spacing)];
      try {
        const res = await client.multicall({
          contracts: candidates.flatMap((s) => [
            { address: ADDR.stateView, abi: stateViewAbi, functionName: "getSlot0", args: [refFor(s).id] } as const,
            { address: ADDR.hook, abi: curiaAbi, functionName: "governance", args: [refFor(s).id] } as const,
          ]),
        });
        setSpacings(
          candidates.filter((_, i) => {
            const slot = res[i * 2].result as readonly [bigint] | undefined;
            const gov = res[i * 2 + 1].result as readonly [string, number, number] | undefined;
            return !!slot && slot[0] !== 0n && !!gov && gov[2] > 0;
          }),
        );
      } catch {
        setSpacings([DEMO_POOL.spacing]);
      }
    })();
  }, [client]);
  return spacings;
}

export default function Pools() {
  const spacings = usePoolSpacings();
  const refs = (spacings ?? []).map((s) => refFor(s));
  const hook = { address: ADDR.hook, abi: curiaAbi } as const;
  const { data } = useReadContracts({
    contracts: refs.flatMap((r) => [
      { ...hook, functionName: "governance", args: [r.id] },
      { ...hook, functionName: "pricing", args: [r.id] },
      { ...hook, functionName: "standing", args: [r.id] },
      { address: ADDR.stateView, abi: stateViewAbi, functionName: "getLiquidity", args: [r.id] },
      { ...hook, functionName: "seatOpen", args: [r.id] },
    ]),
    query: { enabled: refs.length > 0, refetchInterval: 10_000 },
  });
  const at = (i: number) => data?.[i]?.result as never;
  const mine = myPools();

  return (
    <main className="page">
      <section className="page-head">
        <span className="eyebrow">Pools</span>
        <h1>
          Curated pools, <em>live.</em>
        </h1>
        <p>Every pool running on Curia. Open one to see its rules and its curator's record, or launch your own.</p>
        <div className="row">
          <Link to="/pools/new" className="btn primary">
            Launch a pool
          </Link>
        </div>
      </section>

      <section className="card">
        {spacings === undefined ? (
          <div className="empty">Looking for pools…</div>
        ) : (
          <div className="table-wrap">
            <table className="table pools-table">
              <thead>
                <tr>
                  <th>Pool</th>
                  <th>Curator</th>
                  <th>Curator's step</th>
                  <th>Fee rule</th>
                  <th>Liquidity</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {refs.map((r, i) => {
                  const gov = at(i * 5) as readonly [string, number, number, number] | undefined;
                  const pricing = at(i * 5 + 1) as readonly [string, number, number, number] | undefined;
                  const standing = at(i * 5 + 2) as readonly [number] | undefined;
                  const liq = at(i * 5 + 3) as bigint | undefined;
                  const open = at(i * 5 + 4) as boolean | undefined;
                  return (
                    <tr key={r.id}>
                      <td>
                        WETH / USDC <span className="hint">#{r.spacing}</span> {r.demo && <span className="chip">demo</span>}
                      </td>
                      <td className="num">{gov ? short(gov[0]) : "—"}</td>
                      <td>
                        {standing ? STEP[Number(standing[0])] : "—"} {open && <span className="pill bad">Seat open</span>}
                      </td>
                      <td>
                        {pricing ? policyName(pricing[0]) : "—"} {pricing && <span className="hint">min {pips(pricing[1])}</span>}
                      </td>
                      <td>{liq === undefined ? "—" : liq === 0n ? <span className="pill warn">Empty</span> : <span className="pill ok">Active</span>}</td>
                      <td>
                        <Link to={poolPath(r)} className="btn small">
                          Open
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {mine.length > 0 && (
        <section className="card" style={{ marginTop: 16 }}>
          <h2>Your custom pools</h2>
          <p className="sub">Pools you launched for other token pairs, from this browser.</p>
          <ul className="mine">
            {mine.map((p) => {
              const r = refFor(p.spacing, p.t0, p.t1);
              return (
                <li key={p.id}>
                  <span className="num">
                    {short(p.t0)} / {short(p.t1)} <span className="hint">#{p.spacing}</span>
                  </span>
                  <Link to={poolPath(r)} className="btn small">
                    Open
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </main>
  );
}
