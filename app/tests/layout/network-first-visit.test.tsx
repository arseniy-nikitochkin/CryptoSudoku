/**
 * A first visit opens the simulation (spec 8 "Network"), on the server and in the browser,
 * and the browser's hydration shows no mismatch even when another network was remembered.
 */

import { cleanup } from "@testing-library/react";
import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_NETWORK, OTHER_THAN_DEFAULT } from "../helpers/defaultNetwork.ts";

const KEY = "sudoku-bounty:network";
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetModules();
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const checkedIn = (root: ParentNode): string[] =>
  [...root.querySelectorAll<HTMLInputElement>("input[type=radio]")]
    .filter((r) => r.hasAttribute("checked") || r.checked)
    .map((r) => r.value);

describe("a first visit", () => {
  it("is rendered on the server with the default network chosen, whatever is stored", async () => {
    window.localStorage.setItem(KEY, OTHER_THAN_DEFAULT);
    const { NetworkSwitch } = await import("../../src/layout/NetworkSwitch.tsx");
    const html = renderToString(<NetworkSwitch />);
    const box = document.createElement("div");
    box.innerHTML = html;
    expect(checkedIn(box)).toEqual([DEFAULT_NETWORK]);
  });

  it("hydrates a remembered network without a mismatch and then shows it", async () => {
    const { NetworkSwitch } = await import("../../src/layout/NetworkSwitch.tsx");
    const html = renderToString(<NetworkSwitch />);
    window.localStorage.setItem(KEY, OTHER_THAN_DEFAULT);
    vi.resetModules();
    const fresh = await import("../../src/layout/NetworkSwitch.tsx");
    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.append(container);
    const problems: unknown[] = [];
    const errors = vi.spyOn(console, "error").mockImplementation((...args) => {
      problems.push(args);
    });
    let root: ReturnType<typeof hydrateRoot> | undefined;
    await act(async () => {
      root = hydrateRoot(container, <fresh.NetworkSwitch />, {
        onRecoverableError: (e) => problems.push(e),
      });
    });
    errors.mockRestore();
    expect(problems, "no hydration mismatch").toEqual([]);
    expect(
      [...container.querySelectorAll<HTMLInputElement>("input[type=radio]")]
        .filter((r) => r.checked)
        .map((r) => r.value),
    ).toEqual([OTHER_THAN_DEFAULT]);
    await act(async () => root?.unmount());
    container.remove();
  });

  it("a browser with nothing remembered shows the default after hydrating, with no mismatch", async () => {
    const { NetworkSwitch } = await import("../../src/layout/NetworkSwitch.tsx");
    const html = renderToString(<NetworkSwitch />);
    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.append(container);
    const problems: unknown[] = [];
    let root: ReturnType<typeof hydrateRoot> | undefined;
    await act(async () => {
      root = hydrateRoot(container, <NetworkSwitch />, {
        onRecoverableError: (e) => problems.push(e),
      });
    });
    expect(problems).toEqual([]);
    expect(
      [...container.querySelectorAll<HTMLInputElement>("input[type=radio]")]
        .filter((r) => r.checked)
        .map((r) => r.value),
    ).toEqual([DEFAULT_NETWORK]);
    await act(async () => root?.unmount());
    container.remove();
  });
});
