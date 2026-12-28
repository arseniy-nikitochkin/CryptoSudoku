import type { ReactNode } from "react";
import { cn } from "../lib/cn.ts";

/**
 * Figures drawn from the subject: an empty box of the grid, the track a
 * submission follows from commit to payout, and a box with one cell gone wrong.
 */
export type EmptyFigure = "box" | "track" | "fault";

/** Props of {@link EmptyState}. */
export type EmptyStateProps = {
  /** The figure beside the words; "fault" goes with `tone: "danger"`. */
  figure?: EmptyFigure;
  /** One short line: what is (not) here. */
  title: string;
  /** A sentence or two on why, and what to do next. */
  children?: ReactNode;
  /** Buttons or links, the first being the one most people want. */
  actions?: ReactNode;
  /** "danger" for a failure; the default is quiet. */
  tone?: "quiet" | "danger";
  /** Read by tests and styles: which list or screen is empty. */
  name?: string;
  /** "alert" for a failure that appeared after the page loaded. */
  role?: "status" | "alert";
  /** "compact" for narrow places such as the activity dock. */
  size?: "regular" | "compact";
  className?: string;
};

/**
 * What a screen shows when there is nothing to list, or when it could not be
 * read: a geometric figure whose lines draw once and rest, a title, a reason
 * and the next step. It takes the space the list would have taken, so the
 * page does not jump when data arrives later.
 */
export function EmptyState({
  figure = "box",
  title,
  children,
  actions,
  tone = "quiet",
  name,
  role = "status",
  size = "regular",
  className,
}: EmptyStateProps) {
  const compact = size === "compact";
  return (
    <section
      role={role}
      aria-label={title}
      data-empty={name}
      data-tone={tone}
      className={cn(
        "grid rounded-lg border border-dashed",
        tone === "danger" ? "border-danger/40" : "border-line-strong",
        compact
          ? "gap-4 px-5 py-6"
          : "min-h-72 content-center gap-8 px-6 py-10 @2xl/main:grid-cols-[auto_1fr] @2xl/main:items-center @2xl/main:gap-14 @2xl/main:px-14",
        className,
      )}
    >
      <Figure kind={figure} tone={tone} compact={compact} />
      <div className="flex max-w-md flex-col items-start gap-2.5">
        <h2 className={cn("font-normal text-ink", compact ? "text-base" : "text-xl")}>{title}</h2>
        {children ? (
          <div className="measure text-ink-muted text-sm leading-relaxed">{children}</div>
        ) : null}
        {actions ? <div className="mt-3 flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
    </section>
  );
}

/** Lines of the figures, each drawn in once (`empty-draw`), in document order. */
function Figure({
  kind,
  tone,
  compact,
}: {
  kind: EmptyFigure;
  tone: "quiet" | "danger";
  compact: boolean;
}) {
  const size = compact ? 56 : 104;
  const ink = tone === "danger" ? "text-danger" : "text-line-strong";
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 96 96"
      fill="none"
      className={cn("empty-figure shrink-0", ink)}
    >
      {kind === "track" ? <Track /> : <Box fault={kind === "fault"} />}
    </svg>
  );
}

/** A box of the grid, three by three, with one cell lit, or one cell at fault. */
function Box({ fault }: { fault: boolean }) {
  return (
    <>
      <rect
        x={fault ? 35.5 : 6.5}
        y={fault ? 35.5 : 6.5}
        width="25"
        height="25"
        rx="2.5"
        className={cn("empty-fill", fault ? "fill-danger-soft" : "fill-accent-soft")}
      />
      <rect
        className="empty-draw"
        pathLength={1}
        x="4.5"
        y="4.5"
        width="87"
        height="87"
        rx="6"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path
        className="empty-draw"
        pathLength={1}
        d="M33.5 4.5v87M62.5 4.5v87"
        stroke="currentColor"
      />
      <path
        className="empty-draw"
        pathLength={1}
        d="M4.5 33.5h87M4.5 62.5h87"
        stroke="currentColor"
      />
      {fault ? (
        <path
          className="empty-draw text-danger"
          pathLength={1}
          d="M43 43l10 10M53 43l-10 10"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      ) : (
        <circle className="empty-fill fill-accent" cx="19" cy="19" r="2.5" />
      )}
    </>
  );
}

/** Commit, reveal, payout: three stations on a line, none reached yet but the first. */
function Track() {
  return (
    <>
      <path
        className="empty-draw"
        pathLength={1}
        d="M21 48H39.75M56.25 48H75.75"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <circle className="empty-fill fill-accent-soft" cx="12" cy="48" r="9" />
      <circle className="empty-fill fill-accent" cx="12" cy="48" r="3.5" />
      <circle
        className="empty-draw"
        pathLength={1}
        cx="48"
        cy="48"
        r="8.25"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <circle
        className="empty-draw"
        pathLength={1}
        cx="84"
        cy="48"
        r="8.25"
        stroke="currentColor"
        strokeWidth="1.5"
      />
    </>
  );
}
