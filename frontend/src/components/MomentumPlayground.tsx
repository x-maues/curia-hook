import { useState } from "react";
import { DEPLOYED_MOMENTUM, clamp, feeFor, type MomentumParams } from "../lib/momentum";
import { pips } from "../lib/math";

/**
 * Drag the price away from its anchor and read the fee each direction would pay. Same formula as the contract, held to
 * the pool's rails. `live` marks where the pool actually is right now, when Momentum is the active policy.
 */
export default function MomentumPlayground({
  params = DEPLOYED_MOMENTUM,
  floor = 100,
  max = 10_000,
  live,
}: {
  params?: MomentumParams;
  floor?: number;
  max?: number;
  live?: number;
}) {
  const [m, setM] = useState(180);
  const R = 400;
  const buy = clamp(feeFor(params, m, false), floor, max);
  const sell = clamp(feeFor(params, m, true), floor, max);

  // the curve
  const W = 1000;
  const H = 280;
  const pad = { l: 50, r: 12, t: 18, b: 28 };
  const yMax = Math.max(max, params.baseFee + params.maxPremium) * 1.05;
  const X = (v: number) => pad.l + ((v + R) / (2 * R)) * (W - pad.l - pad.r);
  const Y = (f: number) => pad.t + (1 - f / yMax) * (H - pad.t - pad.b);
  const line = (zeroForOne: boolean) =>
    Array.from({ length: 2 * R + 1 }, (_, i) => i - R)
      .filter((v) => v % 4 === 0)
      .map((v, i) => `${i ? "L" : "M"}${X(v).toFixed(1)},${Y(clamp(feeFor(params, v, zeroForOne), floor, max)).toFixed(1)}`)
      .join("");

  const words =
    Math.abs(m) < params.threshold
      ? "The price is at its anchor. Both directions pay the base fee."
      : `The price is ${Math.abs(m)} ticks (${(Math.abs(1.0001 ** m - 1) * 100).toFixed(2)}%) ${m > 0 ? "above" : "below"} its anchor. ${
          m > 0 ? "Buys" : "Sells"
        } continue the move and pay more; ${m > 0 ? "sells" : "buys"} reverse it and pay less.`;

  return (
    <div className="playground">
      <div className="pg-readout">
        <div className={`pg-fee ${buy > params.baseFee ? "up" : buy < params.baseFee ? "down" : ""}`}>
          <span className="label">Buy WETH pays</span>
          <span className="value">{pips(buy)}</span>
        </div>
        <div className={`pg-fee ${sell > params.baseFee ? "up" : sell < params.baseFee ? "down" : ""}`}>
          <span className="label">Sell WETH pays</span>
          <span className="value">{pips(sell)}</span>
        </div>
      </div>

      <svg viewBox={`0 0 ${W} ${H}`} className="pg-chart" role="img" aria-label="Fee by momentum, for buys and sells">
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
        <line x1={pad.l} x2={W - pad.r} y1={Y(max)} y2={Y(max)} className="rail" />
        <text x={W - pad.r} y={Y(max) - 5} className="axis rail-label" textAnchor="end">
          pool cap {pips(max)}
        </text>
        <path d={line(false)} className="curve buy" />
        <path d={line(true)} className="curve sell" />
        {live !== undefined && Math.abs(live) <= R && (
          <g>
            <line x1={X(live)} x2={X(live)} y1={pad.t} y2={H - pad.b} className="live-line" />
            <text x={X(live) + 4} y={pad.t + 10} className="axis live-label">
              live
            </text>
          </g>
        )}
        <line x1={X(m)} x2={X(m)} y1={pad.t} y2={H - pad.b} className="cursor" />
        <circle cx={X(m)} cy={Y(buy)} r={5} className="dot buy" />
        <circle cx={X(m)} cy={Y(sell)} r={5} className="dot sell" />
        <text x={pad.l} y={H - 6} className="axis">
          price below anchor
        </text>
        <text x={W - pad.r} y={H - 6} className="axis" textAnchor="end">
          price above anchor
        </text>
      </svg>

      <input
        type="range"
        min={-R}
        max={R}
        step={1}
        value={m}
        onChange={(e) => setM(Number(e.target.value))}
        className="pg-slider"
        aria-label="Ticks between price and anchor"
      />
      <div className="spread">
        <p className="hint" style={{ margin: 0 }}>
          {words}
        </p>
        {live !== undefined && (
          <button className="linkish" onClick={() => setM(Math.max(-R, Math.min(R, live)))}>
            Jump to live
          </button>
        )}
      </div>
      <div className="row" style={{ gap: 16, marginTop: 10 }}>
        <span className="legend buy">Buy WETH</span>
        <span className="legend sell">Sell WETH</span>
      </div>
    </div>
  );
}
