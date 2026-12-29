/**
 * The Groth16 track's words: each stage's summary in plain words and each
 * drawing's text equivalent, from the same values the drawings use.
 */

import { formatInteger, shortenAddress } from "../../../../lib/format.ts";
import type { HoodHint } from "../../draw/hints.tsx";
import type { HoodContext } from "../../model.ts";
import type { Groth16Data, WitnessGroup } from "./math.ts";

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

// ---------------------------------------------------------------- hints

/*
 * The parts of each drawing that respond to the pointer (spec 8): a name and
 * one sentence. They add no value the stage does not show, and curve points
 * and pairings say they are drawn, not computed.
 */

/** The values a cell may hold, in words: "1, 2, 3 and 4", or "1, 2, 3 or 4". */
function digitsWords(side: number, last: "and" | "or" = "and"): string {
  const all = Array.from({ length: side }, (_, i) => String(i + 1));
  return `${all.slice(0, -1).join(", ")} ${last} ${all[all.length - 1]}`;
}

/** The witness's hint for each kind of value: the computed ones share one. */
export const WITNESS_HINT: Readonly<Record<WitnessGroup, string>> = {
  one: "one",
  public: "public",
  cell: "cell",
  range: "computed",
  product: "computed",
  wallet: "computed",
};

export function witnessHints(ctx: Ctx, stopped: boolean): readonly HoodHint[] {
  const d = ctx.data;
  const hints: HoodHint[] = [
    {
      id: "solution",
      name: "Solution",
      text: stopped
        ? "The solution being proved; the cells washed red are the ones the broken constraint reads."
        : "The private input: each cell's value goes into its own slot of the witness, as a private value.",
      links: stopped ? ["cell", "broken"] : ["cell"],
    },
    {
      id: "witness",
      name: "Witness z",
      text: "Every value of the circuit in one vector: the constant 1, the public inputs, the cells and the values computed from them.",
      links: ["one", "public", "cell", "computed"],
    },
    {
      id: "one",
      name: "The constant 1",
      text: "Always the first value: it lets a constraint use fixed numbers as well as the witness's own values.",
    },
    {
      id: "public",
      name: "Public inputs",
      text: "The givens and the wallet: the verifier knows them too, and the proof holds only for these values.",
    },
    {
      id: "cell",
      name: "Private cells",
      text: "The solution's cells, one slot each: they stay secret, and the proof shows they fit the rules without revealing them.",
      links: ["solution"],
    },
    {
      id: "computed",
      name: "Computed values",
      text: stopped
        ? "Private values computed from the inputs; those after the broken constraint stay empty, because the prover stops there."
        : "Private values the prover computes from the inputs, such as partial products, so each constraint needs one multiplication.",
    },
    {
      id: "checks",
      name: "Constraint checks",
      text: stopped
        ? "One tick per rank-1 constraint, lit as the prover checks it; the red one is the first that fails, where it stops."
        : "One tick per rank-1 constraint, lit as the prover checks it while computing the values; every one holds.",
    },
  ];
  if (stopped && d.firstBroken !== null)
    hints.push({
      id: "broken",
      name: `Constraint ${d.firstBroken + 1} breaks`,
      text: "The first constraint this solution fails, on the cells washed red: no valid witness exists, so no proof can be made.",
      links: ["solution"],
    });
  return hints;
}

export function constraintsHints(ctx: Ctx): readonly HoodHint[] {
  const digits = digitsWords(ctx.data.side);
  const anyDigit = digitsWords(ctx.data.side, "or");
  return [
    {
      id: "current",
      name: "Current constraint",
      text: "The constraint checked now, in symbols, and where on the board it applies; the boxes hold its a, b and c.",
      links: ["a", "b", "c"],
    },
    {
      id: "a",
      name: "a",
      text: "The left side of the one multiplication: a weighted sum of witness values, shown evaluated for this constraint.",
      links: ["current"],
    },
    {
      id: "b",
      name: "b",
      text: "The right side: another weighted sum of witness values, since a rank-1 constraint allows exactly one product, a times b.",
      links: ["current"],
    },
    {
      id: "c",
      name: "c",
      text: "What the product must equal, a third weighted sum of witness values; the check mark shows a · b = c holds.",
      links: ["current"],
    },
    {
      id: "ledger",
      name: "Checked constraints",
      text: "The last few constraints with their values filled in; each one holds, so the prover moves on.",
    },
    {
      id: "range",
      name: "Cell values",
      text: `For each cell, a chain of products that ends in zero only when the value is ${anyDigit}.`,
    },
    {
      id: "row",
      name: "Rows",
      text: `Each row must hold ${digits} once: a sum and a chain of products check it together.`,
    },
    {
      id: "column",
      name: "Columns",
      text: `Each column must hold ${digits} once, checked like a row by a sum and a chain of products.`,
    },
    {
      id: "box",
      name: "Boxes",
      text: `Each box must hold ${digits} once, checked like a row by a sum and a chain of products.`,
    },
    {
      id: "given",
      name: "Givens",
      text: "One constraint per given: the cell's value times 1 equals the public given, so the puzzle's filled cells are kept.",
    },
    {
      id: "wallet",
      name: "Wallet",
      text: "w · w = w² puts the wallet, a public input, in a constraint, so the proof is bound to that wallet.",
    },
  ];
}

