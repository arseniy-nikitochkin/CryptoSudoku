/**
 * The "Prove with" menu and the prove button (spec 8 "Proof mode", "Solving"; 15.2): the menu
 * shows the bounty's one scheme with its figures; a scheme this app has no prover for is shown by
 * its id and cannot be solved; while a proof runs the control says it runs in this browser, shows
 * the time so far beside the time measured for the board size, and offers to cancel, which sends
 * nothing; a second press while it runs starts nothing.
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChainError } from "../../src/chain/errors.ts";
import { SCHEMES } from "../../src/chain/index.ts";
import { ProveAction } from "../../src/features/bounty/ProveAction.tsx";
import { ProveWithMenu } from "../../src/features/proof/ProveWithMenu.tsx";

// The run the control follows: none until a test gives one.
const hold = vi.hoisted(() => ({ op: null as unknown }));
vi.mock("../../src/features/proof/run.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/features/proof/run.ts")>()),
  useProofOperation: () => hold.op,
}));

/** A running proof operation whose prover started `agoMs` milliseconds ago. */
function provingOp(agoMs: number) {
  return {
    status: "running",
    startedAt: Date.now() - agoMs - 10,
    steps: [{ step: "prove", startedAt: Date.now() - agoMs }],
    proof: null,
  };
}

afterEach(() => {
  cleanup();
  hold.op = null;
});

const cards = () => [...document.querySelectorAll("[data-scheme]")];

