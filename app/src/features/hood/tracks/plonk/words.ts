/**
 * The PLONK track's words: each stage's summary in plain words and each
 * drawing's text equivalent, from the same values the drawings use.
 */

import { shortenAddress } from "../../../../lib/format.ts";
import type { HoodContext } from "../../model.ts";
import { CHALLENGE_NAMES, CHALLENGE_SYMBOL, type PlonkData, TOY_P } from "./math.ts";

type Ctx = HoodContext<PlonkData>;

const copied = (ctx: Ctx) => ctx.input.variation === "copied-proof";

/** The cycle the gate drawing highlights: the first given cell's, else the longest. */
export function shownCycle(d: PlonkData) {
  const cells = d.cycles.filter((c) => c.cell !== null);
  const longest = Math.max(0, ...cells.map((c) => c.positions.length));
  return cells.find((c) => c.positions.length === longest) ?? d.cycles[0] ?? null;
}

/** The broken gate in words, or null. */
export function brokenWords(ctx: Ctx): string | null {
  const d = ctx.data;
  if (d.firstBroken === null) return null;
  const g = d.gates[d.firstBroken];
  if (!g) return null;
  return `gate ${d.firstBroken + 1} of ${d.rows}, ${g.where}: ${g.numeric}, where it must be 0`;
}

function challengeList(ctx: Ctx, who: "prover" | "verifier"): string {
  const c = ctx.data[who];
  return CHALLENGE_NAMES.map((n) => `${CHALLENGE_SYMBOL[n]} = ${c[n]}`).join(", ");
}

/** Text equivalents of the drawings. */
export const describe = {
  gates(ctx: Ctx): string {
    const d = ctx.data;
    const cycle = shownCycle(d);
    const head = `A table of ${d.gates.length} gates, each q_L·a + q_R·b + q_O·c + q_M·a·b + q_C + PI = 0, checked one after another: ${d.sections.map((s) => `${s.count} for the ${s.label}`).join(", ")}.`;
    const broken = brokenWords(ctx);
    if (broken)
      return `${head} The prover stops at ${broken}. This solution has no valid witness, so no proof is made.`;
    return `${head} Every gate holds. Beside the table, the wires a, b and c of every row, and arcs linking the wires that hold the same value: the copy constraints, the permutation σ. ${cycle ? `Highlighted, ${cycle.name} on ${cycle.positions.length} wires.` : ""}`.trim();
  },
  round1(ctx: Ctx): string {
    const c = ctx.data.prover;
    return `Three lanes, the wire columns a, b and c, each a polynomial through its ${ctx.data.domain} values, blinded so it passes through the same values but differs elsewhere. A dashed line at τ, the setup's secret point, crosses each curve: a commitment is that value hidden in a curve point. The three commitments go into the transcript, which draws β = ${c.beta} and γ = ${c.gamma}.`;
  },
  round2(ctx: Ctx): string {
    const c = ctx.data.prover;
    return `A ring of the toy field's ${TOY_P} values. The grand product z starts at 1 and steps around the ring once per row, multiplying by (w + β·id + γ) / (w + β·σ + γ) for the row's three wires. After ${ctx.data.domain} steps it lands on 1 again, because every wire equals the wires σ links it to. Its commitment [z] goes into the transcript, which draws α = ${c.alpha}.`;
  },
  round3(ctx: Ctx): string {
    const c = ctx.data.prover;
    return `Three terms, the gates, α times the permutation and α² times z's start at 1, add into one polynomial that is zero on the whole domain, so it divides by Z_H. The quotient t, shown by its coefficients, is too long for one commitment: it is cut into three parts, t_lo, t_mid and t_hi, each committed. The transcript draws ζ = ${c.zeta}.`;
  },
  round4(ctx: Ctx): string {
    const e = ctx.data.evaluations;
    return `Six lanes: a, b, c, σ₁, σ₂ and z. A line at ζ = ${ctx.data.prover.zeta} crosses each, and z at ζω. The six values, a(ζ) = ${e.a}, b(ζ) = ${e.b}, c(ζ) = ${e.c}, σ₁(ζ) = ${e.s1}, σ₂(ζ) = ${e.s2} and z(ζω) = ${e.zw}, go into the transcript, which draws v = ${ctx.data.prover.v}.`;
  },
  round5(): string {
    return "Two lanes. In each, a polynomial minus its claimed value at the point is zero there, so it divides by (X − ζ), or by (X − ζω) for z. The quotients are committed as the opening proofs W_ζ and W_ζω and go into the transcript; the verifier draws u from them.";
  },
  proof(): string {
    return "Nine curve points in G1: [a], [b], [c], [z], [t_lo], [t_mid], [t_hi], [W_ζ] and [W_ζω]; and six field elements: the evaluations at ζ. They pack into bytes in the snarkjs layout: 9 × 64 + 6 × 32 = 768 bytes uncompressed, or 9 × 32 + 6 × 32 = 480 compressed. The points are drawn, not computed.";
  },
  transcript(ctx: Ctx): string {
    const d = ctx.data;
    const head = `The program builds the public inputs itself, ${d.publicInputs.length - 1} givens and the signer's wallet, and replays the transcript with the proof's commitments and evaluations: ${challengeList(ctx, "verifier")}. Then it evaluates PI(ζ) = ${d.atZeta.verifier.pi}.`;
    if (!copied(ctx)) return `${head} They match the prover's.`;
    if (ctx.mode === "live")
      return `${head} The proof was made for other public inputs, so every challenge but u differs from the ones it was made with.`;
    return `${head} The signer is wallet B, ${shortenAddress(ctx.input.sender, 4)}, so every challenge but u differs from the prover's, made for wallet A: ${challengeList(ctx, "prover")}; and PI(ζ) differs too.`;
  },
  combine(ctx: Ctx): string {
    const head =
      "Arrows add up in a plane. First [D], the linearisation: the verifying key's selector commitments, [z], σ₃'s and the quotient's parts, each scaled by numbers from the evaluations and the challenges. Then [F], [D] plus the wire and permutation commitments scaled by powers of v. Then [E], the generator scaled by one number that includes PI(ζ).";
    return copied(ctx)
      ? `${head} With the replayed challenges and PI(ζ), F − E lands away from where the proof's openings expect it, drawn dashed. Drawn, not computed.`
      : `${head} Drawn, not computed.`;
  },
  pairing(ctx: Ctx): string {
    return `Two tiles: e(W_ζ + u·W_ζω, [x]₂) and e(ζ·W_ζ + u·ζω·W_ζω + F − E, [1]₂). Each pairing's value is drawn as an angle on a dial. ${copied(ctx) ? "With the replayed challenges the right side's point is another one, so the dials point apart: the pairings differ, and the check fails." : "The dials point the same way: the pairings are equal, and the check holds."} Drawn, not computed.`;
  },
};

