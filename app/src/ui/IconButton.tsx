import type { ButtonHTMLAttributes, MouseEvent, ReactNode, Ref } from "react";
import { cn } from "../lib/cn.ts";
import { Kbd } from "./Kbd.tsx";
import { Tooltip } from "./Tooltip.tsx";

/** Props of {@link IconButton}. */
export type IconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  /** Accessible name; also the tooltip text unless `tooltip` is false. */
  label: string;
  icon: ReactNode;
  size?: "sm" | "md";
  variant?: "ghost" | "quiet";
  /** Show `label` as a tooltip on hover and focus. */
  tooltip?: boolean;
  /** A keyboard shortcut: its name for `aria-keyshortcuts`, and the key shown in the tooltip. */
  shortcut?: { readonly aria: string; readonly key: string } | undefined;
  /** Where the tooltip opens; above by default. */
  tooltipSide?: "top" | "bottom";
  ref?: Ref<HTMLButtonElement>;
};

/** A square button holding one icon. Always named; at least 44 px on touch screens. */
export function IconButton({
  label,
  icon,
  size = "md",
  variant = "ghost",
  tooltip = true,
  shortcut,
  tooltipSide = "top",
  className,
  type = "button",
  disabled,
  onClick,
  ...rest
}: IconButtonProps) {
  const button = (
    <button
      type={type}
      aria-label={label}
      aria-disabled={disabled || undefined}
      aria-keyshortcuts={shortcut?.aria}
      onClick={(event: MouseEvent<HTMLButtonElement>) => {
        if (disabled) event.preventDefault();
        else onClick?.(event);
      }}
      className={cn(
        "inline-grid shrink-0 place-items-center rounded-md text-ink-muted transition-quiet",
        size === "sm" ? "size-8" : "size-10",
        "pointer-coarse:size-11",
        variant === "quiet" ? "border border-line bg-surface" : "",
        disabled
          ? "cursor-not-allowed text-ink-faint"
          : "cursor-pointer hover:bg-sunken hover:text-ink active:translate-y-px",
        className,
      )}
      {...rest}
    >
      {icon}
    </button>
  );
  if (!tooltip) return button;
  return (
    <Tooltip
      side={tooltipSide}
      content={shortcut ? <ShortcutHint label={label} keyName={shortcut.key} /> : label}
    >
      {button}
    </Tooltip>
  );
}

/** A control's name and its key, for a tooltip. */
export function ShortcutHint({ label, keyName }: { label: string; keyName: string }) {
  return (
    <span className="inline-flex items-center gap-2">
      {label}
      <Kbd>{keyName}</Kbd>
    </span>
  );
}
