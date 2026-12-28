/**
 * The theatre of "Under the hood" (spec 8): a rail of stages, the current
 * stage's drawing, its words beside it, the honesty labels and, in the lab
 * and after a live run, the controls. The layout follows the theatre's own
 * width: three columns from 64rem, the rail above from 40rem, everything
 * stacked below. The lab and the live run wrap this view.
 */

import {
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cn } from "../../lib/cn.ts";
import { Badge, PROOF_SYSTEM_LABELS } from "../../ui/Badge.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { IconCheck, IconChevronLeft, IconChevronRight } from "../../ui/icons.tsx";
import { IconPause, IconPlay, IconReplay, IconX } from "../../ui/icons-extra.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { CLOCK_SPEEDS, type ClockSpeed } from "./clock.ts";
import { type HoodView, HoodViewProvider, NARROW_PX_PER_UNIT, TONE, VIEW_W } from "./draw/svg.tsx";
import {
  type HonestyLabel,
  type HoodContext,
  type HoodStage,
  type HoodTrack,
  SIDE_LABELS,
  SIDE_SHORT,
  STATUS_WORDS,
  type StageFrame,
} from "./model.ts";

/** What the controls show and do. */
export interface TheatreControls {
  readonly playing: boolean;
  readonly speed: ClockSpeed;
  /** Position in the run, from 0, and the run's length. */
  readonly pos: number;
  readonly length: number;
  onToggle(): void;
  onBack(): void;
  onForward(): void;
  onRestart(): void;
  onSpeed(speed: ClockSpeed): void;
}

/** Props of {@link ProofTheatre}. */
export type ProofTheatreProps<D> = {
  track: HoodTrack<D>;
  ctx: HoodContext<D>;
  frames: readonly StageFrame[];
  /** The stage index shown. */
  current: number;
  reducedMotion: boolean;
  /** Null during a live run: the stages follow the run. */
  controls: TheatreControls | null;
  /** Rail clicks, in the lab and after a run; `canJump` says which stages a run visits. */
  onJump?: ((stage: number) => void) | null;
  canJump?: (stage: number) => boolean;
  /** Labels across the top, such as "Stub prover". */
  badges?: ReactNode;
  /** A line under the theatre, such as the live run's honesty line. */
  footer?: ReactNode;
  /** A line above the controls, such as "Waiting for the transaction's result". */
  status?: ReactNode;
  className?: string | undefined;
};

const SPEED_OPTIONS = CLOCK_SPEEDS.map((s) => ({
  value: String(s) as `${ClockSpeed}`,
  label: s === 0.5 ? "½×" : `${s}×`,
}));

/** The words of an honesty label (spec 8). */
export function honestyText(label: HonestyLabel): string {
  switch (label.kind) {
    case "toy":
      return "Toy parameters";
    case "drawn":
      return "Drawn, not computed";
    case "simplified":
      return "Simplified constraints";
    case "stub":
      return "Stub";
    case "fixed-seed":
      return `Fixed seed: ${label.seed}`;
    case "estimate":
      return `${label.source.replace(/^spec/, "Spec")}: ${label.text}`;
    case "placeholder":
      return `Placeholder: ${label.text}`;
  }
}

