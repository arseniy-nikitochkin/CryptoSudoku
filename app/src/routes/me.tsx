import { createFileRoute, Link } from "@tanstack/react-router";
import { Page, PageHeader } from "../layout/Page.tsx";
import { cn } from "../lib/cn.ts";
import { pageHead } from "../lib/head.ts";
import { Loading, Skeleton } from "../ui/Skeleton.tsx";
import { Surface } from "../ui/Surface.tsx";

type Tab = "bounties" | "submissions";

export const Route = createFileRoute("/me")({
  validateSearch: (search: Record<string, unknown>): { tab?: "submissions" } =>
    search.tab === "submissions" ? { tab: "submissions" } : {},
  head: () => pageHead({ title: "Mine", path: "/me" }),
  component: Mine,
});

const TABS: Array<{ tab: Tab; label: string; columns: [string, string, string] }> = [
  { tab: "bounties", label: "My bounties", columns: ["Bounty", "Commits · winners", "Next"] },
  { tab: "submissions", label: "My submissions", columns: ["Bounty", "Status", "Next action"] },
];

const ROWS = ["a", "b", "c", "d"];

/**
 * The connected wallet's bounties and submissions (spec 8): each row with its
 * phase, its figures and its next action. Read in the browser, so the server
 * renders the rows as placeholders. The tab is in the URL.
 */
function Mine() {
  const { tab = "bounties" } = Route.useSearch();
  const current = TABS.find((t) => t.tab === tab) ?? TABS[0];
  return (
    <Page>
      <PageHeader
        eyebrow="Mine"
        title="Your bounties and submissions"
        description="What you created and what you sent, each with its next action and when it opens."
      />
      <nav aria-label="Views" className="mb-8 border-line border-b">
        <ul className="-mb-px flex gap-6">
          {TABS.map((t) => (
            <li key={t.tab}>
              <Link
                to="/me"
                search={t.tab === "bounties" ? {} : { tab: t.tab }}
                aria-current={t.tab === tab ? "page" : undefined}
                activeOptions={{ includeSearch: true }}
                replace
                className={cn(
                  "inline-flex h-11 items-center border-b text-sm transition-quiet",
                  t.tab === tab
                    ? "border-ink text-ink"
                    : "border-transparent text-ink-muted hover:text-ink",
                )}
              >
                {t.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <Loading label={`Reading ${current?.label.toLowerCase() ?? "your items"}`}>
        <Surface padding="none">
          <div className="hidden grid-cols-[minmax(0,2fr)_minmax(0,1.2fr)_minmax(0,1fr)] gap-6 border-line border-b px-6 py-3 @3xl/main:grid">
            {current?.columns.map((column) => (
              <span key={column} className="eyebrow">
                {column}
              </span>
            ))}
          </div>
          <ul className="divide-y divide-line">
            {ROWS.map((key) => (
              <li
                key={key}
                className="grid items-center gap-4 px-6 py-5 @3xl/main:grid-cols-[minmax(0,2fr)_minmax(0,1.2fr)_minmax(0,1fr)] @3xl/main:gap-6"
              >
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
            ))}
          </ul>
        </Surface>
      </Loading>
    </Page>
  );
}