/** Summaries in plain words. */
export const summary = {
  gates(ctx: Ctx): string {
    const broken = brokenWords(ctx);
    if (broken)
      return `Every row of the table is one gate on three wires a, b and c. Filling the table, the prover breaks ${broken}. This solution has no valid witness, so no proof is made.`;
    return "Every row is one gate on three wires a, b and c, and its selectors say which gate it is: an addition, a multiplication, a constant or a public input. Copy constraints say which wires hold the same value: the permutation σ.";
  },
  round1(): string {
    return "Round 1: each wire column becomes a polynomial, blinded with random multiples of Z_H so it reveals nothing, and is committed with KZG. The commitments go into the Fiat–Shamir transcript, which draws the challenges β and γ.";
  },
  round2(): string {
    return "Round 2: with β and γ, the prover builds the permutation's grand product z. It comes back to 1 only if every copy constraint holds. Its commitment goes into the transcript, which draws α.";
  },
  round3(): string {
    return "Round 3: the gate and permutation checks, weighted by α, add into one polynomial that is zero on the whole domain, so it divides by Z_H. The quotient t is cut into three parts and committed; the transcript draws ζ.";
  },
  round4(): string {
    return "Round 4: the prover evaluates the wire polynomials, two of the permutation's and z at the random point ζ (z at ζω). The six numbers go into the transcript, which draws v.";
  },
  round5(): string {
    return "Round 5: the KZG opening proofs W_ζ and W_ζω show that those numbers are the polynomials' values: a polynomial minus its value at a point divides by (X − point) exactly.";
  },
  proof(): string {
    return "The proof is nine commitments, curve points in G1, and six evaluations, field elements. Fresh blinding in round 1 makes two proofs of one solution look unrelated.";
  },
  transcript(ctx: Ctx): string {
    if (copied(ctx))
      return ctx.mode === "live"
        ? "The program replays the transcript with the public inputs it builds: the bounty's givens and the signer. They are not the inputs this proof was made for, so its challenges, and PI(ζ), differ."
        : "The program replays the transcript with the public inputs it builds: the bounty's givens and the signer, wallet B. The proof was made for wallet A, so every challenge drawn after them, and PI(ζ), differs.";
    return "The program replays the transcript to draw the same challenges, absorbing the public inputs it builds itself: the bounty's givens and the signer's wallet. It evaluates PI(ζ), the public inputs' polynomial at ζ.";
  },
  combine(ctx: Ctx): string {
    return copied(ctx)
      ? "The verifier combines commitments into [D], [F] and [E] with its replayed challenges. They are not the ones the proof's openings were made for."
      : "The verifier combines commitments into one: [D], the linearisation, then [F] with the wire and permutation commitments, and [E] from the evaluations and PI(ζ).";
  },
  pairing(ctx: Ctx): string {
    return copied(ctx)
      ? "One check of two pairings: e(W_ζ + u·W_ζω, [x]₂) = e(ζ·W_ζ + u·ζω·W_ζω + F − E, [1]₂). With the replayed challenges the two sides differ: the proof is rejected."
      : "One check of two pairings: e(W_ζ + u·W_ζω, [x]₂) = e(ζ·W_ζ + u·ζω·W_ζω + F − E, [1]₂). It holds only if every opening is right, and so every check before it.";
  },
};
