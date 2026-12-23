import { BountyCardSkeleton } from "../../routes/-components/BountyCardSkeleton.tsx";
import type { BoxSide } from "../../sudoku/board.ts";
import { ButtonLink } from "../../ui/Button.tsx";
import { Loading } from "../../ui/Skeleton.tsx";
import { BountyCard } from "./BountyCard.tsx";
import { ErrorNotice } from "./ErrorNotice.tsx";
import { useBounties } from "./hooks.ts";

const PLACEHOLDERS = ["a", "b", "c", "d", "e", "f"];
const GRID = "grid gap-4 @2xl/main:grid-cols-2 @5xl/main:grid-cols-3";

/**
 * The bounties taking commits, as cards. The server renders the skeletons; the
 * browser reads the chain and replaces them at the same size.
 */
export function OpenBountiesList({ boxSide }: { boxSide: BoxSide | undefined }) {
  const query = useBounties(boxSide);
  if (query.error) return <ErrorNotice error={query.error} />;
  if (query.data === undefined) {
    return (
      <Loading label="Reading open bounties">
        <ul className={GRID}>
          {PLACEHOLDERS.map((key) => (
            <BountyCardSkeleton key={key} />
          ))}
        </ul>
      </Loading>
    );
  }
  if (query.data.length === 0) {
    return (
      <div
        data-empty="bounties"
        className="flex min-h-64 max-w-md flex-col items-start justify-center gap-4"
      >
        <p className="text-ink text-lg">
          {boxSide === undefined
            ? "No bounty is taking commits right now."
            : "No bounty of this size is taking commits right now."}
        </p>
        <p className="text-ink-muted text-sm">
          New ones appear here as creators post them. You can post one yourself, or clear the size
          filter to look at the others.
        </p>
        <ButtonLink to="/create" variant="quiet" size="md">
          Create a bounty
        </ButtonLink>
      </div>
    );
  }
  return (
    <ul className={GRID} data-count={query.data.length}>
      {query.data.map((view) => (
        <BountyCard key={view.account.address} view={view} />
      ))}
    </ul>
  );
}
