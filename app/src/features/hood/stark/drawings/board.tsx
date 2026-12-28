/**
 * A sudoku board drawn in SVG, of any size: grid, values, washes and rings.
 */

import type { ReactNode } from "react";
import { cn } from "../../../../lib/cn.ts";
import { symbolOf } from "../../../../sudoku/format.ts";
import { clamp01, n2 } from "./geometry.ts";
import { useText } from "./kit.tsx";

export function MiniBoard({
  x,
  y,
  size,
  side,
  cells = null,
  givens = null,
  reveal,
  wash,
  ring,
  valueClass = "fill-ink-muted",
  lines = 1,
  dots = false,
}: {
  x: number;
  y: number;
  size: number;
  /** Cells per row: 4, 9 or 16. */
  side: number;
  /** Values row-major, 0 empty; null draws the grid alone. */
  cells?: ArrayLike<number> | null;
  givens?: ArrayLike<number> | null;
  /** Each value's opacity. */
  reveal?: (cell: number) => number;
  wash?: ReadonlyMap<number, string>;
  ring?: ReadonlyMap<number, string>;
  valueClass?: string;
  lines?: number;
  /** Faint dots in empty cells: values that exist but are not shown. */
  dots?: boolean;
}) {
  const box = Math.round(Math.sqrt(side));
  const cell = size / side;
  // A digit that cannot render at the smallest text size in its cell is drawn as a mark.
  const digit = useText(cell * 0.5);
  const marks = digit > cell * 0.86;
  const grid: ReactNode[] = [];
  for (let i = 1; i < side; i++) {
    const heavy = i % box === 0;
    const p = i * cell;
    grid.push(
      <path
        key={i}
        d={`M${n2(x + p)} ${n2(y)}V${n2(y + size)}M${n2(x)} ${n2(y + p)}H${n2(x + size)}`}
        className={heavy ? "stroke-line-strong" : "stroke-line"}
        strokeWidth={heavy ? 1 : 0.7}
        fill="none"
      />,
    );
  }
  const at = (i: number) => [x + (i % side) * cell, y + Math.floor(i / side) * cell] as const;
  return (
    <g>
      {wash
        ? [...wash].map(([i, cls]) => {
            const [cx, cy] = at(i);
            return (
              <rect
                key={`w${i}`}
                x={n2(cx + 1)}
                y={n2(cy + 1)}
                width={n2(cell - 2)}
                height={n2(cell - 2)}
                rx={2.5}
                className={cls}
              />
            );
          })
        : null}
      <g opacity={lines < 1 ? n2(lines) : undefined}>
        {grid}
        <rect
          x={x}
          y={y}
          width={size}
          height={size}
          rx={5}
          fill="none"
          strokeWidth={1.1}
          className="stroke-line-strong"
        />
      </g>
      {ring
        ? [...ring].map(([i, cls]) => {
            const [cx, cy] = at(i);
            return (
              <rect
                key={`r${i}`}
                x={n2(cx + 2)}
                y={n2(cy + 2)}
                width={n2(cell - 4)}
                height={n2(cell - 4)}
                rx={2.5}
                fill="none"
                strokeWidth={1.4}
                className={cls}
              />
            );
          })
        : null}
      {Array.from({ length: side * side }, (_, i) => {
        const v = cells?.[i] ?? 0;
        const [cx, cy] = at(i);
        if (!v) {
          return dots ? (
            <circle
              // biome-ignore lint/suspicious/noArrayIndexKey: a cell is its index
              key={i}
              cx={n2(cx + cell / 2)}
              cy={n2(cy + cell / 2)}
              r={Math.max(0.8, cell * 0.06)}
              className="fill-line-strong"
            />
          ) : null;
        }
        const o = reveal ? clamp01(reveal(i)) : 1;
        if (o <= 0) return null;
        const given = (givens?.[i] ?? 0) !== 0;
        if (marks) {
          const m = cell * 0.44;
          return (
            <rect
              // biome-ignore lint/suspicious/noArrayIndexKey: a cell is its index
              key={i}
              x={n2(cx + (cell - m) / 2)}
              y={n2(cy + (cell - m) / 2)}
              width={n2(m)}
              height={n2(m)}
              rx={n2(m / 4)}
              opacity={o < 1 ? n2(o) : undefined}
              className={given ? "fill-ink" : valueClass}
            />
          );
        }
        return (
          <text
            // biome-ignore lint/suspicious/noArrayIndexKey: a cell is its index
            key={i}
            x={n2(cx + cell / 2)}
            y={n2(cy + cell / 2)}
            dy="0.36em"
            textAnchor="middle"
            fontSize={n2(digit)}
            opacity={o < 1 ? n2(o) : undefined}
            className={cn("font-mono", given ? "fill-ink font-medium" : valueClass)}
          >
            {symbolOf(v)}
          </text>
        );
      })}
    </g>
  );
}

/** A small padlock with its top-left at (x, y). */
export function Lock({ x, y, className }: { x: number; y: number; className: string }) {
  return (
    <g
      transform={`translate(${n2(x)} ${n2(y)})`}
      fill="none"
      strokeWidth={1.3}
      className={className}
    >
      <rect x={0.5} y={6} width={13} height={9.5} rx={2} />
      <path d="M3.5 6V4a3.5 3.5 0 0 1 7 0v2" />
    </g>
  );
}
