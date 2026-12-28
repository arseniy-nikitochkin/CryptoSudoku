/**
 * The Groth16 track (spec 8, "Under the hood"): the statement; the witness,
 * the rank-1 constraints and the polynomials with the quotient h, in the
 * browser; the proof's three curve points; inline delivery; on-chain, the
 * public inputs folded into vk_x and one pairing check of four pairs; the
 * verdict. These are the stages of plain Groth16 as groth16-solana checks
 * it (spec 15.5).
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

const PLAIN = "These are the stages of plain Groth16 as groth16-solana checks it (spec 15.5).";

/** Notes for the schemes whose check differs from plain Groth16 (spec 8). */
function schemeNotes(ctx: Ctx, where: "proof" | "verifier"): string[] {
  const key = ctx.scheme?.key;
  if (key === "groth16-gnark")
    return [
      "With gnark's commitment extension, the proof also carries a commitment with a proof of knowledge, checked separately; it is not drawn here (spec 15.5).",
    ];
  if (key === "groth16-noir-sunspot" && where === "verifier")
    return [
      "With Sunspot, this check runs in Sunspot's own verifier program, not inside the bounty program (spec 15.5).",
    ];
  return where === "verifier" ? [PLAIN] : [];
}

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
          "Simplified: a sum of 10 and a product of 24 with every value in 1 to 4 means 1, 2, 3 and 4. A real circuit chooses its own gadgets, and this one would not hold for 9x9.",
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
    { label: "deg A, B, C", value: String(ctx.data.qap.A.length - 1) },
    { label: "deg h", value: String(ctx.data.qap.H.length - 1) },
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
    { label: "A in G1", value: "32 or 64 B" },
    { label: "B in G2", value: "64 or 128 B" },
    { label: "C in G1", value: "32 or 64 B" },
    { label: "Proof", value: "128 or 256 B" },
  ],
  notes: (ctx) => schemeNotes(ctx, "proof"),
  honesty: () => [
    { kind: "drawn" },
    { kind: "estimate", source: "spec 15.4", text: "128 to 256 bytes" },
  ],
  labMs: 6_400,
  Drawing: ProofDrawing,
};

const vkx: HoodStage<Groth16Data> = {
  id: "public-inputs",
  side: "verifier",
  title: "Public inputs into vk_x",
  summary: summary.vkx,
  describe: describe.vkx,
  facts: (ctx) => [
    { label: "Public inputs", value: formatInteger(ctx.data.publicInputs.length) },
    { label: "IC vectors", value: formatInteger(ctx.data.publicInputs.length + 1) },
  ],
  notes: (ctx) => schemeNotes(ctx, "verifier"),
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
      { label: "Compute, spec 15.4", value: "78,000 to 109,000 CU" },
    ];
    if (ctx.live?.computeUnits)
      out.push({ label: "Stub's compute", value: `${formatInteger(ctx.live.computeUnits)} CU` });
    return out;
  },
  notes: (ctx) => schemeNotes(ctx, "verifier").filter((n) => n !== PLAIN),
  honesty: (ctx) => {
    const out: HonestyLabel[] = [
      { kind: "drawn" },
      { kind: "estimate", source: "spec 15.4", text: "78,000 to 109,000 compute units" },
    ];
    if (ctx.live?.computeUnits)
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
    inlineDeliveryStage<Groth16Data>(() => 256),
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
        ? `The witness breaks constraint ${(d.firstBroken ?? 0) + 1}, ${r.where}: ${r.numeric}, where it must be ${r.c}. This solution has no valid witness, so no valid proof can exist. Nothing is sent and no fee is paid.`
        : "This solution has no valid witness, so no valid proof can exist. Nothing is sent and no fee is paid.";
    }
    return "The pairing check fails: the program builds the public inputs from the signer, wallet B, but the proof was made for wallet A, so vk_x differs and the product of the four pairings is not 1.";
  },
};
