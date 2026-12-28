/**
 * The scheme choice on the How it works page (spec 8, "Proof-mode preview in phase 1"; 15.2): in
 * the walkthrough's zero-knowledge mode the bounty is created with one scheme, chosen with radio
 * buttons, and no text suggests accepting several.
 */

import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountApp } from "../helpers/app.tsx";

vi.setConfig({ testTimeout: 60_000 });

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
const radios = () => [
  ...document.querySelectorAll<HTMLInputElement>("fieldset[data-selected] input[type=radio]"),
];

describe("the walkthrough's scheme choice", () => {
  it("is one radio group of five with exactly one chosen at the start, Groth16 with arkworks, and no checkbox", async () => {
    await openZk();
    await waitFor(() => expect(radios()).toHaveLength(5));
    const checked = radios().filter((r) => r.checked);
    expect(checked).toHaveLength(1);
    expect(checked[0]?.closest("[data-scheme]")?.getAttribute("data-scheme")).toBe(
      "groth16-arkworks",
    );
    expect(
      document.querySelectorAll('fieldset[data-selected] input[type="checkbox"]'),
    ).toHaveLength(0);
    expect(new Set(radios().map((r) => r.name)).size).toBe(1);
  });

  it("choosing another scheme leaves exactly that one chosen, and the page names the one scheme the bounty accepts", async () => {
    await openZk();
    await waitFor(() => expect(radios()).toHaveLength(5));
    await act(async () => {
      fireEvent.click(
        document.querySelector<HTMLInputElement>(
          '[data-scheme="plonk-circom"] input',
        ) as HTMLInputElement,
      );
    });
    const checked = radios().filter((r) => r.checked);
    expect(checked.map((r) => r.closest("[data-scheme]")?.getAttribute("data-scheme"))).toEqual([
      "plonk-circom",
    ]);
    expect(document.querySelector("fieldset[data-selected]")?.getAttribute("data-selected")).toBe(
      "4",
    );
  });

  it("suggests nothing of accepting several: no weakest link, no ticking, no at least one", async () => {
    await openZk();
    await waitFor(() => expect(radios()).toHaveLength(5));
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(
      /weakest|least safe|at least one scheme|several schemes|more than one scheme/i,
    );
    expect(text).not.toMatch(/\bTick\b/);
    expect(text).toMatch(/accepts one scheme/);
  });
});
