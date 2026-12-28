/**
 * The toy proof's byte layout: serialising, parsing, and its anatomy by part,
 * for drawing the proof as segments.
 *
 * The layout is fixed by the parameters, so every toy proof has the same size
 * and the same segments:
 * 1. commitments: the trace root, then the quotient root (32 bytes each);
 * 2. evaluations: the 11 out-of-domain values (2 bytes each);
 * 3. FRI roots: one per folding round (32 bytes each);
 * 4. final polynomial: the final layer's 4 values;
 * 5. grinding nonce: 4 bytes, big-endian;
 * 6. query openings, query by query: the trace row, the quotient row and the
 *    pair of every FRI round, each as values, salt and Merkle path.
 * Field elements are 2 bytes little-endian; a value of 257 or more is refused.
 */

import { ELEMENT_BYTES, encodeElements, encodeU32, HASH_BYTES } from "./bytes.ts";
import { P } from "./field.ts";
import {
  FINAL_LAYER_SIZE,
  FRI_ROUNDS,
  LDE_SIZE,
  QUERY_COUNT,
  QUOTIENT_CHUNKS,
  SALT_BYTES,
} from "./params.ts";
import { OPENINGS } from "./protocol.ts";

/** One opened leaf: its values, its salt and its authentication path, leaf level first. */
export interface Opening {
  readonly values: readonly number[];
  readonly salt: Uint8Array;
  readonly siblings: readonly Uint8Array[];
}

/** One query's openings. */
export interface QueryProof {
  readonly trace: Opening;
  readonly quotient: Opening;
  /** FRI rounds 0 to 3: the pair (f(x), f(−x)) at the query's point in that round. */
  readonly rounds: readonly Opening[];
}

/** A toy proof, decoded. */
export interface StarkProof {
  readonly traceRoot: Uint8Array;
  readonly quotientRoot: Uint8Array;
  /** In the order of `OPENINGS`. */
  readonly ood: readonly number[];
  readonly friRoots: readonly Uint8Array[];
  readonly finalLayer: readonly number[];
  readonly nonce: number;
  readonly queries: readonly QueryProof[];
}

/** The parts the proof is drawn in. */
export type ProofPartKey =
  "commitments" | "evaluations" | "fri-roots" | "final-polynomial" | "nonce" | "query-openings";

/** One part of the proof with its size. */
export interface ProofPart {
  readonly key: ProofPartKey;
  readonly label: string;
  /** How spec 8 groups it: commitments, evaluations, final polynomial, query openings, or the grinding nonce. */
  readonly group:
    | "commitments"
    | "evaluations"
    | "final-polynomial"
    | "grinding"
    | "query-openings";
  readonly bytes: number;
}

/** One contiguous run of bytes in the proof. */
export interface ProofSegment {
  /** Unique: "trace-root", "query-2-fri-1-path". */
  readonly key: string;
  readonly part: ProofPartKey;
  readonly kind: "root" | "values" | "salt" | "path" | "nonce";
  readonly label: string;
  readonly offset: number;
  readonly length: number;
  readonly query: number | null;
  readonly opening: "trace" | "quotient" | "fri" | null;
  readonly round: number | null;
}

/** The proof drawn as parts and segments, with sizes. */
export interface ProofAnatomy {
  readonly total: number;
  readonly parts: readonly ProofPart[];
  readonly segments: readonly ProofSegment[];
  /** Inside the query openings: bytes of values, of salts and of path hashes. */
  readonly queryOpenings: {
    readonly values: number;
    readonly salts: number;
    readonly paths: number;
  };
  /** False: these are the toy proof's own bytes. */
  readonly placeholder: false;
}

/** The same parts and segments with sizes scaled to the stub's placeholder proof. */
export interface ScaledProofAnatomy {
  readonly total: number;
  readonly parts: readonly ProofPart[];
  readonly segments: readonly ProofSegment[];
  readonly placeholder: true;
  readonly note: string;
}

const PART_LABELS: Record<ProofPartKey, { label: string; group: ProofPart["group"] }> = {
  commitments: { label: "Trace and quotient commitments", group: "commitments" },
  evaluations: { label: "Out-of-domain evaluations", group: "evaluations" },
  "fri-roots": { label: "FRI round commitments", group: "commitments" },
  "final-polynomial": { label: "Final polynomial", group: "final-polynomial" },
  nonce: { label: "Grinding nonce", group: "grinding" },
  "query-openings": { label: "Query openings with Merkle paths", group: "query-openings" },
};

