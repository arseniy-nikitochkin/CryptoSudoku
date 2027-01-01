/**
 * The provers the devnet gateway registers with the SDK (spec 7.5 "Provers",
 * 8 "Proof mode"): one per scheme of `DEVNET_PROVER_SCHEMES`.
 *
 * A prover module and its keys are fetched only when a proof starts, never
 * while idle, on hover or on focus (spec 8 "Stack", 15.2): each prover here
 * is a stand-in whose `prove` imports the prover's entry point on its first
 * call. The prover then starts its Web Worker, which fetches the
 * WebAssembly module and the board size's keys; the STARK has no keys. Pages render on the server,
 * which never proves, so the imports are left out of the server's bundle.
 */

import { type BoxSide, proofScheme, type SolutionProver } from "@sudoku-bounty/sdk";
import { DEVNET_PROVER_SCHEMES } from "../schemes.ts";

type Load = () => Promise<SolutionProver>;

/** The prover of each scheme this app proves on devnet, imported on first use. */
const LOADERS: Readonly<Record<number, Load>> = {
  1: () =>
    import.meta.env.SSR
      ? Promise.reject(new Error("Proofs are made in the browser."))
      : import("@sudoku-bounty/sdk/provers/arkworks").then((m) => m.arkworksGroth16()),
  2: () =>
    import.meta.env.SSR
      ? Promise.reject(new Error("Proofs are made in the browser."))
      : import("@sudoku-bounty/sdk/provers/gnark").then((m) => m.gnarkGroth16()),
  3: () =>
    import.meta.env.SSR
      ? Promise.reject(new Error("Proofs are made in the browser."))
      : import("@sudoku-bounty/prover-circom").then((m) => m.circomGroth16()),
  4: () =>
    import.meta.env.SSR
      ? Promise.reject(new Error("Proofs are made in the browser."))
      : import("@sudoku-bounty/sdk/provers/gnark-plonk").then((m) => m.gnarkPlonk()),
  5: () =>
    import.meta.env.SSR
      ? Promise.reject(new Error("Proofs are made in the browser."))
      : import("@sudoku-bounty/sdk/provers/plonky3").then((m) => m.plonky3Stark()),
};

/** A prover whose module loads on the first `prove`; a failed load is tried again by the next. */
function onFirstProof(scheme: number, load: Load): SolutionProver {
  let loaded: Promise<SolutionProver> | null = null;
  return {
    scheme,
    // The SDK's table says which board sizes the scheme has keys for.
    supports: (boxSide: BoxSide) => proofScheme(scheme)?.boxSides.includes(boxSide) ?? false,
    async prove(input) {
      if (loaded === null) {
        const started = load();
        loaded = started;
        started.catch(() => {
          if (loaded === started) loaded = null;
        });
      }
      return (await loaded).prove(input);
    },
  };
}

/** The provers to register on devnet: nothing is fetched until one of them proves. */
export function devnetProvers(): SolutionProver[] {
  return DEVNET_PROVER_SCHEMES.flatMap((scheme) => {
    const load = LOADERS[scheme];
    return load ? [onFirstProof(scheme, load)] : [];
  });
}
