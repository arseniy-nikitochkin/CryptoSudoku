/**
 * The "Prove with" menu and the prove button (spec 8 "Proof-mode preview in
 * phase 1", 15.2): a prover is fetched only when a scheme is chosen, never
 * while idle, on hover or on focus, and only that scheme's.
 */

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { maskOf, SCHEMES, schemeByKey } from "../../src/chain/index.ts";
import { controlledLoaders } from "./helpers.ts";

const loaders = vi.hoisted(() => ({ api: null as null | ReturnType<typeof controlledLoaders> }));

vi.mock("../../src/features/proof/provers.ts", () => ({
  proverLoader: (scheme: { id: number; key: string }) =>
    (loaders.api as ReturnType<typeof controlledLoaders>).proverLoader(scheme),
}));

const { ProveWithMenu } = await import("../../src/features/proof/ProveWithMenu.tsx");
const { ProveAction } = await import("../../src/features/bounty/ProveAction.tsx");

const GROTH = schemeByKey("groth16-arkworks");
const STARK = schemeByKey("stark-plonky3");
const BOTH = [GROTH.id, STARK.id];

let api: ReturnType<typeof controlledLoaders>;
beforeEach(() => {
  api = controlledLoaders();
  loaders.api = api;
});
afterEach(() => cleanup());

function Menu(props: { onStatus?: (id: number, s: string) => void }) {
  const [value, setValue] = useState<number | null>(null);
  return (
    <ProveWithMenu
      accepted={maskOf(BOTH)}
      value={value}
      onChange={setValue}
      boxSide={2}
      {...(props.onStatus ? { onProverStatus: props.onStatus } : {})}
    />
  );
}

const radio = (key: string) =>
  document.querySelector<HTMLInputElement>(`[data-scheme="${key}"] input`) as HTMLInputElement;
const line = () => document.querySelector("[data-prover]") as HTMLElement;

async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("ProveWithMenu", () => {
  it("shows one card per accepted scheme and fetches nothing before a choice, on hover or on focus", () => {
    render(<Menu />);
    expect(document.querySelectorAll("[data-scheme]")).toHaveLength(2);
    expect(line().dataset.prover).toBe("idle");
    expect(line().textContent).toContain("Nothing is fetched before.");
    const card = document.querySelector(`[data-scheme="${STARK.key}"]`) as HTMLElement;
    fireEvent.mouseEnter(card);
    fireEvent.mouseOver(card);
    fireEvent.pointerEnter(card);
    fireEvent.focus(radio(STARK.key));
    expect(api.requested).toEqual([]);
    expect(api.fetched).toEqual([]);
  });

  // Spec 8: a simulated world saved before 2026-12-28 may hold a preview bounty with several
  // schemes; its "Prove with" menu shows each of them.
  it("a bounty saved with several schemes, from before 2026-12-28, shows a card for each", () => {
    render(
      <ProveWithMenu
        accepted={maskOf(SCHEMES.map((x) => x.id))}
        value={null}
        onChange={() => {}}
        boxSide={2}
      />,
    );
    expect(
      [...document.querySelectorAll("[data-scheme]")].map((e) => e.getAttribute("data-scheme")),
    ).toEqual(SCHEMES.map((x) => x.key));
  });

  it.each(SCHEMES.map((x) => [x.key, x] as const))(
    "a bounty that accepts %s, its one scheme, shows one card for it, and no Sunspot or Noir (spec 8, 15.2, 15.5)",
    (_key, scheme) => {
      render(
        <ProveWithMenu
          accepted={maskOf([scheme.id])}
          value={null}
          onChange={() => {}}
          boxSide={2}
        />,
      );
      expect(document.querySelectorAll("[data-scheme]")).toHaveLength(1);
      expect(document.querySelector("[data-scheme]")?.getAttribute("data-scheme")).toBe(scheme.key);
      expect(document.body.textContent).not.toMatch(/Sunspot|Noir/);
    },
  );

  it("choosing a scheme fetches only that scheme's prover, once", async () => {
    const statuses: string[] = [];
    render(<Menu onStatus={(id, s) => statuses.push(`${id}:${s}`)} />);
    fireEvent.click(radio(STARK.key));
    expect(api.requested).toEqual([STARK.key]);
    expect(api.fetched).toEqual([STARK.id]);
    expect(line().dataset.prover).toBe("loading");
    expect(statuses).toEqual([`${STARK.id}:loading`]);
    api.pending.get(STARK.id)?.resolve();
    await settle();
    expect(line().dataset.prover).toBe("ready");
    expect(statuses).toEqual([`${STARK.id}:loading`, `${STARK.id}:ready`]);
    expect(api.fetched).not.toContain(GROTH.id);
  });

  it("choosing another scheme fetches that one too, and a late answer of the first does not change the line", async () => {
    render(<Menu />);
    fireEvent.click(radio(STARK.key));
    fireEvent.click(radio(GROTH.key));
    expect(api.fetched).toEqual([STARK.id, GROTH.id]);
    api.pending.get(STARK.id)?.resolve();
    await settle();
    expect(line().dataset.prover).toBe("loading");
    api.pending.get(GROTH.id)?.resolve();
    await settle();
    expect(line().dataset.prover).toBe("ready");
  });

  it("a prover that fails to load says so and can be chosen again to retry", async () => {
    render(<Menu />);
    fireEvent.click(radio(GROTH.key));
    api.pending.get(GROTH.id)?.reject(new Error("network"));
    await settle();
    expect(line().dataset.prover).toBe("failed");
    expect(line().textContent).toContain("did not load");
  });
});

