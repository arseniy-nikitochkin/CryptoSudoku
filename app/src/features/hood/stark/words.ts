/**
 * The STARK track's words: each stage's summary in plain words, the values
 * listed beside its drawing, its notes and its honesty labels. The lab's
 * values come from the toy run; a live run's from its transactions, and none
 * of them is a value of its proof.
 */

import { MAX_COMPUTE_UNITS_PER_TRANSACTION } from "../../../chain/program.ts";
import { STARK_SUBMIT_UNITS } from "../../../chain/schemes.ts";
import { formatInteger, shortenAddress } from "../../../lib/format.ts";
import type { HonestyLabel, HoodContext, StageFact } from "../model.ts";
import { NO_WITNESS_REASON } from "../model.ts";
import { PART_BYTES, TYPICAL_PROOF_BYTES } from "./drawings/props.ts";
import { STARK_HIDING_SEED, STARK_PARAMS, STARK_TOY_NOTES } from "./params.ts";
import { type StarkData, shownRun } from "./stages.tsx";
import type { CheckGroupIndex } from "./titles.ts";

type Ctx = HoodContext<StarkData>;

const toyNote = (key: string) => STARK_TOY_NOTES.find((n) => n.key === key)?.text ?? "";

const hex = (h: string, n = 8) => `${h.slice(0, n)}…`;

/** What the scheme itself uses (spec 15.17), where the lab's toy uses smaller numbers. */
const SCHEME = { columns: 16, rows: 64, blowup: 64, queries: 22, grindingBits: 16 } as const;

/** The sizes a stage's words name: the toy's in the lab, the scheme's in a live run. */
const sizes = (ctx: Ctx) => (ctx.mode === "lab" ? STARK_PARAMS : SCHEME);

/** What the words of a live run say of the scheme where its drawing keeps the lab's toy STARK. */
const LIVE_NOTES = {
  trace: `The drawing shows the lab's table, with one row per cell. The real one has ${SCHEME.columns} columns, one per cell, and ${SCHEME.rows} rows that each hold the whole solution.`,
  lde: `The drawing goes to 4 times as many points. The real proof goes to ${SCHEME.blowup} times as many.`,
  quotient: "The 16 in the drawing's formulas is the lab's number of rows.",
  fri: "The drawing folds in half, four times. The real proof folds by 8, by 8 and by 2.",
  grinding: `The drawing asks for ${STARK_PARAMS.grindingBits} zero bits. The real proof needs ${SCHEME.grindingBits}.`,
  queries: `The drawing shows ${STARK_PARAMS.queries} queries. The real proof answers ${SCHEME.queries}.`,
} as const;

/** The board's side and its cell count. */
function board(ctx: Ctx): { side: number; cells: number } {
  const side = ctx.input.boxSide * ctx.input.boxSide;
  return { side, cells: side * side };
}

// ---------------------------------------------------------------- honesty

const TOY: HonestyLabel = { kind: "toy" };
const DRAWN: HonestyLabel = { kind: "drawn" };
const SEED: HonestyLabel = { kind: "fixed-seed", seed: STARK_HIDING_SEED };
const STUB: HonestyLabel = { kind: "stub" };
const SHARE: HonestyLabel = {
  kind: "placeholder",
  text: "this stage's share of the proving time",
};
/** The whole transaction that checks the proof, as measured (spec 15.17, `docs/compute.md`). */
const COMPUTE: HonestyLabel = {
  kind: "measured",
  text: `about ${formatInteger(Math.round(STARK_SUBMIT_UNITS.sol / 1_000) * 1_000)} compute units for the whole transaction, on the devnet build. It changes a little with each proof.`,
};

/** A prover stage's labels: toy values in the lab, a placeholder share of a drawing in a live run. */
function proverHonesty(ctx: Ctx, salted: boolean): readonly HonestyLabel[] {
  if (ctx.mode === "live") return [DRAWN, SHARE];
  return salted ? [TOY, SEED] : [TOY];
}

