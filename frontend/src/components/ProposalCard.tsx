import { useMemo, useState } from "react";
import { useReadContract } from "wagmi";
import { isAddress, type Address } from "viem";
import { lensAbi, curiaAbi } from "../lib/abis";
import { ADDR, KNOWN_POLICIES, POOL_KEY, policyName } from "../lib/config";
import { addrUrl, fmtNum, fmtUsd, txUrl } from "../lib/format";
import { pips, priceFromSqrtX96, usdc, weth } from "../lib/math";
import { swapContexts, useNow, type Ev, type usePool } from "../lib/hooks";
import { useTx } from "../lib/tx";

const N = 40;

const countdown = (s: number) => {
  if (s <= 0) return "due";
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h ? `${h}h ` : ""}${m}m ${String(s % 60).padStart(2, "0")}s`;
};

/**
 * The pending change, and the backtest LPs get while it waits: the candidate policy's deployed bytecode replayed over
 * the pool's recent swaps through PolicyLens, the same call path and clamping the hook uses.
 */
export default function ProposalCard({ pool, events }: { pool: ReturnType<typeof usePool>; events: Ev[] }) {
  const now = useNow();
  const tx = useTx();
  const p = pool.proposal;
  const [pick, setPick] = useState<string>("");
  // With nothing queued, default to a shipped policy that is not the live one, so the comparison says something.
  const other = Object.keys(KNOWN_POLICIES).find((a) => a !== pool.policy?.toLowerCase()) ?? ADDR.momentumPolicy;
  const candidate = (p?.policy ?? (isAddress(pick) ? pick : undefined) ?? other) as Address;
  const candidateFloor = p?.floor ?? pool.floor;

  const ctxs = useMemo(() => swapContexts(events).slice(-N), [events]);
  const args = (policy: Address | undefined, floor: number | undefined) =>
    [
      policy,
      ctxs.map((c) => ({ tick: c.tick, sqrtPriceX96: c.sqrtPriceX96, liquidity: c.liquidity, zeroForOne: c.zeroForOne, amountSpecified: c.amountSpecified, timestamp: c.timestamp })),
      "0x0000000000000000000000000000000000000000000000000000000000000000",
      pool.fallbackFee,
      floor,
      pool.maxFee,
    ] as const;
  const ready = ctxs.length > 0 && pool.fallbackFee !== undefined && candidateFloor !== undefined;
  const proposed = useReadContract({ address: ADDR.lens, abi: lensAbi, functionName: "replay", args: args(candidate, candidateFloor), query: { enabled: ready } });
  // What each swap actually paid, from its Swap event: the record, not a model of it.
  const a = ctxs.length ? ctxs.map((c) => c.fee) : undefined;
  const b = (proposed.data as readonly [readonly number[], string] | undefined)?.[0];

  // Fee revenue in USDC: the fee rate times what the swapper paid in, valued at the pre-swap price.
  const notional = ctxs.map((c) => (c.zeroForOne ? weth(-c.amount0) * priceFromSqrtX96(c.sqrtPriceX96) : usdc(-c.amount1)));
  const revenue = (fees: readonly number[] | undefined) => (fees ? fees.reduce((s, f, i) => s + (f / 1e6) * notional[i], 0) : undefined);
  const avg = (fees: readonly number[] | undefined) => (fees && fees.length ? fees.reduce((s, f) => s + f, 0) / fees.length : undefined);

  const due = p ? now >= p.eta : false;
  const execute = () =>
    tx.run([{ label: "Execute the proposal", send: () => tx.writeContractAsync({ address: ADDR.hook, abi: curiaAbi, functionName: "activate", args: [POOL_KEY] }) }]).then(() => pool.refetch());

  return (
    <section className="card">
      <div className="spread">
        <h2>{p ? "Scheduled policy change" : "Compare policies"}</h2>
        {p && <span className={`pill ${due ? "ok" : "warn"}`}>{due ? "Ready to execute" : `Executes in ${countdown(p.eta - now)}`}</span>}
      </div>
      {p ? (
        <p className="sub">
          <strong>{policyName(p.policy)}</strong> with a {pips(p.floor)} fee floor, proposed by the curator. It takes effect after the notice period,
          when anyone executes it. Below: what it would have charged on this pool's recent swaps.
        </p>
      ) : (
        <p className="sub">No change is scheduled. See what another policy would have charged on this pool's recent swaps.</p>
      )}

      {!p && (
        <div className="seg" style={{ marginBottom: 14 }}>
          {Object.entries(KNOWN_POLICIES).map(([addr, k]) => (
            <button key={addr} className={candidate.toLowerCase() === addr ? "on" : ""} onClick={() => setPick(addr)}>
              {k.name}
            </button>
          ))}
          <div className="input-row" style={{ flex: 1, minWidth: 200 }}>
            <input placeholder="Policy address 0x…" value={isAddress(pick) && KNOWN_POLICIES[pick.toLowerCase()] ? "" : pick} onChange={(e) => setPick(e.target.value.trim())} style={{ fontSize: 13 }} />
          </div>
        </div>
      )}

      <div className="compare">
        <div className="stat">
          <span className="label">Charged · {policyName(pool.policy)}</span>
          <span className="value">{a ? pips(avg(a)) : "—"}</span>
          <span className="hint">average · {fmtUsd(revenue(a), 2)} to LPs</span>
        </div>
        <div className="stat">
          <span className="label">Would charge · {policyName(candidate)}</span>
          <span className="value" style={{ color: "var(--violet-2)" }}>
            {b ? pips(avg(b)) : proposed.isError ? "Fails" : "—"}
          </span>
          <span className="hint">{proposed.isError ? `swaps would pay the ${pips(pool.fallbackFee)} fallback` : `average · ${fmtUsd(revenue(b), 2)} to LPs`}</span>
        </div>
      </div>

      {a && b && (
        <div className="table-wrap" style={{ maxHeight: 250, overflowY: "auto" }}>
          <table className="table">
            <thead>
              <tr>
                <th>Swap</th>
                <th>Size</th>
                <th>Charged</th>
                <th>Would charge</th>
              </tr>
            </thead>
            <tbody>
              {ctxs
                .map((c, i) => ({ c, i }))
                .reverse()
                .slice(0, 12)
                .map(({ c, i }) => (
                  <tr key={c.tx + i}>
                    <td>
                      <a href={txUrl(c.tx)} target="_blank" rel="noreferrer">
                        {c.zeroForOne ? "Sell WETH" : "Buy WETH"}
                      </a>
                    </td>
                    <td className="num">{fmtUsd(notional[i])}</td>
                    <td className="num">{pips(a[i])}</td>
                    <td className="num" style={{ color: b[i] > a[i] ? "var(--amber)" : b[i] < a[i] ? "var(--mint)" : undefined }}>
                      {pips(b[i])}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="hint">
        {ctxs.length ? `Last ${fmtNum(ctxs.length, 0)} swaps, replayed` : "No swaps yet to replay"} through{" "}
        <a href={addrUrl(ADDR.lens)} target="_blank" rel="noreferrer">
          PolicyLens
        </a>
        : the candidate's deployed contract, called exactly as the hook calls it, starting from a fresh state. It shows fees on the same flow, not how
        traders would have reacted to them.
      </p>

      {p && (
        <>
          <button className="btn primary wide" disabled={!due || tx.busy} onClick={execute}>
            {due ? "Execute change" : `Available in ${countdown(p.eta - now)}`}
          </button>
          {tx.status && <div className="status good">{tx.status}</div>}
          {tx.error && <div className="status err">{tx.error}</div>}
        </>
      )}
    </section>
  );
}
