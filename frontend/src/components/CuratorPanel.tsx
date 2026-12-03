import { useState } from "react";
import { useAccount } from "wagmi";
import { isAddress, type Address } from "viem";
import { curiaAbi } from "../lib/abis";
import { ADDR, KNOWN_POLICIES, POOL_KEY } from "../lib/config";
import { pips } from "../lib/math";
import type { usePool } from "../lib/hooks";
import { useTx } from "../lib/tx";

/** The curator's three levers. Anyone can open this; the hook decides who may use it. */
export default function CuratorPanel({ pool }: { pool: ReturnType<typeof usePool> }) {
  const { address } = useAccount();
  const tx = useTx();
  const [policy, setPolicy] = useState<string>(ADDR.momentumPolicy);
  const [floor, setFloor] = useState("0.01");
  const [raise, setRaise] = useState("");
  const isCurator = !!address && !!pool.curator && address.toLowerCase() === pool.curator.toLowerCase();

  const toPips = (pct: string) => Math.round(Number(pct) * 10_000);
  const write = (label: string, functionName: string, args: readonly unknown[]) =>
    tx.run([{ label, send: () => tx.writeContractAsync({ address: ADDR.hook, abi: curiaAbi, functionName, args }) }]).then(() => pool.refetch());

  return (
    <section className="card">
      <div className="spread">
        <h2>Curator controls</h2>
        <span className={`pill ${isCurator ? "ok" : "neutral"}`}>{isCurator ? "Connected as curator" : address ? "Read only" : "Not connected"}</span>
      </div>
      <p className="sub">
        Policy and floor changes take effect after the notice period. Raising the floor takes effect immediately and cancels any scheduled change.
      </p>

      <div className="field">
        <label>Policy</label>
        <div className="seg">
          {Object.entries(KNOWN_POLICIES).map(([addr, k]) => (
            <button key={addr} className={policy.toLowerCase() === addr ? "on" : ""} onClick={() => setPolicy(addr)}>
              {k.name}
            </button>
          ))}
        </div>
        <div className="input-row">
          <input value={policy} onChange={(e) => setPolicy(e.target.value.trim())} style={{ fontSize: 13 }} />
        </div>
      </div>
      <div className="field">
        <label>
          Fee floor ({pips(pool.minFee)}–{pips(pool.maxFee)})
        </label>
        <div className="input-row">
          <input inputMode="decimal" value={floor} onChange={(e) => setFloor(e.target.value)} />
          <span className="unit">%</span>
        </div>
      </div>
      <div className="row">
        <button className="btn primary" disabled={!isCurator || !isAddress(policy) || tx.busy} onClick={() => write("Propose", "propose", [POOL_KEY, policy as Address, toPips(floor)])}>
          Schedule change
        </button>
        <button className="btn" disabled={!isCurator || !pool.proposal || tx.busy} onClick={() => write("Cancel", "cancel", [POOL_KEY])}>
          Cancel scheduled
        </button>
      </div>

      <div className="field" style={{ marginTop: 20 }}>
        <label>Raise fee floor now · currently {pips(pool.floor)}</label>
        <div className="row">
          <div className="input-row" style={{ flex: 1 }}>
            <input inputMode="decimal" placeholder="0.50" value={raise} onChange={(e) => setRaise(e.target.value)} />
            <span className="unit">%</span>
          </div>
          <button className="btn danger" disabled={!isCurator || !raise || tx.busy} onClick={() => write("Raise floor", "raiseFloor", [POOL_KEY, toPips(raise)])}>
            Raise floor
          </button>
        </div>
      </div>
      {tx.status && <div className="status good">{tx.status}</div>}
      {tx.error && <div className="status err">{tx.error}</div>}
    </section>
  );
}
