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
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cn } from "../../lib/cn.ts";
import { Badge, PROOF_SYSTEM_LABELS } from "../../ui/Badge.tsx";
import { IconButton, ShortcutHint } from "../../ui/IconButton.tsx";
import { IconCheck, IconChevronLeft, IconChevronRight, IconInfo } from "../../ui/icons.tsx";
import { IconPause, IconPlay, IconReplay, IconSkipBack, IconX } from "../../ui/icons-extra.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { Tooltip } from "../../ui/Tooltip.tsx";
import { CLOCK_SPEEDS, type ClockSpeed } from "./clock.ts";
import { useDesign } from "./design-compare.ts";
import { HintLayer } from "./draw/hints.tsx";
import { type HoodView, HoodViewProvider, NARROW_PX_PER_UNIT, TONE, VIEW_W } from "./draw/svg.tsx";
import {
  type HonestyLabel,
  type HoodContext,
  type HoodStage,
  type HoodSystem,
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
  /** The current stage's drawing is moving, through the run or on its own. */
  readonly stageMoving: boolean;
  /** How far the current stage's drawing has played, 0 to 1. */
  readonly stageProgress: number;
  onToggle(): void;
  onBack(): void;
  onForward(): void;
  onRestart(): void;
  onSpeed(speed: ClockSpeed): void;
  /** Pause the current stage, resume it, or play it again once it has ended. */
  onStage(): void;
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
  /** A line in the bar while there are no controls, such as "Waiting for the transaction's result". */
  status?: ReactNode;
  className?: string | undefined;
};