/** The theatre. */
export function ProofTheatre<D>({
  track,
  ctx,
  frames,
  current,
  reducedMotion,
  controls,
  onJump = null,
  canJump = () => true,
  badges,
  footer,
  status,
  className,
}: ProofTheatreProps<D>) {
  const stages = track.stages;
  const stage = stages[current] ?? stages[0];
  const frame = frames[current] ?? { status: "upcoming", progress: 0 };
  const shownFrame: StageFrame =
    reducedMotion && frame.status !== "upcoming" ? { ...frame, progress: 1 } : frame;
  const previous = useCrossfade(current, reducedMotion ? 0 : 420);
  const prevStage = previous === null ? null : stages[previous];
  const prevFrame = previous === null ? null : (frames[previous] ?? null);
  const figureRef = useRef<HTMLElement>(null);
  const view = useFigureView(figureRef);
  if (!stage) return null;
  const n = stages.length;
  // Announced when the stage or its status changes, never on a tick: the text holds no progress.
  const announcement = `Stage ${current + 1} of ${n}: ${stage.title}, ${STATUS_WORDS[frame.status]}.`;
  const honesty = stage.honesty(ctx);
  const facts = stage.facts?.(ctx) ?? [];
  const notes = stage.notes?.(ctx) ?? [];
  return (
    <section
      aria-label={`Under the hood: ${PROOF_SYSTEM_LABELS[track.system]}`}
      data-hood-system={track.system}
      data-hood-mode={ctx.mode}
      className={cn("@container/hood flex scroll-mb-28 flex-col gap-6", className)}
    >
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <span className="flex min-w-0 items-center gap-2.5">
          <Badge tone={track.system} dot>
            {PROOF_SYSTEM_LABELS[track.system]}
          </Badge>
          <span className="truncate text-ink text-sm">
            Under the hood
            {ctx.scheme ? <span className="text-ink-faint"> · {ctx.scheme.label}</span> : null}
          </span>
        </span>
        {badges ? <span className="flex flex-wrap items-center gap-1.5">{badges}</span> : null}
      </header>

      <div className="grid gap-6 @[64rem]/hood:grid-cols-[12.5rem_minmax(0,1fr)] @[64rem]/hood:gap-10">
        <Rail track={track} frames={frames} current={current} onJump={onJump} canJump={canJump} />

        <div className="flex min-w-0 flex-col gap-5">
          <div className="flex flex-col gap-1.5">
            <p className="eyebrow">
              {SIDE_LABELS[stage.side]} · {current + 1} of {n}
            </p>
            <h3 className="flex flex-wrap items-center gap-x-3 gap-y-1 font-normal text-ink text-xl">
              <span data-hood-title="">{stage.title}</span>
              <StatusBadge status={frame.status} />
            </h3>
          </div>

          <div className="grid gap-6 @[40rem]/hood:grid-cols-[minmax(0,1.85fr)_minmax(14rem,1fr)] @[40rem]/hood:gap-8">
            <figure
              ref={figureRef}
              data-hood-stage-view={stage.id}
              data-status={frame.status}
              className="relative grid min-w-0 overflow-hidden rounded-xl @[28rem]/hood:border @[28rem]/hood:border-line @[28rem]/hood:bg-surface @[28rem]/hood:p-5"
            >
              <HoodViewProvider value={view}>
                {prevStage && prevFrame && previous !== current ? (
                  <div
                    aria-hidden="true"
                    key={`out-${previous}`}
                    className="hood-out pointer-events-none absolute inset-x-0 top-0 @[28rem]/hood:inset-x-5 @[28rem]/hood:top-5"
                  >
                    <prevStage.Drawing
                      ctx={ctx}
                      frame={reducedMotion ? { ...prevFrame, progress: 1 } : prevFrame}
                      reducedMotion={reducedMotion}
                    />
                  </div>
                ) : null}
                <div key={`in-${current}`} className="hood-in relative col-start-1 row-start-1">
                  <stage.Drawing ctx={ctx} frame={shownFrame} reducedMotion={reducedMotion} />
                </div>
              </HoodViewProvider>
            </figure>

            <div className="flex min-w-0 flex-col gap-5">
              <p className="text-ink text-sm leading-relaxed" data-hood-summary="">
                {stage.summary(ctx)}
              </p>
              {facts.length > 0 ? (
                <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-line border-t pt-4">
                  {facts.map((f) => (
                    <div key={f.label} className="flex min-w-0 flex-col gap-0.5">
                      <dt className="eyebrow">{f.label}</dt>
                      <dd className="tabular break-words font-mono text-ink text-sm">{f.value}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}
              {notes.length > 0 ? (
                <ul className="flex flex-col gap-1.5 text-ink-muted text-xs leading-relaxed">
                  {notes.map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              ) : null}
              {honesty.length > 0 ? (
                <ul aria-label="About these values" className="flex flex-wrap gap-1.5">
                  {honesty.map((h) => (
                    <li key={honestyText(h)} data-honesty={h.kind} className="max-w-full">
                      <Badge
                        appearance="outline"
                        className="h-auto! min-h-5 whitespace-normal! px-2 py-0.5 text-2xs"
                      >
                        {honestyText(h)}
                      </Badge>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      {status ? <div className="text-ink-muted text-sm">{status}</div> : null}
      {controls ? <Controls controls={controls} system={track.system} /> : null}
      {footer ? (
        <div className="border-line border-t pt-4 text-ink-muted text-xs leading-relaxed">
          {/* Kept off the right edge, where the floating activity button and toast sit. */}
          <div className="max-w-2xl">{footer}</div>
        </div>
      ) : null}
      <p aria-live="polite" aria-atomic="true" className="sr-only" data-hood-announce="">
        {announcement}
      </p>
    </section>
  );
}

/** Before the figure is measured, and where nothing measures: full size. */
const UNMEASURED: HoodView = { pxPerUnit: 1.2, narrow: false };

/**
 * How large a view-box unit is on screen in the figure, so drawings keep their
 * text at 10 px or more and stack their panels when narrow. Rounded, so a
 * resize re-renders only when the size changes noticeably.
 */
function useFigureView(ref: RefObject<HTMLElement | null>): HoodView {
  const [view, setView] = useState<HoodView>(UNMEASURED);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const apply = (width: number) => {
      if (width <= 0) return;
      // Rounded down, so a text size floor computed from it is met on screen.
      const pxPerUnit = Math.floor((width / VIEW_W) * 50) / 50;
      const narrow = pxPerUnit < NARROW_PX_PER_UNIT;
      setView((v) =>
        v.pxPerUnit === pxPerUnit && v.narrow === narrow ? v : { pxPerUnit, narrow },
      );
    };
    const cs = getComputedStyle(el);
    apply(el.clientWidth - Number.parseFloat(cs.paddingLeft) - Number.parseFloat(cs.paddingRight));
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry) apply(entry.contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return view;
}

/** The stage shown before the current one, kept for a short crossfade. */
function useCrossfade(current: number, ms: number): number | null {
  const [state, setState] = useState<{ shown: number; previous: number | null }>({
    shown: current,
    previous: null,
  });
  if (state.shown !== current) setState({ shown: current, previous: ms > 0 ? state.shown : null });
  useEffect(() => {
    if (state.previous === null) return;
    const id = window.setTimeout(() => setState((s) => ({ ...s, previous: null })), ms);
    return () => window.clearTimeout(id);
  }, [state.previous, ms]);
  return state.previous;
}

const STATUS_BADGE: Partial<
  Record<StageFrame["status"], { text: string; tone: "danger" | "neutral" }>
> = {
  failed: { text: "Failed", tone: "danger" },
  "not-reached": { text: "Not reached", tone: "neutral" },
};

function StatusBadge({ status }: { status: StageFrame["status"] }) {
  const b = STATUS_BADGE[status];
  if (!b) return null;
  return (
    <Badge tone={b.tone} className="h-5 px-2 text-2xs">
      {b.text}
    </Badge>
  );
}

// ---------------------------------------------------------------- rail

function Rail<D>({
  track,
  frames,
  current,
  onJump,
  canJump,
}: {
  track: HoodTrack<D>;
  frames: readonly StageFrame[];
  current: number;
  onJump: ((stage: number) => void) | null;
  canJump: (stage: number) => boolean;
}) {
  const tone = TONE[track.system];
  const n = track.stages.length;
  return (
    <nav aria-label="Stages" className="min-w-0">
      <ol className="flex items-stretch gap-1 @[64rem]/hood:flex-col @[64rem]/hood:gap-0">
        {track.stages.map((stage: HoodStage<D>, i) => {
          const frame = frames[i] ?? { status: "upcoming" as const, progress: 0 };
          const groupStart = i === 0 || track.stages[i - 1]?.side !== stage.side;
          const isCurrent = i === current;
          const interactive = onJump !== null && canJump(i);
          const label = `Stage ${i + 1} of ${n}: ${stage.title}, ${STATUS_WORDS[frame.status]}`;
          const body = (
            <>
              {/* Narrow: a bar per stage, its number under it. */}
              <span
                aria-hidden="true"
                className={cn(
                  "relative block h-[3px] overflow-hidden rounded-full @[64rem]/hood:hidden",
                  frame.status === "not-reached"
                    ? "bg-transparent outline-1 outline-line outline-dashed"
                    : "bg-line",
                )}
              >
                <span
                  className={cn(
                    "absolute inset-y-0 left-0 w-full origin-left transition-transform duration-(--dur-base) ease-out",
                    frame.status === "failed" ? "bg-danger" : tone.bg,
                    frame.status === "done" || frame.status === "failed"
                      ? "scale-x-100"
                      : frame.status === "active"
                        ? "scale-x-50 opacity-70"
                        : "scale-x-0",
                  )}
                />
              </span>
              <span
                aria-hidden="true"
                className={cn(
                  "tabular font-mono text-[0.625rem] leading-none @[64rem]/hood:hidden",
                  isCurrent ? "text-ink" : "text-ink-faint",
                )}
              >
                {String(i + 1).padStart(2, "0")}
              </span>
              {/* Wide: a node and the stage's name. */}
              <Node status={frame.status} toneBg={tone.bg} toneBorder={tone.border} />
              <span
                className={cn(
                  "hidden min-w-0 text-left text-sm leading-snug @[64rem]/hood:block",
                  isCurrent
                    ? "font-medium text-ink"
                    : frame.status === "upcoming" || frame.status === "not-reached"
                      ? "text-ink-faint"
                      : "text-ink-muted",
                )}
              >
                {stage.title}
              </span>
            </>
          );
          const inner = cn(
            "flex w-full flex-col gap-1.5 rounded-sm py-2 @[64rem]/hood:flex-row @[64rem]/hood:items-center @[64rem]/hood:gap-3 @[64rem]/hood:py-1.5",
            "min-h-9 justify-center pointer-coarse:min-h-11 @[64rem]/hood:justify-start",
          );
          return (
            <li
              key={stage.id}
              data-hood-stage={stage.id}
              data-status={frame.status}
              data-current={isCurrent ? "" : undefined}
              className={cn(
                "relative min-w-0 flex-1 @[64rem]/hood:flex-none",
                groupStart && i > 0 && "ml-1.5 @[64rem]/hood:mt-3 @[64rem]/hood:ml-0",
              )}
            >
              {groupStart ? (
                <span className="eyebrow hidden pb-1 @[64rem]/hood:block">
                  {SIDE_SHORT[stage.side]}
                </span>
              ) : null}
              {interactive ? (
                <button
                  type="button"
                  aria-label={label}
                  aria-current={isCurrent ? "step" : undefined}
                  onClick={() => onJump?.(i)}
                  className={cn(
                    inner,
                    "transition-quiet hover:bg-sunken/70 @[64rem]/hood:-mx-2 @[64rem]/hood:w-[calc(100%+1rem)] @[64rem]/hood:px-2",
                  )}
                >
                  {body}
                </button>
              ) : (
                <span
                  role="img"
                  aria-label={label}
                  aria-current={isCurrent ? "step" : undefined}
                  className={inner}
                >
                  {body}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function Node({
  status,
  toneBg,
  toneBorder,
}: {
  status: StageFrame["status"];
  toneBg: string;
  toneBorder: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "relative hidden size-4 shrink-0 place-items-center rounded-full border @[64rem]/hood:grid",
        status === "done" && cn(toneBg, toneBorder, "text-canvas"),
        status === "failed" && "border-danger bg-danger text-canvas",
        status === "active" && toneBorder,
        status === "upcoming" && "border-line-strong",
        status === "not-reached" && "border-line-strong border-dashed",
      )}
    >
      {status === "done" ? <IconCheck size={10} strokeWidth={2.5} /> : null}
      {status === "failed" ? <IconX size={10} strokeWidth={2.5} /> : null}
      {status === "active" ? (
        <span className={cn("hood-pulse size-1.5 rounded-full", toneBg)} />
      ) : null}
    </span>
  );
}

// ---------------------------------------------------------------- controls

function Controls({
  controls: c,
  system,
}: {
  controls: TheatreControls;
  system: HoodTrack<unknown>["system"];
}) {
  const tone = TONE[system];
  return (
    <fieldset
      aria-label="Playback"
      className="m-0 flex min-w-0 flex-wrap items-center gap-x-4 gap-y-3 border-0 border-line border-t p-0 pt-4"
    >
      <div className="flex items-center gap-1">
        <IconButton label="Restart" icon={<IconReplay size={17} />} onClick={c.onRestart} />
        <IconButton
          label="Previous stage"
          icon={<IconChevronLeft size={18} />}
          disabled={c.pos <= 0}
          onClick={c.onBack}
        />
        <button
          type="button"
          aria-label={c.playing ? "Pause" : "Play"}
          aria-pressed={c.playing}
          onClick={c.onToggle}
          className={cn(
            "mx-1 inline-grid size-10 place-items-center rounded-full text-canvas transition-quiet hover:opacity-90 active:translate-y-px pointer-coarse:size-11",
            tone.bg,
          )}
        >
          {c.playing ? (
            <IconPause size={18} strokeWidth={2} />
          ) : (
            <IconPlay size={17} strokeWidth={2} />
          )}
        </button>
        <IconButton
          label="Next stage"
          icon={<IconChevronRight size={18} />}
          disabled={c.pos >= c.length - 1}
          onClick={c.onForward}
        />
      </div>
      <span className="tabular font-mono text-ink-faint text-xs" aria-hidden="true">
        {String(c.pos + 1).padStart(2, "0")} / {String(c.length).padStart(2, "0")}
      </span>
      <SegmentedControl
        aria-label="Speed"
        size="sm"
        options={SPEED_OPTIONS}
        value={String(c.speed) as `${ClockSpeed}`}
        onChange={(v) => c.onSpeed(Number(v) as ClockSpeed)}
      />
    </fieldset>
  );
}
