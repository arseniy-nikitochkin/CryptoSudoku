import { type ReactNode, useId } from "react";
import { cn } from "../lib/cn.ts";

/** Props of {@link Switch}. */
export type SwitchProps = {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** Visible label. */
  label: ReactNode;
  /** A line under the label. */
  description?: ReactNode;
  disabled?: boolean;
  className?: string;
};

/** An on/off switch with its label, as `role="switch"`. The whole row is the target. */
export function Switch({
  checked,
  onCheckedChange,
  label,
  description,
  disabled = false,
  className,
}: SwitchProps) {
  const id = useId();
  return (
    <div className={cn("flex items-start justify-between gap-4", className)}>
      <span className="flex min-w-0 flex-col">
        <label
          htmlFor={id}
          className={cn("font-medium text-sm", disabled ? "text-ink-faint" : "text-ink")}
        >
          {label}
        </label>
        {description ? (
          <span id={`${id}-d`} className="text-ink-muted text-xs">
            {description}
          </span>
        ) : null}
      </span>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-describedby={description ? `${id}-d` : undefined}
        aria-disabled={disabled || undefined}
        onClick={() => {
          if (!disabled) onCheckedChange(!checked);
        }}
        className={cn(
          "group relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-quiet",
          "pointer-coarse:before:-inset-3 before:absolute before:content-['']",
          checked ? "border-accent bg-accent" : "border-line-strong bg-sunken",
          disabled && "cursor-not-allowed opacity-50",
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            "ml-0.5 size-3.5 rounded-full transition-[translate,background-color] duration-(--dur-base) ease-out",
            checked ? "translate-x-4 bg-accent-ink" : "translate-x-0 bg-ink-faint",
          )}
        />
      </button>
    </div>
  );
}
