/**
 * The PLONK track (spec 8, "Under the hood"): the statement; in the browser,
 * the gate table with its copy constraints and the five prover rounds, each
 * adding its output to the Fiat–Shamir transcript; the proof's commitments
 * and evaluations; inline delivery; on-chain, the transcript replayed with
 * the public inputs, the commitments combined and one check of two
 * pairings; the verdict. The rounds follow gnark's PLONK (spec 15.16).
 */

import { measuredFor, schemeByKey } from "../../../../chain/index.ts";
import { formatInteger } from "../../../../lib/format.ts";
import type { HonestyLabel, HoodContext, HoodStage, HoodTrack } from "../../model.ts";
import { inlineDeliveryStage } from "../../shared/delivery.tsx";
import { statementStage } from "../../shared/statement.tsx";
import { verdictStage } from "../../shared/verdict.tsx";
import {
  CombineDrawing,
  GatesDrawing,
  PairingDrawing,
  ProofDrawing,
  Round1Drawing,
  Round2Drawing,
  Round3Drawing,
  Round4Drawing,
  Round5Drawing,
  TranscriptDrawing,
} from "./drawings.tsx";
import { type PlonkData, plonkData, TOY_P } from "./math.ts";
import { brokenWords, describe, shownCycle, summary } from "./words.ts";

type Ctx = HoodContext<PlonkData>;

/** Labels for a round: the lab computes its field values and draws its points; a live run draws both. */
function round(ctx: Ctx): readonly HonestyLabel[] {
  return ctx.mode === "lab" ? [{ kind: "toy" }, { kind: "drawn" }] : [{ kind: "drawn" }];
}

const TRANSCRIPT_NOTE =
  "The lab hashes a shortened transcript over small toy numbers. A real gnark proof hashes with SHA-256 too, over the far larger numbers of BLS12-381's scalar field, and binds more values (spec 15.16).";

function labNotes(ctx: Ctx, notes: readonly string[]): readonly string[] {
  return ctx.mode === "lab" ? notes : [];
}

const gates: HoodStage<PlonkData> = {
  id: "gates",
  side: "prover",
  title: "Gate table and copy constraints",
  summary: summary.gates,
  describe: describe.gates,
  facts: (ctx) => {
    const d = ctx.data;
    const out = [
      { label: "Gates", value: formatInteger(d.rows) },
      ...(d.domain > d.rows
        ? [{ label: "Padded to", value: `${formatInteger(d.domain)} rows` }]
        : []),
      { label: "Wires", value: formatInteger(d.domain * 3) },
      { label: "Copy cycles", value: formatInteger(d.cycles.length) },
    ];
    const cycle = shownCycle(d);
    if (cycle && d.firstBroken === null)
      out.push({ label: "Highlighted", value: `${cycle.name}, ${cycle.positions.length} wires` });
    if (d.firstBroken !== null) out.push({ label: "Breaks", value: `gate ${d.firstBroken + 1}` });
    return out;
  },
  notes: (ctx) =>
    labNotes(ctx, [
      "The lab's shortcuts: a cell is 1 to 4 when (v−1)(v−2)·(v−3)(v−4) = 0. A row, column or box holds 1, 2, 3 and 4 when its values add up to 10 and multiply to 24. That only works on a 4x4 board. A real circuit uses other gates.",
    ]),
  honesty: (ctx) =>
    ctx.mode === "lab" ? [{ kind: "toy" }, { kind: "simplified" }] : [{ kind: "drawn" }],
  labMs: 7_600,
  Drawing: GatesDrawing,
};

