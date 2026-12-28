/**
 * The STARK track's words: each stage's summary in plain words, the values
 * listed beside its drawing, its notes and its honesty labels. The lab's
 * values come from the toy run; a live run's from its transactions.
 */

import { VERIFY_STEP_COMPUTE_LIMIT } from "../../../chain/schemes.ts";
import { formatInteger, shortenAddress } from "../../../lib/format.ts";
import type { HonestyLabel, HoodContext, StageFact } from "../model.ts";
import { NO_WITNESS_REASON } from "../model.ts";
import { STUB_CHUNK_BYTES, STUB_PROOF_BYTES, STUB_VERIFY_STEPS } from "./drawings/props.ts";
import { STARK_HIDING_SEED, STARK_PARAMS, STARK_TOY_NOTES } from "./params.ts";
import { type StarkData, shownRun } from "./stages.tsx";
import { STEP_COMPUTE_UNITS } from "./verifier.ts";

type Ctx = HoodContext<StarkData>;

const toyNote = (key: string) => STARK_TOY_NOTES.find((n) => n.key === key)?.text ?? "";

const hex = (h: string, n = 8) => `${h.slice(0, n)}…`;

/** The board's side and its cell count. */
function board(ctx: Ctx): { side: number; cells: number } {
  const side = ctx.input.boxSide * ctx.input.boxSide;
  return { side, cells: side * side };
}

// ---------------------------------------------------------------- honesty

const TOY: HonestyLabel = { kind: "toy" };
const DRAWN: HonestyLabel = { kind: "drawn" };
const SEED: HonestyLabel = { kind: "fixed-seed", seed: STARK_HIDING_SEED };
const SHARE: HonestyLabel = {
  kind: "placeholder",
  text: "this stage's share of the stub's proving time",
};
const STEP_COMPUTE: HonestyLabel = {
  kind: "placeholder",
  text: `${formatInteger(STEP_COMPUTE_UNITS)} compute units per step, the stub's average`,
};
const LIVE_STEP_COMPUTE: HonestyLabel = {
  kind: "placeholder",
  text: "the compute each step reports, from the stub",
};
const TOTAL_COMPUTE: HonestyLabel = {
  kind: "estimate",
  source: "spec 15.7",
  text: "about 9.4 million compute units in all, the target of an unfinished verifier",
};

/** A prover stage's labels: toy values in the lab, a placeholder share of a drawing in a live run. */
function proverHonesty(ctx: Ctx, salted: boolean): readonly HonestyLabel[] {
  if (ctx.mode === "live") return [DRAWN, SHARE];
  return salted ? [TOY, SEED] : [TOY];
}

/** A verification step's labels. */
function verifierHonesty(ctx: Ctx): readonly HonestyLabel[] {
  return ctx.mode === "live"
    ? [DRAWN, { kind: "stub" }, LIVE_STEP_COMPUTE, TOTAL_COMPUTE]
    : [TOY, STEP_COMPUTE, TOTAL_COMPUTE];
}

export const honesty = {
  statement: (ctx: Ctx): readonly HonestyLabel[] => (ctx.mode === "live" ? [DRAWN] : [TOY]),
  trace: (ctx: Ctx): readonly HonestyLabel[] =>
    ctx.mode === "live" ? [DRAWN] : [TOY, { kind: "simplified" }],
  lde: (ctx: Ctx) => proverHonesty(ctx, true),
  traceCommitment: (ctx: Ctx) => proverHonesty(ctx, true),
  quotient: (ctx: Ctx) => proverHonesty(ctx, true),
  outOfDomain: (ctx: Ctx) => proverHonesty(ctx, false),
  deep: (ctx: Ctx) => proverHonesty(ctx, false),
  fri: (ctx: Ctx) => proverHonesty(ctx, false),
  grinding: (ctx: Ctx) => proverHonesty(ctx, false),
  queries: (ctx: Ctx) => proverHonesty(ctx, true),
  proof: (ctx: Ctx): readonly HonestyLabel[] => [
    ...(ctx.mode === "live"
      ? [
          DRAWN,
          {
            kind: "placeholder" as const,
            text: `the stub's ${formatInteger(ctx.live?.proofBytes ?? STUB_PROOF_BYTES)} proof bytes, in the toy proof's proportions`,
          },
        ]
      : [TOY]),
    { kind: "estimate", source: "spec 15.4", text: "kilobytes to about a hundred kilobytes" },
  ],
  upload: (ctx: Ctx): readonly HonestyLabel[] =>
    ctx.mode === "live"
      ? [
          { kind: "stub" },
          {
            kind: "placeholder",
            text: `the stub's ${formatInteger(ctx.live?.proofBytes ?? STUB_PROOF_BYTES)} proof bytes`,
          },
        ]
      : [TOY, DRAWN],
  verify: verifierHonesty,
  finish: (ctx: Ctx): readonly HonestyLabel[] =>
    ctx.mode === "live" ? [{ kind: "stub" }] : [DRAWN],
};

