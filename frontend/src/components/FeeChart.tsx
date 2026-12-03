import { useMemo, useState } from "react";
import { policyName } from "../lib/config";
import { txUrl } from "../lib/format";
import { pips } from "../lib/math";
import { swapContexts, type Era, type Ev } from "../lib/hooks";

/**
 * Every swap's fee, as the PoolManager emitted it, in order. Bands mark each policy period, so a change of policy is a
 * change you can see: a flat line under Static, a fee that climbs through a run of same-direction trades under Momentum.
 */
export default function FeeChart({ events, eras, maxFee, floor }: { events: Ev[]; eras: Era[] | undefined; maxFee?: number; floor?: number }) {
  const swaps = useMemo(() => swapContexts(events), [events]);
  const [hover, setHover] = useState<number>();

  const bands = useMemo(() => {
    if (!eras?.length || !swaps.length) return [];
    return eras.map((e, i) => {
      const from = swaps.findIndex((s) => s.timestamp >= e.start);
      const next = eras[i + 1];
      const to = next ? swaps.findIndex((s) => s.timestamp >= next.start) : swaps.length;
      const sl = swaps.slice(from < 0 ? swaps.length : from, to < 0 ? swaps.length : to);
      const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined);
      return {
        i,
        policy: e.policy,
        from: from < 0 ? swaps.length : from,
        to: to < 0 ? swaps.length : to,
        buys: avg(sl.filter((s) => !s.zeroForOne).map((s) => s.fee)),
        sells: avg(sl.filter((s) => s.zeroForOne).map((s) => s.fee)),
        top: sl.length ? Math.max(...sl.map((s) => s.fee)) : undefined,
      };
    });
  }, [eras, swaps]);

  const W = 860;
  const H = 260;
  const pad = { l: 46, r: 14, t: 26, b: 24 };
  const yMax = Math.max(maxFee ?? 10_000, ...swaps.map((s) => s.fee)) * 1.08;
  const n = Math.max(swaps.length, 2);
  const X = (i: number) => pad.l + (i / (n - 1)) * (W - pad.l - pad.r);
  const Y = (f: number) => pad.t + (1 - f / yMax) * (H - pad.t - pad.b);
  const h = hover !== undefined ? swaps[hover] : undefined;

  return (
    <section className="card">
      <div className="spread">
        <h2>Fees charged</h2>
        <span className="hint">{swaps.length} swaps · from Swap events</span>
      </div>
      <p className="sub">Every swap in this pool and the fee it paid, in order. Shaded bands are policy periods.</p>
      {swaps.length === 0 ? (
        <div className="empty">No swaps yet.</div>
      ) : (
        <>
          <div className="chart-wrap">
            <svg viewBox={`0 0 ${W} ${H}`} className="fee-chart" onMouseLeave={() => setHover(undefined)} role="img" aria-label="Fee per swap">
              {bands.map((b) =>
                b.to > b.from ? (
                  <g key={b.i}>
                    <rect
                      x={X(b.from) - 4}
                      y={pad.t - 18}
                      width={Math.max(8, X(b.to - 1) - X(b.from) + 8)}
                      height={H - pad.b - pad.t + 18}
                      className={`band ${b.i % 2 ? "odd" : ""}`}
                    />
                    <text x={X(b.from)} y={pad.t - 6} className="axis band-label">
                      #{b.i} {policyName(b.policy)}
                    </text>
                  </g>
                ) : null,
              )}
              {[0, 2500, 5000, 7500, 10000].filter((f) => f < yMax).map((f) => (
                <g key={f}>
                  <line x1={pad.l} x2={W - pad.r} y1={Y(f)} y2={Y(f)} className="grid-line" />
                  <text x={pad.l - 6} y={Y(f) + 4} className="axis" textAnchor="end">
                    {(f / 1e4).toFixed(2)}%
                  </text>
                </g>
              ))}
              {maxFee !== undefined && <line x1={pad.l} x2={W - pad.r} y1={Y(maxFee)} y2={Y(maxFee)} className="rail" />}
              {floor !== undefined && <line x1={pad.l} x2={W - pad.r} y1={Y(floor)} y2={Y(floor)} className="rail faint" />}
              {swaps.map((s, i) => (
                <circle
                  key={s.tx + i}
                  cx={X(i)}
                  cy={Y(s.fee)}
                  r={hover === i ? 5.5 : 3.6}
                  className={`dot ${s.zeroForOne ? "sell" : "buy"}`}
                  onMouseEnter={() => setHover(i)}
                />
              ))}
            </svg>
            {h && (
              <div className="chart-tip">
                <strong>{h.zeroForOne ? "Sell WETH" : "Buy WETH"}</strong> paid <strong>{pips(h.fee)}</strong>
                <span className="hint">
                  {" "}
                  · {new Date(h.timestamp * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" })} ·{" "}
                  <a href={txUrl(h.tx)} target="_blank" rel="noreferrer">
                    tx
                  </a>
                </span>
              </div>
            )}
          </div>
          <div className="row" style={{ gap: 16, margin: "8px 0 14px" }}>
            <span className="legend buy">Buy WETH</span>
            <span className="legend sell">Sell WETH</span>
            <span className="legend rail">Fee cap and floor</span>
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Period</th>
                  <th>Policy</th>
                  <th>Avg fee · buys</th>
                  <th>Avg fee · sells</th>
                  <th>Highest</th>
                </tr>
              </thead>
              <tbody>
                {[...bands].reverse().map((b) => (
                  <tr key={b.i}>
                    <td className="num">#{b.i}</td>
                    <td>{policyName(b.policy)}</td>
                    <td className="num">{b.buys === undefined ? "—" : pips(Math.round(b.buys))}</td>
                    <td className="num">{b.sells === undefined ? "—" : pips(Math.round(b.sells))}</td>
                    <td className="num">{b.top === undefined ? "—" : pips(b.top)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
