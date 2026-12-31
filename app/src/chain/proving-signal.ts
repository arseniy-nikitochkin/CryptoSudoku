/**
 * The caller's signal of a "prove and submit" stops the prover, and nothing after it. Once the
 * proof is made, the transaction is sent and signed again like any other action's, also when the
 * person leaves the page or chooses another account (spec 8 "Solving"): stopping then could lose a
 * prize that the proof has earned.
 */
export interface ProvingSignal {
  /** Aborts with the caller's signal until `proved` is called. */
  readonly signal: AbortSignal;
  /** The proof is made: the caller's signal no longer counts. */
  proved(): void;
}

/** A {@link ProvingSignal} that follows `caller`. */
export function provingSignal(caller: AbortSignal | undefined): ProvingSignal {
  const controller = new AbortController();
  const onAbort = () => controller.abort(caller?.reason);
  if (caller?.aborted) onAbort();
  else caller?.addEventListener("abort", onAbort, { once: true });
  return {
    signal: controller.signal,
    proved: () => caller?.removeEventListener("abort", onAbort),
  };
}