const PART_ORDER: readonly ProofPartKey[] = [
  "commitments",
  "evaluations",
  "fri-roots",
  "final-polynomial",
  "nonce",
  "query-openings",
];

/** Merkle path length of each tree. */
const TRACE_DEPTH = Math.log2(LDE_SIZE);
const roundDepth = (round: number) => Math.log2((LDE_SIZE >> round) / 2);

/** Values per leaf of each opening. */
const TRACE_WIDTH = 4;
const PAIR_WIDTH = 2;

/** A mutable proof under construction while parsing. */
interface Draft {
  traceRoot: Uint8Array;
  quotientRoot: Uint8Array;
  ood: number[];
  friRoots: Uint8Array[];
  finalLayer: number[];
  nonce: number;
  queries: { trace: MutableOpening; quotient: MutableOpening; rounds: MutableOpening[] }[];
}
interface MutableOpening {
  values: number[];
  salt: Uint8Array;
  siblings: Uint8Array[];
}

type Encoded =
  | { readonly as: "bytes" }
  | { readonly as: "elements" }
  | { readonly as: "path" }
  | { readonly as: "u32" };

interface LayoutEntry {
  readonly segment: ProofSegment;
  readonly encoded: Encoded;
  get(proof: StarkProof): Uint8Array | readonly number[] | readonly Uint8Array[] | number;
  set(draft: Draft, value: Uint8Array | number[] | Uint8Array[] | number): void;
}

function openingOf(draft: Draft, query: number, opening: "trace" | "quotient" | number) {
  const q = draft.queries[query];
  if (!q) throw new Error("query out of range");
  if (opening === "trace") return q.trace;
  if (opening === "quotient") return q.quotient;
  const r = q.rounds[opening];
  if (!r) throw new Error("round out of range");
  return r;
}

function proofOpening(proof: StarkProof, query: number, opening: "trace" | "quotient" | number) {
  const q = proof.queries[query];
  if (!q) throw new RangeError("query out of range");
  if (opening === "trace") return q.trace;
  if (opening === "quotient") return q.quotient;
  const r = q.rounds[opening];
  if (!r) throw new RangeError("round out of range");
  return r;
}

