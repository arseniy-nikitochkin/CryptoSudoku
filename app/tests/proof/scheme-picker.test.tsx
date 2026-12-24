/**
 * The creator's scheme picker (spec 8, 15.2): ticking more than one scheme
 * shows the weakest-link rule, and a scheme the preview does not offer for the
 * board size cannot be ticked. No scheme of the table is restricted to a size
 * today, so one is restricted here, through the chain module the picker reads.
 */

import { cleanup, fireEvent, render } from "@testing-library/react";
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

function Picker(props: { boxSide?: 2 | 3 | 4 | null; initial?: number[] }) {
  const [value, setValue] = useState<number[]>(props.initial ?? []);
  return <SchemePicker value={value} onChange={setValue} boxSide={props.boxSide ?? null} />;
}

const box = (key: string) =>
  document.querySelector<HTMLInputElement>(
    `[data-scheme="${key}"] input[type="checkbox"]`,
  ) as HTMLInputElement;
const note = (name: string) =>
  document.querySelector<HTMLElement>(`[data-note="${name}"]`) as HTMLElement;
const selected = () => document.querySelector("fieldset")?.getAttribute("data-selected");

describe("SchemePicker", () => {
  it("lists every scheme, with none ticked and a note asking for one", () => {
    render(<Picker />);
    expect(document.querySelectorAll("[data-scheme]")).toHaveLength(6);
    expect(selected()).toBe("");
    expect(note("none-ticked").getAttribute("aria-hidden")).toBe("false");
    expect(note("weakest-link").getAttribute("aria-hidden")).toBe("true");
  });

  it("the weakest-link note shows from the second ticked scheme and goes when one is left", () => {
    render(<Picker />);
    fireEvent.click(box("groth16-arkworks"));
    expect(selected()).toBe("0");
    expect(note("weakest-link").getAttribute("aria-hidden")).toBe("true");
    expect(note("none-ticked").getAttribute("aria-hidden")).toBe("true");
    fireEvent.click(box("plonk-circom"));
    expect(selected()).toBe("0,4");
    expect(note("weakest-link").getAttribute("aria-hidden")).toBe("false");
    expect(note("weakest-link").textContent).toContain("as safe as the least safe of them (15.2)");
    fireEvent.click(box("groth16-arkworks"));
    expect(selected()).toBe("4");
    expect(note("weakest-link").getAttribute("aria-hidden")).toBe("true");
    fireEvent.click(box("plonk-circom"));
    expect(selected()).toBe("");
    expect(note("none-ticked").getAttribute("aria-hidden")).toBe("false");
  });

  it("a scheme not offered for the board size cannot be ticked, and the others can", () => {
    render(<Picker boxSide={3} />);
    expect(box("stark-plonky3").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(box("stark-plonky3"));
    expect(selected()).toBe("");
    fireEvent.click(box("groth16-gnark"));
    expect(selected()).toBe("3");
    expect(box("groth16-gnark").getAttribute("aria-disabled")).toBeNull();
  });

  it("the same scheme can be ticked on a board size that it is offered for, and when the size is unknown", () => {
    render(<Picker boxSide={2} />);
    fireEvent.click(box("stark-plonky3"));
    expect(selected()).toBe("5");
    cleanup();
    render(<Picker boxSide={null} />);
    fireEvent.click(box("stark-plonky3"));
    expect(selected()).toBe("5");
  });
});
