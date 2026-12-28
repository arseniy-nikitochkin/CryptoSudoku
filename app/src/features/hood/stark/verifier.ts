/**
 * The toy STARK verifier. It reads only the public inputs (givens and wallet)
 * and the proof bytes, replays the transcript, and makes every check. The
 * checks are grouped into the preview's 8 on-chain steps (spec 8); the
 * grouping and order are illustrative:
 *
 * 1. Transcript, grinding and out-of-domain check: parse the proof, replay the
 *    transcript from the public inputs, check `C(ζ) = Q(ζ)·(ζ¹⁶ − 1)`, then the
 *    grinding. The out-of-domain check comes first, as in the transcript.
 * 2. The extended-trace row at each query position, with its Merkle path.
 * 3. The quotient row at each position, with its Merkle path.
 * 4. FRI round 0: its pair and path, and D(x) from the rows of steps 2 and 3
 *    against the round's value at x.
 * 5–7. FRI rounds 1 to 3: each pair and path, and the fold of the previous
 *    round's pair against it.
 * 8. The final polynomial: degree below 1, and the fold of round 3 against it.
 */

import { schemeByKey } from "../../../chain/schemes.ts";
import { verifyStepTopic } from "../../proof/figures.ts";
import { CONSTRAINT_KEYS, constraintsFor, publicColumnsFor } from "./air.ts";
import { encodeElements, toHex } from "./bytes.ts";
import { type Domain, squareDomain } from "./field.ts";
import { hashLeaf, sameBytes, walkPath } from "./merkle.ts";
import { FINAL_LAYER_SIZE, FRI_ROUNDS, GRINDING_BITS, LDE_SIZE, QUERY_COUNT } from "./params.ts";
import { degree, interpolate } from "./poly.ts";
import { type Opening, parseProof } from "./proof.ts";
import {
  absorbPublicInputs,
  deepAt,
  distinctFrom,
  fold,
  LDE_DOMAIN,
  nonZero,
  type OutOfDomainCheck,
  outOfDomainCheck,
  subscript,
  zetaRule,
} from "./protocol.ts";
import { Transcript } from "./transcript.ts";
import type {
  StarkChallenges,
  StarkCheck,
  StarkVerification,
  StarkVerifyStep,
  VerifierQueryView,
  WalletView,
} from "./types.ts";

/** On-chain verification steps of the preview (spec 8). */
export const VERIFY_STEPS = 8;

const STARK_STUB = schemeByKey("stark-plonky3").stub;

/** Placeholder compute of each step: the stub's 9.4 million over its 8 steps. */
export const STEP_COMPUTE_UNITS = Math.round(STARK_STUB.verifyComputeUnits / VERIFY_STEPS);

const STEP_SUMMARIES: readonly string[] = [
  "Replays the transcript from the public inputs and the proof's commitments, checks the out-of-domain equation, then the grinding.",
  "Opens the extended trace at the 4 query positions and checks each Merkle path.",
  "Opens the quotient at the 4 query positions and checks each Merkle path.",
  "Combines the openings into D(x) at each position and checks it against FRI round 0, with its path.",
  "Checks FRI round 1's pairs and paths, and that folding round 0 gives them.",
  "Checks FRI round 2's pairs and paths, and that folding round 1 gives them.",
  "Checks FRI round 3's pairs and paths, and that folding round 2 gives them.",
  "Folds round 3 into the final layer and checks that the final polynomial has degree below 1.",
];

type CheckInput = Omit<StarkCheck, "query" | "round" | "expected" | "actual"> &
  Partial<Pick<StarkCheck, "query" | "round" | "expected" | "actual">>;

function check(input: CheckInput): StarkCheck {
  return { query: null, round: null, expected: null, actual: null, ...input };
}

