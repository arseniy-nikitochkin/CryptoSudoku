import { Link } from "@tanstack/react-router";
import { SOURCE_URL } from "../config.ts";
import { Mark } from "./Wordmark.tsx";

/** The quiet footer: what the product is, and the two phases. */
export function Footer() {
  return (
    <footer className="border-line border-t">
      <div className="mx-auto grid w-full max-w-(--page-max) gap-8 px-5 py-10 text-ink-muted text-sm sm:px-8 lg:grid-cols-[1fr_auto] lg:px-10 lg:pb-24">
        <div className="flex max-w-md flex-col gap-3">
          <span className="inline-flex items-center gap-2 text-ink">
            <Mark className="size-4" />
            <span className="font-medium">Sudoku Bounty</span>
          </span>
          <p>
            A Solana program that holds a prize pool for a sudoku and pays the first N solvers. No
            server sees your solution.
          </p>
          <p>
            Free software under GPL-3.0:{" "}
            <a
              href={SOURCE_URL}
              className="underline decoration-line-strong underline-offset-4 hover:text-ink"
            >
              source code
            </a>
          </p>
        </div>
        <dl className="grid grid-cols-[auto_auto] gap-x-6 gap-y-1 self-end text-xs">
          <dt className="text-ink-faint">Phase 1</dt>
          <dd className="text-ink">Commit-reveal</dd>
          <dt className="text-ink-faint">Phase 2</dt>
          <dd>
            Zero-knowledge proofs,{" "}
            <Link
              to="/how"
              className="underline decoration-line-strong underline-offset-4 hover:text-ink"
            >
              how they work
            </Link>
          </dd>
        </dl>
      </div>
    </footer>
  );
}
