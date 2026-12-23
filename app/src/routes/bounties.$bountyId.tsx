import { createFileRoute, Link } from "@tanstack/react-router";
import { BountyScreen } from "../features/bounty/BountyScreen.tsx";
import { ErrorNotice } from "../features/bounty/ErrorNotice.tsx";
import { useBounty } from "../features/bounty/hooks.ts";
import { Page } from "../layout/Page.tsx";
import { pageHead } from "../lib/head.ts";
import { ButtonLink } from "../ui/Button.tsx";
import { IconChevronLeft } from "../ui/icons.tsx";
import { BountyPageSkeleton } from "./-components/BountyPageSkeleton.tsx";

export const Route = createFileRoute("/bounties/$bountyId")({
  head: ({ params }) =>
    pageHead({ title: "Bounty", path: `/bounties/${encodeURIComponent(params.bountyId)}` }),
  component: BountyPage,
});

/**
 * One bounty. Everything about it is chain data, so the server renders the
 * layout with placeholders of the final size, and the browser fills it in.
 */
function BountyPage() {
  const { bountyId } = Route.useParams();
  const bounty = useBounty(bountyId);
  return (
    <Page>
      <Link
        to="/bounties"
        className="-ml-1 mb-5 inline-flex items-center gap-1 rounded-xs text-ink-muted text-sm transition-quiet hover:text-ink"
      >
        <IconChevronLeft size={16} />
        Open bounties
      </Link>
      {bounty.error ? (
        <ErrorNotice error={bounty.error} />
      ) : bounty.data === undefined ? (
        <BountyPageSkeleton bountyId={bountyId} />
      ) : bounty.data === null ? (
        <div
          data-empty="bounty"
          className="flex min-h-64 max-w-md flex-col items-start justify-center gap-4"
        >
          <p className="text-ink text-lg">There is no bounty at this address.</p>
          <p className="text-ink-muted text-sm">
            The simulation keeps its world in this browser. If it was reset, or the link came from
            another browser, the bounty is not here.
          </p>
          <ButtonLink to="/bounties" variant="quiet">
            See open bounties
          </ButtonLink>
        </div>
      ) : (
        <BountyScreen view={bounty.data} />
      )}
    </Page>
  );
}
