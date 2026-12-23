/*
 * Placeholder. The activity feature replaces this file with the narrator and
 * the transaction view; keep the default export and its props.
 */

/** Props the dock passes to the panel. */
export type ActivityPanelProps = {
  /** "full" in the open dock; "peek" for the one-line summary. */
  view: "full" | "peek";
};

/** The dock's content: the narrator and the transaction pipeline. Loaded lazily. */
export default function ActivityPanel({ view }: ActivityPanelProps) {
  if (view === "peek") {
    return <p className="truncate text-ink-muted text-sm">No chain activity yet.</p>;
  }
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="text-ink">No chain activity yet.</p>
      <p className="text-ink-muted">
        When you create a bounty or send a solution, each transaction appears here with its stage,
        its slot and the checks the program makes, described step by step.
      </p>
    </div>
  );
}
