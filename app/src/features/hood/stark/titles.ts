/**
 * The STARK stages' names, shared by the run's timeline, the drawings and the
 * track, so a drawing's accessible name is its stage's title.
 */

import { verifyStepTopic } from "../../proof/figures.ts";

/** Titles of the stages other than the verification steps. */
export const STARK_TITLES = {
  statement: "The statement",
  trace: "Execution trace",
  lde: "Low-degree extension",
  "trace-commitment": "Trace commitment",
  quotient: "Composition and quotient",
  "out-of-domain": "Out-of-domain evaluations",
  deep: "DEEP composition",
  fri: "FRI folding",
  grinding: "Grinding",
  queries: "Query openings",
  proof: "Commitments, evaluations and openings",
  upload: "Chunked upload",
  "final-transaction": "Final transaction",
  verdict: "The verdict",
} as const;

const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/** "Step 1: transcript, grinding and out-of-domain check": step `index`, from 0, of `total`. */
export function verifyStepTitle(index: number, total: number): string {
  return `Step ${index + 1}: ${lowerFirst(verifyStepTopic(index, total))}`;
}

/** "Steps 2 to 7: queries, in 6 batches": the steps between the first and the last. */
export function queryStepsTitle(total: number): string {
  const batches = Math.max(1, total - 2);
  return batches === 1
    ? `Step 2: ${lowerFirst(verifyStepTopic(1, total))}`
    : `Steps 2 to ${total - 1}: queries, in ${batches} batches`;
}
