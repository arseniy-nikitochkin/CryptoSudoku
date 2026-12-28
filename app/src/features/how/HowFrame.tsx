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
          className="flex min-h-11 flex-col gap-2 border-line border-t-2 pt-2 @4xl/walk:flex-row @4xl/walk:items-center @4xl/walk:gap-3 @4xl/walk:border-t-0 @4xl/walk:border-l-2 @4xl/walk:py-3 @4xl/walk:pl-4"
        >
          {/* The live rail's numeral and mark slot, so nothing moves when the walkthrough starts. */}
          <span className="flex items-center gap-2">
            <StepNumeral index={i} className="text-ink-faint text-lg @4xl/walk:text-2xl" />
            <span aria-hidden="true" className="size-4 shrink-0" />
          </span>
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
  const loading = state === "loading";
  return (
    <WalkLayout
      toolbar={loading ? <LoadingToolbar /> : <IdleToolbar />}
      rail={<StaticRail steps={COMMIT_REVEAL_STEPS} />}
      stage={
        <section
          aria-label="Walkthrough"
          aria-busy={loading}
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
              loading={loading}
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
          {loading ? (
            <div className="grid flex-1 gap-4 @3xl/walk:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
              <SkeletonText lines={4} className="pt-2" />
              <Skeleton className="h-48 w-full rounded-lg" />
            </div>
          ) : (
            <IdleStagePreview />
          )}
          {loading ? (
            <span role="status" className="sr-only">
              Loading the walkthrough
            </span>
          ) : null}
        </section>
      }
      aside={
        loading ? (
          <div className="flex flex-col gap-3">
            <Skeleton className="aspect-square w-full max-w-48 rounded-md" />
            <SkeletonText lines={2} className="max-w-48" />
          </div>
        ) : (
          <figure className="flex flex-col gap-2">
            <div className="grid aspect-square w-full max-w-48 place-items-center rounded-md border border-line border-dashed text-ink-faint text-xs">
              No puzzle yet
            </div>
            <figcaption className="text-ink-muted text-xs">
              Creating the bounty generates a 4x4 puzzle.
            </figcaption>
          </figure>
        )
      }
    />
  );
}

/** The transaction stages the walkthrough shows for every transaction (spec 8). */
const STAGES = ["Signed", "Sent", "Processed", "Confirmed", "Finalized"] as const;

/** The "What if" choices of the running walkthrough, shown before it starts. */
const WHAT_IF = [
  {
    label: "A transaction is dropped",
    description: "The next transaction is lost; its blockhash expires and it is resent.",
  },
  {
    label: "The solution is wrong",
    description:
      "One cell repeats a value. The app's own early check is skipped, so the program's check decides.",
  },
] as const;

/**
 * The toolbar before the walkthrough starts: nothing loads yet, so it shows
 * what the controls will be, quietly and without the shimmer of a load.
 */
function IdleToolbar() {
  return (
    <div className="flex flex-col gap-4 rounded-lg border border-line border-dashed p-4">
      <div className="flex flex-col gap-1 @3xl/walk:flex-row @3xl/walk:items-baseline @3xl/walk:justify-between @3xl/walk:gap-6">
        <p className="text-ink text-sm">Commit–reveal or a zero-knowledge proof</p>
        <p className="text-ink-faint text-xs">
          The mode, the speed and these choices unlock when it starts.
        </p>
      </div>
      <div className="flex flex-col gap-3 border-line border-t pt-4">
        <p className="eyebrow">What if</p>
        <ul className="grid gap-3 @2xl/walk:grid-cols-2 @2xl/walk:gap-6">
          {WHAT_IF.map((item) => (
            <li key={item.label} className="flex flex-col gap-1">
              <span className="text-ink-muted text-sm">{item.label}</span>
              <span className="text-ink-faint text-xs leading-relaxed">{item.description}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** Where the transactions will appear, before any is sent. */
function IdleStagePreview() {
  return (
    <div className="flex flex-1 flex-col justify-center gap-4 rounded-lg border border-line border-dashed p-5">
      <ol aria-label="Stages of a transaction" className="flex flex-wrap items-center gap-2">
        {STAGES.map((stage, i) => (
          <li key={stage} className="flex items-center gap-2">
            {i > 0 ? <span aria-hidden="true" className="h-px w-4 bg-line" /> : null}
            <span className="rounded-full border border-line px-2.5 py-0.5 text-ink-faint text-xs">
              {stage}
            </span>
          </li>
        ))}
      </ol>
      <p className="measure text-ink-muted text-sm">
        Each step sends real transactions to the private chain. You see every transaction move
        through these stages, the program's checks it passes or fails, and a narrator saying what
        happens.
      </p>
    </div>
  );
}

/** The toolbar while the walkthrough's code loads. */
function LoadingToolbar() {
  return (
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
  );
}
