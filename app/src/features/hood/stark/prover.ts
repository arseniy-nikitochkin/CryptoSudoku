/**
 * The toy STARK prover. It builds the trace and checks every constraint on it
 * first; on the first broken constraint it stops and makes no proof (spec 8,
 * "Proof lab"). Otherwise it runs the stages in order: extension, trace
 * commitment, composition and quotient, out-of-domain values, the combined
 * (DEEP) polynomial, FRI, grinding, queries, and the serialised proof.
 */

import { createRandom } from "../../../sudoku/random.ts";
import {
  buildTraceColumns,
  CONSTRAINT_KEYS,
  type ConstraintInfo,
  cellOf,
  composeAt,
  constraintBodies,
  constraintsFor,
  permutationCheckIsExact,
  permutationTarget,
  publicColumnsFor,
  TRACE_COLUMNS,
  type TraceColumnKey,
  traceFrame,
} from "./air.ts";
import { encodeElements, leadingZeroBits, toHex } from "./bytes.ts";
import { type Domain, div, mul, pow, squareDomain } from "./field.ts";
import { buildMerkleTree, type MerkleTree, merklePath, pathView } from "./merkle.ts";
import {
  FRI_ROUNDS,
  GRINDING_BITS,
  LDE_SIZE,
  PERMUTATION_GAMMA,
  QUERY_COUNT,
  SALT_BYTES,
  STARK_HIDING_SEED,
  STARK_HIDING_SEED_LABEL,
  TRACE_LENGTH,
} from "./params.ts";
import {
  chunk,
  degree,
  divideByVanishing,
  evaluate,
  evaluateOn,
  interpolate,
  type Poly,
  vanishingAt,
} from "./poly.ts";
import type { Opening, StarkProof } from "./proof.ts";
import { serializeProof } from "./proof.ts";
import {
  absorbPublicInputs,
  type CommittedPoly,
  deepAt,
  distinctFrom,
  fold,
  LDE_DOMAIN,
  nonZero,
  OMEGA,
  OPENINGS,
  openingPoints,
  outOfDomainCheck,
  subscript,
  TRACE_DOMAIN,
  zetaRule,
} from "./protocol.ts";
import { Transcript } from "./transcript.ts";
import type {
  DomainView,
  ExtendedRowView,
  FriRoundView,
  GrindingAttempt,
  OpeningView,
  PolyView,
  QueryView,
  StarkProverView,
  StarkRefusal,
  StarkTraceView,
  TraceCheck,
} from "./types.ts";

const COLUMN_LABELS: Record<TraceColumnKey, { label: string; symbol: string }> = {
  v: { label: "Cell value", symbol: "v" },
  zRow: { label: "Row product so far", symbol: "z_row" },
  zColumn: { label: "Column product so far", symbol: "z_col" },
  zBox: { label: "Box product so far", symbol: "z_box" },
};

/** A domain as drawn. */
export function domainView(label: string, domain: Domain): DomainView {
  return {
    label,
    size: domain.size,
    shift: domain.shift,
    generator: domain.generator,
    points: [...domain.points],
  };
}

function polyView(
  key: string,
  label: string,
  symbol: string,
  coefficients: Poly,
  degreeBound: number,
  onTrace: readonly number[] | null,
): PolyView {
  return {
    key,
    label,
    symbol,
    coefficients: [...coefficients],
    degree: degree(coefficients),
    degreeBound,
    onTrace: onTrace ? [...onTrace] : null,
    onLde: evaluateOn(coefficients, LDE_DOMAIN),
  };
}

