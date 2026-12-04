import { fmtUsd, txUrl } from "../lib/format";
import { usdc } from "../lib/math";
import type { Ev } from "../lib/hooks";
import { STEPS } from "./AuthorityPanel";

const OUTCOME = ["Didn't count", "Good", "Loss"];

/** Every scored period, newest first. */
export default function PeriodHistory({ events }: { events: Ev[] }) {
  const scored = events.filter((e) => e.name === "EpochScored").reverse();
  return (
    <section className="card">
      <h2>Every scored period</h2>
      {scored.length === 0 ? (
        <div className="empty">None yet.</div>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Result</th>
                <th>LPs</th>
                <th>Traded</th>
                <th>Curator after</th>
              </tr>
            </thead>
            <tbody>
              {scored.map((e) => {
                const o = Number(e.args.outcome);
                return (
                  <tr key={`${e.tx}:${e.logIndex}`}>
                    <td className="num">
                      <a href={txUrl(e.tx)} target="_blank" rel="noreferrer">
                        {new Date(e.ts * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                      </a>
                    </td>
                    <td>
                      <span className={`pill ${o === 1 ? "ok" : o === 2 ? "bad" : "neutral"}`}>{OUTCOME[o]}</span>
                    </td>
                    <td className="num">{fmtUsd(usdc(e.args.markout as bigint), 2)}</td>
                    <td className="num">{fmtUsd(usdc(e.args.volume as bigint), 2)}</td>
                    <td>{STEPS[Number(e.args.tier)]}</td>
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
