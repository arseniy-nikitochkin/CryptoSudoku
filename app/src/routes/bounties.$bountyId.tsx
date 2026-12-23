import { createFileRoute, Link } from "@tanstack/react-router";
import { Page, Section, Split } from "../layout/Page.tsx";
import { cn } from "../lib/cn.ts";
import { pageHead } from "../lib/head.ts";
import { Address } from "../ui/Address.tsx";
import { BOARD_FIT, BoardSkeleton } from "../ui/BoardSkeleton.tsx";
import { Button } from "../ui/Button.tsx";
import { IconArrowRight, IconChevronLeft, IconShuffle } from "../ui/icons.tsx";
import { Kbd } from "../ui/Kbd.tsx";
import { Loading, Skeleton, SkeletonText } from "../ui/Skeleton.tsx";
import { Stat, StatGrid } from "../ui/Stat.tsx";
import { Surface } from "../ui/Surface.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";

export const Route = createFileRoute("/bounties/$bountyId")({
  head: ({ params }) =>
    pageHead({ title: "Bounty", path: `/bounties/${encodeURIComponent(params.bountyId)}` }),
  component: BountyPage,
});

const NOT_YET = "Arrives with the board and the chain simulation.";

/**
 * One bounty: the board to fill in as the focal element, its status and the
 * next action in the quiet column. Everything about the bounty is chain data,
 * so the server renders the layout with placeholders of the final size.
 */
function BountyPage() {
  const { bountyId } = Route.useParams();
  return (
    <Page>
      <Link
        to="/bounties"
        className="-ml-1 mb-5 inline-flex items-center gap-1 rounded-xs text-ink-muted text-sm transition-quiet hover:text-ink"
      >
        <IconChevronLeft size={16} />
        Open bounties
      </Link>
      <Split
        main={
          <div className="flex flex-col gap-6">
            <header className={cn("flex flex-wrap items-end justify-between gap-4", BOARD_FIT)}>
              <h1 className="flex items-baseline gap-3 font-normal text-2xl text-ink tracking-tight">
                <span className="text-ink-muted">Bounty</span>
                <Address value={bountyId} kind="Bounty" chars={6} copy={false} size="inherit" />
              </h1>
              <Skeleton className="mb-1 h-6 w-24 rounded-full" />
            </header>
            <BoardSkeleton side={9} label="Loading the puzzle" className={BOARD_FIT} />
            <div className={cn("flex flex-wrap items-center justify-between gap-4", BOARD_FIT)}>
              <p className="flex flex-wrap items-center gap-x-4 gap-y-2 text-ink-muted text-xs">
                <span className="inline-flex items-center gap-1.5">
                  <Kbd>1</Kbd>–<Kbd>9</Kbd> enter
                </span>
                <span className="inline-flex items-center gap-1">
                  <Kbd>
                    <IconArrowRight size={11} className="rotate-180" />
                    <span className="sr-only">Left</span>
                  </Kbd>
                  <Kbd>
                    <IconArrowRight size={11} className="-rotate-90" />
                    <span className="sr-only">Up</span>
                  </Kbd>
                  <Kbd>
                    <IconArrowRight size={11} className="rotate-90" />
                    <span className="sr-only">Down</span>
                  </Kbd>
                  <Kbd>
                    <IconArrowRight size={11} />
                    <span className="sr-only">Right</span>
                  </Kbd>
                  <span className="ml-0.5">move</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Kbd>Del</Kbd> clear
                </span>
              </p>
              <Tooltip content={NOT_YET}>
                <Button variant="ghost" size="sm" disabled icon={<IconShuffle size={16} />}>
                  Fill a solution
                </Button>
              </Tooltip>
            </div>
          </div>
        }
        aside={
          <>
            <Surface padding="lg" className="flex flex-col gap-7">
              <Loading label="Reading the bounty" className="flex flex-col gap-7">
                <div className="flex flex-col gap-2">
                  <p className="eyebrow">Prize per winner</p>
                  <Skeleton className="h-9 w-40" />
                </div>
                <StatGrid>
                  <Stat label="Board" value={<Skeleton className="mt-1 h-5 w-14" />} />
                  <Stat label="Winners" value={<Skeleton className="mt-1 h-5 w-10" />} />
                  <Stat label="Commits" value={<Skeleton className="mt-1 h-5 w-10" />} />
                  <Stat label="Commits close" value={<Skeleton className="mt-1 h-5 w-20" />} />
                </StatGrid>
              </Loading>
              <div className="flex flex-col gap-3 border-line border-t pt-6">
                <Tooltip content={NOT_YET} anchorClassName="w-full">
                  <Button variant="primary" block disabled>
                    Commit solution
                  </Button>
                </Tooltip>
                <p className="text-ink-faint text-xs">
                  The board is checked in this browser before anything is sent.
                </p>
              </div>
            </Surface>
            <Section title="Your submission">
              <SkeletonText lines={2} className="text-sm" />
            </Section>
          </>
        }
      />
    </Page>
  );
}
