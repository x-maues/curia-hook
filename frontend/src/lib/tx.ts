import { useState } from "react";
import { BaseError, ContractFunctionRevertedError, type Hex, type TransactionReceipt } from "viem";
import { useAccount, usePublicClient, useSwitchChain, useWriteContract } from "wagmi";
import { CHAIN } from "./config";

/** Plain-language versions of the hook's custom errors, so a revert explains itself. */
const EXPLAIN: Record<string, string> = {
  NotCurator: "Only this pool's curator can do that.",
  TooEarly: "The timelock has not run out yet. LPs get the full delay to see the change coming.",
  NothingQueued: "There is nothing queued to execute or cancel.",
  InvalidFloor: "The floor has to stay inside the curator's current range, which widens as they earn authority. raiseFloor can only raise it.",
  InvalidPolicy: "That address has no contract code.",
  UnknownPool: "This pool was not created through Curia.",
  InsufficientGas: "Not enough gas was forwarded for the fee policy or the price feed to run. Raise the gas limit.",
};

export function explain(e: unknown): string {
  if (e instanceof BaseError) {
    const revert = e.walk((err) => err instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      const name = revert.data?.errorName ?? "";
      return EXPLAIN[name] ?? (name ? `Reverted: ${name}` : revert.shortMessage);
    }
    return e.shortMessage;
  }
  return String(e);
}

type Step = { label: string; send: () => Promise<Hex> };

/** Runs one or more transactions in sequence, waiting for each receipt, and reports progress in words. */
export function useTx() {
  const { chainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const client = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const [status, setStatus] = useState<string>("");
  const [error, setError] = useState<string>("");
  const [hash, setHash] = useState<Hex | undefined>();
  const [busy, setBusy] = useState(false);

  async function run(steps: Step[]): Promise<TransactionReceipt | undefined> {
    setError("");
    setBusy(true);
    let last: TransactionReceipt | undefined;
    try {
      if (chainId !== CHAIN.id) await switchChainAsync({ chainId: CHAIN.id });
      for (const [i, step] of steps.entries()) {
        setStatus(`${steps.length > 1 ? `${i + 1}/${steps.length} · ` : ""}${step.label}: confirm in your wallet`);
        const h = await step.send();
        setHash(h);
        setStatus(`${step.label}: waiting for the block`);
        last = await client!.waitForTransactionReceipt({ hash: h });
        if (last.status !== "success") throw new Error(`${step.label} reverted`);
      }
      setStatus("Done");
      return last;
    } catch (e) {
      setError(explain(e));
      setStatus("");
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  return { run, status, error, hash, busy, writeContractAsync };
}
