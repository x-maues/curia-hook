import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAccount, usePublicClient, useReadContract, useReadContracts } from "wagmi";
import { getAddress, isAddress, type Address } from "viem";
import { curiaCreateAbi, erc20MetaAbi, feedAbi, stateViewAbi } from "../lib/abis";
import { ADDR, KNOWN_POLICIES } from "../lib/config";
import { fmtUsd } from "../lib/format";
import { DEMO_POOL, poolPath, refFor, rememberPool } from "../lib/pool";
import { useTx } from "../lib/tx";

type Preset = {
  key: string;
  name: string;
  blurb: string;
  window: number; // seconds per scoring window
  epoch: number; // seconds per scoring period
  notice: [number, number, number]; // probation, established, creator's limits
};

const PRESETS: Preset[] = [
  { key: "demo", name: "Quick demo", blurb: "Fast: scored every 5 minutes, changes announced 5 to 15 minutes ahead.", window: 60, epoch: 300, notice: [900, 600, 300] },
  { key: "standard", name: "Standard", blurb: "Scored every hour. Changes announced 1 to 6 hours ahead.", window: 300, epoch: 3600, notice: [21600, 10800, 3600] },
  { key: "cautious", name: "Cautious", blurb: "Scored every 4 hours. Changes announced 12 hours to 2 days ahead.", window: 600, epoch: 14400, notice: [172800, 86400, 43200] },
];

const LIMITS = { min: 100, max: 10_000, fallback: 3000 }; // 0.01%..1%, 0.30% if a rule breaks
const STEPS = [
  { name: "Probation", min: 2000, max: 4000 },
  { name: "Established", min: 1000, max: 7000 },
];
const pct = (pips: number) => `${(pips / 10_000).toFixed(2)}%`;
const human = (s: number) => (s >= 86400 ? `${s / 86400} day${s === 86400 ? "" : "s"}` : s >= 3600 ? `${s / 3600} hour${s === 3600 ? "" : "s"}` : `${s / 60} min`);
const SPACINGS = [60, 10, 200, 1, ...Array.from({ length: 58 }, (_, i) => i + 2)];

