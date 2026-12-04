import { useState } from "react";
import { DEPLOYED_GAP, gapFee, type GapParams } from "../lib/gap";
import { pips } from "../lib/math";
import { clamp } from "../lib/momentum";

/**
 * Move the market away from the pool and read what each direction pays. Same formula as OracleGapPolicy, held to the
 * curator's current range, so on probation you can watch the premium being clipped. `live` marks the real gap now.
 */
export default function GapPlayground({
  params = DEPLOYED_GAP,
  floor = 100,
  max = 10_000,
  railsMax,
  live,
}: {
  params?: GapParams;
  floor?: number;
  max?: number;
  railsMax?: number;
  live?: number;
}) {
  const [g, setG] = useState(120);
  const R = 300;
  const buy = clamp(gapFee(params, g, true), floor, max);
  const sell = clamp(gapFee(params, g, false), floor, max);
  const unclipped = Math.max(gapFee(params, g, true), gapFee(params, g, false));
  const clipped = unclipped > max;

  const W = 1000;
  const H = 260;
  const pad = { l: 50, r: 12, t: 18, b: 28 };
  const yMax = Math.max(railsMax ?? max, params.baseFee + params.maxPremium) * 1.05;
  const X = (v: number) => pad.l + ((v + R) / (2 * R)) * (W - pad.l - pad.r);
  const Y = (f: number) => pad.t + (1 - f / yMax) * (H - pad.t - pad.b);
  const path = (b: boolean, held: boolean) =>
    Array.from({ length: 2 * R + 1 }, (_, i) => i - R)
      .filter((v) => v % 2 === 0)
      .map((v, i) => {
        const f = gapFee(params, v, b);
        return `${i ? "L" : "M"}${X(v).toFixed(1)},${Y(held ? clamp(f, floor, max) : f).toFixed(1)}`;
      })
      .join("");

  const words =
    Math.abs(g) < params.deadBps
      ? `Inside ${params.deadBps / 100}%: noise, not a mispricing. Both directions pay the base fee.`
      : g > 0
        ? `The market is ${(g / 100).toFixed(2)}% above the pool. A buy closes that gap and pays half of it; a sell widens it and pays the base fee.`
        : `The market is ${(-g / 100).toFixed(2)}% below the pool. A sell closes that gap and pays half of it; a buy widens it and pays the base fee.`;

  return (
    <div className="playground">
      <div className="pg-readout">
        <div className={`pg-fee ${buy > params.baseFee ? "up" : ""}`}>
          <span className="label">Buy WETH pays</span>
          <span className="value">{pips(buy)}</span>
        </div>
        <div className={`pg-fee ${sell > params.baseFee ? "up" : ""}`}>
          <span className="label">Sell WETH pays</span>
          <span className="value">{pips(sell)}</span>
        </div>
      </div>

      <svg viewBox={`0 0 ${W} ${H}`} className="pg-chart" role="img" aria-label="Fee by gap to the market, for buys and sells">
        {[0, 0.25, 0.5, 0.75, 1].map((k) => {
          const f = Math.round((yMax * k) / 2500) * 2500;
          return (
            <g key={k}>
              <line x1={pad.l} x2={W - pad.r} y1={Y(f)} y2={Y(f)} className="grid-line" />
              <text x={pad.l - 6} y={Y(f) + 4} className="axis" textAnchor="end">
                {(f / 1e4).toFixed(2)}%
              </text>
            </g>
          );
        })}
        <line x1={X(0)} x2={X(0)} y1={pad.t} y2={H - pad.b} className="grid-line" />
        {railsMax !== undefined && railsMax !== max && (
          <>
            <line x1={pad.l} x2={W - pad.r} y1={Y(railsMax)} y2={Y(railsMax)} className="rail faint" />
            <text x={W - pad.r} y={Y(railsMax) - 5} className="axis" textAnchor="end">
              creator's limits {pips(railsMax)}
            </text>
          </>
        )}
        <line x1={pad.l} x2={W - pad.r} y1={Y(max)} y2={Y(max)} className="rail" />
        <text x={W - pad.r} y={Y(max) - 5} className="axis rail-label" textAnchor="end">
          curator's cap now {pips(max)}
        </text>
        <path d={path(true, false)} className="curve ghost" />
        <path d={path(false, false)} className="curve ghost" />
        <path d={path(true, true)} className="curve buy" />
        <path d={path(false, true)} className="curve sell" />
        {live !== undefined && Math.abs(live) <= R && (
          <g>
            <line x1={X(live)} x2={X(live)} y1={pad.t} y2={H - pad.b} className="live-line" />
            <text x={X(live) + 4} y={pad.t + 10} className="axis live-label">
              live
            </text>
          </g>
        )}
        <line x1={X(g)} x2={X(g)} y1={pad.t} y2={H - pad.b} className="cursor" />
        <circle cx={X(g)} cy={Y(buy)} r={5} className="dot buy" />
        <circle cx={X(g)} cy={Y(sell)} r={5} className="dot sell" />
        <text x={pad.l} y={H - 6} className="axis">
          market 3% below the pool
        </text>
        <text x={W - pad.r} y={H - 6} className="axis" textAnchor="end">
          market 3% above
        </text>
      </svg>

      <input
        type="range"
        min={-R}
        max={R}
        step={1}
        value={g}
        onChange={(e) => setG(Number(e.target.value))}
        className="pg-slider"
        aria-label="Gap between the market and the pool, in basis points"
      />
      <div className="spread">
        <p className="hint" style={{ margin: 0 }}>
          {words}
        </p>
        {live !== undefined && (
          <button className="linkish" onClick={() => setG(Math.max(-R, Math.min(R, Math.round(live))))}>
            Jump to live
          </button>
        )}
      </div>
      {clipped && (
        <p className="hint">
          The policy asks {pips(unclipped)} here. The curator's current range caps it at {pips(max)}. The dashed curves are what it charges once
          they earn the creator's full limits.
        </p>
      )}
      <div className="row" style={{ gap: 16, marginTop: 10 }}>
        <span className="legend buy">Buy WETH</span>
        <span className="legend sell">Sell WETH</span>
      </div>
    </div>
  );
}
