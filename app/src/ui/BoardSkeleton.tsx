import { cn } from "../lib/cn.ts";

/** Board side length: 4, 9 or 16 (spec 5.5). */
export type BoardSide = 4 | 9 | 16;

/**
 * Width classes for a board on a page: as wide as 40rem, but short enough that
 * the board and one row of controls under it fit the viewport's height.
 */
export const BOARD_FIT = "w-full max-w-[min(40rem,calc(100dvh-20rem))] min-w-[18rem]";

function boxSide(side: BoardSide): number {
  return Math.round(Math.sqrt(side));
}

/**
 * An empty board at its final size: hairline cell lines, stronger box lines, a
 * fixed square aspect ratio, so the real board replaces it without a shift.
 */
export function BoardSkeleton({
  side = 9,
  className,
  label = "Loading board",
}: {
  side?: BoardSide;
  className?: string;
  label?: string;
}) {
  const box = boxSide(side);
  const cells: string[] = [];
  const boxes: string[] = [];
  for (let i = 1; i < side; i++) {
    const path = `M${i} 0V${side}M0 ${i}H${side}`;
    if (i % box === 0) boxes.push(path);
    else cells.push(path);
  }
  return (
    <div
      role="img"
      aria-label={label}
      className={cn(
        "relative aspect-square w-full overflow-hidden rounded-lg border border-line-strong bg-surface",
        className,
      )}
    >
      <span className="skeleton absolute inset-0 rounded-none opacity-60" aria-hidden="true" />
      <svg
        aria-hidden="true"
        viewBox={`0 0 ${side} ${side}`}
        preserveAspectRatio="none"
        className="absolute inset-0 size-full"
      >
        <path
          d={cells.join("")}
          className="stroke-line"
          strokeWidth={1}
          vectorEffect="non-scaling-stroke"
          fill="none"
        />
        <path
          d={boxes.join("")}
          className="stroke-line-strong"
          strokeWidth={1.5}
          vectorEffect="non-scaling-stroke"
          fill="none"
        />
      </svg>
    </div>
  );
}