export default function Create() {
  const { address } = useAccount();
  const client = usePublicClient();
  const tx = useTx();
  const navigate = useNavigate();
  const [mode, setMode] = useState<"weth" | "any">("weth");
  const [tokenA, setTokenA] = useState("");
  const [tokenB, setTokenB] = useState("");
  const [startPrice, setStartPrice] = useState("1");
  const [preset, setPreset] = useState<Preset>(PRESETS[0]);
  const [rule, setRule] = useState<string>(ADDR.gapPolicy.toLowerCase());
  const [seatAfter, setSeatAfter] = useState(2);
  const [self, setSelf] = useState(true);
  const [other, setOther] = useState("");
  const curator = (self ? address : other) as Address | undefined;
  const basic = mode === "any";
  const chosenRule = basic && rule === ADDR.gapPolicy.toLowerCase() ? ADDR.staticPolicy.toLowerCase() : rule;

  const { data: round } = useReadContract({ address: ADDR.feed, abi: feedAbi, functionName: "latestRoundData" });
  const ethPrice = round ? Number(round[1]) / 1e8 : undefined;

  const pairOk = isAddress(tokenA) && isAddress(tokenB) && tokenA.toLowerCase() !== tokenB.toLowerCase();
  const { data: meta } = useReadContracts({
    contracts: pairOk
      ? [
          { address: tokenA as Address, abi: erc20MetaAbi, functionName: "symbol" },
          { address: tokenA as Address, abi: erc20MetaAbi, functionName: "decimals" },
          { address: tokenB as Address, abi: erc20MetaAbi, functionName: "symbol" },
          { address: tokenB as Address, abi: erc20MetaAbi, functionName: "decimals" },
        ]
      : [],
    query: { enabled: pairOk },
  });
  const symA = (meta?.[0]?.result as string | undefined) ?? "token A";
  const decA = meta?.[1]?.result as number | undefined;
  const symB = (meta?.[2]?.result as string | undefined) ?? "token B";
  const decB = meta?.[3]?.result as number | undefined;
  const tokensReadable = decA !== undefined && decB !== undefined;
  const priceNum = Number(startPrice);

  const ready = basic ? pairOk && tokensReadable && priceNum > 0 : !!ethPrice;
  const ok = !!address && ready && !!curator && isAddress(curator);

  const create = async () => {
    if (!client || !curator) return;
    const a = basic ? getAddress(tokenA) : undefined;
    const b = basic ? getAddress(tokenB) : undefined;
    // Find a free slot: the same pair on the same hook is a new pool for each tick spacing.
    const cands = SPACINGS.filter((s) => basic || s !== DEMO_POOL.spacing);
    const slots = await client.multicall({
      contracts: cands.map((s) => ({ address: ADDR.stateView, abi: stateViewAbi, functionName: "getSlot0", args: [refFor(s, a, b).id] }) as const),
    });
    const free = cands.find((_, i) => (slots[i].result as readonly [bigint] | undefined)?.[0] === 0n);
    if (free === undefined) return;
    const ref = refFor(free, a, b);

    // Starting price as raw currency1 per raw currency0, in Q96.
    let raw: number;
    if (basic) {
      const aIs0 = getAddress(tokenA) === ref.key.currency0;
      const human1per0 = aIs0 ? priceNum : 1 / priceNum;
      const dec0 = aIs0 ? decA! : decB!;
      const dec1 = aIs0 ? decB! : decA!;
      raw = human1per0 * 10 ** (dec1 - dec0);
    } else {
      raw = ethPrice! * 1e-12;
    }
    const sqrtPriceX96 = BigInt(Math.floor(Math.sqrt(raw) * 2 ** 96));
    const [pn, en, rn] = preset.notice;

    const receipt = await tx.run([
      {
        label: "Create pool",
        send: () =>
          basic
            ? tx.writeContractAsync({
                address: ADDR.hook,
                abi: curiaCreateAbi,
                functionName: "createPool",
                args: [ref.key, sqrtPriceX96, { minFee: LIMITS.min, maxFee: LIMITS.max, fallbackFee: LIMITS.fallback, delay: pn, window: preset.window }, curator, chosenRule as Address],
              })
            : tx.writeContractAsync({
                address: ADDR.hook,
                abi: curiaCreateAbi,
                functionName: "createPoolWithMandate",
                args: [
                  ref.key,
                  sqrtPriceX96,
                  { minFee: LIMITS.min, maxFee: LIMITS.max, fallbackFee: LIMITS.fallback, delay: rn, window: preset.window },
                  {
                    feed: ADDR.feed,
                    shift: -20,
                    maxAge: 43200,
                    epoch: preset.epoch,
                    promoteAfter: 2,
                    targetPpm: 0,
                    minVolume: 20_000_000n,
                    probation: { minFee: STEPS[0].min, maxFee: STEPS[0].max, delay: pn },
                    established: { minFee: STEPS[1].min, maxFee: STEPS[1].max, delay: en },
                    seatAfter,
                  },
                  curator,
                  chosenRule as Address,
                ],
              }),
      },
    ]);
    if (receipt?.status === "success") {
      if (basic) rememberPool(ref);
      navigate(`${poolPath(ref, basic ? "overview" : "trade")}?new=1`);
    }
  };

  const label = !address ? "Connect wallet" : basic && !pairOk ? "Enter two token addresses" : basic && !tokensReadable ? "Reading tokens…" : !curator || !isAddress(curator) ? "Enter a curator" : "Create pool";

  return (
    <main className="page create">
      <section className="page-head">
        <span className="eyebrow">New pool</span>
        <h1>
          Launch a <em>curated pool.</em>
        </h1>
        <p>Pick the tokens, how strict it is, a starting fee rule and a curator. One transaction.</p>
      </section>

      <div className="create-grid">
        <div className="grid">
          <section className="card">
            <span className="step-n">1</span>
            <h2>Pair</h2>
            <div className="choice-grid">
              <button className={`choice ${mode === "weth" ? "on" : ""}`} onClick={() => setMode("weth")}>
                <strong>WETH / USDC</strong>
                <span>Full Curia: the curator earns or loses room, judged at Chainlink's price{ethPrice ? ` (${fmtUsd(ethPrice)})` : ""}.</span>
              </button>
              <button className={`choice ${mode === "any" ? "on" : ""}`} onClick={() => setMode("any")}>
                <strong>Any two tokens</strong>
                <span>Basic mode: fixed limits and notice, but no ladder, since there's no price feed to judge by.</span>
              </button>
            </div>
            {basic && (
              <div className="pair-fields">
                <div className="input-row">
                  <input placeholder="First token address, 0x…" value={tokenA} onChange={(e) => setTokenA(e.target.value.trim())} />
                </div>
                <div className="input-row">
                  <input placeholder="Second token address, 0x…" value={tokenB} onChange={(e) => setTokenB(e.target.value.trim())} />
                </div>
                <div className="field" style={{ marginTop: 4 }}>
                  <label>Starting price</label>
                  <div className="input-row">
                    <span className="unit">1 {symA} =</span>
                    <input inputMode="decimal" value={startPrice} onChange={(e) => setStartPrice(e.target.value)} />
                    <span className="unit">{symB}</span>
                  </div>
                </div>
                {pairOk && !tokensReadable && <p className="hint">Reading the tokens… if this doesn't finish, one address isn't a token.</p>}
              </div>
            )}
          </section>

          <section className="card">
            <span className="step-n">2</span>
            <h2>How strict</h2>
            <div className="choice-grid">
              {PRESETS.map((p) => (
                <button key={p.key} className={`choice ${preset.key === p.key ? "on" : ""}`} onClick={() => setPreset(p)}>
                  <strong>{p.name}</strong>
                  <span>{p.blurb}</span>
                </button>
              ))}
            </div>
          </section>

          {!basic && (
            <section className="card">
              <span className="step-n">2b</span>
              <h2>If the curator keeps failing</h2>
              <p className="sub">Each losing period on Probation is a strike. Climbing out of Probation clears them.</p>
              <div className="choice-grid">
                {[
                  { n: 2, t: "Open the seat after 2 strikes", d: "Anyone can take over. Fast, good for demos." },
                  { n: 4, t: "Open the seat after 4 strikes", d: "More patience before the curator is replaced." },
                  { n: 0, t: "Never", d: "The curator keeps the seat; only their limits shrink." },
                ].map((o) => (
                  <button key={o.n} className={`choice ${seatAfter === o.n ? "on" : ""}`} onClick={() => setSeatAfter(o.n)}>
                    <strong>{o.t}</strong>
                    <span>{o.d}</span>
                  </button>
                ))}
              </div>
            </section>
          )}

          <section className="card">
            <span className="step-n">3</span>
            <h2>Starting fee rule</h2>
            <div className="choice-grid">
              {Object.entries(KNOWN_POLICIES).map(([addr, k]) => {
                const needsFeed = addr === ADDR.gapPolicy.toLowerCase();
                const off = basic && needsFeed;
                return (
                  <button key={addr} className={`choice ${chosenRule === addr ? "on" : ""}`} disabled={off} onClick={() => setRule(addr)}>
                    <strong>{k.name}</strong>
                    <span>{off ? "Needs a Chainlink price for the pair, so only for WETH / USDC." : k.blurb}</span>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="card">
            <span className="step-n">4</span>
            <h2>Curator</h2>
            <p className="sub">The wallet that manages the fee. It can never touch the liquidity.</p>
            <div className="seg">
              <button className={self ? "on" : ""} onClick={() => setSelf(true)}>
                Me
              </button>
              <button className={!self ? "on" : ""} onClick={() => setSelf(false)}>
                Someone else
              </button>
            </div>
            {!self && (
              <div className="input-row" style={{ marginTop: 10 }}>
                <input placeholder="Curator's wallet address, 0x…" value={other} onChange={(e) => setOther(e.target.value.trim())} />
              </div>
            )}
          </section>
        </div>

        <aside className="grid aside sticky">
          <section className="card summary">
            <h2>Your pool</h2>
            <ul className="rule-lines">
              <li>
                <span className="ri">◆</span>
                <span>
                  {basic ? (pairOk ? `${symA} / ${symB}` : "Your two tokens") : "WETH / USDC"}
                  {basic ? `, starting at 1 ${symA} = ${startPrice || "?"} ${symB}.` : ", at today's price."}
                </span>
              </li>
              <li>
                <span className="ri">◆</span>
                <span>
                  Fees can never leave <strong>{pct(LIMITS.min)}–{pct(LIMITS.max)}</strong>. If a fee rule breaks, swaps pay {pct(LIMITS.fallback)}.
                </span>
              </li>
              {basic ? (
                <li>
                  <span className="ri">◆</span>
                  <span>The curator can use that whole range. Every change is announced {human(preset.notice[0])} ahead.</span>
                </li>
              ) : (
                <>
                  <li>
                    <span className="ri">◆</span>
                    <span>
                      The curator starts on <strong>Probation</strong>: {pct(STEPS[0].min)}–{pct(STEPS[0].max)}, changes announced{" "}
                      {human(preset.notice[0])} ahead.
                    </span>
                  </li>
                  <li>
                    <span className="ri">◆</span>
                    <span>Every {human(preset.epoch)} the pool checks if LPs made money. 2 good periods: up a step. A loss: down a step.</span>
                  </li>
                  <li>
                    <span className="ri">◆</span>
                    <span>{seatAfter ? `After ${seatAfter} losses on Probation, anyone can take the curator's seat.` : "The curator can never be replaced, only limited."}</span>
                  </li>
                </>
              )}
              <li>
                <span className="ri">◆</span>
                <span>These rules can never be changed, by you or anyone.</span>
              </li>
            </ul>
            <button className="btn primary wide" disabled={!ok || tx.busy} onClick={create} style={{ marginTop: 18 }}>
              {label}
            </button>
            {tx.status && <div className="status good">{tx.status}</div>}
            {tx.error && <div className="status err">{tx.error}</div>}
            <p className="hint" style={{ marginBottom: 0 }}>
              Test network only. <Link to="/pools">See all pools</Link>
            </p>
          </section>
        </aside>
      </div>
    </main>
  );
}