/** The trace stage: columns, rows, constraints and the prover's checks up to the first failure. */
export function buildTraceView(
  givens: readonly number[],
  cells: readonly number[],
): StarkTraceView {
  const columns = buildTraceColumns(cells);
  const constraints = constraintsFor(givens);
  const publicColumns = publicColumnsFor(givens, constraints);
  const applies = constraints.map((c) => new Set(c.rows));
  const checks: TraceCheck[] = [];
  let firstFailure: TraceCheck | null = null;
  let total = 0;
  for (let row = 0; row < TRACE_LENGTH; row++) {
    const bodies = constraintBodies(traceFrame(columns, givens, row));
    constraints.forEach((c, j) => {
      if (!applies[j]?.has(row)) return;
      total++;
      if (firstFailure) return;
      const residual = bodies[j] ?? 0;
      const check = { index: checks.length, row, constraint: c.key, residual, ok: residual === 0 };
      checks.push(check);
      if (!check.ok) firstFailure = check;
    });
  }
  const exactness = permutationCheckIsExact(PERMUTATION_GAMMA);
  return {
    columns: TRACE_COLUMNS.map((key) => ({
      key,
      ...COLUMN_LABELS[key],
      values: [...columns[key]],
    })),
    rows: Array.from({ length: TRACE_LENGTH }, (_, index) => ({
      index,
      cell: cellOf(index),
      given: givens[index] ?? 0,
      values: {
        v: columns.v[index] ?? 0,
        zRow: columns.zRow[index] ?? 0,
        zColumn: columns.zColumn[index] ?? 0,
        zBox: columns.zBox[index] ?? 0,
      },
      constraints: constraints.filter((_, j) => applies[j]?.has(index)).map((c) => c.key),
    })),
    constraints,
    publicColumns,
    checks,
    notReached: total - checks.length,
    firstFailure,
    permutation: {
      gamma: PERMUTATION_GAMMA,
      target: permutationTarget(PERMUTATION_GAMMA),
      exact: exactness.exact,
      multisetsChecked: exactness.multisets,
    },
  };
}

function refusalFor(trace: StarkTraceView, check: TraceCheck): StarkRefusal {
  const constraint = trace.constraints.find((c) => c.key === check.constraint) as ConstraintInfo;
  const cell = cellOf(check.row);
  return {
    stage: "trace",
    constraint,
    row: check.row,
    cell,
    check,
    message: `No proof: trace row ${check.row} (board row ${cell.row + 1}, column ${cell.column + 1}) breaks "${constraint.label}", ${constraint.formula}. A wrong solution has no valid trace, so the prover stops here.`,
  };
}

/** What the prover returns: the trace, and either a refusal or every stage and the proof. */
export interface ProverOutput {
  readonly trace: StarkTraceView;
  readonly refusal: StarkRefusal | null;
  readonly stages: StarkProverView | null;
  readonly proof: StarkProof | null;
  readonly bytes: Uint8Array<ArrayBuffer> | null;
}