export function polynomialsHints(ctx: Ctx): readonly HoodHint[] {
  const n = ctx.data.qap.xs.length;
  return [
    {
      id: "guides",
      name: "One point per constraint",
      text: `Each of the ${n} constraints drawn gets its own x, from 1 to ${n}; a dotted line marks where its values sit.`,
    },
    {
      id: "A",
      name: "A(x)",
      text: "The lowest-degree polynomial through the constraints' a values; each dot is one constraint's a, at its own x.",
      links: ["guides"],
    },
    {
      id: "B",
      name: "B(x)",
      text: "The lowest-degree polynomial through the constraints' b values; each dot is one constraint's b, at its own x.",
      links: ["guides"],
    },
    {
      id: "C",
      name: "C(x)",
      text: "The lowest-degree polynomial through the constraints' c values; each dot is one constraint's c, at its own x.",
      links: ["guides"],
    },
    {
      id: "P",
      name: "A·B − C",
      text: "A times B minus C: zero wherever a constraint holds, so it touches zero at every constraint's x.",
      links: ["A", "B", "C", "zeros"],
    },
    {
      id: "zeros",
      name: "Roots",
      text: "Each dot is one constraint's x, where A·B − C is zero because that constraint holds.",
      links: ["P", "Z"],
    },
    {
      id: "Z",
      name: "Z(x)",
      text: `The vanishing polynomial (x − 1)…(x − ${n}): zero at every constraint's x and nowhere else.`,
      links: ["zeros"],
    },
    {
      id: "h",
      name: "Quotient h",
      text: "A·B − C divided by Z with no remainder, possible only if every constraint holds; the prover folds h into the proof's C.",
      links: ["P", "Z"],
    },
    {
      id: "note",
      name: "What is drawn",
      text: `Only ${n} of the ${formatInteger(ctx.data.rows.length)} constraints, over the real numbers; a prover uses them all, over BLS12-381's scalar field.`,
    },
  ];
}

export function proofHints(): readonly HoodHint[] {
  return [
    {
      id: "g1",
      name: "G1",
      text: "BLS12-381's group of curve points over its base field, where A and C live; the curve's shape is drawn, not computed.",
      links: ["gen"],
    },
    {
      id: "g2",
      name: "G2",
      text: "Points over an extension of BLS12-381's base field, twice the bytes per point; B lives here, and the shape is drawn, not computed.",
    },
    {
      id: "gen",
      name: "Generator G",
      text: "G1's fixed base point: every point of the group, A and C included, is a multiple of it; drawn, not computed.",
    },
    {
      id: "A",
      name: "Point A",
      text: "In G1, it carries the a side of the constraints, shifted by the random r; its place is drawn, not computed.",
      links: ["r"],
    },
    {
      id: "B",
      name: "Point B",
      text: "In G2, it carries the b side of the constraints, shifted by the random s; its place is drawn, not computed.",
      links: ["s"],
    },
    {
      id: "C",
      name: "Point C",
      text: "In G1, it carries the c side and the quotient h, and offsets r and s; its place is drawn, not computed.",
      links: ["r", "s"],
    },
    {
      id: "r",
      name: "Blinding r",
      text: "A fresh random number for this proof that shifts A, so A alone reveals nothing about the solution.",
      links: ["A", "C"],
    },
    {
      id: "s",
      name: "Blinding s",
      text: "A second fresh random number that shifts B; with r, it makes two proofs of one solution look unrelated.",
      links: ["B", "C"],
    },
    {
      id: "full",
      name: "Uncompressed",
      text: "Each point with both coordinates: A and C 96 bytes each, B 192, 384 in all over BLS12-381 (spec 15.4).",
      links: ["A", "B", "C"],
    },
    {
      id: "compressed",
      name: "Compressed",
      text: "Each point keeps x and a flag that picks y: half the bytes, 192 in all (spec 15.4); y follows from the curve.",
      links: ["A", "B", "C"],
    },
  ];
}

