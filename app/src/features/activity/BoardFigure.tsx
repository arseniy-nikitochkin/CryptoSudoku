import type { BoardCheckDetail } from "../../chain/index.ts";
import { cn } from "../../lib/cn.ts";
import { type BoxSide, geometry, symbolOf, type Unit } from "../../sudoku/index.ts";
import { boardFailureText } from "./narrator.ts";

/** Props of {@link BoardFigure}. */
export type BoardFigureProps = {
  boxSide: BoxSide;
  /** Values to draw, row-major; 0 is empty. */
  cells?: Uint8Array | null;
  /** The givens, drawn heavier than the other values. */
  givens?: Uint8Array | null;
  /** A failing board check: its unit is washed in red and its cells outlined. */
  failure?: BoardCheckDetail | null;
  /** Accessible name; defaults to the failure in words. */
  label?: string;
  className?: string;
};

function unitCells(boxSide: BoxSide, unit: Unit): readonly number[] {
  const g = geometry(boxSide);
  const list = unit.kind === "row" ? g.rows : unit.kind === "column" ? g.columns : g.boxes;
  return list[unit.index] ?? [];
}

/**
 * A small read-only drawing of a board: hairlines, heavier box lines, the
 * values, and the unit and cells a board check failed on. Geometric and
 * minimal; the editable board is a separate component.
 */
export function BoardFigure({
  boxSide,
  cells,
  givens,
  failure,
  label,
  className,
}: BoardFigureProps) {
  const g = geometry(boxSide);
  const n = g.side;
  const unit = failure?.unit ?? null;
  const washed = unit ? unitCells(boxSide, unit) : [];
  const marked = new Set<number>();
  if (failure?.cell !== null && failure?.cell !== undefined) marked.add(failure.cell);
  if (failure?.firstCell !== null && failure?.firstCell !== undefined)
    marked.add(failure.firstCell);
  const lines = Array.from({ length: n - 1 }, (_, i) => i + 1);
  const name = label ?? (failure ? boardFailureText(failure) : `A ${n} by ${n} board`);
  const fontSize = n <= 4 ? 0.5 : n <= 9 ? 0.52 : 0.46;

  return (
    <svg
      viewBox={`-0.04 -0.04 ${n + 0.08} ${n + 0.08}`}
      role="img"
      aria-label={name}
      className={cn("block aspect-square h-auto w-full max-w-40 text-ink", className)}
    >
      <title>{name}</title>
      {washed.map((cell) => (
        <rect
          key={`w${cell}`}
          x={g.columnOf[cell]}
          y={g.rowOf[cell]}
          width={1}
          height={1}
          className="fill-danger-soft"
        />
      ))}
      {lines.map((i) => (
        <g
          key={i}
          className={i % boxSide === 0 ? "stroke-ink-faint" : "stroke-line"}
          strokeWidth={i % boxSide === 0 ? 1.5 : 1}
        >
          <line x1={i} y1={0} x2={i} y2={n} vectorEffect="non-scaling-stroke" />
          <line x1={0} y1={i} x2={n} y2={i} vectorEffect="non-scaling-stroke" />
        </g>
      ))}
      <rect
        x={0}
        y={0}
        width={n}
        height={n}
        rx={0.12}
        fill="none"
        vectorEffect="non-scaling-stroke"
        strokeWidth={1.5}
        className="stroke-ink-faint"
      />
      {[...marked].map((cell) => (
        <rect
          key={`m${cell}`}
          x={(g.columnOf[cell] ?? 0) + 0.06}
          y={(g.rowOf[cell] ?? 0) + 0.06}
          width={0.88}
          height={0.88}
          rx={0.1}
          fill="none"
          vectorEffect="non-scaling-stroke"
          strokeWidth={1.5}
          className="stroke-danger"
        />
      ))}
      {Array.from({ length: g.cellCount }, (_, cell) => {
        const fromFailure =
          failure && marked.has(cell)
            ? cell === failure.cell
              ? failure.value
              : cells
                ? (cells[cell] ?? 0)
                : failure.value
            : null;
        const value = fromFailure ?? (cells ? (cells[cell] ?? 0) : 0);
        if (!value) return null;
        const given = (givens?.[cell] ?? 0) !== 0;
        return (
          <text
            // The cell index is the cell's identity: positions never move.
            // biome-ignore lint/suspicious/noArrayIndexKey: a cell is its index
            key={cell}
            x={(g.columnOf[cell] ?? 0) + 0.5}
            y={(g.rowOf[cell] ?? 0) + 0.54}
            textAnchor="middle"
            dominantBaseline="middle"
            fontSize={fontSize}
            className={cn(
              "font-mono",
              marked.has(cell)
                ? "fill-danger font-medium"
                : given
                  ? "fill-ink font-medium"
                  : "fill-ink-muted",
            )}
          >
            {symbolOf(value)}
          </text>
        );
      })}
    </svg>
  );
}