// ---------------------------------------------------------------- summaries

/** The trace's first broken constraint, in words, or null. */
function brokenWords(ctx: Ctx): string | null {
  const r = shownRun(ctx)?.refusal;
  if (!r) return null;
  return `trace row ${r.row}, the cell at row ${r.cell.row + 1}, column ${r.cell.column + 1}, breaks “${r.constraint.label}”`;
}

/** The copied proof's parting challenges, in words, or null. */
function divergenceWords(ctx: Ctx): string | null {
  const run = shownRun(ctx);
  const d = run?.divergence;
  const zeta = d?.challenges.find((c) => c.symbol === "ζ");
  if (!run || !d || !zeta) return null;
  const ood = run.verification?.outOfDomain;
  const there = ood
    ? `, and there C(ζ) = ${ood.composition} while Q(ζ)·(ζ¹⁶ − 1) = ${ood.expected}`
    : "";
  return `the signer is wallet B, ${shortenAddress(run.statement.verifierWallet.address, 4)}, not wallet A, for which the proof was made: the transcripts part at the wallet, so ζ is ${zeta.verifier} instead of ${zeta.prover}${there}`;
}

export const summary = {
  trace(ctx: Ctx): string {
    const { cells } = board(ctx);
    const head =
      ctx.mode === "lab"
        ? `The execution trace is a table with one row per step: here one row per cell, ${cells} rows, holding the cell's value and running products for its row, column and box. Every row is checked: each value is 1 to 4, each given is kept, and each running product ends where only 1, 2, 3 and 4 lead.`
        : `The execution trace is a table with one row per step: one row per cell, ${formatInteger(cells)} rows, with the columns the constraints need. Every row is checked: each value is in range, each given is kept, and each row, column and box holds every value once.`;
    const broken = brokenWords(ctx);
    if (broken)
      return `${head} Building it, the prover finds that ${broken}. No valid trace exists, so no valid proof can be made.`;
    if (ctx.outcome.failure === "wrong-solution" && ctx.outcome.failedStage === "trace")
      return `${head} The prover stops at the first constraint the solution breaks. This solution has no valid witness, so no valid proof can exist.`;
    return head;
  },
  lde(ctx: Ctx): string {
    const run = shownRun(ctx);
    return run
      ? `Each column becomes the polynomial through its ${STARK_PARAMS.traceLength} values, evaluated on ${STARK_PARAMS.ldeSize} points of a coset that misses the trace's points: the low-degree extension, ${STARK_PARAMS.blowup} times larger. Each extended row gets a salt, standing in for the hiding mode's randomness.`
      : "Each column becomes the polynomial through its values, evaluated on a domain four times larger that misses the trace's points: the low-degree extension. In hiding mode the rows also carry randomness.";
  },
  traceCommitment(ctx: Ctx): string {
    const n = shownRun(ctx) ? `${STARK_PARAMS.ldeSize} extended rows` : "extended rows";
    return `The ${n}, each with its salt, become the leaves of a Merkle tree; pairs are hashed up to one root. The root is the commitment: absorbed into the transcript, it fixes the trace before any challenge is drawn.`;
  },
  quotient(ctx: Ctx): string {
    const q = shownRun(ctx)?.prover?.quotient;
    const degrees = q
      ? ` Here C has degree ${q.composition.degree} and Q ${q.quotient.degree}.`
      : "";
    return `The constraints are combined with powers of a challenge α into one composition polynomial C. Where every constraint holds, C is zero on the trace's points, so it divides by x¹⁶ − 1, the polynomial that is zero there: the quotient Q exists only for a valid trace.${degrees} Q is split into parts and committed like the trace.`;
  },
  outOfDomain(): string {
    return "The transcript draws a point ζ outside both domains. The prover evaluates every committed polynomial there, and at the shifted points the constraints read, so the verifier can check C(ζ) = Q(ζ)·(ζ¹⁶ − 1) from these values alone.";
  },
  deep(): string {
    return "FRI starts here: each opened value is tied to its commitment by the quotient (f(x) − f(ζ)) / (x − ζ), and the quotients are summed with powers of λ into one polynomial D. Were a value wrong, its quotient would not be a polynomial, and FRI would catch it.";
  },
  fri(ctx: Ctx): string {
    const f = shownRun(ctx)?.prover?.fri;
    const end = f
      ? ` After ${f.rounds.length} rounds, ${f.final.values.length} values remain, all ${f.final.constant}: a constant, of degree 0.`
      : " It ends in a small final polynomial.";
    return `D is folded in half round after round: the values at x and −x combine, with a new challenge β, into one value of a polynomial of half the degree on half the points. Each round is committed with a Merkle tree before its β is drawn.${end}`;
  },
  grinding(): string {
    return `Before the query positions are drawn, the prover searches for a nonce whose hash with the transcript starts with ${STARK_PARAMS.grindingBits} zero bits. It costs the prover about ${2 ** STARK_PARAMS.grindingBits} tries and the verifier one hash, and makes fishing for lucky queries expensive.`;
  },
  queries(ctx: Ctx): string {
    const q = shownRun(ctx)?.prover?.challenges.queryPositions;
    const where = q ? ` (${q.join(", ")})` : "";
    return `The transcript draws ${STARK_PARAMS.queries} query positions${where}. At each, the prover opens the extended trace's row, the quotient's row and the pair in every FRI round, each with its Merkle path up to the committed root.`;
  },
  proof(ctx: Ctx): string {
    const run = shownRun(ctx);
    const size = run?.proof
      ? `The toy proof is ${formatInteger(run.proof.size)} bytes, ${formatInteger(run.proof.anatomy.queryOpenings.paths)} of them path hashes.`
      : ctx.mode === "live"
        ? `The stub sends ${formatInteger(ctx.live?.proofBytes ?? STUB_PROOF_BYTES)} placeholder bytes; the parts are drawn in the toy proof's proportions.`
        : "";
    return `The proof is the commitments, the out-of-domain values, the FRI roots, the final layer, the grinding nonce and the query openings with their Merkle paths. The paths are most of it. ${size}`.trim();
  },
  upload(ctx: Ctx): string {
    const run = shownRun(ctx);
    const bytes = run?.proof?.size ?? ctx.live?.proofBytes ?? STUB_PROOF_BYTES;
    const chunk = run?.upload?.chunkBytes ?? STUB_CHUNK_BYTES;
    const count = Math.ceil(bytes / chunk);
    return `A transaction may hold 1,232 bytes, so the proof goes up in chunks of ${formatInteger(chunk)} bytes to a buffer account bound to the signer, one transaction each: ${formatInteger(bytes)} bytes take ${count}.`;
  },
  verifyTranscript(ctx: Ctx): string {
    const head =
      "The first verification transaction replays the transcript from the public inputs, the givens and the signer's wallet, and the proof's commitments, so it draws the prover's challenges. It checks C(ζ) = Q(ζ)·(ζ¹⁶ − 1) at the out-of-domain point, then the grinding.";
    const copied = divergenceWords(ctx);
    if (copied) return `${head} Here ${copied}.`;
    if (ctx.mode === "live" && ctx.input.variation === "copied-proof")
      return `${head} The proof was not made for these public inputs, so the challenges differ and the check fails.`;
    return head;
  },
  verifyQueries(): string {
    return `Steps 2 to ${STUB_VERIFY_STEPS - 1}, one transaction each, check the ${STARK_PARAMS.queries} queries layer by layer: the trace's and the quotient's rows and paths, D(x) against FRI round 0, then each FRI round's pairs, paths and folds.`;
  },
  verifyFinal(ctx: Ctx): string {
    const f = shownRun(ctx)?.prover?.fri.final;
    return `The last step folds round 3 into the final layer and checks that its values are one constant, so the final polynomial has degree below 1${f ? `: all ${f.values.length} are ${f.constant}` : ""}.`;
  },
  finish(): string {
    return "Once every step has passed, the final transaction records the winner and pays one prize from the vault through the program's settlement routine.";
  },
};

