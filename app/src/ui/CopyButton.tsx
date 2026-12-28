import { useEffect, useRef, useState } from "react";
import { cn } from "../lib/cn.ts";
import { type ButtonSize, type ButtonVariant, buttonClasses } from "./Button.tsx";
import { IconCheck, IconCopy } from "./icons.tsx";

/** Props of {@link CopyButton}. */
export type CopyButtonProps = {
  /** The text put on the clipboard. */
  value: string;
  /** The button's words, such as "Copy address". */
  label: string;
  /** Said and shown for a moment after copying. */
  copiedLabel?: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
};

/**
 * A button with words that copies a value, for places where copying is the
 * point, such as an address to paste elsewhere. It says "Copied" for a moment,
 * and tells screen readers once. When the clipboard is refused it says so,
 * and the value stays on screen to select.
 */
export function CopyButton({
  value,
  label,
  copiedLabel = "Copied",
  variant = "quiet",
  size = "sm",
  className,
}: CopyButtonProps) {
  const [state, setState] = useState<"idle" | "copied" | "refused">("idle");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const onCopy = async () => {
    let next: "copied" | "refused" = "copied";
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      next = "refused";
    }
    setState(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("idle"), 1800);
  };

  return (
    <>
      <button
        type="button"
        data-copy={value}
        data-state={state}
        className={cn(buttonClasses({ variant, size }), className)}
        onClick={() => void onCopy()}
      >
        <span className="relative grid size-4 place-items-center" aria-hidden="true">
          <IconCopy
            size={15}
            className={cn(
              "col-start-1 row-start-1 transition-[opacity,scale] duration-(--dur-base) ease-out motion-fade",
              state === "copied" ? "scale-75 opacity-0" : "opacity-100",
            )}
          />
          <IconCheck
            size={15}
            className={cn(
              "col-start-1 row-start-1 text-success transition-[opacity,scale] duration-(--dur-base) ease-out motion-fade",
              state === "copied" ? "opacity-100" : "scale-75 opacity-0",
            )}
          />
        </span>
        {/* The three words share one cell, so the button keeps its width when they change. */}
        <span className="grid text-left">
          <span className={cn("col-start-1 row-start-1", state !== "idle" && "invisible")}>
            {label}
          </span>
          <span className={cn("col-start-1 row-start-1", state !== "copied" && "invisible")}>
            {copiedLabel}
          </span>
          <span className={cn("col-start-1 row-start-1", state !== "refused" && "invisible")}>
            Select to copy
          </span>
        </span>
      </button>
      <span className="sr-only" aria-live="polite">
        {state === "copied"
          ? copiedLabel
          : state === "refused"
            ? "The browser refused the clipboard. Select the text to copy it."
            : ""}
      </span>
    </>
  );
}
