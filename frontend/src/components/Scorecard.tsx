import { policyName } from "../lib/config";
import { fmtNum, fmtUsd } from "../lib/format";
import { usdc } from "../lib/math";
import type { Era } from "../lib/hooks";

/**
 * One row per policy era. Markout is the LPs' side of every swap, valued at the pool price one window later: what LPs
 * gained (fees, uninformed flow) or lost (informed flow) trading with that era's swappers.
 */
export default function Scorecard({ eras, atMarket }: { eras: Era[] | undefined; window?: number; atMarket?: boolean }) {
  const rows = [...(eras ?? [])].map((e, i) => ({ ...e, i })).reverse();
  const per10k = (e: Era) => (e.volume === 0n ? undefined : (usdc(e.markout) / usdc(e.volume)) * 10_000);
  const scale = Math.max(1, ...rows.map((e) => Math.abs(per10k(e) ?? 0)));
  return (
    <section className="card">
      <div className="spread">
        <h2>LP results by fee rule</h2>
        <span className="hint">Recorded on-chain</span>
      </div>
      <p className="sub">
        What LPs made or lost while each rule was active, fees included, at the {atMarket ? "Chainlink price" : "pool price"}. Each period had its own
        market, so compare with care.
      </p>
      {rows.length === 0 ? (
        <div className="empty">Loading…</div>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Period</th>
                <th>Policy</th>
                <th>Started</th>
                <th>Swaps</th>
                <th>Volume</th>
                <th>LP profit / loss</th>
                <th>Per $10k volume</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => {
                const p = per10k(e);
                return (
                  <tr key={e.i}>
                    <td className="num">#{e.i}</td>
                    <td>
                      {policyName(e.policy)} {e.i === (eras?.length ?? 0) - 1 && <span className="chip">current</span>}
                    </td>
                    <td className="num">{new Date(e.start * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</td>
                    <td className="num">{e.swaps.toString()}</td>
                    <td className="num">{fmtUsd(usdc(e.volume), 0)}</td>
                    <td className="num" style={{ color: e.markout < 0n ? "var(--rose)" : e.markout > 0n ? "var(--mint)" : undefined }}>
                      {fmtUsd(usdc(e.markout), 4)}
                    </td>
                    <td className="num" style={{ minWidth: 150 }}>
                      {p === undefined ? (
                        "—"
                      ) : (
                        <div className="bar-cell">
                          <span className="bar-track">
                            <span
                              className={`bar-fill ${p < 0 ? "neg" : "pos"}`}
                              style={{ width: `${(Math.abs(p) / scale) * 50}%`, [p < 0 ? "right" : "left"]: "50%" }}
                            />
                          </span>
                          {fmtNum(p, 2)}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
