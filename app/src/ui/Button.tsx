import { createLink } from "@tanstack/react-router";
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, MouseEvent, ReactNode, Ref } from "react";
import { cn } from "../lib/cn.ts";
import { Spinner } from "./Spinner.tsx";

/** Visual weight of a button. One primary per view. */
export type ButtonVariant = "primary" | "quiet" | "ghost";
/** Height of a button: 32, 40 or 48 px. Coarse pointers get at least 44 px. */
export type ButtonSize = "sm" | "md" | "lg";

/** Style options shared by {@link Button} and {@link ButtonLink}. */
export type ButtonStyle = {
  variant?: ButtonVariant | undefined;
  size?: ButtonSize | undefined;
  /** Stretch to the container's width. */
  block?: boolean | undefined;
};

const variants: Record<ButtonVariant, string> = {
  primary:
    "bg-accent text-accent-ink not-aria-disabled:hover:bg-accent-hover aria-disabled:bg-line aria-disabled:text-ink-faint",
  quiet:
    "border border-line bg-surface text-ink not-aria-disabled:hover:border-line-strong not-aria-disabled:hover:bg-sunken aria-disabled:text-ink-faint",
  ghost:
    "text-ink-muted not-aria-disabled:hover:bg-sunken not-aria-disabled:hover:text-ink aria-disabled:text-ink-faint",
};

const sizes: Record<ButtonSize, string> = {
  sm: "h-8 gap-1.5 rounded-sm px-3 text-sm pointer-coarse:min-h-11",
  md: "h-10 gap-2 rounded-md px-4 text-sm pointer-coarse:min-h-11",
  lg: "h-12 gap-2.5 rounded-md px-5 text-base",
};

/** Class names for a button look, for elements that cannot use the components. */
export function buttonClasses({ variant = "quiet", size = "md", block }: ButtonStyle = {}): string {
  return cn(
    "relative inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap font-medium",
    "transition-quiet not-aria-disabled:active:translate-y-px aria-disabled:cursor-not-allowed aria-busy:cursor-progress",
    variants[variant],
    sizes[size],
    block && "w-full",
  );
}

/** Props of {@link Button}. */
export type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "disabled"> &
  ButtonStyle & {
    ref?: Ref<HTMLButtonElement>;
    /** Shows a spinner, keeps the width, and ignores presses. The button stays focusable. */
    loading?: boolean;
    /** Disables the button. It stays focusable so that a tooltip can explain why. */
    disabled?: boolean;
    /** Icon placed before the label. */
    icon?: ReactNode;
    /** Icon placed after the label. */
    trailingIcon?: ReactNode;
  };

/** A button: primary, quiet or ghost, in three sizes, with a loading state. */
export function Button({
  variant,
  size,
  block,
  loading = false,
  disabled = false,
  icon,
  trailingIcon,
  className,
  children,
  type = "button",
  onClick,
  ...rest
}: ButtonProps) {
  const inert = loading || disabled;
  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (inert) {
      event.preventDefault();
      return;
    }
    onClick?.(event);
  };
  return (
    <button
      type={type}
      aria-disabled={disabled || undefined}
      aria-busy={loading || undefined}
      className={cn(buttonClasses({ variant, size, block }), className)}
      onClick={handleClick}
      {...rest}
    >
      <span className={cn("inline-flex items-center gap-[inherit]", loading && "invisible")}>
        {icon}
        {children}
        {trailingIcon}
      </span>
      {loading ? (
        <span className="absolute inset-0 grid place-items-center">
          <Spinner />
        </span>
      ) : null}
    </button>
  );
}

type ButtonAnchorProps = AnchorHTMLAttributes<HTMLAnchorElement> &
  ButtonStyle & {
    ref?: Ref<HTMLAnchorElement>;
    icon?: ReactNode;
    trailingIcon?: ReactNode;
  };

function ButtonAnchor({
  variant,
  size,
  block,
  icon,
  trailingIcon,
  className,
  children,
  ...rest
}: ButtonAnchorProps) {
  return (
    <a className={cn(buttonClasses({ variant, size, block }), className)} {...rest}>
      {icon}
      {children}
      {trailingIcon}
    </a>
  );
}

/** A router link that looks like a {@link Button}. Typed like `<Link>`. */
export const ButtonLink = createLink(ButtonAnchor);