function buildLayout(): readonly LayoutEntry[] {
  const entries: LayoutEntry[] = [];
  let offset = 0;
  const push = (
    segment: Omit<ProofSegment, "offset">,
    encoded: Encoded,
    get: LayoutEntry["get"],
    set: LayoutEntry["set"],
  ) => {
    entries.push({ segment: { ...segment, offset }, encoded, get, set });
    offset += segment.length;
  };
  const top = { query: null, opening: null, round: null } as const;
  push(
    {
      key: "trace-root",
      part: "commitments",
      kind: "root",
      label: "Trace root",
      length: HASH_BYTES,
      ...top,
    },
    { as: "bytes" },
    (p) => p.traceRoot,
    (d, v) => {
      d.traceRoot = v as Uint8Array;
    },
  );
  push(
    {
      key: "quotient-root",
      part: "commitments",
      kind: "root",
      label: "Quotient root",
      length: HASH_BYTES,
      ...top,
    },
    { as: "bytes" },
    (p) => p.quotientRoot,
    (d, v) => {
      d.quotientRoot = v as Uint8Array;
    },
  );
  push(
    {
      key: "ood-values",
      part: "evaluations",
      kind: "values",
      label: `${OPENINGS.length} values at ζ and its shifts`,
      length: OPENINGS.length * ELEMENT_BYTES,
      ...top,
    },
    { as: "elements" },
    (p) => p.ood,
    (d, v) => {
      d.ood = v as number[];
    },
  );
  for (let round = 0; round < FRI_ROUNDS; round++) {
    push(
      {
        key: `fri-${round}-root`,
        part: "fri-roots",
        kind: "root",
        label: `FRI round ${round} root`,
        length: HASH_BYTES,
        query: null,
        opening: "fri",
        round,
      },
      { as: "bytes" },
      (p) => p.friRoots[round] as Uint8Array,
      (d, v) => {
        d.friRoots[round] = v as Uint8Array;
      },
    );
  }
  push(
    {
      key: "final-layer",
      part: "final-polynomial",
      kind: "values",
      label: `Final layer, ${FINAL_LAYER_SIZE} values`,
      length: FINAL_LAYER_SIZE * ELEMENT_BYTES,
      ...top,
    },
    { as: "elements" },
    (p) => p.finalLayer,
    (d, v) => {
      d.finalLayer = v as number[];
    },
  );
  push(
    { key: "nonce", part: "nonce", kind: "nonce", label: "Grinding nonce", length: 4, ...top },
    { as: "u32" },
    (p) => p.nonce,
    (d, v) => {
      d.nonce = v as number;
    },
  );
  for (let query = 0; query < QUERY_COUNT; query++) {
    const openings: { name: "trace" | "quotient" | number; width: number; depth: number }[] = [
      { name: "trace", width: TRACE_WIDTH, depth: TRACE_DEPTH },
      { name: "quotient", width: QUOTIENT_CHUNKS, depth: TRACE_DEPTH },
      ...Array.from({ length: FRI_ROUNDS }, (_, r) => ({
        name: r,
        width: PAIR_WIDTH,
        depth: roundDepth(r),
      })),
    ];
    for (const { name, width, depth } of openings) {
      const opening: ProofSegment["opening"] = typeof name === "number" ? "fri" : name;
      const round = typeof name === "number" ? name : null;
      const base =
        typeof name === "number" ? `query-${query}-fri-${name}` : `query-${query}-${name}`;
      const what =
        typeof name === "number"
          ? `FRI round ${name} pair`
          : name === "trace"
            ? "extended trace row"
            : "quotient row";
      const common = { part: "query-openings" as const, query, opening, round };
      push(
        {
          key: `${base}-values`,
          kind: "values",
          label: `Query ${query}: ${what}`,
          length: width * ELEMENT_BYTES,
          ...common,
        },
        { as: "elements" },
        (p) => proofOpening(p, query, name).values,
        (d, v) => {
          openingOf(d, query, name).values = v as number[];
        },
      );
      push(
        {
          key: `${base}-salt`,
          kind: "salt",
          label: `Query ${query}: ${what} salt`,
          length: SALT_BYTES,
          ...common,
        },
        { as: "bytes" },
        (p) => proofOpening(p, query, name).salt,
        (d, v) => {
          openingOf(d, query, name).salt = v as Uint8Array;
        },
      );
      push(
        {
          key: `${base}-path`,
          kind: "path",
          label: `Query ${query}: ${what} path, ${depth} hashes`,
          length: depth * HASH_BYTES,
          ...common,
        },
        { as: "path" },
        (p) => proofOpening(p, query, name).siblings,
        (d, v) => {
          openingOf(d, query, name).siblings = v as Uint8Array[];
        },
      );
    }
  }
  return entries;
}

const LAYOUT = buildLayout();

/** Bytes of every toy proof. */
export const PROOF_BYTES = LAYOUT.reduce((sum, e) => sum + e.segment.length, 0);

/** Serialises a proof into its fixed layout. */
export function serializeProof(proof: StarkProof): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(PROOF_BYTES);
  for (const { segment, encoded, get } of LAYOUT) {
    const value = get(proof);
    let bytes: Uint8Array;
    if (encoded.as === "elements") bytes = encodeElements(value as readonly number[]);
    else if (encoded.as === "u32") bytes = encodeU32(value as number);
    else if (encoded.as === "path") {
      const siblings = value as readonly Uint8Array[];
      bytes = new Uint8Array(segment.length);
      siblings.forEach((s, i) => {
        bytes.set(s, i * HASH_BYTES);
      });
    } else bytes = value as Uint8Array;
    if (bytes.length !== segment.length) {
      throw new RangeError(
        `segment ${segment.key} has ${bytes.length} bytes, expected ${segment.length}`,
      );
    }
    out.set(bytes, segment.offset);
  }
  return out;
}

/** Why a byte string is not a toy proof. */
export interface ProofParseError {
  readonly reason: string;
  readonly offset: number | null;
  readonly segment: string | null;
}

