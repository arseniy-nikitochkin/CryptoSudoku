/**
 * Words and numbers for the proof-mode preview's figures (spec 8, 15.4, 15.5,
 * 15.7). Two kinds, never mixed: the spec's estimates, with their source, and
 * the stub provers' placeholders, which are not figures of any scheme.
 */

import type { Figure, FigureUnit, SchemeInfo } from "../../chain/index.ts";
import { formatInteger } from "../../lib/format.ts";

/** Bytes as the spec writes them: 1,024 or 1,000 as "1 KB", 100,000 as "100 KB", else exact. */
function bytesText(value: number): string {
  if (value >= 1_024 && value % 1_024 === 0) return `${formatInteger(value / 1_024)} KB`;
  if (value >= 1_000 && value % 1_000 === 0) return `${formatInteger(value / 1_000)} KB`;
  return `${formatInteger(value)} B`;
}

function unitText(value: number, unit: FigureUnit): string {
  switch (unit) {
    case "bytes":
      return bytesText(value);
    case "compute-units":
      return `${formatInteger(value)} CU`;
    case "transactions":
      return value === 1 ? "1 transaction" : `${formatInteger(value)} transactions`;
    case "seconds":
      return `${formatInteger(value)} s`;
  }
}

/** A spec estimate in words: "128 B to 256 B", "under 1 KB", "about 968,000 CU", "none in the spec". */
export function estimateText(figure: Figure): string {
  if (!figure.known) return "none in the spec";
  const about = figure.approximate ? "about " : "";
  const { min, max, unit } = figure;
  if (min !== null && max !== null) {
    if (min === max) return `${about}${unitText(min, unit)}`;
    return `${unitText(min, unit)} to ${unitText(max, unit)}`;
  }
  if (max !== null) return `${figure.approximate ? "up to about" : "under"} ${unitText(max, unit)}`;
  if (min !== null) return `over ${unitText(min, unit)}`;
  return "none in the spec";
}

/** Where an estimate comes from: "spec 15.4", or the reason there is none. */
export function estimateSource(figure: Figure): string {
  return figure.known ? figure.source : figure.note;
}

/** Transactions the stub sends for one proof: one inline; buffer, chunks, verify steps and the final one, chunked. */
export function stubTransactions(scheme: SchemeInfo): number {
  if (scheme.delivery === "inline") return 1;
  return 1 + stubChunks(scheme) + scheme.stub.verifyTransactions + 1;
}

/** Upload transactions of a chunked stub proof. */
export function stubChunks(scheme: SchemeInfo): number {
  if (scheme.delivery === "inline" || scheme.stub.chunkBytes <= 0) return 0;
  return Math.ceil(scheme.stub.proofBytes / scheme.stub.chunkBytes);
}

/** The stub's whole placeholder proving time, in milliseconds. */
export function stubProveMs(scheme: SchemeInfo): number {
  const s = scheme.stub;
  return s.loadProverMs + s.witnessMs + s.proveMs + s.serialiseMs;
}

/**
 * What one verification step of a chunked STARK proof checks (spec 8): the
 * first replays the transcript and makes the grinding and out-of-domain
 * checks, the last
 * checks the final polynomial, and the ones between check batches of queries.
 */
export function verifyStepTopic(index: number, total: number): string {
  if (total <= 1) return "The whole proof";
  if (index === 0) return "Transcript, grinding and out-of-domain check";
  if (index === total - 1) return "Final polynomial";
  const batches = total - 2;
  return batches === 1 ? "Queries" : `Queries, batch ${index} of ${batches}`;
}

/** Milliseconds as "2.7 s" or "800 ms". */
export function msText(ms: number): string {
  if (ms < 1_000) return `${formatInteger(Math.round(ms))} ms`;
  return `${(ms / 1_000).toFixed(1)} s`;
}

/** One row of the comparison: the spec's estimate and the stub's placeholder. */
export interface FigureRow {
  readonly key: "proof" | "time" | "verify" | "transactions";
  readonly label: string;
  readonly estimate: string;
  readonly source: string;
  /** The estimate with its section, "Spec 15.4: 128 B to 256 B", or "Spec: none". */
  readonly cited: string;
  readonly placeholder: string;
}

function cited(figure: Figure): string {
  if (!figure.known) return "Spec: none";
  return `Spec ${figure.source.replace("spec ", "")}: ${estimateText(figure)}`;
}

/** The four figures the menus show, each as estimate and placeholder. */
export function figureRows(scheme: SchemeInfo): readonly FigureRow[] {
  const f = scheme.figures;
  const txs = stubTransactions(scheme);
  return [
    {
      key: "proof",
      label: "Proof size",
      estimate: estimateText(f.proofSize),
      source: estimateSource(f.proofSize),
      cited: cited(f.proofSize),
      placeholder: `${formatInteger(scheme.stub.proofBytes)} B`,
    },
    {
      key: "time",
      label: "Proving",
      estimate: estimateText(f.browserProvingTime),
      source: estimateSource(f.browserProvingTime),
      cited: cited(f.browserProvingTime),
      placeholder: msText(stubProveMs(scheme)),
    },
    {
      key: "verify",
      label: "Verify",
      estimate: estimateText(f.verifyCompute),
      source: estimateSource(f.verifyCompute),
      cited: cited(f.verifyCompute),
      placeholder: `${formatInteger(scheme.stub.verifyComputeUnits)} CU`,
    },
    {
      key: "transactions",
      label: "Transactions",
      estimate: estimateText(f.transactions),
      source: estimateSource(f.transactions),
      cited: cited(f.transactions),
      placeholder: txs === 1 ? "1" : formatInteger(txs),
    },
  ];
}

/** How the proof travels, in a few words: "Inline · 1 transaction", "Chunked · 31 transactions". */
export function deliveryText(scheme: SchemeInfo): string {
  const txs = stubTransactions(scheme);
  return scheme.delivery === "inline"
    ? "Inline · 1 transaction"
    : `Chunked · ${formatInteger(txs)} transactions`;
}
