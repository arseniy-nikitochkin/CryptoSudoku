/**
 * The STARK stages' names, shared by the drawings and the track, so a drawing's accessible name is its stage's title.
 */

/** Titles of the stages other than the verifier's. */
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
  upload: "Upload in parts",
} as const;

/**
 * The verifier's checks, in the order of the program's verifier (spec 15.17).
 * All of them happen inside one transaction; each group is a stage.
 */
export const CHECK_GROUPS = [
  {
    id: "verify-transcript",
    title: "Transcript and out-of-domain check",
    short: "Transcript",
  },
  { id: "verify-grinding", title: "Grinding check", short: "Grinding" },
  { id: "verify-folds", title: "Folding check", short: "Folding" },
  { id: "verify-paths", title: "Merkle path check", short: "Paths" },
] as const;

/** A group of the verifier's checks: its place in {@link CHECK_GROUPS}. */
export type CheckGroupIndex = 0 | 1 | 2 | 3;
