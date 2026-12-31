/**
 * The deadlines a `create_bounty_*` transaction carries, from the schedule the
 * creator chose and the chain's clock (spec 5.2, 7.2 "Chain time"). The
 * simulation sends exactly these; the create form shows the reveal deadline
 * they give as an estimate before anything is sent (spec 8, the cancellation
 * warning). A light module: the form imports it without the simulation.
 */

import type { ScheduleInput } from "./gateway.ts";
import { MIN_PROOF_WINDOW, REVEAL_GAP } from "./program.ts";

/** Seconds added to relative schedules so the deadlines still satisfy 5.2 when the transaction lands. Provisional. */
export const SCHEDULE_ALLOWANCE_SECONDS = 20;

/** The smallest `expiresIn` the SDK takes: `MIN_PROOF_WINDOW` plus 30 seconds to land (7.5). */
export const MIN_EXPIRES_IN = MIN_PROOF_WINDOW + 30;

/**
 * Deadlines from a `ScheduleInput` at chain time `now`, before the bounds of
 * 5.2 and 15.10 are checked. An expiry is a proof-mode schedule: its commit
 * deadline is 0 (15.10). Absolute deadlines are passed on as given.
 */
export function scheduleFrom(
  schedule: ScheduleInput,
  _mode: number,
  now: number,
): { commitDeadline: number; revealDeadline: number } {
  const base = now + SCHEDULE_ALLOWANCE_SECONDS;
  let commitDeadline: number;
  let revealDeadline: number;
  if ("commitFor" in schedule) {
    commitDeadline = base + schedule.commitFor;
    revealDeadline = commitDeadline + REVEAL_GAP + schedule.revealFor;
  } else if ("commitDeadline" in schedule) {
    commitDeadline = schedule.commitDeadline;
    revealDeadline = schedule.revealDeadline;
  } else if ("expiresIn" in schedule) {
    commitDeadline = 0;
    revealDeadline = base + schedule.expiresIn;
  } else {
    commitDeadline = 0;
    revealDeadline = schedule.expiry;
  }
  return { commitDeadline: Math.floor(commitDeadline), revealDeadline: Math.floor(revealDeadline) };
}
