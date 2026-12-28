import { useRef } from "react";
import { cn } from "../lib/cn.ts";
import { useCssVar } from "./useCssVar.ts";

/** Colour of a {@link Meter}'s fill. */
export type MeterTone = "accent" | "ink" | "warning" | "danger" | "groth16" | "plonk" | "stark";

const fills: Record<MeterTone, string> = {
  accent: "bg-accent",
  ink: "bg-ink-muted",
  warning: "bg-warning",
  danger: "bg-danger",
  groth16: "bg-proof-groth16",
  plonk: "bg-proof-plonk",
  stark: "bg-proof-stark",
};

/** Props of {@link Meter}. */
export type MeterProps = {
  value: number;
  max: number;
  /** Accessible name, such as "Transaction size". */
  label: string;
  /** Read out instead of the number, such as "412 of 1,232 bytes". */
  valueText?: string;
  tone?: MeterTone;
  /** "progress" for work under way, "meter" for a measure against a limit. */
  role?: "meter" | "progressbar";
  className?: string;
};

/**
 * A thin bar showing a value against a limit: a transaction's size against
 * 1,232 bytes, its compute against its limit, a step's progress. The fill
 * scales on the x axis (transform, not layout), set through the CSSOM after
 * hydration; on the server it renders empty.
 */
export function Meter({
  value,
  max,
  label,
  valueText,
  tone = "accent",
  role = "meter",
  className,
}: MeterProps) {
  const fill = useRef<HTMLSpanElement>(null);
  const fraction = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  useCssVar(fill, "--meter", fraction);
  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: the role is "meter" or "progressbar", both named by aria-label
    <span
      role={role}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={Math.min(value, max)}
      aria-valuetext={valueText}
      className={cn("relative block h-1 overflow-hidden rounded-full bg-line", className)}
    >
      <span
        ref={fill}
        className={cn(
          "absolute inset-0 origin-left rounded-full [transform:scaleX(var(--meter,0))]",
          "motion-fade transition-transform duration-(--dur-slow) ease-out",
          fills[tone],
        )}
      />
    </span>
  );
}
