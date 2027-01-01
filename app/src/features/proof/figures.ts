/**
 * Words and numbers for the schemes' figures (spec 8 "Figures", 15.4, 15.7,
 * 15.12, 15.14, `docs/compute.md`). Each figure is one of three, never mixed:
 * a measurement, marked as measured and on what; else the spec's estimate,
 * with its source; else the stub prover's placeholder, which is not a figure
 * of any scheme.
 */

import type { Figure, FigureUnit, SchemeInfo } from "../../chain/index.ts";
import { measuredFor } from "../../chain/index.ts";
import { formatInteger } from "../../lib/format.ts";
import type { BoxSide } from "../../sudoku/index.ts";

/** Bytes as the spec writes them: 1,024 or 1,000 as "1 KB", 100,000 as "100 KB", else exact. */
function bytesText(value: number): string {
  if (value >= 1_024 && value % 1_024 === 0) return `${formatInteger(value / 1_024)} KB`;
  if (value >= 1_000 && value % 1_000 === 0) return `${formatInteger(value / 1_000)} KB`;
  return `${formatInteger(value)} B`;
}

/** A value in its unit; times are given in milliseconds. */
function unitText(value: number, unit: FigureUnit): string {
  switch (unit) {
    case "bytes":
      return bytesText(value);
    case "compute-units":
      return `${formatInteger(value)} CU`;
    case "transactions":
      return value === 1 ? "1 transaction" : `${formatInteger(value)} transactions`;
    case "seconds":
      return msText(value);
  }
}

/** A spec estimate in words: "192 B to 384 B", "under 1 KB", "over 1 KB". */
function estimateText(figure: Extract<Figure, { measured: false; known: true }>): string {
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

/**
 * Transactions for one typical proof: one, or for a proof that is uploaded (7.5) one that opens
 * the upload, one for each part, and one that verifies and pays.
 */
export function proofTransactions(scheme: SchemeInfo): number {
  return scheme.delivery === "inline" ? 1 : 1 + stubChunks(scheme) + 1;
}

/** Parts of a typical uploaded proof. */
export function stubChunks(scheme: SchemeInfo): number {
  if (scheme.delivery === "inline" || scheme.stub.chunkBytes <= 0) return 0;
  return Math.ceil(scheme.stub.proofBytes / scheme.stub.chunkBytes);
}

/** The stub's whole placeholder proving time, in milliseconds. */
export function stubProveMs(scheme: SchemeInfo): number {
  const s = scheme.stub;
  return s.loadProverMs + s.witnessMs + s.proveMs + s.serialiseMs;
}

/** Milliseconds as "2.7 s" or "800 ms". */
export function msText(ms: number): string {
  if (ms < 1_000) return `${formatInteger(Math.round(ms))} ms`;
  return `${(ms / 1_000).toFixed(1)} s`;
}

/** How a figure is marked (spec 8 "Figures"); "none" when the scheme does not have the board size. */
export type FigureMark = "measured" | "estimate" | "placeholder" | "none";

/** One figure of a scheme for one board size, with its mark. */
export interface FigureRow {
  readonly key: "proof" | "time" | "verify" | "transactions";
  readonly label: string;
  readonly value: string;
  readonly mark: FigureMark;
  /** The mark in a few words: "Measured", "Spec 15.4 estimate", "Placeholder". */
  readonly markText: string;
  /** Where it was measured, the estimate's note, or what the placeholder is. */
  readonly source: string;
}

function row(
  key: FigureRow["key"],
  label: string,
  figure: Figure,
  boxSide: BoxSide,
  placeholder: string,
): FigureRow {
  if (figure.measured) {
    const value = measuredFor(figure, boxSide);
    if (value === null)
      return {
        key,
        label,
        value: "none",
        mark: "none",
        markText: "Not for this size",
        source: "The scheme has no key for this board size.",
      };
    return {
      key,
      label,
      value: unitText(value, figure.unit),
      mark: "measured",
      markText: "Measured",
      source:
        figure.note === null
          ? `Measured: ${figure.where}.`
          : `Measured: ${figure.where}. ${figure.note}`,
    };
  }
  if (figure.known) {
    return {
      key,
      label,
      value: estimateText(figure),
      mark: "estimate",
      markText: `${figure.source.replace("spec", "Spec")} estimate`,
      source:
        figure.note === null
          ? `Estimate from ${figure.source}.`
          : `Estimate from ${figure.source}: ${figure.note}.`,
    };
  }
  return {
    key,
    label,
    value: placeholder,
    mark: "placeholder",
    markText: "Placeholder",
    source: `Placeholder: the stub prover's value, not a figure of this scheme. ${figure.note}`,
  };
}

/** The four figures the menus show for a board size, each with its mark. */
export function figureRows(scheme: SchemeInfo, boxSide: BoxSide): readonly FigureRow[] {
  const f = scheme.figures;
  const txs = proofTransactions(scheme);
  return [
    row("proof", "Proof size", f.proofSize, boxSide, `${formatInteger(scheme.stub.proofBytes)} B`),
    row("time", "Proving", f.browserProvingTime, boxSide, msText(stubProveMs(scheme))),
    row("verify", "Compute", f.verifyCompute, boxSide, "unknown"),
    row("transactions", "Transactions", f.transactions, boxSide, formatInteger(txs)),
  ];
}

/** How the proof travels, in a few words: "Inline · 1 transaction", "Sent in parts · about 51 transactions". */
export function deliveryText(scheme: SchemeInfo): string {
  const txs = proofTransactions(scheme);
  return scheme.delivery === "inline"
    ? "Inline · 1 transaction"
    : `Sent in parts · about ${formatInteger(txs)} transactions`;
}
