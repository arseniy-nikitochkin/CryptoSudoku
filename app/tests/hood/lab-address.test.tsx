/**
 * The Proof lab's address (spec 8, "Proof lab": "the proof system can be chosen
 * on the page and in its address, which carries the proof system and nothing
 * from the board or the proof"): an address with an unknown proof system or a
 * parameter besides the system is rewritten to the lab's own address, and the
 * page opens on the system the address names, or on Groth16.
 */

import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Mounted, mountApp } from "../helpers/app.tsx";
import { fakeFrames, setReducedMotion, waitFor } from "./helpers.tsx";

// A loaded machine is slow to mount the whole app: the time is not what is tested.
vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
  setReducedMotion(false);
  fakeFrames();
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
});

const location = (m: Mounted) =>
  (
    m.router as unknown as {
      state: { location: { search: Record<string, unknown>; href: string; pathname: string } };
    }
  ).state.location;

const checked = (name: string) =>
  (
    within(screen.getByRole("radiogroup", { name: "Proof system" })).getByRole("radio", {
      name,
    }) as HTMLInputElement
  ).checked;

async function open(path: string): Promise<Mounted> {
  const m = await mountApp(path);
  await waitFor(() => {
    if (!document.querySelector("[data-hood-system]")) throw new Error("the lab has not loaded");
  });
  return m;
}

describe("the lab's address", () => {
  it("an unknown proof system opens the lab on Groth16, and the address is rewritten to the lab's own", async () => {
    const m = await open("/lab?system=bogus");
    expect(checked("Groth16")).toBe(true);
    expect(checked("PLONK")).toBe(false);
    expect(checked("STARK")).toBe(false);
    expect(document.querySelector("[data-hood-system]")?.getAttribute("data-hood-system")).toBe(
      "groth16",
    );
    await waitFor(() => expect(location(m).href).toBe("/lab"));
    expect(location(m).search).toEqual({});
  });

  it("a known system with other parameters keeps the system and nothing else: ?system=stark&board=x opens the STARK with the address /lab?system=stark", async () => {
    const m = await open("/lab?system=stark&board=x");
    expect(checked("STARK")).toBe(true);
    expect(checked("Groth16")).toBe(false);
    expect(document.querySelector("[data-hood-system]")?.getAttribute("data-hood-system")).toBe(
      "stark",
    );
    await waitFor(() => expect(location(m).href).toBe("/lab?system=stark"));
    expect(location(m).search).toEqual({ system: "stark" });
  });

  it("the same for PLONK: ?system=plonk&proof=deadbeef&wallet=x keeps the system only", async () => {
    const m = await open("/lab?system=plonk&proof=deadbeef&wallet=x");
    expect(checked("PLONK")).toBe(true);
    expect(document.querySelector("[data-hood-system]")?.getAttribute("data-hood-system")).toBe(
      "plonk",
    );
    await waitFor(() => expect(location(m).href).toBe("/lab?system=plonk"));
  });

  it("parameters with no system at all are dropped, and the lab opens on Groth16", async () => {
    const m = await open("/lab?board=1234&variation=wrong-solution");
    expect(checked("Groth16")).toBe(true);
    await waitFor(() => expect(location(m).href).toBe("/lab"));
    expect(location(m).search).toEqual({});
    // The address did not choose the variation.
    expect(
      (
        within(screen.getByRole("radiogroup", { name: "Variation" })).getByRole("radio", {
          name: "Valid",
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);
  });

  it("an address that is already clean is left as it is", async () => {
    const m = await open("/lab?system=plonk");
    expect(location(m).href).toBe("/lab?system=plonk");
    expect(location(m).pathname).toBe("/lab");
  });
});
