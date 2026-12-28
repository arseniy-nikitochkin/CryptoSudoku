import { createFileRoute, Link } from "@tanstack/react-router";
import { Page, PageHeader } from "../layout/Page.tsx";
import { cn } from "../lib/cn.ts";
import { pageHead } from "../lib/head.ts";
import { MyBountiesList } from "./-components/MyBountiesList.tsx";
import { MySubmissionsList } from "./-components/MySubmissionsList.tsx";

type Tab = "bounties" | "submissions";

export const Route = createFileRoute("/me")({
  validateSearch: (search: Record<string, unknown>): { tab?: "submissions" } =>
    search.tab === "submissions" ? { tab: "submissions" } : {},
  head: () => pageHead({ title: "Dashboard", path: "/me" }),
  component: Dashboard,
});

const TABS: Array<{ tab: Tab; label: string }> = [
  { tab: "bounties", label: "My bounties" },
  { tab: "submissions", label: "My submissions" },
];

/**
 * The connected wallet's bounties and submissions (spec 8): each row with its
 * phase, its figures and its next action. Read in the browser, so the server
 * renders the rows as placeholders. The tab is in the URL.
 */
function Dashboard() {
  const { tab = "bounties" } = Route.useSearch();
  return (
    <Page>
      <PageHeader
        eyebrow="Dashboard"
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
      {tab === "bounties" ? <MyBountiesList /> : <MySubmissionsList />}
    </Page>
  );
}