// ---------------------------------------------------------------- facts

const liveStep = (ctx: Ctx, index: number) =>
  ctx.live?.proof?.verifySteps.find((s) => s.index === index) ?? null;

export const facts = {
  trace(ctx: Ctx): readonly StageFact[] {
    const run = shownRun(ctx);
    if (!run) return [{ label: "Rows", value: formatInteger(board(ctx).cells) }];
    const t = run.trace;
    const out: StageFact[] = [
      { label: "Rows", value: String(t.rows.length) },
      { label: "Columns", value: t.columns.map((c) => c.symbol).join(", ") },
      { label: "Constraints", value: String(t.constraints.length) },
      { label: "Fixed challenge", value: `γ = ${t.permutation.gamma}` },
    ];
    const r = run.refusal;
    if (r) out.push({ label: "Breaks", value: `row ${r.row}: ${r.constraint.label}` });
    else out.push({ label: "Checks", value: `${t.checks.length}, all hold` });
    return out;
  },
  lde(ctx: Ctx): readonly StageFact[] {
    const lde = shownRun(ctx)?.prover?.lde;
    if (!lde) return [{ label: "Blowup", value: "4" }];
    return [
      { label: "Trace points", value: `${lde.traceDomain.size}, ω = ${lde.traceDomain.generator}` },
      {
        label: "Extension",
        value: `${lde.ldeDomain.size}, ${lde.ldeDomain.shift}·⟨${lde.ldeDomain.generator}⟩`,
      },
      { label: "Blowup", value: String(STARK_PARAMS.blowup) },
      { label: "Field", value: `mod ${STARK_PARAMS.prime}` },
    ];
  },
  traceCommitment(ctx: Ctx): readonly StageFact[] {
    const tree = shownRun(ctx)?.prover?.traceCommitment;
    if (!tree) return [{ label: "Hash", value: "drawn" }];
    return [
      { label: "Leaves", value: String(tree.leaves.length) },
      { label: "Salt per leaf", value: `${STARK_PARAMS.saltBytes} B` },
      { label: "Hash", value: STARK_PARAMS.hash },
      { label: "Root", value: hex(tree.root) },
    ];
  },
  quotient(ctx: Ctx): readonly StageFact[] {
    const q = shownRun(ctx)?.prover?.quotient;
    if (!q) return [];
    return [
      { label: "Challenge", value: `α = ${q.alpha}` },
      { label: "Degrees", value: `C ${q.composition.degree}, Q ${q.quotient.degree}` },
      { label: "Parts", value: q.chunks.map((c) => c.symbol).join(", ") },
      { label: "Root", value: hex(q.tree.root) },
    ];
  },
  outOfDomain(ctx: Ctx): readonly StageFact[] {
    const o = shownRun(ctx)?.prover?.outOfDomain;
    if (!o) return [];
    return [
      { label: "Point", value: `ζ = ${o.zeta}` },
      { label: "Values opened", value: String(o.check.values.length) },
      { label: "Composition", value: `C(ζ) = ${o.check.composition}` },
      { label: "Quotient side", value: `Q(ζ)·(ζ¹⁶ − 1) = ${o.check.expected}` },
    ];
  },
  deep(ctx: Ctx): readonly StageFact[] {
    const d = shownRun(ctx)?.prover?.deep;
    if (!d) return [];
    return [
      { label: "Challenge", value: `λ = ${d.lambda}` },
      { label: "Terms", value: String(d.terms.length) },
      { label: "Degree", value: `D ${d.polynomial.degree}, below ${d.polynomial.degreeBound}` },
    ];
  },
  fri(ctx: Ctx): readonly StageFact[] {
    const f = shownRun(ctx)?.prover?.fri;
    if (!f) return [];
    return [
      {
        label: "Sizes",
        value: [...f.rounds.map((r) => r.values.length), f.final.values.length].join(" → "),
      },
      { label: "Challenges", value: `β = ${f.rounds.map((r) => r.beta).join(", ")}` },
      { label: "Final", value: `${f.final.constant}, degree ${f.final.degree}` },
    ];
  },
  grinding(ctx: Ctx): readonly StageFact[] {
    const g = shownRun(ctx)?.prover?.grinding;
    if (!g) return [{ label: "Bits", value: String(STARK_PARAMS.grindingBits) }];
    return [
      { label: "Bits", value: String(g.bits) },
      { label: "Nonce", value: String(g.nonce) },
      { label: "Attempts", value: formatInteger(g.attempts) },
      { label: "Hash", value: hex(g.hash) },
    ];
  },
  queries(ctx: Ctx): readonly StageFact[] {
    const run = shownRun(ctx);
    const q = run?.prover?.queries;
    if (!q) return [{ label: "Queries", value: String(STARK_PARAMS.queries) }];
    const depth = q[0]?.trace.path.siblings.length ?? 0;
    return [
      { label: "Positions", value: q.map((x) => x.position).join(", ") },
      { label: "Openings each", value: String(2 + (q[0]?.rounds.length ?? 0)) },
      { label: "Path length", value: `${depth} hashes` },
    ];
  },
  proof(ctx: Ctx): readonly StageFact[] {
    const run = shownRun(ctx);
    if (run?.proof) {
      const a = run.proof.anatomy;
      const part = (key: string) => a.parts.find((x) => x.key === key)?.bytes ?? 0;
      return [
        { label: "Proof", value: `${formatInteger(a.total)} B` },
        {
          label: "Commitments",
          value: `${formatInteger(part("commitments") + part("fri-roots"))} B`,
        },
        { label: "Evaluations", value: `${formatInteger(part("evaluations"))} B` },
        { label: "Openings", value: `${formatInteger(part("query-openings"))} B` },
      ];
    }
    if (ctx.mode === "live")
      return [
        {
          label: "Stub's proof",
          value: `${formatInteger(ctx.live?.proofBytes ?? STUB_PROOF_BYTES)} B`,
        },
      ];
    return [];
  },
  upload(ctx: Ctx): readonly StageFact[] {
    const run = shownRun(ctx);
    if (run?.upload && run.proof)
      return [
        { label: "Proof", value: `${formatInteger(run.proof.size)} B` },
        { label: "Chunk", value: `${formatInteger(run.upload.chunkBytes)} B` },
        { label: "Transactions", value: String(run.upload.chunks.length) },
      ];
    if (ctx.mode !== "live") return [];
    const chunks = ctx.live?.chunks;
    return [
      { label: "Proof", value: `${formatInteger(ctx.live?.proofBytes ?? STUB_PROOF_BYTES)} B` },
      { label: "Chunk", value: `${formatInteger(STUB_CHUNK_BYTES)} B` },
      {
        label: "Confirmed",
        value: chunks ? `${chunks.confirmed} of ${chunks.total}` : "none yet",
      },
    ];
  },
  verifyTranscript(ctx: Ctx): readonly StageFact[] {
    const run = shownRun(ctx);
    const ood = run?.verification?.outOfDomain;
    const compute = {
      label: "Compute, per step",
      value: `${formatInteger(STEP_COMPUTE_UNITS)} CU`,
    };
    if (ood)
      return [
        { label: "Point", value: `ζ = ${ood.zeta}` },
        { label: "Composition", value: `C(ζ) = ${ood.composition}` },
        { label: "Quotient side", value: `Q(ζ)·(ζ¹⁶ − 1) = ${ood.expected}` },
        compute,
      ];
    if (ctx.mode !== "live") return [];
    return liveStepFacts(ctx, [0]);
  },
  verifyQueries(ctx: Ctx): readonly StageFact[] {
    const run = shownRun(ctx);
    const steps = Array.from({ length: STUB_VERIFY_STEPS - 2 }, (_, k) => k + 1);
    if (run?.verification) {
      const checks = steps.flatMap((i) => run.verification?.steps[i]?.checks ?? []);
      return [
        { label: "Transactions", value: String(steps.length) },
        { label: "Queries", value: String(run.verification.queries.length) },
        { label: "Checks", value: String(checks.length) },
        { label: "Compute, per step", value: `${formatInteger(STEP_COMPUTE_UNITS)} CU` },
      ];
    }
    if (ctx.mode !== "live") return [];
    return liveStepFacts(ctx, steps);
  },
  verifyFinal(ctx: Ctx): readonly StageFact[] {
    const run = shownRun(ctx);
    const f = run?.prover?.fri.final;
    if (f && run?.verification)
      return [
        { label: "Final layer", value: f.values.join(", ") },
        { label: "Degree", value: String(f.degree) },
        { label: "Compute", value: `${formatInteger(STEP_COMPUTE_UNITS)} CU` },
      ];
    if (ctx.mode !== "live") return [];
    return liveStepFacts(ctx, [(ctx.live?.verifySteps?.total ?? STUB_VERIFY_STEPS) - 1]);
  },
  finish(ctx: Ctx): readonly StageFact[] {
    if (ctx.mode !== "live" || ctx.live?.txBytes == null) return [];
    return [
      {
        label: "Transaction",
        value: `${formatInteger(ctx.live.txBytes)} of ${formatInteger(ctx.live.txMaxBytes ?? 1_232)} B`,
      },
    ];
  },
};

