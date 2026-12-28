import { Button } from "../../ui/Button.tsx";
import { IconAlert } from "../../ui/icons.tsx";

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
