import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../lib/cn.ts";

/** Background of a {@link Surface}. */
export type SurfaceTone = "surface" | "sunken" | "canvas";
/** Inner spacing of a {@link Surface}. */
export type SurfacePadding = "none" | "sm" | "md" | "lg";

/** Props of {@link Surface}. */
export type SurfaceProps = HTMLAttributes<HTMLElement> & {
  as?: "div" | "section" | "article" | "aside" | "li" | "header" | "footer";
  tone?: SurfaceTone;
  padding?: SurfacePadding;
  /** Raises the border on hover, for a surface that is itself a link or a button target. */
  interactive?: boolean;
  children?: ReactNode;
};

const tones: Record<SurfaceTone, string> = {
  surface: "bg-surface",
  sunken: "bg-sunken",
  canvas: "bg-canvas",
};

const paddings: Record<SurfacePadding, string> = {
  none: "",
  sm: "p-4",
  md: "p-5 sm:p-6",
  lg: "p-6 sm:p-8",
};

/** A flat card: a hairline border on a quiet background. No shadow. */
export function Surface({
  as: Tag = "div",
  tone = "surface",
  padding = "md",
  interactive = false,
  className,
  children,
  ...rest
}: SurfaceProps) {
  return (
    <Tag
      className={cn(
        "rounded-lg border border-line",
        tones[tone],
        paddings[padding],
        interactive && "transition-quiet hover:border-line-strong",
        className,
      )}
      {...rest}
    >
      {children}
    </Tag>
  );
}