/** The labels of a group of the verifier's checks. */
function verifierHonesty(ctx: Ctx): readonly HonestyLabel[] {
  if (ctx.mode === "lab") return [TOY, COMPUTE];
  return ctx.live?.stub ? [DRAWN, STUB, COMPUTE] : [DRAWN];
}

/** A live run's proof bytes, as they are labelled: random ones from a stub, or the real ones. */
function liveBytes(ctx: Ctx): readonly HonestyLabel[] {
  if (!ctx.live?.stub) return [];
  return [
    STUB,
    {
      kind: "placeholder",
      text: `the stub's ${formatInteger(ctx.live.proofBytes ?? TYPICAL_PROOF_BYTES)} random bytes, the size measured for a typical proof`,
    },
  ];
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
  proof: (ctx: Ctx): readonly HonestyLabel[] =>
    ctx.mode === "live"
      ? [
          DRAWN,
          ...liveBytes(ctx),
          { kind: "placeholder", text: "how the bytes divide, taken from the toy proof" },
        ]
      : [
          TOY,
          {
            kind: "measured",
            text: `${formatInteger(TYPICAL_PROOF_BYTES)} bytes for a typical real proof`,
          },
        ],
  upload: (ctx: Ctx): readonly HonestyLabel[] =>
    ctx.mode === "live" ? liveBytes(ctx) : [TOY, DRAWN],
  verify: verifierHonesty,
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
  return `wallet B, ${shortenAddress(run.statement.verifierWallet.address, 4)}, signed, but the proof was made for wallet A. The wallet is hashed into the transcript at its start, so the program draws ζ = ${zeta.verifier} where the browser drew ${zeta.prover}${there}`;
}

