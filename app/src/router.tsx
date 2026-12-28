import { createRouter } from "@tanstack/react-router";
import { getGlobalStartContext } from "@tanstack/react-start";
import { NotFound, RouteError, RoutePending } from "./layout/RouteStates.tsx";
import { routeTree } from "./routeTree.gen.ts";

/** The response's CSP nonce, set by the request middleware in src/start.ts. Server only. */
function requestNonce(): string | undefined {
  if (!import.meta.env.SSR) return undefined;
  return getGlobalStartContext()?.cspNonce;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** Router factory. Start calls it once per request on the server and once in the browser. */
export function getRouter() {
  // In the browser the router reads the nonce back from the page's csp-nonce meta tag.
  const nonce = requestNonce();
  return createRouter({
    routeTree,
    scrollRestoration: true,
    defaultPreload: "intent",
    defaultPreloadDelay: 40,
    defaultPendingMs: 250,
    defaultPendingMinMs: 300,
    defaultPendingComponent: RoutePending,
    defaultErrorComponent: RouteError,
    defaultNotFoundComponent: NotFound,
    defaultViewTransition: {
      types: ({ pathChanged }) => (pathChanged && !prefersReducedMotion() ? ["route"] : false),
    },
    ...(nonce ? { ssr: { nonce } } : {}),
  });
}