/** Proves that `cells` solves `givens`, bound to the wallet's 32 bytes. */
export async function proveStark(
  givens: readonly number[],
  cells: readonly number[],
  walletBytes: Uint8Array,
): Promise<ProverOutput> {
  const trace = buildTraceView(givens, cells);
  if (trace.firstFailure) {
    return {
      trace,
      refusal: refusalFor(trace, trace.firstFailure),
      stages: null,
      proof: null,
      bytes: null,
    };
  }
  const random = createRandom(STARK_HIDING_SEED);
  const salt = () => random.bytes(SALT_BYTES);
  const columnValues = trace.columns.map((c) => c.values);

  // Low-degree extension: interpolate each column on H, evaluate on the coset.
  const columnPolys = columnValues.map((values) => interpolate(TRACE_DOMAIN, values));
  const columnLde = columnPolys.map((p) => evaluateOn(p, LDE_DOMAIN));
  const traceRows = LDE_DOMAIN.points.map((_, i) => columnLde.map((col) => col[i] ?? 0));
  const traceSalts = traceRows.map(salt);
  const traceTree = await buildMerkleTree("Extended trace", traceRows, traceSalts);

  const t = await Transcript.start();
  await absorbPublicInputs(t, givens, walletBytes);
  await t.absorb("trace root", traceTree.root);
  const alpha = await t.squeezeElement("constraint combination", "α", nonZero);

  // Composition C(x) = Σ αʲ·selectorⱼ(x)·ruleⱼ(x) on the extension, then Q = C / (x¹⁶ − 1).
  const publicLde = trace.publicColumns.map((c) =>
    evaluateOn(interpolate(TRACE_DOMAIN, c.values), LDE_DOMAIN),
  );
  const [vL, zrL, zcL, zbL] = columnLde as [number[], number[], number[], number[]];
  const at = (col: readonly number[], i: number, rows: number) =>
    col[(i + rows * (LDE_SIZE / TRACE_LENGTH)) % LDE_SIZE] ?? 0;
  const compositionLde = LDE_DOMAIN.points.map(
    (_, i) =>
      composeAt(
        {
          v: at(vL, i, 0),
          zRow: at(zrL, i, 0),
          zRowNext: at(zrL, i, 1),
          zColumn: at(zcL, i, 0),
          zColumnNext: at(zcL, i, 4),
          zBox: at(zbL, i, 0),
          zBoxNext1: at(zbL, i, 1),
          zBoxNext3: at(zbL, i, 3),
          given: publicLde[0]?.[i] ?? 0,
        },
        publicLde.slice(1).map((col) => col[i] ?? 0),
        alpha,
      ).value,
  );
  const compositionPoly = interpolate(LDE_DOMAIN, compositionLde);
  const { remainder } = divideByVanishing(compositionPoly, TRACE_LENGTH);
  const vanishingLde = LDE_DOMAIN.points.map((x) => vanishingAt(TRACE_LENGTH, x));
  const quotientLde = compositionLde.map((c, i) => div(c, vanishingLde[i] ?? 1));
  const quotientPoly = interpolate(LDE_DOMAIN, quotientLde);
  const chunkPolys = [0, 1, 2].map((k) => chunk(quotientPoly, k * TRACE_LENGTH, TRACE_LENGTH));
  if (degree(quotientPoly) >= 3 * TRACE_LENGTH || degree(remainder) >= 0) {
    throw new Error("internal: the quotient is not of low degree although the trace checks passed");
  }
  const chunkLde = chunkPolys.map((p) => evaluateOn(p, LDE_DOMAIN));
  const quotientRows = LDE_DOMAIN.points.map((_, i) => chunkLde.map((col) => col[i] ?? 0));
  const quotientSalts = quotientRows.map(salt);
  const quotientTree = await buildMerkleTree("Quotient", quotientRows, quotientSalts);
  await t.absorb("quotient root", quotientTree.root);

  // Out-of-domain point and values.
  const zetaFrom = t.events.length;
  const zeta = await t.squeezeElement("out-of-domain point", "ζ", zetaRule);
  const redraws = t.events
    .slice(zetaFrom)
    .filter((e) => e.kind === "squeeze" && !e.accepted)
    .map((e) => ({ value: e.value ?? 0, reason: e.note ?? "" }));
  const committed: Record<CommittedPoly, Poly> = {
    v: columnPolys[0] ?? [],
    zRow: columnPolys[1] ?? [],
    zColumn: columnPolys[2] ?? [],
    zBox: columnPolys[3] ?? [],
    q0: chunkPolys[0] ?? [],
    q1: chunkPolys[1] ?? [],
    q2: chunkPolys[2] ?? [],
  };
  const ood = OPENINGS.map((o) => evaluate(committed[o.poly], mul(zeta, pow(OMEGA, o.shift))));
  await t.absorb("out-of-domain values", encodeElements(ood));
  const oodCheck = outOfDomainCheck(trace.publicColumns, CONSTRAINT_KEYS, alpha, zeta, ood);
  if (!oodCheck.holds)
    throw new Error("internal: the out-of-domain equation fails for an honest proof");

  // FRI's first step: combine the openings into one polynomial D(x) of degree below 16.
  const lambda = await t.squeezeElement("opening combination", "λ", nonZero);
  const deepLde = LDE_DOMAIN.points.map(
    (x, i) => deepAt(x, traceRows[i] ?? [], quotientRows[i] ?? [], zeta, ood, lambda).value,
  );
  const deepPoly = interpolate(LDE_DOMAIN, deepLde);

  // FRI: commit, draw β, fold; 64 → 32 → 16 → 8 → 4.
  const rounds: FriRoundView[] = [];
  const roundTrees: MerkleTree[] = [];
  const roundLeaves: number[][][] = [];
  const roundSalts: Uint8Array[][] = [];
  const roundDomains: Domain[] = [];
  const betas: number[] = [];
  let values = deepLde;
  let domain = LDE_DOMAIN;
  for (let round = 0; round < FRI_ROUNDS; round++) {
    const half = domain.size / 2;
    const leaves = Array.from({ length: half }, (_, k) => [values[k] ?? 0, values[k + half] ?? 0]);
    const leafSalts = leaves.map(salt);
    const tree = await buildMerkleTree(`FRI round ${round}`, leaves, leafSalts);
    roundLeaves.push(leaves);
    roundSalts.push(leafSalts);
    await t.absorb(`FRI round ${round} root`, tree.root);
    const beta = await t.squeezeElement(
      `folding challenge, round ${round}`,
      `β${subscript(round)}`,
    );
    rounds.push({
      index: round,
      domain: domainView(`Round ${round}: ${domain.size} points`, domain),
      values: [...values],
      degree: degree(interpolate(domain, values)),
      degreeBound: TRACE_LENGTH >> round,
      tree: tree.view,
      beta,
    });
    roundTrees.push(tree);
    roundDomains.push(domain);
    betas.push(beta);
    const folded = Array.from({ length: half }, (_, k) =>
      fold(values[k] ?? 0, values[k + half] ?? 0, domain.points[k] ?? 1, beta),
    );
    values = folded;
    domain = squareDomain(domain);
  }
  const finalLayer = values;
  const finalDomain = domain;
  const finalCoefficients = interpolate(finalDomain, finalLayer);
  await t.absorb("final layer", encodeElements(finalLayer));

  // Grinding: the first nonce whose hash has the required leading zero bits.
  const groundState = t.stateHex;
  const tried: GrindingAttempt[] = [];
  let nonce = -1;
  for (let start = 0; nonce < 0; start += 32) {
    const nonces = Array.from({ length: 32 }, (_, i) => start + i);
    const hashes = await Promise.all(nonces.map((n) => t.grindingHash(n)));
    for (let i = 0; i < nonces.length && nonce < 0; i++) {
      const hash = hashes[i] as Uint8Array;
      const zeroBits = leadingZeroBits(hash);
      tried.push({ nonce: nonces[i] ?? 0, hashPrefix: toHex(hash.slice(0, 4)), zeroBits });
      if (zeroBits >= GRINDING_BITS) nonce = nonces[i] ?? 0;
    }
  }
  const grind = await t.grind(nonce);

  // Query positions, distinct, in 0..63.
  const positions: number[] = [];
  for (let q = 0; q < QUERY_COUNT; q++) {
    positions.push(
      await t.squeeze(`query position ${q}`, `q${subscript(q)}`, LDE_SIZE, distinctFrom(positions)),
    );
  }

  const openingOf = (
    tree: MerkleTree,
    rows: readonly (readonly number[])[],
    salts: readonly Uint8Array[],
    leafIndex: number,
  ): { view: OpeningView; opening: Opening } => {
    const siblings = merklePath(tree, leafIndex);
    const path = pathView(tree, leafIndex);
    const values = [...(rows[leafIndex] ?? [])];
    const s = salts[leafIndex] as Uint8Array;
    return {
      view: { leafIndex, values, salt: toHex(s), path },
      opening: { values, salt: s, siblings },
    };
  };

  const queries: QueryView[] = [];
  const queryProofs: StarkProof["queries"][number][] = [];
  for (let q = 0; q < QUERY_COUNT; q++) {
    const position = positions[q] ?? 0;
    const x = LDE_DOMAIN.points[position] ?? 1;
    const traceOpening = openingOf(traceTree, traceRows, traceSalts, position);
    const quotientOpening = openingOf(quotientTree, quotientRows, quotientSalts, position);
    const roundViews: QueryView["rounds"][number][] = [];
    const roundOpenings: Opening[] = [];
    for (let round = 0; round < FRI_ROUNDS; round++) {
      const roundDomain = roundDomains[round] as Domain;
      const size = roundDomain.size;
      const half = size / 2;
      const index = position % size;
      const leafIndex = index % half;
      const { view, opening } = openingOf(
        roundTrees[round] as MerkleTree,
        roundLeaves[round] ?? [],
        roundSalts[round] ?? [],
        leafIndex,
      );
      const xk = roundDomain.points[leafIndex] ?? 1;
      const pair: [number, number] = [xk, roundDomain.points[leafIndex + half] ?? 1];
      roundViews.push({
        ...view,
        round,
        index,
        points: pair,
        first: index < half,
        folded: fold(view.values[0] ?? 0, view.values[1] ?? 0, xk, betas[round] ?? 0),
      });
      roundOpenings.push(opening);
    }
    const finalIndex = position % finalLayer.length;
    queries.push({
      query: q,
      position,
      x,
      trace: traceOpening.view,
      quotient: quotientOpening.view,
      deep: deepAt(x, traceOpening.view.values, quotientOpening.view.values, zeta, ood, lambda),
      rounds: roundViews,
      finalIndex,
      finalValue: finalLayer[finalIndex] ?? 0,
    });
    queryProofs.push({
      trace: traceOpening.opening,
      quotient: quotientOpening.opening,
      rounds: roundOpenings,
    });
  }

  const proof: StarkProof = {
    traceRoot: traceTree.root,
    quotientRoot: quotientTree.root,
    ood,
    friRoots: roundTrees.map((r) => r.root),
    finalLayer,
    nonce,
    queries: queryProofs,
  };

  const extendedRows = (
    rows: readonly (readonly number[])[],
    salts: readonly Uint8Array[],
  ): ExtendedRowView[] =>
    rows.map((values, index) => ({
      index,
      x: LDE_DOMAIN.points[index] ?? 0,
      values: [...values],
      salt: toHex(salts[index] as Uint8Array),
    }));

  const constraintKeys = trace.constraints.map((c) => c.key);
  const stages: StarkProverView = {
    lde: {
      traceDomain: domainView("Trace domain H: 16 points", TRACE_DOMAIN),
      ldeDomain: domainView("Extension: the coset 3·⟨g⟩, 64 points", LDE_DOMAIN),
      columns: trace.columns.map((c, k) =>
        polyView(c.key, c.label, c.symbol, columnPolys[k] ?? [], TRACE_LENGTH, c.values),
      ),
      rows: extendedRows(traceRows, traceSalts),
      salt: { seed: STARK_HIDING_SEED, label: STARK_HIDING_SEED_LABEL, bytesPerLeaf: SALT_BYTES },
    },
    traceCommitment: traceTree.view,
    quotient: {
      alpha,
      coefficients: constraintKeys.map((constraint, j) => ({
        constraint,
        coefficient: pow(alpha, j),
      })),
      composition: polyView(
        "composition",
        "Constraint composition",
        "C",
        compositionPoly,
        LDE_SIZE,
        evaluateOn(compositionPoly, TRACE_DOMAIN),
      ),
      vanishing: { formula: "x¹⁶ − 1", onLde: vanishingLde },
      quotient: polyView("quotient", "Quotient", "Q", quotientPoly, 3 * TRACE_LENGTH, null),
      remainder,
      chunks: chunkPolys.map((p, k) =>
        polyView(`q${k}`, `Quotient chunk ${k}`, `Q${subscript(k)}`, p, TRACE_LENGTH, null),
      ),
      rows: extendedRows(quotientRows, quotientSalts),
      tree: quotientTree.view,
    },
    outOfDomain: { zeta, redraws, points: openingPoints(zeta), check: oodCheck },
    deep: {
      lambda,
      formula: "D(x) = Σₖ λᵏ · (fₖ(x) − fₖ(zₖ)) / (x − zₖ)",
      terms: OPENINGS.map((o, k) => ({
        label: o.label,
        point: mul(zeta, pow(OMEGA, o.shift)),
        opened: ood[k] ?? 0,
        coefficient: pow(lambda, k),
      })),
      polynomial: polyView("deep", "Combined polynomial", "D", deepPoly, TRACE_LENGTH, null),
    },
    fri: {
      formula: "f′(x²) = (f(x) + f(−x))/2 + β · (f(x) − f(−x)) / (2x)",
      rounds,
      final: {
        domain: domainView(`Final layer: ${finalDomain.size} points`, finalDomain),
        values: [...finalLayer],
        coefficients: finalCoefficients,
        degree: degree(finalCoefficients),
        constant: finalLayer[0] ?? 0,
      },
    },
    grinding: {
      bits: GRINDING_BITS,
      state: groundState,
      nonce,
      attempts: tried.findIndex((a) => a.nonce === nonce) + 1,
      tried: tried.filter((a) => a.nonce <= nonce),
      hash: toHex(grind.hash),
    },
    queries,
    transcript: [...t.events],
    challenges: { alpha, zeta, lambda, betas, queryPositions: positions },
  };
  return { trace, refusal: null, stages, proof, bytes: serializeProof(proof) };
}