export const summary = {
  trace(ctx: Ctx): string {
    const { cells } = board(ctx);
    const head =
      ctx.mode === "lab"
        ? `A STARK starts from a table called the execution trace, with one row per step. Here a step is one cell, so there are ${cells} rows. Each row holds the cell's value and three running products, for its row, column and box. The dots mark the constraints, the rules checked on each row: the value is 1 to 4, a given is kept, and each product ends at the one result that only 1, 2, 3 and 4 can give.`
        : "A STARK starts from a table called the execution trace. Every row is checked against the constraints, the rules it must obey: each value is in range, each given is kept, and each row, column and box of the board holds every value once. Only a correct solution passes them all.";
    const broken = brokenWords(ctx);
    if (broken)
      return `${head} While building it, the browser finds that ${broken}. No valid trace exists, so no valid proof can be made.`;
    if (ctx.outcome.failure === "wrong-solution" && ctx.outcome.failedStage === "trace")
      return `${head} The browser stops at the first rule the solution breaks. A proof is built from a witness, here a trace that passes every check. This solution has no valid witness, so no valid proof can exist.`;
    return head;
  },
  lde(ctx: Ctx): string {
    const run = shownRun(ctx);
    return run
      ? `Each column of the trace becomes a curve, a polynomial, through its ${STARK_PARAMS.traceLength} values. Its degree, roughly how often it can bend, stays below ${STARK_PARAMS.traceLength}. The browser then reads it at ${STARK_PARAMS.ldeSize} new points, ${STARK_PARAMS.blowup} times as many. This stretching is the low-degree extension. It spreads the data out, so that one wrong value would show up almost everywhere. Each stretched row also gets a salt, a few bytes that stand in for the hiding mode's randomness.`
      : `Each column of the trace becomes a curve, a polynomial, through its values. Its degree, roughly how often it can bend, stays low. The browser then reads it at ${SCHEME.blowup} times as many new points. This stretching is the low-degree extension. It spreads the data out, so that one wrong value would show up almost everywhere. In hiding mode the rows also carry randomness.`;
  },
  traceCommitment(ctx: Ctx): string {
    const n = shownRun(ctx) ? `${STARK_PARAMS.ldeSize} extended rows` : "extended rows";
    return `The browser now locks the table in. The ${n}, each with its salt, are hashed in pairs, level by level, up to a single hash: the root of a Merkle tree. That root is the commitment. It goes into the transcript, so the browser cannot change the table after it has seen any challenge.`;
  },
  quotient(ctx: Ctx): string {
    const q = shownRun(ctx)?.prover?.quotient;
    const degrees = q
      ? ` Here C has degree ${q.composition.degree} and Q ${q.quotient.degree}.`
      : "";
    const points = q
      ? "x¹⁶ − 1, a curve that is zero at exactly those points"
      : "the curve that is zero at exactly those points";
    return `All the rules are merged into one curve, the composition polynomial C, using a random number α. If every rule holds on every row, C is zero at each of the trace's points. Then it divides evenly by ${points}. The result, the quotient Q, exists only for a valid trace.${degrees} Q is cut into parts and committed with a Merkle tree, like the trace.`;
  },
  outOfDomain(ctx: Ctx): string {
    if (!shownRun(ctx))
      return "The transcript draws a random point, ζ, that is none of the points used so far: it is out of domain. The browser reads every committed curve there and writes the values down. With them the program can test at one random point that C really is Q times the curve that is zero on the trace. A wrong trace would almost surely fail that test.";
    return "The transcript draws a random point, ζ, that is none of the points used so far: it is out of domain. The browser reads every committed curve there and writes the values down. With them the program can test the key equation, C(ζ) = Q(ζ)·(ζ¹⁶ − 1), at one random point. In a real, far larger field, a wrong trace would almost surely fail it.";
  },
  deep(): string {
    return "The values from the last stage are only claims. To pin them down, each claim is turned into a small division, and all of them are added into one curve, D, weighted by a random number λ: the DEEP composition. If every claim is true, D is a simple curve of low degree. If one is false, it is not. The next stage, FRI, tests exactly that.";
  },
  fri(ctx: Ctx): string {
    const f = shownRun(ctx)?.prover?.fri;
    if (!f)
      return "FRI shows that D is a simple curve by folding it. Each round takes the values in small groups and merges each group into one value, with a fresh random number β. That shrinks the list of values and the curve's degree by the same factor. Each round is committed with a Merkle tree before its β is drawn. Only a curve of low degree ends as a single constant.";
    return `FRI shows that D is a simple curve by folding it. Each round pairs up the values and merges every pair into one, with a fresh random number β. That halves the number of values and the curve's degree. Each round is committed with a Merkle tree before its β is drawn. After ${f.rounds.length} rounds, ${f.final.values.length} values are left, all ${f.final.constant}: a constant. Only a curve of low degree folds down to one.`;
  },
  grinding(ctx: Ctx): string {
    const bits = sizes(ctx).grindingBits;
    const target =
      ctx.mode === "lab"
        ? `the hash of the transcript and the nonce starts with ${bits} zero bits`
        : `the number that the transcript gives with it ends in ${bits} zero bits`;
    return `A small proof of work. The browser tries one number after another, called a nonce, until ${target}. That takes about ${formatInteger(2 ** bits)} tries, and the program checks it with one hash. It makes it costly to retry a false proof until the queries, drawn next, happen to miss the fault.`;
  },
  queries(ctx: Ctx): string {
    const q = shownRun(ctx)?.prover?.challenges.queryPositions;
    const where = q ? ` (${q.join(", ")})` : "";
    return `Now the spot checks, called queries. The transcript draws ${sizes(ctx).queries} random query positions${where}. At each one the browser opens what it committed there: the extended trace's row, the quotient's row and ${ctx.mode === "lab" ? "a pair" : "a group"} of values from every FRI round. Each comes with its Merkle path, the hashes that link it to the committed root.`;
  },
  proof(ctx: Ctx): string {
    const run = shownRun(ctx);
    const size = run?.proof
      ? `This toy proof is ${formatInteger(run.proof.size)} bytes, and ${formatInteger(run.proof.anatomy.queryOpenings.paths)} of them are path hashes.`
      : ctx.mode === "live"
        ? `This run's proof has ${formatInteger(ctx.live?.proofBytes ?? TYPICAL_PROOF_BYTES)} bytes, drawn in the toy proof's proportions.`
        : "";
    return `Everything the browser sends, in order: the commitments (${run ? "two " : ""}Merkle roots), the evaluations at the out-of-domain point, the FRI roots and the final layer (the final polynomial's values), the grinding nonce, and the query openings with their Merkle paths. The paths take most of the space. ${size}`.trim();
  },
  upload(ctx: Ctx): string {
    const run = shownRun(ctx);
    const bytes = run?.proof?.size ?? ctx.live?.proofBytes ?? TYPICAL_PROOF_BYTES;
    const chunk = run?.upload?.chunkBytes ?? PART_BYTES;
    const count = Math.ceil(bytes / chunk);
    return `A STARK proof is too large for one transaction, which holds at most 1,232 bytes. So it is cut into parts of at most ${formatInteger(chunk)} bytes. Each part travels in its own transaction and is written into an upload account, an account that belongs to this solver and this bounty. ${formatInteger(bytes)} bytes take ${count} transactions. The account needs a deposit, which comes back when it is closed.`;
  },
  verifyTranscript(ctx: Ctx): string {
    const equation = shownRun(ctx) ? ", C(ζ) = Q(ζ)·(ζ¹⁶ − 1)," : " between C and Q";
    const head = `One transaction now checks the whole proof. The program starts by replaying the transcript from the public inputs, the givens and the signer's wallet, and the proof's commitments. That gives it the challenges the browser drew. It then checks the key equation${equation} at the out-of-domain point.`;
    const copied = divergenceWords(ctx);
    if (copied) return `${head} Here ${copied}.`;
    if (ctx.mode === "live" && ctx.input.variation === "copied-proof")
      return `${head} The proof was not made for these public inputs, so the challenges differ and the check fails.`;
    return head;
  },
  verifyGrinding(): string {
    return "The browser had to try many nonces to find one that works. The program checks it with a single hash: the hash of the transcript and the nonce must give enough zero bits. Only then does it draw the query positions.";
  },
  verifyFolds(ctx: Ctx): string {
    const f = shownRun(ctx)?.prover?.fri.final;
    const queries = shownRun(ctx) ? `each of the ${STARK_PARAMS.queries} queries` : "each query";
    return `For ${queries}, the program works out D from the opened rows. Then it repeats every fold: the values opened in one round must fold into the value opened in the next. The last fold must lie on the final polynomial${f ? `, here the constant ${f.constant}` : ""}. Only a curve of low degree ends there. This is what convinces the program that the values claimed at ζ were true.`;
  },
  verifyPaths(): string {
    return "So far the program has trusted that the opened values are the ones the browser committed to. Now it checks that. It hashes every opened row and pair, then goes up its Merkle path, hash by hash, and must arrive at the committed root. If every path does, the proof is accepted, and the same transaction records the winner and pays the prize.";
  },
};

