import { policyName } from "../lib/config";
import { fmtUsd, txUrl } from "../lib/format";
import { pips, usdc, weth } from "../lib/math";
import type { Ev } from "../lib/hooks";

function describe(e: Ev): { kind: string; cls: string; text: string } | undefined {
  const a = e.args;
  switch (e.name) {
    case "Swap": {
      const a0 = a.amount0 as bigint;
      const a1 = a.amount1 as bigint;
      const sell = a0 < 0n;
      const size = sell ? `${weth(-a0).toFixed(4)} WETH` : fmtUsd(usdc(-a1));
      return { kind: "swap", cls: "k-vault", text: `${sell ? `Sold ${size}` : `Bought WETH for ${size}`} · fee ${pips(Number(a.fee))}` };
    }
    case "PoolCreated":
      return { kind: "created", cls: "k-follow", text: `Pool created with ${policyName(a.policy as string)}` };
    case "PolicyProposed":
      return { kind: "scheduled", cls: "k-queue", text: `${policyName(a.policy as string)} scheduled, floor ${pips(Number(a.floor))}` };
    case "PolicyActivated":
      return { kind: "activated", cls: "k-exit", text: `${policyName(a.policy as string)} now active` };
    case "ProposalCancelled":
      return { kind: "cancelled", cls: "k-drop", text: "Scheduled change cancelled" };
    case "FloorRaised":
      return { kind: "floor", cls: "k-drop", text: `Floor raised to ${pips(Number(a.floor))}` };
    case "CuratorProposed":
      return { kind: "handoff", cls: "k-queue", text: "New curator proposed" };
    case "CuratorChanged":
      return { kind: "handoff", cls: "k-exit", text: "Curator changed" };
    case "PolicyFailed":
      return { kind: "fallback", cls: "k-drop", text: "Policy call failed; swap charged the fallback fee" };
    case "Marked":
      return undefined; // bookkeeping: shown in the standing card, not the feed
    case "EpochScored": {
      const o = Number(a.outcome);
      return {
        kind: "scored",
        cls: o === 1 ? "k-exit" : o === 2 ? "k-drop" : "k-queue",
        text: `Period scored: ${["did not count", "good", "loss"][o]} · LPs ${fmtUsd(usdc(a.markout as bigint), 4)} on ${fmtUsd(usdc(a.volume as bigint), 2)} of trading`,
      };
    }
    case "SeatOpened":
      return { kind: "seat", cls: "k-drop", text: "The curator's seat is open: anyone can take over" };
    case "SeatClaimed":
      return { kind: "seat", cls: "k-exit", text: `New curator ${String(a.to).slice(0, 6)}…${String(a.to).slice(-4)} took the seat` };
    case "TierChanged":
      return {
        kind: "step",
        cls: "k-exit",
        text: `Curator now ${["on probation", "established", "on the creator's limits"][Number(a.tier)]}: ${pips(Number(a.minFee))}–${pips(Number(a.maxFee))}`,
      };
    default:
      return undefined;
  }
}

export default function ActivityFeed({ events, live, limit = 12 }: { events: Ev[]; live: boolean; limit?: number }) {
  const items = events
    .map((e) => ({ e, d: describe(e) }))
    .filter((x) => x.d)
    .reverse()
    .slice(0, limit);
  return (
    <section className="card">
      <div className="spread">
        <h2>Latest activity</h2>
        <span className={`pill ${live ? "ok" : "neutral"}`}>{live ? "Live" : "Syncing"}</span>
      </div>
      {items.length === 0 ? (
        <div className="empty">Nothing yet.</div>
      ) : (
        <ul className="feed">
          {items.map(({ e, d }) => (
            <li key={`${e.tx}:${e.logIndex}`}>
              <span className={`kind ${d!.cls}`}>{d!.kind}</span>
              <span>{d!.text}</span>
              <a className="hint" href={txUrl(e.tx)} target="_blank" rel="noreferrer">
                {e.ts ? new Date(e.ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "tx"}
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
