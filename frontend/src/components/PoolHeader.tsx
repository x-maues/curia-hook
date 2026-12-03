import { ADDR, KNOWN_POLICIES, policyName } from "../lib/config";
import { addrUrl, fmtUsd, short } from "../lib/format";
import { pips } from "../lib/math";
import type { usePool } from "../lib/hooks";

const dur = (s: number | undefined) => (s === undefined ? "—" : s >= 86400 ? `${s / 86400} d` : s >= 3600 ? `${s / 3600} h` : `${s / 60} min`);

export default function PoolHeader({ pool }: { pool: ReturnType<typeof usePool> }) {
  const known = pool.policy ? KNOWN_POLICIES[pool.policy.toLowerCase()] : undefined;
  const frozen = pool.curator === "0x0000000000000000000000000000000000000000";
  return (
    <section className="card pool-head">
      <div className="spread" style={{ alignItems: "flex-start", flexWrap: "wrap" }}>
        <div>
          <div className="row" style={{ gap: 8, marginBottom: 10 }}>
            <span className="badge">Unichain Sepolia</span>
            <span className="badge warn">Testnet</span>
            <span className="badge">Uniswap v4 · dynamic fee</span>
          </div>
          <h1 className="pair">WETH / USDC</h1>
          <p className="sub" style={{ margin: "6px 0 0" }}>
            {fmtUsd(pool.price)} per WETH ·{" "}
            <a href={addrUrl(ADDR.hook)} target="_blank" rel="noreferrer">
              Curia hook {short(ADDR.hook)}
            </a>
          </p>
        </div>
        <div className="policy-chip">
          <span className="label">Active policy</span>
          <a href={pool.policy ? addrUrl(pool.policy) : undefined} target="_blank" rel="noreferrer" className="name">
            {policyName(pool.policy)}
          </a>
          <span className="hint">{known?.blurb ?? "A third-party policy contract. Its fee is held to the pool's limits."}</span>
        </div>
      </div>

      <div className="stats" style={{ marginTop: 22 }}>
        <div className="stat">
          <span className="label">Fee now · buy</span>
          <span className="value">{pips(pool.buyFee)}</span>
        </div>
        <div className="stat">
          <span className="label">Fee now · sell</span>
          <span className="value">{pips(pool.sellFee)}</span>
        </div>
        <div className="stat">
          <span className="label">Fee floor</span>
          <span className="value">{pips(pool.floor)}</span>
        </div>
        <div className="stat">
          <span className="label">Fee limits</span>
          <span className="value">
            {pips(pool.minFee)} – {pips(pool.maxFee)}
          </span>
        </div>
        <div className="stat">
          <span className="label">Change notice</span>
          <span className="value">{dur(pool.delay)}</span>
        </div>
        <div className="stat">
          <span className="label">Curator</span>
          <span className="value small">
            {frozen ? (
              "None (frozen)"
            ) : pool.curator ? (
              <a href={addrUrl(pool.curator)} target="_blank" rel="noreferrer">
                {short(pool.curator)}
              </a>
            ) : (
              "—"
            )}
          </span>
        </div>
      </div>
      <p className="hint" style={{ margin: "18px 0 0" }}>
        Fee limits and notice period are fixed at pool creation. If the policy fails, the swap is charged the fallback fee of {pips(pool.fallbackFee)}{" "}
        and completes normally.
      </p>
    </section>
  );
}
