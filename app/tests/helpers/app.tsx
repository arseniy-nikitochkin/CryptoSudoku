/**
 * Mounts the whole app, with the real route tree and the real shell, in memory.
 * The app keeps its state in module-level stores (the selected network, the
 * signer, the endpoint check, the funding), so every mount starts from freshly
 * evaluated modules, with `localStorage` as the only thing carried over: that
 * is what a page reload keeps.
 */

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, vi } from "vitest";

/**
 * The app's stores listen on `window` and `document` and never stop. Between
 * tests, which each load the app's modules afresh, the listeners of the earlier
 * evaluation must go, or they would keep reading and polling for a test that
 * is over. Every listener added through either target is recorded and removed
 * after each test.
 */
const added: Array<{ target: EventTarget; type: string; listener: unknown; options: unknown }> = [];
for (const target of [window, document] as EventTarget[]) {
  const original = target.addEventListener.bind(target);
  target.addEventListener = ((type: string, listener: never, options?: never) => {
    added.push({ target, type, listener, options });
    original(type, listener, options);
  }) as typeof target.addEventListener;
}
afterEach(async () => {
  // A world the app created keeps its clock and its periodic save running in the module graph
  // that made it; the next test resets modules but cannot stop it, and its save would land in
  // that test's storage. Dispose it here, in the graph the app used. A gateway is never created.
  const { getLoadedGateway } = await import("../../src/features/wallet/gateway.ts");
  getLoadedGateway()?.dispose();
  for (const { target, type, listener, options } of added.splice(0)) {
    // The wallet registry loads once per file and adds its listener once; it must stay.
    if (type === "wallet-standard:register-wallet" || type === "wallet-standard:app-ready")
      continue;
    target.removeEventListener(type, listener as never, options as never);
  }
});

export interface Mounted {
  readonly router: { navigate: (options: { to: string; search?: object }) => Promise<void> };
  readonly unmount: () => void;
}

export async function mountApp(path = "/bounties"): Promise<Mounted> {
  vi.resetModules();
  const { createRouter, createMemoryHistory, RouterProvider } = await import(
    "@tanstack/react-router"
  );
  const { routeTree } = await import("../../src/routeTree.gen.ts");
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const view = render(<RouterProvider router={router} />);
  await act(async () => {
    await router.load();
  });
  return {
    router: router as unknown as Mounted["router"],
    unmount: () => view.unmount(),
  };
}

export { act, cleanup };

/** Lets pending promises, the mocked fetch and React's updates run. */
export async function settle(ms = 40): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

/** Polls `check` (on real timers) until it stops throwing, or fails with its last error. */
export async function until(check: () => void, timeoutMs = 3_000): Promise<void> {
  const end = performance.now() + timeoutMs;
  let last: unknown;
  for (;;) {
    try {
      check();
      return;
    } catch (error) {
      last = error;
    }
    if (performance.now() > end) throw last;
    await settle(15);
  }
}
