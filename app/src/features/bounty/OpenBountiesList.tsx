import { BountyCardSkeleton } from "../../routes/-components/BountyCardSkeleton.tsx";
import type { BoxSide } from "../../sudoku/board.ts";
import { ButtonLink } from "../../ui/Button.tsx";
import { EmptyState } from "../../ui/EmptyState.tsx";
import { Loading } from "../../ui/Skeleton.tsx";
import { NotActingState } from "../devnet/NotActingState.tsx";
import { useNetwork } from "../wallet/gateway.ts";
import { BountyCard } from "./BountyCard.tsx";
import { ErrorState } from "./ErrorState.tsx";
import { useBounties } from "./hooks.ts";

const PLACEHOLDERS = ["a", "b", "c", "d", "e", "f"];
const GRID = "grid gap-4 @2xl/main:grid-cols-2 @5xl/main:grid-cols-3";

/**
 * The bounties taking commits, as cards. The server renders the skeletons; the
 * browser reads the chain and replaces them at the same size. In the devnet
 * preview nothing is listed, and the list says why (spec 8).
 */
export function OpenBountiesList({ boxSide }: { boxSide: BoxSide | undefined }) {
  const query = useBounties(boxSide);
  const network = useNetwork();
  if (network === "devnet") return <NotActingState name="bounties" />;
  if (query.error) {
    return (
      <ErrorState
        name="bounties"
        title="The open bounties could not be read"
        error={query.error}
        onRetry={query.retry}
      />
    );
  }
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
    const filtered = boxSide !== undefined;
    return (
      <EmptyState
        name="bounties"
        figure="box"
        title={
          filtered
            ? "No bounty of this size is taking commits"
            : "No bounty is taking commits right now"
        }
        actions={
          <>
            <ButtonLink to="/create" variant="primary" size="md">
              Create a bounty
            </ButtonLink>
            {filtered ? (
              <ButtonLink to="/bounties" search={{}} variant="quiet" size="md">
                Show every size
              </ButtonLink>
            ) : null}
          </>
        }
      >
        <p>
          {filtered
            ? "Other sizes may have open bounties. New ones appear here as soon as a creator posts them."
            : "New ones appear here as soon as a creator posts them. Post one yourself: set a puzzle, a prize and a window."}
        </p>
      </EmptyState>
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
