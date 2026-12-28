/**
 * The lab's clock (spec 8, "Proof lab"): play, pause, a step forward and back,
 * a jump to any stage, a restart and a speed. A pure reducer over a plan: the
 * stages a run visits, in order, which one fails, and which are never reached.
 * The same clock steps through a live run once it has ended.
 */

import type { HoodFailure, HoodTrack, StageFrame, StageStatus } from "./model.ts";
import { stageIndex } from "./model.ts";

/** The playback speeds the lab offers. */
export type ClockSpeed = 0.5 | 1 | 2;

/** Every speed, slowest first. */
export const CLOCK_SPEEDS: readonly ClockSpeed[] = [0.5, 1, 2];

/** How long a finished stage rests before the next one starts, at 1×. */
export const HOLD_MS = 1_100;

/** The stages a run visits. */
export interface HoodPlan {
  /** Stage indices in the order visited. */
  readonly path: readonly number[];
  /** The stage index that fails, or null. */
  readonly failing: number | null;
  /** Stage indices the run never reaches. */
  readonly notReached: readonly number[];
  /** Index of the verdict stage. */
  readonly verdict: number;
  /** The verdict is a failure: a stage failed, or the run was refused before any did. */
  readonly fails: boolean;
}

/** The clock. Positions are indices into the plan's path. */
export interface ClockState {
  /** Milliseconds each path position's drawing plays at 1×. */
  readonly durations: readonly number[];
  readonly pos: number;
  /** Milliseconds into the current position, at 1×, the rest included. */
  readonly elapsed: number;
  readonly playing: boolean;
  readonly speed: ClockSpeed;
  /** The last position has played to its end. */
  readonly ended: boolean;
}

/** What the clock can be told. */
export type ClockAction =
  | { readonly type: "play" }
  | { readonly type: "pause" }
  | { readonly type: "toggle" }
  | { readonly type: "forward" }
  | { readonly type: "back" }
  /** Jump to a path position. */
  | { readonly type: "jump"; readonly pos: number }
  | { readonly type: "restart" }
  | { readonly type: "speed"; readonly speed: ClockSpeed }
  /** Real milliseconds since the last tick. */
  | { readonly type: "tick"; readonly ms: number }
  /** A new plan: a new system, variation or run. */
  | {
      readonly type: "load";
      readonly durations: readonly number[];
      readonly playing: boolean;
      /** Where to start; the first position by default. */
      readonly pos?: number;
      /** Start that position finished rather than from its beginning. */
      readonly finished?: boolean;
    };

/** A new clock over `durations`, at the first position. */
export function createClock(
  durations: readonly number[],
  options: { readonly playing?: boolean; readonly speed?: ClockSpeed } = {},
): ClockState {
  return {
    durations,
    pos: 0,
    elapsed: 0,
    playing: options.playing ?? false,
    speed: options.speed ?? 1,
    ended: durations.length === 0,
  };
}

const last = (s: ClockState) => Math.max(0, s.durations.length - 1);
const duration = (s: ClockState, pos: number) => s.durations[pos] ?? 0;

/** A position, at its start when playing and finished when paused, so a paused step shows the whole stage. */
function land(s: ClockState, pos: number, playing: boolean): ClockState {
  const p = Math.min(Math.max(0, pos), last(s));
  return {
    ...s,
    pos: p,
    elapsed: playing ? 0 : duration(s, p),
    playing,
    ended: !playing && p === last(s),
  };
}

/** The clock after an action. Pure. */
export function reduceClock(s: ClockState, action: ClockAction): ClockState {
  switch (action.type) {
    case "load": {
      const loaded: ClockState = { ...s, durations: action.durations };
      const pos = action.pos ?? 0;
      if (action.finished) return land(loaded, pos, false);
      return { ...land(loaded, pos, action.playing), elapsed: 0, ended: false };
    }
    case "play":
      if (s.ended || (s.pos === last(s) && s.elapsed >= duration(s, s.pos)))
        return { ...s, pos: 0, elapsed: 0, playing: true, ended: false };
      return { ...s, playing: true };
    case "pause":
      return { ...s, playing: false };
    case "toggle":
      return reduceClock(s, { type: s.playing ? "pause" : "play" });
    case "forward":
      if (s.pos >= last(s))
        return { ...s, elapsed: duration(s, s.pos), playing: false, ended: true };
      return land(s, s.pos + 1, s.playing);
    case "back":
      return land(s, s.pos - 1, s.playing);
    case "jump":
      return land(s, action.pos, s.playing);
    case "restart":
      return { ...s, pos: 0, elapsed: 0, playing: true, ended: false };
    case "speed":
      return { ...s, speed: action.speed };
    case "tick": {
      if (!s.playing || s.ended) return s;
      let pos = s.pos;
      let elapsed = s.elapsed + Math.max(0, action.ms) * s.speed;
      while (elapsed >= duration(s, pos) + HOLD_MS) {
        if (pos >= last(s)) {
          return { ...s, pos, elapsed: duration(s, pos), playing: false, ended: true };
        }
        elapsed -= duration(s, pos) + HOLD_MS;
        pos += 1;
      }
      return { ...s, pos, elapsed };
    }
  }
}

/** The plan of a lab variation: every stage, or the stages up to the failing one, then the verdict. */
export function labPlan<D>(track: HoodTrack<D>, variation: HoodFailure | "valid"): HoodPlan {
  const all = track.stages.map((_, i) => i);
  const verdict = Math.max(
    0,
    track.stages.findLastIndex((s) => s.side === "verdict"),
  );
  const honest: HoodPlan = { path: all, failing: null, notReached: [], verdict, fails: false };
  if (variation === "valid") return honest;
  const failing = stageIndex(track, track.failsAt[variation]);
  if (failing < 0) return honest;
  const path = [...all.slice(0, failing + 1), verdict];
  const notReached = all.filter((i) => i > failing && i < verdict);
  return { path, failing, notReached, verdict, fails: true };
}

/** Milliseconds each path position plays at 1×. */
export function planDurations<D>(track: HoodTrack<D>, plan: HoodPlan): number[] {
  return plan.path.map((i) => track.stages[i]?.labMs ?? 0);
}

/** A stage's frame from the clock. */
export function framesFromClock(plan: HoodPlan, s: ClockState, stageCount: number): StageFrame[] {
  const notReached = new Set(plan.notReached);
  // The stage the clock is on: a stage the run skips shows as not reached once the clock is past it.
  const here = plan.path[s.pos] ?? 0;
  const frames: StageFrame[] = [];
  for (let i = 0; i < stageCount; i++) {
    const q = plan.path.indexOf(i);
    if (q < 0) {
      const status: StageStatus = notReached.has(i) && here > i ? "not-reached" : "upcoming";
      frames.push({ status, progress: 0 });
      continue;
    }
    const end: StageStatus =
      i === plan.failing || (i === plan.verdict && plan.fails) ? "failed" : "done";
    if (q < s.pos) {
      frames.push({ status: end, progress: 1 });
    } else if (q === s.pos) {
      const d = s.durations[q] ?? 0;
      const progress = d <= 0 ? 1 : Math.min(1, s.elapsed / d);
      frames.push({ status: progress >= 1 ? end : "active", progress });
    } else {
      frames.push({ status: "upcoming", progress: 0 });
    }
  }
  return frames;
}
