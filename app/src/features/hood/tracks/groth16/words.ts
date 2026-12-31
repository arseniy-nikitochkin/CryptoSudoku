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
      return `The witness is the full list of numbers the proof is built from. While filling it in, the browser hits a constraint, one small equation, that this solution breaks: ${broken}. This solution has no valid witness, so no valid proof can exist.`;
    return `The witness is the full list of numbers the proof is built from. The solution's cells go in first. The browser then works out ${formatInteger(ctx.data.witness.filter((w) => w.definedBy !== null).length)} more numbers from them, so that every sudoku rule can be checked with simple multiplications.`;
  },
  constraints(): string {
    return "Every sudoku rule is broken down into tiny equations of one shape, a · b = c. That shape is called a rank-1 constraint. The browser checks them one by one. Together they say that each cell holds 1 to 4, that each row, column and box holds 1, 2, 3 and 4, that the givens are kept, and that the proof belongs to this wallet.";
  },
  polynomials(ctx: Ctx): string {
    return `To check all ${formatInteger(ctx.data.rows.length)} constraints at once, they are packed into polynomials, smooth curves through chosen values. Polynomial A passes through every constraint's a, B through every b, C through every c. If all the constraints hold, A·B − C is zero at each marked point. Then it divides evenly by Z, a polynomial that is zero at exactly those points. The result, the quotient h, exists only for a correct solution.`;
  },
  proof(): string {
    return "The whole proof is just three points on elliptic curves: A and C on the curve G1, B on G2. Such a point can carry a number without revealing it. Two fresh random numbers, r and s, shift the points. So two proofs of the same solution look unrelated, and neither gives the solution away.";
  },
  vkx(ctx: Ctx): string {
    const copied = ctx.input.variation === "copied-proof";
    if (copied && ctx.mode === "live")
      return "A, B and C pass their point checks: they are on their curves and in the right subgroups. Then the program gathers the public inputs itself: the bounty's givens and the wallet that signed. That is not the wallet this proof was made for, so folding them gives a different vk_x than the proof expects.";
    return copied
      ? "A, B and C pass their point checks: they are on their curves and in the right subgroups. Then the program gathers the public inputs itself: the bounty's givens and the wallet that signed, wallet B. The proof was made for wallet A, so folding them gives a different vk_x than the proof expects."
      : "Now the program on-chain takes over. First it checks that A, B and C are valid points: on their curves and in the right subgroups. Then it gathers the public inputs itself, the bounty's givens and the wallet that signed, and folds them with its verifying key, a set of fixed points made for this circuit, into a single point, vk_x.";
  },
  pairing(ctx: Ctx): string {
    const copied = ctx.input.variation === "copied-proof";
    return copied
      ? `The final check multiplies four pairings and expects exactly 1. But vk_x was built from ${ctx.mode === "live" ? "the sender's wallet" : "wallet B"}, not from the wallet the proof was made for. The product is not 1, and the proof is rejected.`
      : "The final check. A pairing is an operation on two curve points that lets the program compare hidden numbers without seeing them. The equation to check is e(A, B) = e(α, β) · e(vk_x, γ) · e(C, δ). The program computes four pairings, with A negated, and multiplies them: for a valid proof the product is exactly 1.";
  },
};

// ---------------------------------------------------------------- hints

