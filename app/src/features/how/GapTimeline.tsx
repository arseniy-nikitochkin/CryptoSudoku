import { useRef } from "react";
import { REVEAL_GAP } from "../../chain/index.ts";
import { cn } from "../../lib/cn.ts";
import { toneClasses } from "../../ui/Badge.tsx";
import { useCssVar } from "../../ui/useCssVar.ts";
import { useClock } from "../activity/context.ts";
import { chainTime, secondsText } from "../activity/narrator.ts";

/** Seconds drawn before the commit deadline and after the opening time. */
const MARGIN = REVEAL_GAP / 3;

function Needle({
  fraction,
  label,
  tone,
}: {
  fraction: number;
  label: string;
  tone: "ink" | "accent";
}) {
  const ref = useRef<HTMLSpanElement>(null);
  useCssVar(ref, "--at", fraction);
  return (
    <span
      ref={ref}
      aria-hidden="true"
      className="motion-fade pointer-events-none absolute inset-x-0 top-0 bottom-0 [transform:translateX(calc(var(--at,0)*100%))] transition-transform duration-(--dur-base) ease-out"
    >
      <span
        className={cn(
          "-translate-x-1/2 absolute top-0 bottom-0 left-0 w-0.5 rounded-full",
          tone === "accent" ? "bg-accent" : "bg-ink",
        )}
      />
      <span
        className={cn(
          "-translate-x-1/2 absolute left-0 whitespace-nowrap font-mono text-[0.625rem] tabular",
          tone === "accent" ? "-top-4 text-accent" : "-bottom-4 text-ink",
        )}
      >
        {label}
      </span>
    </span>
  );
}

/**
 * The reveal gap on one line (spec 5.2, 5.4, 7.2): the end of the commit
 * window, the 60-second gap, and reveals opening. Two needles: the chain's
 * clock, and the clock read at finalized commitment, about 13 s behind, which
 * the app waits for before it sends a reveal.
 */
export function GapTimeline({ commitDeadline, fast }: { commitDeadline: number; fast: boolean }) {
  const clock = useClock();
  const opens = commitDeadline + REVEAL_GAP;
  const start = commitDeadline - MARGIN;
  const span = REVEAL_GAP + 2 * MARGIN;
  const at = (t: number) => Math.min(1, Math.max(0, (t - start) / span));
  const now = clock?.unixTimestamp ?? start;
  const finalized = clock?.finalizedUnixTimestamp ?? start;
  const state =
    now < commitDeadline ? "commit" : now < opens ? "gap" : finalized < opens ? "waiting" : "open";
  const sentence =
    state === "commit"
      ? `Commits are open until ${chainTime(commitDeadline)}.`
      : state === "gap"
        ? `In the gap: commits are closed and reveals open in ${secondsText(opens - now)}. Nothing revealed now could be copied into a commit.`
        : state === "waiting"
          ? `Reveals are open by the chain's clock. The app waits until the clock read at finalized commitment passes ${chainTime(opens)} too (7.2).`
          : "Reveals are open, on the finalized clock as well. The reveal can go.";
  return (
    <figure
      data-gap-state={state}
      className="flex flex-col gap-7 rounded-lg border border-line bg-surface px-4 pt-7 pb-4"
    >
      <div className="relative mx-1 h-8">
        <div className="absolute inset-x-0 top-1/2 grid h-2 -translate-y-1/2 grid-cols-[1fr_3fr_1fr] gap-0.5 overflow-hidden rounded-full">
          <span className={toneClasses.commit.soft} />
          <span className={toneClasses.gap.soft} />
          <span className={toneClasses.reveal.soft} />
        </div>
        <span aria-hidden="true" className="absolute top-0 bottom-0 left-1/5 w-px bg-line-strong" />
        <span aria-hidden="true" className="absolute top-0 bottom-0 left-4/5 w-px bg-line-strong" />
        <Needle fraction={at(finalized)} label="finalized" tone="ink" />
        <Needle fraction={at(now)} label="chain" tone="accent" />
      </div>
      <div className="relative grid grid-cols-[1fr_3fr_1fr] text-[0.6875rem]">
        <span />
        <span className="flex justify-between gap-2">
          <span className="-translate-x-1/2 flex flex-col items-center">
            <span className={toneClasses.commit.text}>Commits close</span>
            <span className="tabular font-mono text-ink-faint">{chainTime(commitDeadline)}</span>
          </span>
          <span className={cn("self-start", toneClasses.gap.text)}>gap · {REVEAL_GAP} s</span>
          <span className="flex translate-x-1/2 flex-col items-center">
            <span className={toneClasses.reveal.text}>Reveals open</span>
            <span className="tabular font-mono text-ink-faint">{chainTime(opens)}</span>
          </span>
        </span>
        <span />
      </div>
      <figcaption className="flex flex-col gap-1 text-sm">
        <span className="text-ink">{sentence}</span>
        <span className="tabular font-mono text-ink-faint text-xs">
          chain {clock ? chainTime(now) : "—"} · finalized {clock ? chainTime(finalized) : "—"}
          {fast ? ` · running at ${clock?.speed ?? 16}×` : ""}
        </span>
      </figcaption>
    </figure>
  );
}
