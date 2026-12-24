import { useId } from "react";
import { Button } from "../../ui/Button.tsx";
import { IconAlert } from "../../ui/icons.tsx";

/**
 * The repeat-commit warning of spec 8, shown before a commit that would
 * replace the solver's Committed commitment on this bounty with another one.
 * Nothing is sent until the solver confirms; cancelling sends nothing.
 */
export function RepeatCommitWarning({
  seq,
  onConfirm,
  onCancel,
}: {
  /** The sequence number the earlier commit holds. */
  seq: number;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const title = useId();
  return (
    <div
      role="alertdialog"
      aria-labelledby={title}
      data-repeat-commit-warning=""
      className="flex flex-col gap-3 rounded-md border border-warning/50 bg-warning-soft p-3"
    >
      <p id={title} className="flex items-start gap-2 font-medium text-ink text-sm">
        <IconAlert size={16} className="mt-0.5 shrink-0 text-warning" />
        Commit a different solution?
      </p>
      <p className="text-ink-muted text-sm">
        You committed another solution, as number {seq}. Committing again replaces the earlier
        commitment and takes the next sequence number, behind every commit made since. The new
        commit can rank below solvers the earlier one would have beaten, it can lose immediate
        payment (a number below the winner count is paid at reveal, and the new number may be the
        winner count or above), and a solution stored for the earlier commit, in this browser or
        another, no longer reveals.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" size="sm" onClick={onConfirm} data-confirm-repeat-commit="">
          Commit again
        </Button>
        <Button variant="quiet" size="sm" onClick={onCancel} data-cancel-repeat-commit="">
          Keep the earlier commit
        </Button>
      </div>
    </div>
  );
}