// ---------------------------------------------------------------- facts

/**
 * The compute of the whole transaction: what a devnet run used, else the figure measured on the
 * devnet build, which the simulation and the lab show.
 */
function computeFacts(ctx: Ctx): readonly StageFact[] {
  const units = ctx.live?.computeUnits ?? null;
  const limit: StageFact = {
    label: "Limit per transaction",
    value: `${formatInteger(MAX_COMPUTE_UNITS_PER_TRANSACTION)} CU`,
  };
  if (ctx.mode === "live" && !ctx.live?.stub)
    return units === null
      ? [limit]
      : [{ label: "Compute used, whole transaction", value: `${formatInteger(units)} CU` }, limit];
  return [
    {
      label: units === null ? "Compute, measured on the devnet build" : "Compute in the simulation",
      value: `${formatInteger(units ?? STARK_SUBMIT_UNITS.sol)} CU`,
    },
    limit,
  ];
}

/** How many checks the toy's verifier made in a group. */
const checkCount = (ctx: Ctx, group: CheckGroupIndex): readonly StageFact[] => {
  const g = shownRun(ctx)?.verification?.groups[group];
  return g ? [{ label: "Checks", value: String(g.checks.length) }] : [];
};

export const facts = {
  trace(ctx: Ctx): readonly StageFact[] {
    const run = shownRun(ctx);
    if (!run)
      return [
        { label: "Rows", value: String(SCHEME.rows) },
        { label: "Columns", value: String(SCHEME.columns) },
      ];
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
    if (!lde) return [{ label: "Blowup", value: String(sizes(ctx).blowup) }];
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
    if (!tree) return [{ label: "Hash", value: "SHA-256" }];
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
    if (!g) return [{ label: "Bits", value: String(sizes(ctx).grindingBits) }];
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
    if (!q) return [{ label: "Queries", value: String(sizes(ctx).queries) }];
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
          label: "Proof",
          value: `${formatInteger(ctx.live?.proofBytes ?? TYPICAL_PROOF_BYTES)} B`,
        },
      ];
    return [];
  },
  upload(ctx: Ctx): readonly StageFact[] {
    const run = shownRun(ctx);
    if (run?.upload && run.proof)
      return [
        { label: "Proof", value: `${formatInteger(run.proof.size)} B` },
        { label: "Largest part", value: `${formatInteger(run.upload.chunkBytes)} B` },
        { label: "Transactions", value: String(run.upload.chunks.length) },
      ];
    if (ctx.mode !== "live") return [];
    const chunks = ctx.live?.chunks;
    return [
      { label: "Proof", value: `${formatInteger(ctx.live?.proofBytes ?? TYPICAL_PROOF_BYTES)} B` },
      { label: "Largest part", value: `${formatInteger(PART_BYTES)} B` },
      {
        label: "Confirmed",
        value: chunks ? `${chunks.confirmed} of ${chunks.total}` : "none yet",
      },
    ];
  },
  verifyTranscript(ctx: Ctx): readonly StageFact[] {
    const ood = shownRun(ctx)?.verification?.outOfDomain;
    return [
      ...(ood
        ? [
            { label: "Point", value: `ζ = ${ood.zeta}` },
            { label: "Composition", value: `C(ζ) = ${ood.composition}` },
            { label: "Quotient side", value: `Q(ζ)·(ζ¹⁶ − 1) = ${ood.expected}` },
          ]
        : []),
      ...computeFacts(ctx),
    ];
  },
  verifyGrinding(ctx: Ctx): readonly StageFact[] {
    const g = shownRun(ctx)?.prover?.grinding;
    return g
      ? [
          { label: "Nonce", value: String(g.nonce) },
          { label: "Zero bits needed", value: String(g.bits) },
        ]
      : [];
  },
  verifyFolds(ctx: Ctx): readonly StageFact[] {
    const f = shownRun(ctx)?.prover?.fri.final;
    return [
      ...checkCount(ctx, 2),
      ...(f
        ? [
            { label: "Final layer", value: f.values.join(", ") },
            { label: "Degree", value: String(f.degree) },
          ]
        : []),
    ];
  },
  verifyPaths(ctx: Ctx): readonly StageFact[] {
    return [...checkCount(ctx, 3), ...computeFacts(ctx)];
  },
};