const round1: HoodStage<PlonkData> = {
  id: "round-1",
  side: "prover",
  title: "Round 1 · Wire commitments",
  summary: summary.round1,
  describe: describe.round1,
  facts: (ctx) => [
    { label: "Commitments", value: "[a], [b], [c]" },
    // Non-breaking spaces keep each challenge on one line when the pair wraps.
    {
      label: "Draws",
      value: `γ\u00a0=\u00a0${ctx.data.prover.gamma}, β\u00a0=\u00a0${ctx.data.prover.beta}`,
    },
  ],
  notes: (ctx) => labNotes(ctx, [TRANSCRIPT_NOTE]),
  honesty: round,
  proveShare: 0.25,
  labMs: 6_400,
  Drawing: Round1Drawing,
};

const round2: HoodStage<PlonkData> = {
  id: "round-2",
  side: "prover",
  title: "Round 2 · Grand product z",
  summary: summary.round2,
  describe: describe.round2,
  facts: (ctx) => [
    { label: "Steps", value: formatInteger(ctx.data.z.length - 1) },
    { label: "z at the end", value: String(ctx.data.z[ctx.data.z.length - 1] ?? "") },
    { label: "Draws", value: `α = ${ctx.data.prover.alpha}` },
  ],
  notes: (ctx) =>
    labNotes(ctx, [
      `Computed in the toy field of ${formatInteger(TOY_P)} elements, with a domain of ${formatInteger(ctx.data.domain)} rows. Real proofs use far larger numbers.`,
    ]),
  honesty: round,
  proveShare: 0.2,
  labMs: 6_800,
  Drawing: Round2Drawing,
};

const round3: HoodStage<PlonkData> = {
  id: "round-3",
  side: "prover",
  title: "Round 3 · Quotient t",
  summary: summary.round3,
  describe: describe.round3,
  facts: (ctx) => [
    { label: "Parts", value: "t_lo, t_mid, t_hi" },
    { label: "Draws", value: `ζ = ${ctx.data.prover.zeta}` },
  ],
  honesty: (ctx) =>
    ctx.mode === "lab" ? [{ kind: "drawn" }, { kind: "toy" }] : [{ kind: "drawn" }],
  proveShare: 0.3,
  labMs: 6_800,
  Drawing: Round3Drawing,
};

const round4: HoodStage<PlonkData> = {
  id: "round-4",
  side: "prover",
  title: "Round 4 · Evaluations at ζ",
  summary: summary.round4,
  describe: describe.round4,
  facts: (ctx) => [
    { label: "Evaluations", value: "6" },
    { label: "Draws", value: `v = ${ctx.data.prover.v}` },
  ],
  honesty: round,
  proveShare: 0.1,
  labMs: 5_800,
  Drawing: Round4Drawing,
};

const round5: HoodStage<PlonkData> = {
  id: "round-5",
  side: "prover",
  title: "Round 5 · Opening proofs",
  summary: summary.round5,
  describe: describe.round5,
  facts: () => [{ label: "Openings", value: "[W_ζ], [W_ζω]" }],
  honesty: (ctx) => (ctx.mode === "lab" ? [{ kind: "drawn" }] : [{ kind: "drawn" }]),
  proveShare: 0.15,
  labMs: 5_800,
  Drawing: Round5Drawing,
};

const proof: HoodStage<PlonkData> = {
  id: "proof",
  side: "proof",
  title: "Commitments and evaluations",
  summary: summary.proof,
  describe: describe.proof,
  facts: () => [
    { label: "Curve points", value: "9 × 48 B" },
    { label: "Evaluations", value: "6 × 32 B" },
    { label: "Proof", value: "624 B" },
  ],
  notes: () => [
    "Every proof the program takes has 624 bytes, with each point compressed to 48 (spec 15.16). Uncompressed it would be 1,056.",
  ],
  honesty: () => [
    { kind: "drawn" },
    { kind: "measured", text: "624 bytes, the size of every proof (spec 15.16)" },
  ],
  labMs: 6_200,
  Drawing: ProofDrawing,
};

const delivery: HoodStage<PlonkData> = {
  ...inlineDeliveryStage<PlonkData>(() => 624),
  notes: () => [
    "The largest PLONK transaction, which also creates a token account and has a separate fee payer, takes 1,221 of the 1,232 bytes (spec 15.16).",
  ],
};