export function vkxHints(ctx: Ctx): readonly HoodHint[] {
  const copied = ctx.input.variation === "copied-proof";
  const live = ctx.mode === "live";
  const hints: HoodHint[] = [
    {
      id: "card",
      name: "Point checks",
      text: "The program first checks the proof's three points, A and C in G1 and B in G2, and refuses one that fails.",
      links: ["on-curve", "subgroup"],
    },
    {
      id: "on-curve",
      name: "On its curve",
      text: "The point's coordinates satisfy its curve's equation; a point off the curve is refused before any pairing is made.",
    },
    {
      id: "subgroup",
      name: "In its subgroup",
      text: "The point lies in the prime-order subgroup the pairing works in; outside it the check's guarantees fail, so it is refused.",
    },
    {
      id: "key",
      name: "IC vectors",
      text: "Points of the verifying key, fixed at setup and compiled into the program: IC₀ and one for each public input.",
      links: ["ic0", "givens", "wallet-in"],
    },
    {
      id: "ic0",
      name: "IC₀",
      text: "The key's fixed starting vector, the same for every proof; each public input's term is added to it.",
    },
    {
      id: "givens",
      name: "Givens",
      text: "Public inputs the program reads from the bounty, never from the instruction's data; each scales its own vector of the key.",
    },
    {
      id: "wallet-in",
      name: copied ? (live ? "The signer's wallet" : "Wallet B") : "Wallet w",
      text: copied
        ? live
          ? "The signer's address, the last public input: not the wallet this proof was made for, so its vector points elsewhere."
          : "The signer, wallet B, is the last public input; the proof was made for wallet A, so this vector points elsewhere."
        : "The last public input: the address of the transaction's signer, taken by the program itself; it scales the last vector.",
    },
    {
      id: "vkx",
      name: copied ? (live ? "vk_x from the signer" : "vk_x from wallet B") : "vk_x",
      text: copied
        ? "The folded inputs land away from the proof's own vk_x, so the pairing check that follows fails; drawn, not computed."
        : "The public inputs folded with the key into one point of G1, which goes into the pairing check; drawn, not computed.",
      links: ["ic0", "givens", "wallet-in"],
    },
    {
      id: "formula",
      name: "Folding the inputs",
      text: "Start from IC₀ and add each public input times its own vector of the key: the sum is one point, vk_x.",
      links: ["ic0", "givens", "wallet-in", "vkx"],
    },
  ];
  if (copied)
    hints.push({
      id: "ghost",
      name: live ? "The proof's vk_x" : "vk_x for wallet A",
      text: "Where vk_x lands for the inputs the proof was made for, the only one it balances with; drawn, not computed.",
      links: ["vkx"],
    });
  return hints;
}

export function pairingHints(ctx: Ctx, finished: boolean, fails: boolean): readonly HoodHint[] {
  const copied = ctx.input.variation === "copied-proof";
  const tiles = ["e-ab", "e-alpha-beta", "e-vkx-gamma", "e-c-delta"];
  return [
    {
      id: "e-ab",
      name: "e(−A, B)",
      text: "Pairs the proof's A, negated, with its B, so the whole check becomes one product equal to 1; drawn, not computed.",
      links: ["product"],
    },
    {
      id: "e-alpha-beta",
      name: "e(α, β)",
      text: "Pairs two fixed points of the verifying key, the same for every proof of this circuit; drawn, not computed.",
      links: ["product"],
    },
    {
      id: "e-vkx-gamma",
      name: "e(vk_x, γ)",
      text: copied
        ? `Pairs ${ctx.mode === "live" ? "the program's" : "wallet B's"} vk_x with γ, not the vk_x the proof was made for, so this dial turns away; drawn, not computed.`
        : "Pairs vk_x, the folded public inputs, with γ from the key, tying the proof to the givens and wallet; drawn, not computed.",
      links: ["product"],
    },
    {
      id: "e-c-delta",
      name: "e(C, δ)",
      text: "Pairs the proof's C with δ from the key: C balances A and B only for a witness meeting every constraint; drawn, not computed.",
      links: ["product"],
    },
    {
      id: "product",
      name: "Product in G_T",
      text: !finished
        ? "The four pairings multiplied, drawn as angles that add: the check holds only if the needle returns to the top."
        : fails
          ? "The needle misses the top: the product is not 1, so the check fails and the proof is rejected; drawn, not computed."
          : "The four angles add back to the top, so the product is 1 and the check holds; drawn, not computed.",
      links: tiles,
    },
    {
      id: "equation",
      name: "The pairing check",
      text: "The program has the runtime's BLS12-381 syscall compute the product of the four pairings, and accepts the proof only if it is 1.",
      links: [...tiles, "product"],
    },
  ];
}
