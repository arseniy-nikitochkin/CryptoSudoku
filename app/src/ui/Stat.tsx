import type { ReactNode } from "react";
import { cn } from "../lib/cn.ts";

/** Props of {@link Stat}. */
export type StatProps = {
  label: ReactNode;
  value: ReactNode;
  /** A short line under the value, such as a unit or a comparison. */
  hint?: ReactNode;
  /** "lg" for the one figure a screen is about. */
  size?: "md" | "lg";
  className?: string;
};

/** A labelled figure: an eyebrow label, a tabular value, an optional hint. */
export function Stat({ label, value, hint, size = "md", className }: StatProps) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)}>
      <dt className="eyebrow">{label}</dt>
      <dd
        className={cn(
          "tabular truncate font-mono text-ink",
          size === "lg" ? "font-light text-3xl tracking-tight" : "text-lg",
        )}
      >
        {value}
      </dd>
      {hint ? <dd className="text-ink-muted text-xs">{hint}</dd> : null}
    </div>
  );
}

/** A grid of {@link Stat}s, as a description list. */
export function StatGrid({ className, children }: { className?: string; children: ReactNode }) {
  return <dl className={cn("grid grid-cols-2 gap-x-6 gap-y-5", className)}>{children}</dl>;
}
