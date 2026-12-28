import { useRouter } from "@tanstack/react-router";
import { type ReactNode, useEffect } from "react";
import { NoSolBanner } from "../features/devnet/NoSolBanner.tsx";
import { usePreloadOnIdle } from "../lib/preload.ts";
import { installStaleBuildReload } from "../lib/staleBuild.ts";
import { ActivityDockFloating, ActivityDockPanel, ActivityPanel } from "./ActivityDock.tsx";
import { Footer } from "./Footer.tsx";
import { Header } from "./Header.tsx";
import { mainNav } from "./nav.ts";
import { SimulatedBanner } from "./SimulatedBanner.tsx";
import { TabBar } from "./TabBar.tsx";

/**
 * The page frame: the network marker (simulated chain or devnet preview), the
 * header, the no-SOL banner under it on devnet, the main column, the footer,
 * the activity dock and, on small screens, the tab bar. The main
 * element is a size container named "main": page layouts respond to its width,
 * which shrinks when the dock is open.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  // A page left open across a deploy reloads once to get the current files.
  useEffect(installStaleBuildReload, []);
  // After the first paint, warm the main routes and the dock while the browser is idle.
  usePreloadOnIdle(
    ...mainNav.map((item) => () => router.preloadRoute({ to: item.to })),
    ActivityPanel.preload,
  );

  return (
    <>
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-accent px-3 py-2 text-accent-ink text-sm focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      <div className="min-h-dvh lg:grid lg:grid-cols-[minmax(0,1fr)_auto]">
        <div className="flex min-h-dvh min-w-0 flex-col pb-[calc(var(--tabbar-h)+env(safe-area-inset-bottom))] lg:pb-0">
          <SimulatedBanner />
          <Header />
          <NoSolBanner />
          <main id="main" tabIndex={-1} className="@container/main flex-1 outline-none">
            {children}
          </main>
          <Footer />
        </div>
        <ActivityDockPanel />
      </div>
      <ActivityDockFloating />
      <TabBar />
    </>
  );
}