describe("ProveWithMenu", () => {
  it.each(SCHEMES.map((x) => [x.key, x] as const))(
    "a bounty with scheme %s shows one card, for that scheme alone, and no Sunspot or Noir (spec 8, 15.2, 15.5)",
    (_key, scheme) => {
      render(<ProveWithMenu scheme={scheme.id} boxSide={2} network="simulation" />);
      expect(cards()).toHaveLength(1);
      expect(cards()[0]?.getAttribute("data-scheme")).toBe(scheme.key);
      expect(document.body.textContent).not.toMatch(/Sunspot|Noir/);
    },
  );

  it("never lists the other schemes: no radio group to choose from, one radio, checked", () => {
    render(<ProveWithMenu scheme={2} boxSide={3} network="devnet" />);
    const radios = [...document.querySelectorAll<HTMLInputElement>("input[type=radio]")];
    expect(radios).toHaveLength(1);
    expect(radios[0]?.checked).toBe(true);
    expect(radios[0]?.value).toBe("2");
  });

  it("marks each figure as measured, an estimate or a placeholder, and says on what", () => {
    render(<ProveWithMenu scheme={1} boxSide={2} network="devnet" />);
    const marks = [...document.querySelectorAll("[data-figure]")].map((e) =>
      e.getAttribute("data-figure"),
    );
    expect(marks.length).toBeGreaterThan(0);
    for (const m of marks) expect(["measured", "estimate", "placeholder"]).toContain(m);
    // Spec 15.4: 192 bytes; 15.12: 0.09 s for 4x4; docs/compute.md: 90,191 units.
    const text = document.body.textContent ?? "";
    expect(text).toContain("192 B");
    expect(text).toContain("90 ms");
    expect(text).toContain("90,191 CU");
    expect(document.querySelector("[data-figure-sources]")?.textContent).toMatch(/Measured/);
  });

  it("says on devnet that the prover is downloaded when Prove is pressed, not before, and on the simulation that a stub stands in", () => {
    render(<ProveWithMenu scheme={1} boxSide={2} network="devnet" />);
    expect(document.querySelector("[data-prover-note]")?.textContent).toMatch(
      /downloaded when you press Prove, not before/,
    );
    cleanup();
    render(<ProveWithMenu scheme={1} boxSide={2} network="simulation" />);
    expect(document.querySelector("[data-prover-note]")?.textContent).toMatch(/stub/);
    expect(document.body.textContent).toMatch(/Simulation · stub prover/);
  });

  it.each([
    [1, "devnet"],
    [2, "devnet"],
    [3, "devnet"],
    [1, "simulation"],
    [3, "simulation"],
  ] as const)(
    "the prover list of scheme %i on %s says that whoever made the keys could forge a proof (15.6)",
    (id, network) => {
      render(<ProveWithMenu scheme={id} boxSide={2} network={network} />);
      const warning = document.querySelectorAll('[data-warning="one-party-setup"]');
      expect(warning).toHaveLength(1);
      expect(warning[0]?.textContent).toMatch(/could forge a proof and take the prizes/);
      expect(warning[0]?.textContent).toMatch(/devnet only/);
    },
  );

  it("the STARK scheme shows no one-party warning, nor does a scheme that cannot be solved here", () => {
    render(<ProveWithMenu scheme={5} boxSide={2} network="simulation" />);
    expect(document.querySelector('[data-warning="one-party-setup"]')).toBeNull();
    cleanup();
    render(<ProveWithMenu scheme={777} boxSide={2} network="devnet" />);
    expect(document.querySelector('[data-warning="one-party-setup"]')).toBeNull();
  });

  it("the STARK scheme is not marked as a preview on the simulation, and is offered on devnet", () => {
    render(<ProveWithMenu scheme={5} boxSide={2} network="simulation" />);
    expect(document.body.textContent).not.toMatch(/preview/i);
    cleanup();
    render(<ProveWithMenu scheme={5} boxSide={2} network="devnet" />);
    expect(document.body.textContent).not.toMatch(/preview/i);
    expect(document.querySelector("[data-scheme-unsupported]")).toBeNull();
    expect(document.querySelector("input[type=radio]")).not.toBeNull();
  });

  it.each([
    [2, "1.3 s"],
    [3, "6.6 s"],
  ] as const)(
    "PLONK (scheme 4) on devnet at box side %i: 624 B, measured, and the browser time of 15.16 (1.3 s and 6.6 s), with no one-party warning",
    (boxSide, time) => {
      render(<ProveWithMenu scheme={4} boxSide={boxSide} network="devnet" />);
      const text = document.body.textContent ?? "";
      expect(text).toContain("PLONK");
      expect(text).toContain("624 B");
      expect(text).toContain(time);
      expect(text).not.toMatch(/preview/);
      expect(document.querySelector('[data-warning="one-party-setup"]')).toBeNull();
      expect(document.querySelector("input[type=radio]")).not.toBeNull();
      expect(document.querySelector("[data-scheme-unsupported]")).toBeNull();
    },
  );

  it("PLONK's menu carries the unaudited-verifier warning, and none of the other schemes' menus does (15.16)", () => {
    render(<ProveWithMenu scheme={4} boxSide={2} network="devnet" />);
    const w = document.querySelectorAll('[data-warning="unaudited-verifier"]');
    expect(w).toHaveLength(1);
    expect(w[0]?.textContent).toMatch(/audited/i);
    expect(w[0]?.textContent).toMatch(/devnet only/i);
    expect(document.querySelector('[data-warning="one-party-setup"]')).toBeNull();
    for (const [id, network] of [
      [1, "devnet"],
      [2, "devnet"],
      [3, "simulation"],
      [65_003, "simulation"],
      [4, "simulation"],
    ] as const) {
      cleanup();
      render(<ProveWithMenu scheme={id} boxSide={2} network={network} />);
      expect(
        document.querySelectorAll('[data-warning="unaudited-verifier"]').length,
        `${id} ${network}`,
      ).toBe(id === 4 ? 1 : 0);
    }
  });

  it("PLONK on a 16x16 board is shown by its id as one that cannot be solved here, on both networks", () => {
    for (const network of ["devnet", "simulation"] as const) {
      render(<ProveWithMenu scheme={4} boxSide={4} network={network} />);
      const note = document.querySelector('[data-scheme-unsupported="4"]');
      expect(note, network).not.toBeNull();
      expect(note?.textContent).toMatch(/cannot be solved here/);
      expect(document.querySelector("input[type=radio]")).toBeNull();
      expect(document.querySelector('[data-warning="unaudited-verifier"]')).toBeNull();
      cleanup();
    }
  });

  it.each([
    ["an unknown id", 777, "devnet"],
    ["the unused 65001", 65_001, "simulation"],
    ["the former preview id 65003 on devnet", 65_003, "devnet"],
    ["the retired preview 65002 on devnet", 65_002, "devnet"],
    ["the retired preview 65002 on the simulation", 65_002, "simulation"],
    ["the unknown id 6", 6, "devnet"],
    ["scheme 0", 0, "simulation"],
  ] as const)(
    "%s is shown by its id, and the menu says it cannot be solved here",
    (_l, id, network) => {
      render(<ProveWithMenu scheme={id} boxSide={2} network={network} />);
      const note = document.querySelector(`[data-scheme-unsupported="${id}"]`);
      expect(note).not.toBeNull();
      expect(note?.textContent).toContain(`scheme ${id}`);
      expect(note?.textContent).toMatch(/cannot be solved here/);
      expect(note?.textContent).toMatch(/creator can close it/);
      expect(document.querySelector("input[type=radio]")).toBeNull();
    },
  );
});

