import { useEffect, useId, useRef } from "react";
import { Button } from "../../ui/Button.tsx";
import { IconAlert } from "../../ui/icons.tsx";
import { COMMIT_CONTROL } from "./RepeatCommitWarning.tsx";

/**
 * Shown before the wallet is asked to sign a create, when the browser refuses
 * storage and the create's record is kept in the page's memory only (spec 8
 * "One deposit per create"): closing or reloading the page, or using another
 * tab, loses the protection against a second deposit. With `onConfirm` and
 * `onCancel` it asks, and nothing is signed until the person answers.
 */
export function MemoryOnlyWarning({
  memoryOnly,
  onConfirm,
  onCancel,
}: {
  memoryOnly: boolean;
  onConfirm?: () => void;
  onCancel?: () => void;
}) {
  if (!memoryOnly) return null;
  return (
    <div
      role="alert"
      className="flex flex-col gap-3 rounded-md border border-warning/50 bg-warning-soft p-3"
      data-warning="create-memory-only"
    >
      <p className="flex items-start gap-2.5 text-ink text-sm">
        <IconAlert size={16} className="mt-0.5 shrink-0 text-warning" />
        <span className="min-w-0">
          This browser refuses storage, so the app can only remember this create while this page
          stays open. If you close or reload the page, or press Create from another tab, nothing
          stops a second deposit for the same bounty if this one turns out to have landed.
        </span>
      </p>
      {onConfirm && onCancel ? (
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" size="sm" onClick={onConfirm} data-confirm-memory-only="">
            Create anyway
          </Button>
          <Button variant="quiet" size="sm" onClick={onCancel} data-cancel-memory-only="">
            Cancel
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Shown before the wallet is asked to sign a commit, when the browser refuses
 * storage and the solution would be kept in this page's memory only (spec 8
 * "Warnings"). Nothing is signed until the person answers.
 *
 * Like the repeat-commit warning, it is an alert dialog in the page's flow: it
 * takes focus on its safer choice, Cancel; Escape is the same as Cancel; and
 * when it closes either way, focus goes back to the control that opened it, or
 * to a commit control when that one is gone (as when it follows the
 * repeat-commit warning). It scrolls into view clear of the bottom bar.
 */
export function CommitMemoryOnlyWarning({
  onConfirm,
  onCancel,
}: {
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const title = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cancel.current?.focus({ preventScroll: true });
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    box.current?.scrollIntoView?.({ behavior: reduce ? "auto" : "smooth", block: "nearest" });
    return () => {
      const target =
        opener?.isConnected && opener !== document.body
          ? opener
          : document.querySelector<HTMLElement>(`[${COMMIT_CONTROL}]`);
      // After this render, so that the commit control exists again; not when another warning
      // took the focus meanwhile.
      window.setTimeout(() => {
        const active = document.activeElement;
        const free = active === null || active === document.body;
        if (free && target?.isConnected) target.focus();
      }, 0);
    };
  }, []);

  return (
    <div
      ref={box}
      role="alertdialog"
      aria-labelledby={title}
      className="flex scroll-mb-28 flex-col gap-3 rounded-md border border-warning/50 bg-warning-soft p-3"
      data-warning="commit-memory-only"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }}
    >
      <p id={title} className="flex items-start gap-2.5 text-ink text-sm">
        <IconAlert size={16} className="mt-0.5 shrink-0 text-warning" />
        <span className="min-w-0">
          This browser will not let the app save your solution. It can only keep it in this page's
          memory. If you close or reload the page, it is lost. To reveal, you would have to enter
          the same solution again, so write it down first. Commit anyway?
        </span>
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" size="sm" onClick={onConfirm} data-confirm-memory-only="">
          Commit anyway
        </Button>
        <Button
          ref={cancel}
          variant="quiet"
          size="sm"
          onClick={onCancel}
          data-cancel-memory-only=""
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}
