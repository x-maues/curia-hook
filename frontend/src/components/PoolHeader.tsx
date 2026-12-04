import { useReadContracts } from "wagmi";
import { erc20MetaAbi } from "../lib/abis";
import { ADDR, policyName } from "../lib/config";
import { addrUrl, fmtUsd } from "../lib/format";
import { pips } from "../lib/math";
import type { usePool } from "../lib/hooks";

const dur = (s: number | undefined) => (s === undefined ? "—" : s >= 86400 ? `${s / 86400} d` : s >= 3600 ? `${s / 3600} h` : `${s / 60} min`);

/** The pool at a glance: what it is, and the four numbers a visitor needs. */
export default function PoolHeader({ pool }: { pool: ReturnType<typeof usePool> }) {
  const same = pool.buyFee !== undefined && pool.buyFee === pool.sellFee;
  const custom = pool.ref.custom;
  const { data: syms } = useReadContracts({
    contracts: [
      { address: pool.key.currency0, abi: erc20MetaAbi, functionName: "symbol" },
      { address: pool.key.currency1, abi: erc20MetaAbi, functionName: "symbol" },
    ],
    query: { enabled: custom },
  });
  const sym = (i: number, a: string) => (syms?.[i]?.result as string | undefined) ?? `${a.slice(0, 6)}…${a.slice(-4)}`;
  const pair = custom ? `${sym(0, pool.key.currency0)} / ${sym(1, pool.key.currency1)}` : "WETH / USDC";
  return (
    <section className="card pool-head">
      <div className="spread" style={{ alignItems: "flex-end", flexWrap: "wrap", gap: 12 }}>
        <div>
          <h1 className="pair">{pair}</h1>
          <p className="orient">
            {pool.ref.demo
              ? "A live demo pool. A curator sets its fee, inside limits nobody can change."
              : custom
                ? "A custom pool in basic mode: a curator sets its fee inside fixed limits. No ladder, since there's no price feed for this pair."
                : "A Curia pool. A curator sets its fee, inside limits nobody can change."}
          </p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <span className="badge warn">Testnet</span>
          <span className="badge warn">Unaudited</span>
          <a className="badge" href={addrUrl(ADDR.hook)} target="_blank" rel="noreferrer">
            View contract ↗
          </a>
        </div>
      </div>

      <div className="stats head-stats">
        {!custom && (
          <div className="stat">
            <span className="label">Price</span>
            <span className="value">{fmtUsd(pool.price)}</span>
          </div>
        )}
        <div className="stat">
          <span className="label">Fee right now</span>
          <span className="value">{same ? pips(pool.buyFee) : `${pips(pool.buyFee)} buy · ${pips(pool.sellFee)} sell`}</span>
        </div>
        <div className="stat">
          <span className="label">Fee rule</span>
          <span className="value">{policyName(pool.policy)}</span>
        </div>
        <div className="stat">
          <span className="label">Curator can charge</span>
          <span className="value">
            {pips(pool.minFee)}–{pips(pool.maxFee)}
          </span>
        </div>
        <div className="stat">
          <span className="label">Changes announced</span>
          <span className="value">{dur(pool.delay)} ahead</span>
        </div>
      </div>
    </section>
  );
}
