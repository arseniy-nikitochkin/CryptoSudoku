/**
 * A Merkle tree drawn level by level: salted leaves at the bottom, hashes
 * climbing to the root. Used for the trace and quotient commitments.
 */

import { Fragment, type ReactNode } from "react";
import type { MerkleTreeView } from "../merkle.ts";
import { countIn, n2, span } from "./geometry.ts";
import { Label, STARK, share } from "./kit.tsx";

/** Geometry of a drawn tree. */
export interface TreeLayout {
  readonly x0: number;
  readonly x1: number;
  /** y of the leaves' hashes. */
  readonly leafY: number;
  /** Vertical distance between levels. */
  readonly gap: number;
}

/** Centre x of node `i` at `level` (0 = leaves) of a tree with `leaves` leaves. */
export function nodeX(layout: TreeLayout, leaves: number, level: number, i: number): number {
  const pitch = (layout.x1 - layout.x0) / leaves;
  return layout.x0 + (i + 0.5) * pitch * 2 ** level;
}

/** y of `level`. */
export function levelY(layout: TreeLayout, level: number): number {
  return layout.leafY - level * layout.gap;
}

/**
 * The tree. `hash` goes from 0 to 1 across the levels, leaves first; levels
 * appear in turn. Short hex labels the narrow top levels. With `tree` null,
 * a tree of `leaves` leaves is drawn without values.
 */
export function MerkleTreeFigure({
  layout,
  tree,
  leaves,
  rows,
  hash,
  labelLevels = 3,
}: {
  layout: TreeLayout;
  tree: MerkleTreeView | null;
  leaves: number;
  /** 0 to 1: how many leaf rows are shown. */
  rows: number;
  hash: number;
  /** How many levels under the root carry hex labels. */
  labelLevels?: number;
}) {
  const depth = Math.round(Math.log2(leaves));
  const pitch = (layout.x1 - layout.x0) / leaves;
  const cellW = Math.min(5, pitch - 1.6);
  const shownRows = countIn(rows, leaves, 0, 1);
  const parts: ReactNode[] = [];

  // Leaf rows: one small cell per value, shaded by the value; then the salt.
  for (let j = 0; j < shownRows; j++) {
    const values = tree?.leaves[j]?.values ?? [128, 128, 128, 128];
    const x = nodeX(layout, leaves, 0, j) - cellW / 2;
    parts.push(
      <g key={`row${j}`}>
        {values.map((v, k) => (
          <rect
            // biome-ignore lint/suspicious/noArrayIndexKey: a leaf's cells are positional
            key={k}
            x={n2(x)}
            y={n2(layout.leafY + 8 + k * 4.2)}
            width={n2(cellW)}
            height={3.4}
            rx={0.8}
            opacity={tree ? n2(0.25 + 0.75 * share(v)) : 0.35}
            className={tree ? STARK.fill : "fill-line-strong"}
          />
        ))}
        <circle
          cx={n2(x + cellW / 2)}
          cy={n2(layout.leafY + 12 + values.length * 4.2)}
          r={1.1}
          className="fill-ink-faint"
        />
      </g>,
    );
  }

  for (let level = 0; level <= depth; level++) {
    const count = leaves >> level;
    const t = span(hash, level / (depth + 1), (level + 1) / (depth + 1));
    const shown = countIn(t, count, 0, 1);
    const y = levelY(layout, level);
    const labelled = level >= depth - labelLevels && level < depth;
    for (let i = 0; i < shown; i++) {
      const x = nodeX(layout, leaves, level, i);
      const hex = tree?.levels[level]?.[i];
      parts.push(
        <Fragment key={`n${level}-${i}`}>
          {level > 0 ? (
            <path
              d={`M${n2(nodeX(layout, leaves, level - 1, 2 * i))} ${n2(y + layout.gap)}L${n2(x)} ${n2(y)}L${n2(nodeX(layout, leaves, level - 1, 2 * i + 1))} ${n2(y + layout.gap)}`}
              fill="none"
              strokeWidth={0.7}
              className="stroke-line-strong"
            />
          ) : (
            <path
              d={`M${n2(x)} ${n2(y + 6)}V${n2(y + 2)}`}
              strokeWidth={0.6}
              className="stroke-line-strong"
            />
          )}
          {level === 0 ? (
            <rect
              x={n2(x - cellW / 2)}
              y={n2(y - 2)}
              width={n2(cellW)}
              height={4}
              rx={1}
              className={tree ? STARK.fill : "fill-line-strong"}
            />
          ) : (
            <circle
              cx={n2(x)}
              cy={n2(y)}
              r={n2(1.6 + level * 0.45)}
              className={tree ? STARK.fill : "fill-line-strong"}
            />
          )}
          {labelled && hex ? (
            <Label x={x + 6} y={y - 4} size={8.5} className="fill-ink-faint" mono>
              {hex.slice(0, 4)}
            </Label>
          ) : null}
        </Fragment>,
      );
    }
  }
  return <g>{parts}</g>;
}
