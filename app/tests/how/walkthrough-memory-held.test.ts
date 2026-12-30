/**
 * The How it works walkthrough runs on a private simulation and keeps nothing the
 * page depends on, so it does not stop the page from reloading itself after a deploy
 * (spec 8 "After a deploy": only a solution or a create's record that this page has
 * kept in memory only does). Through the real controller, with the browser's storage
 * refusing everything and with it working.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Walkthrough } from "../../src/features/how/controller.ts";
import { memoryHeld } from "../../src/lib/memoryHeld.ts";
import { installStaleBuildReload } from "../../src/lib/staleBuild.ts";
import { CappedStorage } from "../helpers/cappedStorage.ts";

vi.setConfig({ testTimeout: 60_000 });

let walk: Walkthrough | null = null;
let reload: ReturnType<typeof vi.fn>;
let uninstall: () => void;

beforeEach(() => {
  sessionStorage.clear();
  reload = vi.fn();
  Object.defineProperty(window.location, "reload", { configurable: true, value: reload });
  uninstall = installStaleBuildReload();
});
afterEach(() => {
  uninstall();
  walk?.dispose();
  walk = null;
  vi.unstubAllGlobals();
});

/** Runs the walkthrough's steps up to and including the commit. */
async function throughCommit(): Promise<Walkthrough> {
  walk = new Walkthrough();
  await walk.start();
  expect(walk.getState().status).toBe("ready");
  for (let i = 0; i < 12; i++) {
    const commit = walk.getState().steps.find((s) => s.id === "commit");
    if (commit?.status === "done") break;
    expect(
      await walk.runNext(),
      `step ${walk.getState().selected}: ${JSON.stringify(walk.getState().steps[walk.getState().selected])}`,
    ).toBe(true);
  }
  expect(walk.getState().steps.find((s) => s.id === "commit")?.status).toBe("done");
  return walk;
}

describe.each([
  ["refusing everything", true],
  ["working", false],
])("with browser storage %s", (_name, refuse) => {
  it("the commit of the walkthrough leaves no mark, and a preload error still reloads the page", async () => {
    const storage = new CappedStorage();
    storage.refuseWrites = refuse;
    vi.stubGlobal("localStorage", storage);
    expect(memoryHeld()).toBe(false);
    await throughCommit();
    expect(memoryHeld()).toBe(false);
    // The walkthrough's own steps are not running either: it waits for the user.
    const event = new Event("vite:preloadError", { cancelable: true });
    window.dispatchEvent(event);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });
});
