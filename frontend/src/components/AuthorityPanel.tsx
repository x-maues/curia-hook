import { curiaAbi } from "../lib/abis";
import { ADDR } from "../lib/config";
import { fmtUsd, txUrl } from "../lib/format";
import { pips, usdc } from "../lib/math";
import { useNow, type Ev, type Tier, type usePool } from "../lib/hooks";
import { useTx } from "../lib/tx";
import { useAccount } from "wagmi";

export const STEPS = ["Probation", "Established", "Creator's limits"];
const OUTCOME = ["Didn't count", "Good", "Loss"];

export const duration = (s: number | undefined) => {
  if (s === undefined) return "—";
  if (s < 3600) return `${Math.round(s / 60)} min`;
  if (s < 86400) return `${+(s / 3600).toFixed(1)} h`;
  return `${+(s / 86400).toFixed(1)} d`;
};

export const clock = (s: number) => {
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
};

/**
 * The curator's standing, read straight from the hook: which step they're on, how this scoring period is going, and the
 * last few results. Every number is on-chain state or an event; only the countdown is computed here.
 */
export default function AuthorityPanel({ pool, events }: { pool: ReturnType<typeof usePool>; events: Ev[] }) {
  const now = useNow();
  const tx = useTx();
  const { address } = useAccount();
  const m = pool.mandate;
  const s = pool.standing;
  if (!m || !s || !pool.rails) {
    return pool.standing && !pool.mandate ? null : (
      <section className="card">
        <h2>Curator</h2>
        <div className="empty">Loading…</div>
      </section>
    );
  }

  const tiers: Tier[] = [m.probation, m.established, pool.rails];
  const elapsed = Math.max(0, now - s.epochStart);
  const due = elapsed >= m.epoch;
  const progress = Math.min(1, elapsed / m.epoch);
  const vol = usdc(s.volume);
  const mk = usdc(s.markout);
  const minVol = usdc(m.minVolume);
  const thin = vol < minVol || vol === 0;
  const good = !s.unscored && !thin && mk * 1e6 >= m.targetPpm * vol;
  const up = s.streak + 1 >= m.promoteAfter && s.tier < 2;

  // One plain sentence: what's happening, and what scoring will do.
  let tone = "neutral";
  let say = "";
  if (s.unscored) say = "Price feed was unavailable, so this period won't count.";
  else if (thin && s.tier === 0) say = `Not enough trading yet to count (needs ${fmtUsd(minVol, 0)}).`;
  else if (thin) {
    tone = "bad";
    say = due ? "Too little trading. Scoring it drops the curator a step." : `Needs ${fmtUsd(minVol, 0)} of trading, or it counts as a loss.`;
  } else if (good) {
    tone = "ok";
    say = due ? (up ? "LPs made money. Scoring it moves the curator up." : "LPs made money. Scoring it counts as a good period.") : "LPs are making money so far.";
  } else {
    tone = "bad";
    const opens = m.seatAfter > 0 && s.strikes + 1 >= m.seatAfter;
    say = due
      ? s.tier > 0
        ? "LPs lost money. Scoring it drops the curator a step."
        : opens
          ? "LPs lost money. Scoring it opens the curator's seat to anyone."
          : "LPs lost money. Scoring it gives the curator a strike."
      : "LPs are losing money so far.";
  }

  const recent = events.filter((e) => e.name === "EpochScored").slice(-6).reverse();
  const claim = () =>
    tx
      .run([{ label: "Take over as curator", send: () => tx.writeContractAsync({ address: ADDR.hook, abi: curiaAbi, functionName: "claimSeat", args: [pool.key] }) }])
      .then(() => pool.refetch());
  const settle = () =>
    tx
      .run([{ label: "Score this period", send: () => tx.writeContractAsync({ address: ADDR.hook, abi: curiaAbi, functionName: "settle", args: [pool.key] }) }])
      .then(() => pool.refetch());

  return (
    <section className="card authority">
      <div className="spread">
        <h2>Curator</h2>
        <span className={`pill ${s.tier === 2 ? "ok" : s.tier === 1 ? "warn" : "neutral"}`}>
          <span className="dot" />
          {STEPS[s.tier]}
        </span>
      </div>
      <p className="sub">Earns more room when LPs make money. Loses it when they don't.</p>

      <div className="ladder">
        {[2, 1, 0].map((i) => {
          const t = tiers[i];
          const state = i === s.tier ? "here" : i > s.tier ? "locked" : "below";
          return (
            <div key={i} className={`rung ${state}`}>
              <div className="rung-name">
                <span className="rung-n">{i + 1}</span>
                {STEPS[i]}
              </div>
              <div className="rung-range">
                <span className="rung-bar">
                  <span style={{ left: `${(t.minFee / pool.rails!.maxFee) * 100}%`, width: `${((t.maxFee - t.minFee) / pool.rails!.maxFee) * 100}%` }} />
                </span>
                <span className="num">
                  {pips(t.minFee)}–{pips(t.maxFee)}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      <div className={`period ${tone}`}>
        <div className="spread">
          <span className="period-title">This period</span>
          <span className="hint num">{due ? "ended" : `ends in ${clock(m.epoch - elapsed)}`}</span>
        </div>
        <div className="epoch-track">
          <span className={`epoch-fill ${tone}`} style={{ width: `${progress * 100}%` }} />
        </div>
        <div className="period-body">
          <div>
            <div className="period-big" style={{ color: mk < 0 ? "var(--rose)" : mk > 0 ? "var(--mint)" : undefined }}>
              LPs {mk >= 0 ? "+" : "−"}
              {fmtUsd(Math.abs(mk), 2)}
            </div>
            <div className="period-say">{say}</div>
          </div>
          {due && (
            <button className="btn primary" disabled={tx.busy} onClick={settle}>
              Score this period
            </button>
          )}
        </div>
      </div>

      {pool.seatOpen ? (
        <div className="seat-open">
          <div>
            <strong>The seat is open.</strong>
            <span>This curator lost money for LPs {s.strikes} times on Probation. Anyone can take over, starting on Probation.</span>
          </div>
          {address && pool.curator && address.toLowerCase() === pool.curator.toLowerCase() ? (
            <span className="hint">You're the current curator. Switch to another wallet to take over.</span>
          ) : (
            <button className="btn primary" disabled={tx.busy} onClick={claim}>
              Take over as curator
            </button>
          )}
        </div>
      ) : (
        m.seatAfter > 0 &&
        s.tier === 0 && (
          <div className="strikes">
            <span className="hint">Strikes</span>
            <span className="strike-dots">
              {Array.from({ length: m.seatAfter }, (_, i) => (
                <i key={i} className={i < s.strikes ? "on" : ""} />
              ))}
            </span>
            <span className="hint">
              {s.strikes} of {m.seatAfter}: at {m.seatAfter}, anyone can take over the seat
            </span>
          </div>
        )
      )}

      {recent.length > 0 && (
        <div className="recent">
          <span className="hint">Latest first</span>
          <div className="recent-dots">
            {recent.map((e) => {
              const o = Number(e.args.outcome);
              const time = new Date(e.ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
              return (
                <a
                  key={`${e.tx}:${e.logIndex}`}
                  href={txUrl(e.tx)}
                  target="_blank"
                  rel="noreferrer"
                  className={`recent-dot ${o === 1 ? "ok" : o === 2 ? "bad" : "neutral"}`}
                  title={`${time} · ${OUTCOME[o]} · LPs ${fmtUsd(usdc(e.args.markout as bigint), 2)} · then ${STEPS[Number(e.args.tier)]}`}
                >
                  {OUTCOME[o]}
                </a>
              );
            })}
          </div>
        </div>
      )}
      {tx.status && <div className="status good">{tx.status}</div>}
      {tx.error && <div className="status err">{tx.error}</div>}
    </section>
  );
}
