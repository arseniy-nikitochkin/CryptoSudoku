import { cn } from "../../lib/cn.ts";
import { type Phase, toneClasses } from "../../ui/Badge.tsx";

type Step = {
  phase: Phase;
  name: string;
  text: string;
  /** What starts this phase, shown at its left edge. */
  mark: string;
};

/** The phases of spec 5.4, in order. */
const STEPS: Step[] = [
  {
    phase: "commit",
    name: "Commit",
    text: "Solvers send a hash of their solution, bound to their wallet. Earlier commits rank first.",
    mark: "create",
  },
  {
    phase: "gap",
    name: "Gap",
    text: "Commits are closed and nothing is revealed yet, so nothing can be copied.",
    mark: "commit deadline",
  },
  {
    phase: "reveal",
    name: "Reveal",
    text: "Each solver shows the solution. The program checks the hash and the sudoku rules.",
    mark: "+60 s",
  },
  {
    phase: "settlement",
    name: "Settlement",
    text: "Winners still unpaid can claim. The creator takes back the prizes nobody won.",
    mark: "reveal deadline",
  },
  {
    phase: "closed",
    name: "Closed",
    text: "Every winner is paid and the accounts are closed. Rent goes back to whoever paid it.",
    mark: "all paid",
  },
];

const draw =
  "origin-left scale-x-0 animate-[sb-grow_1s_var(--ease-out)_forwards] motion-reduce:animate-none motion-reduce:scale-x-100";

const DRAW_DELAY = [
  "[animation-delay:100ms]",
  "[animation-delay:450ms]",
  "[animation-delay:650ms]",
  "[animation-delay:1000ms]",
  "[animation-delay:1250ms]",
];

/**
 * A commit-reveal bounty's life as one line in five tinted segments, each with
 * the event that starts it and what happens during it. The segments draw in
 * order over a hairline track. Not to scale: the gap is 60 s, the windows
 * last hours or days. On narrow screens the line runs down the left edge.
 */
export function Lifecycle({ className }: { className?: string }) {
  return (
    <ol
      className={cn(
        "grid gap-8 @4xl/main:grid-cols-5 @4xl/main:gap-x-1 @4xl/main:gap-y-0",
        className,
      )}
    >
      {STEPS.map((step, i) => {
        const tone = toneClasses[step.phase];
        return (
          <li
            key={step.phase}
            className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 @4xl/main:flex @4xl/main:flex-col @4xl/main:gap-3"
          >
            <span className="row-span-3 flex flex-col items-center pt-1 @4xl/main:hidden">
              <span className={cn("size-2 rounded-full", tone.dot)} />
              {i < STEPS.length - 1 ? <span className="mt-2 w-px flex-1 bg-line" /> : null}
            </span>
            <span className="tabular hidden font-mono text-2xs text-ink-faint @4xl/main:block">
              {step.mark}
            </span>
            <span className="relative hidden h-0.5 bg-line @4xl/main:block">
              <span className={cn("absolute inset-0", tone.dot, draw, DRAW_DELAY[i])} />
            </span>
            <span className="flex items-baseline gap-2 @4xl/main:mt-2">
              <span className={cn("font-medium text-sm", tone.text)}>{step.name}</span>
              <span className="tabular font-mono text-2xs text-ink-faint @4xl/main:hidden">
                {step.mark}
              </span>
            </span>
            <p className="max-w-[30ch] pb-1 text-ink-muted text-sm @4xl/main:pr-5">{step.text}</p>
          </li>
        );
      })}
    </ol>
  );
}
