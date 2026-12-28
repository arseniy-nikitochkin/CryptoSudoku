/**
 * One loader per proof scheme (plan 2.5 `SolutionProver`, spec 15.2): the
 * prover module is fetched only when a scheme is chosen in the "Prove with"
 * menu, never while idle, on hover or on focus, so every loader is marked
 * `{ prefetch: "on-demand" }` and `preloadOnIdle` and `intentHandlers` skip it.
 *
 * Phase 1 has only the simulation's stub provers (spec 8). The loader below
 * fetches the stub module; phase 2 replaces it with one import per scheme of
 * the real prover module and its keys.
 */

import type { SchemeInfo, SolutionProver } from "../../chain/index.ts";
import { type PrefetchPolicy, preloadable } from "../../lib/preload.ts";

/** Loads a scheme's prover. Calling it again returns the same load. */
export type ProverLoader = (() => Promise<SolutionProver>) & { readonly prefetch: PrefetchPolicy };

const loaders = new Map<number, ProverLoader>();

/** The on-demand loader of one scheme's prover. */
export function proverLoader(scheme: SchemeInfo): ProverLoader {
  let loader = loaders.get(scheme.id);
  if (!loader) {
    loader = preloadable(
      () =>
        import("../../chain/simulated/stub-prover.ts").then((m) => m.createStubProver(scheme.id)),
      { prefetch: "on-demand" },
    );
    loaders.set(scheme.id, loader);
  }
  return loader;
}
