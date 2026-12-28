import { createFileRoute, Link } from "@tanstack/react-router";
import { BountyScreen } from "../features/bounty/BountyScreen.tsx";
import { ErrorState } from "../features/bounty/ErrorState.tsx";
import { useBounty } from "../features/bounty/hooks.ts";
import { StaleNotice } from "../features/bounty/StaleNotice.tsx";
import { EndpointState } from "../features/devnet/EndpointState.tsx";
import { useEndpointProblem } from "../features/devnet/endpoint.ts";
import { useNetwork } from "../features/wallet/gateway.ts";
import { Page } from "../layout/Page.tsx";
import { pageHead } from "../lib/head.ts";
import { ButtonLink } from "../ui/Button.tsx";
import { EmptyState } from "../ui/EmptyState.tsx";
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
 * On devnet, while the endpoint is not confirmed as devnet's, it reads nothing
 * and says why. A failed refresh keeps the bounty on screen and says it is not
 * up to date (spec 8 "Refreshing").
 */
function BountyPage() {
  const { bountyId } = Route.useParams();
  const bounty = useBounty(bountyId);
  const network = useNetwork();
  const endpointProblem = useEndpointProblem();
  return (
    <Page>
      <Link
        to="/bounties"
        className="-ml-1 mb-5 inline-flex items-center gap-1 rounded-xs text-ink-muted text-sm transition-quiet hover:text-ink"
      >
        <IconChevronLeft size={16} />
        Open bounties
      </Link>
      {endpointProblem !== null ? (
        <EndpointState name="bounty" />
      ) : bounty.error && bounty.data === undefined ? (
        <ErrorState
          name="bounty"
          title="This bounty could not be read"
          error={bounty.error}
          onRetry={bounty.retry}
        />
      ) : bounty.data === undefined ? (
        <BountyPageSkeleton bountyId={bountyId} />
      ) : bounty.data === null ? (
        <>
          <StaleNotice error={bounty.error} onRetry={bounty.retry} />
          <EmptyState
            name="bounty"
            figure="box"
            title={
              network === "devnet"
                ? "The latest read did not show a bounty here"
                : "There is no bounty at this address"
            }
            actions={
              <ButtonLink to="/bounties" variant="quiet">
                See open bounties
              </ButtonLink>
            }
          >
            <p>
              {network === "devnet"
                ? "A bounty created a moment ago can take some seconds to appear. This page keeps reading, and shows the bounty as soon as it is there."
                : "The simulation keeps its world in this browser. If it was reset, or the link came from another browser, the bounty is not here."}
            </p>
          </EmptyState>
        </>
      ) : (
        <>
          <StaleNotice error={bounty.error} onRetry={bounty.retry} />
          <BountyScreen view={bounty.data} />
        </>
      )}
    </Page>
  );
}
