/**
 * The creator's scheme picker (spec 8, "Proof-mode preview in phase 1"; 15.2): a bounty accepts
 * exactly one scheme, chosen with radio buttons grouped by proof system; a scheme the preview
 * does not offer for the board size cannot be chosen. No scheme of the table is restricted to a
 * size today, so one is restricted here, through the chain module the picker reads.
 */

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/chain/index.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/chain/index.ts")>();
  // The STARK scheme is offered only for 4x4 in this test.
  const SCHEMES = real.SCHEMES.map((s) =>
    s.key === "stark-plonky3" ? { ...s, boxSides: [2] } : s,
  );
  return { ...real, SCHEMES };
});

const { SchemePicker } = await import("../../src/features/proof/SchemePicker.tsx");

afterEach(() => cleanup());

const KEYS = [
  "groth16-arkworks",
  "groth16-circom",
  "groth16-gnark",
  "plonk-circom",
  "stark-plonky3",
];

function Picker(props: {
  boxSide?: 2 | 3 | 4 | null;
  initial?: number | null;
  onChange?: (id: number) => void;
}) {
  const [value, setValue] = useState<number | null>(props.initial ?? null);
  return (
    <SchemePicker
      value={value}
      onChange={(id) => {
        props.onChange?.(id);
        setValue(id);
      }}
      boxSide={props.boxSide ?? null}
    />
  );
}

const box = (key: string) =>
  document.querySelector<HTMLInputElement>(
    `[data-scheme="${key}"] input[type="radio"]`,
  ) as HTMLInputElement;
const radios = () => [...document.querySelectorAll<HTMLInputElement>("input[type=radio]")];
const note = (name: string) => document.querySelector<HTMLElement>(`[data-note="${name}"]`);
const selected = () => document.querySelector("fieldset")?.getAttribute("data-selected");

describe("SchemePicker", () => {
  it("is one radio group named Proof scheme with five options in the order of the table, and no checkbox", () => {
    render(<Picker />);
    const group = screen.getByRole("group", { name: "Proof scheme" });
    expect(within(group).getAllByRole("radio")).toHaveLength(5);
    expect(document.querySelectorAll("[data-scheme]")).toHaveLength(5);
    expect(radios().map((r) => r.closest("[data-scheme]")?.getAttribute("data-scheme"))).toEqual(
      KEYS,
    );
    expect(document.querySelectorAll('input[type="checkbox"], [role="checkbox"]')).toHaveLength(0);
  });

  it("with nothing chosen, none is checked and a line asks for a choice", () => {
    render(<Picker />);
    expect(radios().filter((r) => r.checked)).toHaveLength(0);
    expect(selected()).toBe("");
    expect(note("none-chosen")?.textContent).toBe("Choose a scheme.");
  });

  it("all five share one name across the three systems, so the arrow keys move the choice through all of them", () => {
    render(<Picker />);
    const names = new Set(radios().map((r) => r.name));
    expect(names.size).toBe(1);
    expect([...names][0]).not.toBe("");
    expect(document.querySelectorAll("section[data-system]")).toHaveLength(3);
    // Radios of one name, in DOM order, are what a browser walks with the arrow keys.
    const bySystem = [...document.querySelectorAll("section[data-system]")].map(
      (s) => s.querySelectorAll("input[type=radio]").length,
    );
    expect(bySystem).toEqual([3, 1, 1]);
  });

  it("choosing one checks it and unchooses the rest, whatever its system", () => {
    const seen: number[] = [];
    render(<Picker onChange={(id) => seen.push(id)} />);
    fireEvent.click(box("groth16-arkworks"));
    expect(selected()).toBe("0");
    expect(radios().filter((r) => r.checked)).toEqual([box("groth16-arkworks")]);
    expect(note("none-chosen")).toBeNull();
    fireEvent.click(box("plonk-circom"));
    expect(selected()).toBe("4");
    expect(radios().filter((r) => r.checked)).toEqual([box("plonk-circom")]);
    fireEvent.click(box("stark-plonky3"));
    expect(selected()).toBe("5");
    expect(radios().filter((r) => r.checked)).toEqual([box("stark-plonky3")]);
    fireEvent.click(box("groth16-gnark"));
    expect(selected()).toBe("3");
    expect(radios().filter((r) => r.checked)).toEqual([box("groth16-gnark")]);
    expect(seen).toEqual([0, 4, 5, 3]);
  });

  it("an initial choice is shown checked, with its notes", () => {
    render(<Picker initial={1} />);
    expect(radios().filter((r) => r.checked)).toEqual([box("groth16-circom")]);
    expect(selected()).toBe("1");
    expect(note("none-chosen")).toBeNull();
  });

  it("says a bounty accepts one scheme, and suggests nothing of several: no weakest link, no ticking, no at least one", () => {
    render(<Picker />);
    fireEvent.click(box("groth16-arkworks"));
    fireEvent.click(box("plonk-circom"));
    const text = document.body.textContent ?? "";
    expect(text).toMatch(/accepts one scheme/);
    expect(text).not.toMatch(
      /weakest|least safe|tick|at least one|several|more than one|multiple/i,
    );
    expect(document.querySelector('[data-note="weakest-link"]')).toBeNull();
  });

  it("offers no scheme that is Noir with Sunspot: it proves only over BN254 and is not a candidate (spec 15.5)", () => {
    render(<Picker />);
    expect(document.body.textContent).not.toMatch(/Sunspot|Noir/);
  });

  it("a scheme not offered for the board size is disabled and is never chosen, by click or by being asked", () => {
    const seen: number[] = [];
    render(<Picker boxSide={3} initial={0} onChange={(id) => seen.push(id)} />);
    expect(
      box("stark-plonky3").disabled || box("stark-plonky3").getAttribute("aria-disabled"),
    ).toBeTruthy();
    fireEvent.click(box("stark-plonky3"));
    expect(seen).toEqual([]);
    expect(selected()).toBe("0");
    expect(box("stark-plonky3").checked).toBe(false);
    fireEvent.click(box("groth16-gnark"));
    expect(selected()).toBe("3");
    expect(box("groth16-gnark").getAttribute("aria-disabled")).toBeNull();
  });

  it("the same scheme can be chosen on a board size it is offered for, and when the size is unknown", () => {
    render(<Picker boxSide={2} />);
    fireEvent.click(box("stark-plonky3"));
    expect(selected()).toBe("5");
    cleanup();
    render(<Picker boxSide={null} />);
    fireEvent.click(box("stark-plonky3"));
    expect(selected()).toBe("5");
  });
});
