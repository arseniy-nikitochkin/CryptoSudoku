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

  it("on devnet offers all five schemes, ids 1 to 5, and none is called a preview", () => {
    render(<Picker network="devnet" />);
    expect(keysShown()).toEqual(KEYS);
    expect(radios().map((r) => Number(r.value))).toEqual([1, 2, 3, 4, 5]);
    expect(document.body.textContent).not.toMatch(/preview/i);
  });

  it("on the simulation offers the same five, and marks none of them as a preview", () => {
    render(<Picker />);
    expect(radios().map((r) => Number(r.value))).toEqual([1, 2, 3, 4, 5]);
    const previews = [...document.querySelectorAll("[data-scheme]")]
      .filter((li) => /preview/i.test(li.textContent ?? ""))
      .map((li) => li.getAttribute("data-scheme"));
    expect(previews).toEqual([]);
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
    expect(selected()).toBe("4");
    expect(radios().filter((r) => r.checked)).toEqual([box("plonk-gnark")]);
    fireEvent.click(box("stark-plonky3"));
    expect(selected()).toBe("5");
    expect(radios().filter((r) => r.checked)).toEqual([box("stark-plonky3")]);
    fireEvent.click(box("groth16-gnark"));
    expect(selected()).toBe("2");
    expect(radios().filter((r) => r.checked)).toEqual([box("groth16-gnark")]);
    expect(seen).toEqual([1, 4, 5, 2]);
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
    const canProve = (id: number) => id !== 5;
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

  it("every scheme can be chosen on the board sizes it has a prover for, on both networks: PLONK not on 16x16, the STARK on 4x4 alone", () => {
    for (const network of ["simulation", "devnet"] as const) {
      for (const boxSide of [2, 3, 4] as const) {
        for (const id of [1, 2, 3]) expect(canSolveHere(network, id, boxSide)).toBe(true);
        expect(canSolveHere(network, 5, boxSide), `${network} scheme 5 at ${boxSide}`).toBe(
          boxSide === 2,
        );
      }
      expect(canSolveHere(network, 4, 2)).toBe(true);
      expect(canSolveHere(network, 4, 3)).toBe(true);
      expect(canSolveHere(network, 4, 4)).toBe(false);
    }
    // No other id is a scheme: the former preview ids are not.
    for (const boxSide of [2, 3, 4] as const) {
      for (const network of ["simulation", "devnet"] as const) {
        for (const id of [0, 6, 65_001, 65_002, 65_003])
          expect(canSolveHere(network, id, boxSide), `${network} id ${id}`).toBe(false);
      }
    }
  });

  it("on a 9x9 or 16x16 board the STARK is disabled and never chosen, and the Groth16 schemes are not", () => {
    for (const boxSide of [3, 4] as const) {
      const seen: number[] = [];
      render(<Picker boxSide={boxSide} onChange={(id) => seen.push(id)} />);
      const stark = box("stark-plonky3");
      expect(
        stark.disabled || stark.getAttribute("aria-disabled"),
        `box side ${boxSide}`,
      ).toBeTruthy();
      fireEvent.click(stark);
      expect(seen).toEqual([]);
      expect(stark.checked).toBe(false);
      expect(box("groth16-arkworks").disabled).toBe(false);
      cleanup();
    }
  });

  it("on a 16x16 board PLONK is disabled and never chosen, and the three Groth16 schemes are not", () => {
    for (const network of ["simulation", "devnet"] as const) {
      const seen: number[] = [];
      render(<Picker network={network} boxSide={4} onChange={(id) => seen.push(id)} />);
      const plonk = box("plonk-gnark");
      expect(plonk.disabled || plonk.getAttribute("aria-disabled")).toBeTruthy();
      fireEvent.click(plonk);
      expect(seen).toEqual([]);
      expect(plonk.checked).toBe(false);
      for (const key of ["groth16-arkworks", "groth16-gnark", "groth16-circom"]) {
        expect(box(key).disabled || box(key).getAttribute("aria-disabled")).toBeFalsy();
      }
      cleanup();
    }
  });
});

describe("the table behind the picker", () => {
  it("names the five schemes, ids 1 to 5, with no preview among them, and never 65001, 65002 or 65003", () => {
    expect(SCHEMES.map((x) => x.id)).toEqual([1, 2, 3, 4, 5]);
    for (const x of SCHEMES) expect("preview" in x || "built" in x, `scheme ${x.id}`).toBe(false);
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

  it("is not shown for PLONK or the preview, whose keys do not come from one party", () => {
    render(<Picker />);
    for (const key of ["plonk-gnark", "stark-plonky3"]) {
      fireEvent.click(box(key));
      expect(document.querySelector('[data-warning="one-party-setup"]'), key).toBeNull();
    }
  });

  it("the unaudited-verifier warning is beside the choice of PLONK and of the STARK alone: never with the one-party warning, never for 1 to 3", () => {
    render(<Picker network="devnet" />);
    for (const key of ["groth16-arkworks", "groth16-gnark", "groth16-circom"]) {
      fireEvent.click(box(key));
      expect(document.querySelector('[data-warning="unaudited-verifier"]'), key).toBeNull();
      expect(document.querySelectorAll('[data-warning="one-party-setup"]'), key).toHaveLength(1);
    }
    for (const key of ["plonk-gnark", "stark-plonky3"]) {
      fireEvent.click(box(key));
      const w = document.querySelectorAll('[data-warning="unaudited-verifier"]');
      expect(w, key).toHaveLength(1);
      expect(w[0]?.closest("[data-scheme]")?.getAttribute("data-scheme")).toBe(key);
      expect(w[0]?.textContent).toMatch(/audited/i);
      expect(w[0]?.textContent).toMatch(/devnet only/i);
      expect(document.querySelector('[data-warning="one-party-setup"]'), key).toBeNull();
    }
  });

  it("choosing the STARK names its 81 proven bits beside the choice (spec 15.17: what clients say)", () => {
    render(<Picker network="devnet" />);
    fireEvent.click(box("stark-plonky3"));
    const item = document.querySelector('[data-scheme="stark-plonky3"]') as HTMLElement;
    expect(item.textContent).toMatch(/81\D{0,20}proven/i);
    expect(item.textContent).toMatch(/no setup|setup/i);
  });

  it("choosing PLONK says in its place that the verifier is unaudited and that it is for devnet only (15.16)", () => {
    render(<Picker network="devnet" />);
    const item = () => document.querySelector('[data-scheme="plonk-gnark"]') as HTMLElement;
    expect(item().textContent).toMatch(/devnet only/i);
    fireEvent.click(box("plonk-gnark"));
    expect(item().textContent).toMatch(/unaudited/i);
    expect(item().textContent).toMatch(/devnet only/i);
    expect(item().textContent).not.toMatch(/one party|one-party|whoever made the keys/i);
    expect(item().textContent).toMatch(/ceremony/i);
  });
});
