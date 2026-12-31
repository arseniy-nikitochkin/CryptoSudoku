/**
 * The creator's scheme picker (spec 8 "Proof mode", "Creating" and "A one-party setup"; 15.2): a
 * bounty has one scheme, chosen with radio buttons grouped by proof system, all in one group; a
 * scheme the app cannot prove for the board size cannot be chosen; a scheme whose keys come from a
 * one-party setup carries its warning beside the choice. The picker takes the schemes the network
 * offers and says which it can prove for, so each test passes what the app passes.
 */

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { SCHEMES } from "../../src/chain/index.ts";
import { canSolveHere, offeredSchemes } from "../../src/features/proof/offered.ts";
import { SchemePicker } from "../../src/features/proof/SchemePicker.tsx";

afterEach(() => cleanup());

/** The picker's order: by proof system, in the order of the table inside each. */
const KEYS = [
  "groth16-arkworks",
  "groth16-gnark",
  "groth16-circom",
  "plonk-gnark",
  "stark-plonky3",
];

function Picker(props: {
  boxSide?: 2 | 3 | 4;
  initial?: number | null;
  onChange?: (id: number) => void;
  network?: "simulation" | "devnet";
  canProve?: (id: number) => boolean;
}) {
  const [value, setValue] = useState<number | null>(props.initial ?? null);
  const network = props.network ?? "simulation";
  const boxSide = props.boxSide ?? 2;
  return (
    <SchemePicker
      schemes={offeredSchemes(network)}
      value={value}
      onChange={(id) => {
        props.onChange?.(id);
        setValue(id);
      }}
      boxSide={boxSide}
      canProve={props.canProve ?? ((id) => canSolveHere(network, id, boxSide))}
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
const keysShown = () =>
  radios().map((r) => r.closest("[data-scheme]")?.getAttribute("data-scheme"));

describe("SchemePicker", () => {
  it("is one radio group named Proof scheme with the five schemes of the simulation, and no checkbox", () => {
    render(<Picker />);
    const group = screen.getByRole("group", { name: "Proof scheme" });
    expect(within(group).getAllByRole("radio")).toHaveLength(5);
    expect(keysShown()).toEqual(KEYS);
    expect(document.querySelectorAll('input[type="checkbox"], [role="checkbox"]')).toHaveLength(0);
  });

  it("on devnet offers the three built schemes, ids 1 to 3, and no preview", () => {
    render(<Picker network="devnet" />);
    expect(keysShown()).toEqual(["groth16-arkworks", "groth16-gnark", "groth16-circom"]);
    expect(radios().map((r) => Number(r.value))).toEqual([1, 2, 3]);
    expect(document.body.textContent).not.toMatch(/preview/i);
  });

  it("on the simulation marks exactly the two schemes that are not built as previews", () => {
    render(<Picker />);
    const previews = [...document.querySelectorAll("[data-scheme]")]
      .filter((li) => /preview/i.test(li.textContent ?? ""))
      .map((li) => li.getAttribute("data-scheme"));
    expect(previews).toEqual(["plonk-gnark", "stark-plonky3"]);
    expect(radios().map((r) => Number(r.value))).toEqual([1, 2, 3, 65_002, 65_003]);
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
    const bySystem = [...document.querySelectorAll("section[data-system]")].map(
      (s) => s.querySelectorAll("input[type=radio]").length,
    );
    expect(bySystem).toEqual([3, 1, 1]);
  });

  it("choosing one checks it and unchooses the rest, whatever its system", () => {
    const seen: number[] = [];
    render(<Picker onChange={(id) => seen.push(id)} />);
    fireEvent.click(box("groth16-arkworks"));
    expect(selected()).toBe("1");
    expect(radios().filter((r) => r.checked)).toEqual([box("groth16-arkworks")]);
    expect(note("none-chosen")).toBeNull();
    fireEvent.click(box("plonk-gnark"));
    expect(selected()).toBe("65002");
    expect(radios().filter((r) => r.checked)).toEqual([box("plonk-gnark")]);
    fireEvent.click(box("stark-plonky3"));
    expect(selected()).toBe("65003");
    expect(radios().filter((r) => r.checked)).toEqual([box("stark-plonky3")]);
    fireEvent.click(box("groth16-gnark"));
    expect(selected()).toBe("2");
    expect(radios().filter((r) => r.checked)).toEqual([box("groth16-gnark")]);
    expect(seen).toEqual([1, 65_002, 65_003, 2]);
  });

  it("an initial choice is shown checked, with its notes", () => {
    render(<Picker initial={3} />);
    expect(radios().filter((r) => r.checked)).toEqual([box("groth16-circom")]);
    expect(selected()).toBe("3");
    expect(note("none-chosen")).toBeNull();
  });

  it("says a bounty takes one scheme, and suggests nothing of several: no weakest link, no ticking, no at least one", () => {
    render(<Picker />);
    fireEvent.click(box("groth16-arkworks"));
    fireEvent.click(box("plonk-gnark"));
    const text = document.body.textContent ?? "";
    expect(text).toMatch(/takes one scheme/);
    expect(text).not.toMatch(
      /weakest|least safe|tick|at least one|several|more than one|multiple/i,
    );
    expect(document.querySelector('[data-note="weakest-link"]')).toBeNull();
  });

  it("offers no scheme that is Noir with Sunspot: it proves only over BN254 and is not a candidate (spec 15.5)", () => {
    render(<Picker />);
    expect(document.body.textContent).not.toMatch(/Sunspot|Noir/);
  });

  it("a scheme the app cannot prove for the board size is disabled and is never chosen, by click or by being asked", () => {
    const seen: number[] = [];
    const canProve = (id: number) => id !== 65_003;
    render(<Picker boxSide={3} initial={1} canProve={canProve} onChange={(id) => seen.push(id)} />);
    expect(
      box("stark-plonky3").disabled || box("stark-plonky3").getAttribute("aria-disabled"),
    ).toBeTruthy();
    fireEvent.click(box("stark-plonky3"));
    expect(seen).toEqual([]);
    expect(selected()).toBe("1");
    expect(box("stark-plonky3").checked).toBe(false);
    fireEvent.click(box("groth16-gnark"));
    expect(selected()).toBe("2");
    expect(box("groth16-gnark").getAttribute("aria-disabled")).toBeNull();
  });

  it("every built scheme can be chosen on every board size, on both networks", () => {
    for (const network of ["simulation", "devnet"] as const) {
      for (const boxSide of [2, 3, 4] as const) {
        for (const id of [1, 2, 3]) expect(canSolveHere(network, id, boxSide)).toBe(true);
      }
    }
    // Previews have a stub prover on the simulation alone.
    for (const boxSide of [2, 3, 4] as const) {
      expect(canSolveHere("simulation", 65_002, boxSide)).toBe(true);
      expect(canSolveHere("simulation", 65_003, boxSide)).toBe(true);
      expect(canSolveHere("devnet", 65_002, boxSide)).toBe(false);
      expect(canSolveHere("devnet", 65_003, boxSide)).toBe(false);
      expect(canSolveHere("devnet", 65_001, boxSide)).toBe(false);
      expect(canSolveHere("simulation", 65_001, boxSide)).toBe(false);
      expect(canSolveHere("devnet", 0, boxSide)).toBe(false);
    }
  });
});

describe("the table behind the picker", () => {
  it("names the built schemes 1 to 3 and the previews 65002 and 65003, and never 65001", () => {
    expect(SCHEMES.map((x) => [x.id, x.built])).toEqual([
      [1, true],
      [2, true],
      [3, true],
      [65_002, false],
      [65_003, false],
    ]);
  });
});

describe("the one-party setup warning beside the choice (spec 8)", () => {
  it.each([["groth16-arkworks"], ["groth16-gnark"], ["groth16-circom"]])(
    "choosing %s shows that whoever made the keys could forge a proof and take the prizes, for devnet only",
    (key) => {
      render(<Picker network="devnet" />);
      expect(document.querySelector('[data-warning="one-party-setup"]')).toBeNull();
      fireEvent.click(box(key));
      const w = document.querySelector('[data-warning="one-party-setup"]');
      expect(w).not.toBeNull();
      expect(w?.closest("[data-scheme]")?.getAttribute("data-scheme")).toBe(key);
      expect(w?.textContent).toMatch(/forge/i);
      expect(w?.textContent).toMatch(/prizes/i);
      expect(w?.textContent).toMatch(/devnet/i);
      expect(document.querySelectorAll('[data-warning="one-party-setup"]')).toHaveLength(1);
    },
  );

  it("is not shown for the preview schemes, whose keys the table does not say come from one party", () => {
    render(<Picker />);
    fireEvent.click(box("plonk-gnark"));
    expect(document.querySelector('[data-warning="one-party-setup"]')).toBeNull();
  });
});
