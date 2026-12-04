import { useEffect, useRef } from "react";
import { DEPLOYED_GAP, gapFee, type GapParams } from "../lib/gap";

/**
 * The hero: an illustration of the oracle-gap policy. The market (Chainlink) moves; the pool lags behind it. Ordinary
 * swaps pay the base fee. A swap that closes the gap between pool and market pays a share of it, computed with the same
 * formula as the deployed contract (lib/gap.ts).
 */
type Chip = { buy: boolean; fee: number; arb: boolean; x: number; y: number; v: number; born: number; paid: boolean };
type Pt = { t: number; pool: number; market: number };

const SPEED = 9;

export default function FeeGate({ params = DEPLOYED_GAP }: { params?: GapParams }) {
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

    // --- simulation -------------------------------------------------------------------------------------------
    let t = 0;
    let market = 1600;
    let pool = 1600;
    let nextSwap = 0;
    let nextMove = 0;
    let laneN = 0;
    const path: Pt[] = [];
    const chips: Chip[] = [];
    const gapNow = () => (market / pool - 1) * 1e4;

    const moveMarket = () => {
      // calm drift, with an occasional jump the pool hasn't caught up with yet
      const jump = Math.random() < 0.3 ? (Math.random() < 0.5 ? -1 : 1) * (0.6 + Math.random() * 0.8) : (Math.random() - 0.5) * 0.25;
      market *= 1 + jump / 100;
    };

    const swap = () => {
      const g = gapNow();
      const arb = Math.abs(g) >= params.deadBps && Math.random() < 0.55;
      const buy = arb ? g > 0 : Math.random() < 0.5;
      const fee = gapFee(params, g, buy);
      if (arb) pool += (market - pool) * (0.7 + Math.random() * 0.25);
      else pool *= 1 + ((buy ? 1 : -1) * (0.02 + Math.random() * 0.06)) / 100;
      laneN = (laneN + 1) % 3;
      chips.push({ buy, fee, arb, x: -60, y: h * (0.6 + laneN * 0.1), v: 85 + Math.random() * 20, born: t, paid: false });
    };

    // --- drawing ----------------------------------------------------------------------------------------------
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
      const top = 18;
      const chartH = h * 0.38;
      const span = 240;
      const pts = path.filter((p) => p.t > t - span);
      if (pts.length > 1) {
        const lo = Math.min(...pts.map((p) => Math.min(p.pool, p.market))) * 0.998;
        const hi = Math.max(...pts.map((p) => Math.max(p.pool, p.market))) * 1.002;
        const X = (tt: number) => ((tt - (t - span)) / span) * w;
        const Y = (v: number) => top + 8 + chartH - ((v - lo) / (hi - lo)) * chartH;
        // the gap
        ctx.beginPath();
        pts.forEach((p, i) => (i ? ctx.lineTo(X(p.t), Y(p.pool)) : ctx.moveTo(X(p.t), Y(p.pool))));
        for (let i = pts.length - 1; i >= 0; i--) ctx.lineTo(X(pts[i].t), Y(pts[i].market));
        ctx.closePath();
        ctx.fillStyle = "rgba(255,196,107,0.12)";
        ctx.fill();
        // market
        ctx.setLineDash([4, 5]);
        ctx.strokeStyle = "rgba(182,163,255,0.8)";
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        pts.forEach((p, i) => (i ? ctx.lineTo(X(p.t), Y(p.market)) : ctx.moveTo(X(p.t), Y(p.market))));
        ctx.stroke();
        ctx.setLineDash([]);
        // pool
        ctx.strokeStyle = "rgba(255,255,255,0.92)";
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        pts.forEach((p, i) => (i ? ctx.lineTo(X(p.t), Y(p.pool)) : ctx.moveTo(X(p.t), Y(p.pool))));
        ctx.stroke();
        const last = pts[pts.length - 1];
        ctx.fillStyle = "#fff";
        ctx.beginPath();
        ctx.arc(X(last.t), Y(last.pool), 3.5, 0, Math.PI * 2);
        ctx.fill();

        ctx.font = "500 11px JetBrains Mono, monospace";
        ctx.fillStyle = "rgba(255,255,255,0.8)";
        ctx.fillText("pool price", 4, top + 4);
        ctx.fillStyle = "rgba(182,163,255,0.9)";
        ctx.fillText("- - market", 90, top + 4);
        const g = (last.market / last.pool - 1) * 100;
        ctx.fillStyle = Math.abs(g) * 100 >= params.deadBps ? "rgba(255,196,107,0.95)" : "rgba(255,255,255,0.5)";
        ctx.textAlign = "right";
        ctx.fillText(`gap ${g > 0 ? "+" : ""}${g.toFixed(2)}%`, w - 4, top + 4);
        ctx.textAlign = "left";
      }

      // the gate
      const gr = ctx.createLinearGradient(gateX, h * 0.5, gateX, h * 0.94);
      gr.addColorStop(0, "rgba(139,108,255,0)");
      gr.addColorStop(0.5, "rgba(139,108,255,0.9)");
      gr.addColorStop(1, "rgba(139,108,255,0)");
      ctx.fillStyle = gr;
      ctx.fillRect(gateX - 1.5, h * 0.5, 3, h * 0.44);
      ctx.font = "600 10px Inter, sans-serif";
      ctx.fillStyle = "rgba(182,163,255,0.9)";
      ctx.textAlign = "center";
      ctx.fillText("CURIA", gateX, h * 0.53);
      ctx.fillStyle = "rgba(255,255,255,0.35)";
      ctx.fillText("SWAPS", w * 0.16, h * 0.53);
      ctx.fillText("FEE CHARGED", w * 0.82, h * 0.53);
      ctx.textAlign = "left";

      for (const c of chips) {
        const paid = c.x > gateX;
        const col = !paid ? [255, 255, 255] : c.fee > params.baseFee ? [255, 196, 107] : [182, 163, 255];
        const label = paid ? `${c.arb ? "ARB" : c.buy ? "BUY" : "SELL"} ${(c.fee / 1e4).toFixed(2)}%` : c.buy ? "BUY" : "SELL";
        ctx.font = "600 10.5px JetBrains Mono, monospace";
        const tw = ctx.measureText(label).width + 16;
        const fade = Math.min(1, (w - c.x) / 80);
        roundRect(c.x - tw / 2, c.y - 10, tw, 20, 10);
        ctx.fillStyle = rgba(col, paid ? 0.16 * fade : 0.06);
        ctx.fill();
        ctx.strokeStyle = rgba(col, (paid ? 0.75 : 0.25) * fade);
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

      ctx.font = "500 11px JetBrains Mono, monospace";
      ctx.fillStyle = "rgba(255,255,255,0.45)";
      ctx.fillText(w < 440 ? "arbitrage pays more" : "arbitrage pays more · everyone else pays the normal fee", 4, h - 8);
    };

    const step = (dt: number) => {
      t += dt;
      if (t >= nextMove) {
        moveMarket();
        nextMove = t + 14 + Math.random() * 16;
      }
      if (t >= nextSwap) {
        swap();
        nextSwap = t + 3 + Math.random() * 3;
      }
      if (!path.length || t - path[path.length - 1].t > 0.8) path.push({ t, pool, market });
      while (path.length && path[0].t < t - 300) path.shift();
    };

    let raf = 0;
    let lastNow = performance.now();
    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - lastNow) / 1000);
      lastNow = now;
      step(dt * SPEED);
      for (const c of chips) c.x += c.v * dt;
      while (chips.length && chips[0].x > w + 80) chips.shift();
      draw();
      raf = requestAnimationFrame(frame);
    };
    // Warm up, so the first frame already shows a few minutes of market and swaps in flight.
    while (t < 260) step(0.5);
    for (const c of chips) c.x = -60 + (c.v * (t - c.born)) / SPEED;
    while (chips.length && chips[0].x > w + 80) chips.shift();
    for (const c of chips) c.paid = c.x > w * 0.56;
    if (reduced) draw();
    else raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [params]);

  return <canvas ref={ref} className="fee-gate" aria-label="Illustration: swaps closing the gap to the market pay more" />;
}
