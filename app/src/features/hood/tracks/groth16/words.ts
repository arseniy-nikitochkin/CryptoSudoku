/**
 * The Groth16 track's words: each stage's summary in plain words and each
 * drawing's text equivalent, from the same values the drawings use.
 */

import { formatInteger, shortenAddress } from "../../../../lib/format.ts";
import type { HoodContext } from "../../model.ts";
import type { Groth16Data } from "./math.ts";

type Ctx = HoodContext<Groth16Data>;

const count = (ctx: Ctx, group: string) => ctx.data.rows.filter((r) => r.group === group).length;

function brokenWords(ctx: Ctx): string | null {
  const d = ctx.data;
  if (d.firstBroken === null) return null;
  const r = d.rows[d.firstBroken];
  if (!r) return null;
  return `constraint ${d.firstBroken + 1} of ${d.rows.length}, ${r.where}: ${r.numeric}, where it must be ${r.c}`;
}

/** Text equivalents of the drawings. */
export const describe = {
  witness(ctx: Ctx): string {
    const d = ctx.data;
    const publics = d.publicInputs.length;
    const computed = d.witness.filter((w) => w.definedBy !== null).length;
    const head = `The solution's ${d.side * d.side} cells flow along wires into the witness, a vector of ${d.witness.length} values: the constant 1, ${publics} public inputs (${publics - 1} givens and the wallet), the ${d.side * d.side} cells, and ${computed} values computed from them.`;
    const broken = brokenWords(ctx);
    return broken
      ? `${head} The generator checks each constraint as it computes and stops at ${broken}. This solution has no valid witness, so no valid proof can exist.`
      : `${head} Each computed value is checked against the constraint that defines it; all ${d.rows.length} hold.`;
  },
  constraints(ctx: Ctx): string {
    const d = ctx.data;
    const first = d.rows[0];
    return `${d.rows.length} rank-1 constraints, each of the form a · b = c, checked one after another: ${count(ctx, "range")} for the cell values, ${count(ctx, "row")} for the rows, ${count(ctx, "column")} for the columns, ${count(ctx, "box")} for the boxes, ${count(ctx, "given")} for the givens and ${count(ctx, "wallet")} for the wallet. The first is ${first ? `${first.symbolic}, here ${first.numeric}` : "none"}. Every one holds.`;
  },
  polynomials(ctx: Ctx): string {
    const q = ctx.data.qap;
    return `${q.xs.length} constraints become points at x = 1 to ${q.xs.length}: a = ${q.a.join(", ")}; b = ${q.b.join(", ")}; c = ${q.c.join(", ")}. Smooth curves A, B and C pass through them. Below, A·B − C crosses zero at every one of those points, so it divides by Z(x) = (x − 1)…(x − ${q.xs.length}), which is zero there too. The quotient h, of degree ${q.H.length - 1}, times Z lies exactly on A·B − C.`;
  },
  proof(ctx: Ctx): string {
    const dr = ctx.data.drawn;
    return `Two curves, drawn: G1, with the points A and C, and G2, with the point B. A and B move from a starting point to their places, and the random values r = 0x${dr.r}… and s = 0x${dr.s}… shift them away from where they would be without blinding. Then the three points pack into bytes over BLS12-381: A 96, B 192 and C 96, 384 bytes, or 48, 96 and 48 compressed, 192 bytes. The points are drawn, not computed.`;
  },
  vkx(ctx: Ctx): string {
    const d = ctx.data;
    const copied = ctx.input.variation === "copied-proof";
    const head = `First the program checks the proof's three points: A and C each on the curve G1 and in its subgroup, B on G2 and in its subgroup. A point that fails is refused before any pairing. Then the program builds the public inputs itself: ${d.publicInputs.length - 1} givens from the bounty and the signer's wallet. Each scales one vector of the verifying key, and the vectors add up from IC₀ into one point, vk_x.`;
    if (copied && ctx.mode === "live")
      return `${head} The proof was not made for these public inputs, so vk_x lands away from the one it was made for, drawn dashed. Drawn, not computed.`;
    return copied
      ? `${head} The signer is wallet B, ${shortenAddress(ctx.input.sender, 4)}, not wallet A, ${shortenAddress(ctx.input.prover, 4)}, for which the proof was made, so the last vector points elsewhere and vk_x lands away from the proof's own vk_x, drawn dashed.`
      : `${head} Drawn, not computed.`;
  },
  pairing(ctx: Ctx): string {
    const copied = ctx.input.variation === "copied-proof";
    return `Four tiles, one per pairing: e(−A, B), e(α, β), e(vk_x, γ) and e(C, δ). Each value is drawn as an angle on a dial; multiplying pairings adds angles. The four combine into one dial below. ${copied ? "With the wrong public inputs the vk_x tile is turned, so the sum does not come back to the top: the product is not 1, and the check fails." : "They come back to the top: the product is 1, and the check holds."} Drawn, not computed.`;
  },
};

/** Summaries in plain words. */
export const summary = {
  witness(ctx: Ctx): string {
    const broken = brokenWords(ctx);
    if (broken)
      return `The witness is every value of the circuit: the inputs and each value computed from them. Computing them, the prover breaks ${broken}. This solution has no valid witness, so no valid proof can exist.`;
    return `The witness is every value of the circuit: the inputs and each value computed from them. The board's cells flow in, and the prover computes ${formatInteger(ctx.data.witness.filter((w) => w.definedBy !== null).length)} more values that the constraints need.`;
  },
  constraints(): string {
    return "Each rule becomes rows of the form a · b = c: a cell holds 1 to 4; each row, column and box holds 1, 2, 3 and 4; the givens are kept; the wallet is bound into the proof.";
  },
  polynomials(): string {
    return "The a, b and c of every row become polynomials A, B and C. Where every row holds, A·B − C is zero at each row's point, so it divides by Z, the polynomial that is zero there: the quotient h exists only for a valid witness.";
  },
  proof(): string {
    return "The proof is three points: A and C on the curve G1, B on G2. Fresh random values r and s blind them, so two proofs of one solution look unrelated and reveal nothing about it.";
  },
  vkx(ctx: Ctx): string {
    const copied = ctx.input.variation === "copied-proof";
    if (copied && ctx.mode === "live")
      return "A, B and C pass their curve and subgroup checks. The program then builds the public inputs from the bounty's givens and the signer's wallet. Folded with the verifying key, they give a vk_x that is not the one this proof was made for.";
    return copied
      ? "A, B and C pass their curve and subgroup checks. The program then builds the public inputs from the bounty's givens and the signer, wallet B. Folded with the verifying key, they give a vk_x that is not the one the proof was made for."
      : "First the program checks that A, B and C are on their curves and in their subgroups. Then it builds the public inputs itself, from the bounty's givens and the signer's wallet, and folds them with the verifying key into one point: vk_x = IC₀ + Σ xᵢ · ICᵢ.";
  },
  pairing(ctx: Ctx): string {
    const copied = ctx.input.variation === "copied-proof";
    return copied
      ? `One check of four pairings: e(A, B) = e(α, β) · e(vk_x, γ) · e(C, δ). With ${ctx.mode === "live" ? "the program's" : "wallet B's"} vk_x the two sides differ: the proof is rejected.`
      : "One check of four pairings: e(A, B) = e(α, β) · e(vk_x, γ) · e(C, δ). The verifier checks that e(−A, B) · e(α, β) · e(vk_x, γ) · e(C, δ) = 1.";
  },
};
