import {
  cloneElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
} from "react";
import { cn } from "../lib/cn.ts";

/** Props of {@link Tooltip}. */
export type TooltipProps = {
  /** The text shown. Keep it to one or two short lines. */
  content: ReactNode;
  /** The trigger: one element. It gets `aria-describedby` unless `id` is given. */
  children: ReactElement<{ "aria-describedby"?: string | undefined }>;
  /**
   * Id for the bubble. When given, the caller points its own control's
   * `aria-describedby` at it, and the trigger is left unchanged.
   */
  id?: string | undefined;
  side?: "top" | "bottom";
  /** Delay before showing on hover, in ms. Focus and touch show at once. */
  delay?: number;
  /** Renders the trigger alone. */
  disabled?: boolean;
  /** Classes for the bubble. */
  className?: string;
  /** Classes for the wrapper around the trigger, for example to fill a grid cell. */
  anchorClassName?: string;
};

const GAP_PX = 8;
const TOUCH_HIDE_MS = 2600;

function supportsAnchors(): boolean {
  return typeof CSS !== "undefined" && CSS.supports("anchor-name: --a");
}

/**
 * A short description shown on hover, focus or touch. It sits in the top layer
 * (Popover API), placed with CSS anchor positioning where the browser has it and
 * measured once otherwise. The trigger is described by it for screen readers.
 * Position styles are set through the CSSOM after hydration, never as a
 * server-rendered style attribute, which the content security policy blocks.
 */
export function Tooltip({
  content,
  children,
  id: givenId,
  side = "top",
  delay = 350,
  disabled = false,
  className,
  anchorClassName,
}: TooltipProps) {
  const ownId = useId();
  const id = givenId ?? ownId;
  const anchorRef = useRef<HTMLSpanElement>(null);
  const tipRef = useRef<HTMLSpanElement>(null);
  const timer = useRef<number | undefined>(undefined);

  const place = useCallback(() => {
    const anchor = anchorRef.current;
    const tip = tipRef.current;
    if (!anchor || !tip) return;
    if (supportsAnchors()) {
      const name = `--tip-${id.replace(/[^a-zA-Z0-9_-]/g, "")}`;
      anchor.style.setProperty("anchor-name", name);
      tip.style.setProperty("position-anchor", name);
      return;
    }
    const a = anchor.getBoundingClientRect();
    const t = tip.getBoundingClientRect();
    const left = Math.min(
      Math.max(GAP_PX, a.left + a.width / 2 - t.width / 2),
      window.innerWidth - t.width - GAP_PX,
    );
    const above = a.top - t.height - GAP_PX;
    const top = side === "top" && above > GAP_PX ? above : a.bottom + GAP_PX;
    tip.style.setProperty("left", `${left}px`);
    tip.style.setProperty("top", `${top}px`);
  }, [id, side]);

  const show = useCallback(() => {
    const tip = tipRef.current;
    if (!tip || tip.matches(":popover-open")) return;
    tip.showPopover();
    place();
  }, [place]);

  const hide = useCallback(() => {
    window.clearTimeout(timer.current);
    const tip = tipRef.current;
    if (tip?.matches(":popover-open")) tip.hidePopover();
  }, []);

  useEffect(() => hide, [hide]);

  if (disabled) return children;

  const trigger =
    givenId === undefined && isValidElement(children)
      ? cloneElement(children, {
          "aria-describedby": cn(children.props["aria-describedby"], id) || undefined,
        })
      : children;

  return (
    // The wrapper only observes pointer and focus events from the trigger inside it;
    // the trigger is the interactive element.
    // biome-ignore lint/a11y/noStaticElementInteractions: event observer around the real control
    <span
      ref={anchorRef}
      className={cn("relative inline-flex", anchorClassName)}
      onPointerEnter={(event) => {
        if (event.pointerType === "touch") return;
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(show, delay);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType !== "touch") hide();
      }}
      onPointerDown={(event) => {
        if (event.pointerType !== "touch") return;
        show();
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(hide, TOUCH_HIDE_MS);
      }}
      onFocus={(event) => {
        if (event.target.matches(":focus-visible")) show();
      }}
      onBlur={hide}
      onKeyDown={(event) => {
        if (event.key === "Escape") hide();
      }}
    >
      {trigger}
      <span
        ref={tipRef}
        id={id}
        role="tooltip"
        popover="manual"
        className={cn(
          "pointer-events-none fixed inset-auto m-0 max-w-64 whitespace-normal rounded-sm border border-line bg-raised px-2.5 py-1.5 font-normal text-ink text-xs leading-snug shadow-overlay",
          "opacity-0 transition-[opacity,display,overlay] transition-discrete duration-(--dur-base) ease-out open:opacity-100 starting:open:opacity-0",
          side === "top"
            ? "[position-area:top] [position-try-fallbacks:flip-block] supports-[anchor-name:--a]:mb-2"
            : "[position-area:bottom] [position-try-fallbacks:flip-block] supports-[anchor-name:--a]:mt-2",
          className,
        )}
      >
        {content}
      </span>
    </span>
  );
}
