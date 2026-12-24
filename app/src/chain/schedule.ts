/**
 * The deadlines a `create_bounty_*` transaction carries, from the schedule the
 * creator chose and the chain's clock (spec 5.2, 7.2 "Chain time"). The
 * simulation sends exactly these; the create form shows the reveal deadline
 * they give as an estimate before anything is sent (spec 8, the cancellation
 * warning). A light module: the form imports it without the simulation.
 */

import type { ScheduleInput } from "./gateway.ts";
import { REVEAL_GAP } from "./program.ts";

/** Seconds added to relative schedules so the deadlines still satisfy 5.2 when the transaction lands. Provisional. */
export const SCHEDULE_ALLOWANCE_SECONDS = 20;

/** Deadlines from a `ScheduleInput` at chain time `now`, before the 5.2 bounds are checked. */
export function scheduleFrom(
  schedule: ScheduleInput,
  mode: number,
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
    commitDeadline = revealDeadline = base + schedule.expiresIn;
  } else {
    commitDeadline = revealDeadline = schedule.expiry;
  }
  if (mode === 1) commitDeadline = revealDeadline;
  return { commitDeadline: Math.floor(commitDeadline), revealDeadline: Math.floor(revealDeadline) };
}
