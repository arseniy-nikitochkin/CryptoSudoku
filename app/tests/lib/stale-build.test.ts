/**
 * `installStaleBuildReload` (spec 8: a page that outlived a deploy picks up the
 * new version): a `vite:preloadError` reloads once, not again within 30 s,
 * not while a board holds unsaved digits, and not when session storage refuses
 * (without the guard a reload could repeat).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installStaleBuildReload } from "../../src/lib/staleBuild.ts";

const KEY = "sb:stale-reload-at";
let reload: ReturnType<typeof vi.fn>;
let uninstall: () => void;

function fire(): Event {
  const event = new Event("vite:preloadError", { cancelable: true });
  window.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-24T10:00:00Z"));
  sessionStorage.clear();
  reload = vi.fn();
  Object.defineProperty(window.location, "reload", { configurable: true, value: reload });
  uninstall = installStaleBuildReload();
});
afterEach(() => {
  uninstall();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("a vite:preloadError", () => {
  it("reloads once, and the event is handled so the error does not also show", () => {
    const event = fire();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
    expect(Number(sessionStorage.getItem(KEY))).toBe(Date.now());
  });

  it("does not reload again within 30 s, and leaves the event to the screen", () => {
    fire();
    vi.setSystemTime(Date.now() + 29_999);
    const event = fire();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(false);
  });

  it("reloads again once 30 s have passed", () => {
    fire();
    vi.setSystemTime(Date.now() + 30_000);
    fire();
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("does not reload while an element marked data-unsaved is in the document, and does not record a reload", () => {
    const board = document.createElement("div");
    board.setAttribute("data-unsaved", "");
    document.body.append(board);
    const event = fire();
    expect(reload).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
    expect(sessionStorage.getItem(KEY)).toBeNull();
    // Once the board is gone, the next failure reloads.
    board.remove();
    fire();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("does not reload when reading session storage throws", () => {
    vi.stubGlobal("sessionStorage", {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {},
    });
    const event = fire();
    expect(reload).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it("does not reload when writing session storage throws", () => {
    vi.stubGlobal("sessionStorage", {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
    });
    const event = fire();
    expect(reload).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it("the returned function removes the listener", () => {
    uninstall();
    fire();
    expect(reload).not.toHaveBeenCalled();
  });
});
