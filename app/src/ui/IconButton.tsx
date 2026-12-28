import type { ButtonHTMLAttributes, MouseEvent, ReactNode, Ref } from "react";
import { cn } from "../lib/cn.ts";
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
  ref?: Ref<HTMLButtonElement>;
};

/** A square button holding one icon. Always named; at least 44 px on touch screens. */
export function IconButton({
  label,
  icon,
  size = "md",
  variant = "ghost",
  tooltip = true,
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
          : "hover:bg-sunken hover:text-ink active:translate-y-px",
        className,
      )}
      {...rest}
    >
      {icon}
    </button>
  );
  return tooltip ? <Tooltip content={label}>{button}</Tooltip> : button;
}
