import { useMemo, useState } from "react";
import data from "../lib/ladderReplay.json";
import { fmtUsd } from "../lib/format";
import { DOCS } from "../lib/config";

type Series = { tier: number[]; pnl: number[]; final: number; free: number; share: number[] };
const D = data as { epochSeconds: number; start: number; targetBps: number; tiers: number[][]; policies: Record<string, Series> };

const ROWS: { key: string; name: string; note: string }[] = [
  { key: "gap 0.5/1%/40bp", name: "Oracle gap", note: "half the gap to the market, on swaps that close it" },
  { key: "flat 0.05%", name: "Flat 0.05%", note: "what the pool charges today" },
  { key: "flat 0.01%", name: "Flat 0.01%", note: "too cheap: arbitrage costs LPs more" },
  { key: "flat 0.30%", name: "Flat 0.30%", note: "too dear: ordinary flow leaves, arbitrage stays" },
];
const RUNG = ["Probation", "Established", "Full limits"];
const COLOR = ["rgba(255, 122, 154, 0.75)", "rgba(255, 196, 107, 0.75)", "rgba(110, 242, 196, 0.8)"];

/** Run-length segments, so a year of 4-hour epochs is a few hundred rectangles, not two thousand. */
function runs(tier: number[]) {
  const out: { from: number; to: number; tier: number }[] = [];
  for (let i = 0; i < tier.length; i++) {
    const last = out[out.length - 1];
    if (last && last.tier === tier[i]) last.to = i + 1;
    else out.push({ from: i, to: i + 1, tier: tier[i] });
  }
  return out;
}

/**
 * The ladder's rules replayed over a year of real Uniswap v4 ETH/USDC swaps, one row per curator policy. A simulation,
 * and labelled as one: research/ladder.py, finding #19.
 */
export default function LadderReplay() {
  const n = D.policies[ROWS[0].key].tier.length;
  const [hover, setHover] = useState<number | undefined>();
  const segs = useMemo(() => Object.fromEntries(ROWS.map((r) => [r.key, runs(D.policies[r.key].tier)])), []);
  const W = 1000;
  const rowH = 30;
  const gap = 34;
  const top = 8;
  const H = top + ROWS.length * (rowH + gap);
  const X = (i: number) => (i / n) * W;
  const months = Array.from({ length: 12 }, (_, m) => {
    const t = new Date(D.start * 1000);
    t.setUTCMonth(t.getUTCMonth() + m + 1, 1);
    t.setUTCHours(0, 0, 0, 0);
    const i = (t.getTime() / 1000 - D.start) / D.epochSeconds;
    return { i, label: t.toLocaleString("en-US", { month: "short", timeZone: "UTC" }) };
  }).filter((m) => m.i > 0 && m.i < n);
  const at = hover === undefined ? undefined : new Date((D.start + hover * D.epochSeconds) * 1000);

  return (
    <div className="ladder-replay">
      <svg
        viewBox={`0 0 ${W} ${H + 18}`}
        className="pg-chart"
        role="img"
        aria-label="Each curator's rung over a year, replayed"
        onMouseMove={(e) => {
          const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
          setHover(Math.max(0, Math.min(n - 1, Math.floor(((e.clientX - r.left) / r.width) * n))));
        }}
        onMouseLeave={() => setHover(undefined)}
      >
        {ROWS.map((r, k) => {
          const y = top + k * (rowH + gap);
          return (
            <g key={r.key}>
              <text x={0} y={y - 6} className="lr-name">
                {r.name}
                <tspan className="lr-note"> · {r.note}</tspan>
              </text>
              {segs[r.key].map((s, j) => (
                <rect key={j} x={X(s.from)} y={y} width={Math.max(0.6, X(s.to) - X(s.from))} height={rowH} fill={COLOR[s.tier]} />
              ))}
            </g>
          );
        })}
        {months.map((m) => (
          <g key={m.label + m.i}>
            <line x1={X(m.i)} x2={X(m.i)} y1={top} y2={H - gap + 4} className="lr-month" />
            <text x={X(m.i) + 3} y={H + 12} className="axis">
              {m.label}
            </text>
          </g>
        ))}
        {hover !== undefined && <line x1={X(hover) + 0.5} x2={X(hover) + 0.5} y1={0} y2={H} className="cursor" />}
      </svg>

      <div className="lr-legend">
        {RUNG.map((name, i) => (
          <span key={name}>
            <i style={{ background: COLOR[i] }} />
            {name} ({(D.tiers[i][0] / 1e4).toFixed(2)}–{(D.tiers[i][1] / 1e4).toFixed(2)}%)
          </span>
        ))}
        <span className="hint">{at ? `${at.toUTCString().slice(5, 22)} UTC` : "Hover to read a date"}</span>
      </div>

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Curator's policy</th>
              <th>On probation</th>
              <th>On full limits</th>
              <th>LP result, under the ladder</th>
              {hover !== undefined && <th>Rung at cursor</th>}
            </tr>
          </thead>
          <tbody>
            {ROWS.map((r) => {
              const p = D.policies[r.key];
              return (
                <tr key={r.key}>
                  <td>{r.name}</td>
                  <td className="num">{(p.share[0] * 100).toFixed(0)}%</td>
                  <td className="num">{p.share[2] < 0.01 ? (p.share[2] * 100).toFixed(1) : (p.share[2] * 100).toFixed(0)}%</td>
                  <td className="num" style={{ color: p.final < 0 ? "var(--rose)" : "var(--mint)" }}>
                    {fmtUsd(p.final, 0)}
                  </td>
                  {hover !== undefined && <td>{RUNG[p.tier[hover]]}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="hint" style={{ marginBottom: 0 }}>
        A simulation on real data: the hook's ladder rules replayed over every swap of a year of Uniswap v4 ETH/USDC (633,141 swaps), 4-hour
        scoring periods, a target of {D.targetBps} bp of volume, with traders reacting to each curator's clipped fee as in the research. It shows the ladder
        keeping harmful curators on short limits. It barely separates the oracle-gap policy from a flat 0.05%, which is why we call it a guard, not a
        skill ranking.{" "}
        <a href={DOCS.research} target="_blank" rel="noreferrer">
          Finding #19
        </a>
      </p>
    </div>
  );
}
