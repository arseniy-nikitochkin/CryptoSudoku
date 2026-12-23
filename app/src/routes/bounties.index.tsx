import { createFileRoute } from "@tanstack/react-router";
import { Page, PageHeader } from "../layout/Page.tsx";
import { pageHead } from "../lib/head.ts";
import { SegmentedControl, type SegmentedOption } from "../ui/SegmentedControl.tsx";
import { Loading } from "../ui/Skeleton.tsx";
import { BountyCardSkeleton } from "./-components/BountyCardSkeleton.tsx";

/** Board side filter. Not a bare number, so the router keeps it unquoted in the URL. */
type SizeFilter = "all" | "4x4" | "9x9" | "16x16";

const SIZE_OPTIONS: ReadonlyArray<SegmentedOption<SizeFilter>> = [
  { value: "all", label: "All" },
  { value: "4x4", label: "4×4" },
  { value: "9x9", label: "9×9" },
  { value: "16x16", label: "16×16" },
];

function parseSize(value: unknown): Exclude<SizeFilter, "all"> | undefined {
  return value === "4x4" || value === "9x9" || value === "16x16" ? value : undefined;
}

export const Route = createFileRoute("/bounties/")({
  validateSearch: (search: Record<string, unknown>): { size?: Exclude<SizeFilter, "all"> } => {
    const size = parseSize(search.size);
    return size ? { size } : {};
  },
  head: () => pageHead({ title: "Open bounties", path: "/bounties" }),
  component: OpenBounties,
});

const PLACEHOLDERS = ["a", "b", "c", "d", "e", "f"];

/**
 * Bounties in their commit phase (spec 8, solver mode). The list is read from
 * the chain in the browser, so the server renders only its skeleton.
 */
function OpenBounties() {
  const { size = "all" } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <Page>
      <PageHeader
        eyebrow="Solve"
        title="Open bounties"
        description="Bounties still taking commits. Pick one, fill in the board, and commit before its deadline."
        actions={
          <SegmentedControl
            aria-label="Board size"
            size="sm"
            options={SIZE_OPTIONS}
            value={size}
            onChange={(next) =>
              navigate({ search: next === "all" ? {} : { size: next }, replace: true })
            }
          />
        }
      />
      <Loading label="Reading open bounties">
        <ul className="grid gap-4 @2xl/main:grid-cols-2 @5xl/main:grid-cols-3">
          {PLACEHOLDERS.map((key) => (
            <BountyCardSkeleton key={key} />
          ))}
        </ul>
      </Loading>
    </Page>
  );
}