// ---------------------------------------------------------------- notes

/** One stage's notes: the toy simplifications it meets in the lab, or how the scheme differs in a live run. */
const notesOf =
  (toys: readonly string[], live: readonly string[] = []) =>
  (ctx: Ctx): readonly string[] =>
    ctx.mode === "lab" ? toys.map(toyNote) : live;

/** The stages' notes, a few short sentences each. */
export const notes = {
  trace: notesOf(["permutation"], [LIVE_NOTES.trace]),
  lde: notesOf(["field"], [LIVE_NOTES.lde]),
  traceCommitment: notesOf(["hiding", "hash"]),
  quotient: notesOf([], [LIVE_NOTES.quotient]),
  outOfDomain: notesOf(["challenges"]),
  fri: notesOf([], [LIVE_NOTES.fri]),
  grinding: notesOf([], [LIVE_NOTES.grinding]),
  queries: notesOf(["sizes"], [LIVE_NOTES.queries]),
  proof: notesOf(["openings"]),
  verifyTranscript: notesOf(["wallet"]),
  verifyFolds: notesOf(["folding"]),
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
    "The out-of-domain check fails. The program builds the public inputs from the wallet that sends the proof";
  return copied
    ? `${head}. Here ${copied}.`
    : `${head}, and the proof was made for another wallet.`;
}
