import { Link } from "@tanstack/react-router";
import { cn } from "../lib/cn.ts";

/** The mark: a three-by-three grid with one cell solved. */
export function Mark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true" className={cn("size-5", className)}>
      <rect
        x="0.75"
        y="0.75"
        width="18.5"
        height="18.5"
        rx="3"
        className="fill-none stroke-ink"
        strokeWidth="1.5"
      />
      <path
        d="M7 1v18M13 1v18M1 7h18M1 13h18"
        className="stroke-ink"
        strokeWidth="1"
        opacity="0.35"
      />
      <rect x="13.6" y="7.6" width="4.8" height="4.8" rx="0.6" className="fill-accent" />
    </svg>
  );
}

/** "Sudoku Bounty" with its mark, linking home. */
export function Wordmark({ className }: { className?: string }) {
  return (
    <Link
      to="/"
      className={cn(
        "-mx-1.5 inline-flex shrink-0 items-center gap-2.5 rounded-sm px-1.5 py-1 text-ink",
        className,
      )}
      aria-label="Sudoku Bounty, home"
    >
      <Mark />
      <span className="font-medium text-[0.9375rem] tracking-[-0.01em]">Sudoku Bounty</span>
    </Link>
  );
}
