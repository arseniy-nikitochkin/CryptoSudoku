/**
 * A live run on the How it works page, `/how` (spec 8, "In a live run"): the
 * page runs on its own simulated world, and shows the stages of Under the hood
 * as the proof run progresses. The whole app is mounted with its real routes
 * and the page is driven as a person would, on real timers and the real stub
 * prover. The walkthrough keeps its chain to itself, so what is held to
 * account here is the order of the stages at every change to the page.
 */

import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountApp } from "../helpers/app.tsx";
import {
  control,
  expectFollowsTheRun,
  railButton,
  railStatuses,
  record,
  setReducedMotion,
  shownStage,
} from "./helpers.tsx";

beforeEach(() => setReducedMotion(false));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function openZk() {
  await mountApp("/how");
  await act(async () => {
    fireEvent.click(await screen.findByRole("button", { name: /Start the walkthrough/ }));
  });
  await waitFor(() => expect(screen.getByRole("radio", { name: /Zero-knowledge/ })).toBeTruthy(), {
    timeout: 25_000,
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("radio", { name: /Zero-knowledge/ }));
  });
}

const press = async (name: RegExp) => {
  await waitFor(
    () => {
      const b = screen.getByRole("button", { name });
      expect(b.getAttribute("aria-disabled")).not.toBe("true");
      expect((b as HTMLButtonElement).disabled).toBe(false);
    },
    { timeout: 15_000 },
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
};

const toProveStep = async () => {
  await act(async () => {
    fireEvent.click(await screen.findByRole("button", { name: /^Step 2: Prove and submit/ }));
  });
};

const created = () =>
  waitFor(
    () =>
      expect(
        document.querySelector('section[data-step="create"]')?.getAttribute("data-status"),
      ).toBe("done"),
    { timeout: 15_000 },
  );

describe("the How it works page", () => {
  it("a proof run shows its stages, drawn not computed, following the stub's, and they can be stepped through after it", async () => {
    await openZk();
    await press(/Create the bounty/);
    await created();
    const rec = record(() => new Set());
    await toProveStep();
    await press(/^Prove and submit$/);
    await waitFor(() => expect(document.querySelector("[data-hood-mode=live]")).not.toBeNull(), {
      timeout: 15_000,
    });
    await waitFor(() => expect(railStatuses().verdict).toBe("done"), { timeout: 60_000 });
    rec.stop();
    expectFollowsTheRun(rec.snaps, false);

    expect(document.querySelector("[data-hood-live-honesty]")?.textContent).toMatch(
      /drawn, not computed.*placeholder/,
    );
    expect(document.querySelector("[data-hood-one-transaction]")?.textContent).toMatch(
      /one transaction/,
    );
    expect(document.querySelector("[data-hood-waiting]")).toBeNull();

    await waitFor(() => expect(control("Previous stage")).not.toBeNull());
    await act(async () => {
      fireEvent.click(control("Previous stage") as HTMLElement);
    });
    expect(shownStage()).toBe("pairing");
    await act(async () => {
      fireEvent.click(railButton("witness") as HTMLElement);
    });
    expect(shownStage()).toBe("witness");
  }, 120_000);

  it("a wrong solution stops at the witness: the later stages are not reached, and it says no valid proof can exist", async () => {
    await openZk();
    await act(async () => {
      fireEvent.click(screen.getByRole("switch", { name: /The solution is wrong/ }));
    });
    await press(/Create the bounty/);
    await created();
    await toProveStep();
    await press(/^Prove and submit$/);
    await waitFor(() => expect(railStatuses().verdict).toBe("failed"), { timeout: 30_000 });
    expect(railStatuses()).toEqual({
      statement: "done",
      witness: "failed",
      constraints: "not-reached",
      polynomials: "not-reached",
      proof: "not-reached",
      delivery: "not-reached",
      "public-inputs": "not-reached",
      pairing: "not-reached",
      verdict: "failed",
    });
    expect(document.querySelector("[data-hood-stage-view]")?.textContent).toContain("No proof");
    await act(async () => {
      fireEvent.click(railButton("witness") as HTMLElement);
    });
    expect(document.querySelector("[data-hood-summary]")?.textContent).toMatch(
      /no valid proof can exist/,
    );
    expect(document.querySelector("[data-hood-live-honesty]")).not.toBeNull();
  }, 90_000);
});
