import { type ReactNode, useId } from "react";
import { cn } from "../lib/cn.ts";
import { Tooltip } from "./Tooltip.tsx";

/** One option of a {@link SegmentedControl}. */
export type SegmentedOption<T extends string> = {
  value: T;
  label: ReactNode;
  /** Shown before the label, such as an icon or a tint dot. */
  leading?: ReactNode;
  /** The option cannot be chosen. */
  disabled?: boolean;
  /** Why the option is disabled, or a short description: a tooltip, and the radio's description. */
  reason?: ReactNode;
};

/** Props of {@link SegmentedControl}. */
export type SegmentedControlProps<T extends string> = {
  /** Two to six options. Each takes the width of the widest. */
  options: ReadonlyArray<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  /** Accessible name of the group, required when no visible label names it. */
  "aria-label"?: string;
  "aria-labelledby"?: string;
  /** Form field name. Defaults to a generated one. */
  name?: string;
  size?: "sm" | "md";
  /** Stretch to the container's width. */
  block?: boolean;
  className?: string;
};

// Literal class names, so Tailwind sees them: indicator width for n options, offset for index i.
const indicatorWidth: Record<number, string> = {
  2: "w-[calc((100%-0.5rem)/2)]",
  3: "w-[calc((100%-0.5rem)/3)]",
  4: "w-[calc((100%-0.5rem)/4)]",
  5: "w-[calc((100%-0.5rem)/5)]",
  6: "w-[calc((100%-0.5rem)/6)]",
};
const indicatorOffset = [
  "translate-x-0",
  "translate-x-full",
  "translate-x-[200%]",
  "translate-x-[300%]",
  "translate-x-[400%]",
  "translate-x-[500%]",
];

/**
 * A row of mutually exclusive options with a sliding indicator, built on native
 * radio inputs: arrow keys move the choice and skip disabled options, which
 * explain themselves in a tooltip. The indicator is placed by classes alone, so
 * the server-rendered page shows the choice before any script runs. Used for the
 * admission mode ("Commit-reveal | Zero-knowledge"), scheme groups and the network.
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  name,
  size = "md",
  block = false,
  className,
  ...aria
}: SegmentedControlProps<T>) {
  const groupId = useId();
  const groupName = name ?? groupId;
  const count = Math.min(Math.max(options.length, 2), 6);
  const selected = options.findIndex((o) => o.value === value);

  return (
    <div
      role="radiogroup"
      {...aria}
      className={cn(
        "relative isolate grid auto-cols-fr grid-flow-col rounded-md border border-line bg-sunken p-1",
        block ? "w-full" : "w-fit",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "-z-10 absolute inset-y-1 left-1 rounded-sm border border-line bg-surface",
          "transition-[translate,opacity] duration-(--dur-gentle) ease-out",
          indicatorWidth[count],
          indicatorOffset[Math.max(selected, 0)],
          selected < 0 && "opacity-0",
        )}
      />
      {options.map((option, index) => {
        const id = `${groupId}-${index}`;
        const reasonId = option.reason ? `${id}-reason` : undefined;
        const isSelected = index === selected;
        const label = (
          <label
            key={option.value}
            htmlFor={id}
            className={cn(
              "inline-flex w-full select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-sm px-3 font-medium transition-quiet",
              "has-focus-visible:outline-2 has-focus-visible:outline-accent",
              // A radio disabled by a surrounding fieldset looks like a disabled option.
              "has-disabled:cursor-not-allowed has-disabled:text-ink-faint",
              size === "sm" ? "h-7 text-xs pointer-coarse:h-9" : "h-8 text-sm pointer-coarse:h-10",
              option.disabled
                ? "cursor-not-allowed text-ink-faint"
                : isSelected
                  ? "cursor-default text-ink"
                  : "cursor-pointer text-ink-muted hover:bg-hover hover:text-ink",
            )}
          >
            <input
              id={id}
              type="radio"
              name={groupName}
              value={option.value}
              checked={isSelected}
              disabled={option.disabled}
              aria-describedby={reasonId}
              onChange={() => onChange(option.value)}
              className="sr-only"
            />
            {option.leading}
            {option.label}
          </label>
        );
        return option.reason ? (
          <Tooltip
            key={option.value}
            id={reasonId}
            content={option.reason}
            anchorClassName="w-full"
          >
            {label}
          </Tooltip>
        ) : (
          <span key={option.value} className="inline-flex w-full">
            {label}
          </span>
        );
      })}
    </div>
  );
}