const SPEED_OPTIONS = CLOCK_SPEEDS.map((s) => ({
  value: String(s) as `${ClockSpeed}`,
  label: speedLabel(s),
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
  const rootRef = useRef<HTMLElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const pinned = usePinned(rootRef, barRef);
  const stageControl = !reducedMotion;
  useTheatreKeys(ctx.mode === "lab" ? "page" : "theatre", rootRef, controls ?? null, stageControl);
  if (!stage) return null;
  const n = stages.length;
  // Announced when the stage or its status changes, never on a tick: the text holds no progress.
  const announcement = `Stage ${current + 1} of ${n}: ${stage.title}, ${STATUS_WORDS[frame.status]}.`;
  const honesty = stage.honesty(ctx);
  const facts = stage.facts?.(ctx) ?? [];
  const notes = stage.notes?.(ctx) ?? [];
  return (
    // A click or tap outside a control puts focus on the view, where every shortcut acts (spec 8).
    <section
      ref={rootRef}
      tabIndex={-1}
      onPointerDown={(e) => {
        if (e.target instanceof Element && e.target.closest(INTERACTIVE)) return;
        rootRef.current?.focus({ preventScroll: true });
      }}
      aria-label={`Under the hood: ${PROOF_SYSTEM_LABELS[track.system]}`}
      data-hood-system={track.system}
      data-hood-mode={ctx.mode}
      className={cn("@container/hood flex scroll-mb-28 flex-col gap-6 outline-none", className)}
    >
      {/* Where the bar holds the name beside its controls, it moves there (spec 8). */}
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 @[26.5rem]/hood:hidden">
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

      {controls || status || ctx.mode === "live" ? (
        // Sticks under the site header while the theatre is on screen, so a tall drawing
        // never puts the controls out of reach. A live run holds the bar's place with its
        // status until the controls arrive, so nothing below moves when the run ends. Its band
        // reaches past the column on both sides, so its content keeps an inset where the band
        // shows against a tinted card, and still lines up with the stages below.
        <div
          ref={barRef}
          data-hood-bar=""
          data-pinned={pinned ? "" : undefined}
          className="@container/bar sticky top-(--header-h) z-10 -mx-3 flex min-h-14 items-center border-line border-b bg-canvas px-3 py-2"
        >
          {controls ? (
            <Controls
              controls={controls}
              system={track.system}
              stageControl={stageControl}
              lead={
                <BarName
                  system={track.system}
                  scheme={ctx.scheme?.label ?? null}
                  badges={badges}
                  pinned={pinned}
                  numbers={counterText(controls.pos, controls.length)}
                  title={stage.title}
                />
              }
            />
          ) : (
            <div className="flex min-w-0 items-center gap-x-4">
              <BarName
                system={track.system}
                scheme={ctx.scheme?.label ?? null}
                badges={badges}
                pinned={pinned}
                numbers={counterText(current, n)}
                title={stage.title}
              />
              <p className="flex min-w-0 items-center gap-2.5 text-ink-muted text-sm">
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-1.5 shrink-0 rounded-full motion-safe:animate-pulse",
                    TONE[track.system].bg,
                  )}
                />
                {status ?? "Following the run. Step through it once it ends."}
              </p>
            </div>
          )}
        </div>
      ) : null}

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
                <HintLayer resetKey={current} progress={shownFrame.progress}>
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
                </HintLayer>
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
                <ul
                  aria-label="About these values"
                  className="flex flex-col gap-1.5 border-line border-t pt-4 text-ink-muted text-xs leading-relaxed"
                >
                  {honesty.map((h) => (
                    <li key={honestyText(h)} data-honesty={h.kind} className="flex gap-2">
                      <IconInfo
                        size={13}
                        aria-hidden="true"
                        className="mt-0.5 shrink-0 text-ink-faint"
                      />
                      <span className="min-w-0">{honestyText(h)}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          </div>
        </div>
      </div>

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
      // Also refuses NaN, from padding the browser reports as empty.
      if (!(width > 0)) return;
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
                  "tabular font-mono text-[0.625rem] leading-none transition-quiet @[64rem]/hood:hidden",
                  isCurrent ? "text-ink" : "text-ink-faint group-hover:text-ink",
                )}
              >
                {String(i + 1).padStart(2, "0")}
              </span>
              {/* Wide: a node and the stage's name. */}
              <Node status={frame.status} toneBg={tone.bg} toneBorder={tone.border} />
              <span
                className={cn(
                  "hidden min-w-0 text-left text-sm leading-snug transition-quiet @[64rem]/hood:block",
                  isCurrent
                    ? "font-medium text-ink"
                    : frame.status === "upcoming" || frame.status === "not-reached"
                      ? "text-ink-faint group-hover:text-ink-muted"
                      : "text-ink-muted group-hover:text-ink",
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
                    "group cursor-pointer transition-quiet @[64rem]/hood:-mx-2 @[64rem]/hood:w-[calc(100%+1rem)] @[64rem]/hood:px-2",
                    isCurrent ? "@[64rem]/hood:bg-ink/[0.07]" : "hover:bg-ink/[0.05]",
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

// ---------------------------------------------------------------- the bar's name

/** "06 / 17": a stage's number and the number of stages. */
function counterText(pos: number, length: number): string {
  return `${String(pos + 1).padStart(2, "0")} / ${String(length).padStart(2, "0")}`;
}

/** The two names share one cell and slide past each other. */
const NAME_LAYER =
  "col-start-1 row-start-1 flex min-w-0 items-center gap-2.5 transition-[opacity,translate] duration-(--dur-gentle) ease-out motion-reduce:transition-none";

/**
 * The left of the bar (spec 8): the view's name while the stages' top is on
 * screen, and the current stage, numbered, once the bar is pinned under the
 * site's header and the stage's own heading has scrolled away. Below 28rem
 * the bar has no room beside its controls, and the name stays in the row above.
 */
function BarName({
  system,
  scheme,
  badges,
  pinned,
  numbers,
  title,
}: {
  system: HoodSystem;
  scheme: string | null;
  badges: ReactNode;
  pinned: boolean;
  numbers: string;
  title: string;
}) {
  return (
    <div
      data-hood-bar-name={pinned ? "stage" : "view"}
      className="hidden min-w-0 @[28rem]/bar:grid"
    >
      {/* Read in both states: the stage's copy beside it is for the eye only. */}
      <span className={cn(NAME_LAYER, pinned && "-translate-y-2 opacity-0")}>
        <Badge tone={system} dot className="shrink-0">
          {PROOF_SYSTEM_LABELS[system]}
        </Badge>
        <span className="hidden min-w-0 truncate text-ink text-sm @[44rem]/bar:inline">
          Under the hood
          {scheme ? <span className="text-ink-faint"> · {scheme}</span> : null}
        </span>
        {badges ? (
          <span className="hidden shrink-0 items-center gap-1.5 @[60rem]/bar:flex">{badges}</span>
        ) : null}
      </span>
      {/* A copy of the stage's heading and number, for the eye only. */}
      <span
        aria-hidden="true"
        data-hood-bar-stage=""
        className={cn(NAME_LAYER, !pinned && "translate-y-2 opacity-0")}
      >
        <span className="tabular shrink-0 font-mono text-ink-faint text-xs">{numbers}</span>
        <span className="hidden min-w-0 truncate text-ink text-sm @[44rem]/bar:inline">
          {title}
        </span>
      </span>
    </div>
  );
}

/**
 * Whether the bar is pinned under the site's header: the theatre's top has
 * scrolled under the header and the bar sits at its sticky offset, or above it
 * as the theatre's end leaves. False where nothing has layout, as on the server.
 */
function usePinned(
  rootRef: RefObject<HTMLElement | null>,
  barRef: RefObject<HTMLElement | null>,
): boolean {
  const [pinned, setPinned] = useState(false);
  useEffect(() => {
    const root = rootRef.current;
    const bar = barRef.current;
    if (!root || !bar) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const b = bar.getBoundingClientRect();
      const top = Number.parseFloat(getComputedStyle(bar).top);
      if (!(b.height > 0) || !Number.isFinite(top)) return setPinned(false);
      setPinned(b.top <= top + 1 && root.getBoundingClientRect().top < top - 1);
    };
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [rootRef, barRef]);
  return pinned;
}

// ---------------------------------------------------------------- controls

/** The theatre's keys (spec 8, "Proof lab"), by action. */
const KEYS = {
  toggle: { aria: "Space", key: "Space" },
  back: { aria: "ArrowLeft", key: "←" },
  forward: { aria: "ArrowRight", key: "→" },
  stage: { aria: "R", key: "R" },
  restart: { aria: "Home", key: "Home" },
} as const;

/** Where typing goes, so no shortcut fires. */
const TYPING =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"]';
/** Controls that move with the arrow keys and Home themselves. */
const OWN_ARROWS =
  '[role="radiogroup"], [role="tablist"], [role="grid"], [role="listbox"], [role="menu"], [role="slider"], [role="spinbutton"]';
/** What a click or tap uses itself, so it keeps its own focus. */
const INTERACTIVE =
  'button, a[href], input, select, textarea, label, summary, [role="button"], [tabindex]:not([tabindex="-1"])';
/** Controls that Space presses. */
const OWN_SPACE =
  'button, a[href], summary, [role="button"], [role="radio"], [role="checkbox"], [role="switch"], [role="tab"], [role="menuitem"], [role="option"], [role="gridcell"]';

/**
 * The shortcuts: Space plays or pauses the run, the arrows step, R handles the
 * current stage and Home restarts. On the lab's page they work anywhere; in a
 * live run only inside the theatre, because the board beside it takes the same
 * keys. None fires while focus is where typing goes, on a control that uses the
 * key itself, or while a dialog is open.
 */
function useTheatreKeys(
  scope: "page" | "theatre",
  rootRef: RefObject<HTMLElement | null>,
  controls: TheatreControls | null,
  stageControl: boolean,
) {
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    const c = controls;
    // A shortcut takes the key alone; held modifiers and composition keep the key's usual action.
    if (!c || e.defaultPrevented || e.isComposing) return;
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest(TYPING) || document.querySelector("dialog[open]")) return;
    const arrowsTaken = target?.closest(OWN_ARROWS) != null;
    // R by its character, or by its physical key on other layouts, as on the board.
    const key = e.key === "r" || e.key === "R" || e.code === "KeyR" ? "r" : e.key;
    switch (key) {
      case " ":
        if (target?.closest(OWN_SPACE) || e.repeat) return;
        c.onToggle();
        break;
      case "ArrowLeft":
        if (arrowsTaken || c.pos <= 0) return;
        c.onBack();
        break;
      case "ArrowRight":
        if (arrowsTaken || c.pos >= c.length - 1) return;
        c.onForward();
        break;
      case "Home":
        if (arrowsTaken || e.repeat) return;
        c.onRestart();
        break;
      case "r":
        // A character key: only with focus in the view, never page-wide (WCAG 2.1.4).
        if (!stageControl || e.repeat || !(target && rootRef.current?.contains(target))) return;
        c.onStage();
        break;
      default:
        return;
    }
    e.preventDefault();
  });
  useEffect(() => {
    const target = scope === "page" ? document : rootRef.current;
    if (!target) return;
    const listener = (e: Event) => onKey(e as KeyboardEvent);
    target.addEventListener("keydown", listener);
    return () => target.removeEventListener("keydown", listener);
  }, [scope, rootRef]);
}

/** Below this width the bar swaps the speed's three buttons for one that cycles. */
const COMPACT_BAR_PX = 488;

/** Whether the bar is too narrow for its full row. Wide where nothing measures. */
function useCompact(ref: RefObject<HTMLElement | null>): boolean {
  const [compact, setCompact] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const apply = () => setCompact(el.getBoundingClientRect().width < COMPACT_BAR_PX);
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return compact;
}

function speedLabel(speed: ClockSpeed): string {
  return speed === 0.25 ? "¼×" : speed === 0.5 ? "½×" : `${speed}×`;
}

function Controls({
  controls: c,
  system,
  stageControl,
  lead,
}: {
  controls: TheatreControls;
  system: HoodTrack<unknown>["system"];
  /** Offered unless motion is reduced, when every stage already shows whole. */
  stageControl: boolean;
  /** What the bar shows at its left: the view's name, or the current stage once pinned. */
  lead: ReactNode;
}) {
  const tone = TONE[system];
  const ref = useRef<HTMLFieldSetElement>(null);
  const compact = useCompact(ref);
  const nextSpeed = CLOCK_SPEEDS[(CLOCK_SPEEDS.indexOf(c.speed) + 1) % CLOCK_SPEEDS.length] ?? 1;
  const runLabel = c.playing ? "Pause" : "Play";
  const { controls: placement } = useDesign();
  const transport = (
    <div className="flex shrink-0 items-center gap-x-2.5">
      <div className="flex items-center gap-0.5">
        <IconButton
          label="Restart"
          icon={<IconSkipBack size={17} />}
          shortcut={KEYS.restart}
          tooltipSide="bottom"
          onClick={c.onRestart}
        />
        <IconButton
          label="Previous stage"
          icon={<IconChevronLeft size={18} />}
          shortcut={KEYS.back}
          tooltipSide="bottom"
          disabled={c.pos <= 0}
          onClick={c.onBack}
        />
        <Tooltip
          side="bottom"
          content={<ShortcutHint label={runLabel} keyName={KEYS.toggle.key} />}
        >
          <button
            type="button"
            aria-label={runLabel}
            aria-pressed={c.playing}
            aria-keyshortcuts={KEYS.toggle.aria}
            onClick={c.onToggle}
            className={cn(
              "mx-1 inline-grid size-10 cursor-pointer place-items-center rounded-full text-canvas transition-quiet hover:brightness-110 hover:ring-4 active:translate-y-px pointer-coarse:size-11",
              tone.bg,
              tone.ring,
            )}
          >
            {c.playing ? (
              <IconPause size={18} strokeWidth={2} />
            ) : (
              <IconPlay size={17} strokeWidth={2} />
            )}
          </button>
        </Tooltip>
        <IconButton
          label="Next stage"
          icon={<IconChevronRight size={18} />}
          shortcut={KEYS.forward}
          tooltipSide="bottom"
          disabled={c.pos >= c.length - 1}
          onClick={c.onForward}
        />
      </div>
      {stageControl && placement !== "right-after-speed" ? (
        <>
          <span aria-hidden="true" className="h-6 w-px shrink-0 bg-line" />
          <StageButton controls={c} system={system} />
        </>
      ) : null}
    </div>
  );
  const speed = compact ? (
    <Tooltip side="bottom" content="Speed">
      <button
        type="button"
        aria-label={`Speed ${speedLabel(c.speed)}, change to ${speedLabel(nextSpeed)}`}
        onClick={() => c.onSpeed(nextSpeed)}
        className="tabular inline-flex h-8 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-md border border-line px-2 font-mono text-ink-muted text-xs transition-quiet hover:bg-hover hover:text-ink pointer-coarse:h-11"
      >
        {speedLabel(c.speed)}
      </button>
    </Tooltip>
  ) : (
    <SegmentedControl
      aria-label="Speed"
      size="sm"
      options={SPEED_OPTIONS}
      value={String(c.speed) as `${ClockSpeed}`}
      onChange={(v) => c.onSpeed(Number(v) as ClockSpeed)}
    />
  );
  const divider = <span aria-hidden="true" className="h-6 w-px shrink-0 bg-line" />;
  // Where the controls sit is one of the lab's design comparisons (spec 8); the DOM order
  // follows the visual one, so Tab moves through them as they read.
  if (placement === "center")
    return (
      <fieldset
        ref={ref}
        aria-label="Playback"
        data-hood-controls={placement}
        className="m-0 grid w-full min-w-0 grid-cols-[1fr_auto_1fr] items-center gap-x-3 border-0 p-0"
      >
        <div className="min-w-0 justify-self-start">{lead}</div>
        {transport}
        <div className="flex min-w-0 justify-self-end">{speed}</div>
      </fieldset>
    );
  return (
    <fieldset
      ref={ref}
      aria-label="Playback"
      data-hood-controls={placement}
      className="m-0 flex w-full min-w-0 items-center gap-x-3 border-0 p-0"
    >
      <div className="mr-auto min-w-0">{lead}</div>
      {placement === "right-before-speed" ? (
        <>
          {transport}
          {divider}
          {speed}
        </>
      ) : (
        <>
          {speed}
          {divider}
          {/* After the speed, the stage control sits between it and the run's controls. */}
          {stageControl ? (
            <>
              <StageButton controls={c} system={system} />
              {divider}
            </>
          ) : null}
          {transport}
        </>
      )}
    </fieldset>
  );
}

/** The ring's radius in its 36-unit box, and its length. */
const RING_R = 15.5;
const RING_LENGTH = 2 * Math.PI * RING_R;

/**
 * The current stage's control: a ring that fills as its drawing plays, around
 * pause while it moves, play when it was paused part way, and replay at its end.
 */
function StageButton({
  controls: c,
  system,
}: {
  controls: TheatreControls;
  system: HoodTrack<unknown>["system"];
}) {
  const tone = TONE[system];
  const progress = Math.min(1, Math.max(0, c.stageProgress));
  const ended = !c.stageMoving && progress >= 1;
  const label = c.stageMoving ? "Pause stage" : ended ? "Replay stage" : "Play stage";
  return (
    <Tooltip side="bottom" content={<ShortcutHint label={label} keyName={KEYS.stage.key} />}>
      <button
        type="button"
        aria-label={label}
        aria-keyshortcuts={KEYS.stage.aria}
        data-hood-stage-control={c.stageMoving ? "moving" : ended ? "ended" : "paused"}
        onClick={c.onStage}
        className="relative inline-grid size-10 shrink-0 cursor-pointer place-items-center rounded-full text-ink-muted transition-quiet hover:bg-hover hover:text-ink pointer-coarse:size-11"
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 36 36"
          className="absolute inset-0 size-full -rotate-90"
        >
          <circle cx="18" cy="18" r={RING_R} fill="none" strokeWidth="2" className="stroke-line" />
          <circle
            cx="18"
            cy="18"
            r={RING_R}
            fill="none"
            strokeWidth="2"
            strokeLinecap="round"
            strokeDasharray={RING_LENGTH}
            strokeDashoffset={RING_LENGTH * (1 - progress)}
            className={cn(tone.stroke, progress <= 0 && "opacity-0")}
          />
        </svg>
        {c.stageMoving ? (
          <IconPause size={14} strokeWidth={2} />
        ) : ended ? (
          <IconReplay size={14} strokeWidth={2} />
        ) : (
          <IconPlay size={13} strokeWidth={2} />
        )}
      </button>
    </Tooltip>
  );
}
