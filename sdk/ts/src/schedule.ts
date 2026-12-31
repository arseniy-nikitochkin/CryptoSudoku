/**
 * Durations and schedules (spec 5.2, 7.2 "Schedule", 7.5 "Creating").
 */

import {
  MAX_SCHEDULE,
  MIN_COMMIT_FOR,
  MIN_COMMIT_WINDOW,
  MIN_EXPIRES_IN,
  MIN_PROOF_WINDOW,
  MIN_REVEAL_WINDOW,
  MODE_COMMIT_REVEAL,
  MODE_PROOF,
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
 * unix seconds. All are checked against 5.2 before sending.
 *
 * Commit-reveal:
 * - `commitFor`: seconds from now to `commit_deadline`; at least 90.
 * - `revealFor`: how long reveals stay open after they open, at least 1 hour.
 *   `reveal_deadline = commit_deadline + REVEAL_GAP + revealFor`.
 *
 * Proof mode, which a schedule that names a `scheme` makes the bounty (spec 7.5):
 * - `expiresIn`: seconds from now to the expiry; at least `MIN_PROOF_WINDOW` plus 30.
 * - `expiresAt`: the expiry in unix seconds.
 */
export type ScheduleInput =
  | { readonly commitFor: Seconds; readonly revealFor: Seconds }
  | { readonly commitDeadline: number; readonly revealDeadline: number }
  | ProofScheduleInput;

/** The schedule of a proof-mode bounty: its scheme and its expiry (spec 7.5 "Creating"). */
export type ProofScheduleInput =
  | { readonly scheme: number; readonly expiresIn: Seconds }
  | { readonly scheme: number; readonly expiresAt: number };

/** Deadlines in unix seconds. In proof mode `commitDeadline` is 0 and `revealDeadline` is the expiry. */
export interface Deadlines {
  readonly commitDeadline: number;
  readonly revealDeadline: number;
}

/** Whether a schedule makes a proof-mode bounty: it names a scheme. */
export function isProofSchedule(schedule: ScheduleInput): schedule is ProofScheduleInput {
  return typeof schedule === "object" && schedule !== null && "scheme" in schedule;
}

/** The `mode` and `scheme` a schedule gives the bounty. */
export function scheduleMode(schedule: ScheduleInput): { mode: 0 | 1; scheme: number } {
  return isProofSchedule(schedule)
    ? { mode: MODE_PROOF, scheme: schedule.scheme }
    : { mode: MODE_COMMIT_REVEAL, scheme: 0 };
}

/**
 * Turns a schedule into deadlines for a signature made when the chain's clock
 * reads `now` (confirmed commitment), and checks them against 5.2.
 *
 * @throws InvalidScheduleError when a relative duration is below its minimum,
 * a value is not a whole number of seconds, or a deadline breaks 5.2.
 */
export function resolveSchedule(schedule: ScheduleInput, now: number): Deadlines {
  if (isProofSchedule(schedule)) return resolveProofSchedule(schedule, now);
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

/** The proof-mode checks of 15.10: `commit_deadline` 0 and the expiry within the window. */
function resolveProofSchedule(schedule: ProofScheduleInput, now: number): Deadlines {
  let expiry: number;
  if ("expiresIn" in schedule) {
    assertWhole("expiresIn", schedule.expiresIn);
    if (schedule.expiresIn < MIN_EXPIRES_IN) {
      throw new InvalidScheduleError(
        `expiresIn must be at least ${MIN_EXPIRES_IN} seconds: ${MIN_PROOF_WINDOW} for the program plus 30 to land.`,
      );
    }
    expiry = now + schedule.expiresIn;
  } else if ("expiresAt" in schedule) {
    assertWhole("expiresAt", schedule.expiresAt);
    expiry = schedule.expiresAt;
  } else {
    throw new InvalidScheduleError("A proof-mode schedule needs expiresIn or expiresAt.");
  }
  if (expiry < now + MIN_PROOF_WINDOW) {
    throw new InvalidScheduleError(
      `The expiry must be at least ${MIN_PROOF_WINDOW} seconds after the chain's clock (${now}).`,
    );
  }
  if (expiry > now + MAX_SCHEDULE) {
    throw new InvalidScheduleError("The expiry must be at most 365 days after the chain's clock.");
  }
  return { commitDeadline: 0, revealDeadline: expiry };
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