/** A live run's steps: how many are confirmed and the compute the stub reported. */
function liveStepFacts(ctx: Ctx, indices: readonly number[]): StageFact[] {
  const seen = indices.map((i) => liveStep(ctx, i));
  const confirmed = seen.filter((s) => s?.stage === "confirmed").length;
  const units = seen.reduce((a, s) => a + (s?.computeUnits ?? 0), 0);
  const out: StageFact[] = [
    {
      label: indices.length === 1 ? "Step" : "Steps",
      value:
        indices.length === 1
          ? `${(indices[0] ?? 0) + 1} of ${ctx.live?.verifySteps?.total ?? STUB_VERIFY_STEPS}`
          : `${(indices[0] ?? 0) + 1} to ${(indices[indices.length - 1] ?? 0) + 1}`,
    },
    { label: "Confirmed", value: `${confirmed} of ${indices.length}` },
  ];
  if (units > 0) out.push({ label: "Stub's compute", value: `${formatInteger(units)} CU` });
  out.push({ label: "Limit per step", value: `${formatInteger(VERIFY_STEP_COMPUTE_LIMIT)} CU` });
  return out;
}

// ---------------------------------------------------------------- notes

/** Lab notes: the toy simplifications each stage meets, one sentence or two each. */
export const notes = {
  trace: (ctx: Ctx): readonly string[] => (ctx.mode === "lab" ? [toyNote("permutation")] : []),
  lde: (ctx: Ctx): readonly string[] => (ctx.mode === "lab" ? [toyNote("field")] : []),
  traceCommitment: (ctx: Ctx): readonly string[] =>
    ctx.mode === "lab" ? [toyNote("hiding"), toyNote("hash")] : [],
  outOfDomain: (ctx: Ctx): readonly string[] => (ctx.mode === "lab" ? [toyNote("challenges")] : []),
  queries: (ctx: Ctx): readonly string[] => (ctx.mode === "lab" ? [toyNote("sizes")] : []),
  proof: (ctx: Ctx): readonly string[] => (ctx.mode === "lab" ? [toyNote("openings")] : []),
  verifyTranscript: (ctx: Ctx): readonly string[] =>
    ctx.mode === "lab" ? [toyNote("wallet")] : [],
};

// ---------------------------------------------------------------- failures

/** Why a lab variation fails, for the verdict. */
export function starkFailureReason(failure: "wrong-solution" | "copied-proof", ctx: Ctx): string {
  if (failure === "wrong-solution") {
    const broken = brokenWords(ctx);
    if (!broken) return NO_WITNESS_REASON;
    const words = broken.charAt(0).toUpperCase() + broken.slice(1);
    return `${words}. ${NO_WITNESS_REASON}`;
  }
  const copied = divergenceWords(ctx);
  const head =
    "The out-of-domain check fails at step 1: the program builds the public inputs from the wallet that sends the proof";
  return copied ? `${head}, and ${copied}.` : `${head}, and the proof was made for another wallet.`;
}
