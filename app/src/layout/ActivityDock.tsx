import { Suspense, useEffect, useRef } from "react";
import { useKnownDevnetEndpoint } from "../features/devnet/endpoint.ts";
import { useNetwork } from "../features/wallet/gateway.ts";
import { intentHandlers, lazyWithPreload } from "../lib/preload.ts";
import { Dot } from "../ui/Badge.tsx";
import { IconButton } from "../ui/IconButton.tsx";
import { IconActivity, IconChevronDown, IconClose, IconPanelRight } from "../ui/icons.tsx";
import { SkeletonText } from "../ui/Skeleton.tsx";
import { activityDock, useActivityDock } from "./activityDock.ts";

/** The dock's content, in its own chunk: warmed while idle, loaded at once on intent. */
export const ActivityPanel = lazyWithPreload(
  () => import("../features/activity/ActivityPanel.tsx"),
);

function Title() {
  const network = useNetwork();
  const devnet = network === "devnet";
  const confirmed = useKnownDevnetEndpoint().status === "devnet";
  const confirmedOrSim = !devnet || confirmed;
  return (
    <span className="flex items-center gap-2.5">
      <Dot
        className={!devnet ? "bg-accent" : confirmedOrSim ? "bg-success" : "bg-ink-faint"}
        live={confirmedOrSim}
      />
      <h2 className="font-medium text-ink text-sm">Activity</h2>
      <span className="text-ink-faint text-xs">{devnet ? "Devnet" : "Simulated chain"}</span>
    </span>
  );
}

/** Below this width the open dock is a bottom sheet over a scrim (Tailwind's `lg`). */
const SHEET_QUERY = "(width < 64rem)";

/**
 * The open dock. From 1024 px it is a column at the right edge, the full
 * height of the window, and leaves focus where it is. Below, it is a tall
 * bottom sheet over a scrim: it takes focus, Escape lowers it to the peek
 * card, and focus goes back to where it was.
 */
export function ActivityDockPanel() {
  const dock = useActivityDock();
  const panel = useRef<HTMLElement>(null);
  const isOpen = dock.state === "open";

  useEffect(() => {
    if (!isOpen || !window.matchMedia(SHEET_QUERY).matches) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") activityDock.peek();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, [isOpen]);

  if (!isOpen) return null;
  return (
    <>
      <button
        type="button"
        aria-label="Collapse activity"
        tabIndex={-1}
        onClick={dock.peek}
        className="fixed inset-0 z-40 cursor-default bg-scrim transition-opacity duration-(--dur-gentle) starting:opacity-0 lg:hidden"
      />
      <aside
        ref={panel}
        tabIndex={-1}
        aria-label="Chain activity"
        onKeyDown={(event) => {
          if (event.key === "Escape") dock.peek();
        }}
        className={[
          "fixed inset-x-0 bottom-0 z-50 flex h-[80dvh] flex-col rounded-t-xl border-line border-t bg-canvas shadow-overlay outline-none",
          "transition-[translate,opacity] duration-(--dur-gentle) ease-out starting:translate-y-full",
          "lg:sticky lg:top-0 lg:z-20 lg:h-dvh lg:w-(--dock-w) lg:rounded-none lg:border-t-0 lg:border-l lg:shadow-none",
          "lg:starting:translate-y-0 lg:starting:opacity-0",
        ].join(" ")}
      >
        <div className="flex h-(--header-h) shrink-0 items-center justify-between gap-3 border-line border-b pr-2 pl-5">
          <Title />
          <span className="flex items-center">
            <IconButton
              label="Collapse"
              size="sm"
              icon={<IconChevronDown size={17} />}
              onClick={dock.peek}
            />
            <IconButton
              label="Close"
              size="sm"
              icon={<IconClose size={17} />}
              onClick={dock.close}
            />
          </span>
        </div>
        <div className="safe-bottom min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-5">
          <Suspense fallback={<SkeletonText lines={4} />}>
            <ActivityPanel view="full" />
          </Suspense>
        </div>
      </aside>
    </>
  );
}

/**
 * The dock when it is not open: a one-line peek card, or a launcher button on
 * desktop. On small screens the header's activity button opens it.
 */
export function ActivityDockFloating() {
  const dock = useActivityDock();
  const devnet = useNetwork() === "devnet";
  const confirmed = useKnownDevnetEndpoint().status === "devnet";
  const confirmedOrSim = !devnet || confirmed;
  const warm = intentHandlers(ActivityPanel.preload);

  if (dock.state === "peek") {
    return (
      <div
        className={[
          "fixed inset-x-3 bottom-[calc(var(--tabbar-h)+env(safe-area-inset-bottom)+0.75rem)] z-30",
          "lg:inset-x-auto lg:right-6 lg:bottom-6 lg:w-88",
          "flex animate-enter items-center gap-3 rounded-lg border border-line bg-raised py-2 pr-2 pl-4 shadow-overlay",
        ].join(" ")}
      >
        <button
          type="button"
          {...warm}
          onClick={dock.open}
          className="flex min-w-0 flex-1 flex-col items-start gap-0.5 text-left"
          aria-label="Open activity"
        >
          <span className="eyebrow flex items-center gap-2">
            <Dot
              className={!devnet ? "bg-accent" : confirmedOrSim ? "bg-success" : "bg-ink-faint"}
              live={confirmedOrSim}
            />
            Activity
          </span>
          <span className="w-full min-w-0">
            <Suspense fallback={<SkeletonText lines={1} className="w-48" />}>
              <ActivityPanel view="peek" />
            </Suspense>
          </span>
        </button>
        <IconButton label="Close" size="sm" icon={<IconClose size={16} />} onClick={dock.close} />
      </div>
    );
  }

  if (dock.state === "closed") {
    return (
      <button
        type="button"
        {...warm}
        onClick={dock.open}
        className="fixed right-6 bottom-6 z-30 hidden h-10 animate-enter items-center gap-2 rounded-full border border-line bg-raised pr-4 pl-3 text-ink-muted text-sm shadow-overlay transition-quiet hover:border-line-strong hover:text-ink lg:inline-flex"
      >
        <IconActivity size={17} />
        Activity
        <IconPanelRight size={15} className="text-ink-faint" />
      </button>
    );
  }

  return null;
}
