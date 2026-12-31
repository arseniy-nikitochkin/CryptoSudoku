/**
 * The Groth16 track (spec 8, "Under the hood"): the statement; the witness,
 * the rank-1 constraints and the polynomials with the quotient h, in the
 * browser; the proof's three curve points; inline delivery; on-chain, the
 * points checked, the public inputs folded into vk_x, and one pairing check
 * of four pairs; the verdict. These are the stages of plain Groth16 over
 * BLS12-381 as the program's own verifier checks it (spec 15.4).
 */

import { formatInteger } from "../../../../lib/format.ts";
import type { HonestyLabel, HoodContext, HoodStage, HoodTrack } from "../../model.ts";
import { inlineDeliveryStage } from "../../shared/delivery.tsx";
import { statementStage } from "../../shared/statement.tsx";
import { verdictStage } from "../../shared/verdict.tsx";
import {
  ConstraintsDrawing,
  PairingDrawing,
  PolynomialsDrawing,
  ProofDrawing,
  VkxDrawing,
  WitnessDrawing,
} from "./drawings.tsx";
import { type Groth16Data, groth16Data } from "./math.ts";
import { describe, summary } from "./words.ts";

type Ctx = HoodContext<Groth16Data>;

/** Labels for a value the lab computes: toy parameters and simplified constraints; drawn in a live run. */
function computed(ctx: Ctx): readonly HonestyLabel[] {
  return ctx.mode === "lab" ? [{ kind: "toy" }, { kind: "simplified" }] : [{ kind: "drawn" }];
}

/** Every Groth16 scheme is checked this way: none uses gnark's commitment extension (spec 8, 15.5). */
const PLAIN =
  "This is plain Groth16 over BLS12-381, as the program's own verifier checks it (spec 15.4).";

const witness: HoodStage<Groth16Data> = {
  id: "witness",
  side: "prover",
  title: "Witness",
  summary: summary.witness,
  describe: describe.witness,
  facts: (ctx) => {
    const d = ctx.data;
    const out = [
      { label: "Values", value: formatInteger(d.witness.length) },
      { label: "Public inputs", value: formatInteger(d.publicInputs.length) },
      { label: "Private", value: formatInteger(d.witness.length - d.publicInputs.length - 1) },
    ];
    if (d.firstBroken !== null)
      out.push({ label: "Breaks", value: `constraint ${d.firstBroken + 1}` });
    return out;
  },
  honesty: computed,
  labMs: 6_400,
  Drawing: WitnessDrawing,
};

const constraints: HoodStage<Groth16Data> = {
  id: "constraints",
  side: "prover",
  title: "Rank-1 constraints",
  summary: summary.constraints,
  describe: describe.constraints,
  facts: (ctx) => {
    const by = (g: string) => ctx.data.rows.filter((r) => r.group === g).length;
    return [
      { label: "Constraints", value: formatInteger(ctx.data.rows.length) },
      { label: "Cells", value: formatInteger(by("range")) },
      { label: "Rows, columns, boxes", value: formatInteger(by("row") + by("column") + by("box")) },
      { label: "Givens, wallet", value: formatInteger(by("given") + by("wallet")) },
    ];
  },
  notes: (ctx) =>
    ctx.mode === "lab"
      ? [
          "The lab's shortcut: four values, each from 1 to 4, that add up to 10 and multiply to 24 must be 1, 2, 3 and 4. That only works on a 4x4 board. A real circuit uses other checks.",
        ]
      : [],
  honesty: computed,
  proveShare: 0.35,
  labMs: 6_800,
  Drawing: ConstraintsDrawing,
};

const polynomials: HoodStage<Groth16Data> = {
  id: "polynomials",
  side: "prover",
  title: "Polynomials and the quotient h",
  summary: summary.polynomials,
  describe: describe.polynomials,
  facts: (ctx) => [
    { label: "Points drawn", value: `${ctx.data.qap.xs.length} of ${ctx.data.rows.length}` },
    { label: "Degree of A, B, C", value: String(ctx.data.qap.A.length - 1) },
    { label: "Degree of h", value: String(ctx.data.qap.H.length - 1) },
  ],
  honesty: (ctx) => (ctx.mode === "lab" ? [{ kind: "toy" }] : [{ kind: "drawn" }]),
  proveShare: 0.65,
  labMs: 7_200,
  Drawing: PolynomialsDrawing,
};

