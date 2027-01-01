/**
 * A live STARK run on the How it works page, `/how` (spec 8, "In a live run";
 * spec 9, App row): the page runs on its own simulated world and shows the
 * stages of Under the hood as the proof run progresses. The whole app is
 * mounted with its real routes and the page is driven as a person would, on
 * real timers and the real stub prover. The walkthrough keeps its chain to
 * itself, so what is held to account here is the order of the stages at every
 * change to the page.
 */

import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { starkTrack } from "../../src/features/hood/stark/track.ts";
import { mountApp } from "../helpers/app.tsx";
import {
  control,
  drawingText,
  jumpAndHold,
  railStatuses,
  record,
  setReducedMotion,
  shownStage,
} from "./helpers.tsx";
import { expectFollowsTheStarkRun } from "./stark-helpers.tsx";

const ids = starkTrack.stages.map((s) => s.id);

beforeEach(() => setReducedMotion(false));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the How it works page", () => {
  async function openZk() {
    await mountApp("/how");
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: /Start the walkthrough/ }));
    });
    await waitFor(
      () => expect(screen.getByRole("radio", { name: /Zero-knowledge/ })).toBeTruthy(),
      { timeout: 25_000 },
    );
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

  const created = () =>
    waitFor(
      () =>
        expect(
          document.querySelector('section[data-step="create"]')?.getAttribute("data-status"),
        ).toBe("done"),
      { timeout: 15_000 },
    );

  /** The bounty accepts one scheme (spec 15.2): the creator chooses the STARK, before creating it. */
  async function acceptStark() {
    const radio = await waitFor(() => {
      const el = document.querySelector(
        'section[data-step="create"] [data-scheme="stark-plonky3"] input',
      );
      if (!el) throw new Error("the STARK is not offered to the creator");
      return el as HTMLInputElement;
    });
    if (!radio.checked) fireEvent.click(radio);
  }

  /** Opens the prove step, where the menu shows the bounty's one scheme, the STARK. */
  async function proveWithStark() {
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: /^Step 2: Prove and submit/ }));
    });
    const stark = await waitFor(() => {
      const el = document.querySelector('[data-scheme="stark-plonky3"] input');
      if (!el) throw new Error("the STARK is not offered");
      return el as HTMLInputElement;
    });
    expect(stark.checked).toBe(true);
  }

  it("a STARK run shows its stages, drawn not computed, following the stub's, with the upload after its transactions and the four groups of checks after the one that checks, and they can be stepped through after it", async () => {
    await openZk();
    await acceptStark();
    await press(/Create the bounty/);
    await created();
    const rec = record(() => new Set());
    await proveWithStark();
    await press(/^Prove and submit$/);
    await waitFor(() => expect(document.querySelector("[data-hood-mode=live]")).not.toBeNull(), {
      timeout: 15_000,
    });
    expect(document.querySelector("[data-hood-system]")?.getAttribute("data-hood-system")).toBe(
      "stark",
    );
    await waitFor(() => expect(railStatuses().verdict).toBe("done"), { timeout: 120_000 });
    rec.stop();
    // The walkthrough keeps its chain to itself: what is held to account is the order of the stages.
    expectFollowsTheStarkRun(rec.snaps, false);

    expect(document.querySelector("[data-hood-live-honesty]")?.textContent).toMatch(
      /drawn, not computed.*placeholder/,
    );
    expect(document.querySelector("[data-hood-chunked]")?.textContent).toMatch(
      /Each part of the upload is a transaction of its own.*one more transaction/,
    );
    expect(document.querySelector("[data-hood-waiting]")).toBeNull();

    await waitFor(() => expect(control("Previous stage")).not.toBeNull());
    await act(async () => {
      fireEvent.click(control("Previous stage") as HTMLElement);
    });
    expect(shownStage()).toBe("verify-paths");
    await jumpAndHold("upload");
    expect(shownStage()).toBe("upload");
    expect(drawingText()?.desc).toMatch(/in \d+ parts of at most 967 bytes/);
  }, 180_000);

  it("a wrong solution stops at the trace: the later stages are not reached", async () => {
    await openZk();
    await acceptStark();
    await act(async () => {
      fireEvent.click(screen.getByRole("switch", { name: /The solution is wrong/ }));
    });
    await press(/Create the bounty/);
    await created();
    await proveWithStark();
    await press(/^Prove and submit$/);
    await waitFor(() => expect(railStatuses().verdict).toBe("failed"), { timeout: 60_000 });
    const expected: Record<string, string> = {
      statement: "done",
      trace: "failed",
      verdict: "failed",
    };
    expect(railStatuses()).toEqual(
      Object.fromEntries(ids.map((id) => [id, expected[id] ?? "not-reached"])),
    );
    expect(document.querySelector("[data-hood-stage-view]")?.textContent).toContain("No proof");
    expect(document.querySelector("[data-hood-live-honesty]")).not.toBeNull();
  }, 120_000);
});
