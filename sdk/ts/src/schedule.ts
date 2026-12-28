/**
 * Durations and schedules (spec 5.2, 7.2 "Schedule").
 */

import {
  MAX_SCHEDULE,
  MIN_COMMIT_FOR,
  MIN_COMMIT_WINDOW,
  MIN_REVEAL_WINDOW,
  REVEAL_GAP,
} from "./constants.ts";
import { InvalidScheduleError } from "./errors.ts";

/** A duration in seconds. */
export type Seconds = number;

/** `n` minutes, in seconds. */
export function minutes(n: number): Seconds {
  return n * 60;
}

/** `n` hours, in seconds. */
export function hours(n: number): Seconds {
  return n * 3_600;
}

/** `n` days, in seconds. */
export function days(n: number): Seconds {
  return n * 86_400;
}

/**
 * A schedule: relative to the chain's clock at each signature, or absolute in
 * unix seconds. Both are checked against 5.2 before sending.
 *
 * - `commitFor`: seconds from now to `commit_deadline`; at least 90.
 * - `revealFor`: how long reveals stay open after they open, at least 1 hour.
 *   `reveal_deadline = commit_deadline + REVEAL_GAP + revealFor`.
 */
export type ScheduleInput =
  | { readonly commitFor: Seconds; readonly revealFor: Seconds }
  | { readonly commitDeadline: number; readonly revealDeadline: number };

/** Deadlines in unix seconds. */
export interface Deadlines {
  readonly commitDeadline: number;
  readonly revealDeadline: number;
}

/**
 * Turns a schedule into deadlines for a signature made when the chain's clock
 * reads `now` (confirmed commitment), and checks them against 5.2.
 *
 * @throws InvalidScheduleError when a relative duration is below its minimum,
 * a value is not a whole number of seconds, or a deadline breaks 5.2.
 */
export function resolveSchedule(schedule: ScheduleInput, now: number): Deadlines {
  let commitDeadline: number;
  let revealDeadline: number;
  if ("commitFor" in schedule) {
    assertWhole("commitFor", schedule.commitFor);
    assertWhole("revealFor", schedule.revealFor);
    if (schedule.commitFor < MIN_COMMIT_FOR) {
      throw new InvalidScheduleError(
        `commitFor must be at least ${MIN_COMMIT_FOR} seconds: ${MIN_COMMIT_WINDOW} for the program plus 30 to land.`,
      );
    }
    if (schedule.revealFor < MIN_REVEAL_WINDOW) {
      throw new InvalidScheduleError(
        `revealFor must be at least ${MIN_REVEAL_WINDOW} seconds (1 hour).`,
      );
    }
    commitDeadline = now + schedule.commitFor;
    revealDeadline = commitDeadline + REVEAL_GAP + schedule.revealFor;
  } else {
    assertWhole("commitDeadline", schedule.commitDeadline);
    assertWhole("revealDeadline", schedule.revealDeadline);
    commitDeadline = schedule.commitDeadline;
    revealDeadline = schedule.revealDeadline;
  }
  if (commitDeadline < now + MIN_COMMIT_WINDOW) {
    throw new InvalidScheduleError(
      `commit_deadline must be at least ${MIN_COMMIT_WINDOW} seconds after the chain's clock (${now}).`,
    );
  }
  if (revealDeadline < commitDeadline + REVEAL_GAP + MIN_REVEAL_WINDOW) {
    throw new InvalidScheduleError(
      `reveal_deadline must be at least ${REVEAL_GAP + MIN_REVEAL_WINDOW} seconds after commit_deadline.`,
    );
  }
  if (revealDeadline > now + MAX_SCHEDULE) {
    throw new InvalidScheduleError(
      "reveal_deadline must be at most 365 days after the chain's clock.",
    );
  }
  return { commitDeadline, revealDeadline };
}

function assertWhole(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new InvalidScheduleError(`${name} must be a whole number of seconds, got ${value}.`);
  }
}

/** When reveals open: `commitDeadline + REVEAL_GAP` (5.4). */
export function revealOpensAt(commitDeadline: number): number {
  return commitDeadline + REVEAL_GAP;
}
