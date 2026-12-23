import { type ErrorComponentProps, useRouter } from "@tanstack/react-router";
import { Button, ButtonLink } from "../ui/Button.tsx";
import { IconArrowRight } from "../ui/icons.tsx";
import { Loading, Skeleton, SkeletonText } from "../ui/Skeleton.tsx";
import { Page } from "./Page.tsx";

/** Shown while a route's chunk is still loading after a short delay. */
export function RoutePending() {
  return (
    <Page>
      <Loading label="Loading page">
        <div className="mb-14 flex flex-col gap-4">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-9 w-72 max-w-full" />
          <SkeletonText lines={2} className="max-w-md" />
        </div>
        <div className="grid gap-6 sm:grid-cols-2">
          <Skeleton className="h-44 rounded-lg" />
          <Skeleton className="h-44 rounded-lg" />
        </div>
      </Loading>
    </Page>
  );
}

function Numeral({ children }: { children: string }) {
  return (
    <p
      aria-hidden="true"
      className="tabular select-none font-extralight text-display text-line-strong leading-none tracking-tighter"
    >
      {children}
    </p>
  );
}

/** The page for an address that matches no route. */
export function NotFound() {
  return (
    <Page className="flex min-h-[60dvh] flex-col justify-center">
      <div className="grid gap-10 @3xl/main:grid-cols-[auto_1fr] @3xl/main:items-end @3xl/main:gap-16">
        <Numeral>404</Numeral>
        <div className="flex flex-col gap-4 pb-3">
          <h1 className="font-normal text-2xl text-ink">This square is empty.</h1>
          <p className="measure text-ink-muted">
            No page lives at this address. The bounty may have closed, or the link was cut short.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <ButtonLink
              to="/bounties"
              variant="primary"
              trailingIcon={<IconArrowRight size={16} />}
            >
              Open bounties
            </ButtonLink>
            <ButtonLink to="/" variant="ghost">
              Home
            </ButtonLink>
          </div>
        </div>
      </div>
    </Page>
  );
}

/** Shown when a route fails to render or load. */
export function RouteError({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  const message = error instanceof Error ? error.message : String(error);
  return (
    <Page className="flex min-h-[60dvh] flex-col justify-center">
      <div className="flex max-w-2xl flex-col gap-5">
        <p className="eyebrow text-danger">Error</p>
        <h1 className="font-normal text-2xl text-ink">Something went wrong on this page.</h1>
        <p className="measure text-ink-muted">
          Nothing was sent to a chain because of it. Try again, or go back to the bounties.
        </p>
        <pre className="overflow-x-auto rounded-md border border-line bg-sunken px-4 py-3 text-ink-muted text-xs">
          {message}
        </pre>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="primary"
            onClick={() => {
              reset();
              void router.invalidate();
            }}
          >
            Try again
          </Button>
          <ButtonLink to="/bounties" variant="ghost">
            Open bounties
          </ButtonLink>
        </div>
      </div>
    </Page>
  );
}
