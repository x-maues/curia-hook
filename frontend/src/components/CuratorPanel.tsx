import { useEffect, useState } from "react";
import { useAccount } from "wagmi";
import { isAddress, type Address } from "viem";
import { curiaAbi } from "../lib/abis";
import { ADDR, KNOWN_POLICIES } from "../lib/config";
import { pips } from "../lib/math";
import type { usePool } from "../lib/hooks";
import { useTx } from "../lib/tx";

/** The curator's three levers. Anyone can open this; the hook decides who may use it. */
export default function CuratorPanel({ pool }: { pool: ReturnType<typeof usePool> }) {
  const { address } = useAccount();
  const tx = useTx();
  const [policy, setPolicy] = useState<string>(ADDR.gapPolicy);
  const [floor, setFloor] = useState("");
  // Start from the current floor: anything below the curator's range would revert.
  useEffect(() => {
    if (floor === "" && pool.floor !== undefined) setFloor((pool.floor / 10_000).toFixed(2));
  }, [pool.floor, floor]);
  const [raise, setRaise] = useState("");
  const [custom, setCustom] = useState(false);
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
        Changes wait out the notice period. Raising the minimum fee is instant.
      </p>

      <div className="field">
        <label>Fee rule</label>
        <div className="seg">
          {Object.entries(KNOWN_POLICIES).map(([addr, k]) => (
            <button key={addr} className={!custom && policy.toLowerCase() === addr ? "on" : ""} onClick={() => (setCustom(false), setPolicy(addr))}>
              {k.name}
            </button>
          ))}
          <button className={custom ? "on" : ""} onClick={() => (setCustom(true), setPolicy(""))}>
            Custom
          </button>
        </div>
        {custom && (
          <div className="input-row">
            <input placeholder="Fee rule contract address, 0x…" value={policy} onChange={(e) => setPolicy(e.target.value.trim())} style={{ fontSize: 13 }} />
          </div>
        )}
      </div>
      <div className="field">
        <label>
          Minimum fee ({pips(pool.minFee)}–{pips(pool.maxFee)})
        </label>
        <div className="input-row">
          <input inputMode="decimal" value={floor} onChange={(e) => setFloor(e.target.value)} />
          <span className="unit">%</span>
        </div>
      </div>
      <div className="row">
        <button className="btn primary" disabled={!isCurator || !isAddress(policy) || tx.busy} onClick={() => write("Propose", "propose", [pool.key, policy as Address, toPips(floor)])}>
          Schedule change
        </button>
        <button className="btn" disabled={!isCurator || !pool.proposal || tx.busy} onClick={() => write("Cancel", "cancel", [pool.key])}>
          Cancel scheduled
        </button>
      </div>

      <div className="field" style={{ marginTop: 20 }}>
        <label>
          Emergency: raise the minimum fee now (currently {pips(pool.floor)})
        </label>
        <div className="row">
          <div className="input-row" style={{ flex: 1 }}>
            <input inputMode="decimal" placeholder={pool.maxFee !== undefined ? (pool.maxFee / 10_000).toFixed(2) : ""} value={raise} onChange={(e) => setRaise(e.target.value)} />
            <span className="unit">%</span>
          </div>
          <button className="btn danger" disabled={!isCurator || !raise || tx.busy} onClick={() => write("Raise floor", "raiseFloor", [pool.key, toPips(raise)])}>
            Raise now
          </button>
        </div>
      </div>
      {tx.status && <div className="status good">{tx.status}</div>}
      {tx.error && <div className="status err">{tx.error}</div>}
    </section>
  );
}