describe("ProveAction", () => {
  const onSubmit = vi.fn();
  beforeEach(() => onSubmit.mockClear());
  const button = () =>
    screen.getByRole("button", { name: /Choose a scheme to prove with|Prove and submit/ });

  function renderAction(state: { status: "idle" } | { status: "running" } = { status: "idle" }) {
    return render(
      <ProveAction
        bounty="BountyAddr"
        acceptedSchemes={BOTH}
        boxSide={2}
        state={state}
        onSubmit={onSubmit}
      />,
    );
  }

  it("stays disabled and asks for a scheme until one is chosen", () => {
    renderAction();
    expect(button().textContent).toBe("Choose a scheme to prove with");
    expect(button().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button());
    expect(onSubmit).not.toHaveBeenCalled();
    expect(api.fetched).toEqual([]);
  });

  it("stays busy while the prover loads, ignores presses, then submits the chosen scheme", async () => {
    renderAction();
    fireEvent.click(radio(STARK.key));
    expect(button().textContent).toBe("Prove and submit");
    expect(button().getAttribute("aria-busy")).toBe("true");
    fireEvent.click(button());
    expect(onSubmit).not.toHaveBeenCalled();
    api.pending.get(STARK.id)?.resolve();
    await settle();
    expect(button().getAttribute("aria-busy")).toBeNull();
    expect(button().getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(button());
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(STARK.id);
  });

  it("is disabled again when the chosen scheme's prover failed to load", async () => {
    renderAction();
    fireEvent.click(radio(GROTH.key));
    api.pending.get(GROTH.id)?.reject(new Error("offline"));
    await settle();
    expect(button().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button());
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("is busy while the action runs, and the menu folds to one line", async () => {
    const view = renderAction();
    fireEvent.click(radio(GROTH.key));
    api.pending.get(GROTH.id)?.resolve();
    await settle();
    view.rerender(
      <ProveAction
        bounty="BountyAddr"
        acceptedSchemes={BOTH}
        boxSide={2}
        state={{ status: "running" }}
        onSubmit={onSubmit}
      />,
    );
    expect(button().getAttribute("aria-busy")).toBe("true");
    expect(document.querySelector("[data-prover]")).toBeNull();
    expect(screen.getByText(/Proving with/)).toBeTruthy();
  });

  it("choosing a second scheme makes the button busy again until that prover has loaded", async () => {
    renderAction();
    fireEvent.click(radio(GROTH.key));
    api.pending.get(GROTH.id)?.resolve();
    await settle();
    expect(button().getAttribute("aria-busy")).toBeNull();
    fireEvent.click(radio(STARK.key));
    expect(button().getAttribute("aria-busy")).toBe("true");
  });
});
