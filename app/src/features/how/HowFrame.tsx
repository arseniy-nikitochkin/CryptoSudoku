import type { ReactNode } from "react";
import { cn } from "../../lib/cn.ts";
import type { IntentHandlers } from "../../lib/preload.ts";
import { Badge } from "../../ui/Badge.tsx";
import { Button } from "../../ui/Button.tsx";
import { IconPlay } from "../../ui/icons-extra.tsx";
import { Skeleton, SkeletonText } from "../../ui/Skeleton.tsx";
import { COMMIT_REVEAL_STEPS, type WalkStep } from "./steps.ts";

/**
 * The walkthrough's layout, shared by the server-rendered frame and the live
 * walkthrough so that nothing moves when it starts. On a wide main column:
 * the toolbar across, the step rail and the puzzle on the left, the stage on
 * the right. Narrow: toolbar, rail, stage, then the puzzle.
 */
export function WalkLayout({
  toolbar,
  rail,
  stage,
  aside,
  className,
}: {
  toolbar: ReactNode;
  rail: ReactNode;
  stage: ReactNode;
  aside: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("@container/walk flex flex-col gap-6", className)}>
      {toolbar}
      <div className="grid gap-8 @4xl/walk:grid-cols-[13.5rem_minmax(0,1fr)] @4xl/walk:grid-rows-[auto_1fr] @4xl/walk:gap-x-10 @4xl/walk:gap-y-8">
        <div className="min-w-0 @4xl/walk:col-start-1 @4xl/walk:row-start-1">{rail}</div>
        <div className="min-w-0 @4xl/walk:col-start-2 @4xl/walk:row-span-2 @4xl/walk:row-start-1">
          {stage}
        </div>
        <div className="min-w-0 @4xl/walk:col-start-1 @4xl/walk:row-start-2">{aside}</div>
      </div>
    </div>
  );
}

/** A step's number as a thin, large numeral: "01". */
export function StepNumeral({ index, className }: { index: number; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn("tabular font-extralight font-mono leading-none tracking-tight", className)}
    >
      {String(index + 1).padStart(2, "0")}
    </span>
  );
}

/** The rail as drawn before the walkthrough runs: the steps, none started. */
export function StaticRail({ steps }: { steps: readonly WalkStep[] }) {
  return (
    <ol aria-label="Steps" className="grid grid-cols-4 gap-2 @4xl/walk:grid-cols-1 @4xl/walk:gap-0">
      {steps.map((step, i) => (
        <li
          key={step.id}
          className="flex min-h-11 flex-col gap-2 border-line border-t-2 pt-2 @4xl/walk:flex-row @4xl/walk:items-baseline @4xl/walk:gap-3 @4xl/walk:border-t-0 @4xl/walk:border-l-2 @4xl/walk:py-3 @4xl/walk:pl-4"
        >
          <StepNumeral index={i} className="text-ink-faint text-lg @4xl/walk:text-2xl" />
          <span className="truncate text-ink-muted text-xs @4xl/walk:whitespace-normal @4xl/walk:text-sm">
            <span className="@4xl/walk:hidden">{step.short}</span>
            <span className="hidden @4xl/walk:inline">{step.title}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

/** Props of {@link HowFrame}. */
export type HowFrameProps = {
  /** "idle": waiting for the reader to start. "loading": its code or its chain is on the way. */
  state: "idle" | "loading";
  onStart?: () => void;
  /** Warms the walkthrough's chunk when a pointer or focus reaches the start button. */
  intent?: IntentHandlers;
};

/**
 * The walkthrough before it runs, rendered on the server at its final size:
 * the rail, the first step's words, and a start button. Starting it creates a
 * private simulated chain in this page, separate from the app's.
 */
export function HowFrame({ state, onStart, intent }: HowFrameProps) {
  const first = COMMIT_REVEAL_STEPS[0];
  return (
    <WalkLayout
      toolbar={
        <div
          aria-hidden="true"
          className="flex flex-col gap-4 rounded-lg border border-line bg-sunken/60 p-4"
        >
          <div className="flex flex-col gap-4 @3xl/walk:flex-row @3xl/walk:items-start @3xl/walk:justify-between">
            <span className="flex w-full flex-col gap-2 @3xl/walk:max-w-md">
              <Skeleton className="h-9 w-full rounded-md pointer-coarse:h-11" />
              <SkeletonText lines={2} className="text-xs leading-relaxed" />
            </span>
            <Skeleton className="h-9 w-64 max-w-full rounded-md pointer-coarse:h-11" />
          </div>
          <div className="flex flex-col gap-3 border-line border-t pt-4">
            <Skeleton className="h-3 w-14" />
            <div className="grid gap-3 @2xl/walk:grid-cols-2 @2xl/walk:gap-6">
              <SkeletonText lines={2} className="text-sm" />
              <SkeletonText lines={2} className="text-sm" />
            </div>
          </div>
        </div>
      }
      rail={<StaticRail steps={COMMIT_REVEAL_STEPS} />}
      stage={
        <section
          aria-label="Walkthrough"
          aria-busy={state === "loading"}
          className="flex min-h-[28rem] flex-col gap-6 rounded-lg border border-line bg-surface p-5 @3xl/walk:p-8"
        >
          <header className="flex items-start gap-5">
            <StepNumeral index={0} className="text-5xl text-ink-faint" />
            <span className="flex min-w-0 flex-col gap-2">
              <span className="flex flex-wrap items-center gap-2">
                <h2 className="font-medium text-ink text-lg">{first?.title}</h2>
                <Badge appearance="outline" className="h-5 px-2 text-2xs">
                  Private simulated chain
                </Badge>
              </span>
              <p className="measure text-ink-muted text-sm">{first?.intro}</p>
            </span>
          </header>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              variant="primary"
              {...(intent ?? {})}
              loading={state === "loading"}
              onClick={onStart}
              icon={<IconPlay size={15} />}
            >
              Start the walkthrough
            </Button>
            <span className="text-ink-muted text-xs">
              It runs on a chain of its own in this page, with two demo keys. Your simulated world
              is not touched.
            </span>
          </div>
          <div className="grid flex-1 gap-4 @3xl/walk:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
            <SkeletonText lines={4} className="pt-2" />
            <Skeleton className="h-48 w-full rounded-lg" />
          </div>
          {state === "loading" ? (
            <span role="status" className="sr-only">
              Loading the walkthrough
            </span>
          ) : null}
        </section>
      }
      aside={
        <div className="flex flex-col gap-3">
          <Skeleton className="aspect-square w-full max-w-48 rounded-md" />
          <SkeletonText lines={2} className="max-w-48" />
        </div>
      }
    />
  );
}