describe("ProveAction", () => {
  const onSubmit = vi.fn();
  const onCancel = vi.fn();
  beforeEach(() => {
    onSubmit.mockClear();
    onCancel.mockClear();
  });

  function renderAction(
    props: Partial<Parameters<typeof ProveAction>[0]> = {},
    state: Parameters<typeof ProveAction>[0]["state"] = { status: "idle" },
  ) {
    const element = (p: typeof props, s: typeof state) => (
      <ProveAction
        bounty="BountyAddr"
        scheme={1}
        boxSide={2}
        network="devnet"
        state={s}
        since={null}
        onSubmit={onSubmit}
        onCancel={onCancel}
        {...p}
      />
    );
    const view = render(element(props, state));
    return { rerender: (s: typeof state, p: typeof props = props) => view.rerender(element(p, s)) };
  }
  const button = () => screen.getByRole("button", { name: /Prove and submit/ });

  it("offers Prove and submit for the bounty's scheme, which sends one submit when pressed", () => {
    renderAction();
    expect(document.querySelector("[data-scheme]")?.getAttribute("data-scheme")).toBe(
      "groth16-arkworks",
    );
    fireEvent.click(button());
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("offers no button for a scheme it has no prover for, and says so with the id", () => {
    renderAction({ scheme: 65_003, network: "devnet" });
    expect(screen.queryByRole("button", { name: /Prove and submit/ })).toBeNull();
    expect(document.querySelector('[data-scheme-unsupported="65003"]')).not.toBeNull();
  });

  it("before the prover has started its first text is 'Getting ready', and it does not yet say the proof is made", () => {
    renderAction({ scheme: 3, boxSide: 3 }, { status: "running" });
    const proving = document.querySelector('[data-proving="running"]');
    expect(proving?.textContent).toMatch(/^Getting ready/);
    expect(proving?.textContent).not.toMatch(/in this browser/);
    // Cancelling is offered from the start.
    expect(screen.getByRole("button", { name: /Cancel the proof/ })).not.toBeNull();
  });

  it("while it runs says the proof is made in this browser, with the time so far beside the time measured for the board size, and a cancel", () => {
    hold.op = provingOp(700);
    renderAction({ scheme: 3, boxSide: 3 }, { status: "running" });
    const proving = document.querySelector('[data-proving="running"]');
    expect(proving?.textContent).toMatch(/in this browser/);
    expect(proving?.textContent).toMatch(/So far/);
    // Spec 15.15: 0.8 s for 9x9 with Circom.
    expect(proving?.textContent).toMatch(/Measured for a 9x9 board\s*800 ms/);
    expect(proving?.textContent).toMatch(/Cancelling before the proof is made sends nothing/);
    fireEvent.click(screen.getByRole("button", { name: /Cancel the proof/ }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("states the time measured for each built scheme on a 4x4 board (spec 15.12, 15.14, 15.15)", () => {
    for (const [scheme, text] of [
      [1, "90 ms"],
      [2, "300 ms"],
      [3, "150 ms"],
    ] as const) {
      hold.op = provingOp(50);
      renderAction({ scheme }, { status: "running" });
      expect(document.querySelector('[data-proving="running"]')?.textContent).toContain(text);
      cleanup();
    }
  });

  it("a second press while it runs starts nothing, and the button shows it is busy", () => {
    renderAction({}, { status: "running" });
    const b = button();
    expect(b.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(b);
    fireEvent.click(b);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("when the run is over the button works again", () => {
    const r = renderAction({}, { status: "running" });
    fireEvent.click(button());
    expect(onSubmit).not.toHaveBeenCalled();
    r.rerender({ status: "idle" });
    fireEvent.click(button());
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("is disabled, with the reason, when actions cannot run on the network", () => {
    renderAction({ unavailable: "Devnet is not reachable." });
    fireEvent.click(button());
    expect(onSubmit).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Devnet is not reachable.");
  });

  describe("a prover whose files cannot be loaded (spec 8 'After a deploy')", () => {
    const failed = (check: string, raw: string) => ({
      status: "failed" as const,
      error: new ChainError({ kind: "client-check", check, raw, instruction: null }),
    });
    const reload = vi.fn();
    beforeEach(() => {
      reload.mockClear();
      Object.defineProperty(window, "location", {
        configurable: true,
        value: { ...window.location, reload },
      });
    });

    it("says so in its own words, with a reload button, and that the reload clears the digits", () => {
      renderAction(
        {},
        failed("prover-not-loaded", 'The prover\'s key file "k.bin" could not be loaded (404).'),
      );
      const text = document.body.textContent ?? "";
      expect(text).toMatch(/could not be loaded/);
      expect(text).toMatch(/nothing was sent/i);
      expect(text).toMatch(/reload the page/i);
      expect(text).toMatch(/clears the digits/);
      const reloadButton = document.querySelector("[data-reload]") as HTMLElement;
      expect(reloadButton).not.toBeNull();
      fireEvent.click(reloadButton);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it("another prover failure keeps its own message and offers no reload", () => {
      renderAction({}, failed("prover", "The prover ran out of memory."));
      const text = document.body.textContent ?? "";
      expect(text).toContain("The prover ran out of memory");
      expect(text).not.toMatch(/clears the digits/);
      expect(document.querySelector("[data-reload]")).toBeNull();
      expect(screen.queryByRole("button", { name: /Reload/ })).toBeNull();
    });

    it("a failure that is not the prover's offers no reload either", () => {
      renderAction({}, failed("prover-required", "No prover."));
      expect(document.querySelector("[data-reload]")).toBeNull();
    });
  });
});
