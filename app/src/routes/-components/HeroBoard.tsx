import { cn } from "../../lib/cn.ts";
import { IconLock } from "../../ui/icons.tsx";

/*
 * The landing illustration: a 9x9 board draws itself, its givens settle row by
 * row, nine cells are solved one at a time, and the solution is sealed as a
 * commitment. It plays once and rests. CSS only; under reduced motion it is
 * shown finished. Delays are literal classes because the content security
 * policy blocks style attributes in server-rendered markup.
 */

const GIVENS = [
  "53..7....",
  "6..195...",
  ".98....6.",
  "8...6...3",
  "4..8.3..1",
  "7...2...6",
  ".6....28.",
  "...419..5",
  "....8..79",
];

const SOLUTION = [
  "534678912",
  "672195348",
  "198342567",
  "859761423",
  "426853791",
  "713924856",
  "961537284",
  "287419635",
  "345286179",
];

/** Cells solved in the illustration, in order: [row, column]. */
const SOLVED: Array<[number, number]> = [
  [0, 2],
  [1, 1],
  [2, 0],
  [0, 3],
  [3, 1],
  [4, 4],
  [5, 7],
  [7, 6],
  [8, 2],
];

const ROW_DELAY = [
  "[animation-delay:500ms]",
  "[animation-delay:560ms]",
  "[animation-delay:620ms]",
  "[animation-delay:680ms]",
  "[animation-delay:740ms]",
  "[animation-delay:800ms]",
  "[animation-delay:860ms]",
  "[animation-delay:920ms]",
  "[animation-delay:980ms]",
];

const SOLVE_DELAY = [
  "[animation-delay:1800ms]",
  "[animation-delay:2350ms]",
  "[animation-delay:2900ms]",
  "[animation-delay:3450ms]",
  "[animation-delay:4000ms]",
  "[animation-delay:4550ms]",
  "[animation-delay:5100ms]",
  "[animation-delay:5650ms]",
  "[animation-delay:6200ms]",
];

/** The givens as positioned cells, keyed by position. */
const GIVEN_CELLS = GIVENS.flatMap((row, r) =>
  [...row].flatMap((digit, c) => (digit === "." ? [] : [{ id: `${r}-${c}`, r, c, digit }])),
);

const CELL = 40;
const SIDE = CELL * 9;

const enter =
  "opacity-0 [transform-box:fill-box] [transform-origin:center] animate-[sb-enter_var(--dur-slow)_var(--ease-out)_both] motion-reduce:animate-none motion-reduce:opacity-100";

function gridPath(step: number, every: number): string {
  let d = "";
  for (let i = 1; i < 9; i++) {
    if ((i % 3 === 0) !== (every === 3)) continue;
    const p = i * step;
    d += `M${p} 0V${SIDE}M0 ${p}H${SIDE}`;
  }
  return d;
}

/** The animated board on the landing page. Decorative. */
export function HeroBoard({ className }: { className?: string }) {
  return (
    <figure className={cn("flex flex-col gap-5", className)} aria-hidden="true">
      <div className="relative aspect-square w-full">
        <svg
          aria-hidden="true"
          viewBox={`-1 -1 ${SIDE + 2} ${SIDE + 2}`}
          className="size-full overflow-visible"
        >
          <g className="fill-none">
            <path
              d={gridPath(CELL, 1)}
              pathLength={1}
              className="stroke-line [stroke-dasharray:1] [stroke-dashoffset:1] animate-[sb-draw_1.4s_var(--ease-in-out)_forwards] motion-reduce:animate-none motion-reduce:[stroke-dashoffset:0]"
              strokeWidth={0.9}
            />
            <path
              d={gridPath(CELL, 3)}
              pathLength={1}
              className="stroke-line-strong [stroke-dasharray:1] [stroke-dashoffset:1] animate-[sb-draw_1.1s_var(--ease-in-out)_200ms_forwards] motion-reduce:animate-none motion-reduce:[stroke-dashoffset:0]"
              strokeWidth={1.4}
            />
            <rect
              x={0}
              y={0}
              width={SIDE}
              height={SIDE}
              rx={10}
              pathLength={1}
              className="stroke-ink [stroke-dasharray:1] [stroke-dashoffset:1] animate-[sb-draw_1.6s_var(--ease-in-out)_forwards] motion-reduce:animate-none motion-reduce:[stroke-dashoffset:0]"
              strokeWidth={1.4}
            />
          </g>
          {SOLVED.map(([r, c], k) => (
            <rect
              key={`bg-${r}-${c}`}
              x={c * CELL + 3}
              y={r * CELL + 3}
              width={CELL - 6}
              height={CELL - 6}
              rx={5}
              className={cn("fill-accent-soft", enter, SOLVE_DELAY[k])}
            />
          ))}
          <g className="font-sans text-[18px]" textAnchor="middle">
            {GIVEN_CELLS.map(({ id, r, c, digit }) => (
              <text
                key={id}
                x={c * CELL + CELL / 2}
                y={r * CELL + CELL / 2 + 6.5}
                className={cn("fill-ink", enter, ROW_DELAY[r])}
              >
                {digit}
              </text>
            ))}
            {SOLVED.map(([r, c], k) => (
              <text
                key={`s-${r}-${c}`}
                x={c * CELL + CELL / 2}
                y={r * CELL + CELL / 2 + 6.5}
                className={cn("fill-accent font-medium", enter, SOLVE_DELAY[k])}
              >
                {SOLUTION[r]?.[c]}
              </text>
            ))}
          </g>
        </svg>
      </div>
      <figcaption
        className={cn(
          "flex items-center justify-between gap-4 border-line border-t pt-4 font-mono text-ink-muted text-xs",
          enter,
          "[animation-delay:6900ms]",
        )}
      >
        <span className="inline-flex items-center gap-2">
          <IconLock size={14} className="text-accent" />
          commitment
        </span>
        <span className="tabular text-ink">9f3a 07c1 … 52be c21e</span>
      </figcaption>
    </figure>
  );
}
