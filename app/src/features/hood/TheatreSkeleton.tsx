/**
 * The theatre's place while its chunk or its track loads, and on the server:
 * the same layout, with the rail's bars and an empty drawing area. Light: it
 * imports no track and no drawing.
 */

import { cn } from "../../lib/cn.ts";

/** Props of {@link TheatreSkeleton}. */
export type TheatreSkeletonProps = {
  /** How many stages the rail shows. */
  stages?: number;
  /** Says why it waits; read by screen readers. */
  label?: string;
  className?: string | undefined;
};

/** A placeholder with the theatre's shape. */
export function TheatreSkeleton({
  stages = 9,
  label = "Loading the stages",
  className,
}: TheatreSkeletonProps) {
  return (
    <div
      role="status"
      aria-label={label}
      data-hood-skeleton=""
      className={cn("@container/hood flex flex-col gap-6", className)}
    >
      <div className="flex items-center gap-2.5">
        <span className="skeleton h-6 w-20 rounded-full" />
        <span className="skeleton h-3.5 w-28 rounded-sm" />
      </div>
      <div className="grid gap-6 @[64rem]/hood:grid-cols-[12.5rem_minmax(0,1fr)] @[64rem]/hood:gap-10">
        <div className="flex gap-1 @[64rem]/hood:flex-col @[64rem]/hood:gap-3">
          {Array.from({ length: stages }, (_, i) => (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: a fixed row of placeholders
              key={i}
              className="h-[3px] flex-1 rounded-full bg-line @[64rem]/hood:h-3.5 @[64rem]/hood:flex-none @[64rem]/hood:w-3/4"
            />
          ))}
        </div>
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-2">
            <span className="skeleton h-3 w-32 rounded-sm" />
            <span className="skeleton h-6 w-56 rounded-sm" />
          </div>
          <div className="grid gap-6 @[40rem]/hood:grid-cols-[minmax(0,1.85fr)_minmax(14rem,1fr)] @[40rem]/hood:gap-8">
            <div className="aspect-[8/5] rounded-xl border border-line bg-surface" />
            <div className="flex flex-col gap-2.5">
              <span className="skeleton h-3.5 w-full rounded-sm" />
              <span className="skeleton h-3.5 w-11/12 rounded-sm" />
              <span className="skeleton h-3.5 w-2/3 rounded-sm" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
