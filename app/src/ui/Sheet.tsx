import { type ReactNode, useEffect, useId, useRef } from "react";
import { cn } from "../lib/cn.ts";
import { IconButton } from "./IconButton.tsx";
import { IconClose } from "./icons.tsx";

/** Where a {@link Sheet} slides in from. "auto": bottom on phones, right from 768 px. */
export type SheetSide = "auto" | "bottom" | "right";

/** Props of {@link Sheet}. */
export type SheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  side?: SheetSide;
  /** Content pinned under the body, such as actions. */
  footer?: ReactNode;
  className?: string;
  children: ReactNode;
};

const sides: Record<SheetSide, string> = {
  bottom: cn(
    "inset-x-0 top-auto bottom-0 max-h-[88dvh] w-full rounded-t-xl border-t",
    "translate-y-full open:translate-y-0 starting:open:translate-y-full",
  ),
  right: cn(
    "inset-y-0 right-0 left-auto h-dvh max-h-dvh w-[min(26rem,100vw)] border-l",
    "translate-x-full open:translate-x-0 starting:open:translate-x-full",
  ),
  auto: cn(
    "inset-x-0 top-auto bottom-0 max-h-[88dvh] w-full rounded-t-xl border-t",
    "translate-y-full open:translate-y-0 starting:open:translate-y-full",
    "md:inset-y-0 md:right-0 md:left-auto md:h-dvh md:max-h-dvh md:w-[min(26rem,100vw)] md:rounded-none md:border-t-0 md:border-l",
    "md:translate-x-full md:translate-y-0 md:open:translate-x-0 md:starting:open:translate-x-full md:starting:open:translate-y-0",
  ),
};

/**
 * A modal panel on a native `<dialog>`: a bottom sheet on phones, a side panel
 * on wider screens. Focus is trapped and restored by the browser; Escape and a
 * press on the scrim close it.
 */
export function Sheet({
  open,
  onOpenChange,
  title,
  description,
  side = "auto",
  footer,
  className,
  children,
}: SheetProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    // Keyboard users close with Escape (the cancel event); the click handler only catches the scrim.
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape is handled through onCancel
    <dialog
      ref={ref}
      data-modal=""
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onCancel={(event) => {
        event.preventDefault();
        onOpenChange(false);
      }}
      onClose={() => {
        if (open) onOpenChange(false);
      }}
      onClick={(event) => {
        // A click whose target is the dialog itself landed on the scrim, outside the panel.
        if (event.target === event.currentTarget) onOpenChange(false);
      }}
      className={cn(
        "fixed m-0 max-w-none flex-col overflow-hidden open:flex border-line bg-surface p-0 text-ink shadow-overlay",
        "not-open:hidden",
        "transition-[translate,display,overlay] transition-discrete duration-(--dur-gentle) ease-out",
        "backdrop:bg-scrim backdrop:opacity-0 backdrop:transition-[opacity,display,overlay] backdrop:transition-discrete backdrop:duration-(--dur-gentle)",
        "open:backdrop:opacity-100 starting:open:backdrop:opacity-0",
        sides[side],
        className,
      )}
    >
      <div className="flex items-start justify-between gap-4 border-line border-b px-5 pt-4 pb-3">
        <div className="flex min-w-0 flex-col gap-0.5 pt-1.5">
          <h2 id={titleId} className="font-medium text-base">
            {title}
          </h2>
          {description ? (
            <p id={descriptionId} className="text-ink-muted text-sm">
              {description}
            </p>
          ) : null}
        </div>
        <IconButton
          label="Close"
          tooltip={false}
          icon={<IconClose size={18} />}
          onClick={() => onOpenChange(false)}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-5">{children}</div>
      {footer ? (
        <div className="safe-bottom border-line border-t px-5 py-4">{footer}</div>
      ) : (
        <div className="safe-bottom" />
      )}
    </dialog>
  );
}