const transcript: HoodStage<PlonkData> = {
  id: "transcript",
  side: "verifier",
  title: "Transcript replayed",
  summary: summary.transcript,
  describe: describe.transcript,
  facts: (ctx) => [
    { label: "Public inputs", value: formatInteger(ctx.data.publicInputs.length) },
    { label: "Challenges", value: "γ, β, α, ζ, v, u" },
    { label: "Public inputs at the point", value: `PI(ζ) = ${ctx.data.atZeta.verifier.pi}` },
  ],
  notes: (ctx) => labNotes(ctx, [TRANSCRIPT_NOTE]),
  honesty: round,
  labMs: 6_400,
  Drawing: TranscriptDrawing,
};

const combine: HoodStage<PlonkData> = {
  id: "combine",
  side: "verifier",
  title: "Commitments combined",
  summary: summary.combine,
  describe: describe.combine,
  facts: () => [
    { label: "[D]", value: "linearisation" },
    { label: "[F]", value: "[D] + v-powers" },
    { label: "[E]", value: "e · [1]₁" },
  ],
  honesty: () => [{ kind: "drawn" }],
  labMs: 6_000,
  Drawing: CombineDrawing,
};

const pairing: HoodStage<PlonkData> = {
  id: "pairing",
  side: "verifier",
  title: "Pairing check",
  summary: summary.pairing,
  describe: describe.pairing,
  facts: (ctx) => {
    const out = [{ label: "Pairings", value: "2, in one check" }];
    const units = ctx.live?.computeUnits;
    // Devnet: what the transaction used. Otherwise the figure measured for the whole
    // instruction (docs/compute.md), of the run's board or of the lab's 4x4 one.
    if (units && !ctx.live?.stub)
      out.push({ label: "Compute used, whole transaction", value: `${formatInteger(units)} CU` });
    else {
      const measured = units ?? measuredFor(schemeByKey("plonk-gnark").figures.verifyCompute, 2);
      if (measured)
        out.push({
          label: "Compute, measured on the devnet build",
          value: `${formatInteger(measured)} CU`,
        });
    }
    return out;
  },
  notes: () => [
    "Checking and paying a PLONK proof costs the program about four times as much as a Groth16 proof (docs/compute.md). More than half of that is ordinary arithmetic on large numbers, which the program does itself (spec 15.16).",
    "The verifier is the program's own and unaudited, so this scheme is for devnet only (spec 15.16).",
  ],
  honesty: () => [
    { kind: "drawn" },
    {
      kind: "measured",
      text: "compute units of the program's whole instruction (docs/compute.md)",
    },
  ],
  labMs: 6_400,
  Drawing: PairingDrawing,
};

/** The PLONK track. */
export const plonkTrack: HoodTrack<PlonkData> = {
  system: "plonk",
  delivery: "inline",
  stages: [
    statementStage<PlonkData>(),
    gates,
    round1,
    round2,
    round3,
    round4,
    round5,
    proof,
    delivery,
    transcript,
    combine,
    pairing,
    verdictStage<PlonkData>(),
  ],
  boxSides: [2],
  prepare: (input) => plonkData(input),
  failsAt: { "wrong-solution": "gates", "copied-proof": "pairing" },
  failureReason: (failure, ctx) => {
    if (failure === "wrong-solution") {
      const broken = brokenWords(ctx);
      return broken
        ? `The browser stopped at the gate table: the solution breaks ${broken}. This solution has no valid witness, so no valid proof can exist. Nothing is sent and no fee is paid.`
        : "This solution has no valid witness, so no valid proof can exist. Nothing is sent and no fee is paid.";
    }
    return "The pairing check fails. The proof was made for wallet A, but wallet B sent it. The program absorbs the public inputs built from the signer, wallet B, into the transcript, so every challenge drawn after them differs. Its combined commitments no longer match the proof's opening proofs, and the two pairings differ.";
  },
};