const proof: HoodStage<Groth16Data> = {
  id: "proof",
  side: "proof",
  title: "Three curve points",
  summary: summary.proof,
  describe: describe.proof,
  facts: () => [
    { label: "A in G1", value: "48 or 96 B" },
    { label: "B in G2", value: "96 or 192 B" },
    { label: "C in G1", value: "48 or 96 B" },
    { label: "Proof", value: "192 or 384 B" },
  ],
  honesty: () => [
    { kind: "drawn" },
    { kind: "estimate", source: "spec 15.4", text: "192 to 384 bytes" },
  ],
  labMs: 6_400,
  Drawing: ProofDrawing,
};

const vkx: HoodStage<Groth16Data> = {
  id: "public-inputs",
  side: "verifier",
  title: "Point checks and vk_x",
  summary: summary.vkx,
  describe: describe.vkx,
  facts: (ctx) => [
    { label: "Points checked", value: "A, B and C" },
    { label: "Public inputs", value: formatInteger(ctx.data.publicInputs.length) },
    { label: "Key's fixed points", value: formatInteger(ctx.data.publicInputs.length + 1) },
  ],
  notes: () => [PLAIN],
  honesty: (ctx) =>
    ctx.mode === "lab" ? [{ kind: "drawn" }, { kind: "toy" }] : [{ kind: "drawn" }],
  labMs: 5_400,
  Drawing: VkxDrawing,
};

const pairing: HoodStage<Groth16Data> = {
  id: "pairing",
  side: "verifier",
  title: "Pairing check",
  summary: summary.pairing,
  describe: describe.pairing,
  facts: (ctx) => {
    const out = [
      { label: "Pairings", value: "4, in one check" },
      { label: "Compute, spec 15.4", value: "About 80,000 to 120,000 CU" },
    ];
    const units = ctx.live?.computeUnits;
    if (units) {
      const value = `${formatInteger(units)} CU`;
      // Devnet: what the transaction used. The simulation: the figure measured for a built
      // scheme's whole instruction (docs/compute.md), or a preview stub's placeholder.
      out.push(
        !ctx.live?.stub
          ? { label: "Compute used, whole transaction", value }
          : ctx.scheme?.built
            ? { label: "Compute, measured on the devnet build", value }
            : { label: "Stub's compute", value },
      );
    }
    return out;
  },
  honesty: (ctx) => {
    const out: HonestyLabel[] = [
      { kind: "drawn" },
      { kind: "estimate", source: "spec 15.4", text: "about 80,000 to 120,000 compute units" },
    ];
    if (ctx.live?.computeUnits && ctx.live.stub && !ctx.scheme?.built)
      out.push({ kind: "placeholder", text: "the stub verifier's compute" });
    return out;
  },
  labMs: 6_000,
  Drawing: PairingDrawing,
};

/** The Groth16 track. */
export const groth16Track: HoodTrack<Groth16Data> = {
  system: "groth16",
  delivery: "inline",
  stages: [
    statementStage<Groth16Data>(),
    witness,
    constraints,
    polynomials,
    proof,
    inlineDeliveryStage<Groth16Data>(() => 384),
    vkx,
    pairing,
    verdictStage<Groth16Data>(),
  ],
  boxSides: [2],
  prepare: async (input) => groth16Data(input),
  failsAt: { "wrong-solution": "witness", "copied-proof": "pairing" },
  failureReason: (failure, ctx) => {
    if (failure === "wrong-solution") {
      const d = ctx.data;
      const r = d.firstBroken === null ? null : d.rows[d.firstBroken];
      return r
        ? `The browser stopped at the witness: the solution breaks constraint ${(d.firstBroken ?? 0) + 1}, ${r.where}. It gives ${r.numeric}, where it must be ${r.c}. This solution has no valid witness, so no valid proof can exist. Nothing is sent and no fee is paid.`
        : "This solution has no valid witness, so no valid proof can exist. Nothing is sent and no fee is paid.";
    }
    return "The pairing check fails. The proof was made for wallet A, but wallet B sent it. The program builds the public inputs from the sender's wallet, so they differ from the proof's. Its vk_x no longer matches the proof, and the product of the four pairings is not 1.";
  },
};
