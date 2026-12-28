import { type ReactNode, useId } from "react";
import { cn } from "../lib/cn.ts";
import type { ProofSystem } from "./Badge.tsx";
import { IconCheck } from "./icons.tsx";
import { Tooltip } from "./Tooltip.tsx";

/** Tint of a {@link CheckboxChip} when checked. */
export type ChipTint = ProofSystem | "accent";

const tints: Record<ChipTint, { on: string; mark: string }> = {
  accent: { on: "border-accent-line bg-accent-soft", mark: "bg-accent text-accent-ink" },
  groth16: {
    on: "border-proof-groth16/40 bg-proof-groth16-soft",
    mark: "bg-proof-groth16 text-canvas",
  },
  plonk: { on: "border-proof-plonk/40 bg-proof-plonk-soft", mark: "bg-proof-plonk text-canvas" },
  stark: { on: "border-proof-stark/40 bg-proof-stark-soft", mark: "bg-proof-stark text-canvas" },
};

/** Props of {@link CheckboxChip}. */
export type CheckboxChipProps = {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label: ReactNode;
  /** A second, quieter line, such as the toolchain or a figure. */
  detail?: ReactNode;
  tint?: ChipTint;
  disabled?: boolean;
  /** Why it is disabled; shown as a tooltip. */
  reason?: ReactNode;
  name?: string;
  value?: string;
  className?: string;
};

/**
 * A checkbox drawn as a chip, for a choice that is on or off, such as a
 * confirmation. A native checkbox underneath keeps keyboard and form behaviour.
 */
export function CheckboxChip({
  checked,
  onCheckedChange,
  label,
  detail,
  tint = "accent",
  disabled = false,
  reason,
  name,
  value,
  className,
}: CheckboxChipProps) {
  const id = useId();
  const t = tints[tint];
  const chip = (
    <label
      htmlFor={id}
      className={cn(
        "group relative inline-flex min-h-10 select-none items-center gap-2.5 rounded-md border px-3 py-2 transition-quiet",
        "has-focus-visible:outline-2 has-focus-visible:outline-accent has-focus-visible:outline-offset-2",
        checked ? t.on : "border-line bg-surface",
        disabled
          ? "cursor-not-allowed text-ink-faint"
          : cn("cursor-pointer", !checked && "hover:border-line-strong"),
        className,
      )}
    >
      <input
        id={id}
        type="checkbox"
        className="peer sr-only"
        checked={checked}
        name={name}
        value={value}
        aria-disabled={disabled || undefined}
        onChange={(event) => {
          if (!disabled) onCheckedChange(event.target.checked);
        }}
      />
      <span
        aria-hidden="true"
        className={cn(
          "grid size-4 shrink-0 place-items-center rounded-xs border transition-quiet",
          checked ? cn("border-transparent", t.mark) : "border-line-strong bg-canvas",
        )}
      >
        <IconCheck
          size={12}
          strokeWidth={2.25}
          className={cn(
            "transition-quiet",
            checked ? "scale-100 opacity-100" : "scale-75 opacity-0",
          )}
        />
      </span>
      <span className="flex min-w-0 flex-col leading-tight">
        <span className={cn("font-medium text-sm", disabled ? "text-ink-faint" : "text-ink")}>
          {label}
        </span>
        {detail ? <span className="text-ink-muted text-xs">{detail}</span> : null}
      </span>
    </label>
  );
  return reason ? <Tooltip content={reason}>{chip}</Tooltip> : chip;
}

/** Props of {@link RadioChip}. */
export type RadioChipProps = Omit<CheckboxChipProps, "onCheckedChange" | "name"> & {
  /** Told when this option becomes the chosen one. */
  onSelect: () => void;
  /** The group's name: radios that share it form one choice. */
  name: string;
};

/**
 * A radio button drawn as a chip, for a single choice such as the bounty's
 * proof scheme. A native radio underneath keeps the arrow keys moving the
 * choice through its group, and form behaviour.
 */
export function RadioChip({
  checked,
  onSelect,
  label,
  detail,
  tint = "accent",
  disabled = false,
  reason,
  name,
  value,
  className,
}: RadioChipProps) {
  const id = useId();
  const t = tints[tint];
  const chip = (
    <label
      htmlFor={id}
      className={cn(
        "group relative inline-flex min-h-10 select-none items-center gap-2.5 rounded-md border px-3 py-2 transition-quiet",
        "has-focus-visible:outline-2 has-focus-visible:outline-accent has-focus-visible:outline-offset-2",
        checked ? t.on : "border-line bg-surface",
        disabled
          ? "cursor-not-allowed text-ink-faint"
          : cn("cursor-pointer", !checked && "hover:border-line-strong"),
        className,
      )}
    >
      <input
        id={id}
        type="radio"
        className="peer sr-only"
        checked={checked}
        name={name}
        value={value}
        aria-disabled={disabled || undefined}
        onChange={(event) => {
          if (!disabled && event.target.checked) onSelect();
        }}
      />
      <span
        aria-hidden="true"
        className={cn(
          "grid size-4 shrink-0 place-items-center rounded-full border transition-quiet",
          checked ? cn("border-transparent", t.mark) : "border-line-strong bg-canvas",
        )}
      >
        <span
          className={cn(
            "size-1.5 rounded-full bg-current transition-quiet",
            checked ? "scale-100 opacity-100" : "scale-50 opacity-0",
          )}
        />
      </span>
      <span className="flex min-w-0 flex-col leading-tight">
        <span className={cn("font-medium text-sm", disabled ? "text-ink-faint" : "text-ink")}>
          {label}
        </span>
        {detail ? <span className="text-ink-muted text-xs">{detail}</span> : null}
      </span>
    </label>
  );
  return reason ? <Tooltip content={reason}>{chip}</Tooltip> : chip;
}
