/**
 * The tracks of "Under the hood", one per proof system. A track plugs in with
 * one line here; each loads as its own chunk the first time it is shown.
 * Light enough to import anywhere: it holds loaders, not tracks.
 */

import { preloadable } from "../../lib/preload.ts";
import type { HoodSystem, HoodTrack } from "./model.ts";

/** A loader for one track, run once. */
export type TrackLoader = (() => Promise<HoodTrack<unknown>>) & {
  readonly prefetch: "intent-and-idle" | "on-demand";
};

// A track's data type is its own business: the registry stores tracks at their widest type.
const widen = <D>(load: () => Promise<HoodTrack<D>>): TrackLoader =>
  preloadable(load as () => Promise<HoodTrack<unknown>>);

/** The tracks built so far: one per proof system. */
export const HOOD_TRACKS: Readonly<Partial<Record<HoodSystem, TrackLoader>>> = {
  groth16: widen(() => import("./tracks/groth16/track.ts").then((m) => m.groth16Track)),
  plonk: widen(() => import("./tracks/plonk/track.ts").then((m) => m.plonkTrack)),
  stark: widen(() => import("./stark/track.ts").then((m) => m.starkTrack)),
};

/** Whether a system's track exists. */
export function hasHoodTrack(system: HoodSystem): boolean {
  return HOOD_TRACKS[system] !== undefined;
}

/** A system's track, or null while it is being built. */
export function loadHoodTrack(system: HoodSystem): Promise<HoodTrack<unknown> | null> {
  const load = HOOD_TRACKS[system];
  return load ? load() : Promise.resolve(null);
}
