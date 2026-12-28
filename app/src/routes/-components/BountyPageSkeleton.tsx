import { Section, Split } from "../../layout/Page.tsx";
import { cn } from "../../lib/cn.ts";
import { Address } from "../../ui/Address.tsx";
import { BOARD_FIT, BoardSkeleton } from "../../ui/BoardSkeleton.tsx";
import { Loading, Skeleton, SkeletonText } from "../../ui/Skeleton.tsx";
import { Stat, StatGrid } from "../../ui/Stat.tsx";
import { Surface } from "../../ui/Surface.tsx";

/**
 * A bounty page before its data arrives, at the final size: the board's frame,
 * the figures and the action. The server renders it, and so does the browser
 * until the chain has been read.
 */
export function BountyPageSkeleton({ bountyId }: { bountyId: string }) {
  return (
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
              <Skeleton className="h-10 w-full rounded-md" />
              <Skeleton className="h-3 w-3/4" />
            </div>
          </Surface>
          <Section title="Phases">
            <SkeletonText lines={3} className="text-sm" />
          </Section>
        </>
      }
    />
  );
}
