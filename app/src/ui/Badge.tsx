import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../lib/cn.ts";

/** A bounty phase (spec 5.4). */
export type Phase = "commit" | "gap" | "reveal" | "settlement" | "closed";
/** A proof system (spec 15.4). */
export type ProofSystem = "groth16" | "plonk" | "stark";
/** Colour of a {@link Badge}: a phase, a proof system, or a status. */
export type BadgeTone =
  Phase | ProofSystem | "neutral" | "accent" | "success" | "warning" | "danger";

/** Text, wash and border classes per tone. Exported for components that tint other elements. */
export const toneClasses: Record<BadgeTone, { text: string; soft: string; dot: string }> = {
  commit: { text: "text-phase-commit", soft: "bg-phase-commit-soft", dot: "bg-phase-commit" },
  gap: { text: "text-phase-gap", soft: "bg-phase-gap-soft", dot: "bg-phase-gap" },
  reveal: { text: "text-phase-reveal", soft: "bg-phase-reveal-soft", dot: "bg-phase-reveal" },
  settlement: {
    text: "text-phase-settlement",
    soft: "bg-phase-settlement-soft",
    dot: "bg-phase-settlement",
  },
  closed: { text: "text-phase-closed", soft: "bg-phase-closed-soft", dot: "bg-phase-closed" },
  groth16: { text: "text-proof-groth16", soft: "bg-proof-groth16-soft", dot: "bg-proof-groth16" },
  plonk: { text: "text-proof-plonk", soft: "bg-proof-plonk-soft", dot: "bg-proof-plonk" },
  stark: { text: "text-proof-stark", soft: "bg-proof-stark-soft", dot: "bg-proof-stark" },
  neutral: { text: "text-ink-muted", soft: "bg-sunken", dot: "bg-ink-faint" },
  accent: { text: "text-accent", soft: "bg-accent-soft", dot: "bg-accent" },
  success: { text: "text-success", soft: "bg-success-soft", dot: "bg-success" },
  warning: { text: "text-warning", soft: "bg-warning-soft", dot: "bg-warning" },
  danger: { text: "text-danger", soft: "bg-danger-soft", dot: "bg-danger" },
};

/** Display names of the phases. */
export const PHASE_LABELS: Record<Phase, string> = {
  commit: "Commit",
  gap: "Gap",
  reveal: "Reveal",
  settlement: "Settlement",
  closed: "Closed",
};

/** Display names of the proof systems. */
export const PROOF_SYSTEM_LABELS: Record<ProofSystem, string> = {
  groth16: "Groth16",
  plonk: "PLONK",
  stark: "STARK",
};

/** Props of {@link Badge}. */
export type BadgeProps = HTMLAttributes<HTMLSpanElement> & {
  tone?: BadgeTone;
  /** Shows a dot before the label. */
  dot?: boolean;
  /** Makes the dot breathe: only for something live on the chain. */
  live?: boolean;
  /** "soft" fills with the wash; "outline" keeps the canvas and draws a hairline. */
  appearance?: "soft" | "outline";
  children: ReactNode;
};

/** A small tinted label for a phase, a proof system or a status. */
export function Badge({
  tone = "neutral",
  dot = false,
  live = false,
  appearance = "soft",
  className,
  children,
  ...rest
}: BadgeProps) {
  const t = toneClasses[tone];
  return (
    <span
      className={cn(
        "inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 font-medium text-xs",
        t.text,
        appearance === "soft" ? t.soft : "border border-line",
        className,
      )}
      {...rest}
    >
      {dot || live ? <Dot className={t.dot} live={live} /> : null}
      {children}
    </span>
  );
}

/** A 6 px dot; `live` makes it breathe slowly. Decorative. */
export function Dot({ className, live = false }: { className?: string; live?: boolean }) {
  return (
    <span aria-hidden="true" className="relative inline-flex size-1.5 shrink-0">
      {live ? (
        <span className={cn("absolute inset-0 animate-breathe rounded-full", className)} />
      ) : null}
      <span className={cn("relative inline-flex size-1.5 rounded-full", className)} />
    </span>
  );
}