/*
 * The parts of each drawing that respond to the pointer (spec 8): a name and
 * one or two short sentences. They add no value the stage does not show, and curve points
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
        ? "The solution being proved. The red cells are the ones the broken constraint reads."
        : "The secret input. Each cell's value goes into its own slot of the witness.",
      links: stopped ? ["cell", "broken"] : ["cell"],
    },
    {
      id: "witness",
      name: "Witness",
      text: "Every number the proof is built from, in one list: the constant 1, the public inputs, the solution's cells and the values worked out from them.",
      links: ["one", "public", "cell", "computed"],
    },
    {
      id: "one",
      name: "The constant 1",
      text: "Always the first entry. It lets an equation use plain numbers, not only values from the list.",
    },
    {
      id: "public",
      name: "Public inputs",
      text: "The givens and the wallet. The program knows these too, and the proof only works for exactly these values.",
    },
    {
      id: "cell",
      name: "Private cells",
      text: "The solution's cells, one slot each. They stay secret: the proof shows they follow the rules without revealing them.",
      links: ["solution"],
    },
    {
      id: "computed",
      name: "Computed values",
      text: stopped
        ? "Helper numbers worked out from the inputs. The slots after the broken constraint stay empty, because the browser stops there."
        : "Helper numbers the browser works out from the inputs, such as partial products. With them, every constraint needs just one multiplication.",
    },
    {
      id: "checks",
      name: "Constraint checks",
      text: stopped
        ? "One tick per constraint, a small equation the numbers must satisfy. The red one is the first that fails, and the browser stops there."
        : "One tick per constraint, a small equation the numbers must satisfy. Each lights up as the browser checks it, and all of them hold.",
    },
  ];
  if (stopped && d.firstBroken !== null)
    hints.push({
      id: "broken",
      name: `Constraint ${d.firstBroken + 1} breaks`,
      text: "The first constraint this solution breaks, on the red cells. No valid witness exists, so no proof can be made.",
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
      text: "The equation being checked right now, and where on the board it applies. The three boxes hold its a, b and c.",
      links: ["a", "b", "c"],
    },
    {
      id: "a",
      name: "a",
      text: "The left factor of the one multiplication. It is a small sum of witness values, shown here as a number.",
      links: ["current"],
    },
    {
      id: "b",
      name: "b",
      text: "The right factor. Each constraint allows exactly one multiplication, a times b.",
      links: ["current"],
    },
    {
      id: "c",
      name: "c",
      text: "What a times b must equal. The check mark means it does.",
      links: ["current"],
    },
    {
      id: "ledger",
      name: "Checked constraints",
      text: "The last few equations with their numbers filled in. Each one holds, so the browser moves on.",
    },
    {
      id: "range",
      name: "Cell values",
      text: `For each cell, a short chain of multiplications that ends in zero only if the value is ${anyDigit}.`,
    },
    {
      id: "row",
      name: "Rows",
      text: `Each row must hold ${digits} once. A sum and a product check that together.`,
    },
    {
      id: "column",
      name: "Columns",
      text: `Each column must hold ${digits} once, checked the same way as a row.`,
    },
    {
      id: "box",
      name: "Boxes",
      text: `Each box must hold ${digits} once, checked the same way as a row.`,
    },
    {
      id: "given",
      name: "Givens",
      text: "One equation per given: the cell's value must equal the puzzle's number, so the puzzle's own numbers are kept.",
    },
    {
      id: "wallet",
      name: "Wallet",
      text: "One equation that includes the wallet, w · w = w². It ties the proof to that wallet.",
    },
  ];
}

export function polynomialsHints(ctx: Ctx): readonly HoodHint[] {
  const n = ctx.data.qap.xs.length;
  return [
    {
      id: "guides",
      name: "One point per constraint",
      text: `Each of the ${n} constraints drawn here gets its own x, from 1 to ${n}. The dotted lines mark those places.`,
    },
    {
      id: "A",
      name: "A(x)",
      text: "The polynomial through every constraint's a value. Each dot is one constraint's a.",
      links: ["guides"],
    },
    {
      id: "B",
      name: "B(x)",
      text: "The polynomial through every constraint's b value. Each dot is one constraint's b.",
      links: ["guides"],
    },
    {
      id: "C",
      name: "C(x)",
      text: "The polynomial through every constraint's c value. Each dot is one constraint's c.",
      links: ["guides"],
    },
    {
      id: "P",
      name: "A·B − C",
      text: "A times B, minus C. It is zero wherever a constraint holds, so here it touches zero at every dot.",
      links: ["A", "B", "C", "zeros"],
    },
    {
      id: "zeros",
      name: "Roots",
      text: "The places where A·B − C is zero. There is one for each constraint, because each one holds.",
      links: ["P", "Z"],
    },
    {
      id: "Z",
      name: "Z(x)",
      text: `A polynomial built to be zero at x = 1 to ${n} and nowhere else.`,
      links: ["zeros"],
    },
    {
      id: "h",
      name: "Quotient h",
      text: "A·B − C divided by Z, which comes out even only if every constraint holds. The browser packs h into the proof's point C.",
      links: ["P", "Z"],
    },
    {
      id: "note",
      name: "What is drawn",
      text: `Only ${n} of the ${formatInteger(ctx.data.rows.length)} constraints, drawn with ordinary numbers. A real proof uses all of them, with the far larger numbers that BLS12-381 works in.`,
    },
  ];
}

export function proofHints(): readonly HoodHint[] {
  return [
    {
      id: "g1",
      name: "G1",
      text: "The first of BLS12-381's two groups of curve points. A and C live here (the curve's shape is drawn, not computed).",
      links: ["gen"],
    },
    {
      id: "g2",
      name: "G2",
      text: "The second group, built over a larger number system, so its points take twice the bytes. B lives here (the shape is drawn, not computed).",
    },
    {
      id: "gen",
      name: "Generator G",
      text: "G1's fixed starting point (drawn, not computed). Every point of the group, A and C included, is a multiple of it.",
    },
    {
      id: "A",
      name: "Point A",
      text: "Carries the a side of all the constraints, shifted by the random number r. Its place is drawn, not computed.",
      links: ["r"],
    },
    {
      id: "B",
      name: "Point B",
      text: "Carries the b side of all the constraints, shifted by the random number s. Its place is drawn, not computed.",
      links: ["s"],
    },
    {
      id: "C",
      name: "Point C",
      text: "Carries the c side and the quotient h, adjusted so that r and s cancel out in the final check. Its place is drawn, not computed.",
      links: ["r", "s"],
    },
    {
      id: "r",
      name: "Random number r",
      text: "A fresh random number for this proof. It shifts A, so A alone tells nothing about the solution.",
      links: ["A", "C"],
    },
    {
      id: "s",
      name: "Random number s",
      text: "A second fresh random number, which shifts B. With r, it makes two proofs of one solution look unrelated.",
      links: ["B", "C"],
    },
    {
      id: "full",
      name: "Uncompressed",
      text: "Each point written with both coordinates: A and C take 96 bytes each, B takes 192. That is 384 bytes in all (spec 15.4).",
      links: ["A", "B", "C"],
    },
    {
      id: "compressed",
      name: "Compressed",
      text: "Each point written as x plus one bit that picks y. Half the size: 192 bytes in all (spec 15.4).",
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
      text: "Before anything else, the program checks the proof's three points, and refuses the proof if one fails.",
      links: ["on-curve", "subgroup"],
    },
    {
      id: "on-curve",
      name: "On its curve",
      text: "The point's coordinates fit its curve's equation. A point off the curve is refused before the pairing check.",
    },
    {
      id: "subgroup",
      name: "In its subgroup",
      text: "The point belongs to the part of the curve the pairing check works in. Outside it that check would not be safe, so the point is refused.",
    },
    {
      id: "key",
      name: "The key's fixed points",
      text: "Fixed points of the verifying key, built into the program at setup: IC₀, and one for each public input.",
      links: ["ic0", "givens", "wallet-in"],
    },
    {
      id: "ic0",
      name: "IC₀",
      text: "The key's fixed starting point, the same for every proof. Each public input's share is added to it.",
    },
    {
      id: "givens",
      name: "Givens",
      text: "Public inputs the program reads from the bounty itself, never from what the sender supplies. Each one scales its own IC point.",
    },
    {
      id: "wallet-in",
      name: copied ? (live ? "The signer's wallet" : "Wallet B") : "Wallet w",
      text: copied
        ? live
          ? "The sender's address, the last public input. It is not the wallet this proof was made for, so its arrow points elsewhere."
          : "The sender is wallet B, the last public input. The proof was made for wallet A, so this arrow points elsewhere."
        : "The last public input: the address that signed the transaction. The program takes it itself, and it scales the last IC point.",
    },
    {
      id: "vkx",
      name: copied ? (live ? "vk_x from the signer" : "vk_x from wallet B") : "vk_x",
      text: copied
        ? "The inputs add up to a different point than the proof was made for (drawn, not computed), so the pairing check that follows fails."
        : "All the public inputs folded with the key into one point (drawn, not computed). It goes into the pairing check next.",
      links: ["ic0", "givens", "wallet-in"],
    },
    {
      id: "formula",
      name: "Folding the inputs",
      text: "Start at IC₀ and add each public input times its own IC point. The sum is one point, vk_x.",
      links: ["ic0", "givens", "wallet-in", "vkx"],
    },
  ];
  if (copied)
    hints.push({
      id: "ghost",
      name: live ? "The proof's vk_x" : "vk_x for wallet A",
      text: "Where vk_x would land for the wallet the proof was made for (drawn, not computed). Only that point balances the proof.",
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
      text: "Pairs the proof's A, negated, with its B (drawn, not computed). Negating A lets the whole check be written as one product that must equal 1.",
      links: ["product"],
    },
    {
      id: "e-alpha-beta",
      name: "e(α, β)",
      text: "Pairs two fixed points of the verifying key (drawn, not computed). It is the same for every proof of this circuit.",
      links: ["product"],
    },
    {
      id: "e-vkx-gamma",
      name: "e(vk_x, γ)",
      text: copied
        ? `Pairs ${ctx.mode === "live" ? "the program's" : "wallet B's"} vk_x with γ. It is not the vk_x the proof was made for, so this dial turns away (drawn, not computed).`
        : "Pairs vk_x, the folded public inputs, with γ from the key (drawn, not computed). This ties the proof to the givens and the wallet.",
      links: ["product"],
    },
    {
      id: "e-c-delta",
      name: "e(C, δ)",
      text: "Pairs the proof's C with δ from the key (drawn, not computed). C can balance A and B only if every constraint holds.",
      links: ["product"],
    },
    {
      id: "product",
      name: "The product",
      text: !finished
        ? "The four pairings multiplied together, drawn as angles that add up. The check passes only if the needle returns to the top."
        : fails
          ? "The needle misses the top. The product is not 1, so the check fails and the proof is rejected (drawn, not computed)."
          : "The four angles add back to the top. The product is 1, so the check passes (drawn, not computed).",
      links: tiles,
    },
    {
      id: "equation",
      name: "The pairing check",
      text: "The chain's built-in BLS12-381 routine multiplies the four pairings. The program accepts the proof only if the result is 1.",
      links: [...tiles, "product"],
    },
  ];
}
