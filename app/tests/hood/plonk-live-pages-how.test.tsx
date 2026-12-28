/**
 * A live PLONK run on the How it works page, `/how` (spec 8, "In a live run";
 * spec 9, App row): the page runs on its own simulated world and shows the
 * stages of Under the hood as the proof run progresses. The whole app is
 * mounted with its real routes and the page is driven as a person would, on
 * real timers and the real stub prover. The walkthrough keeps its chain to
 * itself, so what is held to account here is the order of the stages at every
 * change to the page.
 */

import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountApp } from "../helpers/app.tsx";
import {
  control,
  drawingText,
  railButton,
  railStatuses,
  record,
  setReducedMotion,
  shownStage,
} from "./helpers.tsx";
import { expectFollowsThePlonkRun, PLONK_IDS } from "./plonk-helpers.tsx";

const ids = PLONK_IDS;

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

  /** Ticks PLONK among the schemes the bounty accepts: Groth16 and the STARK are ticked from the start. */
  async function acceptPlonk() {
    const box = await waitFor(() => {
      const el = document.querySelector(
        'section[data-step="create"] [data-scheme="plonk-circom"] input',
      );
      if (!el) throw new Error("PLONK is not offered among the accepted schemes");
      return el as HTMLInputElement;
    });
    if (!box.checked) fireEvent.click(box);
  }

  /** Chooses PLONK to prove with. */
  async function proveWithPlonk() {
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: /^Step 2: Prove and submit/ }));
    });
    const plonk = await waitFor(() => {
      const el = document.querySelector('[data-scheme="plonk-circom"] input');
      if (!el) throw new Error("PLONK is not offered to prove with");
      return el as HTMLInputElement;
    });
    fireEvent.click(plonk);
  }

  it("a PLONK run shows its stages, drawn not computed, following the stub's, with the verifier's stages after the transaction and the verdict after its result, and they can be stepped through after it", async () => {
    await openZk();
    await acceptPlonk();
    await press(/Create the bounty/);
    await created();
    const rec = record(() => new Set());
    await proveWithPlonk();
    await press(/^Prove and submit$/);
    await waitFor(() => expect(document.querySelector("[data-hood-mode=live]")).not.toBeNull(), {
      timeout: 15_000,
    });
    expect(document.querySelector("[data-hood-system]")?.getAttribute("data-hood-system")).toBe(
      "plonk",
    );
    await waitFor(() => expect(railStatuses().verdict).toBe("done"), { timeout: 120_000 });
    rec.stop();
    // The walkthrough keeps its chain to itself: what is held to account is the order of the stages.
    expectFollowsThePlonkRun(rec.snaps, false);
    expect(Object.keys(railStatuses())).toEqual(ids);

    expect(document.querySelector("[data-hood-live-honesty]")?.textContent).toMatch(
      /drawn, not computed.*placeholder/,
    );
    expect(document.querySelector("[data-hood-one-transaction]")?.textContent).toMatch(
      /all happen inside one transaction/,
    );
    expect(document.querySelector("[data-hood-waiting]")).toBeNull();

    await waitFor(() => expect(control("Previous stage")).not.toBeNull());
    await act(async () => {
      fireEvent.click(control("Previous stage") as HTMLElement);
    });
    expect(shownStage()).toBe("pairing");
    await act(async () => {
      fireEvent.click(railButton("gates") as HTMLElement);
    });
    expect(shownStage()).toBe("gates");
    expect(drawingText()?.desc).toMatch(/A table of \d+ gates/);
  }, 180_000);

  it("a wrong solution stops at the gate table: the later stages are not reached", async () => {
    await openZk();
    await act(async () => {
      fireEvent.click(screen.getByRole("switch", { name: /The solution is wrong/ }));
    });
    await acceptPlonk();
    await press(/Create the bounty/);
    await created();
    await proveWithPlonk();
    await press(/^Prove and submit$/);
    await waitFor(() => expect(railStatuses().verdict).toBe("failed"), { timeout: 60_000 });
    const expected: Record<string, string> = {
      statement: "done",
      gates: "failed",
      verdict: "failed",
    };
    expect(railStatuses()).toEqual(
      Object.fromEntries(ids.map((id) => [id, expected[id] ?? "not-reached"])),
    );
    expect(document.querySelector("[data-hood-stage-view]")?.textContent).toContain("No proof");
    expect(document.querySelector("[data-hood-live-honesty]")).not.toBeNull();
  }, 120_000);
});
