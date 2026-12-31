/**
 * The walkthrough's steps, per admission mode. Static and light, so the
 * route renders them on the server before the interactive part loads.
 */

import type { ModeName } from "../../chain/index.ts";

/** A step's id. */
export type StepId = "create" | "commit" | "reveal" | "prove" | "close";

/** One step of the walkthrough. */
export interface WalkStep {
  readonly id: StepId;
  readonly title: string;
  /** A word or two, for the narrow step rail. */
  readonly short: string;
  /** The action's button. */
  readonly action: string;
  /** What happens, before it runs. */
  readonly intro: string;
}

const CREATE: WalkStep = {
  id: "create",
  title: "Create a bounty",
  short: "Create",
  action: "Create the bounty",
  intro:
    "The creator posts a 4x4 puzzle with a prize of 0.1 SOL for one winner. The program checks the board and the schedule, then holds the prize in the bounty account until it is won or refunded.",
};

const CREATE_PROOF: WalkStep = {
  ...CREATE,
  intro:
    "The creator posts a 4x4 puzzle with a prize of 0.1 SOL for one winner, in proof mode, and chooses the one proof scheme it takes. Solvers will prove with that scheme that they know the solution, without showing it.",
};

/** The steps of a commit–reveal run (spec 5.3, 5.4). */
export const COMMIT_REVEAL_STEPS: readonly WalkStep[] = [
  CREATE,
  {
    id: "commit",
    title: "Commit a solution",
    short: "Commit",
    action: "Commit the solution",
    intro:
      "The solver sends only a hash of the solution, bound to this bounty and to the solver's address. Nobody watching can copy it, and the program numbers the commit in landing order.",
  },
  {
    id: "reveal",
    title: "Wait out the gap, then reveal and claim",
    short: "Gap, reveal",
    action: "Close commits and reveal",
    intro:
      "Commits close at the deadline. Reveals open 60 seconds later, so nobody who sees a solution can still commit it. The walkthrough moves the clock to the deadline and runs it fast through the gap. The solver then reveals; its number is below the winner count, so it is paid in the same transaction (5.4).",
  },
  {
    id: "close",
    title: "Close the bounty",
    short: "Close",
    action: "Close the bounty",
    intro:
      "Every prize is paid, so the creator can close the bounty now and take back the account's rent. Had nobody won, the creator would wait for the reveal deadline and take the prize back too.",
  },
];

/** The steps of a proof-mode run (spec 8 "Proof mode", 15.2). */
export const PROOF_STEPS: readonly WalkStep[] = [
  CREATE_PROOF,
  {
    id: "prove",
    title: "Prove and submit",
    short: "Prove",
    action: "Prove and submit",
    intro:
      "The solver proves with the bounty's scheme. Here a stub stands in for the prover: it checks the solution, waits through placeholder times and writes random bytes in place of a proof. The program checks the proof, records the winner and pays at once.",
  },
  {
    id: "close",
    title: "Close the bounty",
    short: "Close",
    action: "Close the bounty",
    intro:
      "The only winner slot is taken, so the winners can no longer change and the creator can close. Had nobody won, the creator would wait for the expiry and take the prize back. The solver then takes back the winner record's rent.",
  },
];

/** The steps of a mode. */
export function stepsFor(mode: ModeName): readonly WalkStep[] {
  return mode === "proof" ? PROOF_STEPS : COMMIT_REVEAL_STEPS;
}
