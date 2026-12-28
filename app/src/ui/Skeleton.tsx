import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../lib/cn.ts";

/** A placeholder block. Size it with classes; it is hidden from assistive technology. */
export function Skeleton({ className, ...rest }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span aria-hidden="true" className={cn("skeleton block rounded-sm", className)} {...rest} />
  );
}

const lineWidths = ["w-full", "w-11/12", "w-4/5", "w-2/3", "w-3/5"] as const;

/** Placeholder lines of text at the height of the current line. The last line is shorter. */
export function SkeletonText({ lines = 3, className }: { lines?: number; className?: string }) {
  return (
    <span aria-hidden="true" className={cn("flex flex-col gap-2", className)}>
      {Array.from({ length: lines }, (_, i) => (
        <span
          // Lines are static placeholders with no identity beyond their position.
          // biome-ignore lint/suspicious/noArrayIndexKey: static list
          key={i}
          className={cn(
            "skeleton block h-[0.8em] rounded-xs",
            i === lines - 1 && lines > 1 ? "w-3/5" : lineWidths[i % lineWidths.length],
          )}
        />
      ))}
    </span>
  );
}

/**
 * Marks a region as loading: `aria-busy`, and a label for screen readers.
 * Put skeletons inside; replace the whole region when the data arrives.
 */
export function Loading({
  label = "Loading",
  className,
  children,
}: {
  label?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div aria-busy="true" className={className}>
      <span className="sr-only" role="status">
        {label}
      </span>
      {children}
    </div>
  );
}
