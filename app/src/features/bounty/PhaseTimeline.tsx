import type { ReactNode } from "react";
import type { BountyStatus } from "../../chain/types.ts";
import { cn } from "../../lib/cn.ts";
import { Dot, toneClasses } from "../../ui/Badge.tsx";
import { Countdown } from "../../ui/Countdown.tsx";
import { phaseInfo } from "./present.tsx";

type Step = {
  readonly phase: "commit" | "gap" | "reveal" | "settlement" | "open" | "expired";
  readonly label: string;
  /** What happens in it, in a few words. */
  readonly detail: string;
  /** When it starts, unix seconds; null for the first step. */
  readonly starts: number | null;
  /** When it ends; null for the last. */
  readonly ends: number | null;
};

function stepsOf(status: BountyStatus): Step[] {
  const s = status.schedule;
  if (s.kind === "proof") {
    return [
      {
        phase: "open",
        label: "Open",
        detail: "Proofs are accepted until the expiry or until every slot is taken.",
        starts: null,
        ends: s.expiry,
      },
      {
        phase: "expired",
        label: "Expired",
        detail: "The creator takes back the prizes nobody won.",
        starts: s.expiry,
        ends: null,
      },
    ];
  }
  return [
    {
      phase: "commit",
      label: "Commit",
      detail: "Solvers send a hash of their solution.",
      starts: null,
      ends: s.commitDeadline,
    },
    {
      phase: "gap",
      label: "Gap",
      detail: "A pause before reveals open.",
      starts: s.commitDeadline,
      ends: s.revealOpens,
    },
    {
      phase: "reveal",
      label: "Reveal",
      detail: "Solvers show their solution. The earliest valid commits win.",
      starts: s.revealOpens,
      ends: s.revealDeadline,
    },
    {
      phase: "settlement",
      label: "Settlement",
      detail: "Winners are paid and the creator takes back unwon prizes.",
      starts: s.revealDeadline,
      ends: null,
    },
  ];
}

type Position = "past" | "current" | "future";

function positionOf(step: Step, status: BountyStatus): Position {
  if (status.phase === "closed") return "past";
  const order = stepsOf(status).map((s) => s.phase);
  const here = status.phase === "full" ? "open" : status.phase;
  const a = order.indexOf(step.phase);
  const b = order.indexOf(here as Step["phase"]);
  return a < b ? "past" : a === b ? "current" : "future";
}

function Timing({
  step,
  position,
  now,
}: {
  step: Step;
  position: Position;
  now: number;
}): ReactNode {
  if (position === "past") return <span className="text-ink-faint">Done</span>;
  if (position === "current") {
    return step.ends === null ? (
      <span className="text-ink-muted">Now</span>
    ) : (
      <span className="text-ink-muted">
        Ends in <Countdown deadline={step.ends} now={now} className="text-ink" />
      </span>
    );
  }
  return step.starts === null ? null : (
    <span className="text-ink-faint">
      Starts in <Countdown deadline={step.starts} now={now} />
    </span>
  );
}

/**
 * The bounty's phases in order, with the current one marked and countdowns
 * against the chain's clock: commit, the gap, reveal and settlement. A
 * proof-mode preview has two: open and expired.
 */
export function PhaseTimeline({ status, now }: { status: BountyStatus; now: number }) {
  const steps = stepsOf(status);
  return (
    <ol className="flex flex-col" aria-label="Phases" data-phase-timeline="">
      {steps.map((step) => {
        const position = positionOf(step, status);
        const tone = phaseInfo(step.phase).tone;
        return (
          <li
            key={step.phase}
            data-step={step.phase}
            data-position={position}
            aria-current={position === "current" ? "step" : undefined}
            className="relative flex gap-3 pb-5 last:pb-0 not-last:before:absolute not-last:before:top-4 not-last:before:bottom-0 not-last:before:left-[2.5px] not-last:before:w-px not-last:before:bg-line"
          >
            <span className="mt-1.5 flex h-1.5 items-start">
              {position === "future" ? (
                <span className="size-1.5 rounded-full border border-line-strong bg-canvas" />
              ) : (
                <Dot
                  className={position === "past" ? "bg-ink-faint" : toneClasses[tone].dot}
                  live={position === "current" && status.phase !== "closed"}
                />
              )}
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span
                  className={cn(
                    "text-sm",
                    position === "current" ? "font-medium text-ink" : "text-ink-muted",
                  )}
                >
                  {step.label}
                </span>
                <span className="text-xs">
                  <Timing step={step} position={position} now={now} />
                </span>
              </div>
              {position === "current" ? (
                <p className="text-ink-muted text-xs">{step.detail}</p>
              ) : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
