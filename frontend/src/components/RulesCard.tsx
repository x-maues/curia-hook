import { policyName } from "../lib/config";
import { addrUrl, short } from "../lib/format";
import { pips } from "../lib/math";
import type { usePool } from "../lib/hooks";
import { duration } from "./AuthorityPanel";

/** How this pool works, in five short lines. Every value is read from the chain. */
export default function RulesCard({ pool }: { pool: ReturnType<typeof usePool> }) {
  const m = pool.mandate;
  const frozen = pool.curator === "0x0000000000000000000000000000000000000000";
  return (
    <section className="card pool-rules">
      <h2>How this pool works</h2>
      <ul className="rule-lines">
        <li>
          <span className="ri">◆</span>
          <span>
            {frozen ? (
              "Nobody sets the fee: pricing is frozen."
            ) : (
              <>
                The curator{" "}
                {pool.curator && (
                  <a href={addrUrl(pool.curator)} target="_blank" rel="noreferrer">
                    {short(pool.curator)}
                  </a>
                )}{" "}
                chose the <strong>{policyName(pool.policy)}</strong> fee rule.
              </>
            )}
          </span>
        </li>
        <li>
          <span className="ri">◆</span>
          <span>
            Fees can never go outside{" "}
            <strong>
              {pips(pool.rails?.minFee)}–{pips(pool.rails?.maxFee)}
            </strong>
            . Nobody can change that.
          </span>
        </li>
        <li>
          <span className="ri">◆</span>
          <span>Changes are announced {duration(pool.delay)} before they happen.</span>
        </li>
        {m && (
          <li>
            <span className="ri">◆</span>
            <span>
              Every {duration(m.epoch)}, the pool checks if LPs made money. {m.promoteAfter} good periods: the curator moves up. A loss: down.
            </span>
          </li>
        )}
        {m && m.seatAfter > 0 && (
          <li>
            <span className="ri">◆</span>
            <span>
              After {m.seatAfter} losses on Probation, the seat opens and <strong>anyone can take over</strong> as curator.
            </span>
          </li>
        )}
        <li>
          <span className="ri">◆</span>
          <span>Nobody can touch LP funds or stop a withdrawal.</span>
        </li>
      </ul>
    </section>
  );
}
