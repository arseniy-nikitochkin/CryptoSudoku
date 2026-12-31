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
    return `Three lanes, the wire columns a, b and c, each a polynomial through its ${ctx.data.domain} values, blinded so it passes through the same values but differs elsewhere. A dashed line at τ, the setup's secret point, crosses each curve: a commitment is that value hidden in a curve point. The three commitments go into the transcript, which draws γ = ${c.gamma} and β = ${c.beta}.`;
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
    return "Two lanes. In each, a polynomial minus its claimed value at the point is zero there, so it divides by (X − ζ), or by (X − ζω) for z. The quotients are committed as the opening proofs W_ζ and W_ζω and go into the transcript; the verifier draws u from them and from what came before.";
  },
  proof(): string {
    return "Nine curve points in G1: [a], [b], [c], [z], [t_lo], [t_mid], [t_hi], [W_ζ] and [W_ζω]; and six field elements: five evaluations at ζ and one at ζω. They pack into 9 × 96 + 6 × 32 = 1,056 bytes uncompressed, or 9 × 48 + 6 × 32 = 624 compressed, the form that is sent. The points are drawn, not computed.";
  },
  transcript(ctx: Ctx): string {
    const d = ctx.data;
    const head = `The program builds the public inputs itself, ${d.publicInputs.length - 1} givens and the signer's wallet, and replays the transcript with the proof's commitments and evaluations: ${challengeList(ctx, "verifier")}. Then it evaluates PI(ζ) = ${d.atZeta.verifier.pi}.`;
    if (!copied(ctx)) return `${head} They match the prover's.`;
    if (ctx.mode === "live")
      return `${head} The proof was made for other public inputs, so every challenge differs from the ones it was made with.`;
    return `${head} The signer is wallet B, ${shortenAddress(ctx.input.sender, 4)}, so every challenge differs from the prover's, made for wallet A: ${challengeList(ctx, "prover")}; and PI(ζ) differs too.`;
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
      return `PLONK writes the sudoku rules as a table. Each row is one gate: a tiny equation on three values, the wires a, b and c. While filling the table, the browser hits a gate this solution breaks: ${broken}. A filled table in which every gate and every copy link holds is a valid witness. This solution has no valid witness, so no proof is made.`;
    return "PLONK writes the sudoku rules as a table. Each row is one gate: a tiny equation on three values, the wires a, b and c. The selector columns set what the gate does: add, multiply, fix a constant or read a public input. The arcs are copy constraints. They link wires that must hold the same value, and the map of all these links is the permutation σ.";
  },
  round1(): string {
    return "Round 1. Each wire column becomes a polynomial, a smooth curve through its values, with random noise mixed in, called blinding, so that it gives nothing away. The browser commits to each one with KZG: it publishes a short fingerprint, a point on an elliptic curve, that locks the polynomial in without showing it. The three fingerprints go into the Fiat–Shamir transcript, a running hash that answers with two random numbers, the challenges γ and β.";
  },
  round2(): string {
    return "Round 2 proves the copy constraints. The browser keeps a running product, z, known as the permutation's grand product, and multiplies it by one fraction per row, made from that row's wires, β and γ. If every linked pair of wires holds the same value, the fractions cancel and z ends back at 1. The browser commits to z, and the transcript answers with α.";
  },
  round3(): string {
    return "Round 3 merges every check into one. The gate check and the two copy checks are added up, weighted by α. If all of them hold, the sum is zero on every row, so it divides evenly by Z_H, a polynomial that is zero on exactly those rows. The result, the quotient t, is too long for one commitment, so it is cut into three parts, and the browser commits to each. The transcript answers with ζ.";
  },
  round4(): string {
    return "Round 4. The transcript picked a random point, ζ. The browser reads six polynomials there (z one row further on, at ζω) and writes down the six values, called evaluations. In a real, far larger field, a wrong polynomial would almost surely give a wrong value at a random point. The six numbers go into the transcript, which answers with v.";
  },
  round5(): string {
    return "Round 5. Anyone could claim six numbers, so the browser proves they come from the committed polynomials. A polynomial minus its true value at a point divides evenly by (X − point), and a false value leaves a remainder. The two results, W_ζ and W_ζω, are the KZG opening proofs.";
  },
  proof(): string {
    return "The finished proof: nine commitments, which are curve points, and the six evaluations, the values read at ζ and ζω. That is all that is sent. Because of the random noise from round 1, two proofs of the same solution look unrelated.";
  },
  transcript(ctx: Ctx): string {
    if (copied(ctx))
      return ctx.mode === "live"
        ? "The program replays the transcript. Right after its key come the public inputs it gathers itself: the bounty's givens and the wallet that signed. That is not the wallet this proof was made for. A different wallet changes the hash, so the challenges differ, and so does PI(ζ)."
        : "The program replays the transcript. Right after its key come the public inputs it gathers itself: the bounty's givens and the wallet that signed, wallet B. But the proof was made for wallet A. A different wallet changes the hash, so the challenges drawn from it differ, and so does PI(ζ).";
    return "Now the program on-chain takes over. It replays the transcript to draw the same challenges, so it absorbs (hashes in) the same things in the same order: its verifying key, then the public inputs it gathers itself (the bounty's givens and the wallet that signed), then the proof's commitments and values. So it gets the random numbers the browser got. It also evaluates the public inputs at ζ, which gives PI(ζ).";
  },
  combine(ctx: Ctx): string {
    return copied(ctx)
      ? "The program adds the commitments into [D], [F] and [E] with its replayed challenges. They are not the ones the proof's openings were made for, so F − E lands in the wrong place."
      : "To save work, the program does not check each commitment on its own. It scales and adds them into a few combined points, drawn as arrows: [D] and [F] from the commitments, and [E] from the claimed values and PI(ζ). Their difference, F − E, goes into the final check.";
  },
  pairing(ctx: Ctx): string {
    return copied(ctx)
      ? "The final check compares two pairings. With the replayed challenges, the right side is built from a different point than the proof needs. The two sides differ, and the proof is rejected."
      : "The final check. A pairing is an operation on two curve points that lets the program compare hidden numbers without seeing them. The program computes two pairings: one from the opening proofs, and one from the opening proofs together with F − E. If the two are equal, every opening was honest, and so was every check before it.";
  },
};
