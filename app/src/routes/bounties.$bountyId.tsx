import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { BountyScreen } from "../features/bounty/BountyScreen.tsx";
import { ErrorState } from "../features/bounty/ErrorState.tsx";
import { useBounty } from "../features/bounty/hooks.ts";
import { StaleNotice } from "../features/bounty/StaleNotice.tsx";
import { EndpointState } from "../features/devnet/EndpointState.tsx";
import { useEndpointProblem } from "../features/devnet/endpoint.ts";
import { ExplorerLink } from "../features/devnet/explorer.tsx";
import { useNetwork } from "../features/wallet/gateway.ts";
import { Page } from "../layout/Page.tsx";
import { pageHead } from "../lib/head.ts";
import { Address } from "../ui/Address.tsx";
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
 * up to date (spec 8 "Refreshing"). On devnet a bounty this page has shown, and
 * that a later read does not find, was closed (spec 8 "A bounty that is gone").
 * Later reads are at or after the slot at which it was shown only within one
 * gateway: without data, as after a change of network, that is forgotten.
 */
function BountyPage() {
  const { bountyId } = Route.useParams();
  const bounty = useBounty(bountyId);
  const network = useNetwork();
  const endpointProblem = useEndpointProblem();
  const [shownOnDevnet, setShownOnDevnet] = useState<string | null>(null);
  const shown =
    network !== "devnet" || bounty.data === undefined || bounty.data?.status.simulated
      ? null
      : bounty.data === null
        ? shownOnDevnet
        : bountyId;
  if (shown !== shownOnDevnet) setShownOnDevnet(shown);
  const closed = bounty.data === null && shown === bountyId;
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
              closed
                ? "This bounty is closed"
                : network === "devnet"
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
              {closed
                ? "It is no longer on the chain. Its rent, and any prize nobody won, went back to its creator."
                : network === "devnet"
                  ? "It may have been closed. If it was created a moment ago, it can take some seconds to appear: this page keeps reading, and shows the bounty as soon as it is there."
                  : "The simulation keeps its world in this browser. If it was reset, or the link came from another browser, the bounty is not here."}
            </p>
            {/* Its past transactions stay on the chain, and the explorer lists them by this address. */}
            {network === "devnet" ? (
              <p className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1">
                <Address value={bountyId} kind="Bounty" chars={6} />
                <ExplorerLink kind="address" value={bountyId} />
              </p>
            ) : null}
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
