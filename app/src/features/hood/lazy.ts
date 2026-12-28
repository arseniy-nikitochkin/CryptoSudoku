/**
 * The theatres as lazy chunks (spec 8, loading rule): warmed while the browser
 * is idle and on intent, loaded at once when shown. They hold no prover, so the
 * rule that keeps prover modules from being prefetched does not apply.
 */

import { lazyWithPreload, preloadable } from "../../lib/preload.ts";
import type { HoodSystem } from "./model.ts";
import { HOOD_TRACKS } from "./registry.ts";

/** The Proof lab's theatre. */
export const LabTheatre = lazyWithPreload(() => import("./LabTheatre.tsx"));

/** The theatre of a live run. */
export const LiveTheatre = lazyWithPreload(() => import("./LiveTheatre.tsx"));

/** A theatre and one system's track, warmed together. */
export function warmTheatre(kind: "lab" | "live", system: HoodSystem) {
  return preloadable(() =>
    Promise.all([
      (kind === "lab" ? LabTheatre : LiveTheatre).preload(),
      HOOD_TRACKS[system]?.() ?? Promise.resolve(null),
    ]),
  );
}
