import type { ReactNode } from "react";
import { Skeleton } from "../../ui/Skeleton.tsx";
import { Surface } from "../../ui/Surface.tsx";

/** The three columns of a row on a wide main column; the same in the skeleton and the real rows. */
export const MINE_COLUMNS =
  "@3xl/main:grid-cols-[minmax(0,2fr)_minmax(0,1.2fr)_minmax(0,1fr)] @3xl/main:gap-6";

const ROWS = ["a", "b", "c", "d"];

/** The frame of a list on the "Mine" page: a header row of column names and the rows. */
export function MineTable({
  columns,
  children,
}: {
  columns: readonly [string, string, string];
  children: ReactNode;
}) {
  return (
    <Surface padding="none">
      <div
        className={`hidden grid-cols-[minmax(0,2fr)_minmax(0,1.2fr)_minmax(0,1fr)] gap-6 border-line border-b px-6 py-3 @3xl/main:grid`}
      >
        {columns.map((column) => (
          <span key={column} className="eyebrow">
            {column}
          </span>
        ))}
      </div>
      <ul className="divide-y divide-line">{children}</ul>
    </Surface>
  );
}

/** Placeholder rows at the size of the real ones. */
export function MineRowsSkeleton() {
  return ROWS.map((key) => (
    <li key={key} className={`grid items-center gap-4 px-6 py-5 ${MINE_COLUMNS}`}>
      <span className="flex items-center gap-4">
        <Skeleton className="size-9 shrink-0 rounded-sm" />
        <span className="flex flex-col gap-2">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-3 w-20" />
        </span>
      </span>
      <span className="flex items-center gap-3">
        <Skeleton className="h-6 w-20 rounded-full" />
        <Skeleton className="h-4 w-14" />
      </span>
      <span className="flex items-center gap-3 @3xl/main:justify-end">
        <Skeleton className="h-4 w-16" />
        <Skeleton className="h-8 w-20 rounded-md" />
      </span>
    </li>
  ));
}