function stepsFrom(checks: readonly StarkCheck[]): {
  steps: StarkVerifyStep[];
  firstFailure: StarkCheck | null;
} {
  let failedAt = -1;
  let firstFailure: StarkCheck | null = null;
  const steps: StarkVerifyStep[] = [];
  for (let index = 0; index < VERIFY_STEPS; index++) {
    const own = checks.filter((c) => c.step === index + 1);
    const failed = own.find((c) => !c.pass) ?? null;
    let outcome: StarkVerifyStep["outcome"];
    if (failedAt >= 0) outcome = "not-reached";
    else if (failed) {
      outcome = "fail";
      failedAt = index;
      firstFailure = failed;
    } else outcome = "pass";
    steps.push({
      index,
      number: index + 1,
      title: verifyStepTopic(index, VERIFY_STEPS),
      summary: STEP_SUMMARIES[index] ?? "",
      checks: own,
      outcome,
      computeUnits: STEP_COMPUTE_UNITS,
      computePlaceholder: true,
    });
  }
  return { steps, firstFailure };
}

async function pathCheck(
  opening: Opening,
  leafIndex: number,
  root: Uint8Array,
): Promise<{ pass: boolean; computed: string }> {
  const leafHash = await hashLeaf(opening.values, opening.salt);
  const walked = await walkPath(leafIndex, leafHash, opening.siblings);
  return { pass: sameBytes(walked.root, root), computed: walked.computedRoot };
}

/**
 * Verifies `bytes` against the public inputs. Every check is evaluated when
 * the proof parses; steps after the first failing one are marked not reached.
 */
