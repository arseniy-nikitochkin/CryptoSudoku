import { Skeleton } from "../../ui/Skeleton.tsx";
import { Surface } from "../../ui/Surface.tsx";

/**
 * The shape of a bounty card before its data arrives: board size and phase,
 * the prize, then winners, commits and time left. Same height as the real card.
 */
export function BountyCardSkeleton() {
  return (
    <Surface as="li" padding="none" className="flex flex-col">
      <div className="flex items-center justify-between gap-3 px-5 pt-5">
        <span className="flex items-center gap-3">
          <Skeleton className="size-8 rounded-sm" />
          <Skeleton className="h-4 w-12" />
        </span>
        <Skeleton className="h-6 w-20 rounded-full" />
      </div>
      <div className="flex flex-col gap-2 px-5 pt-6 pb-5">
        <Skeleton className="h-2.5 w-24" />
        <Skeleton className="h-8 w-36" />
      </div>
      <dl className="grid grid-cols-3 border-line border-t">
        {["Winners", "Commits", "Time left"].map((label) => (
          <div key={label} className="flex flex-col gap-2 border-line px-5 py-4 not-first:border-l">
            <dt className="eyebrow">{label}</dt>
            <dd>
              <Skeleton className="h-4 w-12" />
            </dd>
          </div>
        ))}
      </dl>
    </Surface>
  );
}
