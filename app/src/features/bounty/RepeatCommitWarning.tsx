import { useEffect, useId, useRef } from "react";
import { Button } from "../../ui/Button.tsx";
import { IconAlert } from "../../ui/icons.tsx";

/** The attribute of the controls that commit, to which focus returns when the warning closes. */
export const COMMIT_CONTROL = "data-commit-control";

/**
 * The repeat-commit warning of spec 8, shown before a commit that would
 * replace the solver's Committed commitment on this bounty with another one.
 * Nothing is sent until the solver confirms; cancelling sends nothing.
 *
 * It is an alert dialog in the page's flow: it takes focus on its safer
 * choice, keeping the earlier commit; Escape is the same as that choice; and
 * when it closes either way, focus goes back to the control that opened it.
 */
export function RepeatCommitWarning({
  seq,
  found = false,
  onConfirm,
  onCancel,
}: {
  /** The sequence number the earlier commit holds, or null when it is not known. */
  seq: number | null;
  /** True when another commitment was found on-chain than the app expected: nothing was sent for that reason. */
  found?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const title = useId();
  const consequences = useId();
  const keep = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    keep.current?.focus({ preventScroll: true });
    // Its buttons sit low in the panel: bring the whole warning into view, clear of the activity
    // toast in the bottom corner (scroll-mb-28).
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    box.current?.scrollIntoView?.({ behavior: reduce ? "auto" : "smooth", block: "nearest" });
    return () => {
      // Back to the control that opened the warning, or to a commit control when that one is gone.
      const target =
        opener?.isConnected && opener !== document.body
          ? opener
          : document.querySelector<HTMLElement>(`[${COMMIT_CONTROL}]`);
      // After this render, so that the commit control exists again; not when the warning came
      // straight back (a remount), or when another dialog took the focus meanwhile, as the
      // memory-only question does.
      window.setTimeout(() => {
        const active = document.activeElement;
        const free = active === null || active === document.body;
        if (keep.current === null && free && target?.isConnected) target.focus();
      }, 0);
    };
  }, []);

  return (
    <div
      ref={box}
      role="alertdialog"
      aria-labelledby={title}
      aria-describedby={consequences}
      data-repeat-commit-warning=""
      className="flex scroll-mb-28 flex-col gap-3 rounded-md border border-warning/50 bg-warning-soft p-3"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }}
    >
      <p id={title} className="flex items-start gap-2 font-medium text-ink text-sm">
        <IconAlert size={16} className="mt-0.5 shrink-0 text-warning" />
        Commit a different solution?
      </p>
      {found ? (
        <p className="text-ink text-sm" data-commitment-found="">
          Another commitment from you was found on-chain, different from the one the app expected,
          so nothing was sent.
        </p>
      ) : null}
      <p id={consequences} className="text-ink-muted text-sm">
        You committed another solution{seq === null ? "" : `, as number ${seq}`}. Committing again
        replaces the earlier commitment and takes the next sequence number, behind every commit made
        since. The new commit can rank below solvers the earlier one would have beaten, it can lose
        immediate payment (a number below the winner count is paid at reveal, and the new number may
        be the winner count or above), and a solution stored for the earlier commit, in this browser
        or another, no longer reveals.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" size="sm" onClick={onConfirm} data-confirm-repeat-commit="">
          Commit again
        </Button>
        <Button
          ref={keep}
          variant="quiet"
          size="sm"
          onClick={onCancel}
          data-cancel-repeat-commit=""
        >
          Keep the earlier commit
        </Button>
      </div>
    </div>
  );
}
