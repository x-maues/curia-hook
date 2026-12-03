import { useEffect, useRef } from "react";
import { DEPLOYED_MOMENTUM, clamp, decayedAnchor, feeFor, type MomentumParams } from "../lib/momentum";

/**
 * The hero: a running simulation of the deployed Momentum policy. Swaps stream through the hook; each one is priced by
 * the same formula the contract runs, against an anchor that trails the price. Calm two-way flow pays the base fee;
 * a run in one direction pays more the further it pushes; trades back against it pay less.
 */
type Chip = { buy: boolean; fee: number; x: number; y: number; v: number; born: number; paid: boolean };
type Pt = { t: number; tick: number; anchor: number };

const FLOOR = 100;
const MAX = 10_000;
const SPEED = 9; // simulated seconds per real second, so the 120 s half-life is visible

export default function FeeGate({ params = DEPLOYED_MOMENTUM }: { params?: MomentumParams }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d")!;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let w = 0;
    let h = 0;
    const fit = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const r = canvas.getBoundingClientRect();
      w = r.width;
      h = r.height;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(canvas);

    // --- simulation state -------------------------------------------------------------------------------------
    let t = 0;
    let tick = 0;
    let anchor = 0;
    let at = 0;
    let trend = 0; // −1, 0, +1
    let trendUntil = 0;
    let nextSwap = 0;
    let lpFees = 0;
    let laneN = 0;
    let volume = 0;
    const path: Pt[] = [];
    const chips: Chip[] = [];

    const swap = () => {
      if (t > trendUntil) {
        trend = Math.random() < 0.45 ? 0 : Math.random() < 0.5 ? 1 : -1;
        trendUntil = t + (trend ? 40 + Math.random() * 50 : 30 + Math.random() * 40);
      }
      const buy = trend ? Math.random() < 0.78 === trend > 0 : Math.random() < 0.5;
      const a = decayedAnchor(anchor, at, tick, params.halfLife, Math.floor(t));
      const fee = clamp(feeFor(params, tick - a, !buy), FLOOR, MAX);
      const move = Math.round((trend ? 9 + Math.random() * 18 : 2 + Math.random() * 8) * (buy ? 1 : -1));
      anchor = a;
      at = Math.floor(t);
      tick += move;
      const size = 1 + Math.random() * 2;
      volume += size;
      lpFees += (size * fee) / 1e6;
      laneN = (laneN + 1) % 3;
      const lane = (buy ? 0.57 : 0.76) + laneN * 0.065;
      chips.push({ buy, fee, x: -60, y: h * lane, v: 85 + Math.random() * 20, born: t, paid: false });
    };

    // --- drawing ----------------------------------------------------------------------------------------------
    const feeColor = (fee: number) => {
      if (fee < params.baseFee) return [110, 242, 196]; // mint: discount
      if (fee === params.baseFee) return [182, 163, 255]; // violet: base
      const k = Math.min(1, (fee - params.baseFee) / params.maxPremium);
      return [255, Math.round(196 - k * 74), Math.round(107 + k * 47)]; // amber → rose
    };
    const rgba = (c: number[], a: number) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

    const roundRect = (x: number, y: number, ww: number, hh: number, r: number) => {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + ww, y, x + ww, y + hh, r);
      ctx.arcTo(x + ww, y + hh, x, y + hh, r);
      ctx.arcTo(x, y + hh, x, y, r);
      ctx.arcTo(x, y, x + ww, y, r);
      ctx.closePath();
    };

    const draw = () => {
      ctx.clearRect(0, 0, w, h);
      const gateX = w * 0.56;

      // price vs anchor
      const top = 18;
      const chartH = h * 0.38;
      const span = 240; // simulated seconds shown
      const pts = path.filter((p) => p.t > t - span);
      if (pts.length > 1) {
        const lo = Math.min(...pts.map((p) => Math.min(p.tick, p.anchor))) - 10;
        const hi = Math.max(...pts.map((p) => Math.max(p.tick, p.anchor))) + 10;
        const X = (tt: number) => ((tt - (t - span)) / span) * w;
        const Y = (k: number) => top + chartH - ((k - lo) / (hi - lo)) * chartH;
        // the gap between price and anchor is the momentum the policy prices
        ctx.beginPath();
        pts.forEach((p, i) => (i ? ctx.lineTo(X(p.t), Y(p.tick)) : ctx.moveTo(X(p.t), Y(p.tick))));
        for (let i = pts.length - 1; i >= 0; i--) ctx.lineTo(X(pts[i].t), Y(pts[i].anchor));
        ctx.closePath();
        ctx.fillStyle = "rgba(255,196,107,0.10)";
        ctx.fill();

        ctx.setLineDash([4, 5]);
        ctx.strokeStyle = "rgba(182,163,255,0.75)";
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        pts.forEach((p, i) => (i ? ctx.lineTo(X(p.t), Y(p.anchor)) : ctx.moveTo(X(p.t), Y(p.anchor))));
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.strokeStyle = "rgba(255,255,255,0.92)";
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        pts.forEach((p, i) => (i ? ctx.lineTo(X(p.t), Y(p.tick)) : ctx.moveTo(X(p.t), Y(p.tick))));
        ctx.stroke();

        const last = pts[pts.length - 1];
        ctx.fillStyle = "#fff";
        ctx.beginPath();
        ctx.arc(X(last.t), Y(last.tick), 3.5, 0, Math.PI * 2);
        ctx.fill();

        ctx.font = "500 11px JetBrains Mono, monospace";
        ctx.fillStyle = "rgba(255,255,255,0.75)";
        ctx.fillText("price", 4, top + 4);
        ctx.fillStyle = "rgba(182,163,255,0.85)";
        ctx.fillText(w < 440 ? "- - anchor" : `- - anchor (half-life ${params.halfLife} s)`, 50, top + 4);
        const m = last.tick - last.anchor;
        ctx.fillStyle = Math.abs(m) >= params.threshold ? "rgba(255,196,107,0.95)" : "rgba(255,255,255,0.5)";
        ctx.textAlign = "right";
        ctx.fillText(`${w < 440 ? "" : "momentum "}${m > 0 ? "+" : ""}${m} ticks`, w - 4, top + 4);
        ctx.textAlign = "left";
      }

      // the gate
      const g = ctx.createLinearGradient(gateX, h * 0.48, gateX, h * 0.92);
      g.addColorStop(0, "rgba(139,108,255,0)");
      g.addColorStop(0.5, "rgba(139,108,255,0.9)");
      g.addColorStop(1, "rgba(139,108,255,0)");
      ctx.fillStyle = g;
      ctx.fillRect(gateX - 1.5, h * 0.48, 3, h * 0.44);
      ctx.shadowColor = "rgba(139,108,255,0.9)";
      ctx.shadowBlur = 24;
      ctx.fillRect(gateX - 1.5, h * 0.58, 3, h * 0.24);
      ctx.shadowBlur = 0;
      ctx.font = "600 10px Inter, sans-serif";
      ctx.fillStyle = "rgba(182,163,255,0.9)";
      ctx.textAlign = "center";
      ctx.fillText("CURIA HOOK", gateX, h * 0.5);
      ctx.fillStyle = "rgba(255,255,255,0.35)";
      ctx.fillText("SWAPS IN", w * 0.16, h * 0.5);
      ctx.fillText("PRICED · TO LPs", w * 0.82, h * 0.5);
      ctx.textAlign = "left";

      // chips
      for (const c of chips) {
        const paid = c.x > gateX;
        const col = paid ? feeColor(c.fee) : [255, 255, 255];
        const label = paid ? `${c.buy ? "BUY" : "SELL"} ${(c.fee / 1e4).toFixed(2)}%` : c.buy ? "BUY" : "SELL";
        ctx.font = "600 10.5px JetBrains Mono, monospace";
        const tw = ctx.measureText(label).width + 16;
        const fade = Math.min(1, (w - c.x) / 80);
        roundRect(c.x - tw / 2, c.y - 10, tw, 20, 10);
        ctx.fillStyle = rgba(col, paid ? 0.16 * fade : 0.06);
        ctx.fill();
        ctx.strokeStyle = rgba(col, (paid ? 0.7 : 0.25) * fade);
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = rgba(col, (paid ? 1 : 0.6) * fade);
        ctx.textAlign = "center";
        ctx.fillText(label, c.x, c.y + 3.5);
        ctx.textAlign = "left";
        if (paid && !c.paid) {
          c.paid = true;
          ctx.shadowColor = rgba(col, 1);
          ctx.shadowBlur = 30;
          ctx.fillStyle = rgba(col, 0.9);
          ctx.fillRect(gateX - 2, c.y - 12, 4, 24);
          ctx.shadowBlur = 0;
        }
      }

      // footer: what the LPs earned in the simulation
      ctx.font = "500 11px JetBrains Mono, monospace";
      ctx.fillStyle = "rgba(255,255,255,0.45)";
      ctx.fillText(`avg fee ${volume ? ((lpFees / volume) * 100).toFixed(3) : "0.300"}%`, 4, h - 8);
      ctx.textAlign = "right";
      ctx.fillText(w < 440 ? "simulation" : "simulated with the deployed policy's formula", w - 4, h - 8);
      ctx.textAlign = "left";
    };

    let raf = 0;
    let last = performance.now();
    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      t += dt * SPEED;
      if (t >= nextSwap) {
        swap();
        nextSwap = t + (trend ? 2.6 : 3.4) + Math.random() * 2.4;
      }
      const a = decayedAnchor(anchor, at, tick, params.halfLife, Math.floor(t));
      if (!path.length || t - path[path.length - 1].t > 0.8) path.push({ t, tick, anchor: a });
      while (path.length && path[0].t < t - 300) path.shift();
      for (const c of chips) c.x += c.v * dt;
      while (chips.length && chips[0].x > w + 80) chips.shift();
      draw();
      raf = requestAnimationFrame(frame);
    };
    // Warm up, so the first frame already shows a few minutes of market and swaps in flight.
    for (; t < 260; t += 0.5) {
      if (t >= nextSwap) {
        swap();
        nextSwap = t + (trend ? 2.6 : 3.4) + Math.random() * 2.4;
      }
      path.push({ t, tick, anchor: decayedAnchor(anchor, at, tick, params.halfLife, Math.floor(t)) });
    }
    for (const c of chips) c.x = -60 + (c.v * (t - c.born)) / SPEED;
    while (chips.length && chips[0].x > w + 80) chips.shift();
    for (const c of chips) c.paid = c.x > w * 0.56;
    if (reduced) {
      draw();
    } else {
      raf = requestAnimationFrame(frame);
    }
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [params]);

  return <canvas ref={ref} className="fee-gate" aria-label="Simulation: swaps priced by the Momentum policy as the price moves" />;
}