export async function verifyStark(
  bytes: Uint8Array,
  givens: readonly number[],
  wallet: WalletView & { readonly bytes: Uint8Array },
): Promise<StarkVerification> {
  const publicInputs = {
    givens: [...givens],
    wallet: { address: wallet.address, hex: wallet.hex },
  };
  const t = await Transcript.start();
  await absorbPublicInputs(t, givens, wallet.bytes);
  const parsed = parseProof(bytes);
  if (!parsed.ok) {
    const layout = check({
      id: "layout",
      kind: "layout",
      step: 1,
      label: "Proof layout",
      detail: parsed.error.reason,
      pass: false,
      expected: "a toy proof in its fixed layout",
      actual: parsed.error.segment
        ? `${parsed.error.segment} at byte ${parsed.error.offset}`
        : null,
    });
    const { steps, firstFailure } = stepsFrom([layout]);
    return {
      accepted: false,
      firstFailure,
      steps,
      checks: [layout],
      publicInputs,
      transcript: [...t.events],
      challenges: null,
      outOfDomain: null,
      queries: [],
      orderIllustrative: true,
    };
  }
  const proof = parsed.proof;
  const checks: StarkCheck[] = [
    check({
      id: "layout",
      kind: "layout",
      step: 1,
      label: "Proof layout",
      detail: `${bytes.length} bytes in the fixed layout, every field element below 257.`,
      pass: true,
    }),
  ];

  // Step 1: replay the transcript.
  await t.absorb("trace root", proof.traceRoot);
  const alpha = await t.squeezeElement("constraint combination", "α", nonZero);
  await t.absorb("quotient root", proof.quotientRoot);
  const zeta = await t.squeezeElement("out-of-domain point", "ζ", zetaRule);
  await t.absorb("out-of-domain values", encodeElements(proof.ood));
  const lambda = await t.squeezeElement("opening combination", "λ", nonZero);
  const betas: number[] = [];
  for (let round = 0; round < FRI_ROUNDS; round++) {
    await t.absorb(`FRI round ${round} root`, proof.friRoots[round] as Uint8Array);
    betas.push(await t.squeezeElement(`folding challenge, round ${round}`, `β${subscript(round)}`));
  }
  await t.absorb("final layer", encodeElements(proof.finalLayer));
  const grind = await t.grind(proof.nonce);
  const positions: number[] = [];
  for (let q = 0; q < QUERY_COUNT; q++) {
    positions.push(
      await t.squeeze(`query position ${q}`, `q${subscript(q)}`, LDE_SIZE, distinctFrom(positions)),
    );
  }
  const challenges: StarkChallenges = { alpha, zeta, lambda, betas, queryPositions: positions };

  const constraints = constraintsFor(givens);
  const ood: OutOfDomainCheck = outOfDomainCheck(
    publicColumnsFor(givens, constraints),
    CONSTRAINT_KEYS,
    alpha,
    zeta,
    proof.ood,
  );
  checks.push(
    check({
      id: "ood",
      kind: "out-of-domain",
      step: 1,
      label: "Out-of-domain check",
      detail: `At ζ = ${zeta}: C(ζ) = ${ood.composition} from the opened trace values; Q(ζ)·(ζ¹⁶ − 1) = ${ood.quotient}·${ood.vanishing} = ${ood.expected}.`,
      pass: ood.holds,
      expected: String(ood.expected),
      actual: String(ood.composition),
    }),
    check({
      id: "grinding",
      kind: "grinding",
      step: 1,
      label: "Grinding",
      detail: `SHA-256(state ‖ nonce ${proof.nonce}) starts with ${grind.zeroBits} zero bits; ${GRINDING_BITS} are required.`,
      pass: grind.zeroBits >= GRINDING_BITS,
      expected: `≥ ${GRINDING_BITS} zero bits`,
      actual: `${grind.zeroBits} zero bits`,
    }),
  );

  // Steps 2 to 8, query by query within each step.
  const domains: Domain[] = [LDE_DOMAIN];
  for (let r = 1; r <= FRI_ROUNDS; r++) domains.push(squareDomain(domains[r - 1] as Domain));
  const leafIndexIn = (round: number, position: number) => {
    const size = (domains[round] as Domain).size;
    return (position % size) % (size / 2);
  };
  // Every path is independent, so they are hashed concurrently.
  const paths = await Promise.all(
    proof.queries.map(async (opened, q) => {
      const position = positions[q] ?? 0;
      const [trace, quotient, ...rounds] = await Promise.all([
        pathCheck(opened.trace, position, proof.traceRoot),
        pathCheck(opened.quotient, position, proof.quotientRoot),
        ...opened.rounds.map((r, round) =>
          pathCheck(r, leafIndexIn(round, position), proof.friRoots[round] as Uint8Array),
        ),
      ]);
      return { trace, quotient, rounds };
    }),
  );
  const queryViews: VerifierQueryView[] = [];
  const stepChecks: StarkCheck[][] = Array.from({ length: VERIFY_STEPS + 1 }, () => []);
  for (let q = 0; q < QUERY_COUNT; q++) {
    const position = positions[q] ?? 0;
    const opened = proof.queries[q];
    const openedPaths = paths[q];
    if (!opened || !openedPaths) continue;
    const x = LDE_DOMAIN.points[position] ?? 1;

    const tracePath = openedPaths.trace;
    stepChecks[2]?.push(
      check({
        id: `query-${q}-trace-path`,
        kind: "trace-path",
        step: 2,
        label: `Query ${q}: extended trace row ${position}`,
        detail: "The salted row and its path give the trace root.",
        pass: tracePath.pass,
        query: q,
        expected: toHex(proof.traceRoot),
        actual: tracePath.computed,
      }),
    );
    const quotientPath = openedPaths.quotient;
    stepChecks[3]?.push(
      check({
        id: `query-${q}-quotient-path`,
        kind: "quotient-path",
        step: 3,
        label: `Query ${q}: quotient row ${position}`,
        detail: "The salted row and its path give the quotient root.",
        pass: quotientPath.pass,
        query: q,
        expected: toHex(proof.quotientRoot),
        actual: quotientPath.computed,
      }),
    );

    const deep = deepAt(x, opened.trace.values, opened.quotient.values, zeta, proof.ood, lambda);
    const rounds: VerifierQueryView["rounds"][number][] = [];
    let carried = deep.value;
    let carriedLabel = "D(x)";
    for (let round = 0; round < FRI_ROUNDS; round++) {
      const domain = domains[round] as Domain;
      const half = domain.size / 2;
      const index = position % domain.size;
      const leafIndex = index % half;
      const pairOpening = opened.rounds[round] as Opening;
      const pair: [number, number] = [pairOpening.values[0] ?? 0, pairOpening.values[1] ?? 0];
      const atQuery = index < half ? pair[0] : pair[1];
      const step = 4 + round;
      const path = openedPaths.rounds[round] as { pass: boolean; computed: string };
      stepChecks[step]?.push(
        check({
          id: `query-${q}-fri-${round}-path`,
          kind: "fri-path",
          step,
          label: `Query ${q}: FRI round ${round} pair ${leafIndex}`,
          detail: `The salted pair and its path give round ${round}'s root.`,
          pass: path.pass,
          query: q,
          round,
          expected: toHex(proof.friRoots[round] as Uint8Array),
          actual: path.computed,
        }),
        check({
          id: round === 0 ? `query-${q}-deep` : `query-${q}-fold-${round}`,
          kind: round === 0 ? "deep" : "fold",
          step,
          label:
            round === 0
              ? `Query ${q}: combined value at x = ${x}`
              : `Query ${q}: fold of round ${round - 1} into round ${round}`,
          detail:
            round === 0
              ? "D(x), computed from the opened rows and the out-of-domain values, equals round 0's value at x."
              : `Folding round ${round - 1}'s pair with β${subscript(round - 1)} gives round ${round}'s value at index ${index}.`,
          pass: carried === atQuery,
          query: q,
          round,
          expected: `${carriedLabel} = ${carried}`,
          actual: String(atQuery),
        }),
      );
      const folded = fold(pair[0], pair[1], domain.points[leafIndex] ?? 1, betas[round] ?? 0);
      rounds.push({ round, index, leafIndex, pair, folded });
      carried = folded;
      carriedLabel = `fold of round ${round}`;
    }
    const finalIndex = position % FINAL_LAYER_SIZE;
    stepChecks[8]?.push(
      check({
        id: `query-${q}-final`,
        kind: "final-value",
        step: 8,
        label: `Query ${q}: fold of round ${FRI_ROUNDS - 1} into the final layer`,
        detail: `Folding round ${FRI_ROUNDS - 1}'s pair with β${subscript(FRI_ROUNDS - 1)} gives the final layer's value at index ${finalIndex}.`,
        pass: carried === (proof.finalLayer[finalIndex] ?? -1),
        query: q,
        round: FRI_ROUNDS,
        expected: `${carriedLabel} = ${carried}`,
        actual: String(proof.finalLayer[finalIndex]),
      }),
    );
    queryViews.push({ query: q, position, x, deepValue: deep.value, rounds, finalIndex });
  }
  const finalDomain = domains[FRI_ROUNDS] as Domain;
  const finalCoefficients = interpolate(finalDomain, proof.finalLayer);
  const finalDegree = degree(finalCoefficients);
  stepChecks[8]?.unshift(
    check({
      id: "final-degree",
      kind: "final-degree",
      step: 8,
      label: "Final polynomial has degree below 1",
      detail: `The final layer's ${FINAL_LAYER_SIZE} values interpolate to coefficients [${finalCoefficients.join(", ")}]: degree ${finalDegree}.`,
      pass: finalDegree < 1,
      round: FRI_ROUNDS,
      expected: "degree below 1 (a constant)",
      actual: `degree ${finalDegree}`,
    }),
  );
  for (let s = 2; s <= VERIFY_STEPS; s++) checks.push(...(stepChecks[s] ?? []));

  const { steps, firstFailure } = stepsFrom(checks);
  return {
    accepted: firstFailure === null,
    firstFailure,
    steps,
    checks,
    publicInputs,
    transcript: [...t.events],
    challenges,
    outOfDomain: ood,
    queries: queryViews,
    orderIllustrative: true,
  };
}
