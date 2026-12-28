/**
 * The Proof lab's comparison of two design choices (spec 8, "Proof lab"), kept
 * for a time while the developer makes them: where the bar's playback controls
 * sit, and how value chips in the drawings are drawn. The choices are kept in
 * this browser and sent nowhere. The server renders the defaults, and the
 * browser's own choice takes over once the page has hydrated.
 */

import { useSyncExternalStore } from "react";

/** Where the playback controls sit in the bar. */
export type ControlsPlacement = "center" | "right-before-speed" | "right-after-speed";

/** How value chips are drawn. */
export type ChipStyle = "capsule" | "flat";

/** Both choices. */
export interface DesignChoice {
  readonly controls: ControlsPlacement;
  readonly chips: ChipStyle;
}

/** Until a choice is made: the controls centred, the chips rounded (spec 8). */
export const DEFAULT_DESIGN: DesignChoice = { controls: "center", chips: "capsule" };

/** The `localStorage` key; the version changes if the shape does. */
export const DESIGN_STORAGE_KEY = "sudoku-bounty:design-compare:v1";

const PLACEMENTS: readonly ControlsPlacement[] = [
  "center",
  "right-before-speed",
  "right-after-speed",
];
const CHIPS: readonly ChipStyle[] = ["capsule", "flat"];

function read(): DesignChoice {
  if (typeof window === "undefined") return DEFAULT_DESIGN;
  try {
    const raw = window.localStorage.getItem(DESIGN_STORAGE_KEY);
    if (!raw) return DEFAULT_DESIGN;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return DEFAULT_DESIGN;
    const { controls, chips } = parsed as Record<string, unknown>;
    return {
      controls: PLACEMENTS.includes(controls as ControlsPlacement)
        ? (controls as ControlsPlacement)
        : DEFAULT_DESIGN.controls,
      chips: CHIPS.includes(chips as ChipStyle) ? (chips as ChipStyle) : DEFAULT_DESIGN.chips,
    };
  } catch {
    // Storage blocked or a value that does not parse: the defaults.
    return DEFAULT_DESIGN;
  }
}

let current: DesignChoice | null = null;
const listeners = new Set<() => void>();

function snapshot(): DesignChoice {
  current ??= read();
  return current;
}

function notify(): void {
  for (const listener of listeners) listener();
}

/** Changes one or both choices, keeps them in this browser and tells every view. */
export function setDesign(patch: Partial<DesignChoice>): void {
  current = { ...snapshot(), ...patch };
  try {
    window.localStorage.setItem(DESIGN_STORAGE_KEY, JSON.stringify(current));
  } catch {
    // Not kept, but this tab still shows it.
  }
  notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Another tab changed the choice.
  const onStorage = (event: StorageEvent) => {
    if (event.key !== DESIGN_STORAGE_KEY) return;
    current = read();
    listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** The current choices: the defaults on the server and while hydrating. */
export function useDesign(): DesignChoice {
  return useSyncExternalStore(subscribe, snapshot, () => DEFAULT_DESIGN);
}

/** Forgets the cached choice, so the next read comes from storage. For tests. */
export function resetDesignCache(): void {
  current = null;
}