/** Parses the fixed layout, refusing a wrong length or a field element of 257 or more. */
export function parseProof(
  bytes: Uint8Array,
):
  | { readonly ok: true; readonly proof: StarkProof }
  | { readonly ok: false; readonly error: ProofParseError } {
  if (bytes.length !== PROOF_BYTES) {
    return {
      ok: false,
      error: {
        reason: `${bytes.length} bytes where a toy proof has ${PROOF_BYTES}`,
        offset: null,
        segment: null,
      },
    };
  }
  const blank = (): MutableOpening => ({ values: [], salt: new Uint8Array(0), siblings: [] });
  const draft: Draft = {
    traceRoot: new Uint8Array(0),
    quotientRoot: new Uint8Array(0),
    ood: [],
    friRoots: [],
    finalLayer: [],
    nonce: 0,
    queries: Array.from({ length: QUERY_COUNT }, () => ({
      trace: blank(),
      quotient: blank(),
      rounds: Array.from({ length: FRI_ROUNDS }, blank),
    })),
  };
  for (const { segment, encoded, set } of LAYOUT) {
    const slice = bytes.slice(segment.offset, segment.offset + segment.length);
    if (encoded.as === "elements") {
      const values: number[] = [];
      for (let i = 0; i < slice.length; i += ELEMENT_BYTES) {
        const v = (slice[i] ?? 0) | ((slice[i + 1] ?? 0) << 8);
        if (v >= P) {
          return {
            ok: false,
            error: {
              reason: `field element ${v} is not below ${P}`,
              offset: segment.offset + i,
              segment: segment.key,
            },
          };
        }
        values.push(v);
      }
      set(draft, values);
    } else if (encoded.as === "u32") {
      set(draft, new DataView(slice.buffer).getUint32(0, false));
    } else if (encoded.as === "path") {
      const siblings: Uint8Array[] = [];
      for (let i = 0; i < slice.length; i += HASH_BYTES)
        siblings.push(slice.slice(i, i + HASH_BYTES));
      set(draft, siblings);
    } else set(draft, slice);
  }
  return { ok: true, proof: draft };
}

/** The toy proof's anatomy: parts and segments with their byte counts. */
export function proofAnatomy(): ProofAnatomy {
  const segments = LAYOUT.map((e) => e.segment);
  const parts = PART_ORDER.map((key) => ({
    key,
    label: PART_LABELS[key].label,
    group: PART_LABELS[key].group,
    bytes: segments.filter((s) => s.part === key).reduce((sum, s) => sum + s.length, 0),
  }));
  const inQueries = (kind: ProofSegment["kind"]) =>
    segments
      .filter((s) => s.part === "query-openings" && s.kind === kind)
      .reduce((sum, s) => sum + s.length, 0);
  return {
    total: PROOF_BYTES,
    parts,
    segments,
    queryOpenings: {
      values: inQueries("values"),
      salts: inQueries("salt"),
      paths: inQueries("path"),
    },
    placeholder: false,
  };
}

/** Splits `total` in proportion to `weights`, rounding by largest remainder so the parts add up. */
function apportion(weights: readonly number[], total: number): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  const exact = weights.map((w) => (w * total) / sum);
  const out = exact.map(Math.floor);
  let left = total - out.reduce((a, b) => a + b, 0);
  const order = exact
    .map((e, i) => ({ i, rest: e - Math.floor(e) }))
    .sort((a, b) => b.rest - a.rest || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    out[i] = (out[i] ?? 0) + 1;
    left--;
  }
  return out;
}

/**
 * The toy proof's anatomy scaled to `totalBytes`, for the live run, whose stub
 * sends that many random bytes. Proportions only: placeholder sizes, not a
 * measurement of any proof.
 */
export function scaledProofAnatomy(totalBytes: number): ScaledProofAnatomy {
  const base = proofAnatomy();
  const lengths = apportion(
    base.segments.map((s) => s.length),
    totalBytes,
  );
  let offset = 0;
  const segments = base.segments.map((s, i) => {
    const length = lengths[i] ?? 0;
    const scaled = { ...s, offset, length };
    offset += length;
    return scaled;
  });
  const parts = base.parts.map((p) => ({
    ...p,
    bytes: segments.filter((s) => s.part === p.key).reduce((sum, s) => sum + s.length, 0),
  }));
  return {
    total: totalBytes,
    parts,
    segments,
    placeholder: true,
    note: `Placeholder proportions: the toy proof's ${PROOF_BYTES} bytes, part by part, scaled to the stub's ${totalBytes} placeholder bytes. Not a measurement.`,
  };
}

/** The upload of a proof in chunks of `chunkBytes`, as offsets and lengths. */
export function uploadChunks(
  totalBytes: number,
  chunkBytes: number,
): readonly { readonly index: number; readonly offset: number; readonly length: number }[] {
  const chunks: { index: number; offset: number; length: number }[] = [];
  for (let offset = 0, index = 0; offset < totalBytes; offset += chunkBytes, index++) {
    chunks.push({ index, offset, length: Math.min(chunkBytes, totalBytes - offset) });
  }
  return chunks;
}
